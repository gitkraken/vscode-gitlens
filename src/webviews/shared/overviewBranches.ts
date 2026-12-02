import type { GitBranch, GitBranchStatus, GitTrackingState, GitTrackingUpstream } from '@gitlens/git/models/branch.js';
import type { GitDiffFileStats } from '@gitlens/git/models/diff.js';
import type { IssueOrPullRequestState, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type { ConflictDetectionResult } from '@gitlens/git/models/mergeConflicts.js';
import type { GitPausedOperationStatus } from '@gitlens/git/models/pausedOperationStatus.js';
import type { PullRequestMergeQueueEntry, PullRequestMergeQueueRemoval } from '@gitlens/git/models/pullRequest.js';
import type { GitBranchReference } from '@gitlens/git/models/reference.js';
import type { RemoteProviderSupportedFeatures } from '@gitlens/git/models/remoteProvider.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import type { GitBranchMergedStatus } from '@gitlens/git/providers/branches.js';
import { getReferenceFromBranch } from '../../git/utils/-webview/reference.utils.js';
import type { LaunchpadItem } from '../../plus/launchpad/launchpadProvider.js';
import type { LaunchpadGroup } from '../../plus/launchpad/models/launchpad.js';

export type OverviewRecentThreshold = 'OneDay' | 'OneWeek' | 'OneMonth';
export type OverviewStaleThreshold = 'OneYear';

/** Branch data with only synchronous fields. Used for fast initial render before enrichment. */
export interface OverviewBranch {
	reference: GitBranchReference;
	repoPath: string;
	id: string;
	name: string;
	opened: boolean;
	timestamp?: number;
	status: GitBranchStatus;
	upstream: GitTrackingUpstream | undefined;
	worktree?: {
		name: string;
		path: string;
		uri: string;
		isDefault: boolean;
	};
}

export const overviewThresholdValues: Record<OverviewStaleThreshold | OverviewRecentThreshold, number> = {
	OneDay: 1000 * 60 * 60 * 24 * 1,
	OneWeek: 1000 * 60 * 60 * 24 * 7,
	OneMonth: 1000 * 60 * 60 * 24 * 30,
	OneYear: 1000 * 60 * 60 * 24 * 365,
};

export function toOverviewBranch(
	branch: GitBranch,
	worktreesByBranch: ReadonlyMap<string, GitWorktree>,
	opened: boolean,
): OverviewBranch {
	const wt = worktreesByBranch.get(branch.id);
	return {
		reference: getReferenceFromBranch(branch),
		repoPath: branch.repoPath,
		id: branch.id,
		name: branch.name,
		opened: opened,
		timestamp: branch.effectiveDate?.getTime(),
		status: branch.status,
		upstream: branch.upstream,
		worktree: wt ? { name: wt.name, path: wt.path, uri: wt.uri.toString(), isDefault: wt.isDefault } : undefined,
	};
}

export function getBranchOverviewType(
	branch: GitBranch,
	worktreesByBranch: ReadonlyMap<string, GitWorktree>,
	recentThreshold: OverviewRecentThreshold,
	staleThreshold: OverviewStaleThreshold,
): 'active' | 'recent' | 'stale' | undefined {
	if (branch.current || worktreesByBranch.get(branch.id)?.opened) {
		return 'active';
	}

	const timestamp = branch.effectiveDate?.getTime();
	if (timestamp != null) {
		const now = Date.now();

		const recentMs = now - overviewThresholdValues[recentThreshold];
		if (timestamp > recentMs) {
			return 'recent';
		}

		const staleMs = now - overviewThresholdValues[staleThreshold];
		if (timestamp < staleMs) {
			return 'stale';
		}
	}

	if (branch.upstream?.missing) {
		return 'stale';
	}

	return undefined;
}

/** WIP data keyed by branch ID. Only branches with worktrees or active branches have WIP. */
export type GetOverviewWipResponse = Record<string, OverviewBranchWip | undefined>;

/** Lightweight overview WIP data — sourced from local git status only. */
export interface OverviewBranchWip {
	/**
	 * Cheap clean/dirty signal sourced from `git diff --quiet` + an untracked-files probe. Set on
	 * the default overview load so the card can render a presence-only indicator without paying
	 * for a full status. `workingTreeState` (the full add/changed/deleted breakdown) is fetched
	 * on demand when the rich hover opens.
	 */
	hasChanges?: boolean;
	workingTreeState?: GitDiffFileStats;
	hasConflicts?: boolean;
	conflictsCount?: number;
	pausedOpStatus?: GitPausedOperationStatus;
	/**
	 * A continue/skip is still running for the repo/worktree that owns `pausedOpStatus`. `<op> --continue`
	 * blocks for as long as git's commit-message tab stays open, so only the host knows when it ends —
	 * without this the bar's optimistic busy state is cleared by the next overview refresh, which lands
	 * while git is still blocked. `true`/absent, never `false`, mirroring the Graph's
	 * `WipChange.pausedOpContinuing`.
	 */
	pausedOpContinuing?: boolean;
	/**
	 * Set when an on-demand stats fetch settled without producing a breakdown (the request failed or was
	 * cancelled), so the hover can show a terminal "Couldn't load changes" instead of a perpetual
	 * "Loading changes…". Only meaningful while `workingTreeState` is absent. Supplied by the Graph's WIP
	 * bar, which fetches breakdowns lazily per worktree; the overview's own loads never set it.
	 */
	statsUnavailable?: boolean;
	/**
	 * Whether the branch has unpushed commits but NO upstream to count them against. `gl-tracking-status`
	 * renders nothing without an upstream, so without this the hover would silently drop the fact that a
	 * never-published branch has work to push. Supplied by the Graph's WIP bar (a `rev-list --not --remotes`
	 * presence probe — there's no count, only the bit).
	 */
	hasUnpublishedCommits?: boolean;
}

/** Enrichment data keyed by branch ID. Expensive — sourced from API calls and git log. */
export type GetOverviewEnrichmentResponse = Record<string, OverviewBranchEnrichment>;

export interface OverviewBranchEnrichment {
	remote?: OverviewBranchRemote;
	pr?: OverviewBranchPullRequest;
	/** Resolved launchpad data for IPC serialization (Promises don't survive postMessage). */
	resolvedLaunchpad?: OverviewBranchLaunchpadItem;
	autolinks?: OverviewBranchIssue[];
	issues?: OverviewBranchIssue[];
	contributors?: OverviewBranchContributor[];
	mergeTarget?: OverviewBranchMergeTarget;
}

export interface OverviewBranchRemote {
	name: string;
	provider?: {
		name: string;
		icon?: string;
		url?: string;
		supportedFeatures: RemoteProviderSupportedFeatures;
	};
}

export interface OverviewBranchPullRequest {
	id: string;
	/** User-facing pull request number — `id` is the number only on provider-native fetch paths; the
	 *  providers-api path puts the provider's internal id there. */
	number: string;
	title: string;
	state: string;
	url: string;
	draft?: boolean;
	/** Author display name — for rich popover/tooltip content. */
	authorName?: string;
	/** Last-updated timestamp (ms) — for rich popover/tooltip content. */
	updatedDate?: number;
	/** Reviewer decision ('Approved' | 'ChangesRequested' | 'ReviewRequired') — for rich popover. */
	reviewDecision?: string;
	/** Provider id (e.g. 'github') — lets the host resolve the PR by id without relying on the
	 *  repo's current-branch fallback. */
	providerId?: string;
	/** Stack membership, when this pull request is one layer of a stack. `position` is 1-based from the
	 *  stack's base. */
	stack?: { number: number; position: number; size: number; mergedLayers?: number };
	/** The pull request's merge-queue entry, while it's queued. GitHub.com only. */
	mergeQueue?: SerializedPullRequestMergeQueueEntry;
	/** Whether its base branch accepts it only through a merge queue, so merging it means adding it to the queue.
	 *  `undefined` is unknown (not read). GitHub.com only. */
	mergeQueueRequired?: boolean;
	/** Its removal from its merge queue, set only while that removal still describes it. GitHub.com only. */
	mergeQueueRemoval?: SerializedPullRequestMergeQueueRemoval;
	launchpad?: Promise<OverviewBranchLaunchpadItem | undefined>;
}

/** A pull request's merge-queue entry as the webviews receive it, with its dates as timestamps (ms) like the shapes'
 *  other dates. */
export interface SerializedPullRequestMergeQueueEntry extends Pick<
	PullRequestMergeQueueEntry,
	'state' | 'url' | 'position'
> {
	enqueuedAt: number;
	estimatedMergeAt?: number;
}

/** A pull request's merge-queue removal as the webviews receive it, with its date as a timestamp (ms). Serialized only
 *  while `isPullRequestMergeQueueRemovalCurrent` holds, so its presence alone means it still describes the pull
 *  request. */
export interface SerializedPullRequestMergeQueueRemoval extends Pick<PullRequestMergeQueueRemoval, 'reason'> {
	removedAt: number;
}

export interface OverviewBranchLaunchpadItem {
	uuid: string;
	category: LaunchpadItem['actionableCategory'];
	groups: LaunchpadGroup[];
	suggestedActions: LaunchpadItem['suggestedActions'];

	failingCI: boolean;
	hasConflicts: boolean;

	author: LaunchpadItem['author'];
	createdDate: LaunchpadItem['createdDate'];

	review: {
		decision: LaunchpadItem['reviewDecision'];
		reviews: NonNullable<LaunchpadItem['reviews']>;
		counts: {
			approval: number;
			changeRequest: number;
			comment: number;
		};
	};

	viewer: LaunchpadItem['viewer'];
}

export interface OverviewBranchIssue {
	/** Resolved type. `undefined` means the autolink reference was not resolved to an issue or PR. */
	type?: IssueOrPullRequestType;
	id: string;
	title: string;
	url: string;
	state: IssueOrPullRequestState | undefined;
	/** PR-only: draft state. */
	draft?: boolean;
	/** PR-only: the merge-queue entry, while it's queued. */
	mergeQueue?: SerializedPullRequestMergeQueueEntry;
	/** Stable identifier used to unassociate from a branch; populated only for manually-associated issues. */
	entityId?: string;
}

export interface OverviewBranchContributor {
	name: string;
	email: string;
	avatarUrl: string;
	current: boolean;
	timestamp?: number;
	count: number;
	stats?: {
		files: number;
		additions: number;
		deletions: number;
	};
}

export interface OverviewBranchMergeTarget {
	repoPath: string;
	id: string;
	/** Tip SHA of the target branch. Used by the graph's scoped view to anchor the merge-target marker without scanning loaded rows. */
	sha: string;
	name: string;
	status?: GitTrackingState;
	/** Pure git evidence; {@link landed} is what decides whether the branch's work landed */
	mergedStatus?: GitBranchMergedStatus;
	/** Set when the branch's work landed — by its merged pull request first, else by {@link mergedStatus} */
	landed?: OverviewBranchLanded;
	/** The branch's pull request merged, but the branch has commits after its head — so it is NOT landed */
	successor?: { pullRequest: { id: string; url: string }; newCommits: number };
	/**
	 * Informational: when nothing landed, the branch's pull request that merged into another base than the merge target
	 * (`base`, without its remote). `id` is the pull request's display number where its url names one
	 */
	mergedElsewhere?: { pullRequest: { id: string; url: string }; base: string };
	potentialConflicts?: ConflictDetectionResult;
	targetBranch: string | undefined;
	baseBranch: string | undefined;
	defaultBranch: string | undefined;
}

export interface OverviewBranchLanded {
	via: 'pr' | 'git';
	/** git evidence confidence; 'highest' for PR evidence */
	confidence: 'highest' | 'high' | 'medium';
	/** `id` is the pull request number, as {@link OverviewBranchPullRequest.number} */
	pullRequest?: { id: string; url: string; title?: string };
	/** The branch tip the verdict was computed against, so a cached copy can't vouch for a later tip */
	tipSha?: string;
}
