import type {
	Account,
	Asana,
	AsanaProject,
	AsanaWorkspace,
	AzureDevOps,
	AzureOrganization,
	AzureProject,
	AzureSetPullRequestInput,
	Bitbucket,
	BitbucketServer,
	BitbucketWorkspaceStub,
	CollectionMetadata,
	CursorPageInput,
	EnterpriseOptions,
	GetRepoInput,
	GitBuildStatus,
	GitBuildStatusState as GitBuildStatusStateType,
	GitHub,
	GitHubPullRequestFieldMap,
	GitIssueState as GitIssueStateType,
	GitLab,
	GitLabGroup,
	GitMergeStrategy,
	GitMilestone,
	GitPullRequest,
	GitPullRequestMergeableState as GitPullRequestMergeableStateType,
	GitPullRequestReviewState as GitPullRequestReviewStateType,
	GitPullRequestState as GitPullRequestStateType,
	GitRepository,
	GitRepositoryRemoteInfo,
	IssueTeam,
	Jira,
	JiraProject,
	JiraResource,
	JiraServer,
	JiraServerProject,
	Linear,
	LinearOrganization,
	LinearProject,
	NumberedPageInput,
	Organization,
	Issue as ProviderApiIssue,
	RequestOptions,
	Response,
	SetPullRequestInput,
	Trello,
} from '@gitkraken/provider-apis';
import { copyReadProvenance } from '@gitkraken/provider-apis/read-provenance';
import type { Account as UserAccount } from '@gitlens/git/models/author.js';
import type {
	IssueBodyField,
	IssueIteration,
	IssueProject,
	IssueProjection,
	IssueProviderState,
	IssueShape,
	IssueStateFilter,
	IssueSyncedWith,
} from '@gitlens/git/models/issue.js';
import { Issue, RepositoryAccessLevel } from '@gitlens/git/models/issue.js';
import type { IssueMilestone } from '@gitlens/git/models/issueOrPullRequest.js';
import type {
	PullRequestProjection,
	PullRequestRef,
	PullRequestState,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import {
	PullRequest,
	PullRequestMergeableState,
	PullRequestStatusCheckRollupState,
} from '@gitlens/git/models/pullRequest.js';
import type { Provider, ProviderReference } from '@gitlens/git/models/remoteProvider.js';
import type { ProviderScope } from '@gitlens/git/models/resourceDescriptor.js';
import { isTerminalIssueStateCategory } from '@gitlens/git/utils/issue.utils.js';
import { gitSuffixRegex } from '@gitlens/git/utils/remote.utils.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import type { IntegrationIds } from '../constants.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
} from '../constants.js';
import type { HttpWriteIntent } from '../context.js';
import {
	ActionablePullRequestBuildStatusState,
	ActionablePullRequestReviewState,
} from '../models/actionablePullRequest.js';
import type { Integration } from '../models/integration.js';
import type { IssueSorting } from '../providerFilters.js';
import { IssueFilter } from '../providerFilters.js';

export { IssueFilter, PullRequestFilter } from '../providerFilters.js';
export type {
	IssueSearchCapabilities,
	IssueSearchCriteria,
	IssueSearchRelationship,
	IssueSortField,
	IssueSorting,
	PullRequestSearchCapabilities,
	PullRequestSearchCriteria,
	PullRequestSortField,
	PullRequestSorting,
} from '../providerFilters.js';
import type { ProviderRepositoryShape } from '../results.js';
import { isJiraIntegrationId } from '../utils/integration.utils.js';

export type { ProviderOrganization, ProviderRepositoryShape } from '../results.js';
import { fromProviderAccount, toProviderAccount } from './accounts.js';
import type { ProviderMetadata } from './metadata.js';
import { PagingMode } from './metadata.js';
import type { ProviderPullRequestReviews } from './pullRequestReviews.js';
import {
	fromPullRequestReviewDecision,
	toCompletedReviews,
	toProviderReviewDecision,
	toProviderReviews,
	toReviewRequests,
} from './pullRequestReviews.js';

type GitBuildStatusState = GitBuildStatusStateType;
type GitIssueState = GitIssueStateType;
type GitPullRequestMergeableState = GitPullRequestMergeableStateType;
type GitPullRequestReviewState = GitPullRequestReviewStateType;
type GitPullRequestState = GitPullRequestStateType;

// Local runtime copies of the `@gitkraken/provider-apis` string enums. Exported so the enum-parity test
// can deep-equal them against the real SDK enums and turn any upstream drift into a test failure instead
// of a silent mismatch.
//
// The build-status and review-state copies are the neutral `ActionablePullRequest*` consts, retyped to the SDK enum
// so they can fill SDK-typed fields here; the SDK's string enums are nominal, hence the cast through `unknown`.
export const GitBuildStatusState = ActionablePullRequestBuildStatusState as unknown as Readonly<
	Record<keyof typeof ActionablePullRequestBuildStatusState, GitBuildStatusState>
>;

export const GitIssueState = {
	Open: 'OPEN' as GitIssueState,
	Closed: 'CLOSED' as GitIssueState,
} as const;

export const GitPullRequestState = {
	Open: 'OPEN' as GitPullRequestState,
	Closed: 'CLOSED' as GitPullRequestState,
	Merged: 'MERGED' as GitPullRequestState,
} as const;

export const GitPullRequestReviewState = ActionablePullRequestReviewState as unknown as Readonly<
	Record<keyof typeof ActionablePullRequestReviewState, GitPullRequestReviewState>
>;

export const GitPullRequestMergeableState = {
	Behind: 'BEHIND' as GitPullRequestMergeableState,
	Blocked: 'BLOCKED' as GitPullRequestMergeableState,
	Conflicts: 'CONFLICTS' as GitPullRequestMergeableState,
	FailingChecks: 'FAILING_CHECKS' as GitPullRequestMergeableState,
	Mergeable: 'MERGEABLE' as GitPullRequestMergeableState,
	Unknown: 'UNKNOWN' as GitPullRequestMergeableState,
	UnknownAndBlocked: 'UNKNOWN_AND_BLOCKED' as GitPullRequestMergeableState,
	Unstable: 'UNSTABLE' as GitPullRequestMergeableState,
} as const;

export type ProviderAccount = Account;
export type ProviderReposInput = (string | number)[] | GetRepoInput[];
export type ProviderRepoInput = GetRepoInput;

/**
 * Which half of {@link ProviderReposInput} a caller supplied: repository IDS rather than descriptors.
 *
 * The union has no discriminant, so the answer is the element shape — and several layers need it for different
 * reasons (`ProvidersApi` to pick `repoIds` vs `repos` in the SDK input, `GitHostIntegration` to refuse an
 * id-based read a provider can't serve, `listIssuesPage` to know GitLab's id form takes the SDK's own merging
 * aggregate). One predicate rather than one per layer, because each copy is free to disagree about the shape,
 * and the symptom of disagreement is a read routed to the wrong provider query.
 *
 * Takes `unknown` rather than {@link ProviderReposInput} because `ProvidersApi.isRepoIdsInput` forwards here and
 * is public with an unvalidated parameter, so the array check has to stay part of the rule rather than be assumed
 * from the parameter type.
 */
export function isRepoIdsInput(input: unknown): input is (string | number)[] {
	return (
		input != null &&
		Array.isArray(input) &&
		input.every(repo => typeof repo === 'string' || typeof repo === 'number')
	);
}

/**
 * provider-apis' pull request. `mergeableState` is optional because {@link toProviderPullRequest} also converts
 * GitLens' own rows, and a read that didn't select it has none to give.
 */
export type ProviderPullRequest = Omit<GitPullRequest, 'reviews' | 'mergeableState'> & {
	reviews: ProviderPullRequestReviews;
	mergeableState?: GitPullRequestMergeableState;
};
export type ProviderRepository = GitRepository;
export type ProviderIssue = ProviderApiIssue;
export type ProviderEnterpriseOptions = EnterpriseOptions;
export type ProviderJiraProject = JiraProject;
export type ProviderJiraResource = JiraResource;
// Jira Server's project shape is its own: `/rest/api/2/project` returns only an id and a name, with no `key`
// and no enclosing resource (the instance itself is the resource).
export type ProviderJiraServerProject = JiraServerProject;
export type ProviderLinearTeam = IssueTeam;
export type ProviderLinearOrganization = LinearOrganization;
// Linear's own `Project` entity, which can span several teams; not the teams core lists as a tracker's projects.
export type ProviderLinearProject = LinearProject;
export type ProviderAsanaWorkspace = AsanaWorkspace;
export type ProviderAsanaProject = AsanaProject;
export type ProviderAzureProject = AzureProject;
export type ProviderAzureResource = AzureOrganization;
export type ProviderBitbucketResource = BitbucketWorkspaceStub;
export type ProviderGitHubOrganization = Organization;
export type ProviderGitLabGroup = GitLabGroup;

