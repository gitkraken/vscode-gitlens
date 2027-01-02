import type {
	GitHubClosingReferenceOrigin,
	GitHubClosingReferencesResult,
	GitHubGetClosingReferencesInput,
	GitHubGetIssueActivityInput,
	GitHubGetIssueArtifactInput,
	GitHubGetIssueArtifactsInput,
	GitHubGetIssueCommentInput,
	GitHubGetIssueCommentsInput,
	GitHubGetIssueConversationInput,
	GitHubGetIssueLinksInput,
	GitHubGetIssueNotificationsInput,
	GitHubGetIssueReactionsInput,
	GitHubGetIssueRelationshipsInput,
	GitHubGetIssueSubscriptionInput,
	GitHubGetIssueTransferInput,
	GitHubGetPullRequestCommentInput,
	GitHubGetPullRequestCommentsInput,
	GitHubGetPullRequestConversationInput,
	GitHubGetPullRequestNotificationInput,
	GitHubGetPullRequestReactionsInput,
	GitHubIssueActivity,
	GitHubIssueActivityResult,
	GitHubIssueArtifactFailure,
	GitHubIssueArtifactPin,
	GitHubIssueArtifactReceipt,
	GitHubIssueArtifactResult,
	GitHubIssueArtifactScope,
	GitHubIssueArtifactsResult,
	GitHubIssueArtifactType,
	GitHubIssueArtifactVersion,
	GitHubIssueCommentFailure,
	GitHubIssueCommentMinimizeReason,
	GitHubIssueCommentModerationFailure,
	GitHubIssueCommentModerationResult,
	GitHubIssueCommentPin,
	GitHubIssueCommentReceipt,
	GitHubIssueCommentResult,
	GitHubIssueCommentsResult,
	GitHubIssueConversationFailure,
	GitHubIssueConversationResult,
	GitHubIssueLinkRelation,
	GitHubIssueLinksResult,
	GitHubIssueLockReason,
	GitHubIssueNotification,
	GitHubIssueNotificationsResult,
	GitHubIssueParticipant,
	GitHubIssueParticipantsResult,
	GitHubIssueReaction,
	GitHubIssueReactionFailure,
	GitHubIssueReactionsResult,
	GitHubIssueRelationshipFailure,
	GitHubIssueRelationshipPin,
	GitHubIssueRelationshipReceipt,
	GitHubIssueRelationshipsResult,
	GitHubIssueSubscription,
	GitHubIssueSubscriptionFailure,
	GitHubIssueSubscriptionResult,
	GitHubIssueTransferBlocker,
	GitHubIssueTransferFailure,
	GitHubIssueTransferRepository,
	GitHubIssueTransferResult,
	GitHubIssueTransferTwin,
	GitHubLinkedBranchesResult,
	GitHubPrepareIssueArtifactInput,
	GitHubPrepareIssueArtifactResult,
	GitHubPrepareIssueCommentInput,
	GitHubPrepareIssueCommentModerationInput,
	GitHubPrepareIssueCommentModerationResult,
	GitHubPrepareIssueCommentResult,
	GitHubPrepareIssueConversationInput,
	GitHubPrepareIssueConversationResult,
	GitHubPrepareIssueNotificationResult,
	GitHubPrepareIssueReactionInput,
	GitHubPrepareIssueReactionResult,
	GitHubPrepareIssueSubscriptionInput,
	GitHubPrepareIssueSubscriptionResult,
	GitHubPrepareIssueTransferInput,
	GitHubPrepareIssueTransferResult,
	GitHubPrepareLinkedBranchInput,
	GitHubPrepareLinkedBranchResult,
	GitHubPreparePullRequestCommentInput,
	GitHubPreparePullRequestCommentResult,
	GitHubPreparePullRequestConversationInput,
	GitHubPreparePullRequestConversationResult,
	GitHubPreparePullRequestNotificationInput,
	GitHubPreparePullRequestNotificationResult,
	GitHubPreparePullRequestReactionInput,
	GitHubPreparePullRequestReactionResult,
	GitHubPullRequestCommentResult,
	GitHubPullRequestCommentsResult,
	GitHubPullRequestConversationResult,
	GitHubPullRequestNotificationResult,
	GitHubPullRequestReactionsResult,
	GitHubPullRequestReferenceReceipt,
	GitHubResolveTransferredIssueInput,
	GitHubResolveTransferredIssueResult,
	GitHubWriteClosingReferenceInput,
	GitHubWriteClosingReferenceResult,
	GitHubWriteIssueArtifactInput,
	GitHubWriteIssueArtifactResult,
	GitHubWriteIssueCommentInput,
	GitHubWriteIssueCommentModerationInput,
	GitHubWriteIssueCommentModerationResult,
	GitHubWriteIssueCommentResult,
	GitHubWriteIssueConversationInput,
	GitHubWriteIssueConversationResult,
	GitHubWriteIssueLinkInput,
	GitHubWriteIssueLinkResult,
	GitHubWriteIssueNotificationInput,
	GitHubWriteIssueNotificationResult,
	GitHubWriteIssueReactionInput,
	GitHubWriteIssueReactionResult,
	GitHubWriteIssueRelationshipInput,
	GitHubWriteIssueRelationshipResult,
	GitHubWriteIssueSubscriptionInput,
	GitHubWriteIssueSubscriptionResult,
	GitHubWriteIssueTransferInput,
	GitHubWriteIssueTransferResult,
	GitHubWriteLinkedBranchInput,
	GitHubWriteLinkedBranchResult,
	GitHubWritePullRequestCommentInput,
	GitHubWritePullRequestCommentResult,
	GitHubWritePullRequestConversationInput,
	GitHubWritePullRequestConversationResult,
	GitHubWritePullRequestNotificationInput,
	GitHubWritePullRequestNotificationResult,
	GitHubWritePullRequestReactionInput,
	GitHubWritePullRequestReactionResult,
} from '@gitkraken/provider-apis/providers';
import type { IntegrationIds } from '../constants.js';

