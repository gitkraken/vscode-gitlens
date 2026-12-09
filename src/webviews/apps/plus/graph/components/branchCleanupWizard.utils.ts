import type {
	BranchCleanupDeleteItem,
	BranchCleanupDeleteRequest,
	BranchCleanupDeleteResult,
	BranchCleanupReason,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';

export type BranchCleanupFilter = 'safe' | 'review' | 'all';

export type BranchCleanupSelectAllState = 'all' | 'some' | 'none';

export type BranchCleanupPlan = {
	items: BranchCleanupScanItem[];
	nothingLost: BranchCleanupScanItem[];
	unmergedCommits: BranchCleanupScanItem[];
	uncommittedChanges: BranchCleanupScanItem[];
	agentSessions: BranchCleanupScanItem[];
	remoteBranches: BranchCleanupScanItem[];
	lockedWorktrees: BranchCleanupScanItem[];
};

export type BranchCleanupDeleteGroups = {
	failed: BranchCleanupDeleteItem[];
	skipped: BranchCleanupDeleteItem[];
	deleted: BranchCleanupDeleteItem[];
	remotes: BranchCleanupDeleteItem[];
};

const recentDeleteResultMs = 10 * 60 * 1000;

const landedReasons: readonly BranchCleanupReason[] = [
	'merged',
	'squashMerged',
	'rebaseMerged',
	'upstreamGoneNoOwnCommits',
];

export function getBranchCleanupItemKey(item: BranchCleanupScanItem): string {
	return [item.type, item.name, item.sha, item.worktree?.path ?? ''].join('\n');
}

function matchesBranchCleanupQuery(item: BranchCleanupScanItem, query: string): boolean {
	return !query || item.name.toLocaleLowerCase().includes(query);
}

function normalizeBranchCleanupQuery(query: string): string {
	return query.trim().toLocaleLowerCase();
}

export function filterBranchCleanupItems(
	items: readonly BranchCleanupScanItem[],
	filter: BranchCleanupFilter,
	query: string,
): BranchCleanupScanItem[] {
	const normalized = normalizeBranchCleanupQuery(query);
	return items.filter(
		item => (filter === 'all' || item.kind === filter) && matchesBranchCleanupQuery(item, normalized),
	);
}

export function countBranchCleanupItems(
	items: readonly BranchCleanupScanItem[],
	query: string,
): Record<BranchCleanupFilter, number> {
	const normalized = normalizeBranchCleanupQuery(query);
	const counts: Record<BranchCleanupFilter, number> = { safe: 0, review: 0, all: 0 };
	for (const item of items) {
		if (!matchesBranchCleanupQuery(item, normalized)) continue;

		counts[item.kind]++;
		counts.all++;
	}
	return counts;
}

export function getDefaultBranchCleanupSelection(items: readonly BranchCleanupScanItem[]): Set<string> {
	return new Set(items.filter(item => item.kind === 'safe').map(getBranchCleanupItemKey));
}

export function reconcileBranchCleanupSelection(
	selected: ReadonlySet<string>,
	items: readonly BranchCleanupScanItem[],
): Set<string> {
	const reconciled = new Set<string>();
	for (const item of items) {
		const key = getBranchCleanupItemKey(item);
		if (selected.has(key)) {
			reconciled.add(key);
		}
	}
	return reconciled;
}

export function setBranchCleanupItemSelected(selected: ReadonlySet<string>, key: string, value: boolean): Set<string> {
	const next = new Set(selected);
	if (value) {
		next.add(key);
	} else {
		next.delete(key);
	}
	return next;
}

export function getBranchCleanupSelectAllState(
	visible: readonly BranchCleanupScanItem[],
	selected: ReadonlySet<string>,
): BranchCleanupSelectAllState {
	let count = 0;
	for (const item of visible) {
		if (selected.has(getBranchCleanupItemKey(item))) {
			count++;
		}
	}

	if (count === 0) return 'none';
	return count === visible.length ? 'all' : 'some';
}

export function setBranchCleanupVisibleSelected(
	visible: readonly BranchCleanupScanItem[],
	selected: ReadonlySet<string>,
	value: boolean,
): Set<string> {
	const next = new Set(selected);
	for (const item of visible) {
		const key = getBranchCleanupItemKey(item);
		if (value) {
			next.add(key);
		} else {
			next.delete(key);
		}
	}
	return next;
}

export function getSelectedBranchCleanupItems(
	items: readonly BranchCleanupScanItem[],
	selected: ReadonlySet<string>,
): BranchCleanupScanItem[] {
	return items.filter(item => selected.has(getBranchCleanupItemKey(item)));
}

export function hasBranchCleanupRemoteBranch(item: BranchCleanupScanItem): boolean {
	return item.type === 'branch' && item.upstream?.state === 'tracking';
}

export function countBranchCleanupRemoteBranches(items: readonly BranchCleanupScanItem[]): number {
	return items.filter(hasBranchCleanupRemoteBranch).length;
}

export function hasBranchCleanupUnmergedCommits(item: BranchCleanupScanItem): boolean {
	if (item.type === 'worktree') return item.reasons.includes('worktreeDetachedUnreachable');

	return (
		item.kind === 'review' && item.ownCommits !== 0 && !item.reasons.some(reason => landedReasons.includes(reason))
	);
}

export function buildBranchCleanupPlan(
	selectedItems: readonly BranchCleanupScanItem[],
	options: { deleteRemotes: boolean },
): BranchCleanupPlan {
	const plan: BranchCleanupPlan = {
		items: [...selectedItems],
		nothingLost: [],
		unmergedCommits: [],
		uncommittedChanges: [],
		agentSessions: [],
		remoteBranches: [],
		lockedWorktrees: [],
	};

	for (const item of selectedItems) {
		if (item.reasons.includes('worktreeLocked')) {
			plan.lockedWorktrees.push(item);
			continue;
		}

		let hasWarning = false;
		if (hasBranchCleanupUnmergedCommits(item)) {
			plan.unmergedCommits.push(item);
			hasWarning = true;
		}
		if (item.reasons.includes('worktreeHasChanges') || item.reasons.includes('worktreeChangesUnknown')) {
			plan.uncommittedChanges.push(item);
			hasWarning = true;
		}
		if (item.reasons.includes('worktreeAgentActive')) {
			plan.agentSessions.push(item);
			hasWarning = true;
		}
		if (!hasWarning) {
			plan.nothingLost.push(item);
		}
		if (options.deleteRemotes && hasBranchCleanupRemoteBranch(item)) {
			plan.remoteBranches.push(item);
		}
	}

	return plan;
}

export function createBranchCleanupDeleteRequest(
	scan: BranchCleanupScan,
	plan: BranchCleanupPlan,
	options: { deleteRemotes: boolean },
): BranchCleanupDeleteRequest {
	return {
		scannedAt: scan.scannedAt,
		items: plan.items.map(item => ({
			type: item.type,
			name: item.name,
			sha: item.sha,
			worktreePath: item.worktree?.path,
		})),
		deleteRemotes: options.deleteRemotes && plan.remoteBranches.length > 0,
	};
}

export function groupBranchCleanupDeleteResult(result: BranchCleanupDeleteResult): BranchCleanupDeleteGroups {
	const groups: BranchCleanupDeleteGroups = { failed: [], skipped: [], deleted: [], remotes: [] };
	for (const item of result.items) {
		switch (item.status) {
			case 'failed':
				groups.failed.push(item);
				break;
			case 'skipped':
				groups.skipped.push(item);
				break;
			case 'deleted':
				groups.deleted.push(item);
				break;
		}

		if (item.remote != null) {
			groups.remotes.push(item);
		}
	}
	return groups;
}

export function getBranchCleanupDeleteProgress(result: BranchCleanupDeleteResult | undefined): {
	completed: number;
	total: number;
} {
	if (result == null) return { completed: 0, total: 0 };

	return { completed: result.totals.total - result.totals.pending, total: result.totals.total };
}

export function hasBranchCleanupDeleteLeftovers(result: BranchCleanupDeleteResult): boolean {
	return result.totals.failed > 0 || result.totals.skipped > 0;
}

export function isBranchCleanupDeleteResultRecent(result: BranchCleanupDeleteResult, now: number): boolean {
	return result.completedAt == null || now - result.completedAt <= recentDeleteResultMs;
}
