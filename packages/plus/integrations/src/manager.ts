import type {
	GitHubGetIssueClonePrefillInput,
	GitHubIssueClonePrefillResult,
} from '@gitkraken/provider-apis/providers';
import type { GitHubApi } from '@gitlens/git-github/api/github.js';
import type { GitHubIssueTemplatesResult } from '@gitlens/git-github/api/issueTemplates.js';
import type { GitHubIssueDelete, GitHubIssueWrite, IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubPullRequestReviewRequestOptionsQuery,
	GitHubPullRequestReviewRequestWrite,
	PullRequestReviewRequestOptionsResult,
	PullRequestReviewRequestsResult,
	PullRequestReviewRequestWriteResult,
} from '@gitlens/git-github/api/pullRequestReviewRequests.js';
import type {
	GitHubPullRequestDiff,
	GitHubPullRequestReviewWrite,
	PullRequestDiffResult,
	PullRequestReviewsResult,
	PullRequestReviewWriteResult,
} from '@gitlens/git-github/api/pullRequestReviews.js';
import type {
	GitHubPullRequestCreateTarget,
	GitHubPullRequestWrite,
	GitHubPullRequestWriteTarget,
	GitHubPullRequestWriteTargetQuery,
	PullRequestCreateCapabilityResult,
	PullRequestWriteResult,
	PullRequestWriteTargetResult,
} from '@gitlens/git-github/api/pullRequestWrites.js';
import type { RefSet } from '@gitlens/git/models/autolink.js';
import type { IssueSearchCriteria, IssueShape, IssueStateFilter } from '@gitlens/git/models/issue.js';
import type {
	PullRequest,
	PullRequestSearchCriteria,
	PullRequestShape,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import type { Event } from '@gitlens/utils/event.js';
import type { ConfiguredIntegrationsChangeEvent } from './authentication/configuredIntegrationService.js';
import type { ConfiguredIntegrationDescriptor } from './authentication/models.js';
import type {
	CloudGitSelfManagedHostIntegrationIds,
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IntegrationIds,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
	SupportedCloudIntegrationIds,
} from './constants.js';
import type {
	AsanaTaskCreateOptions,
	AsanaTaskCreateOptionsResult,
	AsanaTaskDeleteOptions,
	AsanaTaskDeleteResult,
	AsanaTaskWriteAccountResult,
	AsanaTaskWriteOptions,
	AsanaTaskWriteOptionsResult,
	AsanaTaskWriteResult,
	AsanaTaskWriteScope,
	AsanaTaskWriteTargetOptions,
} from './models/asanaTaskWrites.js';
import type {
	AzurePullRequestCreateCapabilityOptions,
	AzurePullRequestCreateCapabilityResult,
	AzurePullRequestWriteOptions,
	AzurePullRequestWriteResult,
	AzurePullRequestWriteTargetOptions,
	AzurePullRequestWriteTargetResult,
	AzureServerPullRequestWriteOptions,
	AzureServerPullRequestWriteScope,
	AzureServerPullRequestWriteTargetOptions,
} from './models/azurePullRequestWrites.js';
import type {
	BitbucketPullRequestCreateCapabilityOptions,
	BitbucketPullRequestCreateCapabilityResult,
	BitbucketPullRequestMergeStatusOptions,
	BitbucketPullRequestMergeStatusResult,
	BitbucketPullRequestWriteOptions,
	BitbucketPullRequestWriteReleaseOptions,
	BitbucketPullRequestWriteReleaseResult,
	BitbucketPullRequestWriteResult,
	BitbucketPullRequestWriteTargetOptions,
	BitbucketPullRequestWriteTargetResult,
} from './models/bitbucketPullRequestWrites.js';
import type {
	BitbucketServerPullRequestCreateCapabilityResult,
	BitbucketServerPullRequestWriteOptions,
	BitbucketServerPullRequestWriteResult,
	BitbucketServerPullRequestWriteScope,
	BitbucketServerPullRequestWriteTargetOptions,
	BitbucketServerPullRequestWriteTargetResult,
} from './models/bitbucketServerPullRequestWrites.js';
import type {
	GitHubIssueAssignableUsersOptions,
	GitHubIssueAssignableUsersResult,
	GitHubIssueAssigneesResolveOptions,
	GitHubIssueAssigneesResult,
	GitHubIssueAssigneesWriteOptions,
} from './models/githubIssueAssignees.js';
import type {
	GitHubIssueFieldResolveOptions,
	GitHubIssueFieldResult,
	GitHubIssueFieldsListOptions,
	GitHubIssueFieldsListResult,
	GitHubIssueFieldWriteOptions,
} from './models/githubIssueField.js';
import type {
	GitHubIssueLabelsListOptions,
	GitHubIssueLabelsListResult,
	GitHubIssueLabelsResolveOptions,
	GitHubIssueLabelsResult,
	GitHubIssueLabelsWriteOptions,
} from './models/githubIssueLabels.js';
import type {
	GitHubIssueMilestoneResolveOptions,
	GitHubIssueMilestoneResult,
	GitHubIssueMilestonesListOptions,
	GitHubIssueMilestonesListResult,
	GitHubIssueMilestoneWriteOptions,
} from './models/githubIssueMilestone.js';
import type {
	GitHubIssueProjectFieldsResolveOptions,
	GitHubIssueProjectFieldsResult,
	GitHubIssueProjectFieldWriteOptions,
	GitHubIssueProjectResolveOptions,
	GitHubIssueProjectResult,
	GitHubIssueProjectsListOptions,
	GitHubIssueProjectsListResult,
	GitHubIssueProjectStatusResolveOptions,
	GitHubIssueProjectStatusResult,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
	GitHubIssueProjectWriteResult,
} from './models/githubIssueProject.js';
import type {
	GitHubIssueStatusesListOptions,
	GitHubIssueStatusesListResult,
	GitHubIssueStatusResolveOptions,
	GitHubIssueStatusResult,
	GitHubIssueStatusWriteOptions,
} from './models/githubIssueStatus.js';
import type {
	GitHubIssueTypeResolveOptions,
	GitHubIssueTypeResult,
	GitHubIssueTypesListOptions,
	GitHubIssueTypesListResult,
	GitHubIssueTypeWriteOptions,
} from './models/githubIssueType.js';
import type {
	GitHubPullRequestMetadataOptions,
	GitHubPullRequestMetadataResult,
	GitHubPullRequestMetadataWriteOptions,
	GitHubPullRequestMetadataWriteResult,
} from './models/githubPullRequestMetadata.js';
import type {
	GitHubPullRequestProjectFieldsResolveOptions,
	GitHubPullRequestProjectFieldsResult,
	GitHubPullRequestProjectFieldWriteOptions,
	GitHubPullRequestProjectResolveOptions,
	GitHubPullRequestProjectResult,
	GitHubPullRequestProjectsListOptions,
	GitHubPullRequestProjectsListResult,
	GitHubPullRequestProjectStatusResolveOptions,
	GitHubPullRequestProjectStatusResult,
	GitHubPullRequestProjectStatusWriteOptions,
	GitHubPullRequestProjectWriteOptions,
	GitHubPullRequestProjectWriteResult,
} from './models/githubPullRequestProject.js';
import type {
	GitLabIssueCreateOptions,
	GitLabIssueCreateOptionsResult,
	GitLabIssueDeleteOptions,
	GitLabIssueWriteAddress,
	GitLabIssueWriteOptions,
	GitLabIssueWriteOptionsResult,
	GitLabIssueWriteResult,
	GitLabIssueWriteTargetOptions,
	GitLabIssueWriteTargetResult,
} from './models/gitlabIssueWrites.js';
import type {
	GitLabMergeRequestCreateOptions,
	GitLabMergeRequestCreateOptionsResult,
	GitLabMergeRequestDeleteOptions,
	GitLabMergeRequestWriteAddress,
	GitLabMergeRequestWriteOptions,
	GitLabMergeRequestWriteOptionsResult,
	GitLabMergeRequestWriteResult,
	GitLabMergeRequestWriteTargetOptions,
	GitLabMergeRequestWriteTargetResult,
} from './models/gitlabMergeRequestWrites.js';
import type {
	CaptureRelationshipCurrency,
	ClosingReferencesOptions,
	ClosingReferencesResult,
	ClosingReferenceWriteOptions,
	ClosingReferenceWriteResult,
	IssueActivityOptions,
	IssueActivityResult,
	IssueArtifactOptions,
	IssueArtifactPrepareOptions,
	IssueArtifactPrepareResult,
	IssueArtifactResult,
	IssueArtifactsOptions,
	IssueArtifactsResult,
	IssueArtifactWriteOptions,
	IssueArtifactWriteResult,
	IssueCommentModerationOptions,
	IssueCommentModerationPrepareOptions,
	IssueCommentModerationPrepareResult,
	IssueCommentModerationResult,
	IssueCommentModerationWriteOptions,
	IssueCommentModerationWriteResult,
	IssueCommentOptions,
	IssueCommentPrepareOptions,
	IssueCommentPrepareResult,
	IssueCommentResult,
	IssueCommentsOptions,
	IssueCommentsResult,
	IssueCommentWriteOptions,
	IssueCommentWriteResult,
	IssueConversationOptions,
	IssueConversationPrepareOptions,
	IssueConversationPrepareResult,
	IssueConversationResult,
	IssueConversationWriteOptions,
	IssueConversationWriteResult,
	IssueLinksOptions,
	IssueLinksResult,
	IssueLinkWriteOptions,
	IssueLinkWriteResult,
	IssueNotificationPrepareOptions,
	IssueNotificationPrepareResult,
	IssueNotificationsOptions,
	IssueNotificationsResult,
	IssueNotificationWriteOptions,
	IssueNotificationWriteResult,
	IssueParticipantsOptions,
	IssueParticipantsResult,
	IssueReactionPrepareOptions,
	IssueReactionPrepareResult,
	IssueReactionsOptions,
	IssueReactionsResult,
	IssueReactionWriteOptions,
	IssueReactionWriteResult,
	IssueRelationshipsOptions,
	IssueRelationshipsResult,
	IssueRelationshipWriteOptions,
	IssueRelationshipWriteResult,
	IssueSubscriptionOptions,
	IssueSubscriptionPrepareOptions,
	IssueSubscriptionPrepareResult,
	IssueSubscriptionResult,
	IssueSubscriptionWriteOptions,
	IssueSubscriptionWriteResult,
	IssueTransferOptions,
	IssueTransferPrepareOptions,
	IssueTransferPrepareResult,
	IssueTransferResolveOptions,
	IssueTransferResolveResult,
	IssueTransferResult,
	IssueTransferWriteOptions,
	IssueTransferWriteResult,
	LinkedBranchesOptions,
	LinkedBranchesResult,
	LinkedBranchPrepareOptions,
	LinkedBranchPrepareResult,
	LinkedBranchWriteOptions,
	LinkedBranchWriteResult,
	PullRequestCommentOptions,
	PullRequestCommentPrepareOptions,
	PullRequestCommentPrepareResult,
	PullRequestCommentResult,
	PullRequestCommentsOptions,
	PullRequestCommentsResult,
	PullRequestCommentWriteOptions,
	PullRequestCommentWriteResult,
	PullRequestConversationOptions,
	PullRequestConversationPrepareOptions,
	PullRequestConversationPrepareResult,
	PullRequestConversationResult,
	PullRequestConversationWriteOptions,
	PullRequestConversationWriteResult,
	PullRequestNotificationOptions,
	PullRequestNotificationPrepareOptions,
	PullRequestNotificationPrepareResult,
	PullRequestNotificationResult,
	PullRequestNotificationWriteOptions,
	PullRequestNotificationWriteResult,
	PullRequestReactionPrepareOptions,
	PullRequestReactionPrepareResult,
	PullRequestReactionsOptions,
	PullRequestReactionsResult,
	PullRequestReactionWriteOptions,
	PullRequestReactionWriteResult,
} from './models/issueRelationships.js';
import type {
	IssueTrackerCreateOptions,
	IssueTrackerCreateOptionsResult,
	IssueTrackerDeleteOptions,
	IssueTrackerIssueWriteOptions,
	IssueTrackerIssueWriteOptionsResult,
	IssueTrackerWriteOptions,
	IssueTrackerWriteResult,
	IssueTrackerWriteTargetOptions,
	IssueTrackerWriteTargetResult,
} from './models/issueTrackerWrites.js';
import type {
	LinearIssueCreateOptions,
	LinearIssueCreateOptionsResult,
	LinearIssueDeleteOptions,
	LinearIssueDeleteResult,
	LinearIssueWriteOptions,
	LinearIssueWriteOptionsResult,
	LinearIssueWriteResult,
	LinearIssueWriteTargetOptions,
} from './models/linearIssueWrites.js';
import type {
	GitHostIntegration,
	IntegrationById,
	IntegrationResult,
	IssuesIntegration,
	SearchMyPullRequestsOptions,
} from './models/publicIntegration.js';
import type {
	TrelloCardCreateOptions,
	TrelloCardCreateOptionsResult,
	TrelloCardDeleteOptions,
	TrelloCardDeleteResult,
	TrelloCardWriteOptions,
	TrelloCardWriteOptionsResult,
	TrelloCardWriteResult,
	TrelloCardWriteTargetOptions,
} from './models/trelloCardWrites.js';
import type {
	WorkItemAddress,
	WorkItemCreateOptions,
	WorkItemCreateOptionsResult,
	WorkItemDeleteOptions,
	WorkItemDeleteResult,
	WorkItemWriteOptions,
	WorkItemWriteOptionsResult,
	WorkItemWriteResult,
	WorkItemWriteTargetOptions,
	WorkItemWriteTargetResult,
} from './models/workItemWrites.js';
import type { IssueFilter, IssueSorting, PullRequestFilter, SupportedFilters } from './providerFilters.js';
import type { IssueEtagInclude, PullRequestEtagInclude } from './reads/etag.js';
import type {
	ConnectionStateChangeEvent,
	CurrentAccountResult,
	IssueBatchResult,
	IssueBatchTarget,
	IssueCountResult,
	IssueCountScope,
	ProviderBroadenResult,
	ProviderLinearProjectShape,
	ProviderOrganization,
	ProviderPagedResult,
	ProviderPullRequestSearchResult,
	ProviderRepositoryShape,
	ProviderResult,
	ProviderSweepResult,
	PullRequestActivityResult,
	PullRequestActivityTarget,
	PullRequestBatchResult,
	PullRequestBatchTarget,
	PullRequestBranchResult,
	PullRequestBranchTarget,
	PullRequestCheckLogResult,
	PullRequestCheckLogTarget,
	PullRequestCountResult,
	PullRequestCountScope,
	PullRequestForCommitResult,
	ResolveRepositoryResult,
} from './results.js';
import type { Source } from './telemetry.js';

type WriteConnection = { providerId: IntegrationIds; connectionId: string };

type IssueWriteConnection = WriteConnection & {
	/** Required for GitHub Enterprise Server. Must match the configured connection's host and port. */
	domain?: string;
	/** When provided, the exact credential for this operation must authenticate as this GitHub login. */
	expectedLogin?: string;
};

export type GitHubIssueClonePrefillOptions = WriteConnection & {
	expectedLogin: string;
} & GitHubGetIssueClonePrefillInput;
export type GitHubIssueTemplatesOptions = WriteConnection & { expectedLogin: string; owner: string; repo: string };
export type IssueWriteOptions = IssueWriteConnection &
	GitHubIssueWrite &
	({ clone?: undefined } | { expectedLogin: string });
/**
 * `intent: 'delete'` also requires that the connection may delete the issue, so a host can refuse before asking
 * the user to confirm a deletion GitHub would reject.
 */
export type IssueWriteTargetOptions = IssueWriteConnection & GitHubIssueDelete & { intent?: 'delete' };
export type IssueDeleteOptions = IssueWriteConnection & GitHubIssueDelete;
/** The canonical node ID, and the issue as GitHub reports it now: where it lives, its URL, title and state. */
export type IssueWriteTargetResult =
	| { ok: true; nodeId: string; issue: Extract<IssueWriteResult, { ok: true }>['issue'] }
	| Extract<IssueWriteResult, { ok: false }>;

type PullRequestWriteConnection = WriteConnection & {
	/** Required for GitHub Enterprise Server. The HTTP(S) origin of the configured installation. */
	domain?: string;
	/** Required for GitHub Enterprise Server. The login the selected credential must authenticate as. */
	expectedLogin?: string;
};

export type PullRequestWriteOptions = PullRequestWriteConnection & GitHubPullRequestWrite;
export type PullRequestWriteTargetOptions = PullRequestWriteConnection & GitHubPullRequestWriteTargetQuery;
export type PullRequestCreateCapabilityOptions = PullRequestWriteConnection & GitHubPullRequestCreateTarget;

type PullRequestReviewRequestConnection = PullRequestWriteConnection & { expectedLogin: string };

export type PullRequestReviewRequestsOptions = PullRequestReviewRequestConnection & GitHubPullRequestWriteTarget;
export type PullRequestReviewsOptions = PullRequestReviewRequestsOptions;
export type PullRequestDiffOptions = PullRequestReviewRequestConnection & GitHubPullRequestDiff;
export type PullRequestReviewWriteOptions = PullRequestReviewRequestConnection & GitHubPullRequestReviewWrite;
export type PullRequestReviewRequestOptionsQuery = PullRequestReviewRequestConnection &
	GitHubPullRequestReviewRequestOptionsQuery;
export type PullRequestReviewRequestWriteOptions = PullRequestReviewRequestConnection &
	GitHubPullRequestReviewRequestWrite;

/** Neutral repository input accepted by repo-scoped provider reads. */
export interface ProviderRepositoryInput {
	namespace: string;
	name: string;
	project?: string;
	id?: string;
}

export type ProviderRepositoriesInput = (string | number)[] | ProviderRepositoryInput[];

/**
 * One provider slice in a pull-request sweep: a provider, optionally pinned to one of its connections.
 *
 * A sweep may carry several targets of one provider, one per connection (two GitHub Enterprise installations,
 * two Bitbucket Data Center servers, two github.com accounts). A target is identified by its provider,
 * `connectionId` and the host its `domain` names; repeating one throws a `TypeError`. When a provider has more
 * than one target, every one of them must name a `connectionId` or, on a self-managed provider, a `domain` (a cloud
 * provider's read ignores `domain`): an unnamed target reads the provider's primary connection, which may be one
 * of the named ones, so it would be read twice and its rows attributed ambiguously. A single unnamed target reads
 * the primary connection.
 *
 * `domain` is a fallback for self-managed hosts whose authentication provider doesn't persist a configured
 * connection; a configured `connectionId` domain takes precedence when both are supplied. It must come from
 * the trusted authentication configuration, not repository or remote data.
 */
export interface ProviderSweepTarget {
	providerId: IntegrationIds;
	connectionId?: string;
	domain?: string;
	/**
	 * Repositories this target reads, so each connection can carry its own. It overrides the sweep-level `repos`
	 * for this target, like `filters`; an empty array reads the target account-wide, as an empty sweep-level
	 * one does.
	 */
	repos?: ProviderRepositoriesInput;
	/**
	 * Relationship filters for this provider slice. With `repos`, members are provider query
	 * constraints; without `repos`, they form an exact OR union. The whole set is validated against the
	 * selected path's capabilities.
	 *
	 * This per-target form lets a cross-provider sweep preserve provider-specific semantics without leaking
	 * provider query details into the consumer. It overrides the sweep-level `filters` for this target.
	 */
	filters?: PullRequestFilter[];
}

/**
 * One target's contribution to a pull-request sweep, reported as it settles.
 *
 * A sweep makes a single call and distributes its targets internally, so its aggregate result carries no
 * per-target timing at all and only derivable per-target counts. This is the boundary that exposes them, for a
 * host attributing a slow or failing sweep to the provider responsible.
 *
 * `outcome` is reported as one value rather than the underlying booleans because a consumer buckets by it, and
 * because "the whole target is unusable" and "the target returned a slice with a gap" are different facts:
 * a `failed-provider` target contributes nothing, a `fetch-failed` one contributes `count` rows that are
 * incomplete. `skipped` is a target that resolved to no reachable connection and is deliberately not
 * attributed in the aggregate result — reported anyway so a consumer counting targets never loses one.
 *
 * A target that produced no slice at all reports `count: 0` and `truncated: false` — always for `skipped`, and
 * for `failed-provider` as `drainPullRequests` reports it today. Read those fields rather than deriving them
 * from `outcome`: they are the target's own values, not constants the outcome guarantees.
 */
export interface ProviderSweepTargetEvent {
	providerId: IntegrationIds;
	/**
	 * The self-managed host this target selects, resolved from its configured connection, its explicit domain,
	 * or the provider's primary configured host — the same rule the read itself uses, and the same one whether
	 * the target drained fully or was rejected by the first guard.
	 *
	 * Always `undefined` for a cloud provider: it has a single host, so there is nothing to disambiguate. Group
	 * by `providerId` and treat this as a label, not part of the key.
	 */
	domain: string | undefined;
	connectionId: string | undefined;
	/**
	 * Rows this target contributed to the aggregate result. The sweep concatenates target slices without a
	 * cross-target pass — duplicates are collapsed per target, across its own pages — so these sum to exactly
	 * `items.length`, and a sum that disagrees means a target went unreported.
	 */
	count: number;
	/**
	 * Wall time from this target's worker picking it up to its slice being ready.
	 *
	 * Targets in the same sweep run concurrently, so these intervals OVERLAP and are not additive: summing them
	 * across a sweep exceeds the sweep's own duration. Compare them against each other, not against a total.
	 */
	durationMs: number;
	/**
	 * Wall time between the fan-out starting and this target's worker picking the target up.
	 *
	 * Structurally 0 only while the target count fits the fan-out's concurrency limit, which a selection of a
	 * few providers does and the default sweep does NOT: with no `targets`/`providerIds` it opens one target per
	 * supported git host, more than the limit, so the last ones genuinely wait. A non-zero value there is the
	 * normal case, not an anomaly — it is the cost of the bound, and only worth acting on if it rivals
	 * `durationMs`.
	 */
	queueWaitMs: number;
	outcome: 'ok' | 'failed-provider' | 'fetch-failed' | 'skipped';
	/** Whether this target left pages unread. */
	truncated: boolean;
}

type ProviderSweepSelection =
	| {
			targets: readonly ProviderSweepTarget[];
			providerIds?: never;
			connectionId?: never;
	  }
	| {
			targets?: never;
			providerIds?: IntegrationIds[];
			/**
			 * Legacy single-provider selector. It is ignored when `providerIds` contains more than one provider;
			 * use `targets` to select connections independently in a multi-provider sweep.
			 */
			connectionId?: string;
	  };

/**
 * One org slice in an issue-broadening fan-out. `domain` is a fallback for self-managed hosts whose
 * authentication provider doesn't persist a configured connection; a configured `connectionId` domain takes
 * precedence when both are supplied. It must come from the trusted authentication configuration, not
 * repository or remote data.
 */
export interface ProviderBroadenOrg {
	providerId: IntegrationIds;
	name: string;
	connectionId?: string;
	domain?: string;
}

type PullRequestSweepCommonOptions = {
	/** Repositories every target reads unless it carries its own `repos`. */
	repos?: ProviderRepositoriesInput;
	/** Named `states` to match {@link IntegrationManager.listPullRequestsPage}; a mismatch here read as silently ignored. */
	states?: PullRequestStateFilter[];
	/**
	 * Relationship filters applied to every target. Repo-scoped reads combine them as provider query
	 * constraints (normally an intersection); account-wide reads form an exact OR union. The set is validated
	 * against `pullRequests` or `pullRequestsAccountWide`, respectively. A target's own `filters` overrides this.
	 */
	filters?: PullRequestFilter[];
	/**
	 * Account-wide only: include review-requested PRs when the provider's native "my PRs" query omits them.
	 * This extends the provider-native result; it is not a narrowing filter.
	 */
	includeReviewRequested?: boolean;
	/**
	 * Account-wide only: fetch the full PR projection (review decision, review requests, latest reviews)
	 * instead of the default summary/lite one. Opt-in because it enlarges every account-wide page; callers
	 * that classify by review state (e.g. a "needs my review" surface) set it, others keep the lean read.
	 *
	 * GitHub/GHE only today — no other provider's account-wide read has a projection switch, so they return
	 * their native shape regardless. A cross-provider sweep therefore gets reviews from GitHub targets and
	 * whatever the others natively carry; it is a breadth request, not a guarantee, so it does not refuse
	 * (unlike `filters`, where dropping a member would change the requested set).
	 *
	 * Projection only: it cannot change which pull requests come back. Every GitHub account-wide read goes through
	 * the same search whether or not it is set, so the Launchpad ignored-repository and organization qualifiers
	 * (and the per-facet result ceiling) apply the same either way. What it costs is the reduced page size, and a
	 * document whose weight scales with the number of relationship × state facets in flight.
	 */
	includeReviews?: boolean;
	forceSync?: boolean;
	/**
	 * Repo-scoped targets only: most per-repository requests one provider read keeps in flight. Defaults to 6.
	 * Only hosts that read repository by repository fan out — GitLab, GitLab self-managed, Bitbucket Cloud,
	 * Bitbucket Data Center and Azure DevOps; GitHub/GHE send one query whatever the repo count. A sweep runs up
	 * to 6 targets at once, each with this bound.
	 */
	scopeConcurrency?: number;
	/**
	 * Azure DevOps, repo-scoped targets only: `false` skips the lookup that fills each row's clone URLs, saving one
	 * request per repository (and fork source) per page. Rows then carry no `refs.base.url`/`refs.head.url`
	 * (empty) and no `cloneHttps`/`cloneSsh`, so leave it on for rows that will be checked out or matched to local
	 * remotes. Defaults to `true`; other providers ignore it.
	 */
	includeRemoteInfo?: boolean;
	/**
	 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com for this
	 * read: `true` selects it, `false` doesn't, omitted follows the host's `ConfigProvider.getPullRequestReadOptions`.
	 * Account-wide targets only; a repo-scoped read goes through provider-apis, which selects none, and every other
	 * provider ignores it. Selecting it costs a rate-limit request per row.
	 */
	mergeQueue?: boolean;
	/**
	 * GitHub/GHE only: gives each row as complete as a `getPullRequestsBatch` row the `etag` that read, with these
	 * includes, would give it. An unknown value refuses every target the sweep reaches.
	 */
	etagIncludes?: readonly PullRequestEtagInclude[];
	/**
	 * Page budget per provider. A stop at this budget with a resumable cursor is reported as
	 * `pagination-incomplete` with `recovery: 'page-budget'`. A part no budget reaches is reported beside it
	 * with `recovery: 'none'`: a `provider-limit` omission when the reported match count exceeds the provider's
	 * known result limit.
	 */
	maxPages?: number;
	/**
	 * Fired once per target as it settles, for host-side per-provider attribution.
	 *
	 * Observation only: it cannot influence the sweep, and a SYNCHRONOUS throw is swallowed rather than allowed
	 * to turn a successful target into a failed one. Return nothing and do no async work: the `void` return type
	 * admits an `async` callback, but nothing awaits it, so a rejection from one escapes that guarantee as an
	 * unhandled rejection. It is also invoked synchronously in the middle of the fan-out — do not re-enter the
	 * manager from it.
	 *
	 * Omitting it costs nothing at all, not even a clock read, so a host that only measures behind a gate can
	 * leave the gate off without paying for the option.
	 *
	 * It reports how a target SETTLED, not every way one can end, and **delivery does not stop when the sweep
	 * fails**: if a target's read throws instead of reporting failure through its slice, the sweep rejects with
	 * that error, but its sibling targets are already in flight and are not cancelled, so their events still
	 * arrive — after the returned promise has rejected. Key the accumulator to the call rather than closing it
	 * on rejection, or a late event lands in whatever bucket is current by then.
	 */
	onTargetSettled?: (event: ProviderSweepTargetEvent) => void;
};

export type PullRequestSweepOptions = PullRequestSweepCommonOptions & ProviderSweepSelection;

export type ClosedPullRequestSweepOptions = Omit<PullRequestSweepCommonOptions, 'states'> & ProviderSweepSelection;

/**
 * Organization discovery either fans out without a provider-specific target, or pins every scoped selector
 * to one provider. A `connectionId`/`domain` without `providerId` is ambiguous and therefore unrepresentable.
 */
export type ListOrgsOptions =
	| {
			providerId: IntegrationIds;
			connectionId?: string;
			domain?: string;
	  }
	| {
			providerId?: never;
			connectionId?: never;
			domain?: never;
	  };

/**
 * Project discovery follows the same provider-targeting rule as {@link ListOrgsOptions}; `org` may still
 * narrow either a single-provider read or the unscoped fan-out.
 */
export type ListProjectsOptions =
	| {
			providerId: IntegrationIds;
			org?: string;
			connectionId?: string;
			domain?: string;
	  }
	| {
			providerId?: never;
			org?: string;
			connectionId?: never;
			domain?: never;
	  };

export type GetAutolinkReferencesOptions = {
	providerId: IssuesCloudHostIntegrationId.Jira | IssuesSelfManagedHostIntegrationId.JiraServer;
	connectionId?: string;
	/** Trusted self-managed domain fallback, as on the other provider reads. */
	domain?: string;
	/** Drops discovery and awaits a fresh build; retires builds started before the refresh. */
	forceSync?: boolean;
};

/** Linear Project discovery reads one Linear connection: the primary, or the one `connectionId` names. */
export type ListLinearProjectsOptions = {
	connectionId?: string;
	/** Drops the cached Project list and re-syncs the connection before reading, as the other reads' `forceSync`. */
	forceSync?: boolean;
};

/**
 * Public, provider-neutral integration facade. Provider clients and integration model instances remain private
 * implementation details so SDK changes don't expand this contract.
 *
 * ## Paging contract
 *
 * Every paged read (`listRepos`, `listPullRequestsPage`, `searchPullRequestsPage`, `listIssuesPage`,
 * `listIssueTrackerIssuesPage`, `broadenIssues`) takes both `page` and `cursor`, and the two are NOT
 * interchangeable:
 *
 * - **Supplying `cursor` guarantees a single upstream round trip per provider scope.** A threaded continuation
 *   is handed to the provider as-is; the facade never walks the pages before it. This is a guarantee, not an
 *   optimization: a consumer that threads `cursor` back pays O(1) requests per page.
 * - **Supplying only `page` (> 1) may cost O(page) upstream requests.** Cursor-backed reads such as GitHub
 *   searches and broaden fan-outs can't be addressed by number, so the facade drains the pages before the
 *   requested one internally and returns just page N. Providers whose account-wide reads aggregate into one
 *   terminal page do not incur that drain. The fallback for cursor-backed reads MUST be kept: it supports the
 *   first page-number-only read after a refresh, where no cursor was persisted.
 * - Prefer `cursor` when both are available. Pass `page` alongside it so the result's positional
 *   `page.currentPage` reflects where the caller is (the convention is documented on `ProviderPageInfo`); the
 *   cursor, not the page number, is what actually advances the read.
 * - `hasMore` is only ever true with a `cursor` the caller can act on. A provider that reports another page
 *   but hands back no usable continuation is reported as terminal-but-incomplete (`hasMore: false` +
 *   `page.truncated`), never as a page that can't be requested.
 */
export interface IntegrationManager {
	readonly onDidChange: Event<ConfiguredIntegrationsChangeEvent>;
	readonly onDidChangeConnectionState: Event<ConnectionStateChangeEvent>;

	dispose(): void;

	getConfigured(
		id?: IntegrationIds,
		options?: { cloud?: boolean; domain?: string },
	): ConfiguredIntegrationDescriptor[];
	/**
	 * The `filters` a provider accepts on `listPullRequestsPage`/`listIssuesPage` and the sweeps.
	 *
	 * The filter contract is all-or-nothing: a set containing even one unsupported filter is refused (empty
	 * `items` + a warning + `fetchFailed`) rather than narrowed, because falling through to an unfiltered read
	 * would return every pull request instead of the user's. Intersect against this before the read so a
	 * cross-provider filter set never turns into a failed page. Static per provider — no connection required.
	 *
	 * Empty means no filter of that kind is expressible (issue trackers have no pull requests; Bitbucket exposes
	 * no issues), which means "pass no filters", not "error".
	 *
	 * `pullRequests` covers repo-scoped PR reads; `pullRequestsAccountWide` covers account-wide PR reads.
	 * `issues` covers the repo-scoped issue read; `issuesAccountWide` covers the account-wide one (no `repos`).
	 * They differ because they are different provider queries — GitLab can express `Assignee` and `Author`
	 * account-wide, but not `Mention` — and `listIssuesPage` validates against whichever the read uses.
	 *
	 * An ISSUE TRACKER (Jira/Linear/Trello) reports its filters under `issues`, and
	 * {@link IntegrationManager.listIssueTrackerIssuesPage} validates against that field. Its
	 * `issuesAccountWide` is empty — those two fields split the git-host reads, and a tracker has neither of
	 * them (its issues live under resource → project) — so intersecting a tracker's filters against
	 * `issuesAccountWide` would read "cannot filter" for a provider that filters fine.
	 *
	 * This is a capability table, not a recommendation: a consumer matching another tool's behavior may pass fewer
	 * filters than are listed, or none where the underlying read is already scoped.
	 */
	getSupportedFilters(providerId: IntegrationIds): SupportedFilters;
	/** Forces an authoritative cloud connection refresh. Rejects if the backend connection list cannot be read. */
	refreshConnections(): Promise<void>;
	/** Rejects unless `connectionId` is a configured cloud connection for `id`. */
	setPrimaryConnection(id: IntegrationIds, connectionId: string): Promise<void>;
	/** Rejects unless `connectionId` is a configured cloud connection for `id`. */
	deleteConnection(id: IntegrationIds, connectionId: string): Promise<void>;

	listOrgs(options?: ListOrgsOptions): Promise<ProviderResult<ProviderOrganization>>;
	listProjects(options?: ListProjectsOptions): Promise<ProviderResult<ProviderOrganization>>;
	/**
	 * Jira project references for one connection. Cold discovery is awaited. Returns `undefined` for an
	 * unresolved target or failed/incomplete discovery; an empty set means complete discovery found no links.
	 * Each call reads the provider; callers own coalescing and caching.
	 * Match with `getAutolinks` or `getBranchAutolinks` from `git/utils/autolink.utils.js` in the host process;
	 * references can contain compiled regular expressions and are not a wire format.
	 */
	getAutolinkReferences(options: GetAutolinkReferencesOptions): Promise<RefSet | undefined>;
	/**
	 * The Linear workspace's Projects: Linear's own `Project` entity, which can span several teams. Not what
	 * {@link listProjects} returns for Linear, which is its teams (the tier a Linear issue read is windowed by).
	 * Pass a Project's `id` to {@link listIssueTrackerIssuesPage}'s `linearProjects` to narrow an issue read to it.
	 *
	 * Drained across Linear's pages (100 Projects each, up to 2,000) and cached per connection like the team list,
	 * for five minutes or until `forceSync`. A list the drain could not finish comes back with what it read, a
	 * warning and `fetchFailed`, and is not cached.
	 */
	listLinearProjects(options?: ListLinearProjectsOptions): Promise<ProviderResult<ProviderLinearProjectShape>>;
	listRepos(options: {
		providerId: IntegrationIds;
		org?: string;
		project?: string;
		/**
		 * Requested 1-based page. Cursor-only providers are advanced internally when no `cursor` is supplied,
		 * so a direct page-N request can cost O(page) upstream calls.
		 */
		page?: number;
		/** Continuation from a prior page's `cursor`; supplying it costs exactly one upstream request per scope. */
		cursor?: string;
		/**
		 * Requested page size. Advisory: the repos read core is cursor-only and takes no page size, so the
		 * provider's own size is what applies — `page.itemsPerPage` reports what was actually returned.
		 */
		itemsPerPage?: number;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
	}): Promise<ProviderPagedResult<ProviderRepositoryShape>>;
	listPullRequestsPage(options: {
		providerId: IntegrationIds;
		repos?: ProviderRepositoriesInput;
		states?: PullRequestStateFilter[];
		/**
		 * Relationship filters. Repo-scoped reads combine members as provider query constraints (normally an
		 * intersection), so issue separate reads when the desired result is a union. Account-wide members form an
		 * exact OR union. Each path validates the whole set against its corresponding capability.
		 */
		filters?: PullRequestFilter[];
		/**
		 * Account-wide only: include review-requested PRs when the provider's native "my PRs" query omits them.
		 * This extends the provider-native result; it is not a narrowing filter.
		 */
		includeReviewRequested?: boolean;
		/**
		 * Requested 1-based page. Without a `cursor` this may cost O(page) upstream requests on a cursor-only
		 * read (repo-scoped GitHub/GHE and account-wide providers that return continuations), which the facade
		 * drains internally.
		 */
		page?: number;
		/** Continuation from a prior page's `cursor`; supplying it costs exactly one upstream request per scope. */
		cursor?: string;
		/**
		 * Requested page size, honored on the repo-scoped path. The provider-defined account-wide read (no
		 * `repos`) takes no page size, so it is ignored there — `page.itemsPerPage` reports what was actually
		 * returned rather than echoing the request.
		 */
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
		/**
		 * Requests the lightweight row shape: everything except the per-row build-status rollup
		 * (`statusCheckRollupState`) and `commitCount`, which share one provider selection and are therefore
		 * dropped together. Set it on list/aggregate surfaces that read neither.
		 *
		 * The account-wide branch already requests this shape. A provider without a lightweight projection
		 * ignores the option, so it is a hint rather than a guarantee about which fields are present.
		 */
		summary?: boolean;
		/**
		 * Repo-scoped only: most per-repository requests one provider read keeps in flight. Defaults to 6. Only hosts
		 * that read repository by repository fan out — GitLab, GitLab self-managed, Bitbucket Cloud,
		 * Bitbucket Data Center and Azure DevOps; GitHub/GHE send one query whatever the repo count. The
		 * account-wide read ignores it.
		 */
		scopeConcurrency?: number;
		/**
		 * Azure DevOps, repo-scoped only (the account-wide read ignores it): `false` skips the lookup that fills each
		 * row's clone URLs, saving one request per repository (and fork source) per page. Rows then carry no
		 * `refs.base.url`/`refs.head.url` (empty) and no `cloneHttps`/`cloneSsh`, so leave it on for rows that will be
		 * checked out or matched to local remotes. Defaults to `true`; other providers ignore it.
		 */
		includeRemoteInfo?: boolean;
		/**
		 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com for this
		 * read: `true` selects it, `false` doesn't, omitted follows the host's
		 * `ConfigProvider.getPullRequestReadOptions`. Account-wide only (no `repos`); the repo-scoped read goes through
		 * provider-apis, which selects none, and every other provider ignores it. Selecting it costs a rate-limit
		 * request per row.
		 */
		mergeQueue?: boolean;
	}): Promise<ProviderPagedResult<PullRequestShape>>;
	/**
	 * Pull requests matching structured criteria over a repository/organization or current-user relationship
	 * scope.
	 *
	 * This is a separate read from {@link listPullRequestsPage}: free text reaches the provider instead of filtering
	 * whichever rows happened to be loaded, and on GitHub/GHE every cursor-threaded page costs exactly one upstream
	 * request (Bitbucket Data Center spends one per repository × relationship facet it is still reading).
	 * `criteria.relationships` and `criteria.states` are OR sets, so `[closed, merged]` expresses the complete
	 * terminal set and `[Author, Assignee, ReviewRequested]` matches the visible PR list without falling back to
	 * GitHub's mismatched `involves:@me`. Omit relationships only with a repository/organization scope to search
	 * every PR there.
	 *
	 * **Ordering is `criteria.sort`**, most-recently-updated-first when omitted. It is validated like every other
	 * criterion — a key not in `getSupportedFilters().pullRequestSearch.sorts` refuses the whole read rather than
	 * falling back, because at a bounded result window another order reaches another subset. The page is a union of
	 * the provider's relationship × state facets, so it is re-ordered as a whole rather than served as concatenated
	 * per-facet runs. The order holds within a page, not across pages: each facet advances by its own continuation, so
	 * a later page can hold a row that sorts before the last row of an earlier one — sort the accumulated rows when a
	 * surface shows several pages as one list. Changing the sort invalidates a threaded cursor (it is part of the
	 * cursor's fingerprint, alongside the text and the scope); drop the cursor when you change the order.
	 *
	 * If the provider's result ceiling is reached, the request still succeeds and carries a warning omission with
	 * `totalCount`, `limit`, `sort`, and `recovery: 'none'`. `totalCount` is the largest provider-reported
	 * pre-ceiling facet count, not the reachable or returned row count; this mirrors the per-search ceiling's own
	 * unit.
	 *
	 * **On GitHub/GHE a page is bounded by how long GitHub takes to build it**, not only by `itemsPerPage`: past about
	 * 11 seconds its gateway gives up with a 502/504. So a page holds at most 20 pull requests across all its facets
	 * in the full shape and 100 in the `summary` shape, split evenly across the active facets (a 3-facet full search
	 * gets 6 per facet), and `itemsPerPage` can only lower a facet's share. When the gateway gives up anyway, the
	 * page is asked for once more at half its size (unchanged once it is one row per facet) and the rest of the walk
	 * keeps that size; if that fails at the gateway too, the read fails (warning + `fetchFailed`) rather than asking
	 * a third time. Other transient failures (503, a network failure) are retried unchanged, as on any read. A smaller
	 * page is not a failure and carries no warning: it reports its real size in
	 * `page.itemsPerPage`, and its `cursor` resumes every facet exactly after the last row it served, so no facet
	 * skips or repeats a row. Never read a page shorter than requested as the last one; only `hasMore`/`cursor` say
	 * that. As on every page of this search, a pull request two facets share (authored AND assigned, say) can come back
	 * on two different pages, once per facet; dedupe across pages by `url`.
	 *
	 * **Azure DevOps Server** differs in how it gets there, because its pull request API can't filter by text, date or
	 * draft: the first page drains every facet (up to 1,000 rows each) and later pages are served from that drain,
	 * so a first page can cost many requests and a continuation none. A continuation whose drain expired is refused;
	 * restart without the cursor. `itemsPerPage` sizes the whole page, not a
	 * facet. Past a facet's drain bound the page is `truncated` with no `totalCount`. Scope names with spaces or
	 * quotes are accepted there, since they reach the provider as encoded URL segments. See
	 * `docs/integrations.md` §9.
	 *
	 * Check `getSupportedFilters().pullRequestSearch` before calling. A provider that reports no relationships
	 * refuses the read rather than returning a page that never honored the criteria or scope.
	 */
	searchPullRequestsPage(options: {
		providerId: IntegrationIds;
		/**
		 * Repository descriptors that bound the search; ids cannot name provider search qualifiers.
		 *
		 * Both halves of a descriptor must reach the provider unchanged — see `org` — since a search names a
		 * repository by its `namespace/name` path.
		 */
		repos?: ProviderRepositoriesInput;
		/**
		 * Organization/account that bounds the search.
		 *
		 * Held to a STRICTER rule than the free-form `criteria.text`, which is sanitized: a scope name carrying a
		 * quote, or an inner space or control character, is REFUSED (warning + `fetchFailed`), and the refusal
		 * names the value — except on a provider whose scope names never enter a query string (Azure DevOps
		 * Server), where only blank names and control characters are. Leading and trailing whitespace and control characters are stripped and accepted,
		 * since removing them cannot change which scope the query names. Sanitizing a scope would answer the wrong question — the sanitized value may name a real but
		 * DIFFERENT organization, whose result looks entirely normal. Pass the name exactly as the provider spells
		 * it; `''` means "no org supplied" and falls through to the other scopes.
		 */
		org?: string;
		criteria?: PullRequestSearchCriteria;
		/** Cursor-only: without a cursor, reaching page N costs O(N) upstream requests. */
		page?: number;
		cursor?: string;
		/**
		 * Page size PER RELATIONSHIP × STATE facet, not per page. Each facet is its own aliased provider query —
		 * one axis more than {@link searchIssuesPage}'s per-relationship fan-out — so a page of a 3-relationship,
		 * 2-state search returns up to `6 × itemsPerPage` items before deduplication, and fewer than that where
		 * the facets overlap. Deduplication does NOT bring the page back to this size: it removes only the rows the
		 * facets share. `page.itemsPerPage` reports what actually came back, so size the UI off that rather than
		 * off this. A provider may also cap it below what is asked for, as GitHub/GHE do to keep a page within the
		 * time GitHub allows (see above), so omit it unless you need FEWER rows than the default. Azure DevOps Server
		 * is the exception: it serves one merged page, so there this is the page size (at most 100).
		 */
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/**
		 * Requests the lightweight row shape: identity, body, author, repository, branch refs and stack info,
		 * without review, check or diff statistics. On GitHub/GHE it also raises the page budget shared across the
		 * search's ACTIVE facets from 20 rows to 100, since the lite rows take GitHub a fraction of the time to build.
		 *
		 * A provider without a lightweight projection ignores it and returns its usual shape, so this is a hint
		 * rather than a contract about which fields are present.
		 */
		summary?: boolean;
		/**
		 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com for this
		 * read: `true` selects it, `false` doesn't, omitted follows the host's
		 * `ConfigProvider.getPullRequestReadOptions`. Every other provider ignores it. Selecting it costs a
		 * rate-limit request per row.
		 */
		mergeQueue?: boolean;
		/**
		 * Aborts the read: the request in flight, a retry waiting to be sent, and any page a page-number walk still
		 * has to read. The read then rejects with a `CancellationError` instead of resolving, so a cancelled read is
		 * never mistaken for a failed or an empty one.
		 */
		cancellation?: AbortSignal;
	}): Promise<ProviderPullRequestSearchResult>;
	listIssuesPage(options: {
		state?: IssueStateFilter;
		providerId: IntegrationIds;
		repos?: ProviderRepositoriesInput;
		/**
		 * Narrows the account-wide read (no `repos`) to one org/account, and `project` to one project within it.
		 * Only a git host with a project tier (Azure DevOps) can scope this server-side; for any other provider
		 * either option is rejected with a warning + `fetchFailed` rather than silently returning an unscoped
		 * list. Ignored when `repos` is supplied, since those repos are already the scope.
		 */
		org?: string;
		project?: string;
		/**
		 * Narrows to the requested relationship(s), validated against `getSupportedFilters().issues` on the
		 * repo-scoped path and `.issuesAccountWide` on the account-wide one.
		 *
		 * On the account-wide path this REPLACES the provider's own definition of "my issues" — GitHub/GHE
		 * authored + assigned + mentioned, Azure assigned + authored, and GitLab assigned-to-me — so
		 * `[Assignee]` gets `assignee:@me` semantics wherever it's expressible. Narrowing must happen here rather
		 * than on the returned page: the excluded items still counted toward the provider's paging, so filtering
		 * afterward leaves `items` describing a different result set than `hasMore`/`cursor`.
		 *
		 * A set the provider can't express server-side is refused whole (warning + `fetchFailed`), never widened.
		 */
		filters?: IssueFilter[];
		/** Broadens to every assignee. On account-wide reads it contradicts `filters`, so passing both is refused. */
		includeAllAssignees?: boolean;
		/**
		 * How to order the page, as `field:direction` (e.g. `updated:desc`, `created:asc`). Omitted orders
		 * most-recently-updated-first wherever the provider can express it — this facade's default, not the
		 * provider's, which differ from each other.
		 *
		 * Validated against `getSupportedFilters().issueSorts` when `repos` is supplied and
		 * `.issueSortsAccountWide` when it isn't, and refused (warning + `fetchFailed`) rather than downgraded: at
		 * the provider's reachable window another order is another subset, so a silently different one is
		 * indistinguishable from the one asked for. Keep it fixed across a pagination.
		 *
		 * With SEVERAL repositories/projects the page is a merge of one query each, so only a key a normalized
		 * issue carries can be honored — `priority`, `dueDate` and `resolved` are refused there even where the
		 * provider supports them on a single scope. The order applies within a page; across pages it is per scope.
		 */
		sort?: IssueSorting;
		/**
		 * Requested 1-based page. Without a `cursor` this may cost O(page) upstream requests on cursor-backed
		 * reads such as repo-scoped GitHub/GHE; aggregate single-page account-wide reads remain O(1).
		 */
		page?: number;
		/** Continuation from a prior page's `cursor`; supplying it costs exactly one upstream request per scope. */
		cursor?: string;
		/**
		 * Page size PER QUERY, not per page. A page is a merge of one query per scope (repo-scoped) or per
		 * relationship category (account-wide GitHub: authored/assigned/mentioned), so it can return up to
		 * `N × itemsPerPage` items before deduplication. `page.itemsPerPage` reports what actually came back, so
		 * size the UI off that rather than off this. Account-wide GitLab, Azure and Linear reads ignore it and
		 * drain with their own bounds.
		 */
		itemsPerPage?: number;
		forceSync?: boolean;
		/**
		 * Most per-repository requests (per-project for Azure DevOps) one provider read keeps in flight. Defaults
		 * to 6. Only GitLab, GitLab self-managed and Azure DevOps fan out; GitHub/GHE send one query whatever the
		 * repo count. Account-wide reads ignore it.
		 */
		scopeConcurrency?: number;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>>;
	/**
	 * Issues matching structured criteria over a repository/org scope, with NO forced relationship to the current
	 * user — the issue counterpart of the PR search, and the read to use for "every issue in these repos matching
	 * X" rather than "my issues".
	 *
	 * Why this and not {@link listIssuesPage}: that read is either bound to the user's own relationships
	 * (account-wide) or routed through the SDK's repo-scoped read, whose over-limit recovery walk can spend up to
	 * 128 sequential requests and still return an incomplete set. This one is a single request per page.
	 *
	 * Three parts of the contract worth reading before calling:
	 *
	 * - **Scope is mandatory.** Pass `repos`, `org`, or a user relationship (`authored`/`assigned`/`mentioned`).
	 *   `any-assignee`/`unassigned` do NOT scope anything — either alone matches every such issue on the host —
	 *   so a call carrying only those is refused (warning + `fetchFailed`).
	 * - **Ordering is `criteria.sort`**, most-recently-updated-first when omitted. It is validated like every other
	 *   criterion (against `getSupportedFilters().issueSearch.sorts`) and refused rather than downgraded, and SOME
	 *   order is always requested — a "show the N most recent" policy at the provider's result ceiling is only
	 *   correct under a guaranteed one. Keep it fixed for the life of a pagination: a cursor is bound to the order
	 *   that produced it, and threading it under a different key is REFUSED (warning + `fetchFailed`) rather than
	 *   resumed into a differently-ordered set. To change the order, drop the cursor and read from the first page.
	 * - **At the result ceiling the read SUCCEEDS.** It reports an omission carrying `totalCount` (how many
	 *   matched), `limit` (how many are reachable) and `sort` (the order that window was selected under) with
	 *   `recovery: 'none'`, so a consumer can say "19.240 matched, showing the 1.000 most recent" — naming the
	 *   order, since which 1.000 are reachable depends on it — and know not to offer a "load more". It never falls
	 *   back to a per-repository recovery walk. A provider that can prove the ceiling was reached without counting
	 *   past it (Azure DevOps Server, at 20,000) omits `totalCount`, so render the limit alone. An Azure DevOps Server
	 *   that refuses the match set even with the bounded query fails the page instead (warning + `fetchFailed`),
	 *   while its count still reports `exceedsProviderLimit`; narrow the search.
	 *
	 * On **Azure DevOps Server** every relationship is one WIQL query over one collection (`org`, or the
	 * repositories' collection), so `itemsPerPage` sizes the whole page. Continuations page through the ids the
	 * first page queried while the pagination keeps reading; one whose ids have expired is refused, and the read
	 * must restart without the cursor. See `docs/integrations.md` §9.
	 *
	 * Check `getSupportedFilters().issueSearch` first: a provider with no filtered issue search reports empty
	 * relationships (and this read refuses), and a criterion or sort key it can't express refuses the whole read
	 * rather than serving a wider or differently-ordered result than asked for.
	 */
	searchIssuesPage(options: {
		providerId: IntegrationIds;
		/**
		 * Repositories to search. Combines with `org`; both constrain the same query.
		 *
		 * Both halves of a descriptor must reach the provider unchanged — see `org` — since a search names a
		 * repository by its `namespace/name` path.
		 */
		repos?: ProviderRepositoriesInput;
		/**
		 * Organization/account to search. Combines with `repos`.
		 *
		 * Held to a STRICTER rule than the free-form criteria, which are sanitized: a scope name carrying a quote,
		 * or an inner space or control character, is REFUSED (warning + `fetchFailed`), and the refusal names the
		 * value — except on Azure DevOps Server, whose scope names never enter a query string, where only blank
		 * names and control characters are. Leading and trailing whitespace and control characters are stripped and accepted, since removing
		 * them cannot change which scope the query names.
		 * The sanitized value may name a real but DIFFERENT org, whose result looks entirely normal. `''` means
		 * "no org supplied" and falls through to the other scopes.
		 */
		org?: string;
		criteria?: IssueSearchCriteria;
		/**
		 * Linear Project ids (from {@link listLinearProjects}) to narrow a Linear search to, ANDed with its
		 * teams. Refused with a warning and `fetchFailed` on any other provider.
		 */
		linearProjects?: string[];
		/**
		 * Requested 1-based page. This read is cursor-only, so without a `cursor` reaching page N costs O(N)
		 * upstream requests; pass the previous page's cursor to make it exactly one.
		 */
		page?: number;
		cursor?: string;
		/**
		 * Page size PER RELATIONSHIP, not per page. Each requested relationship is its own provider query, so a
		 * page of a 2-relationship search returns up to `2 × itemsPerPage` items before deduplication — and fewer
		 * than that when the two overlap. `page.itemsPerPage` reports what actually came back, so size the UI off
		 * that rather than off this. A provider may also cap it below what is asked for.
		 */
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>>;
	/**
	 * How many issues MATCH each scope, without fetching any of them — the probe behind a "this will fetch ~N
	 * issues" preview, and behind a live count next to a filter the user hasn't applied yet.
	 *
	 * Cheap by design: every scope that can share a request does, and no issue data crosses the wire (measured
	 * against GitHub, 30 counts are a single rate-limit point). Still a network request per batch, so debounce and
	 * cache it if it's driven from UI state.
	 *
	 * A separate method rather than a flag on {@link searchIssuesPage} because transferring zero issues is the
	 * whole point: a `countOnly` read would hand back a paged result whose `items`/`cursor`/`hasMore` are all
	 * meaningless.
	 *
	 * Results are echoed under the caller's own `key`, so no positional matching is needed. Per-scope isolation is
	 * the rule: a scope refused for its own reasons, or a batch that failed upstream, warns and drops only its own
	 * scopes (with `fetchFailed` set) while every other count still comes back.
	 *
	 * `count: undefined` means the provider didn't report one — NOT zero, which is a real answer. Render the
	 * difference: showing an unknown count as 0 tells the user a filter matches nothing when it may match
	 * thousands. A provider that can't count at all (only GitHub/GHE and Azure DevOps Server can today) refuses the
	 * probe outright rather than returning fabricated numbers.
	 */
	countIssues(options: {
		providerId: IntegrationIds;
		/** Each needs its own scope, and each requested relationship its own entry — see {@link IssueCountScope}. */
		scopes: readonly IssueCountScope[];
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
	}): Promise<ProviderResult<IssueCountResult>>;
	/**
	 * Resolves several issues BY IDENTITY in one call. Each target takes the form its provider addresses an issue
	 * by: a repository coordinate `(owner, repo, number)` on GitHub/GHE, GitLab and Azure DevOps (which also needs
	 * `project`, and ignores `repo`), or the tracker's own identifier within a resource `(resourceId, ABC-123)` on
	 * Jira and Linear. A call carrying the other form is refused whole.
	 *
	 * The read for "which issue does this branch name reference", which is an IDENTITY question rather than a
	 * search. Emulating it by paging a scoped list and matching the identifier cannot prove absence without
	 * walking the whole scope, so a miss stays unproven, uncacheable, and repeats its whole budget on every pass.
	 * Here a miss is final.
	 *
	 * Results are echoed under the caller's own `key`, so no positional matching is needed. Per-target isolation
	 * is the rule: a read that fails upstream warns and drops only its own targets (with `fetchFailed` set) while
	 * every other target still answers.
	 *
	 * `issue: undefined` means PROVEN ABSENT — the issue does not exist, or is not visible to this connection —
	 * and is safe to cache. A target whose read failed is NOT returned at all, so the two are distinguishable;
	 * caching a failure as an absence is exactly the bug this distinction prevents. Uncached: the caller owns
	 * caching.
	 *
	 * GitHub/GHE resolve up to 25 coordinates per request. GitLab and Azure DevOps cost one request per target, with
	 * bounded concurrency; GitLab spends a second request to confirm a miss, and Azure DevOps trusts a miss only
	 * when its own error body says the work item or project does not exist. Jira (Cloud and Data Center) and Linear
	 * cost one request per target, so a key asked of several resources is one call; `resourceId` is trusted and the
	 * read does no resource discovery, and Jira Cloud also requires `resourceUrl`. Every other provider refuses
	 * outright — Bitbucket because it has no issues, Trello because its single-issue read can fall back to a capped
	 * board scan, which cannot prove an absence.
	 *
	 * Change detection: every found row carries an opaque `etag`; send it back on the target and, where the host has a
	 * cheap check (GitHub/GHE, GitLab, Azure DevOps, Jira Cloud and Linear so far), an issue whose etag still matches comes
	 * back `{ key, unchanged: true, etag }` without being read again. That costs up to three integration calls instead
	 * of one — the cheap check, a full read of the targets with no etag started alongside it, and a full read of the
	 * ones that changed — and still one when no target carries an etag. `etagIncludes: ['reactions']` widens the etag
	 * to the thumbs-up count, which a host changes without moving the update time; only GitHub/GHE and GitLab rows
	 * carry a real count, so it widens nothing elsewhere. A cheap check that fails falls through to the full read,
	 * except on an auth, rate-limit or connection failure, which drops its targets with that warning. See
	 * {@link IssueBatchResult}.
	 *
	 * A self-managed tracker (Jira Data Center) never falls back to the primary connection, unlike the paged reads:
	 * the call is refused unless `domain` names a host or `connectionId` a configured connection that has one, and
	 * every target's `resourceId` must name the host the read resolved to. Two self-hosted instances routinely issue
	 * the same keys, and a cached absence must name the host it was proven on.
	 */
	getIssuesBatch(options: {
		providerId: IntegrationIds;
		/** Each `key` must be unique — a duplicate refuses the whole call, since keys identify results. */
		targets: readonly IssueBatchTarget[];
		connectionId?: string;
		/**
		 * Self-managed host domain; see {@link ProviderSweepTarget.domain}. A fallback for a git host, but required
		 * for a self-managed tracker unless `connectionId` names a configured host — see above.
		 */
		domain?: string;
		/**
		 * Widens every etag to the listed inputs; order and repeats don't matter, and an unknown value refuses the
		 * whole call. `'reactions'` is the thumbs-up count, and costs its field in the cheap check on GitHub/GHE and
		 * GitLab. Changes only which etag is computed (and the cheap check's selection); the full read is the same.
		 */
		etagIncludes?: readonly IssueEtagInclude[];
	}): Promise<ProviderResult<IssueBatchResult>>;
	/**
	 * Resolves several pull requests BY COORDINATE — `(owner, repo, number)`, plus `project` on Azure DevOps — in
	 * any state (open, closed or merged). The pull-request twin of {@link getIssuesBatch}, answering the same
	 * identity question: "which pull request does this branch or link name".
	 *
	 * Results are echoed under the caller's own `key`, so no positional matching is needed. Per-target isolation
	 * is the rule: a read that fails upstream warns and drops only its own targets (with `fetchFailed` set) while
	 * every other target still answers.
	 *
	 * - `{ key, pullRequest }` — found, whatever its state.
	 * - `{ key }` with no `pullRequest` — PROVEN ABSENT: the host answered not-found for the pull request or its
	 *   repository, or it is not visible to this connection. Safe to cache.
	 * - No item for a key, with `fetchFailed` and a warning — the read could not check (auth, rate limit, network,
	 *   missing session, an unmappable response). Never treat that as absent: caching a failure as an absence is
	 *   exactly the bug this distinction prevents.
	 *
	 * UNCACHED, and deliberately not routed through the integration's cached single pull request read: that
	 * cache's key carries no connection, and the GitLens host's by-id bucket never expires a miss, so a proven
	 * absence would become permanent there — and a consumer would hold a second cache, with a different lifetime,
	 * for the same answer. The caller owns caching.
	 *
	 * Request cost: GitHub/GHE resolve up to 25 targets per request (one aliased GraphQL document). Every other
	 * host costs one request per target, run with bounded concurrency; GitLab spends a second request to confirm a
	 * miss, and Azure DevOps one more per target (two for a fork) to fill clone URLs.
	 *
	 * Change detection: every found row carries an opaque `etag`; send it back on the target and, where the host has a
	 * cheap check (GitHub/GHE, a minimal aliased document; GitLab, one minimal request per project; Azure DevOps, one
	 * request per target without the clone URL reads, which fingerprints the title, description, target branch and
	 * reviewers as Azure DevOps reports no update time, but stays blind to comments; Bitbucket Cloud, one list request
	 * per repository per 50 pull requests), a pull request whose etag still matches comes back `{ key, unchanged: true,
	 * etag }` without being read again. That costs up to three integration calls instead of one — the cheap check, a
	 * full read of the targets with no etag started alongside it, and a full read of the ones that changed — and still
	 * one when no target carries an etag.
	 * `etagIncludes` widens the etag to the listed inputs (mergeability, review decision, check rollup), which a host
	 * changes without moving the update time and each of which costs its own fields in the cheap check (the review
	 * decision costs the most). A cheap check that fails falls through to the full read, except on an auth, rate-limit
	 * or connection failure, which drops its targets with that warning. See {@link PullRequestBatchResult}.
	 */
	getPullRequestsBatch(options: {
		providerId: IntegrationIds;
		/** Each `key` must be unique — a duplicate refuses the whole call, since keys identify results. */
		targets: readonly PullRequestBatchTarget[];
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/**
		 * Widens every etag to the listed inputs; order and repeats don't matter, and an unknown value refuses the
		 * whole call. Each entry widens the etag to one input a host changes without moving the update time, and
		 * costs its own fields in the cheap check; `'checks'` is the check rollup. Changes only which etag is
		 * computed (and the cheap check's selection); the full read is the same.
		 */
		etagIncludes?: readonly PullRequestEtagInclude[];
		/**
		 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com, in the cheap
		 * check and the full read alike: `true` selects it, `false` doesn't, omitted follows the host's
		 * `ConfigProvider.getPullRequestReadOptions`, resolved once per call. Every other provider ignores it. A read
		 * that selects it adds a marker to every etag it computes, so its etags and those of a read that doesn't never
		 * compare equal: changing this, or the host setting, reads each held target in full once. Selecting it costs a
		 * rate-limit request per row, in the cheap check as well as the full read.
		 */
		mergeQueue?: boolean;
		/**
		 * GitHub and GitHub Enterprise: `true` reads each row's head check results (`checkRuns`, `checkRunsTruncated`),
		 * in the cheap check and the full read alike. Off by default; every other provider ignores it. Each check's
		 * id, kind, name, status and conclusion become etag inputs, hashed into one fixed-length term, and a read that
		 * selects them adds a marker to every etag it computes, so changing this reads each held target in full once.
		 * `required` is read on GitHub.com only. A head with more than 100 checks costs both reads a request per
		 * further 100, up to 500.
		 */
		checkRuns?: boolean;
	}): Promise<ProviderResult<PullRequestBatchResult>>;
	/**
	 * Finds, for each branch, every pull request whose head is that branch — in any state (open, closed or merged),
	 * most recently updated first, up to 10 per branch. "Which pull requests does this branch have", answered
	 * without the user's relationship to them, so a teammate's pull request from the user's branch is found too,
	 * which the account-wide sweeps can't do.
	 *
	 * A target names the repository the pull requests are opened AGAINST, the head branch's short name, and, for a
	 * branch in a fork, `headOwner` (the base repository's own owner, or none, means the base repository). A pull
	 * request matches only when its head repository is the right one — the base repository itself, or the fork
	 * `headOwner` owns — so a `main` in the base repository never claims every fork's `main`. The match is on the
	 * head branch NAME, so a merged pull request whose branch was since deleted is still found, and a fork is matched
	 * by its owner, so one whose fork was since deleted still matches that `headOwner`.
	 *
	 * Same result contract as {@link getPullRequestsBatch}, echoed under the caller's own `key`:
	 * - `{ key, pullRequests: [...] }` — found. `truncated` means a pull request that wasn't returned could still
	 *   match. One exception on GitHub/GHE: on a branch name more forks share than the first request returned, a
	 *   pull request from a since-deleted fork that request didn't return can't be found at all, so it can be
	 *   missing from an answer, even an empty one, that isn't `truncated`.
	 * - `{ key, pullRequests: [] }` with no `truncated` — PROVEN NONE: the host answered and nothing matched, or the
	 *   base repository doesn't exist or isn't visible to this connection. Safe to cache.
	 * - No item for a key, with `fetchFailed` and a warning — the read could not check. Never treat that as none.
	 *
	 * UNCACHED, and not routed through the integration's cached single pull request read for a branch (see
	 * `IntegrationCacheProvider.getPullRequestForBranch`), which answers one pull request and, on several hosts,
	 * looks the branch ref up and so answers "none" once a merged branch is deleted. The caller owns caching.
	 *
	 * Request cost: GitHub/GHE answer up to 25 targets per request (one aliased GraphQL document, fetching up to 10
	 * full pull requests per target). That document matches the branch name across every fork, so a target whose
	 * name more forks share than it returned costs one more REST request filtered by head owner, and a match only
	 * that request found is resolved through {@link getPullRequestsBatch}'s own read, so its row is identical to the
	 * others; the answer is the union of both requests' matches. Every other host costs one request per target, run
	 * with bounded concurrency; GitLab and Azure DevOps then resolve each matched pull request — typically 0–1 per
	 * branch — through {@link getPullRequestsBatch}'s own read, at that read's cost, so their rows are exactly its rows. Rows carry
	 * the list reads' fields on GitHub/GHE and Bitbucket Data Center and Bitbucket Cloud's by-id read's on
	 * Bitbucket Cloud. A `headOwner` naming another owner is refused on Bitbucket Data Center and Azure DevOps,
	 * where a fork can't be found by its owner.
	 */
	getPullRequestsForBranches(options: {
		providerId: IntegrationIds;
		/** Each `key` must be unique — a duplicate refuses the whole call, since keys identify results. */
		targets: readonly PullRequestBranchTarget[];
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/**
		 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com for this
		 * read: `true` selects it, `false` doesn't, omitted follows the host's
		 * `ConfigProvider.getPullRequestReadOptions`, resolved once per call. Every other provider ignores it.
		 * Selecting it costs a rate-limit request per row (a 25-branch chunk 13 points instead of 10 without).
		 */
		mergeQueue?: boolean;
		/**
		 * GitHub and GitHub Enterprise: `true` reads each row's head check results (`checkRuns`, `checkRunsTruncated`).
		 * Off by default; every other provider ignores it. This read never sets `required`, since the by-name query
		 * can't ask for it. A head with more than 100 checks costs a request per further 100, up to 500.
		 */
		checkRuns?: boolean;
	}): Promise<ProviderResult<PullRequestBranchResult>>;
	/**
	 * The tail of each check's log, by the opaque `PullRequestCheckRun.id` a batch pull request read returned
	 * (`checkRuns: true`). GitHub and GitHub Enterprise only; every other provider refuses (`unsupported` warning +
	 * `fetchFailed`).
	 *
	 * Same result contract as {@link getPullRequestsBatch}, echoed under the caller's own `key`:
	 * - `{ key, log }` — the log's last `tailLines` lines. `source` says whether it is an Actions job's log or another
	 *   check run's output (its title, summary and text). Raw and untrusted: an Actions log keeps its timestamps and
	 *   `##[group]` markers.
	 * - `{ key, unavailable }` — the check has no log to read: `'no-log'` (a commit status, a check run without
	 *   output, a job that never ran), `'log-not-ready'` (the job is still running), `'log-expired'` (the job finished
	 *   and its log is gone) or `'log-too-large'` (the host would only serve the whole log, and it is over 20 MiB).
	 * - No item for a key, with `fetchFailed` and a warning naming it in `targetKeys` — the read could not check (auth,
	 *   rate limit, network, an unmappable response).
	 *
	 * A duplicate key, an id no pull request read returned, an empty owner or repo, or a `tailLines` outside 1..2000
	 * refuses the whole call. Targets are read in chunks of 25, up to 6 at once. Request cost: a commit status costs
	 * nothing; a chunk's other check runs cost one GraphQL request; an Actions job costs one REST request plus two
	 * unauthenticated storage requests downloading at most 256 KiB (a web host streams the whole log instead), at most
	 * 4 at a time in a chunk.
	 */
	getPullRequestCheckLogs(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/** Each `key` must be unique — a duplicate refuses the whole call, since keys identify results. */
		targets: readonly PullRequestCheckLogTarget[];
		/** How many lines to keep from the end of each log: an integer from 1 to 2000. Defaults to 200. */
		tailLines?: number;
	}): Promise<ProviderResult<PullRequestCheckLogResult>>;
	/**
	 * New reviews, inline review comments and conversation comments on each pull request after the target's
	 * `cursor`, in GitHub's timeline order. GitHub and GitHub Enterprise only; every other provider refuses
	 * (`unsupported` warning + `fetchFailed`).
	 *
	 * Same result contract as {@link getPullRequestsBatch}, echoed under the caller's own `key`:
	 * - `{ key, items, cursor, hasMore }` — the activity published after the cursor; with no cursor, the newest
	 *   `limit` items as a baseline (`hasMore` false). Each review is followed by its inline comments. `cursor` is
	 *   always set; send it back on the next read. `hasMore` means more items already follow; read again with
	 *   `cursor`.
	 * - `{ key, notFound: true, items: [], cursor }` — the pull request or its repository does not exist or is not
	 *   visible to this connection; `cursor` is the one sent, or `''`.
	 * - No item for a key, with `fetchFailed` and a warning naming it in `targetKeys` — the read could not check.
	 *
	 * Edits are not seen: an item is returned once, when it is published. Pending reviews (the viewer's own drafts)
	 * are skipped. A duplicate key, an empty owner or repo, a non-positive `number`, a cursor no read returned, or a
	 * `limit` outside 1..100 refuses the whole call. Request cost: one GraphQL request per 25 targets, up to 6 at once,
	 * estimated at about 1 point per pull request at the defaults.
	 */
	getPullRequestActivity(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/** Each `key` must be unique — a duplicate refuses the whole call, since keys identify results. */
		targets: readonly PullRequestActivityTarget[];
		/** Timeline items (reviews and conversation comments) per target: an integer from 1 to 100. Defaults to 30. */
		limit?: number;
	}): Promise<ProviderResult<PullRequestActivityResult>>;
	/**
	 * Finds the pull request each of several commits of ONE repository belongs to, in a few requests rather than one
	 * per commit, for a whole history window. The batch form of the single-commit lookup, answered without the user's
	 * relationship to the pull request.
	 *
	 * Results are echoed under the commit's own `sha`, so no positional matching is needed. Repeats in `shas`
	 * (ignoring case) are resolved once and answered once. Per-SHA isolation is the rule, as in
	 * {@link getPullRequestsBatch}:
	 * - `{ sha, pullRequest }` — the commit belongs to that pull request, in any state. When it belongs to several, the
	 *   one the single-commit lookup returns, which each host picks its own way:
	 *   - GitHub/GHE: of the two most recently updated pull requests GitHub associates with the commit, one from a fork
	 *     only when the fork is `owner`'s; of those, `owner`'s own (ignoring case), then a merged one, then the most
	 *     recently updated. A third one is never considered.
	 *   - GitLab: of the first page GitLab lists, an open one, then the most recently updated.
	 *   - Bitbucket Cloud and Bitbucket Data Center: of the first page the host lists, the most recently updated.
	 *   - Azure DevOps: the first the pull request query lists.
	 * - `{ sha }` with no `pullRequest` — RESOLVED NONE: the host answered and the commit has no pull request (also a
	 *   commit or repository the host doesn't have or this connection can't see, and the working tree's all-zero SHA,
	 *   which is never sent). Safe to cache. Bitbucket Cloud answers `404` alike for a commit it doesn't have and for a
	 *   repository it doesn't have, so its `404` is none only once another commit of the repository answered, in this
	 *   call or an earlier one with the same token; until then it fails. So on Bitbucket Cloud don't pass
	 *   commits the remote doesn't have (unpushed ones): a window made only of those can't resolve. A repository whose
	 *   pull request links aren't indexed yet (an answer without a list, or `repo_indexed: false`) fails every SHA.
	 * - No item for a `sha`, with `fetchFailed` and a warning naming it in `targetKeys` — the read could not check
	 *   (auth, rate limit, network, missing session, an unmappable response). Never treat that as none.
	 *
	 * Every entry of `shas` must be a full 40-character commit SHA, in either letter case (surrounding whitespace is
	 * trimmed): anything else, a branch name or a short SHA included, refuses the whole call with a warning and
	 * `fetchFailed`, since a ref the host can't resolve as a commit would otherwise read as a cacheable none.
	 *
	 * UNCACHED, and deliberately not routed through the integration's cached single-commit lookup: that cache's key
	 * carries no connection, and the lookup answers a failure as `undefined`, which a caller can't tell from a commit
	 * without a pull request. The caller owns caching, per SHA.
	 *
	 * Request cost, for N commits: GitHub/GHE one aliased GraphQL request per 25; Azure DevOps one pull request query per 100, then one read per distinct pull request
	 * found; GitLab one project lookup, kept per token, then one request per commit; Bitbucket Cloud and Bitbucket
	 * Data Center one request per commit. Every fan-out runs with bounded concurrency, through a strict form of the
	 * single-commit lookup's read, so its row is that lookup's row. After the first rate limit or refused credential
	 * (and on Bitbucket Cloud, the first commit refused because the pull request commit links app isn't installed, or
	 * the first answer that its links aren't indexed yet), or a `403` before any SHA answered, the requests not yet
	 * sent aren't: their SHAs fail with that reason under one warning. There is no cap on
	 * `shas`, so a caller sizes its window to the cost it accepts.
	 *
	 * Rows are the single-commit lookup's: the lite pull request shape, without `authoredByMe` or `viewer`.
	 */
	getPullRequestsForCommits(options: {
		providerId: IntegrationIds;
		/**
		 * GitHub owner, GitLab namespace path (may be nested), Bitbucket workspace, Bitbucket Data Center project key, or
		 * Azure DevOps organization.
		 */
		owner: string;
		/** Repository name or slug. */
		repo: string;
		/** Azure DevOps project. Required there, ignored elsewhere. */
		project?: string;
		/** The commits, as full 40-character SHAs; see above. */
		shas: readonly string[];
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
		/**
		 * Selects merge-queue data (`mergeQueue`, `mergeQueueRequired`, `mergeQueueRemoval`) on GitHub.com for this
		 * read: `true` selects it, `false` doesn't, omitted follows the host's
		 * `ConfigProvider.getPullRequestReadOptions`, resolved once per call. Every other provider ignores it.
		 * Selecting it costs a rate-limit request per row.
		 */
		mergeQueue?: boolean;
		/**
		 * Aborts the read: the requests in flight, and every request it has yet to send. The read then rejects with a
		 * `CancellationError` instead of resolving, so a cancelled read is never mistaken for a failed or an empty one.
		 */
		cancellation?: AbortSignal;
	}): Promise<ProviderResult<PullRequestForCommitResult>>;
	/**
	 * How many pull requests match each scope — the PR twin of {@link countIssues}, behind a "this will fetch ~N pull
	 * requests" preview and a live count next to an unapplied filter. Same per-scope isolation, `key`-echo, and
	 * `count: undefined` ≠ zero rule as the issue count; GitHub/GHE, Bitbucket Data Center and Azure DevOps Server.
	 *
	 * The one PR-specific difference: on GitHub/GHE a scope's `states` are counted as independent searches, so the
	 * reported count is the LARGEST of them (the same total {@link searchPullRequestsPage} surfaces), not their sum.
	 * Several states in one scope are therefore fine; only several relationships are refused — one relationship per
	 * scope, see {@link PullRequestCountScope}.
	 *
	 * Bitbucket Data Center has no count query: it counts by reading each facet's first page, so a count there costs
	 * requests rather than none, and one past that page comes back as a floor with `lowerBound: true`. Reading lets it
	 * deduplicate the rows, so it counts the exact union of the states AND of several relationships in one scope,
	 * matching what the search it previews returns.
	 *
	 * Azure DevOps Server counts from the same drain its search pages through (reusing one its search read in the
	 * last minute), so its count is the union of the states — for disjoint states their sum — and costs requests too.
	 */
	countPullRequests(options: {
		providerId: IntegrationIds;
		scopes: readonly PullRequestCountScope[];
		connectionId?: string;
		/** Self-managed host domain fallback; see {@link ProviderSweepTarget.domain}. */
		domain?: string;
	}): Promise<ProviderResult<PullRequestCountResult>>;
	listIssueTrackerIssuesPage(options: {
		providerId: IntegrationIds;
		org?: string;
		project?: string;
		filters?: IssueFilter[];
		includeAllAssignees?: boolean;
		/**
		 * How to order the issues, as `field:direction`. Omitted orders most-recently-updated-first where the
		 * tracker can express it; validated against `getSupportedFilters().issueSorts` and refused rather than
		 * downgraded. A page spanning several projects is a merge, so a key no normalized issue carries
		 * (`priority`, `dueDate`, `resolved`) is refused there.
		 *
		 * Safe to change between pages, unlike the git-host reads: this cursor windows PROJECTS and drains each in
		 * full, so which projects a round covers doesn't depend on how their issues are ordered.
		 */
		sort?: IssueSorting;
		/**
		 * Which issue states to read. Omitted reads open issues. `'closed'`/`'all'` need
		 * `getSupportedFilters().issueStates` and are refused otherwise (warning + `fetchFailed`).
		 */
		state?: IssueStateFilter;
		/**
		 * Linear only: narrows the read to issues in any of these Linear Projects, by the `id`
		 * {@link listLinearProjects} lists. Combines with `org`/`project` (a team), `includeAllAssignees`, `state`
		 * and `sort`: the read stays windowed by team, and each team's issues are those in the Projects. Omitted or
		 * empty narrows nothing; any other tracker refuses it (warning + `fetchFailed`). Part of a cursor's
		 * fingerprint, so drop the cursor when you change it.
		 */
		linearProjects?: string[];
		forceSync?: boolean;
		page?: number;
		/**
		 * Opaque continuation from a prior result. It can bundle the next untouched project window with failed
		 * discovery/project retries and already-emitted project identities, so it is not equivalent to `page`.
		 * Thread it back verbatim. A retry-only cursor can remain when `hasMore` is false; reusing that cursor is
		 * an explicit manual retry, while `hasMore` represents automatic forward progress only.
		 */
		cursor?: string;
		/**
		 * Page size in PROJECTS, not issues (default 20): these providers have no cross-project issue cursor, so
		 * a page is a window of projects, each drained in full. Supplying it (or `page`/`cursor`) opts into
		 * pagination; omitting all three aggregates every matched project in one page.
		 */
		itemsPerPage?: number;
		connectionId?: string;
		/**
		 * Self-managed tracker host domain fallback; see {@link ProviderSweepTarget.domain}. Ignored for the
		 * cloud trackers, which have a single canonical host.
		 */
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>>;
	getAzurePullRequestCreateCapability(
		options: AzurePullRequestCreateCapabilityOptions | AzureServerPullRequestWriteScope,
	): Promise<AzurePullRequestCreateCapabilityResult>;
	resolveAzurePullRequestWriteTarget(
		options: AzurePullRequestWriteTargetOptions | AzureServerPullRequestWriteTargetOptions,
	): Promise<AzurePullRequestWriteTargetResult>;
	writeAzurePullRequest(
		options: AzurePullRequestWriteOptions | AzureServerPullRequestWriteOptions,
	): Promise<AzurePullRequestWriteResult>;

	getBitbucketPullRequestCreateCapability(
		options: BitbucketPullRequestCreateCapabilityOptions,
	): Promise<BitbucketPullRequestCreateCapabilityResult>;
	resolveBitbucketPullRequestWriteTarget(
		options: BitbucketPullRequestWriteTargetOptions,
	): Promise<BitbucketPullRequestWriteTargetResult>;
	writeBitbucketPullRequest(options: BitbucketPullRequestWriteOptions): Promise<BitbucketPullRequestWriteResult>;
	getBitbucketPullRequestMergeStatus(
		options: BitbucketPullRequestMergeStatusOptions,
	): Promise<BitbucketPullRequestMergeStatusResult>;
	/**
	 * Releases a create or merge Core holds unsettled, once a person confirmed in Bitbucket that it never arrived.
	 * Only call it after that confirmation: an attempt still in flight can land later and duplicate the write.
	 */
	releaseBitbucketPullRequestWrite(
		options: BitbucketPullRequestWriteReleaseOptions,
	): Promise<BitbucketPullRequestWriteReleaseResult>;

	getBitbucketServerPullRequestCreateCapability(
		options: BitbucketServerPullRequestWriteScope,
	): Promise<BitbucketServerPullRequestCreateCapabilityResult>;
	resolveBitbucketServerPullRequestWriteTarget(
		options: BitbucketServerPullRequestWriteTargetOptions,
	): Promise<BitbucketServerPullRequestWriteTargetResult>;
	/**
	 * Creates, edits, declines, reopens, merges or deletes a Bitbucket Data Center pull request. Every action on an
	 * existing pull request names the `version` it was approved at, so a retry after `outcome-unknown` cannot apply twice.
	 */
	writeBitbucketServerPullRequest(
		options: BitbucketServerPullRequestWriteOptions,
	): Promise<BitbucketServerPullRequestWriteResult>;

	getWorkItemCreateOptions(options: WorkItemCreateOptions): Promise<WorkItemCreateOptionsResult>;
	getWorkItemWriteOptions(options: WorkItemAddress): Promise<WorkItemWriteOptionsResult>;
	writeWorkItem(options: WorkItemWriteOptions): Promise<WorkItemWriteResult>;
	resolveWorkItemWriteTarget(options: WorkItemWriteTargetOptions): Promise<WorkItemWriteTargetResult>;
	deleteWorkItem(options: WorkItemDeleteOptions): Promise<WorkItemDeleteResult>;

	getGitLabIssueCreateOptions(options: GitLabIssueCreateOptions): Promise<GitLabIssueCreateOptionsResult>;
	getGitLabIssueWriteOptions(options: GitLabIssueWriteAddress): Promise<GitLabIssueWriteOptionsResult>;
	resolveGitLabIssueWriteTarget(options: GitLabIssueWriteTargetOptions): Promise<GitLabIssueWriteTargetResult>;
	writeGitLabIssue(options: GitLabIssueWriteOptions): Promise<GitLabIssueWriteResult>;
	deleteGitLabIssue(options: GitLabIssueDeleteOptions): Promise<GitLabIssueWriteResult>;

	getGitLabMergeRequestCreateOptions(
		options: GitLabMergeRequestCreateOptions,
	): Promise<GitLabMergeRequestCreateOptionsResult>;
	getGitLabMergeRequestWriteOptions(
		options: GitLabMergeRequestWriteAddress,
	): Promise<GitLabMergeRequestWriteOptionsResult>;
	resolveGitLabMergeRequestWriteTarget(
		options: GitLabMergeRequestWriteTargetOptions,
	): Promise<GitLabMergeRequestWriteTargetResult>;
	/** KEEP: `expectedExecution: 'train'` is GitLab.com-only. Reconcile `applied: 'maybe'` before another write. */
	writeGitLabMergeRequest(options: GitLabMergeRequestWriteOptions): Promise<GitLabMergeRequestWriteResult>;
	deleteGitLabMergeRequest(options: GitLabMergeRequestDeleteOptions): Promise<GitLabMergeRequestWriteResult>;

	getLinearIssueCreateOptions(options: LinearIssueCreateOptions): Promise<LinearIssueCreateOptionsResult>;
	getLinearIssueWriteOptions(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteOptionsResult>;
	resolveLinearIssueWriteTarget(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteResult>;
	writeLinearIssue(options: LinearIssueWriteOptions): Promise<LinearIssueWriteResult>;
	deleteLinearIssue(options: LinearIssueDeleteOptions): Promise<LinearIssueDeleteResult>;

	getAsanaTaskWriteAccount(options: AsanaTaskWriteScope): Promise<AsanaTaskWriteAccountResult>;
	getAsanaTaskCreateOptions(options: AsanaTaskCreateOptions): Promise<AsanaTaskCreateOptionsResult>;
	resolveAsanaTaskWriteTarget(options: AsanaTaskWriteTargetOptions): Promise<AsanaTaskWriteOptionsResult>;
	writeAsanaTask(options: AsanaTaskWriteOptions): Promise<AsanaTaskWriteResult>;
	deleteAsanaTask(options: AsanaTaskDeleteOptions): Promise<AsanaTaskDeleteResult>;

	getTrelloCardCreateOptions(options: TrelloCardCreateOptions): Promise<TrelloCardCreateOptionsResult>;
	getTrelloCardWriteOptions(options: TrelloCardWriteTargetOptions): Promise<TrelloCardWriteOptionsResult>;
	resolveTrelloCardWriteTarget(options: TrelloCardWriteTargetOptions): Promise<TrelloCardWriteOptionsResult>;
	writeTrelloCard(options: TrelloCardWriteOptions): Promise<TrelloCardWriteResult>;
	deleteTrelloCard(options: TrelloCardDeleteOptions): Promise<TrelloCardDeleteResult>;

	getIssueTrackerCreateOptions(options: IssueTrackerCreateOptions): Promise<IssueTrackerCreateOptionsResult>;
	getIssueTrackerIssueWriteOptions(
		options: IssueTrackerIssueWriteOptions,
	): Promise<IssueTrackerIssueWriteOptionsResult>;
	writeIssueTrackerIssue(options: IssueTrackerWriteOptions): Promise<IssueTrackerWriteResult>;
	deleteIssueTrackerIssue(options: IssueTrackerDeleteOptions): Promise<IssueTrackerWriteResult>;
	resolveIssueTrackerIssueWriteTarget(
		options: IssueTrackerWriteTargetOptions,
	): Promise<IssueTrackerWriteTargetResult>;
	sweepPullRequests(options?: PullRequestSweepOptions): Promise<ProviderSweepResult<PullRequestShape>>;
	sweepClosedPullRequests(options?: ClosedPullRequestSweepOptions): Promise<ProviderSweepResult<PullRequestShape>>;
	broadenIssues(options: {
		orgs: ProviderBroadenOrg[];
		/**
		 * Requested 1-based page. Without a `cursor` the fan-out is re-run once per prior page (O(page) rounds),
		 * since a per-org cursor bundle is the only way to address a later page.
		 */
		page?: number;
		/** Continuation from a prior page's `cursor`; supplying it runs exactly one fan-out round. */
		cursor?: string;
		forceSync?: boolean;
	}): Promise<ProviderBroadenResult<IssueShape>>;
	getIssueRelationships(
		options: IssueRelationshipsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipsResult>;
	writeIssueRelationship(
		options: IssueRelationshipWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipWriteResult>;
	/** Read one page of the issues a GitHub.com issue is blocked by, blocking or related to. */
	getIssueLinks(
		options: IssueLinksOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinksResult>;
	/** Add or remove one directed dependency or one symmetric related link with one mutation. */
	writeIssueLink(
		options: IssueLinkWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinkWriteResult>;
	/** Read one page of the pull requests that close a GitHub.com issue, or the issues a pull request closes, for one origin. */
	getClosingReferences(
		options: ClosingReferencesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferencesResult>;
	/** Add or remove the manual closing reference of one issue and pull request pair with at most one mutation. */
	writeClosingReference(
		options: ClosingReferenceWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferenceWriteResult>;

	/** List one page of GitHub.com issue Development branches, including unavailable refs. */
	getLinkedBranches(
		options: LinkedBranchesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchesResult>;

	/** Resolve the branch and commit for approval without sending a mutation. */
	prepareLinkedBranch(
		options: LinkedBranchPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchPrepareResult>;

	/** Revalidate the approved plan and connection before one creation or unlink mutation. */
	writeLinkedBranch(
		options: LinkedBranchWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchWriteResult>;

	getIssueParticipants(
		options: IssueParticipantsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueParticipantsResult>;

	getIssueActivity(
		options: IssueActivityOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueActivityResult>;

	/** List one page of a GitHub issue's comments, oldest first, with the viewer's declared capabilities. */
	getIssueComments(
		options: IssueCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentsResult>;

	/** Read one comment of a GitHub issue by node ID or database ID. */
	getIssueComment(
		options: IssueCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentResult>;

	/** Resolve the issue, the comment and the viewer's capability for approval without sending a mutation. */
	prepareIssueComment(
		options: IssueCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentPrepareResult>;

	/** Revalidate the approved plan and connection before one create, edit or permanent delete mutation. */
	writeIssueComment(
		options: IssueCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentWriteResult>;

	/** List one page of a GitHub.com issue's artifacts by number, with the viewer's write capability. */
	getIssueArtifacts(
		options: IssueArtifactsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactsResult>;

	/** Read one artifact by its number inside the issue, with one page of its version history, newest first. */
	getIssueArtifact(
		options: IssueArtifactOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactResult>;

	/**
	 * Resolve the issue, the artifact and the viewer's capability for approval without sending a mutation. A
	 * creation is validated locally first; an update or a deletion reads the artifact, whose stored type decides the
	 * link rule.
	 */
	prepareIssueArtifact(
		options: IssueArtifactPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactPrepareResult>;

	/** Revalidate the approved plan and connection before one create, update or permanent delete request. */
	writeIssueArtifact(
		options: IssueArtifactWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactWriteResult>;

	getIssueReactions(
		options: IssueReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionsResult>;

	prepareIssueReaction(
		options: IssueReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueReactionPrepareResult>;

	writeIssueReaction(
		options: IssueReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionWriteResult>;

	getIssueNotifications(
		options: IssueNotificationsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationsResult>;

	prepareIssueNotification(
		options: IssueNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationPrepareResult>;

	writeIssueNotification(
		options: IssueNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueNotificationWriteResult>;

	getIssueCommentModeration(
		options: IssueCommentModerationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationResult>;

	prepareIssueCommentModeration(
		options: IssueCommentModerationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueCommentModerationPrepareResult>;

	writeIssueCommentModeration(
		options: IssueCommentModerationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationWriteResult>;

	getIssueConversation(
		options: IssueConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationResult>;

	getIssueTransfer(
		options: IssueTransferOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResult>;

	prepareIssueTransfer(
		options: IssueTransferPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueTransferPrepareResult>;

	/**
	 * Transfers the planned issue once. The transferred issue has a new node ID, number and URL; GitHub fills its
	 * metadata asynchronously. Within one manager a second transfer of the same source node, in flight or settled
	 * in the last ten minutes, returns `conflict` without dispatch. The connection, credential and viewer that
	 * transferred it learn, after passing the same checks as a dispatch, `already-transferred` with the twin's
	 * `url` after a verified transfer and `transfer-suspected` (with the `candidate` when one is known) while in
	 * flight or after an unconfirmed one. Another account gets the bare `conflict`; when the explicit session
	 * verification before the answer fails, `no-connection`; a provider lookup error earlier in the request keeps
	 * the plain failure it caused, such as `unknown`.
	 */
	writeIssueTransfer(
		options: IssueTransferWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferWriteResult>;

	/**
	 * Follows the redirect GitHub keeps from a transferred issue's old address and reports where the issue lives
	 * now, for reconciling an `unconfirmed` transfer or a stale link without reading the destination.
	 */
	resolveTransferredIssue(
		options: IssueTransferResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResolveResult>;

	prepareIssueConversation(
		options: IssueConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueConversationPrepareResult>;

	writeIssueConversation(
		options: IssueConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationWriteResult>;

	/** List general GitHub pull request comments oldest first, excluding review comments. */
	getPullRequestComments(
		options: PullRequestCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentsResult>;

	/** Read a general comment by node ID or database ID on the selected GitHub pull request. */
	getPullRequestComment(
		options: PullRequestCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentResult>;

	/** Check the pull request, comment and viewer permissions for a create, edit or permanent deletion. */
	preparePullRequestComment(
		options: PullRequestCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentPrepareResult>;

	/** Revalidate the approved comment plan and connection before one mutation and a fresh read. */
	writePullRequestComment(
		options: PullRequestCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentWriteResult>;

	/** Read reaction counts and the selected viewer’s reactions on a pull request or general comment. */
	getPullRequestReactions(
		options: PullRequestReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionsResult>;

	/** Check the viewer and reaction target and capture a private connection proof for a change. */
	preparePullRequestReaction(
		options: PullRequestReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestReactionPrepareResult>;

	/** Add or remove only the selected viewer’s reaction and verify it on the same target. */
	writePullRequestReaction(
		options: PullRequestReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionWriteResult>;

	/** Read the GitHub.com pull request lock, reason and viewer capabilities. */
	getPullRequestConversation(
		options: PullRequestConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationResult>;

	/** Check a lock or unlock request and capture a private connection proof for a change. */
	preparePullRequestConversation(
		options: PullRequestConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestConversationPrepareResult>;

	/** Revalidate the viewer and pull request, then verify the requested lock state after a change. */
	writePullRequestConversation(
		options: PullRequestConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationWriteResult>;

	getPullRequestNotification(
		options: PullRequestNotificationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationResult>;

	preparePullRequestNotification(
		options: PullRequestNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestNotificationPrepareResult>;

	writePullRequestNotification(
		options: PullRequestNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationWriteResult>;

	getIssueSubscription(
		options: IssueSubscriptionOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionResult>;

	prepareIssueSubscription(
		options: IssueSubscriptionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueSubscriptionPrepareResult>;

	writeIssueSubscription(
		options: IssueSubscriptionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionWriteResult>;

	resolveGitHubPullRequestMetadata(
		options: GitHubPullRequestMetadataOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestMetadataResult>;

	writeGitHubPullRequestMetadata(
		options: GitHubPullRequestMetadataWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestMetadataWriteResult>;

	listGitHubIssueAssignableUsers(
		options: GitHubIssueAssignableUsersOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssignableUsersResult>;
	resolveGitHubIssueAssignees(
		options: GitHubIssueAssigneesResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssigneesResult>;
	writeGitHubIssueAssignees(
		options: GitHubIssueAssigneesWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssigneesResult>;
	listGitHubIssueLabels(
		options: GitHubIssueLabelsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsListResult>;
	resolveGitHubIssueLabels(
		options: GitHubIssueLabelsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsResult>;
	writeGitHubIssueLabels(
		options: GitHubIssueLabelsWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsResult>;
	listGitHubIssueMilestones(
		options: GitHubIssueMilestonesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestonesListResult>;
	resolveGitHubIssueMilestone(
		options: GitHubIssueMilestoneResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestoneResult>;
	writeGitHubIssueMilestone(
		options: GitHubIssueMilestoneWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestoneResult>;
	listGitHubIssueProjects(
		options: GitHubIssueProjectsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectsListResult>;
	resolveGitHubIssueProject(
		options: GitHubIssueProjectResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectResult>;
	writeGitHubIssueProject(
		options: GitHubIssueProjectWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectWriteResult>;
	resolveGitHubIssueProjectStatus(
		options: GitHubIssueProjectStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectStatusResult>;
	writeGitHubIssueProjectStatus(
		options: GitHubIssueProjectStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectStatusResult>;
	resolveGitHubIssueProjectFields(
		options: GitHubIssueProjectFieldsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectFieldsResult>;
	writeGitHubIssueProjectField(
		options: GitHubIssueProjectFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectFieldsResult>;
	listGitHubPullRequestProjects(
		options: GitHubPullRequestProjectsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectsListResult>;
	resolveGitHubPullRequestProject(
		options: GitHubPullRequestProjectResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectResult>;
	writeGitHubPullRequestProject(
		options: GitHubPullRequestProjectWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectWriteResult>;
	resolveGitHubPullRequestProjectStatus(
		options: GitHubPullRequestProjectStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectStatusResult>;
	writeGitHubPullRequestProjectStatus(
		options: GitHubPullRequestProjectStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectStatusResult>;
	resolveGitHubPullRequestProjectFields(
		options: GitHubPullRequestProjectFieldsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectFieldsResult>;
	writeGitHubPullRequestProjectField(
		options: GitHubPullRequestProjectFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectFieldsResult>;
	listGitHubIssueStatuses(
		options: GitHubIssueStatusesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusesListResult>;
	resolveGitHubIssueStatus(
		options: GitHubIssueStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusResult>;
	writeGitHubIssueStatus(
		options: GitHubIssueStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusResult>;

	listGitHubIssueFields(
		options: GitHubIssueFieldsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldsListResult>;
	resolveGitHubIssueField(
		options: GitHubIssueFieldResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldResult>;
	writeGitHubIssueField(
		options: GitHubIssueFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldResult>;
	listGitHubIssueTypes(
		options: GitHubIssueTypesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypesListResult>;
	resolveGitHubIssueType(
		options: GitHubIssueTypeResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypeResult>;
	writeGitHubIssueType(
		options: GitHubIssueTypeWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypeResult>;
	getGitHubIssueClonePrefill(
		options: GitHubIssueClonePrefillOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueClonePrefillResult>;
	listGitHubIssueTemplates(
		options: GitHubIssueTemplatesOptions,
		isHostSessionCurrent?: () => boolean,
	): Promise<GitHubIssueTemplatesResult>;
	writeIssue(options: IssueWriteOptions, isHostSessionCurrent?: () => boolean): Promise<IssueWriteResult>;
	deleteIssue(options: IssueDeleteOptions): Promise<IssueWriteResult>;
	resolveIssueWriteTarget(options: IssueWriteTargetOptions): Promise<IssueWriteTargetResult>;

	resolvePullRequestWriteTarget(options: PullRequestWriteTargetOptions): Promise<PullRequestWriteTargetResult>;
	getPullRequestCreateCapability(
		options: PullRequestCreateCapabilityOptions,
	): Promise<PullRequestCreateCapabilityResult>;
	writePullRequest(options: PullRequestWriteOptions): Promise<PullRequestWriteResult>;
	getPullRequestDiff(options: PullRequestDiffOptions): Promise<PullRequestDiffResult>;
	getPullRequestReviews(options: PullRequestReviewsOptions): Promise<PullRequestReviewsResult>;
	writePullRequestReview(options: PullRequestReviewWriteOptions): Promise<PullRequestReviewWriteResult>;
	getPullRequestReviewRequests(options: PullRequestReviewRequestsOptions): Promise<PullRequestReviewRequestsResult>;
	listPullRequestReviewRequestOptions(
		options: PullRequestReviewRequestOptionsQuery,
	): Promise<PullRequestReviewRequestOptionsResult>;
	writePullRequestReviewRequests(
		options: PullRequestReviewRequestWriteOptions,
	): Promise<PullRequestReviewRequestWriteResult>;
	resolveRepository(options: {
		providerId?: IntegrationIds;
		remoteUrl: string;
		host?: string;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain used to select the integration instance. It must come from trusted
		 * authentication configuration. Without it, the host parsed from `remoteUrl` is only a resolution
		 * candidate: the facade proceeds only when that host matches a configured integration, so repository
		 * data cannot select credentials for an arbitrary host.
		 */
		domain?: string;
	}): Promise<ResolveRepositoryResult>;
	/**
	 * Who the connection is signed in as on a git host. `account` is never absent without a warning. Goes through
	 * the host-supplied `IntegrationManagerCacheProvider.getCurrentAccount` cache rather than adding a second one.
	 * Issue trackers refuse: they have only a per-resource account, not a per-connection one.
	 */
	getCurrentAccount(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<CurrentAccountResult>;

	// #region Integration-object surface (connect/manage flows and the live integrations the GitLens host drives)

	/**
	 * The integration for `id` (and, for a self-managed host, `domain`), as its public view. A cloud id always
	 * resolves; a self-managed one resolves to `undefined` when no connection names the host.
	 */
	get(id: GitCloudHostIntegrationId): Promise<GitHostIntegration>;
	get(id: IssuesCloudHostIntegrationId): Promise<IssuesIntegration>;
	get(
		id: GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds,
		domain?: string,
	): Promise<GitHostIntegration | undefined>;
	get(id: GitSelfManagedHostIntegrationId, domain: string): Promise<GitHostIntegration | undefined>;
	get<T extends IntegrationIds>(id: T, domain?: string): Promise<IntegrationById<T> | undefined>;
	/**
	 * Every instance of `id` an account-wide read should cover: one per configured host for a self-managed id, else
	 * the single instance. A lookup that throws is left out.
	 */
	getIntegrationsForAccountWideRead<T extends IntegrationIds>(id: T): Promise<IntegrationById<T>[]>;
	/** Whether any instance {@link getIntegrationsForAccountWideRead} returns is connected (and, with `access`, usable). */
	isConnectedForAccountWideRead(id: IntegrationIds, options?: { access?: boolean }): Promise<boolean>;
	/**
	 * Runs the host's cloud connect flow for `integrationIds` (all cloud integrations when omitted) and re-syncs.
	 * Resolves whether a requested integration became connected (or, with none requested, whether the flow completed).
	 */
	connectCloudIntegrations(
		options?: { integrationIds: SupportedCloudIntegrationIds[]; skipIfConnected?: boolean; skipPreSync?: boolean },
		source?: Source,
	): Promise<boolean>;
	/** Opens the host's cloud integrations management, re-syncing once the user returns. */
	manageCloudIntegrations(source?: Source): Promise<void>;
	/** Resets every integration's local connection state. */
	reset(): Promise<void>;
	/** The current user's open pull requests across `integrationIds` (every git host when omitted). */
	getMyPullRequests(
		integrationIds?: (GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds)[],
		cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<IntegrationResult<PullRequest[] | undefined>>;
	/** The current user's issues across `integrationIds` (every integration when omitted). */
	getMyIssues(
		integrationIds?: IntegrationIds[],
		options?: { openRepositoriesOnly?: boolean; cancellation?: AbortSignal },
	): Promise<IntegrationResult<IssueShape[] | undefined>>;
	/** The `ignoreSSLErrors` setting of the remote configured for the integration's host, if any. */
	ignoreSSLErrors(integration: { id: IntegrationIds; domain?: string }): boolean | 'force';
	/**
	 * The shared `GitHubApi` client, for a host that runs its own GitHub-backed git provider over the same instance.
	 * Host-oriented: it hands out a whole client rather than a read, so it is a candidate to narrow.
	 */
	readonly github: Promise<GitHubApi | undefined>;

	// #endregion
}
