import type { GitHubIssueAddress, IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

type State = {
	state: 'open' | 'closed';
	stateReason: 'completed' | 'not_planned' | 'duplicate' | 'reopened' | null;
};
export type GitHubIssueStatus = State & { nodeId: string; name: string; category: string };
export type GitHubIssueStatusTarget = {
	owner: string;
	repo: string;
	number: number;
	repositoryNodeId: string;
	nodeId: string;
	url: string;
};
type Snapshot = State & {
	current: GitHubIssueStatus | null;
	duplicateOf: GitHubIssueStatusTarget | null;
};
export type GitHubIssueStatusesListOptions = IssueRelationshipConnection &
	GitHubIssueAddress & { expectedLogin: string; expectedRepositoryNodeId?: string; domain?: string };
export type GitHubIssueStatusResolveOptions = GitHubIssueStatusesListOptions & {
	statusNodeId: string | null;
	duplicateTarget?: GitHubIssueAddress;
};
export type GitHubIssueStatusWriteOptions = GitHubIssueStatusesListOptions & {
	expectedConnectionProof: string;
	expectedRepositoryNodeId: string;
	expectedNodeId: string;
	expected: Snapshot;
	selected: GitHubIssueStatus | null;
	duplicateTarget: GitHubIssueStatusTarget | null;
};
type Failure =
	| Extract<IssueWriteResult, { ok: false }>
	| { ok: false; reason: 'status-unavailable'; mutationDispatched: false };
type Source = GitHubIssueStatusTarget & Snapshot & { ok: true; title: string; connectionProof: string };
export type GitHubIssueStatusesListResult =
	| (Source & {
			statuses: GitHubIssueStatus[];
			viewerCanSetStatus: boolean;
	  })
	| Failure;
export type GitHubIssueStatusResult =
	| (Source & {
			selected: GitHubIssueStatus | null;
			duplicateTarget: GitHubIssueStatusTarget | null;
	  })
	| Failure;
