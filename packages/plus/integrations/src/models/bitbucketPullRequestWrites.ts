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
	| { kind: 'unavailable'; reason: BitbucketPullRequestWriteFailure['reason'] };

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
	  }
	| BitbucketPullRequestWriteFailure;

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
			pullRequest: BitbucketWrittenPullRequest;
	  }
	| BitbucketPullRequestWriteFailure;