export type CaptureRelationshipCurrency = (isCurrent: () => boolean) => void;

export type IssueRelationshipConnection = {
	providerId: IntegrationIds;
	connectionId: string;
	expectedLogin?: string;
	expectedConnectionProof?: string;
};

export type IssueRelationshipPin = GitHubIssueRelationshipPin;
export type IssueRelationshipReceipt = GitHubIssueRelationshipReceipt;
export type IssueRelationshipFailure = GitHubIssueRelationshipFailure;
type RelationshipTarget = IssueRelationshipConnection & { domain?: string; installationOrigin?: string };
export type IssueRelationshipsOptions = RelationshipTarget & GitHubGetIssueRelationshipsInput;
export type IssueRelationshipsResult =
	| (Extract<GitHubIssueRelationshipsResult, { ok: true }> & {
			connectionProof: string;
			installationOrigin?: string;
			accountId?: string;
	  })
	| IssueRelationshipFailure;

type Add = Extract<GitHubWriteIssueRelationshipInput, { action: 'add' }>;
export type IssueRelationshipWriteOptions = RelationshipTarget & { expectedAccountId?: string } & (
		| Exclude<GitHubWriteIssueRelationshipInput, Add>
		| (Add &
				(
					| { replaceParent?: undefined }
					| { replaceParent: IssueRelationshipPin; expectedConnectionProof: string }
				))
	);
export type IssueRelationshipWriteResult = GitHubWriteIssueRelationshipResult;

