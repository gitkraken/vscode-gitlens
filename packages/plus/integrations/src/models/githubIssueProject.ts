import type {
	GitHubProjectFieldValue,
	GitHubProjectItem,
	GitHubProjectItemField,
	GitHubProjectItemStatus,
	GitHubProjectStatusOption,
	GitHubProjectV2,
} from '@gitkraken/provider-apis/providers';
import type {
	GitHubIssueAddress,
	GitHubIssueDelete,
	GitHubIssueProjectTarget,
	IssueWriteResult,
} from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

export type GitHubIssueProjectsListOptions = IssueRelationshipConnection &
	GitHubIssueAddress & {
		expectedLogin: string;
		domain?: string;
		expectedRepositoryNodeId?: string;
		projectOwner?: string;
	};
export type GitHubIssueProjectResolveOptions = GitHubIssueProjectsListOptions & {
	projectOwner: string;
	projectId: string;
	action: 'add' | 'remove' | 'archive' | 'restore';
};
type ProjectApproval = GitHubIssueDelete & {
	expectedRepositoryNodeId: string;
	expectedConnectionProof: string;
	expectedViewerId: string;
	expectedProjectOwnerId: string;
};
export type GitHubIssueProjectWriteOptions = GitHubIssueProjectResolveOptions &
	ProjectApproval & {
		expectedItem: { id: string; isArchived: boolean } | null;
	};
type Failure =
	| Extract<IssueWriteResult, { ok: false }>
	| { ok: false; reason: 'project-scope' | 'project-changed' | 'project-unavailable'; mutationDispatched: false };
type Target = Extract<GitHubIssueProjectTarget, { ok: true }> & {
	connectionProof: string;
	viewerId: string;
	memberships: GitHubProjectItem[];
	hasProjectScope: boolean | undefined;
};
export type GitHubIssueProjectsListResult = (Target & { projects: GitHubProjectV2[] }) | Failure;
export type GitHubIssueProjectResult =
	| (Target & { project: GitHubProjectV2; item: GitHubProjectItem | null; changed: boolean })
	| Failure;

export type GitHubIssueProjectStatusResolveOptions = GitHubIssueProjectsListOptions & {
	projectOwner: string;
	projectId: string;
	itemId: string;
	forWrite?: boolean;
};
export type GitHubIssueProjectStatusWriteOptions = GitHubIssueProjectStatusResolveOptions &
	ProjectApproval & {
		expectedFieldId: string;
		expectedCurrent: GitHubProjectStatusOption | null;
		option: GitHubProjectStatusOption | null;
	};
export type GitHubIssueProjectItemTarget = Target & {
	project: GitHubProjectV2;
	item: GitHubProjectItem;
	changed: boolean;
};
export type GitHubIssueProjectItemFailure =
	| Failure
	| { ok: false; reason: 'project-scope'; mutationDispatched?: false };
export type GitHubIssueProjectStatusResult =
	| (GitHubIssueProjectItemTarget & {
			field: NonNullable<GitHubProjectItemStatus['field']>;
			current: GitHubProjectStatusOption | null;
	  })
	| GitHubIssueProjectItemFailure;

export type GitHubIssueProjectFieldsResolveOptions = GitHubIssueProjectStatusResolveOptions;
export type GitHubIssueProjectFieldWriteOptions = GitHubIssueProjectFieldsResolveOptions &
	ProjectApproval & {
		expectedField: GitHubProjectItemField;
		value: GitHubProjectFieldValue | null;
	};
export type GitHubIssueProjectFieldsResult =
	| (GitHubIssueProjectItemTarget & { fields: GitHubProjectItemField[] })
	| GitHubIssueProjectItemFailure;
