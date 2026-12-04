import { captureReadNodes, copyReadProvenance, createReadCapture } from '@gitkraken/provider-apis/read-provenance';
import * as l10n from '@vscode/l10n';
import { reportRequestFailure, takeDeferredRequestFailure } from '@gitlens/git/errors.js';
import type { Account } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { PullRequestState } from '@gitlens/git/models/pullRequest.js';
import type { Provider } from '@gitlens/git/models/remoteProvider.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import { AbortAggregate, CancellationError, isCancellationError, raceWithSignal } from '@gitlens/utils/cancellation.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { mapSettledBounded } from '@gitlens/utils/promise.js';
import { maybeStopWatch } from '@gitlens/utils/stopwatch.js';
import { equalsIgnoreCase } from '@gitlens/utils/string.js';
import { joinUriPath, parseUri } from '@gitlens/utils/uri.js';
import type { ProviderAuthenticationSession, TokenWithInfo } from '../../authentication/models.js';
import type { IntegrationServiceContext } from '../../context.js';
import {
	AuthenticationError,
	AuthenticationErrorReason,
	isRateLimitResponse,
	LookupBackedOffError,
	ProviderFetchError,
	RequestClientError,
	RequestNotFoundError,
	RequestRateLimitError,
	toRateLimitError,
} from '../../errors.js';
import type { GitLabIssueWriteScope } from '../../models/gitlabIssueWrites.js';
import type { IssueEtagInclude, PullRequestEtagInclude } from '../../reads/etag.js';
import { FailureBackoff } from '../../utils/failureBackoff.js';
import type { ProviderApiConfig } from '../apiConfig.js';
import { baseProviderApiConfig } from '../apiConfig.js';
import { isNotFoundResponse } from '../providerErrors.js';
import { providerFanOutConcurrency, selectBranchPullRequests } from '../utils/providerPaging.js';
import type { GitLabUser } from './gitlab.utils.js';
import { selectGitLabUserForCommit } from './gitlab.utils.js';
import type {
	GitLabCommit,
	GitLabIssue,
	GitLabIssueEtagNode,
	GitLabMergeRequest,
	GitLabMergeRequestEtagNode,
	GitLabMergeRequestFull,
	GitLabMergeRequestREST,
	GitLabMergeRequestState,
	GitLabProjectREST,
	GitLabSshKey,
} from './models.js';
import {
	fromGitLabMergeRequest,
	fromGitLabMergeRequestREST,
	fromGitLabMergeRequestState,
	getRepoName,
	getRepoNamespace,
	gitLabEtagFieldsMaxIids,
	toGitLabMergeRequestState,
} from './models.js';
import { GitLabWriteTransport } from './writeTransport.js';

// drop it as soon as we switch to @gitkraken/providers-api
const gitlabUserIdPrefix = 'gid://gitlab/User/';
const gitlabMergeRequestIdPrefix = 'gid://gitlab/MergeRequest/';

function buildGitLabUserId(id: string | number | undefined): string | undefined {
	return typeof id === 'string' && id?.startsWith(gitlabUserIdPrefix)
		? id.substring(gitlabUserIdPrefix.length)
		: String(id);
}

/** Merge requests one search returns; a bigger amount exceeds the max GraphQL complexity of the detail query. */
const searchPageSize = 20;

/**
 * Merge requests taken best-ranked first across `lists` (each already in rank order), skipping a repeated id,
 * up to `limit`.
 */
function interleaveByRank(
	lists: readonly (readonly GitLabMergeRequestREST[])[],
	limit: number,
): GitLabMergeRequestREST[] {
	const seen = new Set<number>();
	const merged: GitLabMergeRequestREST[] = [];
	const longest = Math.max(0, ...lists.map(l => l.length));
	for (let rank = 0; rank < longest; rank++) {
		for (const list of lists) {
			const mr = list[rank];
			if (mr == null || seen.has(mr.id)) continue;

			if (merged.length >= limit) return merged;

			seen.add(mr.id);
			merged.push(mr);
		}
	}
	return merged;
}

interface ProjectLookupCallers {
	backoff: boolean;
	reportFailure: boolean;
}

interface ProjectLookupBackoffs {
	readonly failed: FailureBackoff;
	readonly refused: FailureBackoff;
}

function isRefusedProjectLookup(ex: unknown): boolean {
	return ex instanceof AuthenticationError && ex.reason !== AuthenticationErrorReason.Forbidden;
}

export class GitLabApi implements Disposable {
	private readonly _disposable: Disposable | undefined;
	private _projectIds = new Map<string, Promise<string | undefined>>();
	private readonly _projectLookupCallers = new WeakMap<Promise<string | undefined>, ProjectLookupCallers>();
	private readonly _projectLookupAborts = new WeakMap<Promise<string | undefined>, AbortAggregate>();
	private _projectLookupBackoffs = new WeakMap<Provider, ProjectLookupBackoffs>();
	private _reauthenticationPrompted = new Set<string>();

	constructor(private readonly config: ProviderApiConfig) {
		this._disposable = config.onConfigChanged?.(() => this.resetCaches());
	}

	getWriteTransport<S extends GitLabIssueWriteScope>(
		scope: S,
		session: ProviderAuthenticationSession,
		isCurrent: () => Promise<boolean>,
		isRetired: () => boolean,
	): GitLabWriteTransport<S> {
		return new GitLabWriteTransport(this.config, scope, session, isCurrent, isRetired);
	}

	dispose(): void {
		this._disposable?.dispose();
	}

	clearProjectLookupBackoff(provider: Provider): void {
		this._projectLookupBackoffs.delete(provider);
	}

	private resetCaches(): void {
		this._projectIds.clear();
		this._projectLookupBackoffs = new WeakMap();
		this._reauthenticationPrompted.clear();
	}

	private getProjectLookupBackoffs(provider: Provider): ProjectLookupBackoffs {
		let backoffs = this._projectLookupBackoffs.get(provider);
		if (backoffs == null) {
			backoffs = { failed: new FailureBackoff(), refused: new FailureBackoff() };
			this._projectLookupBackoffs.set(provider, backoffs);
		}
		return backoffs;
	}

