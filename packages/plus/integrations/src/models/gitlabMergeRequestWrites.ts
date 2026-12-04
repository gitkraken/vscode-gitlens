import type { GitCloudHostIntegrationId } from '../constants.js';
import type { GitLabIssueWriteFailure, GitLabIssueWriteScope } from './gitlabIssueWrites.js';

export type GitLabMergeRequestWriteScope = Extract<
	GitLabIssueWriteScope,
	{ providerId: GitCloudHostIntegrationId.GitLab }
>;

/** SEE: https://docs.gitlab.com/api/projects/ (`merge_method`); the project owns it and a merge cannot choose another. */
export type GitLabMergeMethod = 'merge' | 'rebase_merge' | 'ff';

export type GitLabMergeExecution = 'merge' | 'train';

/**
 * Whether a merge squashes: `required` always does and must pass `squash: true`, `unavailable` never does and must
 * pass `false`, and `optional` lets the caller choose. A merge request already set to squash is `required`.
 */
export type GitLabMergeSquash = 'required' | 'optional' | 'unavailable';

export type GitLabMergeBlocker =
	| 'conflicts'
	| 'pipeline'
	| 'approvals'
	| 'discussions'
	| 'draft'
	| 'rebase'
	| 'status-checks'
	/** GitLab is still computing mergeability; read again. */
	| 'checking'
	/** The project merges through a train this merge request cannot join yet. */
	| 'merge-train'
	/** The merge request is already set to auto-merge or is on a merge train. */
	| 'auto-merge'
	| 'other';

export type GitLabMergeRequestProject = { id: string; fullPath: string; url: string };

export type GitLabMergeRequestCreateOptions = GitLabMergeRequestWriteScope & {
	/** The target project: its numeric id or full nested path. */
	project: string;
	/** The project holding the source branch, when it is a fork of the target: its numeric id or full nested path. */
	sourceProject?: string;
};

export type GitLabMergeRequestWriteAddress = GitLabMergeRequestWriteScope & {
	project: string;
	iid: string;
	expectedMergeRequestId?: string;
};

export type GitLabMergeRequestWriteTargetOptions = GitLabMergeRequestWriteAddress & { intent?: 'merge' | 'delete' };

type GitLabMergeRequestMutationScope = GitLabMergeRequestWriteScope & {
	projectId: string;
	/** The target project's full path the write was approved for; a moved or renamed project reports `conflict`. */
	expectedProjectPath?: string;
	expectedAccountId: string;
};

type GitLabExistingMergeRequest = GitLabMergeRequestMutationScope & { iid: string; expectedMergeRequestId: string };

export type GitLabMergeRequestDeleteOptions = GitLabExistingMergeRequest & {
	/** The state the delete was approved for; Core also deletes only if GitLab recorded no update since its read. */
	expectedState?: GitLabMergeRequestReceipt['state'];
};

export type GitLabMergeRequestWriteOptions =
	| (GitLabMergeRequestMutationScope & {
			action: 'create';
			sourceProjectId?: string;
			sourceBranch: string;
			targetBranch: string;
			title: string;
			description?: string;
			/** GitLab marks a draft by its title, so Core prefixes the title with `Draft:`. */
			draft?: boolean;
	  })
	| (GitLabExistingMergeRequest & {
			action: 'edit';
			/** Keeps the draft state: Core carries the `Draft:` prefix over and refuses a title that would add one. */
			title?: string;
			description?: string;
	  })
	| (GitLabExistingMergeRequest & { action: 'close' | 'reopen' })
	| (GitLabExistingMergeRequest & {
			action: 'merge';
			squash: boolean;
			expectedExecution: GitLabMergeExecution;
			expectedMergeMethod: GitLabMergeMethod;
			expectedRemovesSourceBranch: boolean;
			expectedSourceProjectId: string;
			expectedSourceBranch: string;
			expectedTargetBranch: string;
			/** GitLab checks this one atomically; the target branch and its tip are only read right before dispatch. */
			expectedSourceSha: string;
			expectedTargetSha: string;
	  });

