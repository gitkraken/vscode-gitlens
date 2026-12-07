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

export type BranchCleanupItem = { name: string; lastCommitDate: number | undefined; kind: 'safe' | 'review' };

const msPerDay = 24 * 60 * 60 * 1000;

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

export function summarizeBranchCleanup(results: Iterable<BranchCleanupResult | undefined>): {
	safe: number;
	review: number;
} {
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
