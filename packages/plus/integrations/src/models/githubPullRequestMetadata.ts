import type { GitHubIssueMilestone } from '@gitlens/git-github/api/issueWrites.js';
import type { PullRequestMetadata, PullRequestMetadataChange } from '@gitlens/git-github/api/pullRequestMetadata.js';
import type { GitHubPullRequestWriteTarget } from '@gitlens/git-github/api/pullRequestWrites.js';
import type { GitHubIssueAssignee, GitHubIssueAssigneeFailure } from './githubIssueAssignees.js';
import type { GitHubIssueLabel } from './githubIssueLabels.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

type Scope = IssueRelationshipConnection &
	GitHubPullRequestWriteTarget & {
		expectedLogin: string;
		domain?: string;
		installationOrigin?: string;
		expectedRepositoryNodeId?: string;
	};
type Pin = { expectedRepositoryNodeId: string; expectedConnectionProof: string };

export type GitHubPullRequestMetadataSelection =
	| { field: 'assignees'; action: 'add' | 'remove'; logins: string[] }
	| { field: 'labels'; action: 'add' | 'remove'; labelNodeIds: string[] }
	| { field: 'milestone'; milestoneNodeId: string | null };

export type GitHubPullRequestMetadataOptions = Scope &
	(
		| { catalog?: undefined; selection?: GitHubPullRequestMetadataSelection; cursor?: undefined }
		| ({ selection?: undefined } & (
				| { catalog: 'assignees'; query?: string; limit?: number }
				| { catalog: 'labels' | 'milestones' }
		  ) &
				({ cursor?: undefined } | (Pin & { cursor: string })))
	);
export type GitHubPullRequestMetadataWriteOptions = Scope & Pin & { change: PullRequestMetadataChange };
export type GitHubPullRequestMetadataResult =
	| GitHubIssueAssigneeFailure
	| ({
			ok: true;
			connectionProof: string;
			installationOrigin?: string;
			selected: PullRequestMetadataChange | null;
			choices?: (
				| { assignees: GitHubIssueAssignee[] }
				| { labels: GitHubIssueLabel[] }
				| { milestones: GitHubIssueMilestone[] }
			) & { nextCursor?: string };
	  } & PullRequestMetadata);

export type GitHubPullRequestMetadataWriteResult =
	| (GitHubIssueAssigneeFailure & { observed?: PullRequestMetadata })
	| ({
			ok: true;
			connectionProof: string;
			installationOrigin?: string;
			selected: PullRequestMetadataChange;
	  } & PullRequestMetadata);
