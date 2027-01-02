import type { GitHubIssueAddress, GitHubIssueDelete, IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

export type GitHubIssueLabel = { name: string; nodeId: string };

type Scope = IssueRelationshipConnection & {
	expectedLogin: string;
	domain?: string;
	installationOrigin?: string;
	owner: string;
	repo: string;
	expectedRepositoryNodeId?: string;
};

type Pinned = { expectedConnectionProof: string; expectedRepositoryNodeId: string };

export type GitHubIssueLabelsListOptions = Scope & ({ cursor?: undefined } | (Pinned & { cursor: string }));

export type GitHubIssueLabelsResolveOptions = Scope &
	GitHubIssueAddress &
	({ action?: undefined; labelNodeIds?: undefined } | { action: 'add' | 'remove'; labelNodeIds: string[] });

export type GitHubIssueLabelsWriteOptions = Scope &
	GitHubIssueDelete &
	Pinned & { action: 'add' | 'remove'; labels: GitHubIssueLabel[] };

type Selection = { ok: true; connectionProof: string; installationOrigin?: string; repositoryNodeId: string };
type Failure = Extract<IssueWriteResult, { ok: false }>;

export type GitHubIssueLabelsListResult = (Selection & { labels: GitHubIssueLabel[]; nextCursor?: string }) | Failure;

export type GitHubIssueLabelsResult =
	| (Selection & {
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			labels: GitHubIssueLabel[];
			selected: GitHubIssueLabel[];
	  })
	| Failure;