export type GitLabMergeRequestReceipt = {
	/** The merge request's global id. */
	id: string;
	iid: string;
	url: string;
	title: string;
	description: string;
	state: 'opened' | 'closed' | 'merged' | 'locked';
	draft: boolean;
	targetProjectId: string;
	/** Absent once the source project, such as a fork, is gone. */
	sourceProjectId?: string;
	sourceBranch: string;
	targetBranch: string;
	/** The head commit GitLab's merge compares; absent while GitLab prepares the diff. */
	sourceSha?: string;
	/** The live tip of the target branch, present only where Core read it for an open merge request. */
	targetSha?: string;
	updatedAt?: string;
};

export type GitLabMergeRequestWriteFailure = Omit<GitLabIssueWriteFailure, 'reason'> & {
	reason: GitLabIssueWriteFailure['reason'] | 'policy-blocked' | 'source-changed' | 'target-changed';
	blocker?: GitLabMergeBlocker;
	/** With a refused merge, GitLab's `detailed_merge_status`. */
	mergeStatus?: string;
	/** With `conflict` for a create, the open merge request GitLab already has between the two branches. */
	mergeRequest?: GitLabMergeRequestReceipt;
};

export type GitLabMergeRequestWriteCapability =
	| { allowed: true }
	| {
			allowed: false;
			reason: Extract<
				GitLabMergeRequestWriteFailure['reason'],
				'forbidden' | 'insufficient-scope' | 'provider-policy' | 'unsupported' | 'transition-unavailable'
			>;
	  };

export type GitLabMergeRequestMergeCapability =
	| {
			kind: 'available';
			execution: GitLabMergeExecution;
			method: GitLabMergeMethod;
			squash: GitLabMergeSquash;
			removesSourceBranch: boolean;
	  }
	| {
			kind: 'unavailable';
			reason: GitLabMergeRequestWriteFailure['reason'];
			blocker?: GitLabMergeBlocker;
			mergeStatus?: string;
	  };

export type GitLabMergeRequestWriteField = { id: 'title' | 'description'; required: boolean };

export type GitLabMergeRequestWriteContext = Omit<GitLabMergeRequestWriteScope, 'expectedAccountId'> & {
	accountId: string;
	project: GitLabMergeRequestProject;
};

export type GitLabMergeRequestCreateOptionsResult =
	| GitLabMergeRequestWriteFailure
	| (GitLabMergeRequestWriteContext & {
			ok: true;
			/** The target project itself unless the options named a fork. */
			sourceProject: GitLabMergeRequestProject;
			defaultBranch?: string;
			fields: readonly GitLabMergeRequestWriteField[];
			draft: boolean;
			createCapability: GitLabMergeRequestWriteCapability;
	  });

export type GitLabMergeRequestWriteOptionsResult =
	| GitLabMergeRequestWriteFailure
	| (GitLabMergeRequestWriteContext & {
			ok: true;
			mergeRequest: GitLabMergeRequestReceipt;
			fields: readonly GitLabMergeRequestWriteField[];
			capabilities: Record<'edit' | 'close' | 'reopen' | 'delete', GitLabMergeRequestWriteCapability> & {
				merge: GitLabMergeRequestMergeCapability;
			};
	  });

export type GitLabMergeRequestWriteTargetResult =
	| GitLabMergeRequestWriteFailure
	| (GitLabMergeRequestWriteContext & {
			ok: true;
			mergeRequest: GitLabMergeRequestReceipt;
			/** With `intent: 'merge'`, what the merge would do, for the caller to pin in its write. */
			merge?: Extract<GitLabMergeRequestMergeCapability, { kind: 'available' }>;
	  });

export type GitLabMergeRequestWriteResult =
	| GitLabMergeRequestWriteFailure
	| (GitLabMergeRequestWriteContext & {
			ok: true;
			/** `queued` means the merge request joined its merge train and is still open. */
			status: 'created' | 'updated' | 'closed' | 'reopened' | 'merged' | 'queued' | 'deleted';
			mergeRequest: GitLabMergeRequestReceipt;
	  });
