import { arePathsEqual } from '@gitlens/utils/path.js';
import type { GitBranchMergedStatus } from '../providers/branches.js';
import { splitRemoteBranchName } from './branch.utils.js';

export type BranchCleanupNeverReason = 'current' | 'default' | 'protected' | 'worktreeOpened' | 'worktreeDefault';

export type BranchCleanupReviewReason =
	| 'worktreeAgentActive'
	| 'worktreeHasChanges'
	| 'worktreeChangesUnknown'
	| 'worktreeLocked'
	| 'upstreamGoneWithOwnCommits'
	| 'stale';

export type BranchCleanupSafeReason =
	| 'merged'
	| 'squashMerged'
	| 'rebaseMerged'
	| 'upstreamGoneNoOwnCommits'
	| 'worktreePrunable';

export type BranchCleanupReason = BranchCleanupNeverReason | BranchCleanupReviewReason | BranchCleanupSafeReason;

export type BranchCleanupKind = 'safe' | 'review' | 'never';

export type BranchCleanupResult = { kind: BranchCleanupKind; reasons: BranchCleanupReason[] };

export type BranchCleanupFacts = {
	name: string;
	sha: string;
	current: boolean;
	isDefault: boolean;
	protected: boolean;
	upstream: { state: 'none' | 'tracking' | 'gone' };
	merged: { kind: 'merged' | 'squashed' | 'rebased' | 'none' | 'unknown'; into?: string };
	ownCommits: number | undefined;
	lastCommitDate: number | undefined;
	worktree?: {
		path: string;
		opened: boolean;
		isDefault: boolean;
		hasWorkingChanges: boolean | undefined;
		prunable: boolean;
		locked: boolean;
		agentActive: boolean;
	};
};

export type BranchCleanupOptions = { now: number; staleThresholdDays: number };

export type WorktreeCleanupFacts = {
	path: string;
	prunable: boolean;
	opened: boolean;
	isDefault: boolean;
	hasBranch: boolean;
};

export type BranchCleanupItem = { name: string; lastCommitDate?: number; kind: 'safe' | 'review' };

export type BranchCleanupSummary = { safe: number; review: number };

export type BranchCleanupScanItem = {
	type: 'branch' | 'worktree';
	name: string;
	sha: string;
	kind: 'safe' | 'review';
	reasons: BranchCleanupReason[];
	mergedInto?: string;
	ownCommits?: number;
	lastCommitDate?: number;
	upstream?: { name: string; state: 'tracking' | 'gone' };
	worktree?: { path: string; hasWorkingChanges: boolean | undefined; agentActive: boolean };
};

export type BranchCleanupScan = {
	repoPath: string;
	scannedAt: number;
	items: BranchCleanupScanItem[];
	summary: BranchCleanupSummary;
};

export type BranchCleanupBranchEntry = { facts: BranchCleanupFacts; upstreamName: string | undefined };

export type BranchCleanupWorktreeEntry = WorktreeCleanupFacts & {
	name: string;
	sha: string | undefined;
	hasWorkingChanges: boolean | undefined;
	agentActive: boolean;
};

const msPerDay = 24 * 60 * 60 * 1000;
const fallbackDefaultTargets = ['origin/main', 'origin/master', 'main', 'master'];

