// Public facade for `@gitlens/integrations`.
//
// External consumers should import from this entry point only, not from the
// package's internal subpaths, with one exception: the lightweight, token-scoped
// read API is a supported public subpath (`./lite.js`). It's kept out of this
// facade on purpose so importing the session-managed manager doesn't eagerly pull
// in every provider API client. The internal classes (IntegrationService,
// IntegrationAuthenticationService, etc.) are not part of the public API and
// may be refactored without semver bumps.

import { createIntegrationService } from './integrationService.js';
import type { IntegrationManager } from './manager.js';
import type { IntegrationManagerContext } from './managerContext.js';
import { toIntegrationServiceContext } from './managerContext.js';
import { AsanaTaskWriter, isAsanaTaskWriteScope } from './providers/asanaTaskWrites.js';
import { AsanaTaskWriteTransport, toAsanaTaskWriteFailure } from './providers/asanaTaskWriteTransport.js';
import { GitLabIssueWriter } from './providers/gitlab/issueWrites.js';
import { GitLabMergeRequestWriter } from './providers/gitlab/mergeRequestWrites.js';
import { isLinearIssueWriteScope, LinearIssueWriter } from './providers/linearIssueWrites.js';
import { LinearIssueWriteTransport, toLinearIssueWriteFailure } from './providers/linearIssueWriteTransport.js';
import { createProviderApiRequest } from './providers/providerApiClient.js';
import { isTrelloCardWriteScope, TrelloCardWriter } from './providers/trelloCardWrites.js';
import { toTrelloCardWriteFailure, TrelloCardWriteTransport } from './providers/trelloCardWriteTransport.js';

export type { Autolink, AutolinkReference, DynamicAutolinkReference, RefSet } from '@gitlens/git/models/autolink.js';
export type { ProviderReference } from '@gitlens/git/models/remoteProvider.js';

export type {
	IntegrationAccountCacheDescriptor,
	IntegrationManagerCacheLoader,
	IntegrationManagerCacheOptions,
	IntegrationManagerCacheProvider,
	IntegrationManagerCacheResult,
	IntegrationManagerContext,
} from './managerContext.js';

export type {
	ClosedPullRequestSweepOptions,
	GetAutolinkReferencesOptions,
	IntegrationManager,
	IssueDeleteOptions,
	GitHubIssueClonePrefillOptions,
	GitHubIssueTemplatesOptions,
	IssueWriteOptions,
	IssueWriteTargetOptions,
	IssueWriteTargetResult,
	ListLinearProjectsOptions,
	ListOrgsOptions,
	ListProjectsOptions,
	// Every option shape a caller has to BUILD is exported, not just the ones the manager returns:
	// `manager.js` is not a public subpath, so a type omitted here can't be named by a consumer at all
	// (`broadenIssues`' `orgs` needed `ProviderBroadenOrg` and had to be re-declared downstream).
	ProviderBroadenOrg,
	ProviderRepositoriesInput,
	ProviderRepositoryInput,
	ProviderSweepTarget,
	ProviderSweepTargetEvent,
	PullRequestCreateCapabilityOptions,
	PullRequestDiffOptions,
	PullRequestReviewRequestOptionsQuery,
	PullRequestReviewRequestsOptions,
	PullRequestReviewRequestWriteOptions,
	PullRequestReviewsOptions,
	PullRequestReviewWriteOptions,
	PullRequestSweepOptions,
	PullRequestWriteOptions,
	PullRequestWriteTargetOptions,
} from './manager.js';
export type {
	GitHubIssueAssignableUsersOptions,
	GitHubIssueAssignableUsersResult,
	GitHubIssueAssignee,
	GitHubIssueAssigneeFailure,
	GitHubIssueAssigneesResolveOptions,
	GitHubIssueAssigneesResult,
	GitHubIssueAssigneesWriteOptions,
} from './models/githubIssueAssignees.js';
export type {
	GitHubIssueLabel,
	GitHubIssueLabelsListOptions,
	GitHubIssueLabelsListResult,
	GitHubIssueLabelsResolveOptions,
	GitHubIssueLabelsResult,
	GitHubIssueLabelsWriteOptions,
} from './models/githubIssueLabels.js';
export type {
	GitHubPullRequestMetadataOptions,
	GitHubPullRequestMetadataResult,
	GitHubPullRequestMetadataWriteOptions,
	GitHubPullRequestMetadataWriteResult,
	GitHubPullRequestMetadataSelection,
} from './models/githubPullRequestMetadata.js';
export type {
	GitHubPullRequestProjectsListOptions,
	GitHubPullRequestProjectsListResult,
	GitHubPullRequestProjectFieldsResolveOptions,
	GitHubPullRequestProjectFieldsResult,
	GitHubPullRequestProjectFieldWriteOptions,
	GitHubPullRequestProjectResolveOptions,
	GitHubPullRequestProjectResult,
	GitHubPullRequestProjectStatusResolveOptions,
	GitHubPullRequestProjectStatusResult,
	GitHubPullRequestProjectStatusWriteOptions,
	GitHubPullRequestProjectWriteOptions,
	GitHubPullRequestProjectWriteResult,
} from './models/githubPullRequestProject.js';

