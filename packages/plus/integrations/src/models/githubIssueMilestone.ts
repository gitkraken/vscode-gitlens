import type {
	GitHubIssueAddress,
	GitHubIssueDelete,
	GitHubIssueMilestone,
	GitHubIssueMilestoneTarget,
	IssueWriteResult,
} from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

type Scope = IssueRelationshipConnection &
	GitHubIssueAddress & {
		expectedLogin: string;
		domain?: string;
		installationOrigin?: string;
		expectedRepositoryNodeId?: string;
	};
type Pinned = GitHubIssueDelete & { expectedConnectionProof: string; expectedRepositoryNodeId: string };
export type GitHubIssueMilestonesListOptions = Scope & ({ cursor?: undefined } | (Pinned & { cursor: string }));
export type GitHubIssueMilestoneResolveOptions = Scope & { milestoneNodeId?: string | null };
export type GitHubIssueMilestoneWriteOptions = Scope &
	Pinned & { milestone: GitHubIssueMilestone | null; expectedCurrentNodeId: string | null };
type Failure = Extract<IssueWriteResult, { ok: false }>;
type Target = Extract<GitHubIssueMilestoneTarget, { ok: true }> & {
	connectionProof: string;
	installationOrigin?: string;
};
export type GitHubIssueMilestonesListResult = (Target & { nextCursor?: string }) | Failure;
export type GitHubIssueMilestoneResult =
	| (Omit<Target, 'milestones'> & { selected: GitHubIssueMilestone | null })
	| Failure;
