import type { GitCloudHostIntegrationId } from '../constants.js';

export type BitbucketPullRequestMergeStrategy =
	| 'merge_commit'
	| 'squash'
	| 'fast_forward'
	| 'squash_fast_forward'
	| 'rebase_fast_forward'
	| 'rebase_merge';

export type BitbucketPullRequestRepository = {
	/** The workspace UUID, including braces. */
	workspaceId: string;
	workspaceSlug: string;
	/** The repository UUID, including braces. */
	repositoryId: string;
	repositorySlug: string;
	fullName: string;
};

export type BitbucketWrittenPullRequest = {
	repository: BitbucketPullRequestRepository;
	number: number;
	url: string;
	title: string;
	description: string;
	state: 'open' | 'merged' | 'declined' | 'superseded';
	draft: boolean;
	queued: boolean;
	/** Whether the source branch lives in another repository, such as a fork. */
	isCrossRepository: boolean;
	sourceBranch: string;
	targetBranch: string;
	/** Full commit SHAs of the live branch tips, present only where Core read them. */
	sourceSha?: string;
	targetSha?: string;
};

export type BitbucketPullRequestWriteFailure = {
	ok: false;
	reason:
		| 'unsupported'
		| 'no-connection'
		| 'forbidden'
		| 'not-found'
		| 'invalid-input'
		| 'rate-limit'
		| 'conflict'
		| 'policy-blocked'
		| 'source-changed'
		| 'target-changed'
		| 'unknown'
		| 'outcome-unknown';
};

/** A create or merge this manager dispatched without a known outcome, which blocks more writes to its destination. */
export type BitbucketUnsettledPullRequestWrite = Readonly<
	{
		/** Opaque; names this attempt for {@link BitbucketPullRequestWriteReleaseOptions}. */
		attemptId: string;
		/** The account that dispatched it. */
		accountId: string;
		/** When it was dispatched, in milliseconds since the epoch. */
		dispatchedAt: number;
	} & (
		| { action: 'create'; sourceBranch: string; targetBranch: string; pullRequestNumber?: number }
		| { action: 'merge'; number: number; mergeTaskId?: string }
	)
>;

export type BitbucketPullRequestCreateCapabilityOptions = {
	providerId?: GitCloudHostIntegrationId.Bitbucket;
	connectionId: string;
	/** A workspace slug or the workspace UUID including braces. */
	workspace: string;
	/** A repository slug or the repository UUID including braces. */
	repository: string;
	expectedAccountId?: string;
};

export type BitbucketPullRequestCreateCapabilityResult =
	| {
			ok: true;
			accountId: string;
			repository: BitbucketPullRequestRepository;
			defaultBranch?: string;
	  }
	| BitbucketPullRequestWriteFailure;

export type BitbucketPullRequestWriteTargetOptions = BitbucketPullRequestCreateCapabilityOptions & { number: number };

export type BitbucketPullRequestMergeCapability =
	| {
			kind: 'available';
			strategies: BitbucketPullRequestMergeStrategy[];
			defaultStrategy?: BitbucketPullRequestMergeStrategy;
	  }
	| {
			kind: 'unavailable';
			reason: BitbucketPullRequestWriteFailure['reason'];
			/** The earlier merge Core still holds unsettled, while the pull request is open. */
			unsettled?: BitbucketUnsettledPullRequestWrite;
	  };

export type BitbucketPullRequestWriteTargetResult =
	| {
			ok: true;
			accountId: string;
			pullRequest: BitbucketWrittenPullRequest;
			capabilities: {
				edit: boolean;
				decline: boolean;
				/** SEE: https://support.atlassian.com/bitbucket-cloud/docs/decline-a-pull-request/ (no reopen). */
				reopen: false;
				merge: BitbucketPullRequestMergeCapability;
			};
	  }
	| BitbucketPullRequestWriteFailure;

export type BitbucketPullRequestWriteAction =
	| { action: 'create'; sourceBranch: string; targetBranch: string; title: string; description?: string }
	| { action: 'edit'; number: number; title?: string; description?: string }
	| { action: 'decline'; number: number }
	| {
			action: 'merge';
			number: number;
			strategy: BitbucketPullRequestMergeStrategy;
			expectedSourceBranch: string;
			expectedTargetBranch: string;
			expectedSourceSha: string;
			expectedTargetSha: string;
	  };