export type { GitHubIssueMilestone } from '@gitlens/git-github/api/issueWrites.js';
export type {
	GitHubIssueMilestonesListOptions,
	GitHubIssueMilestonesListResult,
	GitHubIssueMilestoneResolveOptions,
	GitHubIssueMilestoneResult,
	GitHubIssueMilestoneWriteOptions,
} from './models/githubIssueMilestone.js';
export type { GitHubIssueType } from '@gitlens/git-github/api/issueWrites.js';
export type {
	GitHubIssueProjectsListOptions,
	GitHubIssueProjectsListResult,
	GitHubIssueProjectFieldsResolveOptions,
	GitHubIssueProjectFieldsResult,
	GitHubIssueProjectFieldWriteOptions,
	GitHubIssueProjectResolveOptions,
	GitHubIssueProjectResult,
	GitHubIssueProjectStatusResolveOptions,
	GitHubIssueProjectStatusResult,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
	GitHubIssueProjectWriteResult,
} from './models/githubIssueProject.js';
export type {
	GitHubIssueStatus,
	GitHubIssueStatusTarget,
	GitHubIssueStatusesListOptions,
	GitHubIssueStatusesListResult,
	GitHubIssueStatusResolveOptions,
	GitHubIssueStatusResult,
	GitHubIssueStatusWriteOptions,
} from './models/githubIssueStatus.js';
export type {
	GitHubIssueFieldsListOptions,
	GitHubIssueFieldsListResult,
	GitHubIssueFieldChange,
	GitHubIssueFieldResolveOptions,
	GitHubIssueFieldResult,
	GitHubIssueFieldWriteOptions,
} from './models/githubIssueField.js';
export type {
	GitHubIssueTypesListOptions,
	GitHubIssueTypesListResult,
	GitHubIssueTypeResolveOptions,
	GitHubIssueTypeResult,
	GitHubIssueTypeWriteOptions,
} from './models/githubIssueType.js';
export type {
	GitLabIssueCreateOptions,
	GitLabIssueCreateOptionsResult,
	GitLabIssueDeleteOptions,
	GitLabIssueReceipt,
	GitLabIssueWriteAddress,
	GitLabIssueWriteCapability,
	GitLabIssueWriteContext,
	GitLabIssueWriteFailure,
	GitLabIssueWriteField,
	GitLabIssueWriteOptions,
	GitLabIssueWriteOptionsResult,
	GitLabIssueWriteResult,
	GitLabIssueWriteScope,
	GitLabIssueWriteTargetOptions,
	GitLabIssueWriteTargetResult,
} from './models/gitlabIssueWrites.js';
export type {
	GitLabMergeBlocker,
	GitLabMergeExecution,
	GitLabMergeMethod,
	GitLabMergeRequestCreateOptions,
	GitLabMergeRequestCreateOptionsResult,
	GitLabMergeRequestDeleteOptions,
	GitLabMergeRequestMergeCapability,
	GitLabMergeRequestProject,
	GitLabMergeRequestReceipt,
	GitLabMergeRequestWriteAddress,
	GitLabMergeRequestWriteCapability,
	GitLabMergeRequestWriteContext,
	GitLabMergeRequestWriteFailure,
	GitLabMergeRequestWriteField,
	GitLabMergeRequestWriteOptions,
	GitLabMergeRequestWriteOptionsResult,
	GitLabMergeRequestWriteResult,
	GitLabMergeRequestWriteScope,
	GitLabMergeRequestWriteTargetOptions,
	GitLabMergeRequestWriteTargetResult,
	GitLabMergeSquash,
} from './models/gitlabMergeRequestWrites.js';
export type {
	IssueTrackerCreateOptions,
	IssueTrackerCreateOptionsResult,
	IssueTrackerDeleteOptions,
	IssueTrackerField,
	IssueTrackerIssueReceipt,
	IssueTrackerIssueWriteOptions,
	IssueTrackerIssueWriteOptionsResult,
	IssueTrackerStatus,
	IssueTrackerTransition,
	IssueTrackerWriteConnection,
	IssueTrackerWriteFailure,
	IssueTrackerWriteOptions,
	IssueTrackerWriteResult,
	IssueTrackerWriteTargetOptions,
	IssueTrackerWriteTargetResult,
} from './models/issueTrackerWrites.js';
export type {
	LinearIssueCreateOptions,
	LinearIssueCreateOptionsResult,
	LinearIssueDeleteOptions,
	LinearIssueDeleteResult,
	LinearIssueMutationTarget,
	LinearIssueReceipt,
	LinearIssueWorkflowState,
	LinearIssueWriteOptions,
	LinearIssueWriteOptionsResult,
	LinearIssueWriteResult,
	LinearIssueWriteScope,
	LinearIssueWriteTargetOptions,
} from './models/linearIssueWrites.js';
export type {
	AsanaTaskAssignee,
	AsanaTaskCreateOptions,
	AsanaTaskCreateOptionsResult,
	AsanaTaskDeleteOptions,
	AsanaTaskDeleteResult,
	AsanaTaskMembership,
	AsanaTaskMutationTarget,
	AsanaTaskReceipt,
	AsanaTaskWriteAccount,
	AsanaTaskWriteAccountResult,
	AsanaTaskWriteCapability,
	AsanaTaskWriteFailure,
	AsanaTaskWriteOptions,
	AsanaTaskWriteOptionsResult,
	AsanaTaskWriteProject,
	AsanaTaskWriteResult,
	AsanaTaskWriteScope,
	AsanaTaskWriteSection,
	AsanaTaskWriteTargetOptions,
	AsanaTaskWriteWorkspace,
} from './models/asanaTaskWrites.js';
export type {
	TrelloCardCreateOptions,
	TrelloCardCreateOptionsResult,
	TrelloCardDeleteOptions,
	TrelloCardDeleteResult,
	TrelloCardMutationTarget,
	TrelloCardReceipt,
	TrelloCardWriteAccount,
	TrelloCardWriteBoard,
	TrelloCardWriteCapability,
	TrelloCardWriteFailure,
	TrelloCardWriteList,
	TrelloCardWriteOptions,
	TrelloCardWriteOptionsResult,
	TrelloCardWriteResult,
	TrelloCardWriteScope,
	TrelloCardWriteTargetOptions,
} from './models/trelloCardWrites.js';
export type {
	AzurePullRequestCreateCapabilityOptions,
	AzurePullRequestCreateCapabilityResult,
	AzurePullRequestDraftTransition,
	AzurePullRequestMergeStrategy,
	AzurePullRequestRepository,
	AzurePullRequestReviewerVote,
	AzurePullRequestWriteAction,
	AzurePullRequestWriteFailure,
	AzurePullRequestWriteOptions,
	AzurePullRequestWriteResult,
	AzurePullRequestWriteTargetOptions,
	AzurePullRequestWriteTargetResult,
	AzureServerPullRequestWriteOptions,
	AzureServerPullRequestWriteScope,
	AzureServerPullRequestWriteTargetOptions,
	AzureWrittenPullRequest,
} from './models/azurePullRequestWrites.js';
export type {
	BitbucketPullRequestCreateCapabilityOptions,
	BitbucketPullRequestCreateCapabilityResult,
	BitbucketPullRequestMergeCapability,
	BitbucketPullRequestMergeStatusOptions,
	BitbucketPullRequestMergeStatusResult,
	BitbucketPullRequestMergeStrategy,
	BitbucketPullRequestRepository,
	BitbucketPullRequestWriteAction,
	BitbucketPullRequestWriteFailure,
	BitbucketPullRequestWriteOptions,
	BitbucketPullRequestWriteReleaseOptions,
	BitbucketPullRequestWriteReleaseResult,
	BitbucketPullRequestWriteResult,
	BitbucketPullRequestWriteTargetOptions,
	BitbucketPullRequestWriteTargetResult,
	BitbucketUnsettledPullRequestWrite,
	BitbucketWrittenPullRequest,
} from './models/bitbucketPullRequestWrites.js';
export type {
	BitbucketServerPullRequestActionCapability,
	BitbucketServerPullRequestCreateCapabilityResult,
	BitbucketServerPullRequestMergeCapability,
	BitbucketServerPullRequestRepository,
	BitbucketServerPullRequestVeto,
	BitbucketServerPullRequestWriteAction,
	BitbucketServerPullRequestWriteFailure,
	BitbucketServerPullRequestWriteOptions,
	BitbucketServerPullRequestWriteResult,
	BitbucketServerPullRequestWriteScope,
	BitbucketServerPullRequestWriteTargetOptions,
	BitbucketServerPullRequestWriteTargetResult,
	BitbucketServerWrittenPullRequest,
} from './models/bitbucketServerPullRequestWrites.js';
export type {
	AzureServerWorkItemWriteScope,
	AzureServicesWorkItemWriteScope,
	WorkItemAddress,
	WorkItemCreateOptions,
	WorkItemCreateOptionsResult,
	WorkItemDeleteCapability,
	WorkItemDeleteOptions,
	WorkItemDeleteResult,
	WorkItemDeleteTargetChanged,
	WorkItemDeletion,
	WorkItemReceipt,
	WorkItemState,
	WorkItemWriteContext,
	WorkItemWriteField,
	WorkItemWriteOptions,
	WorkItemWriteOptionsResult,
	WorkItemWriteResult,
	WorkItemWriteScope,
	WorkItemWriteTargetOptions,
	WorkItemWriteTargetResult,
} from './models/workItemWrites.js';
export type {
	CaptureRelationshipCurrency,
	ClosingReferenceOrigin,
	ClosingReferencesOptions,
	ClosingReferencesResult,
	ClosingReferenceWriteOptions,
	ClosingReferenceWriteResult,
	IssueLinkRelation,
	IssueLinksOptions,
	IssueLinksResult,
	IssueLinkWriteOptions,
	IssueLinkWriteResult,
	IssueRelationshipsOptions,
	IssueRelationshipsResult,
	IssueRelationshipWriteOptions,
	IssueRelationshipWriteResult,
	IssueRelationshipPin,
	IssueRelationshipReceipt,
	IssueRelationshipFailure,
	PullRequestReferenceReceipt,
	LinkedBranchesOptions,
	LinkedBranchesResult,
	LinkedBranchPrepareOptions,
	LinkedBranchPrepareResult,
	LinkedBranchWriteOptions,
	LinkedBranchWriteResult,
	IssueParticipant,
	IssueActivity,
	IssueActivityOptions,
	IssueActivityResult,
	IssueNotification,
	IssueNotificationPrepareOptions,
	IssueNotificationPrepareResult,
	IssueNotificationsOptions,
	IssueNotificationsResult,
	IssueNotificationWriteOptions,
	IssueNotificationWriteResult,
	IssueParticipantsOptions,
	IssueParticipantsResult,
	IssueCommentReceipt,
	IssueCommentPin,
	IssueCommentFailure,
	IssueCommentOptions,
	IssueCommentPrepareOptions,
	IssueCommentPrepareResult,
	IssueCommentResult,
	IssueCommentsOptions,
	IssueCommentsResult,
	IssueCommentWriteOptions,
	IssueCommentWriteResult,
	IssueArtifactType,
	IssueArtifactReceipt,
	IssueArtifactVersion,
	IssueArtifactPin,
	IssueArtifactScope,
	IssueArtifactFailure,
	IssueArtifactsOptions,
	IssueArtifactsResult,
	IssueArtifactOptions,
	IssueArtifactResult,
	IssueArtifactPrepareOptions,
	IssueArtifactPrepareResult,
	IssueArtifactWriteOptions,
	IssueArtifactWriteResult,
	IssueReaction,
	IssueReactionFailure,
	IssueReactionPrepareOptions,
	IssueReactionPrepareResult,
	IssueReactionWriteOptions,
	IssueReactionWriteResult,
	IssueReactionsOptions,
	IssueReactionsResult,
	IssueCommentMinimizeReason,
	IssueCommentModerationFailure,
	IssueCommentModerationOptions,
	IssueCommentModerationPrepareOptions,
	IssueCommentModerationPrepareResult,
	IssueCommentModerationResult,
	IssueCommentModerationWriteOptions,
	IssueCommentModerationWriteResult,
	IssueLockReason,
	IssueConversationFailure,
	IssueConversationOptions,
	IssueConversationPrepareOptions,
	IssueConversationPrepareResult,
	IssueConversationResult,
	IssueConversationWriteOptions,
	IssueConversationWriteResult,
	IssueTransferBlocker,
	IssueTransferFailure,
	IssueTransferOptions,
	IssueTransferPrepareOptions,
	IssueTransferPrepareResult,
	IssueTransferRepository,
	IssueTransferResolveOptions,
	IssueTransferResolveResult,
	IssueTransferResult,
	IssueTransferTwin,
	IssueTransferWriteOptions,
	IssueTransferWriteResult,
	IssueSubscription,
	IssueSubscriptionFailure,
	PullRequestCommentOptions,
	PullRequestCommentPrepareOptions,
	PullRequestCommentPrepareResult,
	PullRequestCommentResult,
	PullRequestCommentWriteOptions,
	PullRequestCommentWriteResult,
	PullRequestCommentsOptions,
	PullRequestCommentsResult,
	PullRequestConversationOptions,
	PullRequestConversationPrepareOptions,
	PullRequestConversationPrepareResult,
	PullRequestConversationResult,
	PullRequestConversationWriteOptions,
	PullRequestConversationWriteResult,
	PullRequestReactionPrepareOptions,
	PullRequestReactionPrepareResult,
	PullRequestReactionWriteOptions,
	PullRequestReactionWriteResult,
	PullRequestReactionsOptions,
	PullRequestReactionsResult,
	PullRequestNotificationOptions,
	PullRequestNotificationPrepareOptions,
	PullRequestNotificationPrepareResult,
	PullRequestNotificationResult,
	PullRequestNotificationWriteOptions,
	PullRequestNotificationWriteResult,
	IssueSubscriptionOptions,
	IssueSubscriptionPrepareOptions,
	IssueSubscriptionPrepareResult,
	IssueSubscriptionResult,
	IssueSubscriptionWriteOptions,
	IssueSubscriptionWriteResult,
} from './models/issueRelationships.js';
export type {
	GitHubIssueTemplate,
	GitHubIssueTemplatesResult,
	GitHubIssueTemplateSelection,
} from '@gitlens/git-github/api/issueTemplates.js';
export type { GitHubIssueClonePrefillResult } from '@gitkraken/provider-apis/providers';
export type { GitHubIssueCloneMetadata, GitHubIssueCloneSelection } from '@gitlens/git-github/api/issueClone.js';
export type { IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
export type {
	PullRequestAutoMerge,
	PullRequestAutoMergeCapability,
	PullRequestCreateCapabilityResult,
	PullRequestWriteFailure,
	PullRequestWriteResult,
	PullRequestWriteSnapshot,
	PullRequestWriteTargetResult,
} from '@gitlens/git-github/api/pullRequestWrites.js';
export type {
	PullRequestReviewRecipientRejection,
	PullRequestReviewRequestFailure,
	PullRequestReviewRequestOptionsResult,
	PullRequestReviewRequests,
	PullRequestReviewRequestsResult,
	PullRequestReviewRequestWriteResult,
	PullRequestReviewTeam,
	PullRequestReviewUser,
} from '@gitlens/git-github/api/pullRequestReviewRequests.js';
export type {
	PullRequestDiffFile,
	PullRequestDiffResult,
	PullRequestPendingReview,
	PullRequestPendingReviewComment,
	PullRequestReviewFailure,
	PullRequestReviewFileComment,
	PullRequestReviewInlineComment,
	PullRequestReviewsResult,
	PullRequestReviewsSnapshot,
	PullRequestReviewThread,
	PullRequestReviewThreadComment,
	PullRequestReviewWriteResult,
	PullRequestSubmittedReview,
} from '@gitlens/git-github/api/pullRequestReviews.js';

/**
 * Construct an `@gitlens/integrations` manager bound to the supplied runtime.
 *
 * The runtime is the **single** cross-boundary contract — anything the
 * package needs (HTTP, storage, cache, auth, subscription, telemetry, UI,
 * configuration, environment) flows through it. The package never imports
 * `vscode`, `Container`, or any consumer-internal types.
 *
 * The returned manager owns its internal services; dispose it (or its
 * containing scope) to release every cached integration plus the runtime's
 * own VS Code subscriptions.
 */
export function createIntegrationManager(ctx: IntegrationManagerContext): IntegrationManager {
	const http = ctx.http;
	const linearRequest = createProviderApiRequest(http, http.userAgent, true);
	const trackerRequest = createProviderApiRequest(http, http.userAgent);
	const activeTrelloWrites = new Set<string>();
	const activeAsanaWrites = new Set<string>();
	return createIntegrationService(toIntegrationServiceContext(ctx), {
		asanaTask: {
			create: connection =>
				new AsanaTaskWriter(new AsanaTaskWriteTransport(trackerRequest, connection), activeAsanaWrites),
			validateScope: isAsanaTaskWriteScope,
			toFailure: toAsanaTaskWriteFailure,
		},
		gitLabIssue: transport => new GitLabIssueWriter(transport),
		gitLabMergeRequest: transport => new GitLabMergeRequestWriter(transport),
		linearIssue: {
			create: connection => new LinearIssueWriter(new LinearIssueWriteTransport(linearRequest, connection)),
			validateScope: isLinearIssueWriteScope,
			toFailure: toLinearIssueWriteFailure,
		},
		trelloCard: {
			create: connection =>
				new TrelloCardWriter(new TrelloCardWriteTransport(trackerRequest, connection), activeTrelloWrites),
			validateScope: isTrelloCardWriteScope,
			toFailure: toTrelloCardWriteFailure,
		},
	});
}

// Re-exports for the public API surface.
export type {
	AccountProvider,
	AuthenticationSessionsChangeEvent,
	ConfigChangeEvent,
	ConfigProvider,
	RepositoriesProvider,
	HttpProvider,
	HttpWriteIntent,
	IntegrationsRemoteConfig,
	IntegrationServiceHooks,
	IntegrationStorageProvider,
} from './context.js';
export type { Source, Sources } from './telemetry.js';
export type { IntegrationIds, SupportedCloudIntegrationIds } from './constants.js';
export type { ConfiguredIntegrationsChangeEvent } from './authentication/configuredIntegrationService.js';

// Authentication contract — what `IntegrationServiceHooks.createAuthenticationProvider`
// implementers return. Consumers can plug in any auth strategy (manual token,
// OAuth, host-managed) by returning an object implementing this interface from
// the hook.
export type {
	IntegrationAuthenticationProvider,
	IntegrationAuthenticationProviderDescriptor,
	IntegrationAuthenticationSessionDescriptor,
} from './authentication/integrationAuthenticationProvider.js';
export type {
	AuthenticationSessionLike,
	CloudIntegrationAuthType,
	CloudIntegrationConnection,
	CloudIntegrationType,
	ConfiguredIntegrationDescriptor,
	ProviderAuthenticationSession,
} from './authentication/models.js';
// Provider-id mapping helpers for consumers bridging their own provider ids to `IntegrationIds`
// (e.g. mapping multi-account connections from `getConfigured` back to a provider) and vice versa.
export { toCloudIntegrationType, toIntegrationId } from './authentication/models.js';
// Domain normalization is part of connection selection and repository resolution; consumers should use the
// same implementation rather than importing an internal utility subpath or maintaining a divergent copy.
export { areDomainsOnSameHost, hostFromDomain } from './utils/domain.utils.js';

// Convenience: wrap a static access token (env var, CLI flag, secret manager)
// as an `IntegrationAuthenticationProvider`. For OAuth/refresh flows, implement
// the interface directly — this helper is for non-interactive consumers only.
export {
	createManualTokenAuthProvider,
	type ManualTokenAuthProviderOptions,
} from './authentication/manualTokenProvider.js';

export {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
	isIntegrationId,
	isSupportedCloudIntegrationId,
} from './constants.js';

// Neutral pagination + warning result types the Kepler ProviderBackend adapter maps to its own DTOs.
// These carry no `@gitkraken/provider-apis` types, so consumers depend only on `@gitkraken/core-gitlens`.
export type {
	ConnectionStateChangeEvent,
	ProviderBroadenResult,
	ProviderPagedResult,
	ProviderPageInfo,
	ProviderPullRequestSearchResult,
	ProviderResult,
	ProviderSweepResult,
	ProviderSweepTargetRef,
	ProviderWarning,
	ProviderWarningCause,
	ProviderWarningCauseReason,
	ProviderWarningKind,
	ProviderWarningOmission,
	ProviderWarningOmissionKind,
	ProviderWarningOmissionRecovery,
	ProviderWarningOmissionScope,
	ProviderWarningScope,
	ProviderWarningSelector,
	ProviderWarningUnreadableItems,
	ProviderLinearProjectShape,
	ProviderOrganization,
	ProviderRepositoryShape,
	RepositoryIdentity,
	RepositoryResolution,
	RepositoryResolutionStatus,
	ResolveRepositoryResult,
} from './results.js';
// Runtime enums — re-exported as values (not `export type`) so consumers can read their members.
export { IssueFilter, PullRequestFilter } from './providerFilters.js';
// The filtered issue search's criteria model and the capability table that says which of it a provider honors.
// String unions and plain interfaces, so a consumer builds criteria without importing an internal subpath.
export type { IssueSearchCapabilities, IssueSearchCriteria, IssueSearchRelationship } from './providerFilters.js';
// Account-wide pull-request search criteria and the per-provider capability table.
export type { PullRequestSearchCapabilities, PullRequestSearchCriteria } from './providerFilters.js';
// The count-only issue and pull-request probes' input and result shapes.
export type { IssueCountResult, IssueCountScope, PullRequestCountResult, PullRequestCountScope } from './results.js';
export type { IssueBatchResult, IssueBatchTarget } from './results.js';
export type { PullRequestBatchResult, PullRequestBatchTarget } from './results.js';
export type { IssueEtagInclude, PullRequestEtagInclude } from './reads/etag.js';
export type { PullRequestBranchResult, PullRequestBranchTarget } from './results.js';
export type { PullRequestCheckLogResult, PullRequestCheckLogTarget } from './results.js';
export type { PullRequestActivityResult, PullRequestActivityTarget } from './results.js';
export type {
	PullRequestActivityAuthor,
	PullRequestActivityComment,
	PullRequestActivityItem,
	PullRequestActivityReview,
	PullRequestActivityReviewComment,
} from '@gitlens/git/models/pullRequestActivity.js';
export type { PullRequestForCommitResult } from './results.js';
// The current-account read's result, and the account shape every identity-bearing read already returns.
export type { CurrentAccountResult } from './results.js';
export type { Account } from '@gitlens/git/models/author.js';
// Cross-provider PR/issue state filters (string unions in the git models).
export type { PullRequestStateFilter } from '@gitlens/git/models/pullRequest.js';
export type { IssueStateFilter } from '@gitlens/git/models/issue.js';
// Which read produced a row, and which of its fields that read fetched.
export type { PullRequestProjection } from '@gitlens/git/models/pullRequest.js';
export type { IssueProjection } from '@gitlens/git/models/issue.js';
export type { FieldPresence, IssueFieldGroup, PullRequestFieldGroup } from './fieldPresence.js';
export { getIssueFieldPresence, getPullRequestFieldPresence } from './fieldPresence.js';

// Interface-only views of the integrations the manager hands out (`get`, `getIntegrationsForAccountWideRead`), named
// after the internal classes they view, and the types their members take and return. The classes stay internal; see
// `models/publicIntegration.ts`.
export type {
	GitHostIntegration,
	Integration,
	IntegrationById,
	IntegrationCacheDescriptor,
	IntegrationConnectedKey,
	IntegrationCredential,
	IntegrationResult,
	IntegrationType,
	IssuesIntegration,
	MyPullRequestsForReposOptions,
	SearchMyPullRequestsOptions,
	SearchPullRequestsOptions,
} from './models/publicIntegration.js';
// Guards over the views. `isIntegration` replaces an `instanceof` check against the internal base class.
export { isGitHostIntegration, isIntegration, isIssuesIntegration } from './models/publicIntegration.js';
export {
	convertRemoteProviderIdToIntegrationId,
	getIntegrationConnectedKey,
	getIntegrationIdForRemote,
	isCloudGitSelfManagedHostIntegrationId,
	isGitCloudHostIntegrationId,
	isGitSelfManagedHostIntegrationId,
	isIssuesHostIntegrationId,
	isSelfManagedHostIntegrationId,
} from './utils/integration.utils.js';
export { getSingleConfiguredDomain } from './utils/domain.utils.js';
export { getAzureRepositoryIdentity } from './providers/azure/azure.utils.js';
export { isAzureProviderId } from './providers/providerErrors.js';
export { LookupBackedOffError } from './errors.js';

// Provider metadata (names, domains, icons, capabilities) and the per-provider feature checks built on it.
export type { ProviderMetadata } from './providers/metadata.js';
export { providersMetadata, supportsCodeSuggest } from './providers/metadata.js';

// Token fingerprints, for logging and error reporting without the token itself.
export type { TokenInfo } from './authentication/models.js';
export { toTokenInfo, toTokenWithInfo } from './authentication/models.js';

// Entity identifiers: the neutral codec Launchpad (pins/snoozes), drafts and branch-issue associations key by.
export type {
	EntityIdentifier,
	EntityIdentifierFields,
	EntityIdentifierInput,
	GitConfigEntityIdentifier,
	PullRequestEntityIdentifierInput,
} from './providers/utils.js';
// Runtime consts (and their same-named value unions) for building identifiers without string literals.
export {
	EntityIdentifierProviderType,
	EntityType,
	EntityVersion,
	decodeEntityIdentifier,
	decodeEntityIdentifiersFromGitConfig,
	encodeEntityIdentifier,
	encodeIssueOrPullRequestForGitConfig,
	getEntityIdentifierInput,
	getIssueFromGitConfigEntityIdentifier,
	getIssueOwner,
	getProviderIdFromEntityIdentifier,
} from './providers/utils.js';

export { isMaybeGitLabPullRequestUrl, splitOwnerAndRepo } from './providers/gitlab/gitlab.utils.js';

// Actionable pull requests: Launchpad's categorization, over neutral copies of the provider-apis shapes it reads.
export type {
	ActionablePullRequest,
	ActionablePullRequestAccount,
	ActionablePullRequestCategory,
	ActionablePullRequestEnrichedItem,
	ActionablePullRequestEnrichedItems,
	ActionablePullRequestFields,
	ActionablePullRequestInput,
} from './models/actionablePullRequest.js';
export {
	ActionablePullRequestBuildStatusState,
	ActionablePullRequestReviewState,
} from './models/actionablePullRequest.js';
export { getActionablePullRequests, toActionablePullRequestInput } from './providers/actionablePullRequests.js';
