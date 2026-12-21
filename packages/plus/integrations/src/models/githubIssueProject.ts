import type { GitHubProjectItem, GitHubProjectV2 } from '@gitkraken/provider-apis/providers';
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
export type GitHubIssueProjectWriteOptions = GitHubIssueProjectResolveOptions &
	GitHubIssueDelete & {
		expectedRepositoryNodeId: string;
		expectedConnectionProof: string;
		expectedViewerId: string;
		expectedProjectOwnerId: string;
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
