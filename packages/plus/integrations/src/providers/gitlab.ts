import type { CollectionMetadata, CollectionScopeFailure } from '@gitkraken/provider-apis';
import * as l10n from '@vscode/l10n';
import type { Account } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type { Issue, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type {
	PullRequest,
	PullRequestMergeMethod,
	PullRequestShape,
	PullRequestState,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import type { RepositoryDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import type { PullRequestUrlIdentity } from '@gitlens/git/utils/pullRequest.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import type { Emitter } from '@gitlens/utils/event.js';
import { uniqueBy } from '@gitlens/utils/iterable.js';
import { batch, mapSettledBounded } from '@gitlens/utils/promise.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { IntegrationAuthenticationService } from '../authentication/integrationAuthenticationService.js';
import type { ConfiguredIntegrationDescriptor, ProviderAuthenticationSession } from '../authentication/models.js';
import { toTokenWithInfo } from '../authentication/models.js';
import { toCollectionScopeFailure } from '../collectionMetadata.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationServiceContext } from '../context.js';
import { IntegrationReadUnavailableError } from '../errors.js';
import type { IntegrationConnectionChangeEvent } from '../integrationService.js';
import { GitHostIntegration } from '../models/gitHostIntegration.js';
import type { GitLabIssueWriteScope } from '../models/gitlabIssueWrites.js';
import { gitLabIssueWriteBaseUrl } from '../models/gitlabIssueWrites.js';
import type { AccountWideIssuesResult, SearchMyIssuesOptions } from '../models/integration.js';
import type { SearchMyPullRequestsOptions, SearchPullRequestsOptions } from '../models/publicIntegration.js';
import type {
	IssueEtagFields,
	IssueEtagInclude,
	PullRequestEtagFields,
	PullRequestEtagInclude,
} from '../reads/etag.js';
import { baseUrlFromDomain, matchesInstallationOrigin } from '../utils/domain.utils.js';
import { getSelfManagedBaseUrl } from '../utils/integration.utils.js';
import type { GitLabIntegrationIds } from './gitlab/gitlab.utils.js';
import { getGitLabPullRequestIdentityFromMaybeUrl, matchesGitLabOrgNamespace } from './gitlab/gitlab.utils.js';
import { GitLabIssueWriter } from './gitlab/issueWrites.js';
import {
	fromGitLabMergeRequestProvidersApi,
	gitLabEtagFieldsMaxIids,
	gitLabEtagFieldsWithChecksMaxIids,
	toGitLabIssueEtagFields,
	toGitLabPullRequestEtagFields,
} from './gitlab/models.js';
import type { GitLabWriteTransport } from './gitlab/writeTransport.js';
import { providersMetadata } from './metadata.js';
import type {
	ProviderApiPagedResult,
	ProviderHierarchyResult,
	ProviderOrganization,
	ProviderPullRequest,
	ProviderRepository,
} from './models.js';
import {
	fromProviderPullRequest,
	getProviderPullRequestIdentity,
	IssueFilter,
	ProviderPullRequestReviewState,
	PullRequestFilter,
	toIssueShape,
	toProviderPullRequestStates,
} from './models.js';
import type { ProvidersApi } from './providersApi.js';
import {
	collectProviderPagedResult,
	mergeCollectionMetadata,
	providerFanOutConcurrency,
	readEtagFieldsByRepository,
	resolveBranchPullRequests,
} from './utils/providerPaging.js';

function matchesGitLabWriteInstallation(
	scope: GitLabIssueWriteScope,
	connection: Pick<ConfiguredIntegrationDescriptor, 'baseUrl' | 'domain'>,
	protocol?: string,
): boolean {
	const { baseUrl, providerId } = scope;
	if (providerId === GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted) {
		const configured = connection.baseUrl ?? connection.domain;
		return (
			configured != null &&
			matchesInstallationOrigin(configured, baseUrl) &&
			getSelfManagedBaseUrl(providerId, configured, protocol) === baseUrl &&
			(connection.domain == null || matchesInstallationOrigin(connection.domain, baseUrl))
		);
	}

	return [connection.baseUrl, connection.domain].every(
		value =>
			value == null ||
			(matchesInstallationOrigin(value, gitLabIssueWriteBaseUrl) &&
				baseUrlFromDomain(value, protocol) === gitLabIssueWriteBaseUrl),
	);
}

const metadata = providersMetadata[GitCloudHostIntegrationId.GitLab];
const authProvider: IntegrationAuthenticationProviderDescriptor = Object.freeze({
	id: metadata.id,
	scopes: metadata.scopes,
});

const cloudEnterpriseMetadata = providersMetadata[GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted];
const cloudEnterpriseAuthProvider: IntegrationAuthenticationProviderDescriptor = Object.freeze({
	id: cloudEnterpriseMetadata.id,
	scopes: cloudEnterpriseMetadata.scopes,
});

type GitLabPullRequestAssociation = 'assigned' | 'authored' | 'reviewRequested';
type GitLabPullRequestFacetCursor = Partial<Record<GitLabPullRequestAssociation, string>>;

/**
 * The account-wide relationships GitLab can express, and the `scope` each maps to. `undefined` means GitLab has
 * no equivalent axis (it has neither `Mention` nor `reviewed-by`), and this map is the single declaration of
 * that. Exhaustive over `PullRequestFilter` on purpose: a new member must be decided for GitLab here rather
 * than compiling through as silently unsupported. Exported for the advertised-vs-expressible capability test,
 * which is what keeps it agreeing with `supportedAccountWidePullRequestFilters`; no runtime consumer imports it.
 */
export const gitLabAssociationForFilter: Record<PullRequestFilter, GitLabPullRequestAssociation | undefined> = {
	[PullRequestFilter.Assignee]: 'assigned',
	[PullRequestFilter.Author]: 'authored',
	[PullRequestFilter.ReviewRequested]: 'reviewRequested',
	[PullRequestFilter.Reviewed]: undefined,
	[PullRequestFilter.Mention]: undefined,
};

function parseGitLabPullRequestFacetCursor(cursor: string | undefined): GitLabPullRequestFacetCursor {
	if (!cursor) return {};

	try {
		const parsed = JSON.parse(cursor) as { type?: unknown; cursors?: unknown };
		if (parsed.type !== 'gitlab-associations' || parsed.cursors == null || typeof parsed.cursors !== 'object') {
			return {};
		}

		const cursors = parsed.cursors as Record<string, unknown>;
		return Object.fromEntries(
			(['assigned', 'authored', 'reviewRequested'] as const)
				.filter(association => typeof cursors[association] === 'string' && cursors[association] !== '')
				.map(association => [association, cursors[association] as string]),
		);
	} catch {
		return {};
	}
}

export type GitLabRepositoryDescriptor = RepositoryDescriptor;

/** How many SSH signing-key lookups (account resolve + keys fetch) to run concurrently, to avoid a request burst. */
const sshSigningKeyResolveBatchSize = 10;

abstract class GitLabIntegrationBase<ID extends GitLabIntegrationIds> extends GitHostIntegration<
	ID,
	GitLabRepositoryDescriptor
> {
	protected abstract apiBaseUrlFor(session: ProviderAuthenticationSession): string;

	async getIssueWriter(
		scope: GitLabIssueWriteScope,
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
	): Promise<{ writer: GitLabIssueWriter; isCurrent: () => Promise<boolean> } | undefined> {
		const selected = await this.getWriteTransport(scope, connection, isSelectionCurrent);
		return selected && { writer: new GitLabIssueWriter(selected.transport), isCurrent: selected.isCurrent };
	}

	async getWriteTransport<S extends GitLabIssueWriteScope>(
		scope: S,
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
	): Promise<{ transport: GitLabWriteTransport<S>; isCurrent: () => Promise<boolean> } | undefined> {
		if (scope.providerId !== this.id || !isSelectionCurrent()) return undefined;

		const protocol = new URL(scope.baseUrl).protocol;
		if (!matchesGitLabWriteInstallation(scope, connection, protocol)) return undefined;

		const { cloud } = connection;
		const session = await this.resolveReadSessionOrThrow(scope.connectionId, undefined, cloud);
		if (session?.id !== scope.connectionId || session.cloud !== cloud || !session.accessToken) return undefined;
		if (!matchesGitLabWriteInstallation(scope, session, session.protocol)) return undefined;
		if (this.isEnterprise && this.getSelfManagedInstallationUrl(session) !== scope.baseUrl) return undefined;

		const tracked = this.trackWriteSession(session, { cloud: cloud, observeHostChanges: true });
		const isRetired = () => !isSelectionCurrent() || !this.isIntegrationAccessEnabled() || tracked.isRetired();
		const isCurrent = async () => !isRetired() && (await tracked()) && !isRetired();
		const api = await this.authenticationService.apis.gitlab;
		if (api == null || isRetired()) return undefined;

		return { transport: api.getWriteTransport(scope, session, isCurrent, isRetired), isCurrent: isCurrent };
	}

	/** The installation base the PAT-based reads take on self-hosted GitLab; gitlab.com passes none. */
	protected enterpriseBaseUrlFor(session: ProviderAuthenticationSession): string | undefined {
		return this.isEnterprise ? this.getSelfManagedApiBaseUrl(session) : undefined;
	}

	/** Self-hosted GitLab uses PAT semantics and a domain-based API base; gitlab.com does not. */
	protected get isEnterprise(): boolean {
		return this.id === GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted;
	}

	protected override async getProviderAccountForCommit(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		rev: string,
		options?: {
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getAccountForCommit(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			rev,
			{
				...options,
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderAccountForEmail(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		email: string,
		options?: {
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getAccountForEmail(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			email,
			{
				...options,
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderSshSigningKeysForEmails(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		emails: string[],
	): Promise<Map<string, string[]>> {
		const result = new Map<string, string[]>();

		const api = await this.authenticationService.apis.gitlab;
		if (api == null) return result;

		const token = toTokenWithInfo(this.id, session);

		// GitLab resolves users one email at a time (no batch search). Run them in bounded batches rather than firing all
		// (up to providerVerifyLimit) account + key lookups at once, to avoid a request burst that trips rate limiting.
		await batch(emails, sshSigningKeyResolveBatchSize, async email => {
			const account = await this.getProviderAccountForEmail(session, repo, email);
			if (account?.id == null) return;

			const keys = await api.getUserSigningKeys(this, token, account.id, {
				baseUrl: this.apiBaseUrlFor(session),
			});
			result.set(
				email.toLowerCase(),
				keys.map(k => k.key),
			);
		});

		return result;
	}

	protected override async getProviderDefaultBranch(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
	): Promise<DefaultBranch | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getDefaultBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderLinkedIssueOrPullRequest(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		{ id }: { id: string; key: string },
	): Promise<IssueOrPullRequest | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getIssueOrPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			Number(id),
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		const api = await this.authenticationService.apis.gitlab;
		const providerApi = await this.getProvidersApi();
		if (!api || !repo || !id) {
			return undefined;
		}

		const repoId = await api.getProjectId(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			this.apiBaseUrlFor(session),
			undefined,
		);
		if (!repoId) {
			return undefined;
		}

		const apiResult = await providerApi.getIssue(
			toTokenWithInfo(this.id, session),
			{ namespace: repo.owner, name: repo.name, number: id },
			{
				isPAT: this.isEnterprise,
				baseUrl: this.enterpriseBaseUrlFor(session),
			},
		);
		const issue = apiResult != null ? toIssueShape(apiResult, this, { projection: 'point' }) : undefined;
		return issue != null ? { ...issue, type: 'issue' } : undefined;
	}

	protected override async getProviderPullRequestForBranch(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		branch: string,
		options?: {
			avatarSize?: number;
			include?: PullRequestState[];
		},
	): Promise<PullRequest | undefined> {
		const { include, ...opts } = options ?? {};

		const toGitLabMergeRequestState = (await import(/* webpackChunkName: "integrations" */ './gitlab/models.js'))
			.toGitLabMergeRequestState;
		return (await this.authenticationService.apis.gitlab)?.getPullRequestForBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			branch,
			{
				...opts,
				include: include?.map(s => toGitLabMergeRequestState(s)),
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderPullRequestForCommit(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		rev: string,
		options?: { fresh?: boolean },
	): Promise<PullRequest | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the merge requests of a commit');
		}

		return gitlab.getPullRequestForCommit(this, toTokenWithInfo(this.id, session), repo.owner, repo.name, rev, {
			baseUrl: this.apiBaseUrlFor(session),
			backoff: !options?.fresh,
		});
	}

	protected override clearLookupBackoff(): void {
		super.clearLookupBackoff();
		void this.authenticationService.apis.gitlabIfBuilt?.then(
			gitlab => gitlab?.clearProjectLookupBackoff(this),
			() => {},
		);
	}

	protected override async getProviderPullRequestsForCommits(
		session: ProviderAuthenticationSession,
		repo: { owner: string; repo: string; project?: string },
		shas: readonly string[],
		options: { mergeQueue?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the merge requests of commits');
		}

		if (shas.length > 0) {
			await gitlab.getProjectId(
				this,
				toTokenWithInfo(this.id, session),
				repo.owner,
				repo.repo,
				this.apiBaseUrlFor(session),
				cancellation,
				{ strict: true, backoff: false, deferFailure: true },
			);
		}
		return super.getProviderPullRequestsForCommits(session, repo, shas, options, cancellation);
	}

	protected override async getProviderPullRequestForCommitInBatch(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		rev: string,
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the merge requests of a commit');
		}

		return gitlab.getPullRequestForCommit(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			rev,
			{ baseUrl: this.apiBaseUrlFor(session), deferFailure: true },
			cancellation,
		);
	}

	protected override async getProviderPullRequest(
		session: ProviderAuthenticationSession,
		resource: GitLabRepositoryDescriptor,
		id: string,
	): Promise<PullRequest | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			resource.owner,
			resource.name,
			parseInt(id, 10),
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	/**
	 * One request per target, settled independently so one target's failure rejects only its own slot; through the
	 * SDK's issue read and the conversion the repo-scoped list rows take. GitLens' own GitLab client can't alias
	 * the read instead: it fails a whole document on any GraphQL error, where a batch needs per-target errors.
	 */
	protected override async getProviderIssuesBatch(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<IssueShape | undefined>[] | undefined> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const baseUrl = this.enterpriseBaseUrlFor(session);
		// The confirming read must ask the same host, over the same protocol, as the read it confirms.
		const confirmBaseUrl = this.apiBaseUrlFor(session);

		return mapSettledBounded(coordinates, providerFanOutConcurrency, async c => {
			const issue = await api.getIssueForRepo(tokenWithInfo, { namespace: c.owner, name: c.repo }, c.number, {
				isPAT: this.isEnterprise,
				baseUrl: baseUrl,
			});
			if (issue != null) {
				const shape = toIssueShape(issue, this, { projection: 'batch' });
				if (shape == null) throw new Error(`GitLab returned issue ${c.number} without a URL or update time`);

				return shape;
			}

			// provider-apis' "not found" can come from a reply carrying only GraphQL errors (see `getIssueForRepo`),
			// so only our own strict read can prove the miss.
			const gitlab = await this.authenticationService.apis.gitlab;
			if (gitlab == null) {
				throw new IntegrationReadUnavailableError(this.name, 'cannot confirm a missing issue');
			}

			const exists = await gitlab.hasIssue(
				this,
				tokenWithInfo,
				c.owner,
				c.repo,
				c.number,
				{ baseUrl: confirmBaseUrl, deferFailure: true },
				cancellation,
			);
			// Our own query can't produce the list rows' shape, so a disagreement fails rather than answering thinner.
			if (exists) throw new Error(`GitLab reported issue ${c.number} missing, then found it`);

			return undefined;
		});
	}

	/**
	 * One request per target, settled independently so one target's failure rejects only its own slot; through
	 * the same SDK read and conversion the manager's list rows take.
	 */
	protected override async getProviderPullRequestsBatch(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { currentAccount?: { id: string; username?: string } } | undefined,
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const baseUrl = this.enterpriseBaseUrlFor(session);
		// The confirming read must ask the same host, over the same protocol, as the read it confirms.
		const confirmBaseUrl = this.apiBaseUrlFor(session);

		return mapSettledBounded(coordinates, providerFanOutConcurrency, async c => {
			const pr = await api.getPullRequestForRepo(tokenWithInfo, { namespace: c.owner, name: c.repo }, c.number, {
				isPAT: this.isEnterprise,
				baseUrl: baseUrl,
			});
			if (pr != null) {
				return fromProviderPullRequest(pr, this, {
					currentAccount: options?.currentAccount,
					projection: 'batch',
				});
			}

			// provider-apis' GitLab GraphQL helper ignores the response's `errors`, so a reply carrying only errors
			// (e.g. a server-side timeout) comes back as `null`, the same as not-found. Our own client throws on
			// `errors`, and `strict` makes it answer `undefined` only for a real miss.
			const gitlab = await this.authenticationService.apis.gitlab;
			if (gitlab == null) {
				throw new IntegrationReadUnavailableError(this.name, 'cannot confirm a missing merge request');
			}

			const confirmed = await gitlab.getPullRequest(
				this,
				tokenWithInfo,
				c.owner,
				c.repo,
				c.number,
				{ baseUrl: confirmBaseUrl, strict: true, deferFailure: true },
				cancellation,
			);
			// Our own client's row can't produce the list rows' shape (`id` is the iid, not the global id; no
			// `authoredByMe`), so a disagreement fails rather than answering with a different identity.
			if (confirmed != null) throw new Error(`GitLab reported pull request ${c.number} missing, then found it`);

			return undefined;
		});
	}

	/**
	 * The cheap check behind the batch issue read's etags: GitLens' own GitLab client reads each project's issues by
	 * iid, up to {@link gitLabEtagFieldsMaxIids} in ONE request, where {@link getProviderIssuesBatch} sends one or
	 * two per target. Each row is converted as provider-apis and `toIssueShape` convert the full one, so both reads
	 * compute the same etag, and `'reactions'` adds the upvote count the full row's `thumbsUpCount` comes from. A
	 * request that throws rejects only its own targets' slots.
	 */
	protected override async getProviderIssuesEtagFields(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { etagIncludes?: readonly IssueEtagInclude[] },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<IssueEtagFields | undefined>[] | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		// The host and protocol the full read's confirming read asks.
		const baseUrl = this.apiBaseUrlFor(session);
		const etagIncludes = options.etagIncludes ?? [];

		return readEtagFieldsByRepository(
			coordinates,
			gitLabEtagFieldsMaxIids,
			(owner, repo, iids) =>
				gitlab.getIssuesEtagFields(
					this,
					tokenWithInfo,
					`${owner}/${repo}`,
					iids,
					{ baseUrl: baseUrl, etagIncludes: etagIncludes, deferFailure: true },
					cancellation,
				),
			node => toGitLabIssueEtagFields(node, etagIncludes),
		);
	}

	/**
	 * The cheap check behind the batch pull request read's etags: {@link getProviderIssuesEtagFields}'s requests and
	 * failure isolation over merge requests, selecting a merge request's change state plus the fields of each of
	 * `options.etagIncludes`. Every include is meaningful here: a full row carries a mergeability, a review decision
	 * and a check rollup, each of which can change without moving `updatedAt`.
	 */
	protected override async getProviderPullRequestsEtagFields(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { etagIncludes?: readonly PullRequestEtagInclude[] },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestEtagFields | undefined>[] | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		// The host and protocol the full read's confirming read asks.
		const baseUrl = this.apiBaseUrlFor(session);
		const etagIncludes = options.etagIncludes ?? [];

		return readEtagFieldsByRepository(
			coordinates,
			etagIncludes.includes('checks') ? gitLabEtagFieldsWithChecksMaxIids : gitLabEtagFieldsMaxIids,
			(owner, repo, iids) =>
				gitlab.getMergeRequestsEtagFields(
					this,
					tokenWithInfo,
					`${owner}/${repo}`,
					iids,
					{ baseUrl: baseUrl, etagIncludes: etagIncludes, deferFailure: true },
					cancellation,
				),
			node => toGitLabPullRequestEtagFields(node, etagIncludes),
		);
	}

	/**
	 * Two steps, because provider-apis has no source-branch filter: GitLens' own GitLab client finds each branch's
	 * matching iids, one request per target, then {@link getProviderPullRequestsBatch} resolves them — so a row is
	 * the one `getPullRequestsBatch` returns for that merge request, `url` and `authoredByMe` included.
	 */
	protected override async getProviderPullRequestsForBranches(
		session: ProviderAuthenticationSession,
		targets: readonly { owner: string; repo: string; project?: string; branch: string; headOwner?: string }[],
		options: { currentAccount?: { id: string; username?: string }; limit: number },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<{ pullRequests: PullRequestShape[]; truncated: boolean }>[] | undefined> {
		const gitlab = await this.authenticationService.apis.gitlab;
		if (gitlab == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		// The session's own host and protocol, as the batch read's confirming read uses.
		const apiBaseUrl = this.apiBaseUrlFor(session);

		const found = await mapSettledBounded(targets, providerFanOutConcurrency, t =>
			gitlab.getPullRequestNumbersForBranch(
				this,
				tokenWithInfo,
				t.owner,
				t.repo,
				t.branch,
				{ baseUrl: apiBaseUrl, headOwner: t.headOwner, limit: options.limit, deferFailure: true },
				cancellation,
			),
		);
		return resolveBranchPullRequests(targets, found, coordinates =>
			this.getProviderPullRequestsBatch(
				session,
				coordinates,
				{ currentAccount: options.currentAccount },
				cancellation,
			),
		);
	}

	public override async getRepoInfo(repo: {
		owner: string;
		name: string;
		project?: string;
		connectionId?: string;
	}): Promise<ProviderRepository | undefined> {
		const api = await this.getProvidersApi();
		// `connectionId` targets a specific account (multi-account); omitted reads the primary.
		const session = await this.resolveReadSessionOrThrow(repo.connectionId, undefined);
		if (session == null) return undefined;

		return api.getRepo(toTokenWithInfo(this.id, session), repo.owner, repo.name, repo.project, {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
		});
	}

	protected override async getProviderRepositoryMetadata(
		session: ProviderAuthenticationSession,
		repo: GitLabRepositoryDescriptor,
		cancellation?: AbortSignal,
		options?: { fresh?: boolean },
	): Promise<RepositoryMetadata | undefined> {
		return (await this.authenticationService.apis.gitlab)?.getRepositoryMetadata(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{
				baseUrl: this.apiBaseUrlFor(session),
				backoff: !options?.fresh,
			},
			cancellation,
		);
	}

	protected override async getProviderOrganizationsForUser(
		session: ProviderAuthenticationSession,
	): Promise<ProviderHierarchyResult<ProviderOrganization> | undefined> {
		const api = await this.getProvidersApi();
		const result = await api.getGitlabGroupsForCurrentUser(toTokenWithInfo(this.id, session), {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
		});
		return {
			values: result.values.map(g => ({ id: g.id, providerId: this.id, name: g.fullPath, url: g.webUrl })),
			...(result.truncated ? { truncated: true } : {}),
			...(result.metadata != null ? { metadata: result.metadata } : {}),
		};
	}

	/**
	 * GitLab has no group-scoped repos endpoint, so each page is a page of the current user's member repos
	 * across all namespaces, filtered to `org` and its subgroups (mirroring gkcli's `gitlabOrgMatches`).
	 * Follow `paging.cursor` to page the full list; repos the user isn't a member of aren't returned.
	 * Because the filter is applied per page, a page can come back with `values: []` while
	 * `paging.more` is still `true` (e.g. a page full of repos outside `org`) — don't treat an empty
	 * page as the end of pagination, only `paging.more`/`collectPagedResults` reaching exhaustion.
	 */
	protected override async getProviderRepositoriesForOrg(
		session: ProviderAuthenticationSession,
		org: string,
		options?: { cursor?: string },
	): Promise<ProviderHierarchyResult<ProviderRepository> | undefined> {
		const api = await this.getProvidersApi();
		const result = await api.getReposForCurrentUser(toTokenWithInfo(this.id, session), {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
			cursor: options?.cursor,
		});
		return {
			values: result.values.filter(r => matchesGitLabOrgNamespace(r.namespace, org)),
			...(result.paging != null ? { paging: result.paging } : {}),
		};
	}

	protected override async getProviderRepositoriesForUser(
		session: ProviderAuthenticationSession,
		options?: { cursor?: string },
	): Promise<ProviderHierarchyResult<ProviderRepository> | undefined> {
		const api = await this.getProvidersApi();
		// GitLab's membership read is already user-affiliated, so the account-wide walk is the unfiltered
		// version of the per-org read above (which pages the same source and filters by namespace).
		return api.getReposForCurrentUser(toTokenWithInfo(this.id, session), {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
			cursor: options?.cursor,
		});
	}

	protected override async searchProviderMyPullRequests(
		session: ProviderAuthenticationSession,
		repos?: GitLabRepositoryDescriptor[],
		_cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		const api = await this.getProvidersApi();
		// Resolve the username from THIS session's token (multi-account: `session` may be a non-primary
		// connection); `getCurrentAccount()` would use the primary `_session` and filter by the wrong user.
		const username = (await this.getProviderCurrentAccount(session))?.username;
		if (!username) {
			return Promise.resolve([]);
		}

		const apiResult = await api.getPullRequestsForUser(toTokenWithInfo(this.id, session), username, {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
			states: toProviderPullRequestStates(options?.state),
		});

		if (apiResult == null) {
			return Promise.resolve([]);
		}

		// now I'm going to filter prs from the result according to the repos parameter
		let prs;
		if (repos != null) {
			const repoMap = new Map<string, GitLabRepositoryDescriptor>();
			for (const repo of repos) {
				repoMap.set(`${repo.owner}/${repo.name}`, repo);
			}
			prs = apiResult.values.filter(pr => {
				const repo = repoMap.get(`${pr.repository.owner.login}/${pr.repository.name}`);
				return repo != null;
			});
		} else {
			prs = apiResult.values;
		}

		const results: IterableIterator<PullRequest> = uniqueBy(
			[
				...prs
					.filter(pr => {
						const isAssignee = pr.assignees?.some(a => a.username === username);
						const isRequestedReviewer = pr.reviews?.some(
							// Match only reviews assigned to the current user; a bare `state === ReviewRequested`
							// check would also match reviews requested from OTHER people, leaking their MRs in.
							review =>
								review.reviewer?.username === username &&
								review.state === ProviderPullRequestReviewState.ReviewRequested,
						);
						const isAuthor = pr.author?.username === username;
						// It seems like GitLab doesn't give us mentioned PRs.
						// const isMentioned = ???;

						return isAssignee || isRequestedReviewer || isAuthor;
					})
					.map(pr => fromGitLabMergeRequestProvidersApi(pr, this, 'search')),
			],
			r => r.url,
			(original, _current) => original,
		);

		return [...results];
	}

	protected override async getProviderMyPullRequestsForUser(
		session: ProviderAuthenticationSession,
		options?: { state?: PullRequestStateFilter[]; cursor?: string; filters?: PullRequestFilter[] },
	): Promise<ProviderApiPagedResult<ProviderPullRequest> | undefined> {
		// Resolve the username from THIS session's token (multi-account safe) to scope the account-wide read.
		const username = (await this.getProviderCurrentAccount(session))?.username;
		if (username == null) return undefined;

		const api = await this.getProvidersApi();
		const requested = options?.filters?.length ? new Set(options.filters) : undefined;
		// The filter contract is all-or-nothing, so refuse as soon as ONE requested member is inexpressible rather
		// than only when every one is: dropping the rest would answer a narrower question than was asked
		// (`[Author, Mention]` becoming `authored`). Throw rather than return `undefined`, which the facade reads
		// as "no session could be resolved" and a drain turns into a not-connected warning, misattributing a
		// refusal; `getMyPullRequestsForUserResult` recovers the throw into `{ error }`. Defense in depth:
		// `resolveAccountWidePullRequestFilters` already refuses such a set, so only a direct caller of the public
		// method reaches this.
		const unsupported = requested == null ? [] : [...requested].filter(f => gitLabAssociationForFilter[f] == null);
		if (unsupported.length > 0) {
			throw new IntegrationReadUnavailableError(
				this.name,
				`account-wide pull request filters not expressible by GitLab: ${unsupported.join(', ')}`,
			);
		}

		const associations: GitLabPullRequestAssociation[] =
			requested == null
				? ['authored', 'assigned', 'reviewRequested']
				: Array.from(requested, f => gitLabAssociationForFilter[f]).filter(a => a != null);

		const cursors = parseGitLabPullRequestFacetCursor(options?.cursor);
		const resumable = associations.filter(association => cursors[association] != null);
		const associationsToQuery = options?.cursor != null && resumable.length > 0 ? resumable : associations;
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const settled = await Promise.allSettled(
			associationsToQuery.map(async association => ({
				association: association,
				result: await api.getGitLabPullRequestsForUserAssociation(tokenWithInfo, username, association, {
					isPAT: this.isEnterprise,
					baseUrl: this.enterpriseBaseUrlFor(session),
					states: toProviderPullRequestStates(options?.state),
					cursor: cursors[association],
				}),
			})),
		);
		if (settled.every(outcome => outcome.status === 'rejected')) {
			const first = settled[0];
			if (first?.status === 'rejected') throw first.reason;
		}

		const values = new Map<string, ProviderPullRequest>();
		const nextCursors: GitLabPullRequestFacetCursor = {};
		const failures: CollectionScopeFailure[] = [];
		let aggregateMetadata: CollectionMetadata | undefined;
		let truncated = false;
		let unkeyedPullRequest = 0;
		for (let index = 0; index < settled.length; index++) {
			const outcome = settled[index];
			const association = associationsToQuery[index];
			if (outcome == null || association == null) continue;
			if (outcome.status === 'rejected') {
				const failure = toCollectionScopeFailure({ providerId: this.id }, outcome.reason);
				failures.push({
					...failure,
					message: `GitLab ${association} pull requests could not be read${
						failure.message != null ? `: ${failure.message}` : ''
					}`,
				});
				truncated = true;
				continue;
			}

			const result = outcome.value.result;
			aggregateMetadata = mergeCollectionMetadata(aggregateMetadata, result.metadata);
			truncated ||=
				result.paging?.truncated === true ||
				(result.metadata != null && result.metadata.completeness !== 'complete');
			for (const pr of result.values) {
				const identity = getProviderPullRequestIdentity(pr) ?? `unkeyed:${unkeyedPullRequest++}`;
				if (!values.has(identity)) {
					values.set(identity, pr);
				}
			}
			if (result.paging?.more && result.paging.cursor != null && result.paging.cursor !== '{}') {
				nextCursors[association] = result.paging.cursor;
			}
		}

		aggregateMetadata = mergeCollectionMetadata(
			aggregateMetadata,
			failures.length > 0 ? { completeness: 'partial', failures: failures } : undefined,
		);
		const hasMore = Object.keys(nextCursors).length > 0;
		return {
			values: [...values.values()],
			paging: {
				more: hasMore,
				cursor: hasMore ? JSON.stringify({ type: 'gitlab-associations', cursors: nextCursors }) : '{}',
				truncated: truncated || undefined,
			},
			...(aggregateMetadata != null ? { metadata: aggregateMetadata } : {}),
		};
	}

	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		repos?: GitLabRepositoryDescriptor[],
		cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		// Without repos to scope to, this is an account-wide read (e.g. Start Work with no repository open), which
		// the repo-scoped read below can't serve. Hand off to the account-wide override, matching GitHub/Azure/Linear.
		if (repos == null || repos.length === 0) {
			return (await this.searchProviderMyIssuesWithTruncation(session, repos, cancellation))?.values;
		}

		const api = await this.authenticationService.apis.gitlab;
		const providerApi = await this.getProvidersApi();
		if (!api) {
			return undefined;
		}

		const repoIdsResult = await Promise.allSettled(
			repos.map((r: GitLabRepositoryDescriptor): Promise<string | undefined> =>
				api.getProjectId(
					this,
					toTokenWithInfo(this.id, session),
					r.owner,
					r.name,
					this.apiBaseUrlFor(session),
					undefined,
				),
			) ?? [],
		);
		const repoInput = repoIdsResult
			.map(result => (result.status === 'fulfilled' ? result.value : undefined))
			.filter((r): r is string => r != null);
		const apiResult = await providerApi.getIssuesForRepos(toTokenWithInfo(this.id, session), repoInput, {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
		});

		return apiResult.values
			.map(issue => toIssueShape(issue, this, { projection: 'account' }))
			.filter((result): result is IssueShape => result != null);
	}

	/**
	 * Account-wide "my issues" for GitLab. GitLab's repo-scoped issue read bails without repos, and GitLab has
	 * no GraphQL cross-project issue field, so this goes through the SDK's REST `GET /issues` read
	 * ({@link ProvidersApi.getIssuesForCurrentUser}). Open issues only (matching GitHub's baked `is:open`).
	 *
	 * Default scope is the current user's assigned issues; `includeAllAssignees` broadens to `scope=all` (every
	 * visible issue, any assignee). The read is numbered-paged, so each page is drained to exhaustion, bounded by
	 * a defensive backstop — a hit backstop is reported as `truncated` so the facade surfaces an incomplete read
	 * rather than publishing a partial list as complete.
	 *
	 * `options.filters` selects which relationships to read: `Assignee` (the default when omitted) and `Author`,
	 * each its own drain, unioned by url — see the comment on `passes` for why they can't be one request. Mention
	 * is absent because GitLab's REST read exposes no first-class mention filter, and approximating it via `search`
	 * would return a different set than asked for; the facade refuses it
	 * (see `ProviderMetadata.supportedAccountWideIssueFilters`).
	 */
	protected override async searchProviderMyIssuesWithTruncation(
		session: ProviderAuthenticationSession,
		_resources?: GitLabRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyIssuesOptions,
	): Promise<AccountWideIssuesResult | undefined> {
		if (cancellation?.aborted) throw new CancellationError();

		const api = await this.getProvidersApi();

		// Resolve the username from THIS session's token (multi-account safe), matching the PR account-wide read.
		// Only needed to scope the default (assigned-to-me) read; the all-assignees broaden drops it.
		const username = options?.includeAllAssignees
			? undefined
			: (await this.getProviderCurrentAccount(session))?.username;
		if (!options?.includeAllAssignees && username == null) return undefined;
		if (cancellation?.aborted) throw new CancellationError();

		const baseUrl = this.enterpriseBaseUrlFor(session);
		const maxPages = 20;
		// Dedupe by `url`, not `IssueShape.id`: for GitLab `id` is the per-project `iid`, which collides across
		// projects in an account-wide read (two repos both have issue `#1`), so an id-keyed map would silently
		// drop distinct issues. `url` is globally unique. Matches the GitHub/GitLab account-wide PR reads.
		const issuesByUrl = new Map<string, IssueShape>();
		let truncated = false;
		let collectionMetadata: CollectionMetadata | undefined;

		// One drain PER requested relationship, unioned by url. The account-wide filter contract is a union
		// (`authored ∪ assigned`, matching GitHub's three searches and Azure's two drains), and GitLab can express
		// only one relationship per REST call: `assignee_username` and `author_username` on the same request
		// compose with AND, so a single combined call would return the intersection — issues the user both opened
		// and is assigned to — instead of either set. Overlap between the passes is collapsed by the url map.
		const passes: { scope: 'assigned_to_me' | 'all'; assigneeUsername?: string; authorUsername?: string }[] = [];
		if (options?.includeAllAssignees) {
			// Broadens past "mine" entirely: every visible issue, any assignee. Contradicts `filters`, which the
			// facade refuses before reaching here.
			passes.push({ scope: 'all' });
		} else {
			const filters = options?.filters;
			// Assignee is this read's default relationship, so it runs unless the caller narrowed to author alone.
			if (filters == null || filters.length === 0 || filters.includes(IssueFilter.Assignee)) {
				passes.push({ scope: 'assigned_to_me', assigneeUsername: username });
			}
			// `scope: 'all'` is required for the author axis: paired with `assigned_to_me` GitLab would intersect
			// the two rather than read authored issues.
			if (filters?.includes(IssueFilter.Author)) {
				passes.push({ scope: 'all', authorUsername: username });
			}
		}

		for (const pass of passes) {
			const result = await collectProviderPagedResult(
				async cursor => {
					if (cancellation?.aborted) throw new CancellationError();

					const page = await api.getIssuesForCurrentUser(toTokenWithInfo(this.id, session), {
						...pass,
						isPAT: this.isEnterprise,
						baseUrl: baseUrl,
						cursor: cursor,
						sort: options?.sort,
					});
					if (cancellation?.aborted) throw new CancellationError();
					return page;
				},
				maxPages,
				{ providerId: this.id },
			);

			for (const issue of result.values) {
				const shape = toIssueShape(issue, this, { projection: 'account' });
				if (shape != null && !issuesByUrl.has(shape.url)) {
					issuesByUrl.set(shape.url, shape);
				}
			}
			truncated ||= result.truncated === true;
			collectionMetadata = mergeCollectionMetadata(collectionMetadata, result.metadata);
		}

		return {
			values: [...issuesByUrl.values()],
			truncated: truncated,
			...(collectionMetadata != null ? { metadata: collectionMetadata } : {}),
		};
	}

	protected override async searchProviderPullRequests(
		session: ProviderAuthenticationSession,
		searchQuery: string,
		repos?: GitLabRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		const api = await this.authenticationService.apis.gitlab;
		if (!api) {
			return undefined;
		}

		return api.searchPullRequests(
			this,
			toTokenWithInfo(this.id, session),
			{
				search: searchQuery,
				repos: repos?.map(r => `${r.owner}/${r.name}`),
				baseUrl: this.apiBaseUrlFor(session),
				include: options?.include,
			},
			cancellation,
		);
	}

	protected override async mergeProviderPullRequest(
		session: ProviderAuthenticationSession,
		pr: PullRequest,
		options?: {
			mergeMethod?: PullRequestMergeMethod;
		},
	): Promise<boolean> {
		if (!this.isPullRequest(pr)) return false;

		const api = await this.getProvidersApi();
		try {
			const res = await api.mergePullRequest(toTokenWithInfo(this.id, session), pr, {
				...options,
				isPAT: this.isEnterprise,
				baseUrl: this.enterpriseBaseUrlFor(session),
			});
			return res;
		} catch (ex) {
			void this.showMergeErrorMessage(ex);
			return false;
		}
	}

	private async showMergeErrorMessage(ex: Error) {
		// Unfortunately, providers-api does not let us know the exact reason for the error,
		// so we show the same message to everything.
		// When we update the library, we can improve the error handling here.
		const reauthenticate = await this.ctx.hooks?.onReauthenticationRequired?.(
			l10n.t(
				"{0}. Would you like to try reauthenticating to provide additional access? Your token needs to have the 'api' scope to perform merge.",
				ex.message,
			),
		);

		if (reauthenticate) {
			await this.reauthenticate();
		}
	}

	private isPullRequest(pr: PullRequest | { id: string; headRefSha: string }): pr is PullRequest {
		return (pr as PullRequest).refs != null;
	}

	protected override async getProviderCurrentAccount(
		session: ProviderAuthenticationSession,
	): Promise<Account | undefined> {
		const api = await this.getProvidersApi();
		const currentUser = await api.getCurrentUser(toTokenWithInfo(this.id, session), {
			isPAT: this.isEnterprise,
			baseUrl: this.enterpriseBaseUrlFor(session),
		});
		if (currentUser == null) return undefined;

		return {
			provider: {
				id: this.id,
				name: this.name,
				domain: this.domain,
				icon: this.icon,
			},
			id: currentUser.id,
			name: currentUser.name || undefined,
			email: currentUser.email || undefined,
			avatarUrl: currentUser.avatarUrl || undefined,
			username: currentUser.username || undefined,
		};
	}

	protected override getProviderPullRequestIdentityFromMaybeUrl(search: string): PullRequestUrlIdentity | undefined {
		return getGitLabPullRequestIdentityFromMaybeUrl(search, this.id);
	}
}

export class GitLabIntegration extends GitLabIntegrationBase<GitCloudHostIntegrationId.GitLab> {
	readonly authProvider = authProvider;
	readonly id = GitCloudHostIntegrationId.GitLab;
	protected readonly key = this.id;
	readonly name: string = 'GitLab';
	get domain(): string {
		return metadata.domain;
	}

	protected apiBaseUrlFor(_session: ProviderAuthenticationSession): string {
		return 'https://gitlab.com/api';
	}

	override access(): Promise<boolean> {
		// Always allow GitHub cloud integration access
		return Promise.resolve(true);
	}
}

export class GitLabSelfHostedIntegration extends GitLabIntegrationBase<GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted> {
	readonly authProvider = cloudEnterpriseAuthProvider;
	readonly id = GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted;
	protected readonly key;
	readonly name = 'GitLab Self-Hosted';
	get domain(): string {
		return this._domain;
	}
	protected override apiBaseUrlFor(session: ProviderAuthenticationSession): string {
		return `${this.getSelfManagedApiBaseUrl(session)}/api`;
	}

	constructor(
		ctx: IntegrationServiceContext,
		authenticationService: IntegrationAuthenticationService,
		getProvidersApi: () => Promise<ProvidersApi>,
		didChangeConnection: Emitter<IntegrationConnectionChangeEvent>,
		private readonly _domain: string,
	) {
		super(ctx, authenticationService, getProvidersApi, didChangeConnection);
		this.key = `${this.id}:${this.domain}` as const;
	}
}
