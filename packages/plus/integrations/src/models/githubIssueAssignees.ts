import type { GitHubIssueAddress, GitHubIssueDelete, IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

export type GitHubIssueAssignee = { login: string; nodeId: string };

type Scope = IssueRelationshipConnection & {
	expectedLogin: string;
	domain?: string;
	installationOrigin?: string;
	owner: string;
	repo: string;
	expectedRepositoryNodeId?: string;
};

type Pinned = { expectedConnectionProof: string; expectedRepositoryNodeId: string };

export type GitHubIssueAssignableUsersOptions = Scope & {
	query?: string;
	limit?: number;
} & ({ cursor?: undefined } | (Pinned & { cursor: string }));

export type GitHubIssueAssigneesResolveOptions = Scope &
	GitHubIssueAddress &
	({ action?: undefined; logins?: undefined } | { action: 'add' | 'remove'; logins: string[] });

export type GitHubIssueAssigneesWriteOptions = Scope &
	GitHubIssueDelete &
	Pinned & { action: 'add' | 'remove'; assignees: GitHubIssueAssignee[] };

export type GitHubIssueAssigneeFailure = {
	ok: false;
	reason: Extract<IssueWriteResult, { ok: false }>['reason'] | 'not-assignable' | 'not-assigned';
	mutationDispatched?: false;
};

type Selection = { ok: true; connectionProof: string; installationOrigin?: string; repositoryNodeId: string };

export type GitHubIssueAssignableUsersResult =
	| (Selection & { users: GitHubIssueAssignee[]; nextCursor?: string })
	| GitHubIssueAssigneeFailure;

export type GitHubIssueAssigneesResult =
	| (Selection & {
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			assignees: GitHubIssueAssignee[];
			selected: GitHubIssueAssignee[];
	  })
	| GitHubIssueAssigneeFailure;