export type BitbucketPullRequestWriteOptions = {
	providerId?: GitCloudHostIntegrationId.Bitbucket;
	connectionId: string;
	expectedAccountId: string;
	/** The workspace UUID including braces. */
	workspaceId: string;
	/** The repository UUID including braces. */
	repositoryId: string;
} & BitbucketPullRequestWriteAction;

export type BitbucketPullRequestWriteResult =
	| {
			ok: true;
			status: 'created' | 'updated' | 'declined' | 'merged';
			pullRequest: BitbucketWrittenPullRequest;
	  }
	| {
			ok: true;
			status: 'pending';
			pullRequest: BitbucketWrittenPullRequest;
			/** The merge task Bitbucket named in its `202` answer, for {@link BitbucketPullRequestMergeStatusOptions}. */
			mergeTaskId?: string;
			/** This merge, which Core now holds unsettled until its task or the pull request settles it. */
			unsettled: BitbucketUnsettledPullRequestWrite;
	  }
	| (BitbucketPullRequestWriteFailure & {
			/** With `outcome-unknown`, the write to this destination Core holds unsettled, this one or an earlier one. */
			unsettled?: BitbucketUnsettledPullRequestWrite;
	  });

export type BitbucketPullRequestMergeStatusOptions = {
	providerId?: GitCloudHostIntegrationId.Bitbucket;
	connectionId: string;
	expectedAccountId: string;
	/** The workspace UUID including braces. */
	workspaceId: string;
	/** The repository UUID including braces. */
	repositoryId: string;
	number: number;
	mergeTaskId: string;
	/** The branches and source commit the merge was approved for. */
	expectedSourceBranch: string;
	expectedTargetBranch: string;
	expectedSourceSha: string;
};

export type BitbucketPullRequestMergeStatusResult =
	| { ok: true; status: 'merged' | 'pending'; pullRequest: BitbucketWrittenPullRequest }
	| {
			ok: true;
			status: 'failed';
			reason: BitbucketPullRequestWriteFailure['reason'];
			/** The pull request as read after the task, absent when that read failed. */
			pullRequest?: BitbucketWrittenPullRequest;
	  }
	| BitbucketPullRequestWriteFailure;

export type BitbucketPullRequestWriteReleaseOptions = {
	providerId?: GitCloudHostIntegrationId.Bitbucket;
	connectionId: string;
	expectedAccountId: string;
	/** The workspace UUID including braces. */
	workspaceId: string;
	/** The repository UUID including braces. */
	repositoryId: string;
	/** The {@link BitbucketUnsettledPullRequestWrite.attemptId} a person confirmed never reached Bitbucket. */
	attemptId: string;
} & (
	| { action: 'create'; sourceBranch: string }
	| {
			action: 'merge';
			number: number;
			/** The attempt's merge task, when the host kept one Core no longer holds. */
			mergeTaskId?: string;
	  }
);

export type BitbucketPullRequestWriteReleaseResult =
	| ({
			ok: true;
			/** Whether Core held this attempt and no longer does. */
			released: boolean;
	  } & (
			| {
					/** The reread found no open pull request from the create's branch. */
					observed: 'no-open-pull-request';
			  }
			| {
					/**
					 * The reread found the pull request the create's receipt named open, the merge's pull request still
					 * open with no queued or decided task, or a pull request of the attempt no longer open.
					 */
					observed: 'pull-request-open' | 'pull-request-closed';
					/**
					 * The pull request as the reread found it, when its number and branches are the attempt's; absent
					 * when they differ or when the read to show it fails or finds it no longer open.
					 */
					pullRequest?: BitbucketWrittenPullRequest;
			  }
	  ))
	| (BitbucketPullRequestWriteFailure & {
			/**
			 * With `conflict` for a create, the open pull request from its branch that is not the one its receipt
			 * named, when the reread could show it; Core keeps holding the attempt.
			 */
			pullRequest?: BitbucketWrittenPullRequest;
			/**
			 * With `conflict` or `invalid-input`, the attempt Core holds for this destination when the release named
			 * another `attemptId` (release with its `attemptId`) or `mergeTaskId` (release with its `mergeTaskId`, or none).
			 * Only for the account that dispatched it; another account gets the refusal without it.
			 */
			unsettled?: BitbucketUnsettledPullRequestWrite;
	  });