export function isProtectedBranchName(name: string, patterns: readonly string[]): boolean {
	for (const pattern of patterns) {
		if (!pattern) continue;

		if (!pattern.includes('*')) {
			if (pattern === name) return true;

			continue;
		}

		const source = pattern
			.split('*')
			.map(part => part.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'))
			.join('.*');
		if (new RegExp(`^${source}$`).test(name)) return true;
	}

	return false;
}

export function classifyBranchForCleanup(
	facts: BranchCleanupFacts,
	options: BranchCleanupOptions,
): BranchCleanupResult | undefined {
	const never: BranchCleanupNeverReason[] = [];
	if (facts.current) {
		never.push('current');
	}
	if (facts.isDefault) {
		never.push('default');
	}
	if (facts.protected) {
		never.push('protected');
	}
	if (facts.worktree?.opened) {
		never.push('worktreeOpened');
	}
	if (facts.worktree?.isDefault) {
		never.push('worktreeDefault');
	}
	if (never.length) return { kind: 'never', reasons: never };

	const safe: BranchCleanupSafeReason[] = [];
	switch (facts.merged.kind) {
		case 'merged':
			safe.push('merged');
			break;
		case 'squashed':
			safe.push('squashMerged');
			break;
		case 'rebased':
			safe.push('rebaseMerged');
			break;
	}
	const landed = safe.length > 0;

	const gone = facts.upstream.state === 'gone';
	if (gone && facts.ownCommits === 0) {
		safe.push('upstreamGoneNoOwnCommits');
	}

	const review: BranchCleanupReviewReason[] = [];
	const { worktree } = facts;
	if (worktree != null) {
		if (worktree.agentActive) {
			review.push('worktreeAgentActive');
		}
		if (worktree.hasWorkingChanges === undefined) {
			review.push('worktreeChangesUnknown');
		} else if (worktree.hasWorkingChanges) {
			review.push('worktreeHasChanges');
		}
		if (worktree.locked) {
			review.push('worktreeLocked');
		}
	}

	if (!landed) {
		if (gone && (facts.ownCommits === undefined || facts.ownCommits > 0)) {
			review.push('upstreamGoneWithOwnCommits');
		}
		if (
			facts.lastCommitDate != null &&
			options.now - facts.lastCommitDate > options.staleThresholdDays * msPerDay
		) {
			review.push('stale');
		}
	}

	if (review.length) return { kind: 'review', reasons: [...review, ...safe] };
	if (safe.length) return { kind: 'safe', reasons: safe };
	return undefined;
}

export function classifyWorktreeForCleanup(facts: WorktreeCleanupFacts): BranchCleanupResult | undefined {
	if (facts.prunable && !facts.opened && !facts.isDefault) return { kind: 'safe', reasons: ['worktreePrunable'] };
	return undefined;
}

export function summarizeBranchCleanup(results: Iterable<BranchCleanupResult | undefined>): BranchCleanupSummary {
	let safe = 0;
	let review = 0;
	for (const result of results) {
		if (result?.kind === 'safe') {
			safe++;
		} else if (result?.kind === 'review') {
			review++;
		}
	}
	return { safe: safe, review: review };
}

export function compareBranchCleanupItems(a: BranchCleanupItem, b: BranchCleanupItem): number {
	if (a.kind !== b.kind) return a.kind === 'safe' ? -1 : 1;

	if (a.lastCommitDate !== b.lastCommitDate) {
		if (a.lastCommitDate == null) return 1;
		if (b.lastCommitDate == null) return -1;
		return a.lastCommitDate - b.lastCommitDate;
	}

	return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function getBranchCleanupUpstreamState(
	upstream: { readonly missing: boolean } | undefined,
): BranchCleanupFacts['upstream']['state'] {
	if (upstream == null) return 'none';

	return upstream.missing ? 'gone' : 'tracking';
}

export function getBranchCleanupMergedState(
	status: GitBranchMergedStatus | undefined,
	target: string,
): BranchCleanupFacts['merged'] {
	if (status == null) return { kind: 'unknown' };
	if (!status.merged) return { kind: 'none' };

	const into = status.localBranchOnly?.name ?? target;
	switch (status.confidence) {
		case 'highest':
			return { kind: 'merged', into: into };
		case 'high':
			return { kind: 'rebased', into: into };
		default:
			return { kind: 'unknown' };
	}
}

export function resolveBranchCleanupDefaultTarget(
	defaultBranch: string | undefined,
	hasBranch: (name: string) => boolean,
	remoteNames: readonly string[],
): string | undefined {
	if (defaultBranch) {
		if (hasBranch(defaultBranch)) return defaultBranch;

		const local = splitRemoteBranchName(defaultBranch, remoteNames)?.[1];
		if (local != null && hasBranch(local)) return local;
	}

	return fallbackDefaultTargets.find(hasBranch);
}

export function selectBranchCleanupTarget(
	branch: { readonly name: string; readonly upstream?: { readonly name: string } },
	candidates: readonly (string | undefined)[],
	hasBranch: (name: string) => boolean,
	remoteNames: readonly string[],
): string | undefined {
	for (const candidate of candidates) {
		if (!candidate || !hasBranch(candidate)) continue;
		if (candidate === branch.name || candidate === branch.upstream?.name) continue;
		if (splitRemoteBranchName(candidate, remoteNames)?.[1] === branch.name) continue;

		return candidate;
	}

	return undefined;
}

export function getAgentActiveWorktreePaths(
	sessions: Iterable<{ readonly worktreePath?: string; readonly phase: string }>,
): string[] {
	const paths = new Set<string>();
	for (const session of sessions) {
		if (session.phase === 'ended' || !session.worktreePath) continue;

		paths.add(session.worktreePath);
	}

	return [...paths].sort();
}

export function isWorktreeAgentActive(worktreePath: string, agentActivePaths: readonly string[]): boolean {
	return agentActivePaths.some(path => arePathsEqual(path, worktreePath));
}

export function createBranchCleanupFacts(
	branch: {
		readonly name: string;
		readonly sha?: string;
		readonly current: boolean;
		readonly date: Date | undefined;
		readonly upstream?: { readonly missing: boolean };
	},
	context: {
		isDefault: boolean;
		protectedPatterns: readonly string[];
		merged: BranchCleanupFacts['merged'];
		ownCommits: number | undefined;
		worktree: BranchCleanupFacts['worktree'];
	},
): BranchCleanupFacts {
	return {
		name: branch.name,
		sha: branch.sha ?? '',
		current: branch.current,
		isDefault: context.isDefault,
		protected: isProtectedBranchName(branch.name, context.protectedPatterns),
		upstream: { state: getBranchCleanupUpstreamState(branch.upstream) },
		merged: context.merged,
		ownCommits: context.ownCommits,
		lastCommitDate: branch.date?.getTime(),
		worktree: context.worktree,
	};
}

export function createBranchCleanupScan(
	repoPath: string,
	branches: readonly BranchCleanupBranchEntry[],
	worktrees: readonly BranchCleanupWorktreeEntry[],
	options: BranchCleanupOptions,
): BranchCleanupScan {
	const items: BranchCleanupScanItem[] = [];
	const coveredWorktreePaths: string[] = [];

	for (const { facts, upstreamName } of branches) {
		const result = classifyBranchForCleanup(facts, options);
		if (result == null || result.kind === 'never') continue;

		const { worktree } = facts;
		if (worktree != null) {
			coveredWorktreePaths.push(worktree.path);
		}

		const upstreamState = facts.upstream.state;
		items.push({
			type: 'branch',
			name: facts.name,
			sha: facts.sha,
			kind: result.kind,
			reasons: result.reasons,
			mergedInto: facts.merged.into,
			ownCommits: facts.ownCommits,
			lastCommitDate: facts.lastCommitDate,
			upstream:
				upstreamName != null && upstreamState !== 'none'
					? { name: upstreamName, state: upstreamState }
					: undefined,
			worktree:
				worktree != null
					? {
							path: worktree.path,
							hasWorkingChanges: worktree.hasWorkingChanges,
							agentActive: worktree.agentActive,
						}
					: undefined,
		});
	}

	for (const worktree of worktrees) {
		if (coveredWorktreePaths.some(path => arePathsEqual(path, worktree.path))) continue;

		const result = classifyWorktreeForCleanup(worktree);
		if (result == null || result.kind === 'never') continue;

		items.push({
			type: 'worktree',
			name: worktree.name,
			sha: worktree.sha ?? '',
			kind: result.kind,
			reasons: result.reasons,
			worktree: {
				path: worktree.path,
				hasWorkingChanges: worktree.hasWorkingChanges,
				agentActive: worktree.agentActive,
			},
		});
	}

	items.sort(compareBranchCleanupItems);

	return { repoPath: repoPath, scannedAt: options.now, items: items, summary: summarizeBranchCleanup(items) };
}
