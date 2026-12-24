import type {
	GitHubClosingReferenceOrigin,
	GitHubClosingReferencesResult,
	GitHubGetClosingReferencesInput,
	GitHubGetIssueLinksInput,
	GitHubGetIssueRelationshipsInput,
	GitHubIssueLinkRelation,
	GitHubIssueLinksResult,
	GitHubIssueRelationshipFailure,
	GitHubIssueRelationshipPin,
	GitHubIssueRelationshipReceipt,
	GitHubIssueRelationshipsResult,
	GitHubLinkedBranchesResult,
	GitHubPrepareLinkedBranchInput,
	GitHubPrepareLinkedBranchResult,
	GitHubPullRequestReferenceReceipt,
	GitHubWriteClosingReferenceInput,
	GitHubWriteClosingReferenceResult,
	GitHubWriteIssueLinkInput,
	GitHubWriteIssueLinkResult,
	GitHubWriteIssueRelationshipInput,
	GitHubWriteIssueRelationshipResult,
	GitHubWriteLinkedBranchInput,
	GitHubWriteLinkedBranchResult,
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
export type IssueRelationshipsOptions = IssueRelationshipConnection & GitHubGetIssueRelationshipsInput;
export type IssueRelationshipsResult =
	| (Extract<GitHubIssueRelationshipsResult, { ok: true }> & { connectionProof: string })
	| IssueRelationshipFailure;

type Add = Extract<GitHubWriteIssueRelationshipInput, { action: 'add' }>;
export type IssueRelationshipWriteOptions = IssueRelationshipConnection &
	(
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