	@trace({
		args: (provider, token, owner, repo, rev) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			rev: rev,
		}),
	})
	async getAccountForCommit(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		rev: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
		},
		cancellation?: AbortSignal,
	): Promise<Account | undefined> {
		const scope = getScopedLogger();

		const projectId = await this.getProjectId(provider, token, owner, repo, options?.baseUrl, cancellation);
		if (!projectId) return undefined;

		try {
			const commit = await this.request<GitLabCommit>(
				provider,
				token,
				options?.baseUrl,
				`v4/projects/${projectId}/repository/commits/${rev}?stats=false`,
				{
					method: 'GET',
					// ...options,
				},
				cancellation,
				scope,
			);

			let users = await this.findUser(provider, token, commit.author_name, options, cancellation);
			let user = selectGitLabUserForCommit(users, commit.author_name, commit.author_email);

			// If the name search was ambiguous (multiple users share the name), try an email-scoped search to
			// disambiguate before giving up — otherwise we'd show a stranger's avatar (see #2205)
			if (user == null && commit.author_email) {
				const exactNameMatches = users.filter(u => equalsIgnoreCase(u.name, commit.author_name)).length;
				if (exactNameMatches > 1) {
					users = await this.findUser(provider, token, commit.author_email, options, cancellation);
					user = selectGitLabUserForCommit(users, commit.author_name, commit.author_email);
				}
			}

			if (user == null) return undefined;

			// If the avatarUrl is a relative URL, make it absolute using the webUrl (assuming the webUrl is the root URL with the username tacked on)
			if (user.avatarUrl && !/^([a-zA-Z][\w+.-]+):/.test(user.avatarUrl)) {
				user.avatarUrl = joinUriPath(parseUri(user.webUrl), '..', user.avatarUrl).toString();
			}

			return {
				provider: provider,
				id: String(user.id),
				name: user.name || undefined,
				email: commit.author_email || undefined,
				avatarUrl: user.avatarUrl || undefined,
				username: user.username || undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, _owner, _repo, email) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			email: email,
		}),
	})
	async getAccountForEmail(
		provider: Provider,
		token: TokenWithInfo,
		_owner: string,
		_repo: string,
		email: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		const scope = getScopedLogger();

		try {
			const [user] = await this.findUser(provider, token, email, options);
			if (user == null) return undefined;

			return {
				provider: provider,
				id: String(user.id),
				name: user.name || undefined,
				email: user.publicEmail || undefined,
				avatarUrl: user.avatarUrl || undefined,
				username: user.username || undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, userId) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			userId: userId,
		}),
	})
	async getUserSigningKeys(
		provider: Provider,
		token: TokenWithInfo,
		userId: string | number,
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<GitLabSshKey[]> {
		const scope = getScopedLogger();

		// SSH keys are public, so this works for any user with the current token (covered by the `read_user` scope).
		try {
			const keys = await this.request<GitLabSshKey[]>(
				provider,
				token,
				options?.baseUrl,
				`v4/users/${userId}/keys`,
				{ method: 'GET' },
				cancellation,
				scope,
			);
			// Exclude auth-only keys — only signing-capable keys belong in an allowed_signers file.
			return keys?.filter(k => k.usage_type === 'signing' || k.usage_type === 'auth_and_signing') ?? [];
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			this.handleException(ex, provider, scope);
			return [];
		}
	}

	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getDefaultBranch(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		options?: {
			baseUrl?: string;
		},
		cancellation?: AbortSignal,
	): Promise<DefaultBranch | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: {
				project:
					| {
							repository: { rootRef: string } | null | undefined;
					  }
					| null
					| undefined;
			};
		}

		try {
			const query = `query getDefaultBranch(
	$fullPath: ID!
) {
	project(fullPath: $fullPath) {
		repository {
			rootRef
		}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				{
					fullPath: `${owner}/${repo}`,
				},
				cancellation,
				scope,
			);

			const defaultBranch = rsp?.data?.project?.repository?.rootRef ?? undefined;
			if (defaultBranch == null) return undefined;

			return {
				provider: provider,
				name: defaultBranch,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, number) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			number: number,
		}),
	})
	async getIssueOrPullRequest(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		number: number,
		options?: {
			baseUrl?: string;
		},
		cancellation?: AbortSignal,
	): Promise<IssueOrPullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: {
				project: {
					mergeRequest: GitLabMergeRequest | null;
					issue: GitLabIssue | null;
				} | null;
			};
		}

		try {
			const query = `query getIssueOrMergeRequest(
	$fullPath: ID!
	$iid: String!
) {
	project(fullPath: $fullPath) {
		mergeRequest(iid: $iid) {
			author {
				id
				name
				avatarUrl
				webUrl
			}
			iid
			title
			description
			state
			createdAt
			updatedAt
			mergedAt
			webUrl
		}
		issue(iid: $iid) {
			author {
				id
				name
				avatarUrl
				webUrl
			}
			iid
			title
			description
			state
			createdAt
			updatedAt
			closedAt
			webUrl
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				{
					fullPath: `${owner}/${repo}`,
					iid: String(number),
				},
				cancellation,
				scope,
			);

			if (rsp?.data?.project?.issue != null) {
				const issue = rsp.data.project.issue;
				const result: IssueOrPullRequest = {
					provider: provider,
					type: 'issue',
					id: issue.iid,
					nodeId: undefined,
					createdDate: new Date(issue.createdAt),
					updatedDate: new Date(issue.updatedAt),
					title: issue.title,
					closed: issue.state === 'closed',
					closedDate: issue.closedAt == null ? undefined : new Date(issue.closedAt),
					url: issue.webUrl,
					state: issue.state === 'locked' ? 'closed' : issue.state,
				};
				return copyReadProvenance(result, issue);
			}

			if (rsp?.data?.project?.mergeRequest != null) {
				const mergeRequest = rsp.data.project.mergeRequest;
				const result: IssueOrPullRequest = {
					provider: provider,
					type: 'pullrequest',
					id: mergeRequest.iid,
					nodeId: undefined,
					createdDate: new Date(mergeRequest.createdAt),
					updatedDate: new Date(mergeRequest.updatedAt),
					title: mergeRequest.title,
					closed: mergeRequest.state === 'closed',
					// TODO@eamodio this isn't right, but GitLab doesn't seem to provide a closedAt on merge requests in GraphQL
					closedDate: mergeRequest.state === 'closed' ? new Date(mergeRequest.updatedAt) : undefined,
					url: mergeRequest.webUrl,
					state: mergeRequest.state === 'locked' ? 'closed' : mergeRequest.state,
				};
				return copyReadProvenance(result, mergeRequest);
			}

			return undefined;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Whether `owner/repo` has issue `iid`. Strict like {@link getPullRequest}'s `strict`: `false` only for a `null`
	 * project or issue, which is how GitLab's GraphQL answers a missing one; GraphQL `errors`, an empty response and
	 * any HTTP error (a 404 means a wrong endpoint) all throw instead of reading as absent.
	 */
	@trace({
		args: (provider, token, owner, repo, iid) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			iid: iid,
		}),
	})
	async hasIssue(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		iid: number,
		options: { baseUrl?: string; deferFailure?: boolean },
		cancellation?: AbortSignal,
	): Promise<boolean> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: { project: { issue: { iid: string } | null } | null } | null;
		}

		try {
			const query = `query hasIssue(
	$fullPath: ID!
	$iid: String!
) {
	project(fullPath: $fullPath) {
		issue(iid: $iid) {
			iid
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options.baseUrl,
				query,
				{ fullPath: `${owner}/${repo}`, iid: String(iid) },
				cancellation,
				scope,
				options.deferFailure,
			);
			if (rsp?.data == null) throw new Error('GitLab returned no data for the issue');

			return rsp.data.project?.issue != null;
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, branch) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branch: branch,
		}),
	})
	async getPullRequestForBranch(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		branch: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			include?: GitLabMergeRequestState[];
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: {
				project: {
					mergeRequests?: {
						nodes: GitLabMergeRequest[];
					} | null;
					opened?: {
						nodes: GitLabMergeRequest[];
					} | null;
					closed?: {
						nodes: GitLabMergeRequest[];
					} | null;
					merged?: {
						nodes: GitLabMergeRequest[];
					} | null;
				} | null;
			};
		}

		try {
			const fragment = `
			nodes {
				iid
				author {
					id
					name
					avatarUrl
					webUrl
				}
				title
				description
				state
				createdAt
				updatedAt
				mergedAt
				webUrl
			}`;

			const query = `query getMergeRequestForBranch(
	$fullPath: ID!
	$branches: [String!]
) {
	project(fullPath: $fullPath) {
		${
			options?.include == null
				? `mergeRequests(sourceBranches: $branches sort: UPDATED_DESC first: 1) {
			${fragment}
		}`
				: ''
		}
		${
			options?.include?.includes('opened')
				? `opened: mergeRequests(sourceBranches: $branches state: opened sort: UPDATED_DESC first: 1) {
			${fragment}
		}`
				: ''
		}
		${
			options?.include?.includes('merged')
				? `merged: mergeRequests(sourceBranches: $branches state: merged sort: UPDATED_DESC first: 1) {
			${fragment}
		}`
				: ''
		}
		${
			options?.include?.includes('closed')
				? `closed: mergeRequests(sourceBranches: $branches state: closed sort: UPDATED_DESC first: 1) {
			${fragment}
		}`
				: ''
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				{
					fullPath: `${owner}/${repo}`,
					branches: [branch],
					state: options?.include,
				},
				cancellation,
				scope,
			);

			let pr: GitLabMergeRequest | undefined;

			if (options?.include == null) {
				pr = rsp?.data?.project?.mergeRequests?.nodes?.[0];
			} else {
				for (const state of options.include) {
					let mr;
					if (state === 'opened') {
						mr = rsp?.data?.project?.opened?.nodes?.[0];
					} else if (state === 'merged') {
						mr = rsp?.data?.project?.merged?.nodes?.[0];
					} else if (state === 'closed') {
						mr = rsp?.data?.project?.closed?.nodes?.[0];
					}

					if (mr != null && (pr == null || new Date(mr.updatedAt) > new Date(pr.updatedAt))) {
						pr = mr;
					}
				}
			}

			if (pr == null) return undefined;

			// A caller holding a remote's descriptor split a nested group at its first slash.
			const fullPath = `${owner}/${repo}`;
			const result = new PullRequest(
				provider,
				{
					id: buildGitLabUserId(pr.author?.id) ?? '',
					// An absent author stays absent: no `'Unknown'` name a consumer can't tell from a real one, and no
					// `''` url/avatar that passes a presence check and renders as a link to nowhere. Matches
					// `fromProviderAccount`/`toIssueShape`.
					name: pr.author?.name ?? undefined,
					avatarUrl: pr.author?.avatarUrl ?? undefined,
					url: pr.author?.webUrl ?? undefined,
				},
				// oxlint-disable-next-line typescript/no-unnecessary-type-conversion
				String(pr.iid),
				undefined,
				pr.title,
				pr.webUrl,
				{ owner: getRepoNamespace(fullPath), repo: getRepoName(fullPath) },
				fromGitLabMergeRequestState(pr.state),
				new Date(pr.createdAt),
				new Date(pr.updatedAt),
				// TODO@eamodio this isn't right, but GitLab doesn't seem to provide a closedAt on merge requests in GraphQL
				pr.state !== 'closed' ? undefined : new Date(pr.updatedAt),
				pr.mergedAt == null ? undefined : new Date(pr.mergedAt),
				undefined, // mergeableState
				undefined, // viewerCanUpdate
				undefined, // refs
				undefined, // isDraft
				undefined, // additions
				undefined, // deletions
				undefined, // commentsCount
				undefined, // thumbsUpCount
				undefined, // reviewDecision
				undefined, // reviewRequests
				undefined, // latestReviews
				undefined, // assignees
				undefined, // statusCheckRollupState
				undefined, // project
				undefined, // version
				undefined, // commitCount
				undefined, // stack
				undefined, // filesChanged
				undefined, // body
				undefined, // number
				undefined, // authoredByMe
				'point',
			);
			return copyReadProvenance(result, pr);
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, rev) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			rev: rev,
		}),
	})
	async getPullRequestForCommit(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		rev: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			/**
			 * For a batch read: a failed request throws without the re-authentication prompt, which the batch settles
			 * once for the whole call (a missing project or commit still answers `undefined`), and the batch reports a
			 * server error once rather than each request showing its own.
			 */
			deferFailure?: boolean;
			backoff?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		const projectId = await this.getProjectId(provider, token, owner, repo, options?.baseUrl, cancellation, {
			strict: true,
			backoff: options?.backoff ?? !options?.deferFailure,
			deferFailure: options?.deferFailure,
		});
		if (!projectId) return undefined;

		try {
			const mrs = await this.request<GitLabMergeRequestREST[]>(
				provider,
				token,
				options?.baseUrl,
				`v4/projects/${projectId}/repository/commits/${rev}/merge_requests`,
				{
					method: 'GET',
					// ...options,
				},
				cancellation,
				scope,
				options?.deferFailure,
			);
			if (mrs == null || mrs.length === 0) return undefined;

			if (mrs.length > 1) {
				mrs.sort(
					(a, b) =>
						(a.state === 'opened' ? -1 : 1) - (b.state === 'opened' ? -1 : 1) ||
						new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
				);
			}

			// A caller holding a remote's descriptor split a nested group at its first slash.
			const fullPath = `${owner}/${repo}`;
			return fromGitLabMergeRequestREST(
				mrs[0],
				provider,
				{ owner: getRepoNamespace(fullPath), repo: getRepoName(fullPath) },
				'point',
			);
		} catch (ex) {
			if (options?.deferFailure) {
				if (isNotFoundResponse(ex)) return undefined;

				scope?.error(ex);
				throw ex;
			}

			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, id) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			id: id,
		}),
	})
	async getPullRequest(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		id: number,
		options?: {
			baseUrl?: string;
			/**
			 * Returns `undefined` only for a `null` project or merge request, which is how GitLab's GraphQL
			 * answers a missing one. A thrown not-found or an empty response means the endpoint is wrong, so
			 * both throw instead of reading as absent.
			 */
			strict?: boolean;
			deferFailure?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: {
				project: {
					mergeRequest: GitLabMergeRequestFull | null;
				} | null;
			};
		}

		try {
			const query = `query getMergeRequest(
	$fullPath: ID!
	$iid: String!
) {
	project(fullPath: $fullPath) {
		mergeRequest(iid: $iid) {
			id,
			iid
			state,
			author {
				id
				name
				avatarUrl
				webUrl
			}
			diffRefs {
				baseSha
				headSha
			}
			title
			description
			webUrl
			createdAt
			updatedAt
			mergedAt
			targetBranch
			sourceBranch
			project {
				id
				fullPath
				webUrl
			}
			sourceProject {
				id
				fullPath
				webUrl
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				{
					fullPath: `${owner}/${repo}`,
					iid: String(id),
				},
				cancellation,
				scope,
				options?.deferFailure,
			);

			if (rsp?.data == null) {
				if (options?.strict) throw new Error('GitLab returned no data for the merge request');

				return undefined;
			}

			if (rsp.data.project?.mergeRequest == null) return undefined;

			const pr = rsp.data.project.mergeRequest;
			return fromGitLabMergeRequest(pr, provider, 'point');
		} catch (ex) {
			if (!options?.strict && ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The iids of the merge requests into `owner/repo` whose source is `branch`, in any state, newest first, at most
	 * `limit`: from the project itself when `headOwner` is omitted, otherwise from a fork in the `headOwner`
	 * namespace. Only the iids, so a caller resolves the rows through the same read as its by-number lookups.
	 *
	 * Keyed on the source branch NAME, so a merged request whose branch was deleted still matches. Strict like
	 * {@link getPullRequest}'s `strict`: an empty list means GitLab answered, a `null` project included; a 404 or
	 * an empty response means the endpoint is wrong and throws. Requests from a deleted fork carry no source
	 * project and so match nothing.
	 */
	@trace({
		args: (provider, token, owner, repo, branch) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branch: branch,
		}),
	})
	async getPullRequestNumbersForBranch(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		branch: string,
		options: { baseUrl?: string; headOwner?: string; limit: number; deferFailure?: boolean },
		cancellation?: AbortSignal,
	): Promise<{ numbers: number[]; truncated: boolean }> {
		const scope = getScopedLogger();

		interface MergeRequestHead {
			iid: string;
			updatedAt: string;
			sourceBranch: string;
			project: { id: string };
			sourceProject: { id: string; fullPath: string } | null;
		}

		interface QueryResult {
			data: {
				project: {
					mergeRequests: {
						count: number;
						pageInfo: { hasNextPage: boolean };
						nodes: MergeRequestHead[];
					} | null;
				} | null;
			} | null;
		}

		try {
			const query = `query getMergeRequestsForBranch(
	$fullPath: ID!
	$branches: [String!]
	$limit: Int!
) {
	project(fullPath: $fullPath) {
		mergeRequests(sourceBranches: $branches, state: all, sort: UPDATED_DESC, first: $limit) {
			count
			pageInfo {
				hasNextPage
			}
			nodes {
				iid
				updatedAt
				sourceBranch
				project {
					id
				}
				sourceProject {
					id
					fullPath
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options.baseUrl,
				query,
				{ fullPath: `${owner}/${repo}`, branches: [branch], limit: options.limit },
				cancellation,
				scope,
				options.deferFailure,
			);
			if (rsp?.data == null) throw new Error('GitLab returned no data for the merge requests by branch');

			const project = rsp.data.project;
			if (project == null) return { numbers: [], truncated: false };

			const connection = project.mergeRequests;
			if (connection == null) {
				throw new Error(`GitLab returned no merge requests for ${owner}/${repo}:${branch}`);
			}

			const headOwner = options.headOwner;
			const { values, truncated } = selectBranchPullRequests(connection.nodes, {
				matchesHead: mr => {
					if (mr.sourceBranch !== branch || mr.sourceProject == null) return false;
					if (headOwner == null) return mr.sourceProject.id === mr.project.id;

					return (
						mr.sourceProject.id !== mr.project.id &&
						equalsIgnoreCase(getRepoNamespace(mr.sourceProject.fullPath), headOwner)
					);
				},
				updatedAt: mr => Date.parse(mr.updatedAt),
				map: mr => {
					const iid = Number(mr.iid);
					if (!Number.isSafeInteger(iid)) throw new Error(`GitLab returned a merge request iid '${mr.iid}'`);

					return iid;
				},
				limit: options.limit,
				more: connection.pageInfo.hasNextPage || connection.count > connection.nodes.length,
			});
			return { numbers: values, truncated: truncated };
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The change state of merge requests `iids` in `fullPath` — the cheap check behind the batch pull request read's
	 * etags. Selects only what provider-apis' `getPullRequestForRepo` maps into a full row's etag inputs, plus the
	 * fields of each of `options.etagIncludes`, in ONE request for up to {@link gitLabEtagFieldsMaxIids} iids. One
	 * entry per input iid, in order; `undefined` is a PROVEN ABSENCE (see {@link getEtagFieldsByIid}).
	 */
	@trace({
		args: (provider, token, fullPath, iids) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			fullPath: fullPath,
			iids: iids.length,
		}),
	})
	async getMergeRequestsEtagFields(
		provider: Provider,
		token: TokenWithInfo,
		fullPath: string,
		iids: readonly number[],
		options: { baseUrl?: string; etagIncludes: readonly PullRequestEtagInclude[]; deferFailure?: boolean },
		cancellation?: AbortSignal,
	): Promise<(GitLabMergeRequestEtagNode | undefined)[]> {
		const scope = getScopedLogger();

		const selections = ['iid', 'state', 'draft', 'updatedAt', 'diffRefs { headSha }'];
		if (options.etagIncludes.includes('mergeable')) {
			selections.push('mergeStatusEnum');
		}
		if (options.etagIncludes.includes('reviewDecision')) {
			selections.push('reviewers { nodes { mergeRequestInteraction { reviewState } } }');
		}
		if (options.etagIncludes.includes('checks')) {
			selections.push('headPipeline { stages { nodes { jobs { nodes { status allowFailure } } } } }');
		}

		try {
			const query = `query getMergeRequestsEtagFields(
	$fullPath: ID!
	$iids: [String!]
	$first: Int!
) {
	project(fullPath: $fullPath) {
		mergeRequests(iids: $iids, state: all, first: $first) {
			pageInfo {
				hasNextPage
			}
			nodes {
				${selections.join('\n\t\t\t\t')}
			}
		}
	}
}`;

			return await this.getEtagFieldsByIid<GitLabMergeRequestEtagNode>(
				provider,
				token,
				options.baseUrl,
				query,
				'mergeRequests',
				fullPath,
				iids,
				cancellation,
				scope,
				options.deferFailure,
			);
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The change state of issues `iids` in `fullPath` — the cheap check behind the batch issue read's etags — selecting
	 * only what provider-apis' issue read maps into a full row's etag inputs, plus the field of each of
	 * `options.etagIncludes`, in ONE request for up to {@link gitLabEtagFieldsMaxIids} iids. One entry per input iid,
	 * in order; `undefined` is a PROVEN ABSENCE (see {@link getEtagFieldsByIid}).
	 */
	@trace({
		args: (provider, token, fullPath, iids) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			fullPath: fullPath,
			iids: iids.length,
		}),
	})
	async getIssuesEtagFields(
		provider: Provider,
		token: TokenWithInfo,
		fullPath: string,
		iids: readonly number[],
		options: { baseUrl?: string; etagIncludes: readonly IssueEtagInclude[]; deferFailure?: boolean },
		cancellation?: AbortSignal,
	): Promise<(GitLabIssueEtagNode | undefined)[]> {
		const scope = getScopedLogger();

		const selections = ['iid', 'closedAt', 'updatedAt'];
		if (options.etagIncludes.includes('reactions')) {
			selections.push('upvotes');
		}

		try {
			const query = `query getIssuesEtagFields(
	$fullPath: ID!
	$iids: [String!]
	$first: Int!
) {
	project(fullPath: $fullPath) {
		issues(iids: $iids, state: all, first: $first) {
			pageInfo {
				hasNextPage
			}
			nodes {
				${selections.join('\n\t\t\t\t')}
			}
		}
	}
}`;

			return await this.getEtagFieldsByIid<GitLabIssueEtagNode>(
				provider,
				token,
				options.baseUrl,
				query,
				'issues',
				fullPath,
				iids,
				cancellation,
				scope,
				options.deferFailure,
			);
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Runs an etag read's `query` and maps its `connection`'s nodes back to `iids`, positionally.
	 *
	 * Strict like {@link getPullRequest}'s `strict`: an iid is absent only when the project is `null`, or when it is
	 * missing from a complete page of an error-free reply — the answers that prove a miss to the full read's own
	 * confirming read. GraphQL `errors`, an empty response, a `null` connection, a page that has more and any HTTP
	 * error (a 404 means a wrong endpoint) throw instead. The query asks for `state: all`, so no default state filter
	 * can hide a closed or merged item and have it read as missing.
	 */
	private async getEtagFieldsByIid<T extends { iid: string }>(
		provider: Provider,
		token: TokenWithInfo,
		baseUrl: string | undefined,
		query: string,
		connection: 'mergeRequests' | 'issues',
		fullPath: string,
		iids: readonly number[],
		cancellation: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
		deferFailure: boolean | undefined,
	): Promise<(T | undefined)[]> {
		if (!iids.length) return [];
		if (iids.length > gitLabEtagFieldsMaxIids) {
			throw new Error(`Cannot read more than ${gitLabEtagFieldsMaxIids} GitLab iids in one request`);
		}

		interface QueryResult {
			data: {
				project: Partial<
					Record<'mergeRequests' | 'issues', { pageInfo: { hasNextPage: boolean }; nodes: T[] } | null>
				> | null;
			} | null;
		}

		const rsp = await this.graphql<QueryResult>(
			provider,
			token,
			baseUrl,
			query,
			{ fullPath: fullPath, iids: iids.map(String), first: iids.length },
			cancellation,
			scope,
			deferFailure,
		);
		if (rsp?.data == null) throw new Error(`GitLab returned no data for the ${connection} of ${fullPath}`);

		const project = rsp.data.project;
		if (project == null) return iids.map(() => undefined);

		const page = project[connection];
		if (page?.nodes == null) throw new Error(`GitLab returned no ${connection} for ${fullPath}`);
		if (page.pageInfo.hasNextPage) throw new Error(`GitLab returned a partial page of ${connection}`);

		const byIid = new Map(page.nodes.map(node => [node.iid, node]));
		return iids.map(iid => byIid.get(String(iid)));
	}

	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getRepositoryMetadata(
		provider: Provider,
		token: TokenWithInfo,
		owner: string,
		repo: string,
		options?: {
			baseUrl?: string;
			backoff?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<RepositoryMetadata | undefined> {
		const scope = getScopedLogger();

		const projectId = await this.getProjectId(provider, token, owner, repo, options?.baseUrl, cancellation, {
			strict: true,
			backoff: options?.backoff,
		}).catch((ex: unknown) => {
			throw ex instanceof RequestNotFoundError ? ex.original : ex;
		});
		if (!projectId) return undefined;

		try {
			const proj = await this.request<GitLabProjectREST>(
				provider,
				token,
				options?.baseUrl,
				`v4/projects/${projectId}`,
				{
					method: 'GET',
					// ...options,
				},
				cancellation,
				scope,
			);
			if (proj == null) return undefined;

			return {
				provider: provider,
				owner: proj.namespace.full_path,
				name: proj.path,
				isFork: proj.forked_from_project != null,
				parent:
					proj.forked_from_project != null
						? {
								owner: proj.forked_from_project.namespace.full_path,
								name: proj.forked_from_project.path,
							}
						: undefined,
			} satisfies RepositoryMetadata;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchPullRequests(
		provider: Provider,
		token: TokenWithInfo,
		options?: {
			search?: string;
			user?: string;
			repos?: string[];
			baseUrl?: string;
			avatarSize?: number;
			include?: PullRequestState[];
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest[]> {
		const scope = getScopedLogger();
		const search = options?.search;
		if (!search) {
			return [];
		}

		try {
			const include = options?.include?.length ? options.include : undefined;
			const searchQuery = `scope=merge_requests&search=${encodeURIComponent(search)}&per_page=${searchPageSize}`;
			// A repository-scoped search reads only those projects (by URL-encoded full path, which covers nested
			// namespaces) rather than the whole instance, so it never reads more than the caller asked for.
			const repos = options?.repos?.length
				? [...new Map(options.repos.map(r => [r.toLowerCase(), r])).values()]
				: undefined;

			let restPRs: GitLabMergeRequestREST[];
			if (repos == null) {
				restPRs = await this.searchMergeRequests(
					provider,
					token,
					options?.baseUrl,
					`v4/search/?${searchQuery}`,
					include,
					cancellation,
					scope,
				);
			} else {
				const settled = await mapSettledBounded(repos, providerFanOutConcurrency, repo =>
					this.searchMergeRequests(
						provider,
						token,
						options?.baseUrl,
						`v4/projects/${encodeURIComponent(repo)}/search?${searchQuery}`,
						include,
						cancellation,
						scope,
					).catch((ex: unknown) => {
						// A project that is gone or not visible has nothing to find, as the instance-wide search would
						// not have listed it either.
						if (ex instanceof RequestNotFoundError) return [];
						throw ex;
					}),
				);

				const perProject: GitLabMergeRequestREST[][] = [];
				let failure: { reason: unknown } | undefined;
				for (const result of settled) {
					if (result.status === 'fulfilled') {
						perProject.push(result.value);
					} else if (isCancellationError(result.reason)) {
						throw result.reason;
					} else {
						failure ??= { reason: result.reason };
					}
				}
				// One failing project doesn't discard what the others found, but a search that found nothing anywhere
				// must not read as "no matches".
				if (failure != null) {
					if (perProject.length === 0) throw failure.reason;

					scope?.error(failure.reason, "Failed to search a project; returning the other projects' matches");
				}

				// Relevance only orders results within a single search, so interleave the projects' results (each still
				// in its own relevance order) to give every project a fair share of the one search's cap.
				restPRs = interleaveByRank(perProject, searchPageSize);
			}
			if (restPRs.length === 0) {
				return [];
			}

			interface QueryResult {
				data: Record<`mergeRequest_${number}`, GitLabMergeRequestFull>;
			}

			const queryArgs = restPRs.map((_, i) => `$id_${i}: MergeRequestID!`).join('\n');
			const queryFields = restPRs
				.map((_, i) => `mergeRequest_${i}: mergeRequest(id: $id_${i}) { ...mergeRequestFields }`)
				.join('\n');
			// Set of fields includes only additional fields that are not included in GitLabMergeRequestREST.
			// It's limited as much as possible to reduce complexity of the query.
			const queryMrFields = `fragment mergeRequestFields on MergeRequest {
				diffRefs {
					baseSha
					headSha
				}
				project {
					id
					fullPath
					webUrl
				}
				sourceProject {
					id
					fullPath
					webUrl
				}
			}`;
			const query = `query getMergeRequests (${queryArgs}) {${queryFields}} ${queryMrFields}`;

			const params = restPRs.reduce<Record<`id_${number}`, string>>((ids, gitlabRestPr, i) => {
				ids[`id_${i}`] = `${gitlabMergeRequestIdPrefix}${gitlabRestPr.id}`;
				return ids;
			}, {});
			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				params,
				cancellation,
				scope,
			);
			if (rsp?.data != null) {
				const resultPRs = restPRs.reduce<PullRequest[]>((accum, restPR, i) => {
					const graphQlPR = rsp.data[`mergeRequest_${i}`];
					if (graphQlPR == null) {
						return accum;
					}

					const fullPr: GitLabMergeRequestFull = {
						...graphQlPR,
						iid: String(restPR.iid),
						id: String(restPR.id),
						state: restPR.state,
						// An absent REST author stays absent (`null`, as GitLab's own shape expresses it) rather than a
						// synthesized `'Unknown'` stub: `fromGitLabMergeRequest` collapses `null` to an absent
						// `PullRequestMember.name`, whereas a placeholder here would launder into a real-looking name.
						author:
							restPR.author != null
								? {
										id: buildGitLabUserId(restPR.author.id) ?? '',
										name: restPR.author.name,
										avatarUrl: restPR.author.avatar_url ?? null,
										webUrl: restPR.author.web_url,
									}
								: null,
						title: restPR.title,
						description: restPR.description,
						webUrl: restPR.web_url,
						createdAt: restPR.created_at,
						updatedAt: restPR.updated_at,
						mergedAt: restPR.merged_at,
						sourceBranch: restPR.source_branch,
						targetBranch: restPR.target_branch,
					};
					accum.push(copyReadProvenance(fromGitLabMergeRequest(fullPr, provider, 'text-search'), restPR));
					return accum;
				}, []);
				return resultPRs;
			}
			return [];
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * One search's merge requests, filtered to `include`. The search API returns MRs of all states in relevance
	 * order, so a requested state may not appear on the first page. A single state is pushed server-side
	 * (`&state=`); several states have no single-value qualifier, so those are filtered client-side. Either way,
	 * paging accumulates matches until the detail-query cap (`searchPageSize`) is filled or the results run out,
	 * which stays correct whether or not `&state=` takes effect. Bounded by `maxSearchPages` like the other paged
	 * provider drains in this package so a large, low-match result set can't fan out into an unbounded request
	 * loop.
	 */
	private async searchMergeRequests(
		provider: Provider,
		token: TokenWithInfo,
		baseUrl: string | undefined,
		searchPath: string,
		include: PullRequestState[] | undefined,
		cancellation: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
	): Promise<GitLabMergeRequestREST[]> {
		if (include == null) {
			// Unfiltered search returns the first page as-is (as it did before state filtering existed).
			return this.request<GitLabMergeRequestREST[]>(
				provider,
				token,
				baseUrl,
				searchPath,
				{ method: 'GET' },
				cancellation,
				scope,
			);
		}

		if (include.length === 1) {
			searchPath += `&state=${encodeURIComponent(toGitLabMergeRequestState(include[0]))}`;
		}

		const maxSearchPages = 20;
		const matches: GitLabMergeRequestREST[] = [];
		for (let page = 1; page <= maxSearchPages; page++) {
			const pagePRs = await this.request<GitLabMergeRequestREST[]>(
				provider,
				token,
				baseUrl,
				`${searchPath}&page=${page}`,
				{ method: 'GET' },
				cancellation,
				scope,
			);
			for (const pr of pagePRs) {
				if (include.includes(fromGitLabMergeRequestState(pr.state))) {
					matches.push(pr);
					if (matches.length >= searchPageSize) break;
				}
			}
			// Stop once we've filled the cap or hit the last (partial or empty) page.
			if (matches.length >= searchPageSize || pagePRs.length < searchPageSize) break;
		}
		return matches;
	}

	private async findUser(
		provider: Provider,
		token: TokenWithInfo,
		search: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
		},
		cancellation?: AbortSignal,
	): Promise<GitLabUser[]> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: {
				users: {
					nodes: {
						id: string;
						name: string;
						username: string;
						publicEmail?: string;
						state: string;
						avatarUrl: string;
						webUrl: string;
					}[];
				};
			};
		}

		try {
			const query = `query findUser(
$search: String!
) {
	users(search: $search) {
		nodes {
			id
			name
			username,
			publicEmail,
			state
			avatarUrl
			webUrl
		}
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				options?.baseUrl,
				query,
				{
					search: search,
				},
				cancellation,
				scope,
			);

			const matches = rsp?.data?.users?.nodes;
			if (matches == null || matches.length === 0) return [];

			const users: GitLabUser[] = [];

			for (const user of matches) {
				const match = /gid:\/\/gitlab\/User\/([0-9]+)\b/.exec(user.id);
				if (match == null) continue;

				users.push({
					id: parseInt(match[1], 10),
					name: user.name,
					username: user.username,
					publicEmail: user.publicEmail || undefined,
					state: user.state,
					avatarUrl: user.avatarUrl,
					webUrl: user.webUrl,
				});
			}

			return users;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			this.handleException(ex, provider, scope);
			return [];
		}
	}

	getProjectId(
		provider: Provider,
		token: TokenWithInfo,
		group: string,
		repo: string,
		baseUrl: string | undefined,
		cancellation: AbortSignal | undefined,
		options?: { strict?: boolean; backoff?: boolean; deferFailure?: boolean },
	): Promise<string | undefined> {
		const { accessToken } = token;
		const key = `${accessToken}|${group}/${repo}`;
		const backoff = options?.backoff ?? true;
		const strict = options?.strict ?? false;
		const reportFailure = !options?.deferFailure;

		if (cancellation?.aborted) {
			return strict ? Promise.reject(new CancellationError()) : Promise.resolve(undefined);
		}

		let projectId = this._projectIds.get(key);
		if (projectId != null && this._projectLookupAborts.get(projectId)?.signal.aborted) {
			projectId = undefined;
		}
		if (projectId == null && backoff) {
			const backoffs = this.getProjectLookupBackoffs(provider);
			const now = Date.now();
			const until =
				backoffs.failed.backedOffUntil(key, now) ??
				(strict ? undefined : backoffs.refused.backedOffUntil(key, now));
			if (until != null) {
				if (!strict) return Promise.resolve(undefined);

				return Promise.reject(new LookupBackedOffError(until, `The GitLab project lookup of ${group}/${repo}`));
			}
		}

		if (projectId == null) {
			const callers: ProjectLookupCallers = { backoff: backoff, reportFailure: reportFailure };
			const aborts = new AbortAggregate();
			const lookup = this.getProjectIdCore(provider, token, group, repo, baseUrl, callers, aborts.signal);
			this._projectIds.set(key, lookup);
			this._projectLookupCallers.set(lookup, callers);
			this._projectLookupAborts.set(lookup, aborts);
			const settle = () => {
				aborts.dispose();
				this._projectLookupAborts.delete(lookup);
			};
			void lookup.then(
				() => {
					settle();
					const backoffs = this._projectLookupBackoffs.get(provider);
					backoffs?.failed.clear(key);
					backoffs?.refused.clear(key);
				},
				(ex: unknown) => {
					settle();
					if (this._projectIds.get(key) === lookup) {
						this._projectIds.delete(key);
					}
					if (callers.backoff && (!isCancellationError(ex) || ex.reason === 'timeout')) {
						const backoffs = this.getProjectLookupBackoffs(provider);
						(isRefusedProjectLookup(ex) ? backoffs.refused : backoffs.failed).fail(
							key,
							Date.now(),
							ex instanceof RequestRateLimitError && ex.resetAt != null ? ex.resetAt * 1000 : undefined,
						);
					}
				},
			);
			projectId = lookup;
		} else {
			const callers = this._projectLookupCallers.get(projectId);
			if (callers != null) {
				callers.backoff ||= backoff;
				callers.reportFailure ||= reportFailure;
			}
		}

		const lookup = projectId;
		this._projectLookupAborts.get(lookup)?.add(cancellation);

		const awaited = cancellation != null ? raceWithSignal(lookup, cancellation) : lookup;
		return strict ? awaited : awaited.catch(() => undefined);
	}

	private async getProjectIdCore(
		provider: Provider,
		token: TokenWithInfo,
		group: string,
		repo: string,
		baseUrl: string | undefined,
		callers: ProjectLookupCallers,
		cancellation: AbortSignal,
	): Promise<string | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			data: { project: { id: string } };
		}

		try {
			const query = `query getProjectId(
	$fullPath: ID!
) {
	project(fullPath: $fullPath) {
		id
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				baseUrl,
				query,
				{
					fullPath: `${group}/${repo}`,
				},
				cancellation,
				scope,
				true,
			);

			const gid = rsp?.data?.project?.id;
			if (gid == null) return undefined;

			const match = /gid:\/\/gitlab\/Project\/([0-9]+)\b/.exec(gid);
			if (match == null) return undefined;

			const projectId = match[1];

			scope?.addExitInfo(`projectId=${projectId}`);
			return projectId;
		} catch (ex) {
			if (isCancellationError(ex) && ex.reason !== 'timeout') throw ex;

			if (ex instanceof AuthenticationError) {
				if (!callers.reportFailure || this._reauthenticationPrompted.has(token.accessToken)) {
					scope?.error(ex);
					throw ex;
				}

				this._reauthenticationPrompted.add(token.accessToken);
			} else if (callers.reportFailure) {
				const notify = takeDeferredRequestFailure(ex);
				if (notify != null) {
					provider.trackRequestException({ connectionId: token.connectionId });
					notify();
				}
			}
			throw this.handleException(ex, provider, scope);
		}
	}

	private async graphql<T extends object>(
		provider: Provider,
		token: TokenWithInfo,
		baseUrl: string | undefined,
		query: string,
		variables: Record<string, any>,
		cancellation: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
		deferFailure?: boolean,
	): Promise<T | undefined> {
		const { accessToken } = token;
		let rsp: Response;
		try {
			const sw = maybeStopWatch(`[GITLAB] POST ${baseUrl}`, { log: { onlyExit: true } });

			try {
				if (cancellation?.aborted) throw new CancellationError();

				const capture = createReadCapture();
				rsp = await this.config.wrapForForcedInsecureSSL(provider.getIgnoreSSLErrors(), () =>
					this.config.fetch(`${baseUrl ?? 'https://gitlab.com/api'}/graphql`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
						signal: cancellation,
						body: JSON.stringify({ query: query, variables: variables }),
					}),
				);

				if (rsp.ok) {
					const data = captureReadNodes(await rsp.json(), capture) as T | { errors: { message: string }[] };

					if ('errors' in data) throw new ProviderFetchError('GitLab', rsp, data.errors);
					return data;
				}

				// Reads the body so the 403 branch below can tell a throttled request from a permission failure.
				throw await ProviderFetchError.fromResponse('GitLab', rsp);
			} finally {
				const match = /(^[^({\n]+)/.exec(query);
				const message = ` ${match?.[1].trim() ?? query}`;

				sw?.stop({ message: message });
			}
		} catch (ex) {
			if (ex instanceof ProviderFetchError || ex.name === 'AbortError') {
				this.handleRequestError(provider, token, ex, scope, deferFailure);
			} else if (Logger.isDebugging) {
				this.config.onError?.(`GitLab request failed: ${ex.message}`);
			}

			throw ex;
		}
	}

	private async request<T>(
		provider: Provider,
		token: TokenWithInfo,
		baseUrl: string | undefined,
		route: string,
		options: { method: RequestInit['method'] } & Record<string, unknown>,
		cancellation: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
		deferFailure?: boolean,
	): Promise<T> {
		const { accessToken } = token;
		const url = `${baseUrl ?? 'https://gitlab.com/api'}/${route}`;

		let rsp: Response;
		try {
			const sw = maybeStopWatch(`[GITLAB] ${options?.method ?? 'GET'} ${url}`, { log: { onlyExit: true } });

			try {
				if (cancellation?.aborted) throw new CancellationError();

				const capture = createReadCapture();
				rsp = await this.config.wrapForForcedInsecureSSL(provider.getIgnoreSSLErrors(), () =>
					this.config.fetch(url, {
						headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
						signal: cancellation,
						...options,
					}),
				);

				if (rsp.ok) {
					return captureReadNodes(await rsp.json(), capture) as T;
				}

				// Reads the body so the 403 branch below can tell a throttled request from a permission failure.
				throw await ProviderFetchError.fromResponse('GitLab', rsp);
			} finally {
				sw?.stop();
			}
		} catch (ex) {
			if (ex instanceof ProviderFetchError || ex.name === 'AbortError') {
				this.handleRequestError(provider, token, ex, scope, deferFailure);
			} else if (Logger.isDebugging) {
				this.config.onError?.(`GitLab request failed: ${ex.message}`);
			}

			throw ex;
		}
	}

	private handleRequestError(
		provider: Provider | undefined,
		token: TokenWithInfo,
		ex: ProviderFetchError | (Error & { name: 'AbortError' }),
		scope: ScopedLogger | undefined,
		deferFailure: boolean | undefined,
	): void {
		if (ex.name === 'AbortError' || !(ex instanceof ProviderFetchError)) throw new CancellationError(ex);

		const { accessToken, ...tokenInfo } = token;
		switch (ex.status) {
			case 404: // Not found
			case 410: // Gone
			case 422: // Unprocessable Entity
				throw new RequestNotFoundError(ex);
			case 429: // Too Many Requests
				throw toRateLimitError(ex, accessToken);
			case 401: // Unauthorized
				throw new AuthenticationError(tokenInfo, AuthenticationErrorReason.Unauthorized, ex);
			case 403: // Forbidden
				// GitLab returns 403 for both a permission failure and a throttled request, so the message is the
				// discriminant (see `isRateLimitResponse`, shared with Bitbucket/Azure).
				if (isRateLimitResponse(ex)) throw toRateLimitError(ex, accessToken);

				throw new AuthenticationError(tokenInfo, AuthenticationErrorReason.Forbidden, ex);
			case 500: // Internal Server Error
				scope?.error(ex);
				if (ex.response != null) {
					reportRequestFailure(
						provider,
						ex,
						() =>
							this.config.onRequestFailed?.(
								provider == null || provider.id === 'gitlab'
									? l10n.t(
											'{0} failed to respond and might be experiencing issues. Please visit the [GitLab status page](https://status.gitlab.com) for more information.',
											provider?.name ?? 'GitLab',
										)
									: l10n.t('{0} failed to respond and might be experiencing issues.', provider.name),
							),
						deferFailure,
						token.connectionId,
					);
				}
				return;
			case 502: // Bad Gateway
				scope?.error(ex);
				// GitHub seems to return this status code for timeouts
				if (ex.message.includes('timeout')) {
					reportRequestFailure(
						provider,
						ex,
						() => this.config.onRequestTimedOut?.(provider?.name ?? 'GitLab'),
						deferFailure,
						token.connectionId,
					);
					return;
				}
				break;
			default:
				if (ex.status >= 400 && ex.status < 500) throw new RequestClientError(ex);
				break;
		}

		scope?.error(ex);
		if (Logger.isDebugging) {
			this.config.onError?.(`GitLab request failed: ${(ex.response as any)?.errors?.[0]?.message ?? ex.message}`);
		}
	}

	private handleException(ex: Error, provider: Provider, scope: ScopedLogger | undefined): Error {
		scope?.error(ex);
		// debugger;

		if (ex instanceof AuthenticationError) {
			void this.showAuthenticationErrorMessage(ex, provider);
		}
		return ex;
	}

	private async showAuthenticationErrorMessage(ex: AuthenticationError, provider: Provider) {
		if (ex.reason === AuthenticationErrorReason.Unauthorized || ex.reason === AuthenticationErrorReason.Forbidden) {
			const reauthenticate = await this.config.onReauthenticationRequired?.(
				ex.reason === AuthenticationErrorReason.Forbidden
					? l10n.t('{0}. Would you like to try reauthenticating to provide additional access?', ex.message)
					: l10n.t('{0}. Would you like to try reauthenticating?', ex.message),
			);

			if (reauthenticate) {
				await provider.reauthenticate();
				this.resetCaches();
			}
		} else {
			this.config.onError?.(ex.message);
		}
	}
}

/** Wires a {@link GitLabApi} from the full runtime context, mapping `ctx` down to the narrow config. */
export function createGitLabApi(ctx: IntegrationServiceContext): GitLabApi {
	const config: ProviderApiConfig = {
		...baseProviderApiConfig(ctx),
		// Self-hosted GitLab keys its API base off `remotes`, so reset on both HTTP proxy and remotes changes.
		onConfigChanged: listener =>
			ctx.config.onDidChange(e => {
				if (e.httpProxy || e.remotes) {
					listener();
				}
			}),
		onReauthenticationRequired: message =>
			ctx.hooks?.onReauthenticationRequired?.(message) ?? Promise.resolve(false),
		onRequestTimedOut: providerName => ctx.hooks?.ui?.onRequestTimedOut?.(providerName),
	};

	return new GitLabApi(config);
}