/**
 * Returns an account-wide PR identity. Provider PR ids are commonly scoped to a repository or organization,
 * so an id alone is never safe for deduplication across a multi-repository fan-out. Repository identity wins
 * when available so the same row still deduplicates when a later facet adds or removes its URL.
 */
export function getProviderPullRequestIdentity(
	pr: Pick<ProviderPullRequest, 'id' | 'repository' | 'url'> | Pick<PullRequest, 'id' | 'repository' | 'url'>,
): string | undefined {
	const repository = pr.repository as
		| {
				id?: string | number;
				name?: string;
				/** A `PullRequest`'s name for `name`, so its key matches its provider-apis form's. */
				repo?: string;
				namespace?: string;
				owner?: { login?: string } | string;
				project?: string;
		  }
		| undefined;
	const urlIdentity = pr.url != null && pr.url.trim() !== '' ? `url:${pr.url}` : undefined;
	if (repository == null) return urlIdentity;

	const owner = typeof repository.owner === 'string' ? repository.owner : repository.owner?.login;
	const repositoryId = repository.id != null ? String(repository.id).trim() : '';
	if (repositoryId !== '') return `repository:${repositoryId}:pull-request:${pr.id}`;

	const name = (repository.name ?? repository.repo)?.trim() ?? '';
	const namespace = (repository.namespace ?? owner)?.trim() ?? '';
	const project = repository.project?.trim() ?? '';
	if (name !== '' && (namespace !== '' || project !== '')) {
		return `repository:${namespace}/${project}/${name}:pull-request:${pr.id}`;
	}
	return urlIdentity;
}

export type ProviderHierarchyResult<T> = PagedResult<T> & {
	readonly truncated?: boolean;
	/**
	 * SDK collection metadata merged across the drained pages. Independent from the local `truncated` backstop:
	 * a page-drain backstop stays visible even if every fetched page reported `complete`, and SDK
	 * incompleteness is preserved even when the drain finished within its page budget.
	 */
	readonly metadata?: CollectionMetadata;
};

/**
 * A normalized {@link PagedResult} that additionally carries the SDK's collection {@link CollectionMetadata}
 * (completeness + per-scope failures). Named to avoid colliding with the public ProviderBackend
 * `ProviderPagedResult` in `results.ts`: this is the integration-local carrier between the `ProvidersApi`
 * boundary and the code that maps metadata into warnings/truncation. `metadata` is optional so providers and
 * test doubles that predate the SDK metadata contract keep behaving exactly as before.
 */
export type ProviderApiPagedResult<T> = PagedResult<T> & {
	readonly metadata?: CollectionMetadata;
};

/**
 * A non-paged collection result carrying SDK {@link CollectionMetadata}. Used for fan-out reads that return a
 * flat set of values with completeness/failure metadata but no provider-native pagination (e.g. Jira project
 * discovery across resources, Trello board search).
 */
export type ProviderApiCollectionResult<T> = {
	readonly values: NonNullable<T>[];
	readonly metadata?: CollectionMetadata;
};

export const ProviderPullRequestReviewState = GitPullRequestReviewState;
export const ProviderBuildStatusState = GitBuildStatusState;
export type ProviderRequestFunction = <T>(
	options: ProviderRequestOptions,
	intent?: HttpWriteIntent,
) => Promise<ProviderRequestResponse<T>>;
export type ProviderRequestResponse<T> = Response<T>;
export type ProviderRequestOptions = RequestOptions;

export interface PagingInput {
	cursor?: string | null;
	page?: number;
}

export interface PagedRepoInput {
	repo: GetRepoInput;
	cursor?: string;
}

export interface PagedProjectInput {
	namespace: string;
	project: string;
	cursor?: string;
}

export interface GetPullRequestsOptions {
	authorLogin?: string;
	assigneeLogins?: string[];
	reviewRequestedLogin?: string;
	// Reviewer filters keyed differently per provider: GitHub/GitLab use reviewRequestedLogin (login),
	// Bitbucket/Azure DevOps use reviewerId (account id), Bitbucket Server uses reviewerLogin (login).
	reviewerId?: string;
	reviewerLogin?: string;
	mentionLogin?: string;
	// PR states to include; when omitted the provider returns its default (open only).
	states?: GitPullRequestState[];
	query?: string;
	cursor?: string; // stringified JSON object of type { type: 'cursor' | 'page'; value: string | number } | {}
	baseUrl?: string;
	// 1-based page to request from numbered-page providers; takes precedence over a page-typed cursor.
	page?: number;
	// Items to request per page (numbered-page providers, plus GitHub's maxPageSize).
	pageSize?: number;
	// Opt in to repository remote metadata (clone URLs) when the PR payload lacks it. Only Azure DevOps
	// acts on this today (extra API call); it is a no-op for the other providers.
	includeRemoteInfo?: boolean;
	// Field selection for the row shape. GitHub-shaped because it is the only provider whose PR read gates
	// anything on it; the others ignore it. Declared here rather than passed through a spread so a typo or a
	// wrong-shaped map is a compile error instead of a silently ignored key. An ABSENT map means "select
	// everything", so only summary reads pass one.
	fields?: GitHubPullRequestFieldMap;
}

export interface GetPullRequestsForUserOptions {
	includeFromArchivedRepos?: boolean;
	cursor?: string; // stringified JSON object of type { type: 'cursor' | 'page'; value: string | number } | {}
	baseUrl?: string;
	// PR states to include; when omitted the provider returns its default (open only).
	states?: GitPullRequestState[];
	/**
	 * Items to request per page. Worth setting explicitly on an account-wide read that gets DRAINED: each
	 * provider falls back to its own historical page size when this is omitted, and GitHub's is 15
	 * (`MAX_PR_PAGE_SIZE`), so a drain pays ~7x the round trips of the 100 its search actually allows.
	 */
	pageSize?: number;
}

export interface GetPullRequestsForUserInput extends GetPullRequestsForUserOptions {
	userId: string;
}

export interface GetPullRequestsAssociatedWithUserInput extends GetPullRequestsForUserOptions {
	username: string;
}

export interface GetPullRequestsForRepoInput extends GetPullRequestsOptions {
	repo: GetRepoInput;
}

export interface GetPullRequestsForReposInput extends GetPullRequestsOptions {
	repos: GetRepoInput[];
}

export interface GetPullRequestsForRepoIdsInput extends GetPullRequestsOptions {
	repoIds: (string | number)[];
}

export interface GetIssuesOptions {
	authorLogin?: string;
	assigneeLogins?: string[];
	mentionLogin?: string;
	// Issue states to include; when omitted the provider returns its default (open only).
	states?: GitIssueState[];
	cursor?: string; // stringified JSON object of type { type: 'cursor' | 'page'; value: string | number } | {}
	baseUrl?: string;
	// 1-based page to request from numbered-page providers; takes precedence over a page-typed cursor.
	page?: number;
	// Items to request per page (numbered-page providers, plus GitHub's maxPageSize).
	pageSize?: number;
	/**
	 * How the provider should order the result, as `field:direction`.
	 *
	 * Passed through to the SDK verbatim — the translation to each provider's own vocabulary lives THERE, next to
	 * the capability map it validates against, so that the table this facade publishes and the table that does the
	 * translating can't drift apart across two repositories. A key the provider can't express raises the SDK's
	 * `UnsupportedSortError`, which is why the facade validates against `supportedIssueSorts` first: reaching that
	 * error means this table has outrun the SDK's.
	 *
	 * Always supplied by the facade's reads, never omitted. Omitting it would delegate the order to each provider's
	 * own default, which is the incoherence across providers the SDK deliberately preserves and this layer
	 * deliberately does not.
	 */
	sort?: IssueSorting;
	search?: string;
}

export interface GetIssuesForRepoInput extends GetIssuesOptions {
	repo: GetRepoInput;
}

export interface GetIssuesForReposInput extends GetIssuesOptions {
	repos: GetRepoInput[];
}

export interface GetIssuesForRepoIdsInput extends GetIssuesOptions {
	repoIds: (string | number)[];
}

export interface GetIssuesForProjectInput extends GetIssuesOptions {
	project: string;
	resourceId: string;
}

export interface GetIssuesForAzureProjectInput extends GetIssuesOptions {
	namespace: string;
	project: string;
}

export interface GetReposOptions {
	cursor?: string; // stringified JSON object of type { type: 'cursor' | 'page'; value: string | number } | {}
}

export interface GetReposForAzureProjectInput {
	namespace: string;
	project: string;
}