export type IssueLinkRelation = GitHubIssueLinkRelation;
export type IssueLinksOptions = IssueRelationshipConnection & GitHubGetIssueLinksInput;
export type IssueLinksResult =
	| (Extract<GitHubIssueLinksResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;
export type IssueLinkWriteOptions = IssueRelationshipConnection & GitHubWriteIssueLinkInput;
export type IssueLinkWriteResult = GitHubWriteIssueLinkResult;

export type ClosingReferenceOrigin = GitHubClosingReferenceOrigin;
export type PullRequestReferenceReceipt = GitHubPullRequestReferenceReceipt;
export type ClosingReferencesOptions = IssueRelationshipConnection & GitHubGetClosingReferencesInput;
export type ClosingReferencesResult =
	| (Extract<GitHubClosingReferencesResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;
export type ClosingReferenceWriteOptions = IssueRelationshipConnection & GitHubWriteClosingReferenceInput;
export type ClosingReferenceWriteResult = GitHubWriteClosingReferenceResult;

export type LinkedBranchesOptions = IssueRelationshipConnection & GitHubGetIssueRelationshipsInput;
export type LinkedBranchesResult =
	| (Extract<GitHubLinkedBranchesResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;
export type LinkedBranchPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareLinkedBranchInput & { expectedLogin: string };
export type LinkedBranchPrepareResult =
	| (Extract<GitHubPrepareLinkedBranchResult, { ok: true }> & { connectionProof: string })
	| Extract<GitHubPrepareLinkedBranchResult, { ok: false }>;
export type LinkedBranchWriteOptions = IssueRelationshipConnection &
	GitHubWriteLinkedBranchInput & {
		expectedLogin: string;
		expectedConnectionProof: string;
	};
export type LinkedBranchWriteResult = GitHubWriteLinkedBranchResult;

export type IssueParticipant = GitHubIssueParticipant;
export type IssueActivity = GitHubIssueActivity;
type IssuePageConnection = IssueRelationshipConnection & {
	expectedLogin: string;
	expectedRepositoryId?: string;
	expectedViewerId?: string;
};
export type IssueParticipantsOptions = IssuePageConnection & GitHubGetIssueRelationshipsInput;
export type IssueActivityOptions = IssuePageConnection & GitHubGetIssueActivityInput;
export type IssueParticipantsResult =
	| (Extract<GitHubIssueParticipantsResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;
export type IssueActivityResult =
	| (Extract<GitHubIssueActivityResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;

export type GitHubCommentConnection = IssueRelationshipConnection & {
	domain?: string;
};

export type IssueCommentsOptions = GitHubCommentConnection & GitHubGetIssueCommentsInput;
export type IssueCommentReceipt = GitHubIssueCommentReceipt;
export type IssueCommentPin = GitHubIssueCommentPin;
export type IssueCommentFailure = GitHubIssueCommentFailure;
export type IssueCommentsResult =
	| (Extract<GitHubIssueCommentsResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type IssueCommentOptions = GitHubCommentConnection & GitHubGetIssueCommentInput;
export type IssueCommentResult =
	| (Extract<GitHubIssueCommentResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type IssueCommentPrepareOptions = GitHubCommentConnection &
	GitHubPrepareIssueCommentInput & { expectedLogin: string };
export type IssueCommentPrepareResult =
	| (Extract<GitHubPrepareIssueCommentResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type IssueCommentWriteOptions = GitHubCommentConnection &
	GitHubWriteIssueCommentInput & {
		expectedLogin: string;
		expectedConnectionProof: string;
	};
export type IssueCommentWriteResult = GitHubWriteIssueCommentResult;

export type IssueArtifactType = GitHubIssueArtifactType;
export type IssueArtifactReceipt = GitHubIssueArtifactReceipt;
export type IssueArtifactVersion = GitHubIssueArtifactVersion;
export type IssueArtifactPin = GitHubIssueArtifactPin;
export type IssueArtifactScope = GitHubIssueArtifactScope;
export type IssueArtifactFailure = GitHubIssueArtifactFailure;
export type IssueArtifactsOptions = IssueRelationshipConnection & GitHubGetIssueArtifactsInput;
export type IssueArtifactsResult =
	| (Extract<GitHubIssueArtifactsResult, { ok: true }> & { connectionProof: string })
	| IssueArtifactFailure;
export type IssueArtifactOptions = IssueRelationshipConnection & GitHubGetIssueArtifactInput;
export type IssueArtifactResult =
	| (Extract<GitHubIssueArtifactResult, { ok: true }> & { connectionProof: string })
	| IssueArtifactFailure;
export type IssueArtifactPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueArtifactInput & { expectedLogin: string };
export type IssueArtifactPrepareResult =
	| (Extract<GitHubPrepareIssueArtifactResult, { ok: true }> & { connectionProof: string })
	| IssueArtifactFailure;
export type IssueArtifactWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueArtifactInput & {
		expectedLogin: string;
		expectedConnectionProof: string;
	};
export type IssueArtifactWriteResult = GitHubWriteIssueArtifactResult;

export type IssueNotification = GitHubIssueNotification;
export type IssueNotificationsOptions = IssueRelationshipConnection &
	GitHubGetIssueNotificationsInput & { expectedLogin: string; expectedViewerId?: string };
export type IssueNotificationsResult = GitHubIssueNotificationsResult;
export type IssueNotificationPrepareOptions = IssueRelationshipConnection &
	GitHubWriteIssueNotificationInput & { expectedLogin: string };
export type IssueNotificationPrepareResult = GitHubPrepareIssueNotificationResult;
export type IssueNotificationWriteOptions = IssueNotificationPrepareOptions & { expectedConnectionProof: string };
export type IssueNotificationWriteResult = GitHubWriteIssueNotificationResult;

export type IssueReaction = GitHubIssueReaction;
export type IssueReactionFailure = GitHubIssueReactionFailure;
export type IssueReactionsOptions = IssueRelationshipConnection & GitHubGetIssueReactionsInput;
export type IssueReactionsResult = GitHubIssueReactionsResult;
export type IssueReactionPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueReactionInput & { expectedLogin: string };
export type IssueReactionPrepareResult = GitHubPrepareIssueReactionResult;
export type IssueReactionWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueReactionInput & { expectedLogin: string; expectedConnectionProof: string };
export type IssueReactionWriteResult = GitHubWriteIssueReactionResult;

export type IssueCommentMinimizeReason = GitHubIssueCommentMinimizeReason;
export type IssueCommentModerationFailure = GitHubIssueCommentModerationFailure;
export type IssueCommentModerationOptions = IssueRelationshipConnection & GitHubGetIssueCommentInput;
export type IssueCommentModerationResult = GitHubIssueCommentModerationResult;
export type IssueCommentModerationPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueCommentModerationInput & { expectedLogin: string };
export type IssueCommentModerationPrepareResult = GitHubPrepareIssueCommentModerationResult;
export type IssueCommentModerationWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueCommentModerationInput & { expectedLogin: string; expectedConnectionProof: string };
export type IssueCommentModerationWriteResult = GitHubWriteIssueCommentModerationResult;

export type IssueLockReason = GitHubIssueLockReason;
export type IssueConversationFailure = GitHubIssueConversationFailure;
export type IssueConversationOptions = IssueRelationshipConnection & GitHubGetIssueConversationInput;
export type IssueConversationResult = GitHubIssueConversationResult;
export type IssueConversationPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueConversationInput & { expectedLogin: string };
export type IssueConversationPrepareResult = GitHubPrepareIssueConversationResult;
export type IssueConversationWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueConversationInput & { expectedLogin: string; expectedConnectionProof: string };
export type IssueConversationWriteResult = GitHubWriteIssueConversationResult;

export type IssueTransferBlocker = GitHubIssueTransferBlocker;
export type IssueTransferFailure = GitHubIssueTransferFailure;
export type IssueTransferRepository = GitHubIssueTransferRepository;
export type IssueTransferTwin = GitHubIssueTransferTwin;
export type IssueTransferOptions = IssueRelationshipConnection & GitHubGetIssueTransferInput;
export type IssueTransferResult = GitHubIssueTransferResult;
export type IssueTransferPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueTransferInput & { expectedLogin: string };
export type IssueTransferPrepareResult = GitHubPrepareIssueTransferResult;
export type IssueTransferWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueTransferInput & { expectedLogin: string; expectedConnectionProof: string };
export type IssueTransferWriteResult = GitHubWriteIssueTransferResult;
export type IssueTransferResolveOptions = IssueRelationshipConnection & GitHubResolveTransferredIssueInput;
export type IssueTransferResolveResult = GitHubResolveTransferredIssueResult;

export type IssueSubscription = GitHubIssueSubscription;
export type IssueSubscriptionFailure = GitHubIssueSubscriptionFailure;
export type IssueSubscriptionOptions = IssueRelationshipConnection & GitHubGetIssueSubscriptionInput;
export type IssueSubscriptionResult = GitHubIssueSubscriptionResult;
export type IssueSubscriptionPrepareOptions = IssueRelationshipConnection &
	GitHubPrepareIssueSubscriptionInput & { expectedLogin: string };
export type IssueSubscriptionPrepareResult = GitHubPrepareIssueSubscriptionResult;
export type IssueSubscriptionWriteOptions = IssueRelationshipConnection &
	GitHubWriteIssueSubscriptionInput & { expectedLogin: string; expectedConnectionProof: string };
export type IssueSubscriptionWriteResult = GitHubWriteIssueSubscriptionResult;

type PullRequestViewer = IssueRelationshipConnection & { expectedLogin: string };
export type PullRequestCommentsOptions = GitHubCommentConnection & GitHubGetPullRequestCommentsInput;
export type PullRequestCommentsResult =
	| (Extract<GitHubPullRequestCommentsResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type PullRequestCommentOptions = GitHubCommentConnection & GitHubGetPullRequestCommentInput;
export type PullRequestCommentResult =
	| (Extract<GitHubPullRequestCommentResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type PullRequestCommentPrepareOptions = GitHubCommentConnection &
	GitHubPreparePullRequestCommentInput & { expectedLogin: string };
export type PullRequestCommentPrepareResult =
	| (Extract<GitHubPreparePullRequestCommentResult, { ok: true }> & { connectionProof: string })
	| IssueCommentFailure;
export type PullRequestCommentWriteOptions = GitHubCommentConnection &
	GitHubWritePullRequestCommentInput & { expectedLogin: string; expectedConnectionProof: string };
export type PullRequestCommentWriteResult = GitHubWritePullRequestCommentResult;

export type PullRequestReactionsOptions = IssueRelationshipConnection & GitHubGetPullRequestReactionsInput;
export type PullRequestReactionsResult = GitHubPullRequestReactionsResult;
export type PullRequestReactionPrepareOptions = PullRequestViewer & GitHubPreparePullRequestReactionInput;
export type PullRequestReactionPrepareResult = GitHubPreparePullRequestReactionResult;
export type PullRequestReactionWriteOptions = PullRequestViewer &
	GitHubWritePullRequestReactionInput & { expectedConnectionProof: string };
export type PullRequestReactionWriteResult = GitHubWritePullRequestReactionResult;

export type PullRequestConversationOptions = IssueRelationshipConnection & GitHubGetPullRequestConversationInput;
export type PullRequestConversationResult = GitHubPullRequestConversationResult;
export type PullRequestConversationPrepareOptions = PullRequestViewer & GitHubPreparePullRequestConversationInput;
export type PullRequestConversationPrepareResult = GitHubPreparePullRequestConversationResult;
export type PullRequestConversationWriteOptions = PullRequestViewer &
	GitHubWritePullRequestConversationInput & { expectedConnectionProof: string };
export type PullRequestConversationWriteResult = GitHubWritePullRequestConversationResult;

export type PullRequestNotificationOptions = PullRequestViewer & GitHubGetPullRequestNotificationInput;
export type PullRequestNotificationResult = GitHubPullRequestNotificationResult;
export type PullRequestNotificationPrepareOptions = PullRequestViewer & GitHubPreparePullRequestNotificationInput;
export type PullRequestNotificationPrepareResult = GitHubPreparePullRequestNotificationResult;
export type PullRequestNotificationWriteOptions = PullRequestViewer &
	GitHubWritePullRequestNotificationInput & {
		expectedConnectionProof: string;
	};
export type PullRequestNotificationWriteResult = GitHubWritePullRequestNotificationResult;
