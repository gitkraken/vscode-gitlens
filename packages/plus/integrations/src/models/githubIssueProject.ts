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
import type { GitHubPullRequestProjectTarget } from '@gitlens/git-github/api/pullRequestProjects.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

export type GitHubIssueProjectsListOptions = IssueRelationshipConnection &
	GitHubIssueAddress & {
		expectedLogin: string;
		domain?: string;
		installationOrigin?: string;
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
type IssueTarget = Extract<GitHubIssueProjectTarget, { ok: true }>;
export type GitHubProjectContentTarget = Extract<
	GitHubIssueProjectTarget | GitHubPullRequestProjectTarget,
	{ ok: true }
>;
export type GitHubProjectTarget<Content extends GitHubProjectContentTarget> = Content & {
	installationOrigin?: string;
	connectionProof: string;
	viewerId: string;
	memberships: GitHubProjectItem[];
	hasProjectScope: boolean | undefined;
};
export type GitHubIssueProjectsListResult<Content extends GitHubProjectContentTarget = IssueTarget> =
	| (GitHubProjectTarget<Content> & { projects: GitHubProjectV2[] })
	| Failure;
type Membership<Content extends GitHubProjectContentTarget> = GitHubProjectTarget<Content> & {
	project: GitHubProjectV2;
	item: GitHubProjectItem | null;
	changed: boolean;
};
export type GitHubIssueProjectResult<Content extends GitHubProjectContentTarget = IssueTarget> =
	| Membership<Content>
	| Failure;
export type GitHubIssueProjectWriteResult<Content extends GitHubProjectContentTarget = IssueTarget> =
	| Membership<Content>
	| GitHubIssueProjectItemFailure;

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
export type GitHubIssueProjectItemTarget<Content extends GitHubProjectContentTarget = IssueTarget> =
	GitHubProjectTarget<Content> & {
		project: GitHubProjectV2;
		item: GitHubProjectItem;
		changed: boolean;
	};
export type GitHubIssueProjectItemFailure =
	| Failure
	| { ok: false; reason: 'project-scope'; mutationDispatched?: false };
export type GitHubIssueProjectStatusResult<Content extends GitHubProjectContentTarget = IssueTarget> =
	| (GitHubIssueProjectItemTarget<Content> & {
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
export type GitHubIssueProjectFieldsResult<Content extends GitHubProjectContentTarget = IssueTarget> =
	| (GitHubIssueProjectItemTarget<Content> & { fields: GitHubProjectItemField[] })
	| GitHubIssueProjectItemFailure;