export interface PageInfo {
	hasNextPage: boolean;
	endCursor?: string | null;
	nextPage?: number | null;
	// Numbered-page providers (Bitbucket, Bitbucket Server, Azure DevOps) additionally report these.
	currentPage?: number | null;
	totalPages?: number | null;
	totalCount?: number | null;
}

export type GetRepoFn = (
	input: ProviderRepoInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository }>;
export type GetRepoOfProjectFn = (
	input: ProviderRepoInput & { project: string },
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository }>;

export type GetPullRequestsForReposFn = (
	input: (GetPullRequestsForReposInput | GetPullRequestsForRepoIdsInput) & PagingInput,
	options?: EnterpriseOptions,
	// `metadata` carries SDK collection completeness/failures for multi-repo fan-outs (Bitbucket, Azure DevOps,
	// Bitbucket Server); `pageInfo` is present for the cursor-based aggregate (GitHub). Both are optional so
	// each provider only sets what it actually reports.
) => Promise<{ data: ProviderPullRequest[]; pageInfo?: PageInfo; metadata?: CollectionMetadata }>;

export type GetPullRequestsForRepoFn = (
	input: GetPullRequestsForRepoInput & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderPullRequest[]; pageInfo?: PageInfo }>;

export type GetPullRequestForRepoFn = (
	input: { repo: ProviderRepoInput; number: number; includeRemoteInfo?: boolean },
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderPullRequest | null }>;

export type GetPullRequestsForUserFn = (
	input: GetPullRequestsForUserInput | GetPullRequestsAssociatedWithUserInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderPullRequest[]; pageInfo?: PageInfo }>;

export type GetPullRequestsForAzureProjectsFn = (
	input: {
		projects: { namespace: string; project: string }[];
		authorLogin?: string;
		assigneeLogins?: string[];
		reviewerId?: string;
		states?: GitPullRequestState[];
		repo?: ProviderRepoInput;
	},
	options?: EnterpriseOptions,
	// Aggregate multi-project fan-out: no `pageInfo` (call getPullRequestsForAzureProject for that), but SDK
	// collection metadata reports per-project completeness/failures.
) => Promise<{ data: ProviderPullRequest[]; metadata?: CollectionMetadata }>;

/** Single Azure project PR read, paginated by number (unlike the aggregate {@link GetPullRequestsForAzureProjectsFn}). */
export type GetPullRequestsForAzureProjectFn = (
	input: {
		namespace: string;
		project: string;
		authorLogin?: string;
		assigneeLogins?: string[];
		reviewerId?: string;
		states?: GitPullRequestState[];
		repo?: ProviderRepoInput;
	} & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderPullRequest[]; pageInfo: { hasNextPage: boolean; nextPage: number | null } }>;

export type MergePullRequestFn =
	| ((
			input: {
				pullRequest: {
					headRef: {
						oid: string | null;
					} | null;
					version?: number; // Used by BitbucketServer
				} & SetPullRequestInput;
				mergeStrategy?: GitMergeStrategy;
			},
			options?: EnterpriseOptions,
	  ) => Promise<void>)
	| ((
			input: {
				pullRequest: {
					headRef: {
						oid: string | null;
					} | null;
				} & SetPullRequestInput;
				mergeStrategy?: GitMergeStrategy.Squash;
			},
			options?: EnterpriseOptions,
	  ) => Promise<void>)
	| ((
			input: {
				pullRequest: {
					headRef: {
						oid: string;
					};
				} & AzureSetPullRequestInput;
				mergeStrategy?:
					| GitMergeStrategy.MergeCommit
					| GitMergeStrategy.Rebase
					| GitMergeStrategy.RebaseThenMergeCommit
					| GitMergeStrategy.Squash;
			},
			options?: EnterpriseOptions,
	  ) => Promise<void>);

export type GetIssueFn = (
	input:
		| { resourceId: string; number: string } // jira
		| { namespace: string; name: string; number: string }, // gitlab
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderIssue }>;

export type GetIssuesForReposFn = (
	input: (GetIssuesForReposInput | GetIssuesForRepoIdsInput) & PagingInput,
	options?: EnterpriseOptions,
	// GitHub's multi-repo issue search reports its 1,000-result cap — and, when it recovers past it by
	// partitioning, what that recovery could not reach — through `metadata`. Documented on the contract for
	// the reader; `getPagedResult` accepts and forwards `metadata` from any provider fn regardless.
) => Promise<{ data: ProviderIssue[]; pageInfo?: PageInfo; metadata?: CollectionMetadata }>;

export type GetIssuesForCurrentUserInput = PagingInput & {
	// GitLab's account-wide REST read (`GET /issues`): `scope` controls breadth ('assigned_to_me' vs 'all') and
	// the username fields independently narrow a broad read to a specific assignee or author. Other providers
	// (Linear) ignore these and page purely off the cursor.
	scope?: 'assigned_to_me' | 'all';
	assigneeUsername?: string;
	authorUsername?: string;
	pageSize?: number;
	/** Linear only (GitLab's REST read has its own `state`, not threaded here). Omitted reads open issues. */
	states?: GitIssueState[];
	/** See {@link GetIssuesOptions.sort}. */
	sort?: IssueSorting;
};

export type GetIssuesForCurrentUserFn = (
	input: GetIssuesForCurrentUserInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderIssue[]; pageInfo?: PageInfo }>;

export type GetIssuesForRepoFn = (
	input: GetIssuesForRepoInput & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderIssue[]; pageInfo?: PageInfo }>;

export type GetIssuesForAzureProjectFn = (
	input: GetIssuesForAzureProjectInput & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderIssue[]; pageInfo?: PageInfo }>;

export type GetReposForAzureProjectFn = (
	input: GetReposForAzureProjectInput & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository[]; pageInfo?: PageInfo }>;

export type GetOrgsForCurrentUserFn = (
	input?: CursorPageInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderGitHubOrganization[]; pageInfo?: PageInfo }>;
export type GetReposForOrgFn = (
	input: { orgName: string } & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository[]; pageInfo?: PageInfo }>;
export type GetReposForWorkspaceFn = (
	input: { workspace: string } & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository[]; pageInfo?: PageInfo }>;
export type GetReposForCurrentUserFn = (
	// `affiliations` narrows GitHub's `/user/repos` read (owner/collaborator/organization_member);
	// GitLab's equivalent read ignores it.
	input: PagingInput & { affiliations?: ('owner' | 'collaborator' | 'organization_member')[] },
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderRepository[]; pageInfo?: PageInfo }>;
export type GetGroupsForCurrentUserFn = (
	input?: { topLevelOnly?: boolean } & PagingInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderGitLabGroup[]; pageInfo?: PageInfo }>;

export type GetCurrentUserFn = (
	input: Record<string, never>,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderAccount }>;
export type GetCurrentUserForInstanceFn = (
	input: { namespace: string },
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderAccount }>;
export type GetCurrentUserForResourceFn = (
	input: { resourceId: string },
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderAccount }>;

