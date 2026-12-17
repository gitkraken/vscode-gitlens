import type {
	BranchCleanupDeleteItem,
	BranchCleanupDeleteRequest,
	BranchCleanupDeleteResult,
	BranchCleanupReason,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { getBranchCleanupItemSignature } from '@gitlens/git/utils/branchCleanup.utils.js';

export type BranchCleanupFilter = 'safe' | 'review' | 'all';

export type BranchCleanupSelectAllState = 'all' | 'some' | 'none';

export type BranchCleanupSelection = ReadonlyMap<string, BranchCleanupScanItem>;

export type BranchCleanupPlan = {
	items: BranchCleanupScanItem[];
	nothingLost: BranchCleanupScanItem[];
	nothingLostWorktreeFolders: boolean;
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

const landedReasons: readonly BranchCleanupReason[] = ['merged', 'rebaseMerged', 'upstreamGoneNoOwnCommits'];
const riskFreeReasons: readonly BranchCleanupReason[] = [...landedReasons, 'worktreePrunable'];

export function getBranchCleanupItemKey(item: BranchCleanupScanItem): string {
	return [item.type, item.name, item.worktree?.path ?? ''].join('\n');
}

function hasLandedReason(item: BranchCleanupScanItem): boolean {
	return item.reasons.some(reason => landedReasons.includes(reason));
}

function getWorkingChangesRisk(hasWorkingChanges: boolean | undefined): number {
	if (hasWorkingChanges === false) return 0;
	return hasWorkingChanges === undefined ? 1 : 2;
}

export function isBranchCleanupItemRiskier(previous: BranchCleanupScanItem, next: BranchCleanupScanItem): boolean {
	if (next.sha !== previous.sha) return true;
	if (next.kind === 'review' && previous.kind === 'safe') return true;
	if (next.reasons.some(reason => !previous.reasons.includes(reason) && !riskFreeReasons.includes(reason))) {
		return true;
	}
	if (hasLandedReason(previous) && !hasLandedReason(next)) return true;
	if ((next.ownCommits ?? Infinity) > (previous.ownCommits ?? Infinity)) return true;

	if (next.worktree != null) {
		if (previous.worktree == null || next.worktree.path !== previous.worktree.path) return true;
		if (previous.worktree.prunable && !next.worktree.prunable) return true;
		if (next.worktree.agentActive && !previous.worktree.agentActive) return true;
		if (
			getWorkingChangesRisk(next.worktree.hasWorkingChanges) >
			getWorkingChangesRisk(previous.worktree.hasWorkingChanges)
		) {
			return true;
		}
	}

	const { upstream } = next;
	return (
		upstream?.state === 'tracking' &&
		(previous.upstream?.state !== 'tracking' || previous.upstream.sha !== upstream.sha)
	);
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

export function getDefaultBranchCleanupSelection(
	items: readonly BranchCleanupScanItem[],
): Map<string, BranchCleanupScanItem> {
	return new Map(items.filter(item => item.kind === 'safe').map(item => [getBranchCleanupItemKey(item), item]));
}

export function reconcileBranchCleanupSelection(
	selected: BranchCleanupSelection,
	items: readonly BranchCleanupScanItem[],
): { selected: Map<string, BranchCleanupScanItem>; changed: Set<string>; missing: number } {
	const reconciled = new Map<string, BranchCleanupScanItem>();
	const changed = new Set<string>();
	let listed = 0;
	for (const item of items) {
		const key = getBranchCleanupItemKey(item);
		const previous = selected.get(key);
		if (previous == null) continue;

		listed++;
		if (isBranchCleanupItemRiskier(previous, item)) {
			changed.add(key);
		} else {
			reconciled.set(key, item);
		}
	}
	return { selected: reconciled, changed: changed, missing: selected.size - listed };
}

export function setBranchCleanupItemSelected(
	selected: BranchCleanupSelection,
	item: BranchCleanupScanItem,
	value: boolean,
): Map<string, BranchCleanupScanItem> {
	const next = new Map(selected);
	const key = getBranchCleanupItemKey(item);
	if (value) {
		next.set(key, item);
	} else {
		next.delete(key);
	}
	return next;
}

export function getBranchCleanupSelectAllState(
	visible: readonly BranchCleanupScanItem[],
	selected: BranchCleanupSelection,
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
	selected: BranchCleanupSelection,
	value: boolean,
): Map<string, BranchCleanupScanItem> {
	const next = new Map(selected);
	for (const item of visible) {
		const key = getBranchCleanupItemKey(item);
		if (value) {
			next.set(key, item);
		} else {
			next.delete(key);
		}
	}
	return next;
}

export function getSelectedBranchCleanupItems(
	items: readonly BranchCleanupScanItem[],
	selected: BranchCleanupSelection,
): BranchCleanupScanItem[] {
	return items.filter(item => selected.has(getBranchCleanupItemKey(item)));
}

export function hasBranchCleanupRemoteBranch(item: BranchCleanupScanItem): boolean {
	return (
		item.type === 'branch' &&
		item.upstream?.state === 'tracking' &&
		!item.upstream.protected &&
		!item.upstream.local
	);
}

export function countBranchCleanupRemoteBranches(items: readonly BranchCleanupScanItem[]): number {
	return items.filter(item => hasBranchCleanupRemoteBranch(item) && !item.reasons.includes('worktreeLocked')).length;
}

export function hasBranchCleanupUnmergedCommits(item: BranchCleanupScanItem): boolean {
	if (item.type === 'worktree') return item.reasons.includes('worktreeDetachedUnreachable');

	return item.kind === 'review' && item.ownCommits !== 0 && !hasLandedReason(item);
}

export function hasBranchCleanupWorktreeFolder(item: BranchCleanupScanItem): boolean {
	return (
		item.type === 'branch' &&
		item.worktree != null &&
		!item.worktree.prunable &&
		!item.reasons.includes('worktreeLocked')
	);
}

export function buildBranchCleanupPlan(
	selectedItems: readonly BranchCleanupScanItem[],
	options: { deleteRemotes: boolean },
): BranchCleanupPlan {
	const plan: BranchCleanupPlan = {
		items: [...selectedItems],
		nothingLost: [],
		nothingLostWorktreeFolders: false,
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
			if (hasBranchCleanupWorktreeFolder(item)) {
				plan.nothingLostWorktreeFolders = true;
			}
		}
		if (options.deleteRemotes && hasBranchCleanupRemoteBranch(item)) {
			plan.remoteBranches.push(item);
		}
	}

	return plan;
}

export function getBranchCleanupPlanDeleteCount(plan: BranchCleanupPlan): number {
	return plan.items.length - plan.lockedWorktrees.length;
}

export function isSameBranchCleanupPlan(a: BranchCleanupPlan, b: BranchCleanupPlan): boolean {
	const groups = [
		'items',
		'nothingLost',
		'unmergedCommits',
		'uncommittedChanges',
		'agentSessions',
		'remoteBranches',
		'lockedWorktrees',
	] as const;
	return groups.every(
		group =>
			a[group].length === b[group].length &&
			a[group].every((item, i) => getBranchCleanupItemKey(item) === getBranchCleanupItemKey(b[group][i])),
	);
}

export function createBranchCleanupDeleteRequest(
	scan: BranchCleanupScan,
	plan: BranchCleanupPlan,
	selected: BranchCleanupSelection,
	options: { deleteRemotes: boolean },
): BranchCleanupDeleteRequest {
	return {
		scannedAt: scan.scannedAt,
		items: plan.items.flatMap(item => {
			const confirmed = selected.get(getBranchCleanupItemKey(item));
			if (confirmed == null || plan.lockedWorktrees.includes(item)) return [];

			return [
				{
					type: confirmed.type,
					name: confirmed.name,
					sha: confirmed.sha,
					worktreePath: confirmed.worktree?.path,
					signature: getBranchCleanupItemSignature(confirmed),
				},
			];
		}),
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

	const completed = result.items.filter(
		i => i.status !== 'pending' && i.status !== 'running' && i.reason !== 'cancelled',
	).length;
	return { completed: completed, total: result.totals.total };
}

export function getBranchCleanupAnnouncedProgress(completed: number, total: number): number {
	if (total <= 4) return completed;

	return Math.ceil((Math.floor((completed * 4) / total) * total) / 4);
}

export function hasBranchCleanupDeleteLeftovers(result: BranchCleanupDeleteResult): boolean {
	return result.totals.failed > 0 || result.totals.skipped > 0;
}

export function isBranchCleanupDeleteResultRecent(result: BranchCleanupDeleteResult, now: number): boolean {
	return result.completedAt == null || now - result.completedAt <= recentDeleteResultMs;
}
