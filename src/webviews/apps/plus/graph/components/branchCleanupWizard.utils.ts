import type { BranchCleanupReason, BranchCleanupScanItem } from '@gitlens/git/utils/branchCleanup.utils.js';

export type BranchCleanupFilter = 'safe' | 'review' | 'all';

export type BranchCleanupSelectAllState = 'all' | 'some' | 'none';

export type BranchCleanupPlan = {
	items: BranchCleanupScanItem[];
	nothingLost: BranchCleanupScanItem[];
	unmergedCommits: BranchCleanupScanItem[];
	uncommittedChanges: BranchCleanupScanItem[];
	agentSessions: BranchCleanupScanItem[];
	remoteBranches: BranchCleanupScanItem[];
};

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
	return (
		item.type === 'branch' &&
		item.kind === 'review' &&
		item.ownCommits !== 0 &&
		!item.reasons.some(reason => landedReasons.includes(reason))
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
	};

	for (const item of selectedItems) {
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