export type GetJiraResourcesForCurrentUserFn = (options?: EnterpriseOptions) => Promise<{ data: JiraResource[] }>;
export type GetLinearOrganizationFn = (options?: EnterpriseOptions) => Promise<{ data: LinearOrganization }>;
export type GetLinearTeamsForCurrentUserFn = (options?: EnterpriseOptions) => Promise<{ data: IssueTeam[] }>;
// Derived from the client method, like the Jira reads below, so a filter the SDK adds (`assignees`, `states`)
// reaches the type system instead of being smuggled through `getPagedResult`'s `any`.
export type GetLinearIssuesFn = Linear['getIssues'];
export type GetLinearProjectsFn = Linear['getProjects'];
export type GetLinearCurrentUserFn = (options?: EnterpriseOptions) => Promise<{ data: ProviderAccount }>;
export type GetJiraProjectsForResourcesFn = (
	input: { resourceIds: string[] },
	options?: EnterpriseOptions,
	// Fan-out across resources: preserves successful resources' projects and reports per-resource failures in
	// SDK collection metadata instead of throwing when a single resource fails.
) => Promise<{ data: JiraProject[]; metadata?: CollectionMetadata }>;
export type GetJiraProjectsForResourceFn = (
	input: { resourceId: string } & CursorPageInput,
	options?: EnterpriseOptions,
) => Promise<{ data: JiraProject[]; pageInfo?: PageInfo; metadata?: CollectionMetadata }>;
export type GetGitLabPullRequestsForUserAssociationFn = (
	input: {
		username: string;
		association: 'assigned' | 'authored' | 'reviewRequested';
		includeFromArchivedRepos?: boolean;
		labelNames?: string[];
		repo?: ProviderRepoInput;
		states?: GitPullRequestState[];
		pageSize?: number;
	} & CursorPageInput,
	options?: EnterpriseOptions,
) => Promise<{ data: ProviderPullRequest[]; pageInfo?: PageInfo }>;
export type GetAzureResourcesForUserFn = (
	input: { userId: string },
	options?: EnterpriseOptions,
) => Promise<{ data: AzureOrganization[] }>;
export type GetAzureProjectsForResourceFn = (
	input: { namespace: string; cursor?: string },
	options?: EnterpriseOptions,
) => Promise<{ data: AzureProject[]; pageInfo?: PageInfo }>;
export type GetBitbucketResourcesForCurrentUserFn = (
	input: { page?: number },
	options?: EnterpriseOptions,
) => Promise<{ data: BitbucketWorkspaceStub[]; pageInfo?: PageInfo }>;
export type GetBitbucketPullRequestsAuthoredByUserForWorkspaceFn = (
	input: {
		userId: string;
		workspaceSlug: string;
		states?: GitPullRequestState[];
	} & NumberedPageInput,
	options?: EnterpriseOptions,
) => Promise<{
	pageInfo: {
		hasNextPage: boolean;
		nextPage: number | null;
	};
	data: GitPullRequest[];
}>;
export type GetBitbucketServerPullRequestsForCurrentUserFn = (
	input: { states?: GitPullRequestState[] } & NumberedPageInput,
	options?: EnterpriseOptions,
) => Promise<{
	pageInfo: {
		hasNextPage: boolean;
		nextPage: number | null;
	};
	data: GitPullRequest[];
}>;
/**
 * One page of a Jira issue search; `nextCursor` is the raw provider cursor, fed back verbatim. `metadata` is the
 * SDK's: a page that dropped an issue it could not read reports it there as `partial` with a `provider` failure
 * (GKDEV-3652).
 */
export type JiraIssuePage =
	| { data: ProviderIssue[]; hasMore: boolean; nextCursor: string | undefined; metadata?: CollectionMetadata }
	| undefined;

export type GetIssuesForProjectFn = Jira['getIssuesForProject'];
// Jira Server's own reads, derived from its client rather than shared with Cloud's: every one of them is
// addressed by the instance's `baseUrl`/`resourceUrl` instead of Cloud's `resourceId`, and its project read is
// a single unpaged call, so the shapes genuinely differ.
export type GetJiraServerCurrentUserFn = JiraServer['getCurrentUser'];
export type GetJiraServerProjectsFn = (options?: EnterpriseOptions) => Promise<{ data: JiraServerProject[] }>;
export type GetJiraServerIssuesForProjectFn = JiraServer['getIssuesForProject'];
export type GetJiraServerIssuesForProjectsFn = JiraServer['getIssuesForProjects'];
export type GetJiraServerIssueFn = JiraServer['getIssue'];
export type GetJiraServerIssuesForCurrentUserFn = JiraServer['getIssuesForResourceForCurrentUser'];
export type GetIssuesForProjectsFn = Jira['getIssuesForProjects'];
// Derived from the client method rather than hand-declared, as its project-scoped sibling above already is: the
// hand-written shape named only `resourceId`, so every other field the SDK accepts (the cursor, the sort, the
// transitions switch) was invisible to the type system and had to be smuggled through `getPagedResult`'s `any`.
export type GetIssuesForResourceForCurrentUserFn = Jira['getIssuesForResourceForCurrentUser'];

// Trello reads (issues-capable provider). The Trello client is keyed by an `appKey` (the Trello app key from
// the cloud token exchange) alongside the OAuth token, so these mirror the client method shapes directly.
export type GetTrelloCurrentUserFn = Trello['getCurrentUser'];
export type GetTrelloBoardsForCurrentUserFn = Trello['getBoardsForCurrentUser'];
export type GetTrelloListsForBoardFn = Trello['getListsForTrelloBoard'];
export type GetTrelloAccountForIdFn = Trello['getAccountForId'];
export type GetTrelloIssuesForBoardFn = Trello['getIssuesForBoard'];
export type GetTrelloLabelsForBoardFn = Trello['getLabelsForBoard'];

// Asana reads. Asana's client takes its options first on the current-user read and a workspace or project scope on
// the list reads, so these mirror the client method shapes rather than the generic `Get*Fn` contracts.
export type GetAsanaCurrentUserFn = Asana['getCurrentUser'];
export type GetAsanaWorkspacesForCurrentUserFn = Asana['getWorkspacesForCurrentUser'];
export type GetAsanaProjectsForWorkspaceFn = Asana['getProjectsForWorkspace'];
export type GetAsanaIssueFn = Asana['getIssue'];
export type SearchAsanaIssuesForWorkspaceFn = Asana['searchIssuesForWorkspace'];
export type ProviderAsanaIssueSearchInput = Parameters<SearchAsanaIssuesForWorkspaceFn>[0];
export type ProviderAsanaIssueSearchPage = Awaited<ReturnType<SearchAsanaIssuesForWorkspaceFn>>;
export type GetAsanaIssuesForProjectFn = Asana['getIssuesForProject'];
export type GetAsanaIssuesForCurrentUserFn = Asana['getIssuesForCurrentUser'];

export interface ProviderInfo extends ProviderMetadata {
	provider: GitHub | GitLab | Bitbucket | BitbucketServer | Jira | JiraServer | Linear | Trello | Asana | AzureDevOps;
	getRepoFn?: GetRepoFn;
	getRepoOfProjectFn?: GetRepoOfProjectFn;
	getPullRequestsForReposFn?: GetPullRequestsForReposFn;
	getPullRequestsForRepoFn?: GetPullRequestsForRepoFn;
	getPullRequestForRepoFn?: GetPullRequestForRepoFn;
	getPullRequestsForUserFn?: GetPullRequestsForUserFn;
	getGitLabPullRequestsForUserAssociationFn?: GetGitLabPullRequestsForUserAssociationFn;
	getPullRequestsForAzureProjectsFn?: GetPullRequestsForAzureProjectsFn;
	getPullRequestsForAzureProjectFn?: GetPullRequestsForAzureProjectFn;
	getIssueFn?: GetIssueFn;
	getIssuesForReposFn?: GetIssuesForReposFn;
	getIssuesForCurrentUserFn?: GetIssuesForCurrentUserFn;
	getIssuesForRepoFn?: GetIssuesForRepoFn;
	getIssuesForAzureProjectFn?: GetIssuesForAzureProjectFn;
	getCurrentUserFn?: GetCurrentUserFn;
	getCurrentUserForInstanceFn?: GetCurrentUserForInstanceFn;
	getCurrentUserForResourceFn?: GetCurrentUserForResourceFn;
	getJiraResourcesForCurrentUserFn?: GetJiraResourcesForCurrentUserFn;
	getLinearOrganizationFn?: GetLinearOrganizationFn;
	getLinearTeamsForCurrentUserFn?: GetLinearTeamsForCurrentUserFn;
	getLinearIssuesFn?: GetLinearIssuesFn;
	getLinearProjectsFn?: GetLinearProjectsFn;
	getLinearCurrentUserFn?: GetLinearCurrentUserFn;
	getAzureResourcesForUserFn?: GetAzureResourcesForUserFn;
	getBitbucketResourcesForCurrentUserFn?: GetBitbucketResourcesForCurrentUserFn;
	getBitbucketPullRequestsAuthoredByUserForWorkspaceFn?: GetBitbucketPullRequestsAuthoredByUserForWorkspaceFn;
	getBitbucketServerPullRequestsForCurrentUserFn?: GetBitbucketServerPullRequestsForCurrentUserFn;
	getJiraProjectsForResourcesFn?: GetJiraProjectsForResourcesFn;
	getJiraServerCurrentUserFn?: GetJiraServerCurrentUserFn;
	getJiraServerProjectsFn?: GetJiraServerProjectsFn;
	getJiraServerIssuesForProjectFn?: GetJiraServerIssuesForProjectFn;
	getJiraServerIssuesForProjectsFn?: GetJiraServerIssuesForProjectsFn;
	getJiraServerIssueFn?: GetJiraServerIssueFn;
	getJiraServerIssuesForCurrentUserFn?: GetJiraServerIssuesForCurrentUserFn;
	getJiraProjectsForResourceFn?: GetJiraProjectsForResourceFn;
	getAzureProjectsForResourceFn?: GetAzureProjectsForResourceFn;
	getIssuesForProjectFn?: GetIssuesForProjectFn;
	getIssuesForProjectsFn?: GetIssuesForProjectsFn;
	getReposForAzureProjectFn?: GetReposForAzureProjectFn;
	getIssuesForResourceForCurrentUserFn?: GetIssuesForResourceForCurrentUserFn;
	mergePullRequestFn?: MergePullRequestFn;
	getOrgsForCurrentUserFn?: GetOrgsForCurrentUserFn;
	getReposForOrgFn?: GetReposForOrgFn;
	getReposForWorkspaceFn?: GetReposForWorkspaceFn;
	getReposForCurrentUserFn?: GetReposForCurrentUserFn;
	getGroupsForCurrentUserFn?: GetGroupsForCurrentUserFn;
	getTrelloCurrentUserFn?: GetTrelloCurrentUserFn;
	getTrelloBoardsForCurrentUserFn?: GetTrelloBoardsForCurrentUserFn;
	getTrelloListsForBoardFn?: GetTrelloListsForBoardFn;
	getTrelloAccountForIdFn?: GetTrelloAccountForIdFn;
	getTrelloIssuesForBoardFn?: GetTrelloIssuesForBoardFn;
	getTrelloLabelsForBoardFn?: GetTrelloLabelsForBoardFn;
	getAsanaCurrentUserFn?: GetAsanaCurrentUserFn;
	getAsanaWorkspacesForCurrentUserFn?: GetAsanaWorkspacesForCurrentUserFn;
	getAsanaProjectsForWorkspaceFn?: GetAsanaProjectsForWorkspaceFn;
	getAsanaIssueFn?: GetAsanaIssueFn;
	searchAsanaIssuesForWorkspaceFn?: SearchAsanaIssuesForWorkspaceFn;
	getAsanaIssuesForProjectFn?: GetAsanaIssuesForProjectFn;
	getAsanaIssuesForCurrentUserFn?: GetAsanaIssuesForCurrentUserFn;
}

