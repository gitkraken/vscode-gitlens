import type { CollectionMetadata, CollectionScopeFailure } from '@gitkraken/provider-apis';
import type { Account, UnidentifiedAuthor } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type { Issue, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type {
	PullRequest,
	PullRequestMergeMethod,
	PullRequestShape,
	PullRequestState,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import type { PullRequestUrlIdentity } from '@gitlens/git/utils/pullRequest.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { md5 } from '@gitlens/utils/crypto.js';
import { uniqueBy } from '@gitlens/utils/iterable.js';
import { batchResults, flatSettled, mapSettledBounded, nonnullSettled } from '@gitlens/utils/promise.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { TrackedSession } from '../authentication/integrationAuthenticationService.js';
import type {
	AuthenticationSessionLike as AuthenticationSession,
	ProviderAuthenticationSession,
} from '../authentication/models.js';
import { getSessionIdentity, toTokenWithInfo } from '../authentication/models.js';
import type { ProviderRefusal } from '../collectionMetadata.js';
import { toCollectionScopeFailure } from '../collectionMetadata.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import { IntegrationReadUnavailableError } from '../errors.js';
import type { BitbucketPullRequestCreateCapabilityOptions } from '../models/bitbucketPullRequestWrites.js';
import { GitHostIntegration } from '../models/gitHostIntegration.js';
import type { SearchMyPullRequestsOptions, SearchPullRequestsOptions } from '../models/publicIntegration.js';
import type { PullRequestEtagFields, PullRequestEtagInclude } from '../reads/etag.js';
import {
	BitbucketCommitLinksAppMissingError,
	BitbucketCommitNotFoundError,
	BitbucketCommitPullRequestsUnindexedError,
} from './bitbucket/bitbucket.js';
import { getBitbucketPullRequestIdentityFromMaybeUrl } from './bitbucket/bitbucket.utils.js';
import type { BitbucketRepositoryDescriptor, BitbucketWorkspaceDescriptor } from './bitbucket/models.js';
import { bitbucketEtagFieldsMaxIds, toBitbucketPullRequestEtagFields } from './bitbucket/models.js';
import type { BitbucketPullRequestWriter } from './bitbucketPullRequestWrites.js';
import { providersMetadata } from './metadata.js';
import type {
	ProviderApiCollectionResult,
	ProviderApiPagedResult,
	ProviderHierarchyResult,
	ProviderOrganization,
	ProviderPullRequest,
	ProviderRepository,
} from './models.js';
import {
	fromProviderPullRequest,
	getProviderPullRequestIdentity,
	PullRequestFilter,
	toProviderPullRequestStates,
} from './models.js';
import {
	collectProviderPagedResult,
	flatSettledOrThrow,
	mergeCollectionMetadata,
	parsePageCursor,
	providerFanOutConcurrency,
	readEtagFieldsByRepository,
	toPageCursor,
} from './utils/providerPaging.js';

const metadata = providersMetadata[GitCloudHostIntegrationId.Bitbucket];
const authProvider = Object.freeze({ id: metadata.id, scopes: metadata.scopes });

export class BitbucketIntegration extends GitHostIntegration<
	GitCloudHostIntegrationId.Bitbucket,
	BitbucketRepositoryDescriptor
> {
	readonly authProvider: IntegrationAuthenticationProviderDescriptor = authProvider;
	readonly id = GitCloudHostIntegrationId.Bitbucket;
	protected readonly key = this.id;
	readonly name: string = 'Bitbucket';
	get domain(): string {
		return metadata.domain;
	}

	protected get apiBaseUrl(): string {
		return 'https://api.bitbucket.org/2.0';
	}

	protected override async mergeProviderPullRequest(
		session: ProviderAuthenticationSession,
		pr: PullRequest,
		options?: {
			mergeMethod?: PullRequestMergeMethod;
		},
	): Promise<boolean> {
		const api = await this.getProvidersApi();
		return api.mergePullRequest(toTokenWithInfo(this.id, session), pr, {
			mergeMethod: options?.mergeMethod,
		});
	}

	async getPullRequestWriter(
		options: BitbucketPullRequestCreateCapabilityOptions,
	): Promise<BitbucketPullRequestWriter | undefined> {
		const session = await this.resolveReadSessionOrThrow(options.connectionId, undefined);
		if (session?.id !== options.connectionId || !session.accessToken) return undefined;

		const api = await this.getProvidersApi();
		return api.getBitbucketPullRequestWriter(options, session, this.trackWriteSession(session));
	}

	private trackWriteSession(session: ProviderAuthenticationSession): TrackedSession {
		return this.authenticationService.trackIssuedSession(this.id, session, async () => {
			const current = await this.resolveReadSessionOrThrow(session.id, undefined);
			return (
				current != null &&
				getSessionIdentity(current) === getSessionIdentity(session) &&
				current.account?.id === session.account?.id
			);
		});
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
			baseUrl: this.apiBaseUrl,
		});
	}

	protected override async getProviderAccountForCommit(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		rev: string,
		options?: {
			avatarSize?: number;
		},
	): Promise<Account | UnidentifiedAuthor | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getAccountForCommit(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			rev,
			this.apiBaseUrl,
			{
				avatarSize: options?.avatarSize,
			},
		);
	}

	protected override async getProviderAccountForEmail(
		_session: AuthenticationSession,
		_repo: BitbucketRepositoryDescriptor,
		_email: string,
		_options?: {
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		return Promise.resolve(undefined);
	}

	protected override async getProviderDefaultBranch(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		cancellation?: AbortSignal,
	): Promise<DefaultBranch | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getDefaultBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{ baseUrl: this.apiBaseUrl },
			cancellation,
		);
	}

	protected override async getProviderLinkedIssueOrPullRequest(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		{ id }: { id: string; key: string },
		type: undefined | IssueOrPullRequestType,
	): Promise<IssueOrPullRequest | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getIssueOrPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			id,
			this.apiBaseUrl,
			{
				type: type,
			},
		);
	}

	/**
	 * One request per target, settled independently so one target's failure rejects only its own slot:
	 * provider-apis has no single pull request read for Bitbucket, so this uses our own.
	 */
	protected override async getProviderPullRequestsBatch(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { currentAccount?: { id: string; username?: string } } | undefined,
		_cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const api = await this.authenticationService.apis.bitbucket;
		if (api == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		return mapSettledBounded(coordinates, providerFanOutConcurrency, c =>
			api.getPullRequest(this, tokenWithInfo, c.owner, c.repo, String(c.number), this.apiBaseUrl, {
				currentAccount: options?.currentAccount,
				deferFailure: true,
				projection: 'batch',
			}),
		);
	}

	/**
	 * The cheap check behind the batch pull request read's etags: GitLens' own client lists each repository's pull
	 * requests by id, up to {@link bitbucketEtagFieldsMaxIds} in ONE request, where
	 * {@link getProviderPullRequestsBatch} sends one per target, and selects only the fields its rows' etags read.
	 * Each is converted as {@link fromBitbucketPullRequest} converts the full one, so both reads compute the same
	 * etag. A request that throws rejects only its own targets' slots.
	 *
	 * The full row reads neither a mergeability nor a check rollup, so its etag sees a pull request's state, draft
	 * flag, update time and head commit, plus its participants' review decision when included; the `mergeable` and
	 * `checks` includes add nothing and cost nothing.
	 */
	protected override async getProviderPullRequestsEtagFields(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { etagIncludes?: readonly PullRequestEtagInclude[] },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestEtagFields | undefined>[] | undefined> {
		const api = await this.authenticationService.apis.bitbucket;
		if (api == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const etagIncludes = options.etagIncludes ?? [];

		return readEtagFieldsByRepository(
			coordinates,
			bitbucketEtagFieldsMaxIds,
			(owner, repo, ids) =>
				api.getPullRequestsEtagFields(
					this,
					tokenWithInfo,
					owner,
					repo,
					ids,
					this.apiBaseUrl,
					{ etagIncludes: etagIncludes, deferFailure: true },
					cancellation,
				),
			node => toBitbucketPullRequestEtagFields(node, etagIncludes),
		);
	}

	/**
	 * One request per target, settled independently, through our own client: provider-apis' pull request list has
	 * no source-branch filter.
	 */
	protected override async getProviderPullRequestsForBranches(
		session: ProviderAuthenticationSession,
		targets: readonly { owner: string; repo: string; project?: string; branch: string; headOwner?: string }[],
		options: { currentAccount?: { id: string; username?: string }; limit: number },
		_cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<{ pullRequests: PullRequestShape[]; truncated: boolean }>[] | undefined> {
		const api = await this.authenticationService.apis.bitbucket;
		if (api == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		return mapSettledBounded(targets, providerFanOutConcurrency, t =>
			api.getPullRequestsForBranch(this, tokenWithInfo, t.owner, t.repo, t.branch, this.apiBaseUrl, {
				headOwner: t.headOwner,
				limit: options.limit,
				currentAccount: options.currentAccount,
				deferFailure: true,
			}),
		);
	}

	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getIssue(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			id,
			this.apiBaseUrl,
		);
	}

	protected override async getProviderPullRequestForBranch(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		branch: string,
		_options?: {
			avatarSize?: number;
			include?: PullRequestState[];
		},
	): Promise<PullRequest | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getPullRequestForBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			branch,
			this.apiBaseUrl,
		);
	}

	protected override async getProviderPullRequestsForCommits(
		session: ProviderAuthenticationSession,
		repo: { owner: string; repo: string; project?: string },
		shas: readonly string[],
		options: { mergeQueue?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const slots = await super.getProviderPullRequestsForCommits(session, repo, shas, options, cancellation);
		if (slots == null) return undefined;

		const api = await this.authenticationService.apis.bitbucket;
		const missing = slots.find(
			(slot): slot is PromiseRejectedResult & { reason: BitbucketCommitLinksAppMissingError } =>
				slot.status === 'rejected' && slot.reason instanceof BitbucketCommitLinksAppMissingError,
		);
		if (missing != null) {
			api?.notifyCommitLinksAppMissing(repo.owner, missing.reason.commitUrl);
		}

		const indexed =
			slots.some(slot => slot.status === 'fulfilled') ||
			api?.isRepositoryIndexed(toTokenWithInfo(this.id, session), repo.owner, repo.repo) === true;
		if (!indexed) return slots;

		return slots.map((slot): PromiseSettledResult<PullRequestShape | undefined> =>
			slot.status === 'rejected' && slot.reason instanceof BitbucketCommitNotFoundError
				? { status: 'fulfilled', value: undefined }
				: slot,
		);
	}

	protected override getCommitLookupBackoff(
		ex: unknown,
	): { scope: 'repository' | 'commit'; until?: number } | undefined {
		if (
			ex instanceof BitbucketCommitLinksAppMissingError ||
			ex instanceof BitbucketCommitPullRequestsUnindexedError
		) {
			return { scope: 'repository' };
		}

		return super.getCommitLookupBackoff(ex);
	}

	protected override stopsCommitFanOut(reason: unknown, answered: boolean): boolean {
		return (
			reason instanceof BitbucketCommitLinksAppMissingError ||
			reason instanceof BitbucketCommitPullRequestsUnindexedError ||
			super.stopsCommitFanOut(reason, answered)
		);
	}

	protected override getProviderPullRequestForCommitInBatch(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		rev: string,
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		return this.readPullRequestForCommit(session, repo, rev, true, cancellation);
	}

	protected override getProviderPullRequestForCommit(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		rev: string,
	): Promise<PullRequest | undefined> {
		return this.readPullRequestForCommit(session, repo, rev, false);
	}

	private async readPullRequestForCommit(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		rev: string,
		deferFailure: boolean,
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const api = await this.authenticationService.apis.bitbucket;
		if (api == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the pull requests of a commit');
		}

		return api.getPullRequestForCommit(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			rev,
			this.apiBaseUrl,
			{ deferFailure: deferFailure },
			cancellation,
		);
	}

	protected override async getProviderPullRequest(
		session: ProviderAuthenticationSession,
		resource: BitbucketRepositoryDescriptor,
		id: string,
	): Promise<PullRequest | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			resource.owner,
			resource.name,
			id,
			this.apiBaseUrl,
			{ projection: 'point' },
		);
	}

	protected override getProviderPullRequestIdentityFromMaybeUrl(search: string): PullRequestUrlIdentity | undefined {
		return getBitbucketPullRequestIdentityFromMaybeUrl(search, this.id);
	}

	protected override async getProviderRepositoryMetadata(
		session: ProviderAuthenticationSession,
		repo: BitbucketRepositoryDescriptor,
		cancellation?: AbortSignal,
	): Promise<RepositoryMetadata | undefined> {
		return (await this.authenticationService.apis.bitbucket)?.getRepositoryMetadata(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{ baseUrl: this.apiBaseUrl },
			cancellation,
		);
	}

	private _accounts: Map<string, Account | undefined> | undefined;
	protected override async getProviderCurrentAccount(
		session: ProviderAuthenticationSession,
	): Promise<Account | undefined> {
		const { accessToken } = session;
		this._accounts ??= new Map<string, Account | undefined>();

		const cachedAccount = this._accounts.get(accessToken);
		if (cachedAccount == null) {
			const api = await this.getProvidersApi();
			const user = await api.getCurrentUser(toTokenWithInfo(this.id, session));
			this._accounts.set(
				accessToken,
				user
					? {
							provider: this,
							id: user.id,
							name: user.name ?? undefined,
							email: user.email ?? undefined,
							avatarUrl: user.avatarUrl ?? undefined,
							username: user.username ?? undefined,
						}
					: undefined,
			);
		}

		return this._accounts.get(accessToken);
	}

	/** The profile request the account cache would otherwise answer; see `IntegrationBase.validateCredential`. */
	protected override async validateCredential(session: ProviderAuthenticationSession): Promise<void> {
		const api = await this.getProvidersApi();
		if ((await api.getCurrentUser(toTokenWithInfo(this.id, session))) == null) {
			throw new Error('Bitbucket did not confirm the credential');
		}
	}

	/**
	 * Bitbucket's `403` for a token missing the OAuth scopes a request needs, which a reconnect fixes by consenting to
	 * them again; see `IntegrationBase.isCredentialRefusal`.
	 */
	protected override isCredentialRefusal(refusal: ProviderRefusal): boolean {
		return refusal.status === 403 && /required privilege scopes/i.test(refusal.detail ?? '');
	}

	private _workspaces: Map<string, ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> | undefined> | undefined;
	private async getProviderResourcesForCurrentUser(
		session: ProviderAuthenticationSession,
		force: boolean = false,
	): Promise<ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> | undefined> {
		this._workspaces ??= new Map<string, ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> | undefined>();
		const { accessToken } = session;
		const cachedResources = this._workspaces.get(accessToken);
		if (cachedResources != null && !force) return cachedResources;

		const api = await this.getProvidersApi();
		const resources = await api.getBitbucketResourcesForCurrentUser(toTokenWithInfo(this.id, session));
		if (resources == null) return undefined;

		const values = resources.values.map(r => ({ ...r, key: r.id, name: r.name ?? r.slug }));
		const metadata = mergeCollectionMetadata(
			resources.metadata,
			resources.paging?.truncated === true ? { completeness: 'partial' } : undefined,
		);
		const result: ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> = {
			values: values,
			...(metadata != null ? { metadata: metadata } : {}),
		};

		// A partial workspace prefix is useful to the current read but must not become authoritative cache state:
		// a transient page-2 failure must be retried on the next call rather than hiding every later workspace
		// until disconnect.
		if (metadata == null || metadata.completeness === 'complete') {
			this._workspaces.set(accessToken, result);
		}
		return result;
	}

	protected override async getProviderOrganizationsForUser(
		session: ProviderAuthenticationSession,
	): Promise<ProviderHierarchyResult<ProviderOrganization> | undefined> {
		const workspaces = await this.getProviderResourcesForCurrentUser(session);
		if (workspaces == null) return undefined;

		return {
			values: workspaces.values.map(w => ({
				id: w.id,
				providerId: this.id,
				name: w.slug,
				url: `https://bitbucket.org/${w.slug}`,
			})),
			...(workspaces.metadata != null ? { metadata: workspaces.metadata } : {}),
		};
	}

	protected override async getProviderRepositoriesForOrg(
		session: ProviderAuthenticationSession,
		org: string,
		options?: { cursor?: string },
	): Promise<ProviderHierarchyResult<ProviderRepository> | undefined> {
		const api = await this.getProvidersApi();
		return api.getReposForBitbucketWorkspace(toTokenWithInfo(this.id, session), org, {
			cursor: options?.cursor,
		});
	}

	protected override async searchProviderMyPullRequests(
		session: ProviderAuthenticationSession,
		repos?: BitbucketRepositoryDescriptor[],
		_cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		if (repos != null) {
			// TODO: implement repos version
			return undefined;
		}

		const state = options?.state;
		const states = toProviderPullRequestStates(state);

		const api = await this.getProvidersApi();
		if (!api) {
			return undefined;
		}

		const user = await this.getProviderCurrentAccount(session);
		// `user.id` feeds both the authored workspace reads and the reviewer BBQL clause; guard on it so we
		// never issue requests/queries with an undefined uuid. `username` isn't used here, so don't gate on it.
		if (user?.id == null) return undefined;

		const workspacesResult = await this.getProviderResourcesForCurrentUser(session);
		if (workspacesResult == null) return undefined;

		const workspaces = workspacesResult.values;
		if (workspaces.length === 0) return [];

		const authoredPrs = workspaces.map(async ws => {
			const prs = await api.getBitbucketPullRequestsAuthoredByUserForWorkspace(
				toTokenWithInfo(this.id, session),
				user.id,
				ws.slug,
				{ states: states },
			);
			return prs?.data.map(pr => fromProviderPullRequest(pr, this, { projection: 'search' }));
		});

		if (!options?.includeReviewRequested) {
			return [
				...uniqueBy(
					await flatSettled(authoredPrs),
					pr => pr.url,
					(orig, _cur) => orig,
				),
			];
		}

		// Bitbucket's reviewing PRs require a repo-scoped BBQL query; keep that sweep opt-in so the default
		// "my pull requests" feed stays aligned with backends that only expose authored PRs.
		const stateClause =
			state === 'closed'
				? '(state="DECLINED" OR state="SUPERSEDED")'
				: state === 'merged'
					? 'state="MERGED"'
					: state === 'all'
						? undefined
						: 'state="OPEN"';

		const workspaceRepos = await this.getWorkspaceRepoInputs();
		if (workspaceRepos.length === 0) {
			return [
				...uniqueBy(
					await flatSettled(authoredPrs),
					pr => pr.url,
					(orig, _cur) => orig,
				),
			];
		}

		const reviewerClause = `reviewers.uuid="${user.id}"`;
		const reviewingPrs = api
			.getPullRequestsForRepos(toTokenWithInfo(this.id, session), workspaceRepos, {
				query: stateClause ? `${stateClause} AND ${reviewerClause}` : reviewerClause,
			})
			.then(r => r.values?.map(pr => fromProviderPullRequest(pr, this, { projection: 'search' })));

		return [
			...uniqueBy(
				await flatSettled([...authoredPrs, reviewingPrs]),
				pr => pr.url,
				(orig, _cur) => orig,
			),
		];
	}

	protected override async getProviderMyPullRequestsForUser(
		session: ProviderAuthenticationSession,
		options?: {
			state?: PullRequestStateFilter[];
			cursor?: string;
			includeReviewRequested?: boolean;
			filters?: PullRequestFilter[];
		},
	): Promise<ProviderApiPagedResult<ProviderPullRequest> | undefined> {
		const api = await this.getProvidersApi();
		const user = await this.getProviderCurrentAccount(session);
		if (user?.id == null) return undefined;

		const workspacesResult = await this.getProviderResourcesForCurrentUser(session);
		if (workspacesResult == null) return undefined;

		const workspaces = workspacesResult.values;
		if (workspaces.length === 0) {
			const incomplete =
				workspacesResult.metadata != null && workspacesResult.metadata.completeness !== 'complete';
			return {
				values: [],
				paging: { cursor: '{}', more: false, truncated: incomplete || undefined },
				...(workspacesResult.metadata != null ? { metadata: workspacesResult.metadata } : {}),
			};
		}

		// Account-wide "my PRs" for Bitbucket = the user's authored PRs across every workspace they belong to,
		// plus the PRs they've been requested to review. Bitbucket's cross-workspace read is per-workspace and
		// numbered-page, so drain each workspace fully (bounded by a defensive backstop) and concatenate.
		// There's no single cross-workspace cursor, so the aggregate is one page; `truncated` is set when a
		// workspace hit the backstop with more pages left, or when a workspace's read was dropped by a failure.
		const states = toProviderPullRequestStates(options?.state);
		const requested = options?.filters?.length ? new Set(options.filters) : undefined;
		const wantAuthored = requested == null || requested.has(PullRequestFilter.Author);
		const wantReviewRequested =
			requested?.has(PullRequestFilter.ReviewRequested) ?? options?.includeReviewRequested === true;
		const maxPagesPerWorkspace = 20;
		let truncated = workspacesResult.metadata != null && workspacesResult.metadata.completeness !== 'complete';
		// Structured per-scope failures from BOTH the authored and reviewer slices. A rejected scope is recorded
		// here (never re-thrown) so successful sibling workspaces/repos survive and the ProviderBackend facade
		// maps each failure to an actionable warning + `fetchFailed` (auth/rate-limit failures still drive
		// recovery through their warning kind, matching the SDK's own collect-across-scopes model).
		const failures: CollectionScopeFailure[] = [];
		let aggregateMetadata = workspacesResult.metadata;
		const absorbCollectionResult = (result: ProviderHierarchyResult<unknown>): void => {
			aggregateMetadata = mergeCollectionMetadata(aggregateMetadata, result.metadata);
			if (result.truncated || (result.metadata != null && result.metadata.completeness !== 'complete')) {
				truncated = true;
			}
		};
		const settled = wantAuthored
			? await Promise.allSettled(
					workspaces.map(async ws => {
						return collectProviderPagedResult(
							async cursor => {
								const result = await api.getBitbucketPullRequestsAuthoredByUserForWorkspace(
									toTokenWithInfo(this.id, session),
									user.id,
									ws.slug,
									{ states: states, page: parsePageCursor(cursor) },
								);
								if (result == null) return undefined;

								return {
									values: result.data,
									paging: {
										more: result.hasMore,
										cursor:
											result.hasMore && result.nextPage != null
												? toPageCursor(result.nextPage)
												: '{}',
									},
								};
							},
							maxPagesPerWorkspace,
							{ providerId: this.id, resourceId: ws.slug },
						);
					}),
				)
			: [];

		const prsByIdentity = new Map<string, ProviderPullRequest>();
		let unkeyedPullRequest = 0;
		const addPullRequest = (pr: ProviderPullRequest): void => {
			const key = getProviderPullRequestIdentity(pr) ?? `unkeyed:${unkeyedPullRequest++}`;
			if (!prsByIdentity.has(key)) {
				prsByIdentity.set(key, pr);
			}
		};
		// `allSettled` preserves order, so `settled[i]` is `workspaces[i]`. A rejected workspace becomes a
		// structured failure (attributed to its slug) instead of a generic truncation or a re-throw, preserving
		// every sibling workspace's authored PRs.
		settled.forEach((outcome, i) => {
			if (outcome.status !== 'fulfilled') {
				failures.push(this.toWorkspaceFailure(workspaces[i].slug, outcome.reason));
				return;
			}

			absorbCollectionResult(outcome.value);
			for (const pr of outcome.value.values) {
				addPullRequest(pr);
			}
		});

		// Bitbucket's account-wide (per-workspace) endpoint returns authored PRs only, and the SDK exposes no
		// workspace-level reviewer query — only a repo-scoped one. Adding the reviewer slice therefore requires
		// draining every workspace's full repo list and then a per-repo `getPullRequestsForRepo` with `reviewerId`
		// (O(workspaces × repos) requests), so keep it opt-in: gate it on `includeReviewRequested` so the default
		// sweep matches the gkcli baseline (authored PRs only, no reviewer fan-out) and a caller pays that cost
		// only when it deliberately asks for review-requested PRs.
		if (wantReviewRequested) {
			// Enumerate the account's repos by draining each resolved workspace's repository list, then drain the
			// real per-repo paged `getPullRequestsForRepo` for each repo with `reviewerId`, so review-requested PRs
			// aren't bounded to the currently-open remotes and a reviewer PR past the first page isn't dropped.
			// Structured per-scope failures are collected as CollectionScopeFailure so the ProviderBackend facade
			// maps them to actionable warnings (Step 3).
			const maxReposPagesPerWorkspace = 20;
			const maxPrPagesPerRepo = 20;
			// Bound concurrency: workspaces are few, so process them concurrently, but drain each workspace's repos
			// in a bounded batch rather than an unbounded Promise.all over every repo in every workspace.
			const repoBatchSize = 5;

			await Promise.all(
				workspaces.map(async ws => {
					let repos: ProviderRepository[];
					try {
						const discovered = await collectProviderPagedResult(
							cursor =>
								api.getReposForBitbucketWorkspace(toTokenWithInfo(this.id, session), ws.slug, {
									cursor: cursor,
								}),
							maxReposPagesPerWorkspace,
							{ providerId: this.id, resourceId: ws.slug },
						);
						repos = discovered.values;
						absorbCollectionResult(discovered);
					} catch (ex) {
						// Record the workspace as a structured failure and keep going: the failure metadata drives
						// the warning + `fetchFailed` + incompleteness for every kind (auth/rate-limit stay
						// actionable via their warning kind), so sibling workspaces' repos are still drained.
						failures.push(this.toWorkspaceFailure(ws.slug, ex));
						return;
					}

					const drained = await batchResults(repos, repoBatchSize, async repo => {
						const reviewing = await collectProviderPagedResult(
							cursor =>
								api.getPullRequestsForRepo(
									toTokenWithInfo(this.id, session),
									{ namespace: repo.namespace, name: repo.name },
									{ reviewerId: user.id, states: states, cursor: cursor },
								),
							maxPrPagesPerRepo,
							{
								providerId: this.id,
								resourceId: ws.slug,
								repositoryId: `${repo.namespace}/${repo.name}`,
							},
						);
						return { repo: repo, reviewing: reviewing };
					});

					for (let i = 0; i < drained.length; i++) {
						const outcome = drained[i];
						if (outcome.status !== 'fulfilled') {
							const repo = repos[i];
							failures.push(
								this.toRepositoryFailure(
									`${repo?.namespace ?? ws.slug}/${repo?.name ?? 'unknown'}`,
									outcome.reason,
								),
							);
							continue;
						}

						const { reviewing } = outcome.value;
						absorbCollectionResult(reviewing);
						for (const pr of reviewing.values) {
							addPullRequest(pr);
						}
					}
				}),
			);
		}

		// Every slice that ran (authored workspaces always, reviewer workspaces/repos when opted in) records its
		// per-scope rejections as structured failures instead of re-throwing: re-throwing would discard every
		// successful sibling's PRs. Auth/rate-limit failures stay actionable through the metadata (the facade maps
		// kind `authentication` → an `auth` warning, `rate-limit` → a `rate-limit` warning) while the survivors are
		// returned with `fetchFailed`.
		const metadata: CollectionMetadata | undefined = mergeCollectionMetadata(
			failures.length > 0 ? { completeness: 'partial', failures: failures } : undefined,
			aggregateMetadata,
		);

		return {
			values: [...prsByIdentity.values()],
			paging: { cursor: '{}', more: false, truncated: truncated || undefined },
			metadata: metadata,
		};
	}

	/** Classifies a caught workspace-scope error into a structured {@link CollectionScopeFailure}. */
	private toWorkspaceFailure(workspaceSlug: string, ex: unknown): CollectionScopeFailure {
		return toCollectionScopeFailure({ providerId: this.id, resourceId: workspaceSlug }, ex);
	}

	/** Classifies a caught repository-scope error into a structured {@link CollectionScopeFailure}. */
	private toRepositoryFailure(repositoryId: string, ex: unknown): CollectionScopeFailure {
		return toCollectionScopeFailure({ providerId: this.id, repositoryId: repositoryId }, ex);
	}

	protected override async searchProviderPullRequests(
		session: ProviderAuthenticationSession,
		searchQuery: string,
		repos?: BitbucketRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		if (cancellation?.aborted) throw new CancellationError();

		const api = await this.getProvidersApi();
		if (!api) return undefined;

		const workspaceRepos =
			repos != null
				? repos.map(r => ({ name: r.name, namespace: r.owner }))
				: await this.getWorkspaceRepoInputs();
		if (cancellation?.aborted) throw new CancellationError();
		// An explicitly-empty `repos` means "search these zero repos" -> no results; reserve `undefined`
		// ("scope couldn't be determined") for when no repos were requested and none were discovered.
		if (workspaceRepos.length === 0) return repos != null ? [] : undefined;

		const token = toTokenWithInfo(this.id, session);
		const states = toProviderPullRequestStates(options?.include);
		const providerPullRequests = await flatSettledOrThrow(
			workspaceRepos.map(async repo => {
				const result = await collectProviderPagedResult(cursor => {
					if (cancellation?.aborted) throw new CancellationError();

					return api.getPullRequestsForRepo(token, repo, {
						cursor: cursor,
						query: searchQuery,
						states: states,
					});
				});
				return result.values;
			}),
		);
		if (cancellation?.aborted) throw new CancellationError();

		return providerPullRequests.map(pr => fromProviderPullRequest(pr, this, { projection: 'text-search' }));
	}

	private async getWorkspaceRepoInputs(): Promise<{ name: string; namespace: string }[]> {
		const remotes = await this.ctx.repositories.getOpenRemotes();
		const inputs = await nonnullSettled(
			remotes.map(async (r: GitRemote) => {
				const integration = await this.authenticationService.getByRemote(r);
				if (integration !== this) return undefined;

				// Use the remote provider's parsing rather than splitting `r.path`, so adornments like a
				// trailing `.git` or extra path segments don't leak into the namespace/name.
				const namespace = r.provider?.owner;
				const name = r.provider?.repoName;
				return namespace != null && name != null ? { name: name, namespace: namespace } : undefined;
			}),
		);
		// Dedupe: a repo with multiple remotes (e.g. `origin` + `upstream`) can map to the same input,
		// which would otherwise fetch and return the same PRs more than once.
		return [...new Map(inputs.map(i => [`${i.namespace}/${i.name}`, i])).values()];
	}

	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		repos?: BitbucketRepositoryDescriptor[],
	): Promise<IssueShape[] | undefined> {
		// Bitbucket Cloud's legacy issues API is per-repo only — there is no account-wide search endpoint to
		// call, so an unscoped read can't be served. Returning undefined here would be indistinguishable from a
		// genuinely empty account; throw so the caller can surface this as a warning instead.
		if (repos == null || repos.length === 0) {
			throw new IntegrationReadUnavailableError(
				this.name,
				'there is no account-wide issue search — open a repository to list its issues.',
			);
		}

		const user = await this.getProviderCurrentAccount(session);
		if (user?.username == null) return undefined;

		const api = await this.authenticationService.apis.bitbucket;
		if (!api) return undefined;

		const issueResult = await flatSettled(
			repos.map(repo => {
				return api.getUsersIssuesForRepo(
					this,
					toTokenWithInfo(this.id, session),
					user.id,
					repo.owner,
					repo.name,
					this.apiBaseUrl,
				);
			}),
		);
		return issueResult;
	}

	/**
	 * Bitbucket is not an issue provider on the ProviderBackend surface: Bitbucket Cloud deprecated its issue
	 * tracker in favor of dedicated issue integrations (e.g. Jira). The legacy per-repo `getUsersIssuesForRepo`
	 * client is retained only for autolink/hover enrichment, not for the ProviderBackend issue reads, so the
	 * facade reports issues as unsupported rather than serving a deprecated, partial source.
	 */
	override get supportsIssues(): boolean {
		return false;
	}

	private readonly storagePrefix = 'bitbucket';
	protected override async providerOnConnect(): Promise<void> {
		if (this._session == null) return;

		const accountStorageKey = md5(this._session.accessToken);

		const storedAccount = this.ctx.storage.get(`${this.storagePrefix}:${accountStorageKey}:account`);
		const storedWorkspaces = this.ctx.storage.get(`${this.storagePrefix}:${accountStorageKey}:workspaces`);

		let account: Account | undefined = storedAccount?.data ? { ...storedAccount.data, provider: this } : undefined;

		const storedWorkspacesData = storedWorkspaces?.data as
			| ProviderApiCollectionResult<BitbucketWorkspaceDescriptor>
			| BitbucketWorkspaceDescriptor[]
			| undefined;
		let workspaces: ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> | undefined;
		if (
			!Array.isArray(storedWorkspacesData) &&
			Array.isArray(storedWorkspacesData?.values) &&
			(storedWorkspacesData.metadata == null || storedWorkspacesData.metadata.completeness === 'complete')
		) {
			workspaces = {
				values: storedWorkspacesData.values.map((o: BitbucketWorkspaceDescriptor) => ({ ...o })),
				...(storedWorkspacesData.metadata != null ? { metadata: storedWorkspacesData.metadata } : {}),
			};
		}

		if (storedAccount == null) {
			account = await this.getProviderCurrentAccount(this._session);
			if (account != null) {
				// Clear all other stored workspaces and repositories and accounts when our session changes
				await this.ctx.storage.deleteWithPrefix(this.storagePrefix);
				await this.ctx.storage.store(`${this.storagePrefix}:${accountStorageKey}:account`, {
					v: 1,
					timestamp: Date.now(),
					data: {
						id: account.id,
						name: account.name,
						email: account.email,
						avatarUrl: account.avatarUrl,
						username: account.username,
					},
				});
			}
		}
		this._accounts ??= new Map<string, Account | undefined>();
		this._accounts.set(this._session.accessToken, account);

		if (workspaces == null) {
			const discovered = await this.getProviderResourcesForCurrentUser(this._session, true);
			if (discovered?.metadata == null || discovered.metadata.completeness === 'complete') {
				workspaces = discovered;
				if (workspaces != null) {
					await this.ctx.storage.store(`${this.storagePrefix}:${accountStorageKey}:workspaces`, {
						v: 2,
						timestamp: Date.now(),
						data: workspaces,
					});
				}
			}
		}
		if (workspaces != null) {
			this._workspaces ??= new Map<
				string,
				ProviderApiCollectionResult<BitbucketWorkspaceDescriptor> | undefined
			>();
			this._workspaces.set(this._session.accessToken, workspaces);
		}
	}

	protected override providerOnDisconnect(): void {
		this._accounts = undefined;
		this._workspaces = undefined;
	}
}
