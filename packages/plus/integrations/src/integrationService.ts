import type { GitHubIssueClonePrefillResult } from '@gitkraken/provider-apis/providers';
import type { GitHubApi } from '@gitlens/git-github/api/github.js';
import type { GitHubIssueTemplatesResult } from '@gitlens/git-github/api/issueTemplates.js';
import { isGitHubIssueRepository } from '@gitlens/git-github/api/issueWrites.js';
import type { IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import type {
	PullRequestReviewRequestOptionsResult,
	PullRequestReviewRequestsResult,
	PullRequestReviewRequestWriteResult,
} from '@gitlens/git-github/api/pullRequestReviewRequests.js';
import type {
	PullRequestDiffResult,
	PullRequestReviewsResult,
	PullRequestReviewWriteResult,
} from '@gitlens/git-github/api/pullRequestReviews.js';
import type {
	PullRequestCreateCapabilityResult,
	PullRequestWriteResult,
	PullRequestWriteTargetResult,
} from '@gitlens/git-github/api/pullRequestWrites.js';
import type { Account } from '@gitlens/git/models/author.js';
import type { RefSet } from '@gitlens/git/models/autolink.js';
import type { IssueSearchCriteria, IssueShape, IssueStateFilter } from '@gitlens/git/models/issue.js';
import type {
	PullRequest,
	PullRequestSearchCriteria,
	PullRequestShape,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProviderId } from '@gitlens/git/models/remoteProvider.js';
import type { ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { CancellationError, raceWithTimeout } from '@gitlens/utils/cancellation.js';
import { gate } from '@gitlens/utils/decorators/gate.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import { fromDisposables } from '@gitlens/utils/disposable.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import { filterMap, flatten } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { mapSettledBounded } from '@gitlens/utils/promise.js';
import type { CloudIntegrationSync } from './authentication/cloudIntegrationObservations.js';
import { CloudIntegrationService } from './authentication/cloudIntegrationService.js';
import type { ConfiguredIntegrationsChangeEvent } from './authentication/configuredIntegrationService.js';
import { ConfiguredIntegrationService } from './authentication/configuredIntegrationService.js';
import { IntegrationAuthenticationService } from './authentication/integrationAuthenticationService.js';
import type {
	CloudIntegrationConnection,
	ConfiguredIntegrationDescriptor,
	ConnectionResource,
	ProviderAuthenticationSession,
	SessionPublication,
} from './authentication/models.js';
import {
	getSupportedCloudIntegrationIds,
	isSupportedCloudIntegrationId,
	toIntegrationId,
} from './authentication/models.js';
import type {
	CloudGitSelfManagedHostIntegrationIds,
	IntegrationIds,
	SupportedCloudIntegrationIds,
} from './constants.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
} from './constants.js';
import type {
	AuthenticationSessionsChangeEvent,
	IntegrationServiceContext,
	IntegrationsRemoteConfig,
} from './context.js';
import { toError } from './errors.js';
import type {
	ClosedPullRequestSweepOptions,
	GetAutolinkReferencesOptions,
	GitHubIssueClonePrefillOptions,
	GitHubIssueTemplatesOptions,
	IntegrationManager,
	IssueDeleteOptions,
	IssueWriteOptions,
	IssueWriteTargetOptions,
	IssueWriteTargetResult,
	ListLinearProjectsOptions,
	ListOrgsOptions,
	ListProjectsOptions,
	ProviderBroadenOrg,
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
import type {
	AsanaTaskCreateOptions,
	AsanaTaskCreateOptionsResult,
	AsanaTaskDeleteOptions,
	AsanaTaskDeleteResult,
	AsanaTaskWriteAccountResult,
	AsanaTaskWriteFailure,
	AsanaTaskWriteOptions,
	AsanaTaskWriteOptionsResult,
	AsanaTaskWriteResult,
	AsanaTaskWriteScope,
	AsanaTaskWriteTargetOptions,
} from './models/asanaTaskWrites.js';
import type {
	AzurePullRequestCreateCapabilityOptions,
	AzurePullRequestCreateCapabilityResult,
	AzurePullRequestWriteFailure,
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
	BitbucketPullRequestWriteFailure,
	BitbucketPullRequestWriteOptions,
	BitbucketPullRequestWriteReleaseOptions,
	BitbucketPullRequestWriteReleaseResult,
	BitbucketPullRequestWriteResult,
	BitbucketPullRequestWriteTargetOptions,
	BitbucketPullRequestWriteTargetResult,
} from './models/bitbucketPullRequestWrites.js';
import type {
	BitbucketServerPullRequestCreateCapabilityResult,
	BitbucketServerPullRequestWriteFailure,
	BitbucketServerPullRequestWriteOptions,
	BitbucketServerPullRequestWriteResult,
	BitbucketServerPullRequestWriteScope,
	BitbucketServerPullRequestWriteTargetOptions,
	BitbucketServerPullRequestWriteTargetResult,
} from './models/bitbucketServerPullRequestWrites.js';
import type { GitHostIntegration } from './models/gitHostIntegration.js';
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
	GitLabIssueWriteFailure,
	GitLabIssueWriteOptions,
	GitLabIssueWriteOptionsResult,
	GitLabIssueWriteResult,
	GitLabIssueWriteScope,
	GitLabIssueWriteTargetOptions,
	GitLabIssueWriteTargetResult,
} from './models/gitlabIssueWrites.js';
import { gitLabIssueWriteBaseUrl, isGitLabDecimalId } from './models/gitlabIssueWrites.js';
import type {
	GitLabMergeRequestCreateOptions,
	GitLabMergeRequestCreateOptionsResult,
	GitLabMergeRequestDeleteOptions,
	GitLabMergeRequestWriteAddress,
	GitLabMergeRequestWriteOptions,
	GitLabMergeRequestWriteOptionsResult,
	GitLabMergeRequestWriteResult,
	GitLabMergeRequestWriteScope,
	GitLabMergeRequestWriteTargetOptions,
	GitLabMergeRequestWriteTargetResult,
} from './models/gitlabMergeRequestWrites.js';
import type { Integration, IntegrationBase, IntegrationById } from './models/integration.js';
import type {
	CaptureRelationshipCurrency,
	ClosingReferencesOptions,
	ClosingReferencesResult,
	ClosingReferenceWriteOptions,
	ClosingReferenceWriteResult,
	GitHubCommentConnection,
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
	IssueRelationshipConnection,
	IssueRelationshipFailure,
	IssueRelationshipReceipt,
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
	IssueTransferFailure,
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
import type { IssuesIntegration } from './models/issuesIntegration.js';
import type {
	IssueTrackerCreateOptions,
	IssueTrackerCreateOptionsResult,
	IssueTrackerDeleteOptions,
	IssueTrackerIssueWriteOptions,
	IssueTrackerIssueWriteOptionsResult,
	IssueTrackerWriteConnection,
	IssueTrackerWriteFailure,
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
	LinearIssueWriteScope,
	LinearIssueWriteTargetOptions,
} from './models/linearIssueWrites.js';
import type { IntegrationKey, IntegrationResult, SearchMyPullRequestsOptions } from './models/publicIntegration.js';
import type {
	TrelloCardCreateOptions,
	TrelloCardCreateOptionsResult,
	TrelloCardDeleteOptions,
	TrelloCardDeleteResult,
	TrelloCardWriteFailure,
	TrelloCardWriteOptions,
	TrelloCardWriteOptionsResult,
	TrelloCardWriteResult,
	TrelloCardWriteScope,
	TrelloCardWriteTargetOptions,
} from './models/trelloCardWrites.js';
import type {
	AzureServerWorkItemWriteScope,
	WorkItemAddress,
	WorkItemCreateOptions,
	WorkItemCreateOptionsResult,
	WorkItemDeleteOptions,
	WorkItemDeleteResult,
	WorkItemWriteOptions,
	WorkItemWriteOptionsResult,
	WorkItemWriteResult,
	WorkItemWriteScope,
	WorkItemWriteTargetOptions,
	WorkItemWriteTargetResult,
} from './models/workItemWrites.js';
import type { SupportedFilters } from './providerFilters.js';
import type { ApiClients } from './providers/apiClients.js';
import { createApiClients } from './providers/apiClients.js';
import type { AsanaIntegration } from './providers/asana.js';
import type { AsanaTaskWriter, isAsanaTaskWriteScope } from './providers/asanaTaskWrites.js';
import type { AsanaTaskWriteConnection, toAsanaTaskWriteFailure } from './providers/asanaTaskWriteTransport.js';
import type { AzureDevOpsIntegration } from './providers/azureDevOps.js';
import type { AzureDevOpsServerIntegration } from './providers/azureDevOpsServer.js';
import { toAzurePullRequestWriteFailure } from './providers/azurePullRequestWriteErrors.js';
import type { AzurePullRequestWriter } from './providers/azurePullRequestWrites.js';
import { isAzurePullRequestScope, isAzurePullRequestWrite } from './providers/azurePullRequestWrites.js';
import { isWorkItemWriteScope, toWorkItemWriteFailure } from './providers/azureWorkItemWriteErrors.js';
import type { AzureWorkItemWriter } from './providers/azureWorkItemWrites.js';
import type { BitbucketServerIntegration } from './providers/bitbucket-server.js';
import type { BitbucketIntegration } from './providers/bitbucket.js';
import { toBitbucketPullRequestWriteFailure } from './providers/bitbucketPullRequestWriteErrors.js';
import type { BitbucketPullRequestWriter } from './providers/bitbucketPullRequestWrites.js';
import {
	isBitbucketPullRequestMergeStatusRead,
	isBitbucketPullRequestScope,
	isBitbucketPullRequestWrite,
	isBitbucketPullRequestWriteRelease,
} from './providers/bitbucketPullRequestWrites.js';
import { toBitbucketServerPullRequestWriteFailure } from './providers/bitbucketServerPullRequestWriteErrors.js';
import type { BitbucketServerPullRequestWriter } from './providers/bitbucketServerPullRequestWrites.js';
import {
	isBitbucketServerPullRequestScope,
	isBitbucketServerPullRequestWrite,
} from './providers/bitbucketServerPullRequestWrites.js';
import type { GitHubEnterpriseIntegration, GitHubIntegration, GitHubMetadataSession } from './providers/github.js';
import {
	invalidIssueArtifactPrepare,
	invalidIssueArtifactRead,
	invalidIssueArtifactsRead,
	invalidIssueArtifactWrite,
} from './providers/github/issueArtifacts.js';
import {
	isIssueCommentModerationPrepare,
	isIssueCommentModerationRead,
	isIssueCommentModerationWrite,
} from './providers/github/issueCommentModeration.js';
import {
	invalidIssueCommentPrepare,
	invalidIssueCommentRead,
	invalidIssueCommentWrite,
} from './providers/github/issueComments.js';
import {
	isIssueConversationPrepare,
	isIssueConversationRead,
	isIssueConversationWrite,
} from './providers/github/issueConversation.js';
import { cloneIssueInput, isIssueActivityPage, isIssuePage, isIssuePin } from './providers/github/issueInput.js';
import {
	isIssueNotificationChange,
	isIssueNotificationsPage,
	isPullRequestNotification,
} from './providers/github/issueNotifications.js';
import {
	isIssueReactionPrepare,
	isIssueReactionsRead,
	isIssueReactionWrite,
} from './providers/github/issueReactions.js';
import {
	isIssueSubscriptionPrepare,
	isIssueSubscriptionRead,
	isIssueSubscriptionWrite,
} from './providers/github/issueSubscription.js';
import { isIssueTransferPrepare, isIssueTransferRead, isIssueTransferWrite } from './providers/github/issueTransfer.js';
import {
	invalidPullRequestCommentPrepare,
	invalidPullRequestCommentRead,
	invalidPullRequestCommentWrite,
	isPullRequestCommentsPage,
	isPullRequestConversationPrepare,
	isPullRequestConversationRead,
	isPullRequestConversationWrite,
	isPullRequestReactionPrepare,
	isPullRequestReactionsRead,
	isPullRequestReactionWrite,
} from './providers/github/pullRequestConversation.js';
import { resolveMetadata, writeMetadata } from './providers/github/pullRequestMetadata.js';
import type { GitLabIntegration, GitLabSelfHostedIntegration } from './providers/gitlab.js';
import type { GitLabIssueWriter } from './providers/gitlab/issueWrites.js';
import type { GitLabMergeRequestWriter } from './providers/gitlab/mergeRequestWrites.js';
import { gitLabWriteFailure, toGitLabPreflightFailure } from './providers/gitlab/writeErrors.js';
import type { GitLabWriteTransport } from './providers/gitlab/writeTransport.js';
import type { JiraServerIntegration } from './providers/jira-server.js';
import { toJiraIssueWriteFailure } from './providers/jiraIssueWriteErrors.js';
import type { JiraIssueWriter } from './providers/jiraIssueWrites.js';
import { isJiraWriteIdentifier } from './providers/jiraIssueWrites.js';
import type { LinearIntegration } from './providers/linear.js';
import type { isLinearIssueWriteScope, LinearIssueWriter } from './providers/linearIssueWrites.js';
import type { LinearIssueWriteConnection, toLinearIssueWriteFailure } from './providers/linearIssueWriteTransport.js';
import { providersMetadata } from './providers/metadata.js';
import type {
	IssueFilter,
	IssueSorting,
	ProviderOrganization,
	ProviderReposInput,
	ProviderRepositoryShape,
	PullRequestFilter,
} from './providers/models.js';
import type { ProvidersApi } from './providers/providersApi.js';
import type { TrelloIntegration } from './providers/trello.js';
import type { isTrelloCardWriteScope, TrelloCardWriter } from './providers/trelloCardWrites.js';
import type { toTrelloCardWriteFailure, TrelloCardWriteConnection } from './providers/trelloCardWriteTransport.js';
import { providerFanOutConcurrency } from './providers/utils/providerPaging.js';
import { getAutolinkReferences } from './reads/autolinks.js';
import { broadenIssues } from './reads/broaden.js';
import type { RepositoryResolutionContext } from './reads/context.js';
import { countIssues, countPullRequests } from './reads/counts.js';
import { getCurrentAccount } from './reads/currentAccount.js';
import type { IssueEtagInclude, PullRequestEtagInclude } from './reads/etag.js';
import { getSupportedFilters } from './reads/filters.js';
import { listLinearProjects, listOrgs, listProjects, listRepos } from './reads/hierarchy.js';
import { getIssuesBatch } from './reads/issueBatch.js';
import { listIssuesPage } from './reads/issues.js';
import { listIssueTrackerIssuesPage } from './reads/issueTracker.js';
import { getPullRequestActivity } from './reads/pullRequestActivity.js';
import { getPullRequestsBatch } from './reads/pullRequestBatch.js';
import { getPullRequestsForBranches } from './reads/pullRequestBranches.js';
import { getPullRequestCheckLogs } from './reads/pullRequestCheckLogs.js';
import { listPullRequestsPage } from './reads/pullRequests.js';
import { getPullRequestsForCommits } from './reads/pullRequestsForCommits.js';
import { resolveRepository } from './reads/resolveRepository.js';
import { searchIssuesPage } from './reads/searchIssues.js';
import { searchPullRequestsPage } from './reads/searchPullRequests.js';
import { sweepClosedPullRequests, sweepPullRequests } from './reads/sweeps.js';
import { noConnectionWarning } from './reads/warnings.js';
import type {
	ConnectionStateChangeEvent,
	CurrentAccountResult,
	IssueBatchResult,
	IssueBatchTarget,
	IssueCountResult,
	IssueCountScope,
	ProviderBroadenResult,
	ProviderLinearProjectShape,
	ProviderPagedResult,
	ProviderPullRequestSearchResult,
	ProviderResult,
	ProviderSweepResult,
	ProviderWarning,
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
import {
	areDomainsOnSameHost,
	baseUrlFromDomain,
	getRemoteHostMatcher,
	hostFromDomain,
	matchesInstallationOrigin,
	sameConfiguredBaseUrl,
} from './utils/domain.utils.js';
import {
	convertRemoteProviderIdToIntegrationId,
	getGitHubEnterpriseWriteOrigin,
	getIntegrationIdForRemote,
	getSelfManagedBaseUrl,
	isCloudSelfManagedHostIntegrationId,
	isGitCloudHostIntegrationId,
	isGitSelfManagedHostIntegrationId,
	isNonExpiringZeroTokenIntegrationId,
	isSelfManagedHostIntegrationId,
	remoteProviderTypeForConfig,
	remoteProviderTypeForIntegration,
} from './utils/integration.utils.js';

/** @internal Event emitted when an integration connection state changes  */
export interface IntegrationConnectionChangeEvent extends ConnectionStateChangeEvent {
	integration: IntegrationBase;
}

const maxSmallIntegerV8 = 2 ** 30 - 1; // Max number that can be stored in V8's smis (small integers)
const resourceLookupTimeoutMs = 10 * 1000;

type IntegrationWriterFactories = {
	asanaTask: {
		create: (connection: AsanaTaskWriteConnection) => AsanaTaskWriter;
		validateScope: typeof isAsanaTaskWriteScope;
		toFailure: typeof toAsanaTaskWriteFailure;
	};
	gitLabIssue: (transport: GitLabWriteTransport) => GitLabIssueWriter;
	gitLabMergeRequest: (transport: GitLabWriteTransport) => GitLabMergeRequestWriter;
	linearIssue: {
		create: (connection: LinearIssueWriteConnection) => LinearIssueWriter;
		validateScope: typeof isLinearIssueWriteScope;
		toFailure: typeof toLinearIssueWriteFailure;
	};
	trelloCard: {
		create: (connection: TrelloCardWriteConnection) => TrelloCardWriter;
		validateScope: typeof isTrelloCardWriteScope;
		toFailure: typeof toTrelloCardWriteFailure;
	};
};

// SEE: GitHub settles a transfer asynchronously (about 20 s observed) and accepts a repeat meanwhile, leaving an
// orphan copy; see packages/core/docs/integrations.md "GitHub.com issue transfers".
const transferGuardMs = 10 * 60 * 1000;
type TransferHold = {
	connectionId: string;
	proof: string;
	login: string;
	issue: IssueRelationshipReceipt | undefined;
	verified: boolean;
	at: number;
};

export class IntegrationService implements Disposable, IntegrationManager, RepositoryResolutionContext {
	get onDidChange(): Event<ConfiguredIntegrationsChangeEvent> {
		return this.configuredIntegrationService.onDidChange;
	}

	private readonly _onDidChangeConnectionState = new Emitter<ConnectionStateChangeEvent>();
	get onDidChangeConnectionState(): Event<ConnectionStateChangeEvent> {
		return this._onDidChangeConnectionState.event;
	}

	private readonly _connectedCache = new Set<string>();
	private readonly _disposable: Disposable;
	private _integrations = new Map<IntegrationKey, Integration>();
	private readonly _onDidChangeIntegrationConnection = new Emitter<IntegrationConnectionChangeEvent>();
	private readonly _apiDisposables: Disposable[] = [];
	private _apis: ApiClients | undefined;
	private _disposed = false;

	/** The package-built, memoized per-provider API clients (was injected via the now-removed `ctx.apis`). */
	get apis(): ApiClients {
		return (this._apis ??= createApiClients(this.ctx, this._apiDisposables));
	}

	/** The shared `GitHubApi` instance — also consumed by the host's GitHub git provider (one instance). */
	get github(): Promise<GitHubApi | undefined> {
		return this.apis.github;
	}

	constructor(
		private readonly authenticationService: IntegrationAuthenticationService,
		private readonly configuredIntegrationService: ConfiguredIntegrationService,
		private readonly ctx: IntegrationServiceContext,
		private readonly writers?: IntegrationWriterFactories,
	) {
		this._disposable = fromDisposables(
			configuredIntegrationService.onWillChangeSession(({ integrationId, session, previousDomain }) => {
				this.onSessionPublishing(integrationId, { session: session }, [session.domain, previousDomain]);
			}),
			configuredIntegrationService.onWillRemoveSessions(({ integrationId, connectionId, cloud, domain }) => {
				for (const integration of this._integrations.values()) {
					if (integration.id !== integrationId) continue;
					if (
						domain != null &&
						isSelfManagedHostIntegrationId(integrationId) &&
						!areDomainsOnSameHost(integration.domain, domain)
					) {
						continue;
					}

					integration.onSessionsRemoving(connectionId, cloud);
				}
			}),
			configuredIntegrationService.onCloudLogout(departing => {
				this.cloudSyncQueue = Promise.resolve();
				for (const connection of departing) {
					this.getCachedForDomain(connection.integrationId, connection.domain)?.onCloudConnectionRetired(
						connection.id,
						connection.retained,
					);
				}
			}),
			ctx.config.onDidChange(e => {
				if (e.remotes) {
					this._ignoreSSLErrors.clear();
				}
			}),
			ctx.account.onDidChangeSessions(this.onAuthenticationSessionsChanged, this),
			ctx.account.onDidCheckIn(this.onUserCheckedIn, this),
			ctx.account.onDidChange(this.onSubscriptionChanged, this),
			this._onDidChangeIntegrationConnection.event(this.onIntegrationConnectionChanged, this),
		);
	}

	dispose(): void {
		if (this._disposed) return;

		this._disposed = true;
		this._integrations.forEach(i => i.dispose());
		this._integrations.clear();
		this.transferredIssues.clear();
		this._disposable?.dispose();
		// The facade (`createIntegrationManager`) hands us sole ownership of these, so disposing the manager
		// must tear them down too — otherwise cached auth providers (+ their host session listeners) and the
		// configured-integrations emitter outlive the manager.
		this.authenticationService.dispose();
		this.configuredIntegrationService.dispose();
		this._onDidChangeConnectionState.dispose();
		this._onDidChangeIntegrationConnection.dispose();
		this._apiDisposables.forEach(d => d.dispose());
	}

	@debug()
	async connectCloudIntegrations(
		options?: { integrationIds: SupportedCloudIntegrationIds[]; skipIfConnected?: boolean; skipPreSync?: boolean },
		source?: Source,
	): Promise<boolean> {
		const scope = getScopedLogger();
		const integrationIds = options?.integrationIds;
		this.ctx.hooks?.connection?.onStarted?.({ integrationIds: integrationIds }, source);

		const connectedIntegrations = new Set<string>();
		if (integrationIds?.length) {
			if (options?.skipIfConnected && !options?.skipPreSync) {
				await this.syncCloudIntegrations(true);
			}

			for (const integrationId of integrationIds) {
				try {
					const integration = await this.get(integrationId);
					if (integration == null) continue;

					if (integration.maybeConnected ?? (await integration.isConnected())) {
						connectedIntegrations.add(integrationId);
					}
				} catch (ex) {
					scope?.warn(
						`Failed to get integration ${integrationId} by its ID. Consider it as not-connected and ignore. Error message: ${ex.message}`,
						scope,
					);
				}
			}

			if (options?.skipIfConnected && connectedIntegrations.size === integrationIds.length) {
				return true;
			}
		}

		// The host owns the GK-Dev connect round-trip end-to-end (URL/query, exchange-token-vs-redirect,
		// open, await its OAuth callback, sign-in + redeem). The package only orchestrates state/sync/hooks.
		if (!(await this.ctx.account.connect({ integrationIds: integrationIds, source: source }))) {
			return false;
		}

		const connected = await this.syncCloudIntegrations(true);
		this.ctx.hooks?.connection?.onCompleted?.(
			{
				integrationIds: integrationIds,
				connectedIntegrationIds: connected != null ? [...connected.values()] : undefined,
			},
			source,
		);

		if (integrationIds != null) {
			for (const integrationId of integrationIds) {
				const integration = await this.get(integrationId);
				if (integration == null) continue;

				const connected = integration.maybeConnected ?? (await integration.isConnected());
				if (connected && !connectedIntegrations.has(integrationId)) {
					return true;
				}
			}

			return false;
		}

		return true;
	}

	/**
	 * Starts the cloud connect flow without skipping an already-connected provider, allowing the host/GK Dev
	 * flow to add another account for that provider instead of treating the existing primary as sufficient.
	 * Returns whether a new connection was actually added (measured by a new cloud connection id appearing),
	 * since {@link connectCloudIntegrations} only reports provider-level success and can't detect a newly added
	 * secondary for an already-connected provider.
	 */
	async connectSecondary(id: SupportedCloudIntegrationIds, source?: Source): Promise<boolean> {
		const before = new Set(this.getConfigured(id, { cloud: true }).map(c => c.id));
		await this.connectCloudIntegrations({ integrationIds: [id], skipIfConnected: false }, source);
		return this.getConfigured(id, { cloud: true }).some(c => !before.has(c.id));
	}

	get(id: GitCloudHostIntegrationId.AzureDevOps): Promise<AzureDevOpsIntegration>;
	get(id: GitCloudHostIntegrationId.Bitbucket): Promise<BitbucketIntegration>;
	get(id: GitCloudHostIntegrationId.GitHub): Promise<GitHubIntegration>;
	get(
		id: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
		domain: string,
	): Promise<GitHubEnterpriseIntegration>;
	get(id: GitCloudHostIntegrationId): Promise<GitHostIntegration>;
	get(id: IssuesCloudHostIntegrationId): Promise<IssuesIntegration>;
	get(
		id: GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds,
		domain?: string,
	): Promise<GitHostIntegration | undefined>;
	get(id: GitSelfManagedHostIntegrationId, domain: string): Promise<GitHostIntegration | undefined>;
	get<T extends IntegrationIds>(id: T, domain?: string): Promise<IntegrationById<T> | undefined>;
	async get(id: IntegrationIds, domain?: string): Promise<Integration | undefined> {
		// Normalize to a bare host before anything keys off it. Callers pass a self-managed domain in both shapes
		// — a full URL from a stored session/descriptor, a bare host from `hostFromDomain` — and the cache key is
		// `${id}:${domain}`, so the same host arriving in two shapes would build two instances (and two
		// "primaries") for one host.
		if (isSelfManagedHostIntegrationId(id)) {
			domain = hostFromDomain(domain) ?? domain;
		}

		let integration = this.getCached(id, domain);
		if (integration == null) {
			switch (id) {
				case GitCloudHostIntegrationId.GitHub: {
					const { GitHubIntegration } = await import(
						/* webpackChunkName: "integrations" */ './providers/github.js'
					);
					if (this._disposed) throw new CancellationError();

					const cached = this.getCached(id);
					if (cached != null) return cached;

					integration = new GitHubIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;
				}

				case GitSelfManagedHostIntegrationId.CloudGitHubEnterprise: {
					if (domain == null) {
						const existing = this.findCachedById(id);
						if (existing != null) return existing;

						const configured = this.getConfigured(id);
						if (!configured.length) return undefined;

						domain = (configured.find(c => c.primary) ?? configured[0]).domain;
						if (domain == null) throw new Error(`Domain is required for '${id}' integration`);
					}

					const { GitHubEnterpriseIntegration } = await import(
						/* webpackChunkName: "integrations" */ './providers/github.js'
					);
					if (this._disposed) throw new CancellationError();

					const cached = this.getCached(id, domain);
					if (cached != null) return cached;

					integration = new GitHubEnterpriseIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
						domain,
					);
					break;
				}

				case GitCloudHostIntegrationId.GitLab:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/gitlab.js')
					).GitLabIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;

				case GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted:
					if (domain == null) {
						integration = this.findCachedById(id);
						// return immediately in order to not to cache it after the "switch" block:
						if (integration != null) return integration;

						const configured = this.getConfigured(GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted);
						if (configured.length) {
							const { domain: configuredDomain } = configured.find(c => c.primary) ?? configured[0];
							if (configuredDomain == null) throw new Error(`Domain is required for '${id}' integration`);

							integration = new (
								await import(/* webpackChunkName: "integrations" */ './providers/gitlab.js')
							).GitLabSelfHostedIntegration(
								this.ctx,
								this.authenticationService,
								this.getProvidersApi.bind(this),
								this._onDidChangeIntegrationConnection,
								configuredDomain,
							);

							// assign domain because it's part of caching key:
							domain = configuredDomain;
							break;
						}

						return undefined;
					}

					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/gitlab.js')
					).GitLabSelfHostedIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
						domain,
					);
					break;

				case GitCloudHostIntegrationId.Bitbucket: {
					const { BitbucketIntegration } = await import(
						/* webpackChunkName: "integrations" */ './providers/bitbucket.js'
					);
					if (this._disposed) throw new CancellationError();

					// KEEP: one instance per manager, since it owns the ledger of unsettled pull request writes.
					const cached = this.getCached(id);
					if (cached != null) return cached;

					integration = new BitbucketIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;
				}

				case GitSelfManagedHostIntegrationId.BitbucketServer:
					if (domain == null) {
						integration = this.findCachedById(id);
						// return immediately in order to not to cache it after the "switch" block:
						if (integration != null) return integration;

						const configured = this.getConfigured(GitSelfManagedHostIntegrationId.BitbucketServer);
						if (configured.length) {
							const { domain: configuredDomain } = configured.find(c => c.primary) ?? configured[0];
							if (configuredDomain == null) throw new Error(`Domain is required for '${id}' integration`);

							integration = new (
								await import(/* webpackChunkName: "integrations" */ './providers/bitbucket-server.js')
							).BitbucketServerIntegration(
								this.ctx,
								this.authenticationService,
								this.getProvidersApi.bind(this),
								this._onDidChangeIntegrationConnection,
								configuredDomain,
							);

							// assign domain because it's part of caching key:
							domain = configuredDomain;
							break;
						}

						return undefined;
					}

					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/bitbucket-server.js')
					).BitbucketServerIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
						domain,
					);
					break;

				case GitCloudHostIntegrationId.AzureDevOps:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/azureDevOps.js')
					).AzureDevOpsIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;

				case GitSelfManagedHostIntegrationId.AzureDevOpsServer:
					if (domain == null) {
						integration = this.findCachedById(id);
						// return immediately in order to not to cache it after the "switch" block:
						if (integration != null) return integration;

						const configured = this.getConfigured(GitSelfManagedHostIntegrationId.AzureDevOpsServer);
						if (configured.length) {
							const { domain: configuredDomain } = configured.find(c => c.primary) ?? configured[0];
							if (configuredDomain == null) throw new Error(`Domain is required for '${id}' integration`);

							integration = new (
								await import(/* webpackChunkName: "integrations" */ './providers/azureDevOpsServer.js')
							).AzureDevOpsServerIntegration(
								this.ctx,
								this.authenticationService,
								this.getProvidersApi.bind(this),
								this._onDidChangeIntegrationConnection,
								configuredDomain,
							);

							// assign domain because it's part of caching key:
							domain = configuredDomain;
							break;
						}

						return undefined;
					}

					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/azureDevOpsServer.js')
					).AzureDevOpsServerIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
						domain,
					);
					break;

				case IssuesCloudHostIntegrationId.Jira:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/jira.js')
					).JiraIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;

				case IssuesSelfManagedHostIntegrationId.JiraServer:
					if (domain == null) {
						integration = this.findCachedById(id);
						// return immediately in order to not to cache it after the "switch" block:
						if (integration != null) return integration;

						const configured = this.getConfigured(IssuesSelfManagedHostIntegrationId.JiraServer);
						if (configured.length) {
							const { domain: configuredDomain } = configured.find(c => c.primary) ?? configured[0];
							if (configuredDomain == null) throw new Error(`Domain is required for '${id}' integration`);

							integration = new (
								await import(/* webpackChunkName: "integrations" */ './providers/jira-server.js')
							).JiraServerIntegration(
								this.ctx,
								this.authenticationService,
								this.getProvidersApi.bind(this),
								this._onDidChangeIntegrationConnection,
								configuredDomain,
							);

							// assign domain because it's part of caching key:
							domain = configuredDomain;
							break;
						}

						return undefined;
					}

					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/jira-server.js')
					).JiraServerIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
						domain,
					);
					break;

				case IssuesCloudHostIntegrationId.Linear:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/linear.js')
					).LinearIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;

				case IssuesCloudHostIntegrationId.Trello:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/trello.js')
					).TrelloIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;

				case IssuesCloudHostIntegrationId.Asana:
					integration = new (
						await import(/* webpackChunkName: "integrations" */ './providers/asana.js')
					).AsanaIntegration(
						this.ctx,
						this.authenticationService,
						this.getProvidersApi.bind(this),
						this._onDidChangeIntegrationConnection,
					);
					break;
				default:
					throw new Error(`Integration with '${String(id)}' is not supported`);
			}

			this._integrations.set(this.getCacheKey(id, domain), integration);
		}

		return integration;
	}

	getConfigured(
		id?: IntegrationIds,
		options?: { cloud?: boolean; domain?: string },
	): ConfiguredIntegrationDescriptor[] {
		return this.configuredIntegrationService.getConfigured(id, options);
	}

	/**
	 * The filters this provider's reads accept — part of the public {@link IntegrationManager} contract, so it
	 * stays a method here even though it needs no instance state; see {@link getSupportedFilters} for the
	 * capability table itself and why a consumer should intersect against it before reading.
	 */
	getSupportedFilters(providerId: IntegrationIds): SupportedFilters {
		return getSupportedFilters(providerId);
	}

	/**
	 * Returns the connected integration for a `GitRemote`, if any.
	 * Internal counterpart to the host's `getRemoteIntegration(remote)` helper.
	 */
	async getByRemote(remote: GitRemote): Promise<GitHostIntegration | undefined> {
		if (remote?.provider == null) return undefined;

		const integrationId = getIntegrationIdForRemote(remote.provider);
		if (integrationId == null) return undefined;

		const integration = await this.get(integrationId, remote.provider?.domain);
		return integration?.type === 'git' ? integration : undefined;
	}

	@debug({
		args: integrationIds => ({ integrationIds: integrationIds?.length ? integrationIds.join(',') : '<undefined>' }),
	})
	async getMyIssues(
		integrationIds?: IntegrationIds[],
		options?: { openRepositoriesOnly?: boolean; cancellation?: AbortSignal },
	): Promise<IntegrationResult<IssueShape[] | undefined>> {
		// Grouped by integration id, then credited to a host below: a self-managed id resolves to one instance per
		// configured host (see `getIntegrationsForAccountWideRead`), and a host must only be asked about the
		// repositories that live on it, since `owner/name` is not unique across two GitHub Enterprise servers.
		const openRemotesByIntegrationId = new Map<IntegrationIds, { remote: GitRemote; repo: ResourceDescriptor }[]>();
		let hasOpenAzureRepository = false;
		if (options?.openRepositoriesOnly) {
			for (const remote of await this.ctx.repositories.getOpenRemotes()) {
				const integrationId = getIntegrationIdForRemote(remote.provider);
				if (integrationId == null) continue;

				if (integrationId === GitCloudHostIntegrationId.AzureDevOps) {
					hasOpenAzureRepository = true;
				}
				if (remote.provider?.owner == null || remote.provider?.repoName == null) continue;

				const repo = {
					key: `${remote.provider.owner}/${remote.provider.repoName}`,
					owner: remote.provider.owner,
					name: remote.provider.repoName,
				};
				const remotes = openRemotesByIntegrationId.get(integrationId);
				if (remotes != null) {
					remotes.push({ remote: remote, repo: repo });
				} else {
					openRemotesByIntegrationId.set(integrationId, [{ remote: remote, repo: repo }]);
				}
			}
		}

		const integrations: Map<Integration, ResourceDescriptor[] | undefined> = new Map();
		for (const integrationId of integrationIds?.length
			? integrationIds
			: [
					...Object.values(GitCloudHostIntegrationId),
					...Object.values(IssuesCloudHostIntegrationId),
					...Object.values(IssuesSelfManagedHostIntegrationId),
					...Object.values(GitSelfManagedHostIntegrationId),
				]) {
			if (
				options?.openRepositoriesOnly &&
				integrationId === GitCloudHostIntegrationId.AzureDevOps &&
				!hasOpenAzureRepository
			) {
				continue;
			}

			const integrationsForId = await this.getIntegrationsForAccountWideRead(integrationId);
			for (const integration of integrationsForId) {
				const openRemotes = this.getOpenRemotesForHost(
					integration,
					integrationsForId,
					openRemotesByIntegrationId.get(integrationId),
				);
				if (
					options?.openRepositoriesOnly &&
					integrationId !== GitCloudHostIntegrationId.AzureDevOps &&
					(isGitCloudHostIntegrationId(integrationId) || isGitSelfManagedHostIntegrationId(integrationId)) &&
					openRemotes == null
				) {
					continue;
				}

				integrations.set(integration, options?.openRepositoriesOnly ? openRemotes : undefined);
			}
		}
		if (integrations.size === 0) return undefined;

		return this.getMyIssuesCore(integrations, options?.cancellation);
	}

	private async getMyIssuesCore(
		integrations: Map<Integration, ResourceDescriptor[] | undefined>,
		cancellation?: AbortSignal,
	): Promise<IntegrationResult<IssueShape[] | undefined>> {
		const start = performance.now();

		// Bounded like every other provider fan-out: a self-managed id contributes one integration per configured
		// host, so the number of concurrent reads is no longer capped by the number of providers.
		const results = await mapSettledBounded([...integrations], providerFanOutConcurrency, ([integration, repos]) =>
			integration.searchMyIssuesResult(repos, cancellation),
		);
		const successfulResults = [
			...flatten(
				filterMap(results, r =>
					r.status === 'fulfilled' && r.value?.value != null ? r.value.value : undefined,
				),
			),
		];
		const errors = [...filterMap(results, r => (r.status === 'rejected' ? toError(r.reason) : r.value?.error))];

		const error =
			errors.length === 0
				? undefined
				: errors.length === 1
					? errors[0]
					: new AggregateError(errors, 'Failed to get some issues');

		return {
			value: successfulResults,
			error: error,
			duration: performance.now() - start,
		};
	}

	async getMyIssuesForRemotes(remote: GitRemote): Promise<IntegrationResult<IssueShape[] | undefined>>;
	async getMyIssuesForRemotes(remotes: GitRemote[]): Promise<IntegrationResult<IssueShape[] | undefined>>;
	@trace({
		args: (remoteOrRemotes: GitRemote | GitRemote[]) => ({
			remoteOrRemotes: Array.isArray(remoteOrRemotes) ? remoteOrRemotes.map(rp => rp.name) : remoteOrRemotes.name,
		}),
	})
	async getMyIssuesForRemotes(
		remoteOrRemotes: GitRemote | GitRemote[],
	): Promise<IntegrationResult<IssueShape[] | undefined>> {
		if (!Array.isArray(remoteOrRemotes)) {
			remoteOrRemotes = [remoteOrRemotes];
		}

		if (!remoteOrRemotes.length) return undefined;
		if (remoteOrRemotes.length === 1) {
			const [remote] = remoteOrRemotes;
			if (remote?.provider == null) return undefined;

			const integration = await this.getByRemote(remote);
			return integration?.searchMyIssuesResult(remote.provider.repoDesc);
		}

		const integrations = new Map<GitHostIntegration, ResourceDescriptor[]>();

		for (const remote of remoteOrRemotes) {
			if (remote?.provider == null) continue;

			const integration = await this.getByRemote(remote);
			if (integration == null) continue;

			let repos = integrations.get(integration);
			if (repos == null) {
				repos = [];
				integrations.set(integration, repos);
			}
			repos.push(remote.provider.repoDesc);
		}

		return this.getMyIssuesCore(integrations);
	}

	@debug({
		args: (integrationIds, connectionId) => ({
			integrationIds: integrationIds?.length ? integrationIds.join(',') : '<undefined>',
			connectionId: connectionId ?? '<primary>',
		}),
	})
	async getMyCurrentAccounts(
		integrationIds: (GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds)[],
		connectionId?: string,
	): Promise<Map<GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds, Account>> {
		const accounts = new Map<GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds, Account>();
		await Promise.allSettled(
			integrationIds.map(async integrationId => {
				const integration = await this.getIntegrationForRead(integrationId, connectionId);
				if (integration == null) return;

				const account = await integration.getCurrentAccount({ connectionId: connectionId });
				if (account) {
					accounts.set(integrationId, account);
				}
			}),
		);
		return accounts;
	}

	@debug({
		args: integrationIds => ({ integrationIds: integrationIds?.length ? integrationIds.join(',') : '<undefined>' }),
	})
	async getMyPullRequests(
		integrationIds?: (GitCloudHostIntegrationId | CloudGitSelfManagedHostIntegrationIds)[],
		cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<IntegrationResult<PullRequest[] | undefined>> {
		const integrations: Map<GitHostIntegration, ResourceDescriptor[] | undefined> = new Map();
		for (const integrationId of integrationIds?.length
			? integrationIds
			: [...Object.values(GitCloudHostIntegrationId), ...Object.values(GitSelfManagedHostIntegrationId)]) {
			for (const integration of await this.getIntegrationsForAccountWideRead(integrationId)) {
				integrations.set(integration, undefined);
			}
		}
		if (integrations.size === 0) return undefined;

		return this.getMyPullRequestsCore(integrations, cancellation, options);
	}

	private async getMyPullRequestsCore(
		integrations: Map<GitHostIntegration, ResourceDescriptor[] | undefined>,
		cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<IntegrationResult<PullRequest[] | undefined>> {
		const start = performance.now();

		const results = await mapSettledBounded([...integrations], providerFanOutConcurrency, ([integration, repos]) =>
			integration.searchMyPullRequests(repos, cancellation, options),
		);
		const successfulResults = [
			...flatten(
				filterMap(results, r =>
					r.status === 'fulfilled' && r.value?.value != null ? r.value.value : undefined,
				),
			),
		];
		const errors = [...filterMap(results, r => (r.status === 'rejected' ? toError(r.reason) : r.value?.error))];

		const error =
			errors.length === 0
				? undefined
				: errors.length === 1
					? errors[0]
					: new AggregateError(errors, 'Failed to get some pull requests');

		return {
			value: successfulResults,
			error: error,
			duration: performance.now() - start,
		};
	}

	async getMyPullRequestsForRemotes(remote: GitRemote): Promise<IntegrationResult<PullRequest[] | undefined>>;
	async getMyPullRequestsForRemotes(remotes: GitRemote[]): Promise<IntegrationResult<PullRequest[] | undefined>>;
	@trace({
		args: (remoteOrRemotes: GitRemote | GitRemote[]) => ({
			remoteOrRemotes: Array.isArray(remoteOrRemotes) ? remoteOrRemotes.map(rp => rp.name) : remoteOrRemotes.name,
		}),
	})
	async getMyPullRequestsForRemotes(
		remoteOrRemotes: GitRemote | GitRemote[],
	): Promise<IntegrationResult<PullRequest[] | undefined>> {
		if (!Array.isArray(remoteOrRemotes)) {
			remoteOrRemotes = [remoteOrRemotes];
		}

		if (!remoteOrRemotes.length) return undefined;
		if (remoteOrRemotes.length === 1) {
			const [remote] = remoteOrRemotes;
			if (remote?.provider == null) return undefined;

			const integration = await this.getByRemote(remote);
			return integration?.searchMyPullRequests(remote.provider.repoDesc);
		}

		const integrations = new Map<GitHostIntegration, ResourceDescriptor[]>();

		for (const remote of remoteOrRemotes) {
			if (remote?.provider == null) continue;

			const integration = await this.getByRemote(remote);
			if (integration == null) continue;

			let repos = integrations.get(integration);
			if (repos == null) {
				repos = [];
				integrations.set(integration, repos);
			}
			repos.push(remote.provider.repoDesc);
		}

		return this.getMyPullRequestsCore(integrations);
	}

	// #region ProviderBackend surface (#5438)
	//
	// Generic discovery (orgs/projects/repos) and page-oriented reads that Kepler's ProviderBackend
	// adapter maps to its own DTOs. All results are neutral (`ProviderResult`/`ProviderPagedResult`) and
	// carry per-provider warnings recovered from the read cores, so a single provider's auth/rate-limit
	// failure degrades to a warning instead of failing the whole call. The reads are repo-scoped (they
	// compose the git-host `*Result` cores); account-scoped fan-out is the adapter's responsibility.

	/** The host's pull request read defaults (`ConfigProvider.getPullRequestReadOptions`), `{}` for a host with none. */
	getPullRequestReadOptions(): { readonly mergeQueue?: boolean } {
		return this.ctx.config.getPullRequestReadOptions?.() ?? {};
	}

	/**
	 * Warnings for an early-returning read where the integration couldn't be resolved. When a specific
	 * `connectionId` or self-managed `domain` was requested, a missing integration means that target is
	 * unavailable — surface a `no-connection` warning + `fetchFailed` so the caller can tell it apart from
	 * a truly empty account. Without an explicit target, it's simply not connected, which stays a silent
	 * empty result.
	 */
	earlyReturnConnectionWarnings(
		id: IntegrationIds,
		connectionId: string | undefined,
		domain?: string,
	): { warnings: ProviderWarning[]; fetchFailed: boolean } {
		const requestedDomain = isSelfManagedHostIntegrationId(id) ? domain : undefined;
		const invalidDomain = this.isEmptyExplicitSelector(domain);
		if (connectionId == null && requestedDomain == null && !invalidDomain) {
			return { warnings: [], fetchFailed: false };
		}

		const resolvedDomain = invalidDomain
			? domain?.trim()
			: this.resolveDomainForRead(id, connectionId, requestedDomain);
		return { warnings: [noConnectionWarning(id, resolvedDomain, connectionId)], fetchFailed: true };
	}

	private isEmptyExplicitSelector(value: string | undefined): boolean {
		return value?.trim().length === 0;
	}

	domainForRead(
		integration: Integration,
		id: IntegrationIds,
		connectionId: string | undefined,
		domain?: string,
	): string | undefined {
		if (!isSelfManagedHostIntegrationId(id)) {
			return connectionId != null ? this.getConfiguredConnectionDomain(id, connectionId) : integration.domain;
		}

		return this.resolveDomainForRead(id, connectionId, domain) ?? integration.domain;
	}

	/**
	 * Resolves the right integration instance for a read. A configured connection domain takes precedence over
	 * an explicit fallback domain; the latter lets external/manual authentication providers address a
	 * self-managed host without persisting `ConfiguredIntegrationService` state.
	 */
	async getIntegrationForRead(
		id: IntegrationIds,
		connectionId: string | undefined,
		domain?: string,
	): Promise<Integration | undefined> {
		// Empty explicit selectors are invalid targets, not an instruction to fall back to the primary
		// connection. Keep this at the common read boundary so every public surface behaves consistently.
		if (this.isEmptyExplicitSelector(connectionId) || this.isEmptyExplicitSelector(domain)) return undefined;

		const resolvedDomain = this.resolveDomainForRead(id, connectionId, domain);
		try {
			return await this.get(id, resolvedDomain);
		} catch {
			return undefined;
		}
	}

	/**
	 * Resolves every integration instance an account-wide read must cover for `id`. A cloud id has one instance;
	 * a self-managed id has one per configured host, so the read fans out over all of them rather than `get(id)`
	 * silently picking whichever host was cached (or flagged primary) first, which dropped every other GitHub
	 * Enterprise server, GitLab instance, Bitbucket Data Center, Azure DevOps Server or Jira Data Center the user
	 * is connected to (#5873).
	 *
	 * Hosts come from every configured connection, local as well as cloud: that is the set `get(id)` already picked
	 * its primary from, and a locally configured host is as much the user's as a cloud-synced one. This is where it
	 * departs from {@link getSupportedCloudIntegrations}, which only walks cloud connections because it exists to
	 * sync them. The two share the per-host resolution and the fallback to whatever instance is already cached when
	 * no host is configured. A lookup that throws counts as "not available", like {@link getIntegrationForRead}.
	 */
	async getIntegrationsForAccountWideRead<T extends IntegrationIds>(id: T): Promise<IntegrationById<T>[]> {
		const hosts = new Set<string>();
		if (isSelfManagedHostIntegrationId(id)) {
			for (const { domain } of this.getConfigured(id)) {
				const host = hostFromDomain(domain) ?? domain;
				if (host) {
					hosts.add(host);
				}
			}
		}

		const targets: (string | undefined)[] = hosts.size !== 0 ? [...hosts] : [undefined];
		const integrations: IntegrationById<T>[] = [];
		for (const host of targets) {
			const integration = await this.get(id, host).catch(() => undefined);
			if (integration != null) {
				integrations.push(integration);
			}
		}
		return integrations;
	}

	async isConnectedForAccountWideRead(id: IntegrationIds, options?: { access?: boolean }): Promise<boolean> {
		const integrations = await this.getIntegrationsForAccountWideRead(id);
		const results = await mapSettledBounded(integrations, providerFanOutConcurrency, async integration => {
			const connected = integration.maybeConnected ?? (await integration.isConnected());
			return connected && (!options?.access || (await integration.access()));
		});
		return results.some(result => result.status === 'fulfilled' && result.value);
	}

	/**
	 * The open repositories to scope `integration`'s read to, out of the remotes open for its integration id.
	 *
	 * With a single host for the id (every cloud id, and a self-managed id with one configured host) every remote
	 * is that host's, as it was before the read fanned out, so a remote addressed through an SSH alias or a custom
	 * domain keeps its repositories scoped. With several hosts a remote belongs to the one configured host it
	 * names, compared the way {@link resolveRepository} compares them: exactly for a web remote, by hostname for an
	 * SSH/git one, whose parsed domain has lost any port. A remote naming no host, or several (two ports on one
	 * machine), is credited to none, like `resolveRepository`'s `host-mismatch`: asking one server about another
	 * server's `owner/name` reads a different repository, or nothing, under the right name.
	 */
	private getOpenRemotesForHost(
		integration: Integration,
		integrationsForId: readonly Integration[],
		remotes: readonly { remote: GitRemote; repo: ResourceDescriptor }[] | undefined,
	): ResourceDescriptor[] | undefined {
		if (!remotes?.length) return undefined;
		if (integrationsForId.length <= 1) return remotes.map(r => r.repo);

		const owned = remotes.filter(r => {
			const hostsMatch = getRemoteHostMatcher(r.remote.scheme);
			const matching = integrationsForId.filter(i => hostsMatch(r.remote.provider?.domain, i.domain));
			return matching.length === 1 && matching[0] === integration;
		});
		return owned.length ? owned.map(r => r.repo) : undefined;
	}

	resolveDomainForRead(
		id: IntegrationIds,
		connectionId: string | undefined,
		domain: string | undefined,
	): string | undefined {
		if (!isSelfManagedHostIntegrationId(id)) return undefined;

		return (
			(connectionId != null ? this.getConfiguredConnectionDomain(id, connectionId) : undefined) ??
			hostFromDomain(domain) ??
			// With no explicit target, pin the primary configured host rather than leaving the domain undefined:
			// `get(id, undefined)` falls back to `findCachedById`, which returns the FIRST entry by Map insertion
			// order. With two hosts of the same provider that makes the instance depend on which host happened to
			// be constructed first, so orgs/repos could come from one host and PRs from another in the same UI.
			this.primaryConfiguredDomain(id)
		);
	}

	/** The primary configured host for a self-managed provider (first configured when none is flagged primary). */
	private primaryConfiguredDomain(id: IntegrationIds): string | undefined {
		const configured = this.getConfigured(id);
		return (configured.find(c => c.primary) ?? configured[0])?.domain;
	}

	/**
	 * Forces a real session refresh before a read when `forceSync` is set, so the read consumes a freshly
	 * exchanged token rather than a possibly-stale cached one. Both paths refresh, by different mechanisms: a
	 * per-connection (`connectionId`) read syncs that specific connection's session directly through the auth
	 * provider (the integration's primary-only sync path would never reach a secondary account), while a
	 * primary read syncs via the integration's own cloud-connection machinery. Either way the integration's cached
	 * discovery (a tracker's project list) is dropped as the sync starts (see `Integration.beginForcedRefresh`; on the
	 * primary path, inside its session transition), so the read sees projects created or deleted since, even when the
	 * sync fails.
	 * Best-effort by default; strict discovery can require refresh success before trusting the resolved identity.
	 */
	async forceRefreshIfRequested(
		integration: Integration,
		forceSync: boolean | undefined,
		connectionId: string | undefined,
		options?: { throwOnFailure?: boolean },
	): Promise<void> {
		if (forceSync !== true) return;

		try {
			if (connectionId != null) {
				// Refresh the specific connection's session directly; the primary-only sync path below would not
				// reach a secondary account. `cloud: true` is required for multi-account backend connections.
				// Refetched rather than deleted first (see `GetSessionOptions.refetch`): a transient failure keeps the
				// stored token, and only a definitive "no token" drops it.
				// This re-sync never reaches `syncCloudConnection`, so the refresh is begun here, ahead of the
				// `await`s that could fail.
				integration.beginForcedRefresh(connectionId);
				const authProvider = await this.authenticationService.get(integration.authProvider.id);
				const descriptor = { ...integration.authProviderDescriptor, connectionId: connectionId, cloud: true };
				const signOutMark = this.configuredIntegrationService.getSignOutMark();
				const session = await authProvider?.getSession(descriptor, { sync: true, refetch: true });
				if (session == null) {
					if (options?.throwOnFailure) throw new Error('No refreshed provider session');

					await authProvider?.deleteSession(descriptor, { signOutMark: signOutMark });
				}
			} else {
				const failure = await integration.syncCloudConnection('connected', true);
				if (failure != null) throw failure;
			}
		} catch (ex) {
			if (options?.throwOnFailure) throw ex;
		}
	}

	/**
	 * Lists the orgs/workspaces/groups (and issue-tracker resources) visible to the user, unified into
	 * {@link ProviderOrganization}. Scoped to `providerId` when given, otherwise fanned out over every
	 * supported provider. `connectionId` only makes sense with a single `providerId`.
	 */
	async listOrgs(options?: ListOrgsOptions): Promise<ProviderResult<ProviderOrganization>> {
		return listOrgs(this, options);
	}

	/**
	 * Lists the projects visible to the user, unified into the {@link ProviderOrganization}
	 * `{ providerId, id, name, org?, url }` shape. Covers issue-tracker providers (Jira/Linear, which expose
	 * projects under their resources) *and* git hosts that have a project tier (Azure DevOps, whose repos are
	 * org + project scoped). Scoped to `providerId` when given, else fanned out over both the supported issue
	 * trackers and Azure DevOps. Providers with no project tier (GitHub, GitLab, Bitbucket) contribute nothing.
	 */
	async listProjects(options?: ListProjectsOptions): Promise<ProviderResult<ProviderOrganization>> {
		return listProjects(this, options);
	}

	async getAutolinkReferences(options: GetAutolinkReferencesOptions): Promise<RefSet | undefined> {
		return getAutolinkReferences(this, options);
	}

	/**
	 * Lists the Linear workspace's Projects (Linear's `Project` entity), apart from the teams {@link listProjects}
	 * returns for Linear. Narrow a Linear issue read to some of them with `listIssueTrackerIssuesPage`'s
	 * `linearProjects`.
	 */
	async listLinearProjects(options?: ListLinearProjectsOptions): Promise<ProviderResult<ProviderLinearProjectShape>> {
		return listLinearProjects(this, options);
	}

	/**
	 * Lists repositories under an org for a git-host provider, one page at a time. Pass `page` (1-based)
	 * to advance; the returned `cursor` is only meaningful for cursor-only hosts.
	 */
	async listRepos(options: {
		providerId: IntegrationIds;
		/**
		 * Org/workspace/group to scope to. Omitted = the account-wide, user-affiliated walk (the org-less
		 * `gk provider repos <provider>` equivalent) for hosts with a native user-repos read (GitHub, GitLab);
		 * hosts without one (Bitbucket, Azure DevOps) report the org-less read as unsupported so the caller
		 * fans out per org instead.
		 */
		org?: string;
		project?: string;
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<ProviderPagedResult<ProviderRepositoryShape>> {
		return listRepos(this, options);
	}

	/**
	 * Reads one page of the user's pull requests for the given git-host provider. With `repos`, reads those
	 * repos' PRs (translating `page` ↔ the provider's opaque cursor) and maps the raw provider PRs to
	 * {@link PullRequestShape}. With no `repos`, reads the current user's PRs account-wide — the
	 * repo-scoped core rejects an empty `repos` input for GitHub/Bitbucket/Azure, so route to the
	 * account-wide `searchMyPullRequests` core instead (which is already user-scoped and returns shapes).
	 */
	async listPullRequestsPage(options: {
		providerId: IntegrationIds;
		repos?: ProviderReposInput;
		states?: PullRequestStateFilter[];
		/**
		 * PR relationship filters (e.g. `[Author, Assignee, ReviewRequested]`). On repo-scoped reads members
		 * combine as provider query constraints (normally an intersection); on account-wide reads they form an
		 * exact OR union. The whole set is validated against the selected path's capability.
		 */
		filters?: PullRequestFilter[];
		/**
		 * Account-wide only: include review-requested PRs when the provider's native "my PRs" query omits them.
		 * This extends the provider-native result; it is not a narrowing filter.
		 */
		includeReviewRequested?: boolean;
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain when no configured connection supplies one. The value must come
		 * from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
		/** See {@link IntegrationManager.listPullRequestsPage}. */
		summary?: boolean;
		/** See {@link IntegrationManager.listPullRequestsPage}. */
		scopeConcurrency?: number;
		/** See {@link IntegrationManager.listPullRequestsPage}. */
		includeRemoteInfo?: boolean;
		/** See {@link IntegrationManager.listPullRequestsPage}. */
		mergeQueue?: boolean;
	}): Promise<ProviderPagedResult<PullRequestShape>> {
		return listPullRequestsPage(this, options);
	}

	/** See {@link IntegrationManager.searchPullRequestsPage}. */
	async searchPullRequestsPage(options: {
		providerId: IntegrationIds;
		repos?: ProviderReposInput;
		org?: string;
		criteria?: PullRequestSearchCriteria;
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		domain?: string;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		summary?: boolean;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		mergeQueue?: boolean;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		cancellation?: AbortSignal;
	}): Promise<ProviderPullRequestSearchResult> {
		return searchPullRequestsPage(this, options);
	}

	async listIssuesPage(options: {
		state?: IssueStateFilter;
		providerId: IntegrationIds;
		repos?: ProviderReposInput;
		/** Narrows the account-wide read to one org/account. Requires a host with a project layer (Azure). */
		org?: string;
		/** Narrows the account-wide read to one project. Requires a host with a project layer (Azure). */
		project?: string;
		/**
		 * Narrows to the requested relationship(s). On the account-wide path this replaces the provider's own
		 * definition of "my issues" (GitHub/GHE: authored ∪ assigned ∪ mentioned; Azure: assigned ∪ authored;
		 * GitLab: assigned-to-me), so `[Assignee]` yields `assignee:@me` everywhere it's expressible. A set the
		 * provider can't express server-side is refused whole (warning + `fetchFailed`), never widened — check
		 * {@link IntegrationService.getSupportedFilters} first to avoid that path.
		 */
		filters?: IssueFilter[];
		/** Broadens the read to every assignee. Contradicts `filters`; passing both is refused. */
		includeAllAssignees?: boolean;
		/**
		 * How to order the page, as `field:direction`. Omitted orders most-recently-updated-first wherever the
		 * provider can express it. Validated against `getSupportedFilters().issueSorts` on the repo-scoped path and
		 * `.issueSortsAccountWide` on the account-wide one, and refused rather than downgraded; a key no normalized
		 * issue carries is additionally refused for a page spanning several repositories/projects, which is a merge.
		 */
		sort?: IssueSorting;
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		forceSync?: boolean;
		/** See {@link IntegrationManager.listIssuesPage}. */
		scopeConcurrency?: number;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>> {
		return listIssuesPage(this, options);
	}

	/**
	 * Issues matching structured criteria over a repository/org scope, with no forced relationship to the current
	 * user — see {@link IntegrationManager.searchIssuesPage} for the contract (mandatory scope, guaranteed
	 * most-recently-updated-first ordering, and the result-ceiling omission that carries the total match count).
	 */
	async searchIssuesPage(options: {
		providerId: IntegrationIds;
		repos?: ProviderReposInput;
		org?: string;
		criteria?: IssueSearchCriteria;
		linearProjects?: string[];
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>> {
		return searchIssuesPage(this, options);
	}

	/**
	 * How many issues match each scope, without fetching any — see {@link IntegrationManager.countIssues} for the
	 * cost model, the per-scope isolation rules, and why `count: undefined` must not be rendered as zero.
	 */
	async countIssues(options: {
		providerId: IntegrationIds;
		scopes: readonly IssueCountScope[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<ProviderResult<IssueCountResult>> {
		return countIssues(this, options);
	}

	async getIssuesBatch(options: {
		providerId: IntegrationIds;
		targets: readonly IssueBatchTarget[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data. Unlike the
		 * paged reads, a self-managed tracker does not fall back to the primary connection without one; see
		 * {@link IntegrationManager.getIssuesBatch}.
		 */
		domain?: string;
		/** Widens every etag to the listed inputs; see {@link IntegrationManager.getIssuesBatch}. */
		etagIncludes?: readonly IssueEtagInclude[];
	}): Promise<ProviderResult<IssueBatchResult>> {
		return getIssuesBatch(this, options);
	}

	async getPullRequestsBatch(options: {
		providerId: IntegrationIds;
		targets: readonly PullRequestBatchTarget[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
		/** Widens every etag to the listed inputs; see {@link IntegrationManager.getPullRequestsBatch}. */
		etagIncludes?: readonly PullRequestEtagInclude[];
		/** See {@link IntegrationManager.getPullRequestsBatch}. */
		mergeQueue?: boolean;
		/** See {@link IntegrationManager.getPullRequestsBatch}. */
		checkRuns?: boolean;
	}): Promise<ProviderResult<PullRequestBatchResult>> {
		return getPullRequestsBatch(this, options);
	}

	async getPullRequestsForBranches(options: {
		providerId: IntegrationIds;
		targets: readonly PullRequestBranchTarget[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
		/** See {@link IntegrationManager.getPullRequestsForBranches}. */
		mergeQueue?: boolean;
		/** See {@link IntegrationManager.getPullRequestsForBranches}. */
		checkRuns?: boolean;
	}): Promise<ProviderResult<PullRequestBranchResult>> {
		return getPullRequestsForBranches(this, options);
	}

	async getPullRequestCheckLogs(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/** See {@link IntegrationManager.getPullRequestCheckLogs}. */
		domain?: string;
		targets: readonly PullRequestCheckLogTarget[];
		/** See {@link IntegrationManager.getPullRequestCheckLogs}. */
		tailLines?: number;
	}): Promise<ProviderResult<PullRequestCheckLogResult>> {
		return getPullRequestCheckLogs(this, options);
	}

	async getPullRequestActivity(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/** See {@link IntegrationManager.getPullRequestActivity}. */
		domain?: string;
		targets: readonly PullRequestActivityTarget[];
		/** See {@link IntegrationManager.getPullRequestActivity}. */
		limit?: number;
	}): Promise<ProviderResult<PullRequestActivityResult>> {
		return getPullRequestActivity(this, options);
	}

	async getPullRequestsForCommits(options: {
		providerId: IntegrationIds;
		owner: string;
		repo: string;
		project?: string;
		shas: readonly string[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
		mergeQueue?: boolean;
		cancellation?: AbortSignal;
	}): Promise<ProviderResult<PullRequestForCommitResult>> {
		return getPullRequestsForCommits(this, options);
	}

	/**
	 * How many pull requests match each scope, without fetching any — the PR twin of {@link countIssues}. See
	 * {@link IntegrationManager.countPullRequests} for the cost model, the per-scope isolation rules, and why
	 * `count: undefined` must not be rendered as zero.
	 */
	async countPullRequests(options: {
		providerId: IntegrationIds;
		scopes: readonly PullRequestCountScope[];
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<ProviderResult<PullRequestCountResult>> {
		return countPullRequests(this, options);
	}

	/**
	 * Reads the user's issues from an issue-tracker provider (Jira/Linear/Trello/Asana), whose issues live under
	 * resource → project (not repos), so they can't go through {@link listIssuesPage} (git-host, repo-scoped).
	 * Returns the normalized {@link IssueShape} these providers produce, aggregated across the projects of the
	 * given `org` (or every visible resource/project when omitted). `includeAllAssignees` drops the
	 * "assigned to me" scoping so unassigned issues are included. Best-effort: a per-step failure becomes a
	 * warning without failing the whole read.
	 *
	 * Paginated by project: these providers have no single cross-project issue cursor, so a page is a bounded
	 * window of projects (each drained by its own read). Pagination is opt-in — a caller that supplies none of
	 * `page`/`cursor`/`itemsPerPage` reads every matched project in one page (`hasMore: false`), preserving the
	 * "aggregate everything" contract for callers that don't page. When any of those is supplied, the read is
	 * windowed to `itemsPerPage` projects (default 20) advanced 1-based via `page`/`cursor`, with `hasMore`/
	 * `cursor` carrying the next window. Note: a project's own read has an internal page backstop (see the
	 * per-provider drains); if a single project exceeds it, its extra issues can't be paged from here, but that
	 * incompleteness IS surfaced as `page.truncated` (Jira/Linear report the backstop hit) rather than passed
	 * off as a complete read.
	 *
	 * `connectionId`/`domain` select which connection to read, as on the git-host reads. Both matter for a
	 * self-managed tracker ({@link IssuesSelfManagedHostIntegrationId}), where one provider id spans a
	 * connection per configured host; omitting them reads the primary. A cloud tracker has a single canonical
	 * host, so neither changes what it reads.
	 */
	async listIssueTrackerIssuesPage(options: {
		providerId: IntegrationIds;
		org?: string;
		project?: string;
		filters?: IssueFilter[];
		includeAllAssignees?: boolean;
		/**
		 * How to order the issues, as `field:direction`. Validated against `getSupportedFilters().issueSorts`, which
		 * is where a tracker reports; a key no normalized issue carries is refused for a multi-project page.
		 */
		sort?: IssueSorting;
		/**
		 * Which issue states to read. Omitted reads open issues. `'closed'`/`'all'` need
		 * `getSupportedFilters().issueStates` and are refused otherwise.
		 */
		state?: IssueStateFilter;
		/** Linear only: narrows the read to issues in any of these Linear Projects, by id. */
		linearProjects?: string[];
		forceSync?: boolean;
		page?: number;
		cursor?: string;
		itemsPerPage?: number;
		connectionId?: string;
		domain?: string;
	}): Promise<ProviderPagedResult<IssueShape>> {
		return listIssueTrackerIssuesPage(this, options);
	}
	/**
	 * Sweeps the user's pull requests across providers by draining every page (an "all-pages" read),
	 * returning the neutral sweep result with per-provider warnings. `truncated` is set when a provider
	 * hit `maxPages` with more still available; `fetchFailed` when a drain aborted on a read error.
	 * `targets` selects a connection/domain independently for each provider. The legacy `connectionId` is
	 * honored only when `providerIds` resolves to a single provider (otherwise ambiguous).
	 */
	async sweepPullRequests(options?: PullRequestSweepOptions): Promise<ProviderSweepResult<PullRequestShape>> {
		return sweepPullRequests(this, options);
	}

	/**
	 * Closed/merged counterpart of {@link sweepPullRequests}, feeding Kepler's Kanban "done" column. Applies
	 * the native cross-provider state filter (`Closed` + `Merged`) so it works beyond GitHub.
	 */
	async sweepClosedPullRequests(
		options?: ClosedPullRequestSweepOptions,
	): Promise<ProviderSweepResult<PullRequestShape>> {
		return sweepClosedPullRequests(this, options);
	}

	/**
	 * Broadens the user's issues by fanning out over the supplied orgs: for each org it lists the org's
	 * repositories, then reads that org's issues. A per-org failure becomes a warning without failing the
	 * whole fan-out. `broadenedProviderIds` lists the distinct providers whose issue read resolved (even
	 * if every issue duplicated a baseline). `failedProviderIds` identifies providers with no usable org;
	 * `incompleteProviderIds` identifies providers with both a usable org and a failed/truncated sibling.
	 * `fanOutCount` is the number of org work items spawned.
	 * Each org may carry its own `connectionId` (and, for a self-managed host with no configured connection, its
	 * own `domain`) to target a specific account — the fan-out spans providers, so the target is scoped per org
	 * rather than globally.
	 */
	async broadenIssues(options: {
		orgs: ProviderBroadenOrg[];
		page?: number;
		cursor?: string;
		forceSync?: boolean;
	}): Promise<ProviderBroadenResult<IssueShape>> {
		return broadenIssues(this, options);
	}

	getAzurePullRequestCreateCapability(
		options: AzurePullRequestCreateCapabilityOptions | AzureServerPullRequestWriteScope,
	): Promise<AzurePullRequestCreateCapabilityResult> {
		return this.withAzurePullRequestWriter({ ...options }, writer => writer.getCreateCapability());
	}

	resolveAzurePullRequestWriteTarget(
		options: AzurePullRequestWriteTargetOptions | AzureServerPullRequestWriteTargetOptions,
	): Promise<AzurePullRequestWriteTargetResult> {
		const { number, ...scope } = options;
		return this.withAzurePullRequestWriter(scope, writer => writer.resolveTarget(number));
	}

	async writeAzurePullRequest(
		options: AzurePullRequestWriteOptions | AzureServerPullRequestWriteOptions,
	): Promise<AzurePullRequestWriteResult> {
		const input = { ...options };
		if (!isAzurePullRequestWrite(input)) return { ok: false, reason: 'invalid-input' };

		if (input.action === 'publish' || input.action === 'convert-to-draft') {
			input.expectedReviewerVotes = input.expectedReviewerVotes.map(vote => ({ ...vote }));
		}

		const result = await this.withAzurePullRequestWriter(
			input.providerId === GitSelfManagedHostIntegrationId.AzureDevOpsServer
				? { ...input, repository: input.repositoryId }
				: {
						connectionId: input.connectionId,
						organization: input.organization,
						project: input.projectId,
						repository: input.repositoryId,
						expectedAccountId: input.expectedAccountId,
					},
			writer => writer.write(input),
		);
		if (result.ok || result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests();
		}
		return result;
	}

	private async withAzurePullRequestWriter<T>(
		scope: AzurePullRequestCreateCapabilityOptions | AzureServerPullRequestWriteScope,
		run: (writer: AzurePullRequestWriter) => T | Promise<T>,
	): Promise<T | AzurePullRequestWriteFailure> {
		if (!isAzurePullRequestScope(scope)) return { ok: false, reason: 'invalid-input' };

		try {
			const writer =
				scope.providerId === GitSelfManagedHostIntegrationId.AzureDevOpsServer
					? await (await this.getAzureServerIntegration(scope))?.getPullRequestWriter(scope)
					: await (await this.get(GitCloudHostIntegrationId.AzureDevOps)).getPullRequestWriter(scope);
			return writer == null ? { ok: false, reason: 'no-connection' } : await run(writer);
		} catch (ex) {
			return toAzurePullRequestWriteFailure(ex);
		}
	}

	getBitbucketPullRequestCreateCapability(
		options: BitbucketPullRequestCreateCapabilityOptions,
	): Promise<BitbucketPullRequestCreateCapabilityResult> {
		return this.withBitbucketPullRequestWriter({ ...options }, writer => writer.getCreateCapability());
	}

	resolveBitbucketPullRequestWriteTarget(
		options: BitbucketPullRequestWriteTargetOptions,
	): Promise<BitbucketPullRequestWriteTargetResult> {
		const { number, ...scope } = options;
		return this.withBitbucketPullRequestWriter(scope, writer => writer.resolveTarget(number));
	}

	async writeBitbucketPullRequest(
		options: BitbucketPullRequestWriteOptions,
	): Promise<BitbucketPullRequestWriteResult> {
		const input = { ...options };
		if (!isBitbucketPullRequestWrite(input)) return { ok: false, reason: 'invalid-input' };

		const result = await this.withBitbucketPullRequestWriter(
			{
				connectionId: input.connectionId,
				workspace: input.workspaceId,
				repository: input.repositoryId,
				expectedAccountId: input.expectedAccountId,
			},
			writer => writer.write(input),
		);
		if (result.ok || result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests();
		}
		return result;
	}

	async getBitbucketPullRequestMergeStatus(
		options: BitbucketPullRequestMergeStatusOptions,
	): Promise<BitbucketPullRequestMergeStatusResult> {
		const input = { ...options };
		if (!isBitbucketPullRequestMergeStatusRead(input)) return { ok: false, reason: 'invalid-input' };

		const result = await this.withBitbucketPullRequestWriter(
			{
				connectionId: input.connectionId,
				workspace: input.workspaceId,
				repository: input.repositoryId,
				expectedAccountId: input.expectedAccountId,
			},
			writer => writer.readMergeStatus(input),
		);
		if (result.ok ? result.status !== 'pending' : result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests();
		}
		return result;
	}

	releaseBitbucketPullRequestWrite(
		options: BitbucketPullRequestWriteReleaseOptions,
	): Promise<BitbucketPullRequestWriteReleaseResult> {
		const input = { ...options };
		if (!isBitbucketPullRequestWriteRelease(input)) return Promise.resolve({ ok: false, reason: 'invalid-input' });

		return this.withBitbucketPullRequestWriter(
			{
				connectionId: input.connectionId,
				workspace: input.workspaceId,
				repository: input.repositoryId,
				expectedAccountId: input.expectedAccountId,
			},
			writer => writer.release(input),
		);
	}

	private async withBitbucketPullRequestWriter<T>(
		scope: BitbucketPullRequestCreateCapabilityOptions,
		run: (writer: BitbucketPullRequestWriter) => T | Promise<T>,
	): Promise<T | BitbucketPullRequestWriteFailure> {
		if (!isBitbucketPullRequestScope(scope)) return { ok: false, reason: 'invalid-input' };

		try {
			const writer = await (await this.get(GitCloudHostIntegrationId.Bitbucket)).getPullRequestWriter(scope);
			return writer == null ? { ok: false, reason: 'no-connection' } : await run(writer);
		} catch (ex) {
			return toBitbucketPullRequestWriteFailure(ex);
		}
	}

	getBitbucketServerPullRequestCreateCapability(
		options: BitbucketServerPullRequestWriteScope,
	): Promise<BitbucketServerPullRequestCreateCapabilityResult> {
		return this.withBitbucketServerPullRequestWriter({ ...options }, 'read', writer =>
			writer.getCreateCapability(),
		);
	}

	resolveBitbucketServerPullRequestWriteTarget(
		options: BitbucketServerPullRequestWriteTargetOptions,
	): Promise<BitbucketServerPullRequestWriteTargetResult> {
		const { number, ...scope } = options;
		return this.withBitbucketServerPullRequestWriter(scope, 'read', writer => writer.resolveTarget(number));
	}

	async writeBitbucketServerPullRequest(
		options: BitbucketServerPullRequestWriteOptions,
	): Promise<BitbucketServerPullRequestWriteResult> {
		const input = { ...options };
		if (!isBitbucketServerPullRequestWrite(input)) return { ok: false, reason: 'invalid-input' };

		const result = await this.withBitbucketServerPullRequestWriter(
			{
				providerId: input.providerId,
				connectionId: input.connectionId,
				...(input.domain !== undefined && { domain: input.domain }),
				baseUrl: input.baseUrl,
				projectKey: input.projectKey,
				repositorySlug: input.repositorySlug,
				expectedAccountId: input.expectedAccountId,
			},
			'write',
			writer => writer.write(input),
		);
		if (result.ok || result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests();
		}
		return result;
	}

	private async withBitbucketServerPullRequestWriter<T>(
		scope: BitbucketServerPullRequestWriteScope,
		access: 'read' | 'write',
		run: (writer: BitbucketServerPullRequestWriter) => T | Promise<T>,
	): Promise<T | BitbucketServerPullRequestWriteFailure> {
		if (!isBitbucketServerPullRequestScope(scope)) return { ok: false, reason: 'invalid-input' };

		try {
			// KEEP: per-connection tokens are fetched by id alone, so the id must be one of this provider's connections.
			const selection = await this.configuredIntegrationService.captureConnectionSelection(
				scope.providerId,
				scope.connectionId,
			);
			if (selection == null) return { ok: false, reason: 'no-connection' };

			const domain =
				selection.connection.domain ?? this.resolveDomainForRead(scope.providerId, undefined, scope.domain);
			const integration = await this.get(scope.providerId, domain);
			const writer =
				integration?.id === GitSelfManagedHostIntegrationId.BitbucketServer
					? await (integration as BitbucketServerIntegration).getPullRequestWriter(
							scope,
							selection.connection,
							selection.isCurrent,
						)
					: undefined;
			if (writer == null) return { ok: false, reason: 'no-connection' };

			const result = await run(writer);
			return access === 'read' && !writer.isConnectionCurrent() ? { ok: false, reason: 'no-connection' } : result;
		} catch (ex) {
			return toBitbucketServerPullRequestWriteFailure(ex);
		}
	}

	getWorkItemCreateOptions(options: WorkItemCreateOptions): Promise<WorkItemCreateOptionsResult> {
		const input = { ...options };
		return this.withWorkItemWriter(input, writer => writer.getCreateOptions(input));
	}

	getWorkItemWriteOptions(options: WorkItemAddress): Promise<WorkItemWriteOptionsResult> {
		const input = { ...options };
		return this.withWorkItemWriter(input, writer => writer.getWriteOptions(input));
	}

	writeWorkItem(options: WorkItemWriteOptions): Promise<WorkItemWriteResult> {
		const input = { ...options };
		return this.withWorkItemWriter(input, writer => writer.write(input));
	}

	resolveWorkItemWriteTarget(options: WorkItemWriteTargetOptions): Promise<WorkItemWriteTargetResult> {
		const input = { ...options };
		return this.withWorkItemWriter(input, writer => writer.resolveTarget(input));
	}

	deleteWorkItem(options: WorkItemDeleteOptions): Promise<WorkItemDeleteResult> {
		const input = { ...options };
		return this.withWorkItemWriter(input, writer => writer.delete(input));
	}

	private async withWorkItemWriter<T>(
		input: WorkItemWriteScope,
		run: (writer: AzureWorkItemWriter) => Promise<T>,
	): Promise<T | IssueTrackerWriteFailure> {
		if (
			input.providerId !== GitCloudHostIntegrationId.AzureDevOps &&
			input.providerId !== GitSelfManagedHostIntegrationId.AzureDevOpsServer
		) {
			return { ok: false, reason: 'unsupported', mutationDispatched: false };
		}
		if (!isWorkItemWriteScope(input)) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}

		try {
			const writer =
				input.providerId === GitCloudHostIntegrationId.AzureDevOps
					? await (await this.get(input.providerId)).getWorkItemWriter(input)
					: await (await this.getAzureServerIntegration(input))?.getWorkItemWriter(input);
			return writer == null
				? { ok: false, reason: 'no-connection', mutationDispatched: false }
				: await run(writer);
		} catch (ex) {
			return toWorkItemWriteFailure(ex);
		}
	}

	private async getAzureServerIntegration(
		scope: Pick<AzureServerWorkItemWriteScope, 'providerId' | 'connectionId' | 'domain'>,
	): Promise<AzureDevOpsServerIntegration | undefined> {
		const integration = await this.getIntegrationForRead(scope.providerId, scope.connectionId, scope.domain);
		return integration?.id === GitSelfManagedHostIntegrationId.AzureDevOpsServer
			? (integration as AzureDevOpsServerIntegration)
			: undefined;
	}

	getGitLabIssueCreateOptions(options: GitLabIssueCreateOptions): Promise<GitLabIssueCreateOptionsResult> {
		const input = { ...options };
		return this.withGitLabIssueWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	getGitLabIssueWriteOptions(options: GitLabIssueWriteAddress): Promise<GitLabIssueWriteOptionsResult> {
		const input = { ...options };
		return this.withGitLabIssueWriter(input, 'read', writer => writer.getIssueOptions(input));
	}

	resolveGitLabIssueWriteTarget(options: GitLabIssueWriteTargetOptions): Promise<GitLabIssueWriteTargetResult> {
		const input = { ...options };
		return this.withGitLabIssueWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	writeGitLabIssue(options: GitLabIssueWriteOptions): Promise<GitLabIssueWriteResult> {
		const input = { ...options };
		return this.withGitLabIssueWriter(input, 'write', writer => writer.write(input));
	}

	deleteGitLabIssue(options: GitLabIssueDeleteOptions): Promise<GitLabIssueWriteResult> {
		const input = { ...options };
		return this.withGitLabIssueWriter(input, 'write', writer => writer.delete(input));
	}

	private withGitLabIssueWriter<T>(
		scope: GitLabIssueWriteScope,
		access: 'read' | 'write',
		run: (writer: GitLabIssueWriter) => Promise<T>,
	): Promise<T | GitLabIssueWriteFailure> {
		return this.withGitLabWriter(scope, access, this.writers?.gitLabIssue, run);
	}

	getGitLabMergeRequestCreateOptions(
		options: GitLabMergeRequestCreateOptions,
	): Promise<GitLabMergeRequestCreateOptionsResult> {
		const input = { ...options };
		return this.withGitLabMergeRequestWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	getGitLabMergeRequestWriteOptions(
		options: GitLabMergeRequestWriteAddress,
	): Promise<GitLabMergeRequestWriteOptionsResult> {
		const input = { ...options };
		return this.withGitLabMergeRequestWriter(input, 'read', writer => writer.getMergeRequestOptions(input));
	}

	resolveGitLabMergeRequestWriteTarget(
		options: GitLabMergeRequestWriteTargetOptions,
	): Promise<GitLabMergeRequestWriteTargetResult> {
		const input = { ...options };
		return this.withGitLabMergeRequestWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	writeGitLabMergeRequest(options: GitLabMergeRequestWriteOptions): Promise<GitLabMergeRequestWriteResult> {
		const input = { ...options };
		return this.withGitLabMergeRequestWriter(input, 'write', writer => writer.write(input));
	}

	deleteGitLabMergeRequest(options: GitLabMergeRequestDeleteOptions): Promise<GitLabMergeRequestWriteResult> {
		const input = { ...options };
		return this.withGitLabMergeRequestWriter(input, 'write', writer => writer.delete(input));
	}

	private withGitLabMergeRequestWriter<T>(
		scope: GitLabMergeRequestWriteScope,
		access: 'read' | 'write',
		run: (writer: GitLabMergeRequestWriter) => Promise<T>,
	): Promise<T | GitLabIssueWriteFailure> {
		return this.withGitLabWriter(scope, access, this.writers?.gitLabMergeRequest, run);
	}

	private async withGitLabWriter<W, T>(
		scope: GitLabIssueWriteScope,
		access: 'read' | 'write',
		create: ((transport: GitLabWriteTransport) => W) | undefined,
		run: (writer: W) => Promise<T>,
	): Promise<T | GitLabIssueWriteFailure> {
		if (create == null) return gitLabWriteFailure('unsupported');

		const providerId = scope.providerId;
		if (
			providerId !== GitCloudHostIntegrationId.GitLab &&
			providerId !== GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted
		) {
			return gitLabWriteFailure('unsupported');
		}

		const baseUrl = typeof scope.baseUrl === 'string' ? scope.baseUrl : '';
		const selfManaged = providerId === GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted;
		if (
			typeof scope.connectionId !== 'string' ||
			!scope.connectionId ||
			scope.connectionId.trim() !== scope.connectionId ||
			(selfManaged
				? !matchesInstallationOrigin(baseUrl, baseUrl) ||
					baseUrl !== getSelfManagedBaseUrl(providerId, baseUrl) ||
					hostFromDomain(baseUrl) === 'gitlab.com'
				: baseUrl !== gitLabIssueWriteBaseUrl) ||
			(scope.expectedAccountId !== undefined && !isGitLabDecimalId(scope.expectedAccountId))
		) {
			return gitLabWriteFailure('invalid-input');
		}

		try {
			const selection = await this.configuredIntegrationService.captureConnectionSelection(
				providerId,
				scope.connectionId,
			);
			if (!selection?.isCurrent()) return gitLabWriteFailure('no-connection');

			const domain = selection.connection.domain;
			if (selfManaged && (!domain || !matchesInstallationOrigin(domain, baseUrl))) {
				return gitLabWriteFailure('no-connection');
			}

			const integration = (await this.get(providerId, domain)) as
				| GitLabIntegration
				| GitLabSelfHostedIntegration
				| undefined;
			if (integration == null) return gitLabWriteFailure('no-connection');

			const selected = await integration.getWriteTransport(scope, selection.connection, selection.isCurrent);
			if (selected == null) return gitLabWriteFailure('no-connection');

			const result = await run(create(selected.transport));
			return access === 'read' && !(await selected.isCurrent()) ? gitLabWriteFailure('no-connection') : result;
		} catch (ex) {
			return toGitLabPreflightFailure(ex);
		}
	}

	getLinearIssueCreateOptions(options: LinearIssueCreateOptions): Promise<LinearIssueCreateOptionsResult> {
		const input = { ...options };
		return this.withLinearIssueWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	getLinearIssueWriteOptions(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteOptionsResult> {
		const input = { ...options };
		return this.withLinearIssueWriter(input, 'read', writer => writer.getIssueOptions(input));
	}

	resolveLinearIssueWriteTarget(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteResult> {
		const input = { ...options };
		return this.withLinearIssueWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	writeLinearIssue(options: LinearIssueWriteOptions): Promise<LinearIssueWriteResult> {
		const input = { ...options };
		return this.withLinearIssueWriter(input, 'write', writer => writer.write(input));
	}

	deleteLinearIssue(options: LinearIssueDeleteOptions): Promise<LinearIssueDeleteResult> {
		const input = { ...options };
		return this.withLinearIssueWriter(input, 'write', writer => writer.delete(input));
	}

	private async withLinearIssueWriter<T>(
		options: Omit<LinearIssueWriteScope, 'teamId'> & { teamId?: string },
		access: 'read' | 'write',
		run: (writer: LinearIssueWriter) => Promise<T>,
	): Promise<T | IssueTrackerWriteFailure> {
		const factory = this.writers?.linearIssue;
		if (factory == null) return { ok: false, reason: 'unsupported', mutationDispatched: false };
		if (!factory.validateScope(options, access === 'write')) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}

		try {
			const providerId = IssuesCloudHostIntegrationId.Linear;
			const selection = await this.configuredIntegrationService.captureConnectionSelection(
				providerId,
				options.connectionId,
			);
			if (!selection?.isCurrent()) return { ok: false, reason: 'no-connection', mutationDispatched: false };

			const integration = (await this.get(providerId)) as LinearIntegration | undefined;
			const connection = await integration?.getIssueWriteConnection(selection.connection, selection.isCurrent);
			if (connection == null) return { ok: false, reason: 'no-connection', mutationDispatched: false };

			const writer = factory.create(connection);
			const result = await run(writer);
			if (access === 'read') {
				await writer.verify();
			}

			return result;
		} catch (ex) {
			return factory.toFailure(ex);
		}
	}

	getAsanaTaskWriteAccount(options: AsanaTaskWriteScope): Promise<AsanaTaskWriteAccountResult> {
		const input = { ...options };
		return this.withAsanaTaskWriter(input, 'read', writer => writer.getAccount(input));
	}

	getAsanaTaskCreateOptions(options: AsanaTaskCreateOptions): Promise<AsanaTaskCreateOptionsResult> {
		const input = {
			...options,
			...(Array.isArray(options.projectIds) && { projectIds: [...options.projectIds] }),
		};
		return this.withAsanaTaskWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	resolveAsanaTaskWriteTarget(options: AsanaTaskWriteTargetOptions): Promise<AsanaTaskWriteOptionsResult> {
		const input = { ...options };
		return this.withAsanaTaskWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	writeAsanaTask(options: AsanaTaskWriteOptions): Promise<AsanaTaskWriteResult> {
		const input = { ...options };
		return this.withAsanaTaskWriter(input, 'write', writer => writer.write(input));
	}

	deleteAsanaTask(options: AsanaTaskDeleteOptions): Promise<AsanaTaskDeleteResult> {
		const input = {
			...options,
			...(Array.isArray(options.membershipProjectIds) && {
				membershipProjectIds: [...options.membershipProjectIds],
			}),
		};
		return this.withAsanaTaskWriter(input, 'write', writer => writer.delete(input));
	}

	private withAsanaTaskWriter<T>(
		options: AsanaTaskWriteScope,
		access: 'read' | 'write',
		run: (writer: AsanaTaskWriter) => Promise<T>,
	): Promise<T | AsanaTaskWriteFailure> {
		return this.withPinnedWriter(
			IssuesCloudHostIntegrationId.Asana,
			this.writers?.asanaTask,
			(integration: AsanaIntegration, connection, isCurrent) =>
				integration.getTaskWriteConnection(connection, isCurrent),
			options,
			access,
			run,
		);
	}

	getTrelloCardCreateOptions(options: TrelloCardCreateOptions): Promise<TrelloCardCreateOptionsResult> {
		const input = { ...options };
		return this.withTrelloCardWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	getTrelloCardWriteOptions(options: TrelloCardWriteTargetOptions): Promise<TrelloCardWriteOptionsResult> {
		return this.resolveTrelloCardWriteTarget(options);
	}

	resolveTrelloCardWriteTarget(options: TrelloCardWriteTargetOptions): Promise<TrelloCardWriteOptionsResult> {
		const input = { ...options };
		return this.withTrelloCardWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	writeTrelloCard(options: TrelloCardWriteOptions): Promise<TrelloCardWriteResult> {
		const input = { ...options };
		return this.withTrelloCardWriter(input, 'write', writer => writer.write(input));
	}

	deleteTrelloCard(options: TrelloCardDeleteOptions): Promise<TrelloCardDeleteResult> {
		const input = { ...options };
		return this.withTrelloCardWriter(input, 'write', writer => writer.delete(input));
	}

	private withTrelloCardWriter<T>(
		options: TrelloCardWriteScope,
		access: 'read' | 'write',
		run: (writer: TrelloCardWriter) => Promise<T>,
	): Promise<T | TrelloCardWriteFailure> {
		return this.withPinnedWriter(
			IssuesCloudHostIntegrationId.Trello,
			this.writers?.trelloCard,
			(integration: TrelloIntegration, connection, isCurrent) =>
				integration.getCardWriteConnection(connection, isCurrent),
			options,
			access,
			run,
		);
	}

	private async withPinnedWriter<
		I,
		C,
		S extends { connectionId: string },
		W extends { verify(): Promise<void> },
		F extends { ok: false },
		T,
	>(
		providerId: IssuesCloudHostIntegrationId.Asana | IssuesCloudHostIntegrationId.Trello,
		factory:
			| {
					create: (connection: C) => W;
					validateScope: (scope: S, mutation: boolean) => boolean;
					toFailure: (ex: unknown) => F;
			  }
			| undefined,
		getConnection: (
			integration: I,
			connection: ConfiguredIntegrationDescriptor,
			isCurrent: () => boolean,
		) => Promise<C | undefined>,
		options: S,
		access: 'read' | 'write',
		run: (writer: W) => Promise<T>,
	): Promise<
		T | F | { ok: false; reason: 'unsupported' | 'invalid-input' | 'no-connection'; mutationDispatched: false }
	> {
		if (factory == null) return { ok: false, reason: 'unsupported', mutationDispatched: false };
		if (!factory.validateScope(options, access === 'write')) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}

		try {
			const selection = await this.configuredIntegrationService.captureConnectionSelection(
				providerId,
				options.connectionId,
			);
			if (!selection?.isCurrent()) return { ok: false, reason: 'no-connection', mutationDispatched: false };

			const integration = (await this.get(providerId)) as I | undefined;
			const connection =
				integration != null
					? await getConnection(integration, selection.connection, selection.isCurrent)
					: undefined;
			if (connection == null) return { ok: false, reason: 'no-connection', mutationDispatched: false };

			const writer = factory.create(connection);
			const result = await run(writer);
			if (access === 'read') {
				await writer.verify();
			}

			return result;
		} catch (ex) {
			return factory.toFailure(ex);
		}
	}

	getIssueTrackerCreateOptions(options: IssueTrackerCreateOptions): Promise<IssueTrackerCreateOptionsResult> {
		const input = { ...options };
		return this.withJiraIssueWriter(input, 'read', writer => writer.getCreateOptions(input));
	}

	getIssueTrackerIssueWriteOptions(
		options: IssueTrackerIssueWriteOptions,
	): Promise<IssueTrackerIssueWriteOptionsResult> {
		const input = { ...options };
		return this.withJiraIssueWriter(input, 'read', writer => writer.getIssueOptions(input));
	}

	writeIssueTrackerIssue(options: IssueTrackerWriteOptions): Promise<IssueTrackerWriteResult> {
		const input = { ...options };
		return this.withJiraIssueWriter(input, 'write', writer => writer.write(input));
	}

	deleteIssueTrackerIssue(options: IssueTrackerDeleteOptions): Promise<IssueTrackerWriteResult> {
		const input = { ...options };
		return this.withJiraIssueWriter(input, 'write', writer => writer.delete(input));
	}

	resolveIssueTrackerIssueWriteTarget(
		options: IssueTrackerWriteTargetOptions,
	): Promise<IssueTrackerWriteTargetResult> {
		const input = { ...options };
		return this.withJiraIssueWriter(input, 'read', writer => writer.resolveTarget(input));
	}

	private async withJiraIssueWriter<T>(
		options: IssueTrackerWriteConnection,
		access: 'read' | 'write',
		callback: (writer: JiraIssueWriter) => Promise<T>,
	): Promise<T | IssueTrackerWriteFailure> {
		if (options.providerId == null) return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		if (
			options.providerId !== IssuesCloudHostIntegrationId.Jira &&
			options.providerId !== IssuesSelfManagedHostIntegrationId.JiraServer
		) {
			return { ok: false, reason: 'unsupported', mutationDispatched: false };
		}

		const validConnectionId =
			options.providerId === IssuesSelfManagedHostIntegrationId.JiraServer
				? typeof options.connectionId === 'string' &&
					options.connectionId.length !== 0 &&
					options.connectionId.trim() === options.connectionId
				: isJiraWriteIdentifier(options.connectionId);
		if (
			!validConnectionId ||
			!isJiraWriteIdentifier(options.resourceId) ||
			(options.expectedAccountId !== undefined && !isJiraWriteIdentifier(options.expectedAccountId))
		) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}

		try {
			if (options.providerId === IssuesSelfManagedHostIntegrationId.JiraServer) {
				const selection = await this.configuredIntegrationService.captureConnectionSelection(
					options.providerId,
					options.connectionId,
				);
				if (selection?.connection.domain !== options.resourceId) {
					return { ok: false, reason: 'no-connection', mutationDispatched: false };
				}

				const integration = (await this.get(options.providerId, options.resourceId)) as
					| JiraServerIntegration
					| undefined;
				if (integration == null || !selection.isCurrent()) {
					return { ok: false, reason: 'no-connection', mutationDispatched: false };
				}

				const session = await this.configuredIntegrationService.peekStoredSession(
					options.providerId,
					options.connectionId,
					selection.connection.cloud,
					options.resourceId,
				);
				if (session == null || session.cloud !== selection.connection.cloud) {
					return { ok: false, reason: 'no-connection', mutationDispatched: false };
				}

				const { writer, isCurrent } = await integration.getIssueWriter(options, session, selection.isCurrent);
				const result = await callback(writer);
				return access === 'read' && !isCurrent()
					? { ok: false, reason: 'no-connection', mutationDispatched: false }
					: result;
			}

			if (
				this.getConfigured(options.providerId, { cloud: true }).some(
					connection => connection.id === options.connectionId,
				)
			) {
				const api = await this.getProvidersApi();
				const writer = await api.getJiraIssueWriter(options);
				if (writer != null) return await callback(writer);
			}
			return { ok: false, reason: 'no-connection', mutationDispatched: false };
		} catch (ex) {
			return toJiraIssueWriteFailure(ex);
		}
	}

	async getIssueRelationships(
		options: IssueRelationshipsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipsResult> {
		const input = cloneIssueInput(options);
		if (input == null) return { ok: false, reason: 'invalid-input' };
		if (input.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && input.domain === undefined) {
			return { ok: false, reason: 'unsupported' };
		}

		const target = await this.getGitHubInstallationConnection(input, false, isHostSessionCurrent);
		return target.ok
			? target.integration.getIssueRelationships(target.input, target.isCurrent, captureCurrency)
			: target;
	}

	async writeIssueRelationship(
		options: IssueRelationshipWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipWriteResult> {
		const input = cloneIssueInput(options);
		if (input == null) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false, outcome: 'not-sent' };
		}

		const enterprise = input.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
		if (enterprise && input.domain === undefined) {
			return { ok: false, reason: 'unsupported', mutationDispatched: false, outcome: 'not-sent' };
		}
		if (
			(enterprise || (input.action === 'add' && input.replaceParent !== undefined)) &&
			!input.expectedConnectionProof
		) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false, outcome: 'not-sent' };
		}

		const target = await this.getGitHubInstallationConnection(input, true, isHostSessionCurrent);
		return target.ok
			? target.integration.writeIssueRelationship(target.input, target.isCurrent, captureCurrency)
			: { ...target, mutationDispatched: false, outcome: 'not-sent' };
	}

	async getIssueLinks(
		options: IssueLinksOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinksResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.getIssueLinks(input, target.isCurrent, captureCurrency) : target;
	}

	async writeIssueLink(
		options: IssueLinkWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinkWriteResult> {
		if (options == null) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false, outcome: 'not-sent' };
		}

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok
			? target.integration.writeIssueLink(input, target.isCurrent, captureCurrency)
			: { ...target, mutationDispatched: false, outcome: 'not-sent' };
	}

	async getClosingReferences(
		options: ClosingReferencesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferencesResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.getClosingReferences(input, target.isCurrent, captureCurrency) : target;
	}

	async writeClosingReference(
		options: ClosingReferenceWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferenceWriteResult> {
		if (options == null) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false, outcome: 'not-sent' };
		}

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok
			? target.integration.writeClosingReference(input, target.isCurrent, captureCurrency)
			: { ...target, mutationDispatched: false, outcome: 'not-sent' };
	}

	async getLinkedBranches(
		options: LinkedBranchesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchesResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.getLinkedBranches(input, target.isCurrent, captureCurrency) : target;
	}

	async prepareLinkedBranch(
		options: LinkedBranchPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchPrepareResult> {
		const input = structuredClone(options);
		if (typeof input?.expectedLogin !== 'string') return { ok: false, reason: 'invalid-input' };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.prepareLinkedBranch(input, target.isCurrent, captureCurrency) : target;
	}

	async writeLinkedBranch(
		options: LinkedBranchWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchWriteResult> {
		const input = structuredClone(options);
		if (typeof input?.expectedLogin !== 'string' || !input.expectedConnectionProof) {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false, outcome: 'not-sent' };
		}

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok
			? target.integration.writeLinkedBranch(input, target.isCurrent, captureCurrency)
			: { ...target, mutationDispatched: false, outcome: 'not-sent' };
	}

	getIssueParticipants(
		options: IssueParticipantsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueParticipantsResult> {
		return this.readIssuePage(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.getIssueParticipants(input, isCurrent, captureCurrency),
		);
	}

	getIssueActivity(
		options: IssueActivityOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueActivityResult> {
		return this.readIssuePage(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.getIssueActivity(input, isCurrent, captureCurrency),
		);
	}

	private async readIssuePage<T extends IssueActivityResult | IssueParticipantsResult>(
		options: IssueActivityOptions,
		isHostSessionCurrent: (() => boolean) | undefined,
		read: (integration: GitHubIntegration, input: IssueActivityOptions, isCurrent: () => boolean) => Promise<T>,
	): Promise<T | IssueRelationshipFailure> {
		const input = cloneIssueInput(options);
		if (input == null || !isIssueActivityPage(input)) return { ok: false, reason: 'invalid-input' };

		if (input.source !== undefined && input.source !== 'timeline' && input.source !== 'edits') {
			return { ok: false, reason: 'invalid-input' };
		}

		try {
			const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
			if (!target.ok) return target;

			const result = await read(target.integration, input, target.isCurrent);
			return validateIssuePage(input, result);
		} catch {
			return { ok: false, reason: 'unknown' };
		}
	}

	getIssueComments(
		options: IssueCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentsResult> {
		return this.runCommentOperation(options, isHostSessionCurrent, isIssuePage, (integration, input, isCurrent) =>
			integration.getIssueComments(input, isCurrent, captureCurrency),
		);
	}

	getIssueComment(
		options: IssueCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidIssueCommentRead(input) ?? true,
			(integration, input, isCurrent) => integration.getIssueComment(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueComment(
		options: IssueCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentPrepareResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidIssueCommentPrepare(input) ?? true,
			(integration, input, isCurrent) => integration.prepareIssueComment(input, isCurrent, captureCurrency),
		);
	}

	writeIssueComment(
		options: IssueCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentWriteResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidIssueCommentWrite(input) ?? true,
			(integration, input, isCurrent) => integration.writeIssueComment(input, isCurrent, captureCurrency),
			true,
		);
	}

	async getIssueArtifacts(
		options: IssueArtifactsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactsResult> {
		const input = cloneIssueInput(options);
		const invalid = invalidIssueArtifactsRead(input);
		if (input == null || invalid != null) return invalid ?? { ok: false, reason: 'invalid-input' };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.getIssueArtifacts(input, target.isCurrent, captureCurrency) : target;
	}

	async getIssueArtifact(
		options: IssueArtifactOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactResult> {
		const input = cloneIssueInput(options);
		const invalid = invalidIssueArtifactRead(input);
		if (input == null || invalid != null) return invalid ?? { ok: false, reason: 'invalid-input' };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.getIssueArtifact(input, target.isCurrent, captureCurrency) : target;
	}

	async prepareIssueArtifact(
		options: IssueArtifactPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactPrepareResult> {
		const input = cloneIssueInput(options);
		const invalid = invalidIssueArtifactPrepare(input);
		if (input == null || invalid != null) return invalid ?? { ok: false, reason: 'invalid-input' };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok ? target.integration.prepareIssueArtifact(input, target.isCurrent, captureCurrency) : target;
	}

	async writeIssueArtifact(
		options: IssueArtifactWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactWriteResult> {
		const notSent = { mutationDispatched: false, outcome: 'not-sent' } as const;
		const input = cloneIssueInput(options);
		const invalid = invalidIssueArtifactWrite(input);
		if (input == null || invalid != null) return { ok: false, reason: 'invalid-input', ...invalid, ...notSent };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		return target.ok
			? target.integration.writeIssueArtifact(input, target.isCurrent, captureCurrency)
			: { ...target, ...notSent };
	}

	getIssueReactions(
		options: IssueReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionsResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueReactionsRead,
			(integration, input, isCurrent) => integration.getIssueReactions(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueReaction(
		options: IssueReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueReactionPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueReactionPrepare,
			(integration, input, isCurrent) =>
				integration.prepareIssueReaction(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writeIssueReaction(
		options: IssueReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueReactionWrite,
			(integration, input, isCurrent) => integration.writeIssueReaction(input, isCurrent, captureCurrency),
			true,
		);
	}

	getIssueNotifications(
		options: IssueNotificationsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationsResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueNotificationsPage,
			(integration, input, isCurrent) =>
				integration.getIssueNotifications(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	prepareIssueNotification(
		options: IssueNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			input => isIssueNotificationChange(input, false),
			(integration, input, isCurrent) =>
				integration.prepareIssueNotification(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writeIssueNotification(
		options: IssueNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueNotificationWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			input => isIssueNotificationChange(input, true),
			(integration, input, isCurrent) => integration.writeIssueNotification(input, isCurrent, captureCurrency),
			true,
		);
	}

	getIssueCommentModeration(
		options: IssueCommentModerationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueCommentModerationRead,
			(integration, input, isCurrent) => integration.getIssueCommentModeration(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueCommentModeration(
		options: IssueCommentModerationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueCommentModerationPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueCommentModerationPrepare,
			(integration, input, isCurrent) =>
				integration.prepareIssueCommentModeration(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	private readonly issuesUnderModeration = new Set<string>();

	writeIssueCommentModeration(
		options: IssueCommentModerationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueCommentModerationWrite,
			async (integration, input, isCurrent) => {
				const key = input.issue.expectedNodeId;
				if (this.issuesUnderModeration.has(key)) {
					return { ok: false, reason: 'conflict', mutationDispatched: false, outcome: 'not-sent' } as const;
				}

				this.issuesUnderModeration.add(key);
				try {
					return await integration.writeIssueCommentModeration(input, isCurrent, captureCurrency);
				} finally {
					this.issuesUnderModeration.delete(key);
				}
			},
			true,
		);
	}

	getIssueTransfer(
		options: IssueTransferOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueTransferRead,
			(integration, input, isCurrent) => integration.getIssueTransfer(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueTransfer(
		options: IssueTransferPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueTransferPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueTransferPrepare,
			(integration, input, isCurrent) =>
				integration.prepareIssueTransfer(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	private readonly transferredIssues = new Map<string, TransferHold>();

	writeIssueTransfer(
		options: IssueTransferWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueTransferWrite,
			async (integration, input, isCurrent) => {
				const key = input.issue.expectedNodeId;
				const identity = {
					connectionId: input.connectionId,
					proof: input.expectedConnectionProof,
					login: input.expectedLogin,
				};
				const notSent = { ok: false, mutationDispatched: false, outcome: 'not-sent' } as const;
				let refusal: IssueTransferWriteResult | undefined;
				let disclosure: Pick<IssueTransferFailure, 'detail' | 'url' | 'candidate'> | undefined;
				let marker: TransferHold | undefined;
				const claim = () => {
					const now = Date.now();
					for (const [node, entry] of this.transferredIssues) {
						if (now - entry.at >= transferGuardMs) {
							this.transferredIssues.delete(node);
						}
					}

					const held = this.transferredIssues.get(key);
					if (held == null) {
						marker = { ...identity, issue: undefined, verified: false, at: Number.POSITIVE_INFINITY };
						this.transferredIssues.set(key, marker);
						return undefined;
					}

					refusal = { ...notSent, reason: 'conflict' };
					if (
						held.connectionId === identity.connectionId &&
						held.proof === identity.proof &&
						held.login.toLowerCase() === identity.login.toLowerCase()
					) {
						disclosure =
							held.verified && held.issue != null
								? { detail: 'already-transferred', url: held.issue.url }
								: {
										detail: 'transfer-suspected',
										...(held.issue != null && { candidate: { ...held.issue } }),
									};
					}
					return refusal;
				};
				const claimed = () => marker != null && this.transferredIssues.get(key) === marker;

				let result;
				try {
					result = await integration.writeIssueTransfer(input, isCurrent, captureCurrency, claim);
				} catch (ex) {
					if (claimed()) {
						this.transferredIssues.set(key, {
							...identity,
							issue: undefined,
							verified: false,
							at: Date.now(),
						});
					}
					throw ex;
				}

				if (refusal != null) {
					if (result !== refusal) return { ...notSent, reason: result.ok ? 'unknown' : result.reason };
					if (disclosure == null) return refusal;

					return (await integration.verifyIssueSession(input, isCurrent))
						? { ...refusal, ...disclosure }
						: { ...notSent, reason: 'no-connection' };
				}
				if (!claimed()) return result;

				if (result.ok || result.outcome === 'unconfirmed') {
					const issue = result.ok ? result.issue : result.candidate;
					this.transferredIssues.set(key, {
						...identity,
						issue: issue == null ? undefined : { ...issue },
						verified: result.ok,
						at: Date.now(),
					});
				} else {
					this.transferredIssues.delete(key);
				}
				return result;
			},
			true,
		);
	}

	resolveTransferredIssue(
		options: IssueTransferResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResolveResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueConversationRead,
			(integration, input, isCurrent) => integration.resolveTransferredIssue(input, isCurrent, captureCurrency),
		);
	}

	getIssueConversation(
		options: IssueConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueConversationRead,
			(integration, input, isCurrent) => integration.getIssueConversation(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueConversation(
		options: IssueConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueConversationPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueConversationPrepare,
			(integration, input, isCurrent) =>
				integration.prepareIssueConversation(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writeIssueConversation(
		options: IssueConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueConversationWrite,
			(integration, input, isCurrent) => integration.writeIssueConversation(input, isCurrent, captureCurrency),
			true,
		);
	}

	getPullRequestComments(
		options: PullRequestCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentsResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			isPullRequestCommentsPage,
			(integration, input, isCurrent) => integration.getPullRequestComments(input, isCurrent, captureCurrency),
		);
	}

	getPullRequestComment(
		options: PullRequestCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidPullRequestCommentRead(input) ?? true,
			(integration, input, isCurrent) => integration.getPullRequestComment(input, isCurrent, captureCurrency),
		);
	}

	preparePullRequestComment(
		options: PullRequestCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentPrepareResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidPullRequestCommentPrepare(input) ?? true,
			(integration, input, isCurrent) => integration.preparePullRequestComment(input, isCurrent, captureCurrency),
		);
	}

	writePullRequestComment(
		options: PullRequestCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentWriteResult> {
		return this.runCommentOperation(
			options,
			isHostSessionCurrent,
			input => invalidPullRequestCommentWrite(input) ?? true,
			(integration, input, isCurrent) => integration.writePullRequestComment(input, isCurrent, captureCurrency),
			true,
		);
	}

	getPullRequestReactions(
		options: PullRequestReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionsResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestReactionsRead,
			(integration, input, isCurrent) => integration.getPullRequestReactions(input, isCurrent, captureCurrency),
		);
	}

	preparePullRequestReaction(
		options: PullRequestReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestReactionPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestReactionPrepare,
			(integration, input, isCurrent) =>
				integration.preparePullRequestReaction(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writePullRequestReaction(
		options: PullRequestReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestReactionWrite,
			(integration, input, isCurrent) => integration.writePullRequestReaction(input, isCurrent, captureCurrency),
			true,
		);
	}

	getPullRequestConversation(
		options: PullRequestConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestConversationRead,
			(integration, input, isCurrent) =>
				integration.getPullRequestConversation(input, isCurrent, captureCurrency),
		);
	}

	preparePullRequestConversation(
		options: PullRequestConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestConversationPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestConversationPrepare,
			(integration, input, isCurrent) =>
				integration.preparePullRequestConversation(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writePullRequestConversation(
		options: PullRequestConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestConversationWrite,
			(integration, input, isCurrent) =>
				integration.writePullRequestConversation(input, isCurrent, captureCurrency),
			true,
		);
	}

	getPullRequestNotification(
		options: PullRequestNotificationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestNotification,
			(integration, input, isCurrent) =>
				integration.getPullRequestNotification(input, isCurrent, captureCurrency),
		);
	}

	preparePullRequestNotification(
		options: PullRequestNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestNotificationPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isPullRequestNotification,
			(integration, input, isCurrent) =>
				integration.preparePullRequestNotification(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writePullRequestNotification(
		options: PullRequestNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			input => isPullRequestNotification(input, true),
			(integration, input, isCurrent) =>
				integration.writePullRequestNotification(input, isCurrent, captureCurrency),
			true,
		);
	}

	getIssueSubscription(
		options: IssueSubscriptionOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueSubscriptionRead,
			(integration, input, isCurrent) => integration.getIssueSubscription(input, isCurrent, captureCurrency),
		);
	}

	prepareIssueSubscription(
		options: IssueSubscriptionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueSubscriptionPrepareResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueSubscriptionPrepare,
			(integration, input, isCurrent) =>
				integration.prepareIssueSubscription(input, isCurrent, captureCurrency, captureConnectionProof),
		);
	}

	writeIssueSubscription(
		options: IssueSubscriptionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionWriteResult> {
		return this.runIssueOperation(
			options,
			isHostSessionCurrent,
			isIssueSubscriptionWrite,
			(integration, input, isCurrent) => integration.writeIssueSubscription(input, isCurrent, captureCurrency),
			true,
		);
	}

	private async runCommentOperation<
		T extends GitHubCommentConnection & { installationOrigin?: string },
		R extends { ok: boolean },
	>(
		options: T,
		isHostSessionCurrent: (() => boolean) | undefined,
		validate: (input: T) => boolean | IssueRelationshipFailure,
		run: (
			integration: GitHubIntegration | GitHubEnterpriseIntegration,
			input: T,
			isCurrent: () => boolean,
		) => Promise<R>,
		write = false,
	): Promise<R | IssueRelationshipFailure> {
		const input = cloneIssueInput(options);
		const notSent = write ? ({ mutationDispatched: false, outcome: 'not-sent' } as const) : {};
		if (input == null) return { ok: false, reason: 'invalid-input', ...notSent };

		const validation = validate(input);
		if (validation !== true) return { ok: false, reason: 'invalid-input', ...validation, ...notSent };

		const target = await this.getGitHubInstallationConnection(input, write, isHostSessionCurrent);
		if (!target.ok) return { ...target, ...notSent };

		return run(target.integration, target.input, target.isCurrent);
	}

	private async getGitHubInstallationConnection<T extends GitHubCommentConnection & { installationOrigin?: string }>(
		input: T,
		write: boolean,
		isHostSessionCurrent?: () => boolean,
	) {
		const { providerId, domain, installationOrigin } = input;
		if (providerId !== GitSelfManagedHostIntegrationId.CloudGitHubEnterprise) {
			if (installationOrigin !== undefined) return { ok: false, reason: 'invalid-input' } as const;

			const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
			return target.ok ? { ...target, input: input } : target;
		}

		if (
			typeof domain !== 'string' ||
			domain !== URL.parse(domain)?.origin ||
			(write ? installationOrigin !== domain : installationOrigin !== undefined && installationOrigin !== domain)
		) {
			return { ok: false, reason: 'invalid-input' } as const;
		}

		const target = await this.getGitHubSelectedConnection(input, 'installation', isHostSessionCurrent);
		if (!target.ok) return target;
		if (
			target.integration.id !== GitSelfManagedHostIntegrationId.CloudGitHubEnterprise ||
			target.installationOrigin !== domain
		) {
			return { ok: false, reason: 'no-connection' } as const;
		}

		return { ...target, input: { ...input, installationOrigin: target.installationOrigin } };
	}

	private async runIssueOperation<T extends IssueRelationshipConnection, R extends { ok: boolean }>(
		options: T,
		isHostSessionCurrent: (() => boolean) | undefined,
		validate: (input: T) => boolean | IssueRelationshipFailure,
		run: (integration: GitHubIntegration, input: T, isCurrent: () => boolean) => Promise<R>,
		write = false,
	): Promise<R | IssueRelationshipFailure> {
		const input = cloneIssueInput(options);
		const notSent = write ? ({ mutationDispatched: false, outcome: 'not-sent' } as const) : {};
		if (input == null) return { ok: false, reason: 'invalid-input', ...notSent };

		const validation = validate(input);
		if (validation !== true) return { ok: false, reason: 'invalid-input', ...validation, ...notSent };

		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		if (!target.ok) return write ? { ...target, ...notSent } : target;

		return run(target.integration, input, target.isCurrent);
	}

	private async getGitHubIssueConnection(
		options: Pick<IssueRelationshipsOptions, 'providerId' | 'connectionId' | 'expectedLogin'>,
		isHostSessionCurrent?: () => boolean,
	) {
		if (options.providerId !== GitCloudHostIntegrationId.GitHub) {
			return { ok: false, reason: 'unsupported' } as const;
		}

		const target = await this.getGitHubSelectedConnection(options, 'issue', isHostSessionCurrent);
		if (!target.ok) return target;
		if (target.integration.id !== GitCloudHostIntegrationId.GitHub) {
			return { ok: false, reason: 'unsupported' } as const;
		}

		return { ok: true, integration: target.integration, isCurrent: target.isCurrent } as const;
	}

	private async getGitHubSelectedConnection(
		options: Pick<GitHubCommentConnection, 'providerId' | 'connectionId' | 'expectedLogin' | 'domain'>,
		kind: 'issue' | 'installation',
		isHostSessionCurrent?: () => boolean,
	) {
		const selectionCurrent = await this.configuredIntegrationService
			.captureConfiguredConnection(options.providerId, options.connectionId)
			.catch(() => null);
		if (selectionCurrent === null) return { ok: false, reason: 'unknown' } as const;

		const target = await this.getGitHubWriteConnection(options, kind);
		if (this._disposed) return { ok: false, reason: 'no-connection' } as const;
		if (!target.ok) return target;
		if (!selectionCurrent?.()) return { ok: false, reason: 'no-connection' } as const;

		return {
			...target,
			isCurrent: () => selectionCurrent() && (isHostSessionCurrent == null || isHostSessionCurrent()),
		} as const;
	}

	private async withGitHubMetadataConnection<
		T extends GitHubCommentConnection & { expectedLogin: string; installationOrigin?: string },
		R extends { ok: true } | { ok: false; reason: string },
	>(
		options: T,
		isHostSessionCurrent: (() => boolean) | undefined,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		write: boolean,
		run: (api: GitHubMetadataSession, input: T) => Promise<R>,
	): Promise<R | Extract<IssueWriteResult, { ok: false }>> {
		const input = cloneIssueInput(options);
		if (typeof input?.expectedLogin !== 'string') {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}
		if (input.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && input.domain === undefined) {
			return { ok: false, reason: 'unsupported', mutationDispatched: false };
		}

		const target = await this.getGitHubInstallationConnection(input, write, isHostSessionCurrent);
		if (!target.ok) return { ...target, mutationDispatched: false };

		const result = await target.integration.withMetadataSession(
			target.input,
			target.isCurrent,
			captureCurrency,
			api => run(api, target.input),
		);
		const origin = target.input.installationOrigin;
		return result.ok && origin != null ? { ...result, installationOrigin: origin } : result;
	}

	resolveGitHubPullRequestMetadata(
		options: GitHubPullRequestMetadataOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestMetadataResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			resolveMetadata({ ...api.metadata, assignees: api.assignees, labels: api.labels }, input),
		);
	}

	async writeGitHubPullRequestMetadata(
		options: GitHubPullRequestMetadataWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestMetadataWriteResult> {
		const result = await this.withGitHubMetadataConnection(
			options,
			isHostSessionCurrent,
			captureCurrency,
			true,
			(api, input) => writeMetadata({ ...api.metadata, assignees: api.assignees, labels: api.labels }, input),
		);
		if (result.ok || result.mutationDispatched !== false) {
			this.ctx.cache.deletePullRequests();
		}

		return result;
	}

	listGitHubIssueAssignableUsers(
		options: GitHubIssueAssignableUsersOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssignableUsersResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.assignees.list(input),
		);
	}

	resolveGitHubIssueAssignees(
		options: GitHubIssueAssigneesResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssigneesResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.assignees.resolve(input),
		);
	}

	writeGitHubIssueAssignees(
		options: GitHubIssueAssigneesWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueAssigneesResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, true, (api, input) =>
			api.assignees.write(input),
		);
	}

	listGitHubIssueLabels(
		options: GitHubIssueLabelsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsListResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.labels.list(input),
		);
	}

	resolveGitHubIssueLabels(
		options: GitHubIssueLabelsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.labels.resolve(input),
		);
	}

	writeGitHubIssueLabels(
		options: GitHubIssueLabelsWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueLabelsResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, true, (api, input) =>
			api.labels.write(input),
		);
	}

	listGitHubIssueMilestones(
		options: GitHubIssueMilestonesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestonesListResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.milestones.list(input),
		);
	}

	resolveGitHubIssueMilestone(
		options: GitHubIssueMilestoneResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestoneResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, false, (api, input) =>
			api.milestones.resolve(input),
		);
	}

	writeGitHubIssueMilestone(
		options: GitHubIssueMilestoneWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueMilestoneResult> {
		return this.withGitHubMetadataConnection(options, isHostSessionCurrent, captureCurrency, true, (api, input) =>
			api.milestones.write(input),
		);
	}

	listGitHubIssueProjects(
		options: GitHubIssueProjectsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectsListResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.projects.list(input)),
		);
	}

	resolveGitHubIssueProject(
		options: GitHubIssueProjectResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.projects.resolve(input),
			),
		);
	}

	writeGitHubIssueProject(
		options: GitHubIssueProjectWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectWriteResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.projects.write(input)),
		);
	}

	resolveGitHubIssueProjectStatus(
		options: GitHubIssueProjectStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.projects.resolveStatus(input),
			),
		);
	}

	writeGitHubIssueProjectStatus(
		options: GitHubIssueProjectStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.projects.writeStatus(input),
			),
		);
	}

	resolveGitHubIssueProjectFields(
		options: GitHubIssueProjectFieldsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectFieldsResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.projects.resolveFields(input),
			),
		);
	}

	writeGitHubIssueProjectField(
		options: GitHubIssueProjectFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueProjectFieldsResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.projects.writeField(input),
			),
		);
	}

	listGitHubPullRequestProjects(
		options: GitHubPullRequestProjectsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectsListResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.list(input),
			),
		);
	}

	resolveGitHubPullRequestProject(
		options: GitHubPullRequestProjectResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.resolve(input),
			),
		);
	}

	writeGitHubPullRequestProject(
		options: GitHubPullRequestProjectWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectWriteResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.write(input),
			),
		);
	}

	resolveGitHubPullRequestProjectStatus(
		options: GitHubPullRequestProjectStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.resolveStatus(input),
			),
		);
	}

	writeGitHubPullRequestProjectStatus(
		options: GitHubPullRequestProjectStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.writeStatus(input),
			),
		);
	}

	resolveGitHubPullRequestProjectFields(
		options: GitHubPullRequestProjectFieldsResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectFieldsResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.resolveFields(input),
			),
		);
	}

	writeGitHubPullRequestProjectField(
		options: GitHubPullRequestProjectFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubPullRequestProjectFieldsResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.pullRequestProjects.writeField(input),
			),
		);
	}

	listGitHubIssueStatuses(
		options: GitHubIssueStatusesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusesListResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.statuses.list(input)),
		);
	}

	resolveGitHubIssueStatus(
		options: GitHubIssueStatusResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api =>
				api.statuses.resolve(input),
			),
		);
	}

	writeGitHubIssueStatus(
		options: GitHubIssueStatusWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueStatusResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.statuses.write(input)),
		);
	}

	listGitHubIssueFields(
		options: GitHubIssueFieldsListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldsListResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.fields.list(input)),
		);
	}

	resolveGitHubIssueField(
		options: GitHubIssueFieldResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.fields.resolve(input)),
		);
	}

	writeGitHubIssueField(
		options: GitHubIssueFieldWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueFieldResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.fields.write(input)),
		);
	}

	listGitHubIssueTypes(
		options: GitHubIssueTypesListOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypesListResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.types.list(input)),
		);
	}

	resolveGitHubIssueType(
		options: GitHubIssueTypeResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypeResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.types.resolve(input)),
		);
	}

	writeGitHubIssueType(
		options: GitHubIssueTypeWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueTypeResult> {
		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.types.write(input)),
		);
	}

	private async withGitHubIssueConnection<
		T extends IssueRelationshipConnection & { expectedLogin: string },
		R extends { ok: boolean },
	>(
		options: T,
		isHostSessionCurrent: (() => boolean) | undefined,
		run: (integration: GitHubIntegration, input: T, isCurrent: () => boolean) => Promise<R>,
	): Promise<R | Extract<IssueWriteResult, { ok: false }>> {
		if (options == null || typeof options.expectedLogin !== 'string') {
			return { ok: false, reason: 'invalid-input', mutationDispatched: false };
		}

		const input = structuredClone(options);
		const target = await this.getGitHubIssueConnection(input, isHostSessionCurrent);
		if (!target.ok) return { ...target, mutationDispatched: false };

		return run(target.integration, input, target.isCurrent);
	}

	async getGitHubIssueClonePrefill(
		options: GitHubIssueClonePrefillOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<GitHubIssueClonePrefillResult> {
		if (
			!isIssuePin(options?.source, false) ||
			!options?.destination ||
			!isGitHubIssueRepository(options.destination)
		) {
			return { ok: false, reason: 'invalid-input' };
		}

		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, captureCurrency, api => api.clonePrefill(input)),
		);
	}

	async listGitHubIssueTemplates(
		options: GitHubIssueTemplatesOptions,
		isHostSessionCurrent?: () => boolean,
	): Promise<GitHubIssueTemplatesResult> {
		if (options == null || !isGitHubIssueRepository(options)) return { ok: false, reason: 'invalid-input' };

		return this.withGitHubIssueConnection(options, isHostSessionCurrent, (integration, input, isCurrent) =>
			integration.withIssueSelectionSession(input, isCurrent, undefined, api => api.templates(input)),
		);
	}

	async writeIssue(options: IssueWriteOptions, isHostSessionCurrent?: () => boolean): Promise<IssueWriteResult> {
		if (options?.action !== 'create' && options?.action !== 'edit' && options?.action !== 'set-state') {
			return { ok: false, reason: 'invalid-input' };
		}

		if ('clone' in options && options.clone !== undefined) {
			const input = cloneIssueInput(options);
			if (
				input?.action !== 'create' ||
				!input.clone ||
				input.template !== undefined ||
				typeof input.expectedLogin !== 'string'
			) {
				return { ok: false, reason: 'invalid-input', mutationDispatched: false };
			}

			return this.mutateIssue(input, isHostSessionCurrent);
		}

		if ('template' in options && options.template !== undefined) {
			if (options.action !== 'create' || typeof options.expectedLogin !== 'string') {
				return { ok: false, reason: 'invalid-input', mutationDispatched: false };
			}

			const input = { ...options, template: { ...options.template } };
			return this.mutateIssue(input, isHostSessionCurrent);
		}

		return this.mutateIssue({ ...options });
	}

	async deleteIssue(options: IssueDeleteOptions): Promise<IssueWriteResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		return this.mutateIssue({ ...options, action: 'delete' });
	}

	async resolveIssueWriteTarget(options: IssueWriteTargetOptions): Promise<IssueWriteTargetResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const result = await this.mutateIssue({ ...options, action: 'resolve' });
		return result.ok ? { ok: true, nodeId: result.issue.nodeId, issue: result.issue } : result;
	}

	private async mutateIssue(
		options:
			| IssueWriteOptions
			| (IssueDeleteOptions & { action: 'delete' })
			| (IssueWriteTargetOptions & { action: 'resolve' }),
		isHostSessionCurrent?: () => boolean,
	): Promise<IssueWriteResult> {
		const prefilled =
			options.action === 'create' && (options.template !== undefined || options.clone !== undefined);
		const connection = prefilled
			? await this.getGitHubIssueConnection(options, isHostSessionCurrent)
			: await this.getGitHubWriteConnection(options, 'issue');
		if (!connection.ok) {
			return prefilled ||
				(connection.reason === 'unknown' &&
					options.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise)
				? { ...connection, mutationDispatched: false }
				: connection;
		}

		return connection.integration.mutateIssue(options.connectionId, options, {
			expectedLogin: options.expectedLogin,
			installationOrigin: 'installationOrigin' in connection ? connection.installationOrigin : undefined,
			isCurrent: 'isCurrent' in connection ? connection.isCurrent : undefined,
		});
	}

	private async getGitHubWriteConnection(
		{ providerId, connectionId, domain, expectedLogin }: Omit<PullRequestCreateCapabilityOptions, 'owner' | 'repo'>,
		kind: 'issue' | 'pull-request' | 'installation',
	): Promise<
		| { ok: true; integration: GitHubIntegration | GitHubEnterpriseIntegration; installationOrigin?: string }
		| { ok: false; reason: 'unsupported' | 'invalid-input' | 'no-connection' | 'unknown' }
	> {
		const enterprise = providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
		const requiresOrigin = enterprise && kind !== 'issue';
		if (!enterprise && providerId !== GitCloudHostIntegrationId.GitHub) return { ok: false, reason: 'unsupported' };
		if (typeof connectionId !== 'string' || !connectionId.trim()) return { ok: false, reason: 'invalid-input' };

		if (
			(expectedLogin !== undefined || requiresOrigin) &&
			(typeof expectedLogin !== 'string' || !expectedLogin || expectedLogin !== expectedLogin.trim())
		) {
			return { ok: false, reason: 'invalid-input' };
		}

		if (requiresOrigin) {
			const url = typeof domain === 'string' && /^https?:\/\//i.test(domain) ? URL.parse(domain) : null;
			if (url == null || url.href !== `${url.origin}/` || /^(?:api\.)?github\.com\.?$/i.test(url.hostname)) {
				return { ok: false, reason: 'invalid-input' };
			}
		}

		const host = typeof domain === 'string' ? hostFromDomain(domain) : undefined;
		if (
			enterprise
				? !host || host === 'github.com' || host === 'api.github.com'
				: domain != null &&
					(typeof domain !== 'string' || !matchesInstallationOrigin(domain, 'https://github.com'))
		) {
			return { ok: false, reason: 'invalid-input' };
		}

		const connection = this.getConfigured(providerId).find(c => c.id === connectionId);
		if (connection == null) return { ok: false, reason: 'no-connection' };

		const configuredDomain = connection.baseUrl ?? connection.domain;
		let installationOrigin: string | undefined;
		if (enterprise) {
			const stored =
				connection.baseUrl == null && configuredDomain != null
					? await this.configuredIntegrationService
							.peekStoredSession(providerId, connectionId, connection.cloud, configuredDomain)
							.catch(() => undefined)
					: undefined;
			const sessionDomain = connection.baseUrl ?? stored?.baseUrl ?? stored?.domain ?? configuredDomain;
			const base = requiresOrigin
				? getGitHubEnterpriseWriteOrigin(sessionDomain, stored?.protocol)
				: baseUrlFromDomain(sessionDomain, stored?.protocol);
			if (typeof domain !== 'string' || base == null || !matchesInstallationOrigin(domain, base)) {
				return { ok: false, reason: 'no-connection' };
			}

			installationOrigin = new URL(base).origin;
		}

		const integration = await (
			providerId === GitCloudHostIntegrationId.GitHub
				? this.get(providerId)
				: configuredDomain != null
					? this.get(providerId, configuredDomain)
					: Promise.resolve(undefined)
		).catch(() => undefined);
		return integration != null
			? { ok: true, integration: integration, installationOrigin: installationOrigin }
			: { ok: false, reason: 'unknown' };
	}

	async resolvePullRequestWriteTarget(options: PullRequestWriteTargetOptions): Promise<PullRequestWriteTargetResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.resolvePullRequestWriteTarget(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async getPullRequestCreateCapability(
		options: PullRequestCreateCapabilityOptions,
	): Promise<PullRequestCreateCapabilityResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.getPullRequestCreateCapability(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async writePullRequest(options: PullRequestWriteOptions): Promise<PullRequestWriteResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.writePullRequest(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async getPullRequestDiff(options: PullRequestDiffOptions): Promise<PullRequestDiffResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		if (input.providerId !== GitCloudHostIntegrationId.GitHub) return { ok: false, reason: 'unsupported' };

		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.getPullRequestDiff(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
				})
			: connection;
	}

	async getPullRequestReviews(options: PullRequestReviewsOptions): Promise<PullRequestReviewsResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };
		if (options.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && options.domain == null) {
			return { ok: false, reason: 'unsupported' };
		}

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.getPullRequestReviews(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async writePullRequestReview(options: PullRequestReviewWriteOptions): Promise<PullRequestReviewWriteResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };
		if (options.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && options.domain == null) {
			return { ok: false, reason: 'unsupported' };
		}

		const input = { ...options };
		if (input.action === 'submit' && Array.isArray(input.comments)) {
			input.comments = Array.from(input.comments, comment => ({ ...comment }));
		}
		if (
			(input.action === 'start-pending' ||
				input.action === 'edit-review' ||
				input.action === 'edit-comment' ||
				input.action === 'delete-comment' ||
				'expectedPendingReview' in input) &&
			input.providerId !== GitCloudHostIntegrationId.GitHub
		) {
			return { ok: false, reason: 'unsupported' };
		}

		if (input.action === 'add-pending-comment') {
			input.comment = { ...input.comment };
		}
		if ('expectedAnchor' in input) {
			input.expectedAnchor = { ...input.expectedAnchor };
		}
		if ('expectedPendingReview' in input) {
			if (!Array.isArray(input.expectedPendingReview?.comments)) return { ok: false, reason: 'invalid-input' };

			input.expectedPendingReview = {
				...input.expectedPendingReview,
				comments: Array.from(input.expectedPendingReview.comments, comment => ({ ...comment })),
			};
		}

		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.writePullRequestReview(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async getPullRequestReviewRequests(
		options: PullRequestReviewRequestsOptions,
	): Promise<PullRequestReviewRequestsResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.getPullRequestReviewRequests(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async listPullRequestReviewRequestOptions(
		options: PullRequestReviewRequestOptionsQuery,
	): Promise<PullRequestReviewRequestOptionsResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.listPullRequestReviewRequestOptions(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	async writePullRequestReviewRequests(
		options: PullRequestReviewRequestWriteOptions,
	): Promise<PullRequestReviewRequestWriteResult> {
		if (options == null) return { ok: false, reason: 'invalid-input' };

		if (options.providerId === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise) {
			return { ok: false, reason: 'unsupported' };
		}

		const input = { ...options };
		const connection = await this.getGitHubWriteConnection(input, 'pull-request');
		return connection.ok
			? connection.integration.writePullRequestReviewRequests(input.connectionId, input, {
					expectedLogin: input.expectedLogin,
					installationOrigin: connection.installationOrigin,
				})
			: connection;
	}

	/**
	 * Resolves a repository from a remote URL to its provider identity, using core-gitlens' remote matcher
	 * plus the provider's `getRepo` (the equivalent of `gk repo resolve`). Supports every provider whose
	 * client exposes `getRepo`. Per-request outcomes preserve the distinctions consumers need for their
	 * canonicalization policy.
	 */
	async resolveRepository(options: {
		providerId?: IntegrationIds;
		remoteUrl: string;
		host?: string;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain used to select the integration instance. Used only when the requested
		 * connection has no configured domain; it must come from the trusted authentication configuration, not
		 * repository or remote data.
		 */
		domain?: string;
	}): Promise<ResolveRepositoryResult> {
		return resolveRepository(this, options);
	}

	/**
	 * Who the connection is signed in as — "who am I on this provider" — for a git host or issue tracker alike.
	 * Goes through {@link Integration.getCurrentAccount}'s own cache, so this and whatever else warms it (see
	 * `IntegrationManagerCacheProvider.getCurrentAccount`) stay one cache.
	 */
	async getCurrentAccount(options: {
		providerId: IntegrationIds;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	}): Promise<CurrentAccountResult> {
		return getCurrentAccount(this, options);
	}

	/** {@link RepositoryResolutionContext} seam: the user's `remotes` configs, for the remote matcher. */
	getRemoteConfigs(): readonly IntegrationsRemoteConfig[] {
		return this.ctx.config.getRemoteConfigs();
	}

	/** {@link RepositoryResolutionContext} seam: instance lookup by host, for the cloud-host resolution branch. */
	getIntegrationForDomain(id: IntegrationIds, domain: string | undefined): Promise<Integration | undefined> {
		return this.get(id, domain);
	}

	// #endregion ProviderBackend surface (#5438)

	private _ignoreSSLErrors = new Map<string, boolean | 'force'>();
	ignoreSSLErrors(integration: GitHostIntegration | { id: IntegrationIds; domain?: string }): boolean | 'force' {
		if (this.ctx.http.isWeb) return false;

		// Key by id + domain: the config lookup is domain-scoped, so a value computed for one self-managed
		// domain must not be reused for another domain of the same provider.
		const cacheKey = `${integration.id}:${integration.domain ?? ''}`;
		let ignoreSSLErrors = this._ignoreSSLErrors.get(cacheKey);
		if (ignoreSSLErrors === undefined) {
			// Normalize both sides to a RemoteProviderId before comparing: a lowercased config type
			// (e.g. `AzureDevOps` → `azuredevops`, `BitbucketServer` → `bitbucketserver`) does not equal the
			// integration id (`azureDevOps`, `bitbucket-server`), so a plain `toLowerCase()` compare misses them.
			const integrationRemoteType = remoteProviderTypeForIntegration(integration.id);
			const cfg = this.ctx.config.getRemoteConfigs().find(remote => {
				if (integration.domain == null || integrationRemoteType == null) return false;
				if (remoteProviderTypeForConfig(remote.type) !== integrationRemoteType) return false;
				// Match domain- and regex-based remotes alike, so `ignoreSSLErrors` applies to a regex-configured
				// self-managed host too (mirrors the matcher's own regex handling).
				if (remote.domain != null) return remote.domain === integration.domain;

				// Truthy (not just non-null): an empty regex would compile to a match-everything pattern.
				if (remote.regex) {
					try {
						return new RegExp(remote.regex, 'i').test(integration.domain);
					} catch {
						return false;
					}
				}
				return false;
			});
			ignoreSSLErrors = cfg?.ignoreSSLErrors ?? false;
			this._ignoreSSLErrors.set(cacheKey, ignoreSSLErrors);
		}

		return ignoreSSLErrors;
	}

	@debug()
	async manageCloudIntegrations(source?: Source): Promise<void> {
		this.ctx.hooks?.connection?.onManaged?.(source);

		// The host owns the GK-Dev manage interaction (sign-in if needed, open settings, wait for the user
		// to return); it resolves `true` once they're back, then we re-sync + report.
		if (!(await this.ctx.account.openManagement(source))) return;

		const connected = await this.syncCloudIntegrations(true);
		this.ctx.hooks?.connection?.onCompleted?.(
			{
				integrationIds: undefined,
				connectedIntegrationIds: connected != null ? [...connected.values()] : undefined,
			},
			source,
		);
	}

	@debug()
	async reset(): Promise<void> {
		for (const integration of this._integrations.values()) {
			await integration.reset();
		}

		await this.authenticationService.reset();
		await this.ctx.storage.deleteWithPrefix('provider:authentication:skip');
		queueMicrotask(() => void this.syncCloudIntegrations(true));
	}

	supports(remoteProviderId: RemoteProviderId): boolean {
		return convertRemoteProviderIdToIntegrationId(remoteProviderId) != null;
	}

	private onAuthenticationSessionsChanged(e: AuthenticationSessionsChangeEvent) {
		for (const integration of this._integrations.values()) {
			if (e.provider.id === integration.authProvider.id) {
				integration.refresh();
			}
		}
	}

	private onIntegrationConnectionChanged(e: {
		integration: IntegrationBase;
		key: string;
		reason: 'connected' | 'disconnected';
	}): void {
		const { integration, key, reason } = e;

		if (reason === 'connected') {
			// Only fire events if the key is being connected for the first time
			if (this._connectedCache.has(key)) return;

			this._connectedCache.add(key);
		} else {
			// Probably shouldn't bother to fire the event if we don't already think we are connected, but better to be safe
			// if (!_connectedCache.has(key)) return;

			this._connectedCache.delete(key);
		}

		const connected = reason === 'connected';
		if (integration.type === 'git') {
			this.ctx.hooks?.connection?.onStateChanged?.({
				id: integration.id,
				key: key,
				connected: connected,
				kind: isSupportedCloudIntegrationId(integration.id) ? 'hosting' : 'remote',
			});
		} else {
			this.ctx.hooks?.connection?.onStateChanged?.({
				id: integration.id,
				key: key,
				connected: connected,
				kind: 'issue',
			});
		}

		setTimeout(() => this._onDidChangeConnectionState.fire({ key: key, reason: reason }), 250);
	}

	private async onSubscriptionChanged() {
		const mark = this.configuredIntegrationService.beginCloudSync();
		if ((await this.ctx.account.getAccount()) == null) {
			try {
				await this.retireCloudAccount(mark);
			} catch (ex) {
				Logger.error(ex, 'IntegrationService.onSubscriptionChanged');
			}
		}
	}

	private async retireCloudAccount(mark: number): Promise<void> {
		const logout = await this.configuredIntegrationService.retireCloudAccount(mark);
		if (!this._disposed && logout?.isCurrent()) {
			this.ctx.hooks?.connection?.onConnectedChanged?.({ integrationIds: [] });
		}
	}

	private onUserCheckedIn(e?: { force?: boolean }) {
		void this.syncCloudIntegrations(Boolean(e?.force));
	}

	private _providersApi: Promise<ProvidersApi> | undefined;
	private async getProvidersApi() {
		if (this._disposed) throw new CancellationError();

		if (this._providersApi == null) {
			const authenticationService = this.authenticationService;
			const apis = authenticationService.apis;
			const load = async () => {
				const { ProvidersApi } = await import(
					/* webpackChunkName: "integrations" */ './providers/providersApi.js'
				);
				if (this._disposed) throw new CancellationError();

				const api = new ProvidersApi(
					authenticationService,
					apis.azureWorkItemStates,
					apis.azureWorkItemDescriptions,
				);
				if (this._disposed) {
					api.dispose();
					throw new CancellationError();
				}

				this._apiDisposables.push(api);
				return api;
			};

			// Never keep a rejected promise cached: a single failure (a module-resolution error, a transient
			// construction failure) would otherwise poison every `ProvidersApi` read for the lifetime of the
			// service, so consumers get instant empty results with no way to recover short of a restart.
			const loading = (this._providersApi = load());
			void loading.catch(() => {
				// Only clear our own attempt, so a newer load already in flight isn't dropped
				if (this._providersApi === loading) {
					this._providersApi = undefined;
				}
			});
		}

		return this._providersApi;
	}

	private getCached<T extends IntegrationIds>(id: T, domain?: string): IntegrationById<T> | undefined {
		return this._integrations.get(this.getCacheKey(id, domain)) as IntegrationById<T> | undefined;
	}

	private getCacheKey(id: IntegrationIds, domain?: string): IntegrationKey {
		return isSelfManagedHostIntegrationId(id) ? (`${id}:${domain}` as const) : id;
	}

	private async *getSupportedCloudIntegrations(
		domainsById: Map<IntegrationIds, Set<string>>,
	): AsyncIterable<Integration> {
		for (const id of getSupportedCloudIntegrationIds()) {
			if (isCloudSelfManagedHostIntegrationId(id)) {
				const domains = new Set(domainsById.get(id) ?? []);
				for (const domain of this.configuredIntegrationService
					.getConfigured(id, { cloud: true })
					.map(c => c.domain)
					.filter((domain): domain is string => domain != null && domain.length > 0)) {
					domains.add(hostFromDomain(domain) ?? domain);
				}

				if (domains.size !== 0) {
					for (const domain of domains) {
						const integration = await this.get(id, domain);
						if (integration != null) {
							yield integration;
						}
					}

					continue;
				}

				// Try getting whatever we have now because we will need to disconnect.
				const integration = await this.get(id, undefined);
				if (integration != null) {
					yield integration;
				}

				continue;
			}

			const integration = await this.get(id);
			if (integration != null) {
				yield integration;
			}
		}
	}

	private getCloudConnectionState(
		integration: Integration,
		connectedIntegrations: Set<IntegrationIds>,
		domainsById: Map<IntegrationIds, Set<string>>,
	): 'connected' | 'disconnected' {
		if (isCloudSelfManagedHostIntegrationId(integration.id)) {
			const host = hostFromDomain(integration.domain) ?? integration.domain;
			return domainsById.get(integration.id)?.has(host) ? 'connected' : 'disconnected';
		}

		return connectedIntegrations.has(integration.id) ? 'connected' : 'disconnected';
	}

	private findCachedById<T extends IntegrationIds>(id: T): IntegrationById<T> | undefined {
		const cached = this._integrations.get(id as IntegrationKey);
		if (cached != null) return cached as IntegrationById<T>;

		const key = `${id}:`;
		for (const [k, integration] of this._integrations) {
			if (k.startsWith(key)) {
				return integration as IntegrationById<T>;
			}
		}
		return undefined;
	}

	private getCachedForDomain<T extends IntegrationIds>(id: T, domain?: string): IntegrationById<T> | undefined {
		return isSelfManagedHostIntegrationId(id) ? this.getCached(id, domain) : this.findCachedById(id);
	}

	onSessionPublishing(
		id: IntegrationIds,
		publication: SessionPublication,
		domains: readonly (string | undefined)[],
	): void {
		const notified = new Set<Integration>();
		for (const domain of domains) {
			const integration = this.getCachedForDomain(
				id,
				domain == null ? domain : (hostFromDomain(domain) ?? domain),
			);
			if (integration == null || notified.has(integration)) continue;

			notified.add(integration);
			integration.onSessionPublishing(publication);
		}
	}

	private isUnprovenRepoint(id: IntegrationIds, connection: CloudIntegrationConnection & { id: string }): boolean {
		const current = this.configuredIntegrationService
			.getConfigured(id, { cloud: true })
			.find(c => c.id === connection.id)?.baseUrl;
		return (
			current != null && Boolean(connection.domain?.trim()) && !sameConfiguredBaseUrl(current, connection.domain)
		);
	}

	private getConfiguredCloudConnection(id: IntegrationIds, connectionId: string): ConfiguredIntegrationDescriptor {
		const connection = this.configuredIntegrationService
			.getConfigured(id, { cloud: true })
			.find(c => c.id === connectionId);
		if (connection == null) {
			throw new Error(`Connection '${connectionId}' is not configured for '${id}'`);
		}
		return connection;
	}

	private getConfiguredConnectionDomain(id: IntegrationIds, connectionId: string): string | undefined {
		if (!isSelfManagedHostIntegrationId(id)) return undefined;
		return this.configuredIntegrationService.getConfigured(id).find(c => c.id === connectionId)?.domain;
	}

	private getCloudPrimaryConnectionIdsByDomain(id: IntegrationIds): Map<string | undefined, string> {
		const primaryByDomain = new Map<string | undefined, string>();
		const fallbackByDomain = new Map<string | undefined, string>();

		for (const descriptor of this.configuredIntegrationService.getConfigured(id, { cloud: true })) {
			const domain = isSelfManagedHostIntegrationId(id)
				? (hostFromDomain(descriptor.domain) ?? descriptor.domain)
				: undefined;
			if (!fallbackByDomain.has(domain)) {
				fallbackByDomain.set(domain, descriptor.id);
			}
			if (descriptor.primary && !primaryByDomain.has(domain)) {
				primaryByDomain.set(domain, descriptor.id);
			}
		}

		for (const [domain, connectionId] of fallbackByDomain) {
			if (!primaryByDomain.has(domain)) {
				primaryByDomain.set(domain, connectionId);
			}
		}

		return primaryByDomain;
	}

	private cloudSyncQueue: Promise<void> = Promise.resolve();

	private syncCloudIntegrations(forceConnect: boolean): Promise<Set<IntegrationIds> | undefined> {
		return this.queueCloudSync(forceConnect, this.configuredIntegrationService.lastCloudLogout);
	}

	@gate()
	private queueCloudSync(forceConnect: boolean, lastLogout: number): Promise<Set<IntegrationIds> | undefined> {
		const result = this.cloudSyncQueue.then(() =>
			this.configuredIntegrationService.lastCloudLogout === lastLogout
				? this.syncCloudIntegrationsCore(forceConnect)
				: undefined,
		);
		this.cloudSyncQueue = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	@trace()
	private async syncCloudIntegrationsCore(forceConnect: boolean): Promise<Set<IntegrationIds> | undefined> {
		const scope = getScopedLogger();
		const connectedIntegrations = new Set<IntegrationIds>();
		const domainsById = new Map<IntegrationIds, Set<string>>();
		const connectionsById = new Map<IntegrationIds, CloudIntegrationConnection[]>();

		const listMark = this.configuredIntegrationService.beginCloudSync();
		const account = await this.ctx.account.getAccount();
		if (this._disposed) return;
		if (account == null) {
			await this.retireCloudAccount(listMark);
			return connectedIntegrations;
		}

		const connections = await this.authenticationService.cloudIntegrations.getConnections();
		if (connections == null) return;

		for (const p of connections) {
			const integrationId = toIntegrationId[p.provider];
			if (integrationId == null) continue;

			connectedIntegrations.add(integrationId);

			const list = connectionsById.get(integrationId);
			if (list != null) {
				list.push(p);
			} else {
				connectionsById.set(integrationId, [p]);
			}

			if (p.domain?.length > 0) {
				const host = hostFromDomain(p.domain);
				if (host != null) {
					let domains = domainsById.get(integrationId);
					if (domains == null) {
						domains = new Set<string>();
						domainsById.set(integrationId, domains);
					}
					domains.add(host);
				} else {
					scope?.warn(`Invalid domain for ${integrationId} integration: ${p.domain}. Ignoring.`);
				}
			}
		}

		if ((await this.ctx.account.getAccount())?.id !== account.id || this._disposed) return;

		const authority = await this.configuredIntegrationService.acceptCloudSync(listMark, connectionsById);
		const currentConnections = () =>
			new Set(
				this.configuredIntegrationService.getConfigured(undefined, { cloud: true }).map(c => c.integrationId),
			);
		if (authority == null) return currentConnections();

		const integrations: Integration[] = [];
		for await (const integration of this.getSupportedCloudIntegrations(domainsById)) {
			integrations.push(integration);
		}
		if (!authority.isCurrent()) return currentConnections();

		await Promise.all(
			integrations.map(integration =>
				integration.syncListedCloudConnection(
					this.getCloudConnectionState(integration, connectedIntegrations, domainsById),
					forceConnect,
					authority,
				),
			),
		);
		if (!authority.isCurrent()) return currentConnections();

		// Persist every account when the backend advertises per-connection identity (multi-account). This
		// is a strict no-op for backends that return a single, id-less connection per provider.
		await Promise.all(
			Array.from(connectionsById, ([integrationId, connections]) =>
				this.reconcileCloudConnections(integrationId, connections, forceConnect, authority),
			),
		);

		if (!authority.isCurrent()) return currentConnections();

		for (const integration of integrations) {
			if (this.configuredIntegrationService.hasNewCloudConnection(integration.id, integration.domain, listMark)) {
				connectedIntegrations.add(integration.id);
			}
		}

		this.ctx.hooks?.connection?.onConnectedChanged?.({
			integrationIds: [...connectedIntegrations.values()],
		});

		return connectedIntegrations;
	}

	/**
	 * Whether the user has locally disconnected this provider/host. Mirrors the integration model's
	 * `connected:${key}` workspace flag (key = id for cloud, `${id}:${domain}` for self-managed), which is
	 * set to `false` on a local disconnect and cleared on (re)connect.
	 */
	private isLocallyDisconnected(id: IntegrationIds, host: string | undefined): boolean {
		const key = isSelfManagedHostIntegrationId(id) ? `connected:${id}:${host ?? ''}` : `connected:${id}`;
		return this.ctx.storage.getWorkspace<boolean>(key) === false;
	}

	/**
	 * Reconciles the locally stored connections for a provider with what the backend reports, so that
	 * multiple accounts on the same provider coexist. Only engages when the backend provides
	 * per-connection ids; otherwise the single-connection flow above already handled the primary.
	 */
	private async reconcileCloudConnections(
		id: IntegrationIds,
		connections: CloudIntegrationConnection[],
		forceConnect: boolean,
		authority: CloudIntegrationSync,
	): Promise<void> {
		const scope = getScopedLogger();

		const identified = connections.filter((c): c is CloudIntegrationConnection & { id: string } => c.id != null);
		if (identified.length === 0) return;

		// Capture the effective primary before any mutation (sync store, prune-driven promotion, or the
		// backend primary selection below) so we can tell whether it actually changed. The prune step can
		// promote a secondary to primary via removeConfigured, so sampling this after pruning would miss it.
		const primaryBefore = this.getCloudPrimaryConnectionIdsByDomain(id);

		const cloudIntegrations = this.authenticationService.cloudIntegrations;

		// Fetch + store each connection's session so getConfigured() reflects every account.
		const syncedIds = new Set<string>();
		const syncEligibleIds = new Set<string>();
		const syncedPrimaryIdsByDomain = new Map<string | undefined, string>();
		// Snapshot existing cloud descriptors by id once, so the per-connection account-name lookup below is
		// O(1) instead of re-filtering the whole configured list each iteration (O(n²) with multi-account).
		// Each backend connection id is processed once, so reading the pre-loop snapshot is sufficient.
		const existingById = new Map(
			this.configuredIntegrationService.getConfigured(id, { cloud: true }).map(c => [c.id, c]),
		);
		const liveIds = new Set(identified.map(c => c.id));
		const pruneCandidates = [...existingById.values()].filter(c => !liveIds.has(c.id));
		// Hosts whose connection was re-pointed to a different address this cycle. Fetching and storing the new
		// session is not enough on its own: a warm integration holds its own `_session`, so it would keep
		// addressing the old path until something unrelated made it re-resolve.
		const repointedDomains = new Set<string | undefined>();
		// Taken before the token fetches: a disconnect or a removed connection meanwhile refuses their store below.
		const signOutMark = this.configuredIntegrationService.getSignOutMark();
		const preparedConnections = await Promise.all(
			identified.map(async connection => {
				// The wire `domain` is usually a full URL, though cloud providers can return a bare host.
				// Self-managed integrations are keyed/constructed by host.
				const host = hostFromDomain(connection.domain);

				// Self-managed connections are keyed by host, so an unparseable/empty domain would store the
				// session and descriptor under an empty host — producing ambiguous keys (`connected:<id>:`) that
				// break later resolution and local-disconnect checks. Skip such a connection rather than corrupt
				// state; cloud providers key off their canonical domain and are unaffected.
				if (isSelfManagedHostIntegrationId(id) && !host) {
					scope?.warn(`Skipping connection '${connection.id}' for ${id}: unresolved host from domain`);
					return undefined;
				}

				// Don't resurrect a connection the user disconnected locally: a host "disconnect" only clears
				// local state (the backend still lists the token), so without this the next non-forced sync would
				// re-store the secret/config. A forced reconnect clears this flag (in the sync loop above) before
				// reconcile runs, so it proceeds normally.
				if (this.isLocallyDisconnected(id, host)) return undefined;

				syncEligibleIds.add(connection.id);

				// On a routine (non-forced) check-in, skip the token fetch + secret write for a connection we
				// already have stored and that hasn't expired: nothing to refresh, so avoid the extra GK API
				// traffic and secret churn. Still treat it as synced (so it doesn't trip the prune guard) and
				// record its primary below. Forced syncs, new connections, expired tokens and connections stored
				// without their workspace fall through and fetch as before.
				// A re-pointed connection is NOT unchanged, even though the token is still good: `host` is
				// normalized, so a backend connection moved to a different context path on the same host looks
				// identical by domain and would keep every read on the stale path until expiry. Compare the
				// addresses the two actually carry and fall through to the fetch when they disagree.
				const cached = existingById.get(connection.id);
				// A wire domain that is absent says nothing about the address, so it is not a move — only a
				// domain the backend actually reported can disagree with the stored one.
				const baseUrlChanged =
					isSelfManagedHostIntegrationId(id) &&
					Boolean(connection.domain?.trim()) &&
					!sameConfiguredBaseUrl(cached?.baseUrl, connection.domain);
				// Nor is one stored without its workspace: a token fetched outside this reconcile (the primary sync
				// above on a cold integration, or a read) is stored without one, and would otherwise stay so.
				const resourceMissing = carriesConnectionResource(id) && cached?.resourceId == null;
				if (
					!forceConnect &&
					cached != null &&
					!isDescriptorExpired(cached) &&
					!baseUrlChanged &&
					!resourceMissing
				) {
					return { kind: 'cached' as const, connection: connection, host: host };
				}

				if (baseUrlChanged && cached != null) {
					repointedDomains.add(host);
				}

				const fetchConnection = async () => {
					const session = await cloudIntegrations.getConnectionSession(id, undefined, connection.id);
					if (session == null) return undefined;
					if (
						this.configuredIntegrationService.serializesCredentialAcquisition(id) &&
						((session.id != null && session.id !== connection.id) ||
							(Boolean(session.domain?.trim()) &&
								!sameConfiguredBaseUrl(session.domain, connection.domain)))
					) {
						scope?.warn(
							`Skipping connection '${connection.id}' for ${id}: token issued for another connection`,
						);
						return undefined;
					}
					if (
						this.configuredIntegrationService.serializesCredentialAcquisition(id) &&
						!session.domain?.trim() &&
						this.isUnprovenRepoint(id, connection)
					) {
						scope?.warn(
							`Skipping connection '${connection.id}' for ${id}: token does not confirm its moved address`,
						);
						return undefined;
					}

					let providerSession = toProviderSession(id, connection, session, host, cached?.baseUrl);

					// Resolve a human-readable account handle with the same precedence as the gk CLI:
					// (1) the value the backend put on the connection, (2) a previously-resolved name cached in
					// our configured store (keyed by connection id), (3) a live provider-API lookup. This keeps
					// provider round-trips to the first sight of a connection; degrade to undefined on failure.
					const existing = existingById.get(connection.id);
					const accountName =
						normalizeAccountName(connection.accountName) ??
						normalizeAccountName(existing?.accountName) ??
						(await this.resolveAccountName(id, host, providerSession));
					if (accountName != null) {
						providerSession = {
							...providerSession,
							account: { ...providerSession.account, label: accountName },
						};
					}

					const resource = await this.resolveResource(id, host, providerSession);

					return {
						kind: 'fetched' as const,
						connection: connection,
						host: host,
						providerSession: providerSession,
						resource: resource,
					};
				};

				try {
					if (!this.configuredIntegrationService.serializesCredentialAcquisition(id)) {
						return await fetchConnection();
					}

					return await this.configuredIntegrationService.withCredentialAcquisition(
						id,
						connection.id,
						async () => {
							const acquisitionMark = this.configuredIntegrationService.getStoredWriteMark();
							const prepared = await fetchConnection();
							if (prepared == null) return undefined;

							const stored = await this.configuredIntegrationService.storeSession(
								id,
								prepared.providerSession,
								{
									signOutMark: signOutMark,
									acquisitionMark: acquisitionMark,
									sync: authority,
									resource: prepared.resource,
								},
							);
							return stored ? { ...prepared, kind: 'published' as const } : undefined;
						},
					);
				} catch (ex) {
					scope?.warn(
						`Failed to sync connection '${connection.id}' for ${id}: ${ex instanceof Error ? ex.message : String(ex)}`,
					);
					return undefined;
				}
			}),
		);

		// The remote work above is independent, but session persistence remains ordered because storage
		// implementations may update a shared configured-connections collection with read-modify-write.
		for (const prepared of preparedConnections) {
			if (!authority.isCurrent()) return;
			if (prepared == null) continue;

			if (
				prepared.kind === 'fetched' &&
				!(await this.configuredIntegrationService.storeSession(id, prepared.providerSession, {
					signOutMark: signOutMark,
					sync: authority,
					resource: prepared.resource,
				}))
			) {
				// A sign-out or credential replacement invalidated this fetch, so it cannot establish the primary or
				// count toward pruning.
				continue;
			}

			syncedIds.add(prepared.connection.id);
			if (prepared.connection.primary) {
				const domain = isSelfManagedHostIntegrationId(id) ? prepared.host : undefined;
				if (!syncedPrimaryIdsByDomain.has(domain)) {
					syncedPrimaryIdsByDomain.set(domain, prepared.connection.id);
				}
			}
		}

		// Prune stored cloud connections that no longer exist on the backend — but only when every backend
		// connection that should sync did sync this cycle. Otherwise a transient token fetch failure would
		// delete a still-valid connection with no replacement (e.g. a legacy single connection during the
		// backend id rollout); defer pruning to a later clean cycle. Deliberately skipped connections (local
		// disconnects or invalid self-managed hosts) don't block pruning of unrelated stale descriptors.
		// Scope deletes to cloud so a local PAT sharing the id survives.
		const prunedDomains = new Set<string | undefined>();
		if ([...syncEligibleIds].every(connectionId => syncedIds.has(connectionId))) {
			for (const descriptor of pruneCandidates) {
				const removed = await this.configuredIntegrationService.deleteStoredSessions(
					id,
					{ connectionId: descriptor.id, domain: descriptor.domain ?? '', cloud: true, scopes: [] },
					true,
					{ unobservedSince: authority.mark, sync: authority },
				);
				if (removed) {
					prunedDomains.add(isSelfManagedHostIntegrationId(id) ? descriptor.domain : undefined);
				}
			}
		}

		for (const [domain, connectionId] of syncedPrimaryIdsByDomain) {
			await this.configuredIntegrationService.setPrimaryConnection(id, connectionId, {
				sync: authority,
				domain: domain,
			});
		}
		if (!authority.isCurrent()) return;

		const primaryAfter = this.getCloudPrimaryConnectionIdsByDomain(id);
		const domains = new Set<string | undefined>(primaryBefore.keys());
		for (const domain of primaryAfter.keys()) {
			domains.add(domain);
		}
		for (const domain of prunedDomains) {
			domains.add(domain);
		}
		for (const domain of repointedDomains) {
			domains.add(domain);
		}
		for (const domain of domains) {
			if (
				primaryBefore.get(domain) === primaryAfter.get(domain) &&
				!prunedDomains.has(domain) &&
				!repointedDomains.has(domain)
			) {
				continue;
			}

			// Drops the in-memory session so the next read resolves the one just stored — which is what
			// carries the new address — and fires the change events a consumer needs to re-read.
			void this.getCachedForDomain(id, domain)?.switchConnection();
		}
	}

	/**
	 * Switches the default connection for a provider to `connectionId` (its backend token id). Performs
	 * the server-side primary switch first, then mirrors it locally and refreshes any warm model. Throws
	 * if the backend switch fails so the caller can surface it (local state stays untouched).
	 */
	async setPrimaryConnection(id: IntegrationIds, connectionId: string): Promise<void> {
		const connection = this.getConfiguredCloudConnection(id, connectionId);
		if (!(await this.authenticationService.cloudIntegrations.setPrimaryConnection(id, connectionId))) {
			throw new Error(`Failed to set primary connection '${connectionId}' for '${id}'`);
		}

		await this.configuredIntegrationService.setPrimaryConnection(id, connectionId);
		void this.getCachedForDomain(id, connection.domain)?.switchConnection();
	}

	/**
	 * Removes a single connection for a provider by its backend token id. The backend removes the
	 * connection (auto-promoting a secondary to primary when the removed one was primary); we then mirror
	 * that locally and refresh any warm model. Unlike {@link IntegrationBase.disconnect}, this targets one
	 * account. This always talks to the cloud backend, so the local mirror is cloud-scoped and preserves any
	 * local PAT that happens to share the same id.
	 * Throws if the backend delete fails so the caller can surface it (local state stays untouched).
	 */
	async deleteConnection(id: IntegrationIds, connectionId: string): Promise<void> {
		const connection = this.getConfiguredCloudConnection(id, connectionId);
		if (!(await this.authenticationService.cloudIntegrations.disconnectConnection(id, connectionId))) {
			throw new Error(`Failed to delete connection '${connectionId}' for '${id}'`);
		}

		await this.configuredIntegrationService.deleteConnection(id, connectionId, true);
		void this.getCachedForDomain(id, connection.domain)?.switchConnection();
	}

	/**
	 * Resolves the workspace a connection's token was granted for, asking the provider with that token every time the
	 * reconcile fetches it, which includes every sync while the connection has no workspace stored. Best-effort:
	 * undefined on any failure, in which case the stored pair is kept and the next fetch looks it up again.
	 */
	private async resolveResource(
		id: IntegrationIds,
		host: string | undefined,
		session: ProviderAuthenticationSession,
	): Promise<ConnectionResource | undefined> {
		// Skipping the rest keeps their token fetches free of an integration lookup.
		if (!carriesConnectionResource(id)) return undefined;

		const scope = getScopedLogger();
		try {
			const integration = await this.get(id, host);
			if (integration == null) return undefined;

			// Bounded: the sync awaits every connection, so a hung lookup must not stall the whole refresh.
			return await raceWithTimeout(integration.getProviderResourceForSession(session), resourceLookupTimeoutMs);
		} catch (ex) {
			scope?.warn(`Failed to resolve workspace for '${id}': ${ex instanceof Error ? ex.message : String(ex)}`);
			return undefined;
		}
	}

	/**
	 * Resolves a human-readable account handle (e.g. the GitHub login) for a connection by asking the
	 * provider API with that connection's token. The token backend doesn't expose it. Routes through the
	 * integration model so the correct provider API base URL (incl. self-managed domains) and auth type
	 * are used. Best-effort: returns undefined on any failure so callers degrade gracefully.
	 */
	private async resolveAccountName(
		id: IntegrationIds,
		host: string | undefined,
		session: ProviderAuthenticationSession,
	): Promise<string | undefined> {
		const scope = getScopedLogger();
		try {
			// Route through the integration so the correct provider API base URL (incl. the self-managed
			// host) and auth type are used. Cloud providers ignore the host.
			const integration = await this.get(id, host);
			const account = await integration?.getProviderAccountForSession(session);
			return account?.username ?? account?.name ?? undefined;
		} catch (ex) {
			scope?.warn(`Failed to resolve account name for '${id}': ${ex instanceof Error ? ex.message : String(ex)}`);
			return undefined;
		}
	}

	/**
	 * Forces a refresh of connected cloud integrations from the backend (equivalent to a "--sync" list),
	 * reconciling local state (multi-account connections, primary flags, account names) so a subsequent
	 * {@link getConfigured} reflects the latest server-side connections. Intended for consumers that need
	 * an up-to-date connection list on demand. Rejects when the authoritative backend connection list cannot
	 * be read, so callers never mistake stale local state for a successful refresh.
	 */
	async refreshConnections(): Promise<void> {
		const connected = await this.syncCloudIntegrations(true);
		if (connected == null) {
			throw new Error('Failed to refresh provider connections');
		}
	}
}

/** Internal factory used by the GitLens host and integration tests that need the full service surface. */
export function createIntegrationService(
	ctx: IntegrationServiceContext,
	writers?: IntegrationWriterFactories,
): IntegrationService {
	const configured = new ConfiguredIntegrationService(ctx);
	const cloud = new CloudIntegrationService(ctx);
	let service: IntegrationService;
	const auth = new IntegrationAuthenticationService(configured, ctx, () => service, cloud);
	service = new IntegrationService(auth, configured, ctx, writers);
	void purgeRetiredIntegrationStorage(ctx, configured);
	void purgeJiraDiscoveryStorage(ctx);
	return service;
}

const retiredIntegrationsStorageKey = 'integrations:migrated:cloudOnly';
async function purgeRetiredIntegrationStorage(
	ctx: IntegrationServiceContext,
	configured: ConfiguredIntegrationService,
): Promise<void> {
	if (ctx.storage.get<boolean>(retiredIntegrationsStorageKey)) return;

	try {
		await configured.purgeStoredConfiguration(['github-enterprise', 'gitlab-self-hosted']);
		await ctx.storage.store(retiredIntegrationsStorageKey, true);
	} catch {
		// Best-effort cleanup retries on the next startup while the migration flag remains unset.
	}
}

async function purgeJiraDiscoveryStorage(ctx: IntegrationServiceContext): Promise<void> {
	const key = 'integrations:migrated:jiraDiscovery';
	if (ctx.storage.get<boolean>(key)) return;

	try {
		await ctx.storage.deleteWithPrefix('jira:');
		await ctx.storage.store(key, true);
	} catch {
		// Retry on the next startup if storage is unavailable.
	}
}

function protocolFromDomain(domain: string | undefined): string | undefined {
	const value = domain?.trim();
	if (!value) return undefined;
	if (!/^[a-z][a-z\d+\-.]*:\/\//i.test(value)) return undefined;

	try {
		return new URL(value).protocol || undefined;
	} catch {
		return undefined;
	}
}

function normalizeAccountName(accountName: string | undefined): string | undefined {
	const value = accountName?.trim();
	return value ? value : undefined;
}

/** Whether the provider's connections carry a workspace (Linear only). */
function carriesConnectionResource(id: IntegrationIds): boolean {
	return id === IssuesCloudHostIntegrationId.Linear;
}

/**
 * Whether a stored connection descriptor's token has expired. A missing `expiresAt` is treated as
 * not-expired (non-expiring/legacy tokens, e.g. GitHub and self-managed cloud, carry no meaningful
 * expiry), matching the session-expiry checks elsewhere.
 */
function isDescriptorExpired(descriptor: ConfiguredIntegrationDescriptor): boolean {
	if (descriptor.expiresAt == null) return false;
	return new Date(descriptor.expiresAt).getTime() < Date.now();
}

function toProviderSession(
	id: IntegrationIds,
	connection: CloudIntegrationConnection & { id: string },
	session: {
		accessToken: string;
		expiresIn: number;
		scopes: string;
		type: CloudIntegrationConnection['type'];
		appKey?: string;
	},
	host: string | undefined,
	knownBaseUrl: string | undefined,
): ProviderAuthenticationSession {
	// GitHub, the cloud self-managed hosts, and Trello return `expiresIn: 0` for a non-expiring token; left
	// as 0 the session's `expiresAt` would be `now` and rejected as expired on the next read. Map it to the
	// maximum expiry (mirrors the auth provider's own guard).
	const expiresIn =
		session.expiresIn === 0 && isNonExpiringZeroTokenIntegrationId(id) ? maxSmallIntegerV8 : session.expiresIn;
	const protocol = protocolFromDomain(connection.domain);

	return {
		id: connection.id,
		accessToken: session.accessToken,
		account: { id: '', label: '' },
		scopes: session.scopes ? session.scopes.split(',') : [],
		cloud: true,
		type: session.type,
		expiresAt: new Date(expiresIn * 1000 + Date.now()),
		// Self-managed connections are keyed by their host; cloud providers use the canonical domain.
		domain: isSelfManagedHostIntegrationId(id) ? (host ?? '') : (providersMetadata[id]?.domain ?? ''),
		// `host` above dropped any context path, which is the right call for the key and the wrong one for the
		// address — so the wire domain is carried alongside it for whoever builds a request URL. A response
		// that reports no domain keeps whatever was already configured: it means the backend did not say, not
		// that the connection moved to the bare host.
		...(connection.domain ? { baseUrl: connection.domain } : knownBaseUrl ? { baseUrl: knownBaseUrl } : {}),
		...(protocol != null ? { protocol: protocol } : {}),
		// Carried for providers whose client needs an app key alongside the token (e.g. Trello).
		...(session.appKey != null ? { appKey: session.appKey } : {}),
	};
}

function validateIssuePage<T extends IssueActivityResult | IssueParticipantsResult>(
	input: IssueParticipantsOptions,
	result: T,
): T | IssueRelationshipFailure {
	if (!result.ok) return result;
	if (
		result.viewer.login.toLowerCase() !== input.expectedLogin.toLowerCase() ||
		(input.expectedViewerId !== undefined && input.expectedViewerId !== result.viewer.nodeId)
	) {
		return { ok: false, reason: 'no-connection' };
	}
	if (input.expectedRepositoryId !== undefined && input.expectedRepositoryId !== result.issueRepositoryId) {
		return { ok: false, reason: 'conflict' };
	}

	return result;
}