export type Providers = Record<IntegrationIds, ProviderInfo>;
export function getReasonsForUserIssue(issue: ProviderIssue, userLogin: string): string[] {
	const reasons: string[] = [];
	let isAuthor = false;
	let isAssignee = false;
	if (issue.author?.username === userLogin || issue.author?.name === userLogin) {
		reasons.push('authored');
		isAuthor = true;
	}
	if (issue.assignees?.some(assignee => assignee.username === userLogin || assignee.name === userLogin)) {
		reasons.push('assigned');
		isAssignee = true;
	}

	// TODO: Impossible to denote all issues we are mentioned on given their properties. for now just
	// assume we are mentioned on any of our issues we are not the author or assignee on
	if (!isAuthor && !isAssignee) {
		reasons.push('mentioned');
	}

	return reasons;
}

function toIssueIdentifier(value: string | number): string {
	return String(value);
}

export function toIssueProviderState(state: ProviderIssue['state']): IssueProviderState | undefined {
	return state == null
		? undefined
		: {
				id: state.id,
				name: state.name,
				color: state.color ?? undefined,
				category: state.category,
			};
}

function getProviderIssueState(issue: ProviderIssue, providerId: ProviderReference['id']): IssueShape['state'] {
	const category = issue.state?.category;
	if (
		providerId === GitCloudHostIntegrationId.AzureDevOps ||
		providerId === GitSelfManagedHostIntegrationId.AzureDevOpsServer
	) {
		if (category != null) return isTerminalIssueStateCategory(category) ? 'closed' : 'opened';

		return issue.closedDate != null ? 'closed' : undefined;
	}

	return issue.closedDate != null || isTerminalIssueStateCategory(category) ? 'closed' : 'opened';
}

/**
 * `options.viewer` is the current account as the row's organization identifies it, or `null` where the read tried to
 * resolve that and couldn't: a row that names someone then gets {@link IssueShape.viewerUnresolved} instead.
 */
export function toIssueShape(
	issue: ProviderIssue,
	provider: ProviderReference,
	options?: { projection?: IssueProjection; viewer?: { id: string } | null },
): IssueShape | undefined {
	// TODO: Add some protections/baselines rather than killing the transformation here
	// `author` is intentionally not required: some providers have no per-item creator (e.g. Trello cards,
	// which the SDK maps with `author: null`), and dropping every such item would discard the whole board.
	// Fall back to an empty author instead so these issues still surface.
	if (issue.updatedDate == null || issue.url == null) return undefined;

	const state = getProviderIssueState(issue, provider.id);

	const result: IssueShape = {
		type: 'issue',
		provider: provider,
		// `id` is the provider's display number/key (GitHub number, Jira/Linear key, Trello idShort), NOT a
		// globally-unique id: it's rendered to users as `#{id}`, used to build branch names, and passed back
		// to the provider as the `getIssue`/cache lookup key, all of which expect the number. `nodeId` is the
		// provider-native stable id, but its uniqueness scope is provider-specific (Azure work-item ids are
		// organization-scoped), so cross-scope consumers must include provider/domain/container identity too.
		// provider-apis declares this as a string, but some providers (notably
		// Azure's broadened work-item path) return a number at runtime. Keep the
		// public IssueShape contract truthful for consumers that use string APIs.
		id: toIssueIdentifier(issue.number),
		nodeId: issue.graphQLId ?? issue.id,
		title: issue.title,
		url: issue.url,
		createdDate: issue.createdDate,
		updatedDate: issue.updatedDate,
		closedDate: issue.closedDate ?? undefined,
		closed: state === 'closed',
		state: state,
		providerState: toIssueProviderState(issue.state),
		author: {
			id: issue.author?.id ?? '',
			// An absent name stays absent, matching {@link fromProviderAccount}; see `IssueMember.name`.
			name: issue.author?.name ?? undefined,
			avatarUrl: issue.author?.avatarUrl ?? undefined,
			url: issue.author?.url ?? undefined,
		},
		assignees:
			issue.assignees?.map(assignee => ({
				id: assignee.id ?? '',
				name: assignee.name ?? undefined,
				avatarUrl: assignee.avatarUrl ?? undefined,
				url: assignee.url ?? undefined,
			})) ?? [],
		project: toIssueProject(issue.project, provider),
		repository:
			issue.repository?.owner?.login != null
				? {
						owner: issue.repository.owner.login,
						repo: issue.repository.name,
						// provider-apis sends `''` for an id it doesn't know.
						id: issue.repository.id || undefined,
					}
				: undefined,
		labels: issue.labels.map(label => ({ color: label.color ?? undefined, name: label.name })),
		commentsCount: issue.commentCount ?? undefined,
		thumbsUpCount: issue.upvoteCount ?? undefined,
		body: issue.description ?? undefined,
		// Both Jira flavors return `/rest/api/2` wiki markup for the description.
		bodyFormat: isJiraIntegrationId(provider.id) ? 'jira-wiki' : undefined,
		// Only when known, so a row from any other provider keeps exactly the keys it always had.
		...(issue.descriptionField != null ? { bodyField: toIssueBodyField(issue.descriptionField) } : {}),
		issueType: issue.type ?? undefined,
		iterations: toIssueIterations(issue),
		// Only when tagged, so an untagged row keeps exactly the keys it always had.
		...(options?.projection != null ? { projection: options.projection } : {}),
		...toIssueViewer(issue, options?.viewer),
		// Only when the provider reports it, so a row from any other provider keeps exactly the keys it always had.
		...(issue.syncedWith != null ? { syncedWith: toIssueSyncedWith(issue.syncedWith) } : {}),
		// Only when the provider reports it (GitHub, GitLab, Linear), so `undefined` keeps meaning "not read" rather than
		// "none", and a row from any other provider keeps exactly the keys it always had.
		...(issue.milestone !== undefined ? { milestone: toIssueMilestone(issue.milestone) } : {}),
	};
	return copyReadProvenance(result, issue);
}

/**
 * provider-apis' `id` is a GitHub milestone's per-repository number and a GitLab milestone's bare database id, so the
 * GraphQL id, which is unique on the host, wins where there is one. A Linear project milestone has only its UUID.
 */
function toIssueMilestone(milestone: GitMilestone | null): IssueMilestone | null {
	if (milestone == null) return null;

	return {
		id: milestone.graphQLId || milestone.id,
		title: milestone.title,
		state: milestone.isOpen ? 'open' : 'closed',
		...(milestone.dueDate != null ? { dueDate: milestone.dueDate } : {}),
		// Linear sends `''`: a project milestone has no page of its own.
		...(milestone.url ? { url: milestone.url } : {}),
	};
}

function toIssueProject(project: ProviderIssue['project'], provider: ProviderReference): IssueProject | undefined {
	if (!project?.id || !project.resourceId || (!project.namespace && !isJiraIntegrationId(provider.id))) {
		return undefined;
	}

	return {
		id: project.id,
		name: project.name,
		resourceId: project.resourceId,
		// Jira identifies its site by resourceId; the API need not supply a display name for it.
		resourceName: project.namespace ?? '',
	};
}

