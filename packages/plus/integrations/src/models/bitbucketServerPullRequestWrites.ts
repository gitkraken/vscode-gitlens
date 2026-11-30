import type { GitSelfManagedHostIntegrationId } from '../constants.js';

export type BitbucketServerPullRequestWriteScope = {
	providerId: GitSelfManagedHostIntegrationId.BitbucketServer;
	connectionId: string;
	/** Used only when the connection has no configured domain; it must come from trusted authentication configuration. */
	domain?: string;
	/** The selected connection's installation URL or configured domain, including any context path. */
	baseUrl: string;
	projectKey: string;
	repositorySlug: string;
	/** The numeric Bitbucket user id, as a string: the id the read path reports for the connection's account. */
	expectedAccountId?: string;
};

export type BitbucketServerPullRequestRepository = {
	providerId: GitSelfManagedHostIntegrationId.BitbucketServer;
	connectionId: string;
	baseUrl: string;
	/** The installation's version, from `application-properties`. */
	serverVersion: string;
	projectId: number;
	projectKey: string;
	repositoryId: number;
	repositorySlug: string;
	repositoryName: string;
};

export type BitbucketServerWrittenPullRequest = {
	repository: BitbucketServerPullRequestRepository;
	number: number;
	/** The optimistic-locking version every edit, decline, reopen, merge and delete must name. */
	version: number;
	url: string;
	title: string;
	description: string;
	state: 'open' | 'declined' | 'merged';
	draft: boolean;
	/** Whether the source branch lives in another repository, such as a fork. */
	isCrossRepository: boolean;
	/** The author's Bitbucket user id. */
	authorId?: string;
	sourceBranch: string;
	targetBranch: string;
	/** The commits the pull request was last rescoped to, as Bitbucket reports them. */
	sourceSha?: string;
	targetSha?: string;
};

export type BitbucketServerPullRequestVeto = { summary: string; detail?: string };

export type BitbucketServerPullRequestWriteFailure = {
	ok: false;
	reason:
		| 'unsupported'
		| 'no-connection'
		| 'forbidden'
		| 'not-found'
		| 'invalid-input'
		| 'rate-limit'
		| 'conflict'
		| 'stale-version'
		| 'policy-blocked'
		| 'source-changed'
		| 'target-changed'
		| 'unknown'
		| 'outcome-unknown';
};

export type BitbucketServerPullRequestCreateCapabilityResult =
	| {
			ok: true;
			accountId: string;
			repository: BitbucketServerPullRequestRepository;
			defaultBranch?: string;
			/** Draft pull requests need Bitbucket Data Center 8.18 or later. */
			draft: boolean;
	  }
	| BitbucketServerPullRequestWriteFailure;

export type BitbucketServerPullRequestWriteTargetOptions = BitbucketServerPullRequestWriteScope & { number: number };

export type BitbucketServerPullRequestActionCapability =
	| { kind: 'available' }
	| { kind: 'unavailable'; reason: BitbucketServerPullRequestWriteFailure['reason'] };

export type BitbucketServerPullRequestMergeCapability =
	| {
			kind: 'available';
			/** The repository's enabled merge strategy ids; empty when Bitbucket would only apply its default. */
			strategies: string[];
			defaultStrategy?: string;
	  }
	| {
			kind: 'unavailable';
			reason: BitbucketServerPullRequestWriteFailure['reason'];
			vetoes?: BitbucketServerPullRequestVeto[];
	  };

export type BitbucketServerPullRequestWriteTargetResult =
	| {
			ok: true;
			accountId: string;
			pullRequest: BitbucketServerWrittenPullRequest;
			capabilities: {
				edit: boolean;
				decline: boolean;
				reopen: boolean;
				delete: BitbucketServerPullRequestActionCapability;
				merge: BitbucketServerPullRequestMergeCapability;
			};
	  }
	| BitbucketServerPullRequestWriteFailure;

export type BitbucketServerPullRequestWriteAction =
	| {
			action: 'create';
			sourceBranch: string;
			targetBranch: string;
			title: string;
			description?: string;
			draft?: boolean;
	  }
	| { action: 'edit'; number: number; expectedVersion: number; title?: string; description?: string }
	| { action: 'decline' | 'reopen' | 'delete'; number: number; expectedVersion: number }
	| {
			action: 'merge';
			number: number;
			expectedVersion: number;
			/** A strategy id the target lists; omit it to let Bitbucket apply the repository's default. */
			strategy?: string;
			expectedSourceBranch: string;
			expectedTargetBranch: string;
			expectedSourceSha: string;
			expectedTargetSha: string;
	  };

export type BitbucketServerPullRequestWriteOptions = Omit<BitbucketServerPullRequestWriteScope, 'expectedAccountId'> & {
	expectedAccountId: string;
	/** The repository's numeric id, as the capability or target returned it. */
	repositoryId: number;
} & BitbucketServerPullRequestWriteAction;

export type BitbucketServerPullRequestWriteResult =
	| {
			ok: true;
			status: 'created' | 'updated' | 'declined' | 'reopened' | 'merged';
			pullRequest: BitbucketServerWrittenPullRequest;
	  }
	| { ok: true; status: 'deleted'; number: number }
	| (BitbucketServerPullRequestWriteFailure & {
			/** With `conflict` for a create, the open pull request Bitbucket already has between the two branches. */
			pullRequest?: BitbucketServerWrittenPullRequest;
			/** With `policy-blocked` for a merge, the merge checks that vetoed it. */
			vetoes?: BitbucketServerPullRequestVeto[];
	  });
