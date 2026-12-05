import type { IssueTrackerWriteFailure } from './issueTrackerWrites.js';

export type AsanaTaskWriteScope = {
	connectionId: string;
	expectedAccountId?: string;
};

export type AsanaTaskCreateOptions = AsanaTaskWriteScope & { workspaceId?: string; projectIds?: readonly string[] };

export type AsanaTaskWriteTargetOptions = AsanaTaskWriteScope & {
	task: string;
	workspaceId?: string;
	projectId?: string;
};

type AsanaTaskProjectTarget = Required<AsanaTaskWriteScope> & { workspaceId: string; projectId: string };
export type AsanaTaskMutationTarget = AsanaTaskProjectTarget & { taskId: string; sectionId?: string | null };

export type AsanaTaskWriteOptions =
	| (AsanaTaskProjectTarget & { action: 'create'; name: string; notes?: string; sectionId?: string })
	| (AsanaTaskMutationTarget & { action: 'edit'; name?: string; notes?: string })
	| (AsanaTaskMutationTarget & { action: 'complete' | 'reopen' })
	| (AsanaTaskMutationTarget & { action: 'move'; sectionId: string | null; destinationSectionId: string });

export type AsanaTaskDeleteOptions = AsanaTaskMutationTarget & {
	confirmed: true;
	sectionId: string | null;
	membershipProjectIds: readonly string[];
	completed: boolean;
	modifiedAt: string;
};

type AsanaTaskUnavailableReason =
	| 'project-required'
	| 'not-in-project'
	| 'section-unavailable'
	| 'task-completed'
	| 'task-open';

export type AsanaTaskWriteFailure = Pick<IssueTrackerWriteFailure, 'ok' | 'mutationDispatched'> & {
	reason:
		| Exclude<IssueTrackerWriteFailure['reason'], 'transition-unavailable'>
		| AsanaTaskUnavailableReason
		| 'payment-required'
		| 'legal-block'
		| 'confirmation-required';
	messages?: readonly string[];
	applied?: 'maybe' | 'yes';
	taskId?: string;
};

export type AsanaTaskWriteSection = { id: string; name: string };

export type AsanaTaskMembership = {
	project: { id: string; name: string };
	section: AsanaTaskWriteSection | null;
};

export type AsanaTaskAssignee = { id: string; name: string | null; avatarUrl: string | null };

export type AsanaTaskReceipt = {
	id: string;
	name: string;
	notes: string;
	url: string;
	completed: boolean;
	modifiedAt: string;
	workspaceId: string;
	memberships: readonly AsanaTaskMembership[];
	inheritedProjects?: readonly { id: string; name: string }[];
	assignee?: AsanaTaskAssignee | null;
};

export type AsanaTaskWriteWorkspace = { id: string; name: string };

export type AsanaTaskWriteProject = {
	id: string;
	name: string;
	archived: boolean;
	url: string;
	workspaceId: string;
	sections?: readonly AsanaTaskWriteSection[];
};

export type AsanaTaskWriteCapability =
	| { status: 'unknown' }
	| { status: 'unavailable'; reason: AsanaTaskUnavailableReason | 'insufficient-scope' };

export type AsanaTaskWriteAccount = { id: string; name: string; email: string | null };

type AsanaTaskWriteContext = { ok: true; connectionId: string; accountId: string; account: AsanaTaskWriteAccount };

export type AsanaTaskWriteAccountResult = AsanaTaskWriteContext | AsanaTaskWriteFailure;

type AsanaTaskProjectFailure = { workspaceId: string; projectId?: string; reason: AsanaTaskWriteFailure['reason'] };

export type AsanaTaskCreateOptionsResult = (
	| (AsanaTaskWriteContext & {
			workspacesComplete: boolean;
			workspaces: readonly (AsanaTaskWriteWorkspace & {
				projects: readonly AsanaTaskWriteProject[];
				projectsComplete: boolean;
			})[];
	  })
	| AsanaTaskWriteFailure
) & { projectFailures?: readonly AsanaTaskProjectFailure[] };

type AsanaTaskTargetContext = AsanaTaskWriteContext & {
	task: AsanaTaskReceipt;
	workspace: AsanaTaskWriteWorkspace;
};

export type AsanaTaskWriteOptionsResult =
	| (AsanaTaskTargetContext & {
			project?: AsanaTaskWriteProject;
			membership?: AsanaTaskMembership;
			capabilities: Readonly<
				Record<'edit' | 'complete' | 'reopen' | 'move' | 'delete', AsanaTaskWriteCapability>
			>;
	  })
	| AsanaTaskWriteFailure;

type AsanaTaskTargetReceipt = AsanaTaskTargetContext & {
	project: AsanaTaskWriteProject;
	membership: AsanaTaskMembership;
};

export type AsanaTaskWriteResult =
	| (AsanaTaskTargetReceipt & { action: Exclude<AsanaTaskWriteOptions['action'], 'move'> })
	| (AsanaTaskTargetReceipt & {
			action: 'move';
			sourceSection: AsanaTaskWriteSection | null;
			destinationSection: AsanaTaskWriteSection;
	  })
	| AsanaTaskWriteFailure;

export type AsanaTaskDeleteResult = (AsanaTaskTargetReceipt & { deletion: { trashed: true } }) | AsanaTaskWriteFailure;