function toIssueSyncedWith(syncedWith: NonNullable<ProviderIssue['syncedWith']>): IssueSyncedWith[] {
	return syncedWith.map(synced =>
		synced.owner != null
			? {
					provider: synced.service,
					id: synced.id,
					owner: synced.owner,
					repo: synced.repo,
					number: synced.number,
				}
			: { provider: synced.service, id: synced.id },
	);
}

export function toIssueBodyField(field: NonNullable<ProviderIssue['descriptionField']>): IssueBodyField {
	return { id: field.referenceName, name: field.name };
}

function toIssueIterations(issue: ProviderIssue): IssueIteration[] | undefined {
	// The two sources are mutually exclusive per provider: Azure reports a single `iteration` and no sprints, Jira
	// reports `sprints` and no iteration. Should a provider ever report both, the richer sprint metadata would be
	// dropped here, so revisit this branch rather than assuming the exclusivity still holds.
	if (issue.iteration != null) return [{ id: issue.iteration.path, name: issue.iteration.name }];
	if (!issue.sprints?.length) return undefined;

	return issue.sprints.map(sprint => ({
		id: sprint.id,
		name: sprint.name,
		isActive: sprint.isActive,
		startDate: sprint.startDate ?? undefined,
		endDate: sprint.endDate ?? undefined,
	}));
}

/**
 * Maps a raw provider-apis {@link ProviderRepository} to the GitLens-owned {@link ProviderRepositoryShape}
 * the ProviderBackend `listRepos` facade surfaces, so consumers don't depend on the SDK repo type. The SDK's
 * nullable fields (`webUrl`/`httpsUrl`/`sshUrl`/`defaultBranch`) collapse to `undefined`, matching the
 * `?? undefined` convention in {@link toIssueShape}/{@link toAccount}.
 */
export function toProviderRepositoryShape(repo: ProviderRepository): ProviderRepositoryShape {
	return {
		id: repo.id,
		namespace: repo.namespace,
		name: repo.name,
		project: repo.project ?? undefined,
		url: repo.webUrl ?? undefined,
		cloneUrlHttps: repo.httpsUrl ?? undefined,
		cloneUrlSsh: repo.sshUrl ?? undefined,
		defaultBranch: repo.defaultBranch?.name ?? undefined,
	};
}

export function issueFilterToReason(filter: IssueFilter): 'authored' | 'assigned' | 'mentioned' {
	switch (filter) {
		case IssueFilter.Author:
			return 'authored';
		case IssueFilter.Assignee:
			return 'assigned';
		case IssueFilter.Mention:
			return 'mentioned';
	}
}

export function toAccount(account: ProviderAccount, provider: ProviderReference): UserAccount {
	return {
		provider: provider,
		id: account.id,
		name: account.name ?? undefined,
		email: account.email ?? undefined,
		avatarUrl: account.avatarUrl ?? undefined,
		username: account.username ?? undefined,
	};
}

export const toProviderBuildStatusState = {
	[PullRequestStatusCheckRollupState.Success]: GitBuildStatusState.Success,
	[PullRequestStatusCheckRollupState.Failed]: GitBuildStatusState.Failed,
	[PullRequestStatusCheckRollupState.Pending]: GitBuildStatusState.Pending,
};

export const fromProviderBuildStatusState = {
	[GitBuildStatusState.Success]: PullRequestStatusCheckRollupState.Success,
	[GitBuildStatusState.Failed]: PullRequestStatusCheckRollupState.Failed,
	[GitBuildStatusState.Pending]: PullRequestStatusCheckRollupState.Pending,
	[GitBuildStatusState.ActionRequired]: PullRequestStatusCheckRollupState.Failed,
	// TODO: The rest of these are defaulted because we don't have a matching state for them
	[GitBuildStatusState.Error]: undefined,
	[GitBuildStatusState.Cancelled]: undefined,
	[GitBuildStatusState.OptionalActionRequired]: undefined,
	[GitBuildStatusState.Skipped]: undefined,
	[GitBuildStatusState.Running]: undefined,
	[GitBuildStatusState.Warning]: undefined,
};

/** Rolls every check context up into one state, the way a provider's own rollup does: failed, errored, or
 *  action-required fails; else pending or running is pending; else success — reading only the first context
 *  would call a pull request passing on the strength of whichever check happens to come back first. States
 *  carrying no verdict (cancelled, skipped, optional action required, warning) don't vote. Reads the raw
 *  state rather than `fromProviderBuildStatusState`, which drops errored and running to `undefined` and
 *  would let a lone success outvote a check still in flight. */
export function toStatusCheckRollupState(
	statuses: GitBuildStatus[] | null | undefined,
): PullRequestStatusCheckRollupState | undefined {
	if (!statuses?.length) return undefined;

	let rollup: PullRequestStatusCheckRollupState | undefined;
	for (const { state } of statuses) {
		switch (state) {
			case GitBuildStatusState.Failed:
			case GitBuildStatusState.Error:
			case GitBuildStatusState.ActionRequired:
				return PullRequestStatusCheckRollupState.Failed;
			case GitBuildStatusState.Pending:
			case GitBuildStatusState.Running:
				rollup = PullRequestStatusCheckRollupState.Pending;
				break;
			case GitBuildStatusState.Success:
				rollup ??= PullRequestStatusCheckRollupState.Success;
				break;
		}
	}
	return rollup;
}

export const toProviderPullRequestMergeableState = {
	[PullRequestMergeableState.Mergeable]: GitPullRequestMergeableState.Mergeable,
	[PullRequestMergeableState.Conflicting]: GitPullRequestMergeableState.Conflicts,
	[PullRequestMergeableState.Unknown]: GitPullRequestMergeableState.Unknown,
	[PullRequestMergeableState.FailingChecks]: GitPullRequestMergeableState.FailingChecks,
	[PullRequestMergeableState.BlockedByPolicy]: GitPullRequestMergeableState.Blocked,
};

export const fromProviderPullRequestMergeableState = {
	[GitPullRequestMergeableState.Mergeable]: PullRequestMergeableState.Mergeable,
	[GitPullRequestMergeableState.Conflicts]: PullRequestMergeableState.Conflicting,
	[GitPullRequestMergeableState.Blocked]: PullRequestMergeableState.BlockedByPolicy,
	[GitPullRequestMergeableState.FailingChecks]: PullRequestMergeableState.FailingChecks,
	[GitPullRequestMergeableState.Unknown]: PullRequestMergeableState.Unknown,
	[GitPullRequestMergeableState.Behind]: PullRequestMergeableState.Unknown,
	[GitPullRequestMergeableState.UnknownAndBlocked]: PullRequestMergeableState.Unknown,
	[GitPullRequestMergeableState.Unstable]: PullRequestMergeableState.Unknown,
};

export function toProviderPullRequestState(state: PullRequestState): GitPullRequestState {
	return state === 'opened'
		? GitPullRequestState.Open
		: state === 'closed'
			? GitPullRequestState.Closed
			: GitPullRequestState.Merged;
}

export function fromProviderPullRequestState(state: GitPullRequestState): PullRequestState {
	return state === GitPullRequestState.Open ? 'opened' : state === GitPullRequestState.Closed ? 'closed' : 'merged';
}

type PullRequestStateInput = PullRequestState | PullRequestStateFilter;

function toProviderPullRequestStatesCore(state: PullRequestStateInput): GitPullRequestState[] {
	switch (state) {
		case 'open':
		case 'opened':
			return [GitPullRequestState.Open];
		case 'closed':
			return [GitPullRequestState.Closed];
		case 'merged':
			return [GitPullRequestState.Merged];
		case 'all':
			return [GitPullRequestState.Open, GitPullRequestState.Closed, GitPullRequestState.Merged];
	}
}

/** Maps PR include/state filters to the SDK's `states` input. `undefined`/omitted preserves the open-only default. */
export function toProviderPullRequestStates(
	state: PullRequestStateInput | PullRequestStateInput[] | undefined,
): GitPullRequestState[] | undefined {
	if (state == null) return undefined;

	const states = (Array.isArray(state) ? state : [state]).flatMap(s => toProviderPullRequestStatesCore(s));
	return states.length > 0 ? [...new Set(states)] : undefined;
}

/**
 * Maps an issue state filter to the SDK's `states` input. `undefined`/omitted preserves the open-only default.
 *
 * Throws on any other value, which only an untyped caller can pass: read as omitted it would serve open issues as
 * the state that was asked for. Called before a read's first request, so the throw refuses the whole read.
 */
