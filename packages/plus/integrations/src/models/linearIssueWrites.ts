import type { IssueTrackerWriteFailure } from './issueTrackerWrites.js';

export type LinearIssueWriteScope = {
	connectionId: string;
	organizationId: string;
	teamId: string;
	expectedAccountId?: string;
	expectedOrganizationUrlKey?: string;
};

export type LinearIssueCreateOptions = Omit<LinearIssueWriteScope, 'teamId'> &
	({ teamId: string; teamKey?: never } | { teamKey: string; teamId?: never });

export type LinearIssueWriteTargetOptions = Omit<LinearIssueWriteScope, 'teamId'> & {
	teamId?: string;
	/** Issue identifier (for example ENG-123) or UUID. */
	issue: string;
	expectedIssueId?: string;
};

export type LinearIssueMutationTarget = LinearIssueWriteTargetOptions & { teamId: string; expectedIssueId: string };

export type LinearIssueWriteOptions =
	| (LinearIssueWriteScope & { action: 'create'; title: string; description?: string; stateId?: string })
	| (LinearIssueMutationTarget & {
			action: 'edit';
			title?: string;
			/** Markdown. Send an empty string to clear the description. */
			description?: string;
	  })
	| (LinearIssueMutationTarget & { action: 'transition'; stateId: string });

/** Moves the issue and accessible unarchived sub-issues to Linear's trash, recoverable for 30 days. */
export type LinearIssueDeleteOptions = LinearIssueMutationTarget & {
	expectedAccountId: string;
	expectedOrganizationUrlKey: string;
};

export type LinearIssueWorkflowState = {
	id: string;
	name: string;
	type: string;
	category: 'TO_DO' | 'IN_PROGRESS' | 'DONE' | 'CANCELED';
};

type LinearIssueTeam = { id: string; key: string; name: string };
type LinearIssueWriteContext = {
	ok: true;
	accountId: string;
	organization: { id: string; urlKey: string; url: string; name: string };
};

export type LinearIssueReceipt = {
	id: string;
	identifier: string;
	url: string;
	title: string;
	updatedAt: string;
	archivedAt?: string;
	trashed?: true;
	team: LinearIssueTeam;
	state: LinearIssueWorkflowState;
};

export type LinearIssueCreateOptionsResult =
	| (LinearIssueWriteContext & { team: LinearIssueTeam; states: readonly LinearIssueWorkflowState[] })
	| IssueTrackerWriteFailure;

export type LinearIssueWriteSuccess = LinearIssueWriteContext & { issue: LinearIssueReceipt };

export type LinearIssueWriteOptionsResult =
	| (LinearIssueWriteSuccess & {
			states: readonly LinearIssueWorkflowState[];
			/** Linear supplies no per-issue permission flags. The mutation evaluates access. */
			permissions: { edit: 'unknown'; delete: 'unknown' };
	  })
	| IssueTrackerWriteFailure;

export type LinearIssueWriteResult = LinearIssueWriteSuccess | IssueTrackerWriteFailure;

export type LinearIssueDeleteResult =
	| (LinearIssueWriteSuccess & { deletion: { trashed: true; archivedAt?: string } })
	| IssueTrackerWriteFailure;