export function toProviderIssueStates(state: IssueStateFilter | undefined): GitIssueState[] | undefined {
	switch (state) {
		case undefined:
			return undefined;
		case 'open':
			return [GitIssueState.Open];
		case 'closed':
			return [GitIssueState.Closed];
		case 'all':
			return [GitIssueState.Open, GitIssueState.Closed];
		default:
			throw new Error(`Unknown issue state; expected one of open, closed, all`);
	}
}

/**
 * Resolves a normalized {@link ProviderScope} to the provider-appropriate read inputs, dispatching on the
 * provider's {@link PagingMode} (the authoritative per-provider scoping selector). Project-mode providers
 * (Azure issues, Jira) produce `projectInputs` from `org` + `project`; repo/repos-mode providers produce a
 * repo `GetRepoInput[]` from `scope.repos` (carrying `project` where relevant, e.g. Azure). This is the
 * single public entry point consumers can use instead of hand-building the three underlying representations.
 */
export function resolveProviderScope(
	scope: ProviderScope,
	pagingMode: PagingMode | undefined,
): { reposInput?: GetRepoInput[]; projectInputs?: { namespace: string; project: string }[] } {
	if (pagingMode === PagingMode.Project) {
		if (scope.org != null && scope.project != null) {
			return { projectInputs: [{ namespace: scope.org, project: scope.project }] };
		}
		return {};
	}

	const reposInput = scope.repos?.map(r => ({ namespace: r.owner, name: r.name, project: scope.project }));
	return { reposInput: reposInput };
}

export function providerPullRequestMatchesSearch(pr: ProviderPullRequest, search: string): boolean {
	const term = search.trim().toLowerCase();
	if (term.length === 0) return true;

	return pr.title.toLowerCase().includes(term) || (pr.description?.toLowerCase().includes(term) ?? false);
}

function toProviderRemoteInfo(ref: PullRequestRef | undefined): GitRepositoryRemoteInfo | null {
	// Match the SDK convention: only populate remoteInfo when both clone URLs are known.
	return ref?.cloneHttps && ref?.cloneSsh ? { cloneUrlHTTPS: ref.cloneHttps, cloneUrlSSH: ref.cloneSsh } : null;
}

export function toProviderPullRequest(pr: PullRequest): ProviderPullRequest {
	const prReviews = [...(pr.reviewRequests ?? []), ...(pr.latestReviews ?? [])];
	const result: ProviderPullRequest = {
		id: pr.id,
		graphQLId: pr.nodeId,
		number: pr.number ?? Number.parseInt(pr.id, 10),
		title: pr.title,
		description: pr.body ?? null,
		url: pr.url,
		state: toProviderPullRequestState(pr.state),
		isCrossRepository: pr.refs?.isCrossRepository ?? false,
		isDraft: pr.isDraft ?? false,
		createdDate: pr.createdDate,
		updatedDate: pr.updatedDate,
		closedDate: pr.closedDate ?? null,
		mergedDate: pr.mergedDate ?? null,
		commentCount: pr.commentsCount ?? null,
		upvoteCount: pr.thumbsUpCount ?? null,
		commitCount: pr.commitCount ?? null,
		fileCount: pr.filesChanged ?? null,
		additions: pr.additions ?? null,
		deletions: pr.deletions ?? null,
		author: toProviderAccount(pr.author),
		assignees: pr.assignees?.map(toProviderAccount) ?? null,
		baseRef:
			pr.refs?.base == null
				? null
				: {
						name: pr.refs.base.branch,
						oid: pr.refs.base.sha,
					},
		headRef:
			pr.refs?.head == null
				? null
				: {
						name: pr.refs.head.branch,
						oid: pr.refs.head.sha,
					},
		// `null` when the source carried no review data at all, rather than the empty array a lite read would
		// otherwise produce: `toCompletedReviews`/`toReviewRequests` map `null` back to `undefined`, which is what
		// lets a consumer tell "nobody has reviewed this" from "this read never fetched reviews" (see
		// `PullRequestShape.latestReviews`). An empty array from a full projection stays an empty array.
		reviews: pr.reviewRequests == null && pr.latestReviews == null ? null : toProviderReviews(prReviews),
		// Derived for provider-apis' categorizer (Launchpad), which reads a pending request as "waiting for review"
		// and a comment as "reviewer commented" even where the host made no decision.
		reviewDecision: toProviderReviewDecision(pr.reviewDecision, prReviews),
		repository:
			pr.repository != null
				? {
						id: pr.repository.id ?? '',
						name: pr.repository.repo,
						owner: {
							login: pr.repository.owner,
						},
						remoteInfo: toProviderRemoteInfo(pr.refs?.base),
					}
				: {
						id: '',
						name: '',
						owner: {
							login: '',
						},
						remoteInfo: null,
					},
		headRepository:
			// A deleted head repository has no owner or name: GitHub's rows leave them `undefined`, provider-apis' `''`.
			pr.refs?.head?.owner && pr.refs.head.repo
				? {
						id: pr.refs.head.repo,
						name: pr.refs.head.repo,
						owner: {
							login: pr.refs.head.owner,
						},
						remoteInfo: toProviderRemoteInfo(pr.refs.head),
						isFork: pr.refs.head.isFork,
					}
				: null,
		headCommit:
			pr.statusCheckRollupState != null
				? {
						buildStatuses: [
							{
								completedAt: null,
								description: '',
								name: '',
								state: toProviderBuildStatusState[pr.statusCheckRollupState],
								startedAt: null,
								stage: null,
								url: '',
							},
						],
					}
				: null,
		permissions:
			pr.viewerCanUpdate == null
				? null
				: {
						// An unknown access level doesn't block a merge. Only GitHub's reads know it; any other row
						// with a `viewerCanUpdate` got it from provider-apis' own `canMerge`, which a missing access
						// level must not overturn. provider-apis' categorizer reads absent `permissions` the same way.
						canMerge:
							pr.viewerCanUpdate === true &&
							(pr.repository.accessLevel == null ||
								pr.repository.accessLevel >= RepositoryAccessLevel.Write),
						canMergeAndBypassProtections:
							pr.viewerCanUpdate === true &&
							pr.repository.accessLevel != null &&
							pr.repository.accessLevel >= RepositoryAccessLevel.Admin,
					},
		mergeableState: pr.mergeableState ? toProviderPullRequestMergeableState[pr.mergeableState] : undefined,
	};
	return copyReadProvenance(result, pr);
}

/**
 * `options.currentAccount` is what `authoredByMe` and `viewer` are resolved against, or `null` where the read tried to
 * resolve it and couldn't: a row that names someone then gets {@link PullRequestShape.viewerUnresolved} instead.
 */
export function fromProviderPullRequest(
	pr: ProviderPullRequest,
	provider: Provider,
	options?: {
		project?: IssueProject;
		currentAccount?: { id: string; username?: string } | null;
		projection?: PullRequestProjection;
	},
): PullRequest {
	const repository = pr.repository;
	const repositoryName = repository?.name ?? '';
	const repositoryOwner = repository?.owner?.login ?? '';
	const repositoryRemoteInfo = repository?.remoteInfo;
	const headRepository = pr.headRepository;
	const headRepositoryRemoteInfo = headRepository?.remoteInfo;

	const result = new PullRequest(
		provider,
		fromProviderAccount(pr.author),
		pr.id,
		pr.graphQLId || pr.id,
		pr.title,
		pr.url ?? '',
		{
			owner: repositoryOwner,
			repo: repositoryName,
			// provider-apis sends `''` for an id it doesn't know.
			id: repository?.id || undefined,
		},
		fromProviderPullRequestState(pr.state),
		pr.createdDate,
		pr.updatedDate,
		pr.closedDate ?? undefined,
		pr.mergedDate ?? undefined,
		pr.mergeableState ? fromProviderPullRequestMergeableState[pr.mergeableState] : undefined,
		// The SDK's `permissions` can only say "can merge", so its `false` stays unknown rather than "can't update".
		pr.permissions?.canMerge || pr.permissions?.canMergeAndBypassProtections ? true : undefined,
		{
			base: {
				branch: pr.baseRef?.name ?? '',
				sha: pr.baseRef?.oid ?? '',
				repo: repositoryName,
				owner: repositoryOwner,
				exists: pr.baseRef != null,
				url: repositoryRemoteInfo?.cloneUrlHTTPS
					? repositoryRemoteInfo.cloneUrlHTTPS.replace(gitSuffixRegex, '')
					: '',
				cloneHttps: repositoryRemoteInfo?.cloneUrlHTTPS || undefined,
				cloneSsh: repositoryRemoteInfo?.cloneUrlSSH || undefined,
			},
			head: {
				branch: pr.headRef?.name ?? '',
				sha: pr.headRef?.oid ?? '',
				repo: headRepository?.name ?? '',
				owner: headRepository?.owner?.login ?? '',
				exists: pr.headRef != null,
				url: headRepositoryRemoteInfo?.cloneUrlHTTPS
					? headRepositoryRemoteInfo.cloneUrlHTTPS.replace(gitSuffixRegex, '')
					: '',
				cloneHttps: headRepositoryRemoteInfo?.cloneUrlHTTPS || undefined,
				cloneSsh: headRepositoryRemoteInfo?.cloneUrlSSH || undefined,
				isFork: headRepository?.isFork,
			},
			isCrossRepository: pr.isCrossRepository,
		},
		pr.isDraft,
		pr.additions ?? undefined,
		pr.deletions ?? undefined,
		pr.commentCount ?? undefined,
		pr.upvoteCount ?? undefined,
		pr.reviewDecision ? fromPullRequestReviewDecision[pr.reviewDecision] : undefined,
		toReviewRequests(pr.reviews),
		toCompletedReviews(pr.reviews),
		pr.assignees?.map(fromProviderAccount) ?? undefined,
		toStatusCheckRollupState(pr.headCommit?.buildStatuses),
		options?.project,
		pr.version,
		pr.commitCount ?? undefined,
		undefined, // stack
		pr.fileCount ?? undefined,
		pr.description ?? undefined,
		pr.number,
		options?.currentAccount != null
			? authoredByCurrentAccount(pr.author, provider, options.currentAccount)
			: undefined,
		options?.projection,
		options?.currentAccount ?? undefined,
		options?.currentAccount === null && pullRequestNamesPeople(pr) ? true : undefined,
		pr.milestone !== undefined ? toIssueMilestone(pr.milestone) : undefined,
		undefined, // mergeQueue
		undefined, // mergeQueueRequired
		undefined, // mergeQueueRemoval
		undefined, // checkRuns
		undefined, // checkRunsTruncated
		pr.labels?.map(label => ({ color: label.color ?? undefined, name: label.name })),
	);
	return copyReadProvenance(result, pr);
}

/**
 * A GitLens-native row (GitHub's own reads) tagged for the read that returned it, with `authoredByMe` and `viewer`
 * resolved by the same rule {@link fromProviderPullRequest} applies. Returns a copy: the mapper's row stays as it was
 * built.
 */
export function stampNativePullRequest(
	pr: PullRequest,
	options: { currentAccount?: { id: string; username?: string }; projection?: PullRequestProjection },
): PullRequest {
	return Object.assign(Object.create(PullRequest.prototype) as PullRequest, pr, {
		authoredByMe:
			options.currentAccount != null
				? authoredByCurrentAccount(pr.author, pr.provider, options.currentAccount)
				: undefined,
		viewer: options.currentAccount,
		projection: options.projection,
	});
}

/**
 * A row of an account-wide read as a `PullRequest`. GitHub's are GitLens-native, which {@link stampNativePullRequest}
 * tags; every other host's are provider-apis', which {@link fromProviderPullRequest} converts.
 */
export function toPullRequestRow(
	pr: ProviderPullRequest | PullRequest,
	provider: Provider,
	options: { currentAccount?: { id: string; username?: string } | null; projection?: PullRequestProjection },
): PullRequest {
	// Only an Azure DevOps viewer can be unresolved, and its rows are never native.
	return isNativePullRequest(pr)
		? stampNativePullRequest(pr, { ...options, currentAccount: options.currentAccount ?? undefined })
		: fromProviderPullRequest(pr, provider, options);
}

/**
 * By shape rather than by class, which a second copy of the model module fails: a native row is a `'pullrequest'` that
 * names its provider, which provider-apis' rows never do. Both, so a key provider-apis adds later can't reroute its
 * rows.
 */
export function isNativePullRequest(pr: ProviderPullRequest | PullRequest): pr is PullRequest {
	const row = pr as { type?: unknown; provider?: unknown };
	return row.type === 'pullrequest' && row.provider != null && typeof row.provider === 'object';
}

/**
 * Whether `pr` names anyone the current account could be: its author, an assignee or a reviewer. A row naming no one
 * needs no viewer, as nothing on it can be matched against one.
 */
export function pullRequestNamesPeople(pr: ProviderPullRequest | PullRequest): boolean {
	if (pr.author != null || pr.assignees?.length) return true;

	return isNativePullRequest(pr)
		? Boolean(pr.reviewRequests?.length || pr.latestReviews?.length)
		: Boolean(pr.reviews?.length);
}

/**
 * The viewer fields of an issue row naming `issue`'s people, from what its read resolved: `viewer` when it resolved
 * one, `viewerUnresolved` when it tried and couldn't (`null`), and neither for a row that names no one, as nothing on
 * it can be matched. Only the keys it sets, so a row resolved as before keeps exactly the keys it always had.
 */
export function toIssueViewer(
	issue: Parameters<typeof issueNamesPeople>[0],
	viewer: { id: string } | null | undefined,
): { viewer?: { id: string }; viewerUnresolved?: true } | undefined {
	if (viewer === undefined || !issueNamesPeople(issue)) return undefined;

	return viewer != null ? { viewer: viewer } : { viewerUnresolved: true };
}

/**
 * Whether `issue` names anyone the current account could be: its author or an assignee, by id. A row naming no one
 * gets no viewer, as nothing on it can be matched against one. Takes a raw row or a mapped one, so every read decides
 * alike.
 */
export function issueNamesPeople(issue: {
	readonly author?: { readonly id?: string | null } | null;
	readonly assignees?: readonly { readonly id?: string | null }[] | null;
}): boolean {
	return Boolean(issue.author?.id || issue.assignees?.some(a => a.id));
}

/**
 * GitLens' own GitHub GraphQL client keys people by login, while the current account's `id` is GitHub's
 * numeric database id, so an id-only match always misses there. The login is a unique handle on every
 * GitHub row shape, so the username fallback is safe there; elsewhere `toProviderAccount` fills `username`
 * from a display name that two people can share, so only GitHub and GitHub Enterprise get the fallback.
 *
 * A row without an author is unknown (`undefined`), not someone else's: it can still get a viewer for its reviewers.
 */
function authoredByCurrentAccount(
	author: { id?: string | null; username?: string | null } | null | undefined,
	provider: ProviderReference,
	currentAccount: { id: string; username?: string },
): boolean | undefined {
	if (author == null) return undefined;
	if (author.id === currentAccount.id) return true;

	const isGitHub =
		provider.id === GitCloudHostIntegrationId.GitHub ||
		provider.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	return isGitHub && currentAccount.username != null && author.username === currentAccount.username;
}

/** `options.viewer` as {@link toIssueShape} takes it. */
export function fromProviderIssue(
	issue: ProviderIssue,
	integration: Integration,
	options?: { project?: IssueProject; projection?: IssueProjection; viewer?: { id: string } | null },
): Issue {
	const identifier = toIssueIdentifier(issue.number);
	const state = getProviderIssueState(issue, integration.id);
	const viewer = toIssueViewer(issue, options?.viewer);
	const result = new Issue(
		integration,
		identifier,
		issue.graphQLId ?? issue.id,
		issue.title,
		issue.url ?? '',
		issue.createdDate,
		issue.updatedDate ?? issue.closedDate ?? issue.createdDate,
		state === 'closed',
		state,
		fromProviderAccount(issue.author),
		issue.assignees?.map(fromProviderAccount) ?? undefined,
		issue.repository != null
			? {
					owner: issue.repository.owner.login ?? '',
					repo: issue.repository.name,
					// provider-apis sends `''` for an id it doesn't know.
					id: issue.repository.id || undefined,
				}
			: undefined,
		issue.closedDate ?? undefined,
		issue.labels?.map(label => ({ name: label.name, color: label.color ?? undefined })),
		issue.commentCount ?? undefined,
		issue.upvoteCount ?? undefined,
		issue.description ?? undefined,
		options?.project != null
			? {
					id: options.project.id,
					name: options.project.name,
					resourceId: options.project.resourceId,
					resourceName: options.project.resourceName,
				}
			: toIssueProject(issue.project, integration),
		identifier,
		issue.type ?? undefined,
		toIssueProviderState(issue.state),
		integration.id === IssuesCloudHostIntegrationId.Jira ? 'jira-wiki' : undefined,
		toIssueIterations(issue),
		options?.projection,
		issue.descriptionField != null ? toIssueBodyField(issue.descriptionField) : undefined,
		viewer?.viewer,
		viewer?.viewerUnresolved,
		issue.syncedWith != null ? toIssueSyncedWith(issue.syncedWith) : undefined,
		// As in `toIssueShape`.
		issue.milestone !== undefined ? toIssueMilestone(issue.milestone) : undefined,
	);
	return copyReadProvenance(result, issue);
}
