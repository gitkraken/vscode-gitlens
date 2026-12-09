import * as assert from 'assert';
import type {
	BranchCleanupDeleteItem,
	BranchCleanupDeleteResult,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import {
	buildBranchCleanupPlan,
	countBranchCleanupItems,
	countBranchCleanupRemoteBranches,
	createBranchCleanupDeleteRequest,
	filterBranchCleanupItems,
	getBranchCleanupDeleteProgress,
	getBranchCleanupItemKey,
	getBranchCleanupSelectAllState,
	getDefaultBranchCleanupSelection,
	getSelectedBranchCleanupItems,
	groupBranchCleanupDeleteResult,
	hasBranchCleanupDeleteLeftovers,
	hasBranchCleanupUnmergedCommits,
	isBranchCleanupDeleteResultRecent,
	reconcileBranchCleanupSelection,
	setBranchCleanupItemSelected,
	setBranchCleanupVisibleSelected,
} from '../branchCleanupWizard.utils.js';

function branch(name: string, overrides?: Partial<BranchCleanupScanItem>): BranchCleanupScanItem {
	return {
		type: 'branch',
		name: name,
		sha: `${name}-sha`,
		kind: 'safe',
		reasons: ['merged'],
		mergedInto: 'main',
		...overrides,
	};
}

function worktree(name: string, overrides?: Partial<BranchCleanupScanItem>): BranchCleanupScanItem {
	return {
		type: 'worktree',
		name: name,
		sha: '',
		kind: 'safe',
		reasons: ['worktreePrunable'],
		worktree: { path: `/worktrees/${name}`, hasWorkingChanges: undefined, agentActive: false },
		...overrides,
	};
}

function keys(items: readonly BranchCleanupScanItem[]): Set<string> {
	return new Set(items.map(getBranchCleanupItemKey));
}

function names(items: readonly BranchCleanupScanItem[]): string[] {
	return items.map(item => item.name);
}

const merged = branch('feature/merged');
const squashed = branch('feature/squashed', { reasons: ['squashMerged'] });
const stale = branch('feature/stale', { kind: 'review', reasons: ['stale'], ownCommits: 3, mergedInto: undefined });
const prunable = worktree('old-tree');
const detachedLost = worktree('lost-tree', {
	sha: 'lost-sha',
	kind: 'review',
	reasons: ['worktreeDetachedUnreachable', 'worktreePrunable'],
});
const items = [merged, squashed, prunable, stale];

suite('getBranchCleanupItemKey', () => {
	test('distinguishes a branch from a worktree with the same name', () => {
		assert.notStrictEqual(getBranchCleanupItemKey(branch('x')), getBranchCleanupItemKey(worktree('x')));
	});

	test('changes when the sha changes', () => {
		assert.notStrictEqual(
			getBranchCleanupItemKey(branch('x')),
			getBranchCleanupItemKey(branch('x', { sha: 'other' })),
		);
	});
});

suite('filterBranchCleanupItems', () => {
	test('returns every item for the all filter and an empty query', () => {
		assert.deepStrictEqual(filterBranchCleanupItems(items, 'all', ''), items);
	});

	test('keeps only the items of the selected kind', () => {
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'safe', '')), [
			'feature/merged',
			'feature/squashed',
			'old-tree',
		]);
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'review', '')), ['feature/stale']);
	});

	test('matches the name case-insensitively and ignores surrounding whitespace', () => {
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'all', '  SQUASH ')), ['feature/squashed']);
	});

	test('combines the kind filter with the query', () => {
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'review', 'merged')), []);
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'safe', 'feature')), [
			'feature/merged',
			'feature/squashed',
		]);
	});
});

suite('countBranchCleanupItems', () => {
	test('counts each filter', () => {
		assert.deepStrictEqual(countBranchCleanupItems(items, ''), { safe: 3, review: 1, all: 4 });
	});

	test('counts only the items that match the query', () => {
		assert.deepStrictEqual(countBranchCleanupItems(items, 'feature'), { safe: 2, review: 1, all: 3 });
		assert.deepStrictEqual(countBranchCleanupItems(items, 'nothing'), { safe: 0, review: 0, all: 0 });
	});
});

suite('getDefaultBranchCleanupSelection', () => {
	test('selects safe items and leaves review items unselected', () => {
		assert.deepStrictEqual(getDefaultBranchCleanupSelection(items), keys([merged, squashed, prunable]));
	});

	test('selects nothing when there are no items', () => {
		assert.strictEqual(getDefaultBranchCleanupSelection([]).size, 0);
	});
});

suite('reconcileBranchCleanupSelection', () => {
	test('keeps the selected items that are still present', () => {
		const selected = keys([merged, stale]);

		assert.deepStrictEqual(reconcileBranchCleanupSelection(selected, items), selected);
	});

	test('drops items that disappeared', () => {
		const selected = keys([merged, squashed]);

		assert.deepStrictEqual(reconcileBranchCleanupSelection(selected, [merged, stale]), keys([merged]));
	});

	test('drops items whose sha changed', () => {
		const selected = keys([merged, squashed]);
		const moved = branch('feature/merged', { sha: 'new-sha' });

		assert.deepStrictEqual(reconcileBranchCleanupSelection(selected, [moved, squashed]), keys([squashed]));
	});

	test('does not select new items', () => {
		const selected = keys([merged]);
		const added = branch('feature/new');

		assert.deepStrictEqual(reconcileBranchCleanupSelection(selected, [merged, added]), keys([merged]));
	});
});

suite('setBranchCleanupItemSelected', () => {
	test('adds and removes a key without mutating the input', () => {
		const selected = keys([merged]);
		const key = getBranchCleanupItemKey(stale);

		const added = setBranchCleanupItemSelected(selected, key, true);
		assert.deepStrictEqual(added, keys([merged, stale]));
		assert.deepStrictEqual(setBranchCleanupItemSelected(added, key, false), keys([merged]));
		assert.deepStrictEqual(selected, keys([merged]));
	});
});

suite('getBranchCleanupSelectAllState', () => {
	test('is none when no visible item is selected', () => {
		assert.strictEqual(getBranchCleanupSelectAllState(items, new Set()), 'none');
	});

	test('is none when nothing is visible', () => {
		assert.strictEqual(getBranchCleanupSelectAllState([], keys(items)), 'none');
	});

	test('is some when only part of the visible items is selected', () => {
		assert.strictEqual(getBranchCleanupSelectAllState(items, keys([merged])), 'some');
	});

	test('is all when every visible item is selected', () => {
		assert.strictEqual(getBranchCleanupSelectAllState(items, keys(items)), 'all');
	});

	test('ignores selected items that are filtered out', () => {
		assert.strictEqual(getBranchCleanupSelectAllState([stale], keys([merged, squashed])), 'none');
		assert.strictEqual(getBranchCleanupSelectAllState([stale], keys([merged, stale])), 'all');
	});
});

suite('setBranchCleanupVisibleSelected', () => {
	test('selects every visible item and keeps hidden selections', () => {
		const selected = keys([merged]);

		assert.deepStrictEqual(setBranchCleanupVisibleSelected([stale], selected, true), keys([merged, stale]));
	});

	test('deselects only the visible items', () => {
		const selected = keys([merged, squashed, stale]);

		assert.deepStrictEqual(setBranchCleanupVisibleSelected([merged, squashed], selected, false), keys([stale]));
	});
});

suite('getSelectedBranchCleanupItems', () => {
	test('returns the selected items in scan order', () => {
		assert.deepStrictEqual(getSelectedBranchCleanupItems(items, keys([stale, merged])), [merged, stale]);
	});
});

suite('countBranchCleanupRemoteBranches', () => {
	test('counts only branches whose remote branch still exists', () => {
		const tracking = branch('a', { upstream: { name: 'origin/a', state: 'tracking' } });
		const gone = branch('b', { upstream: { name: 'origin/b', state: 'gone' } });
		const none = branch('c');

		assert.strictEqual(countBranchCleanupRemoteBranches([tracking, gone, none, prunable]), 1);
		assert.strictEqual(countBranchCleanupRemoteBranches([]), 0);
	});
});

suite('hasBranchCleanupUnmergedCommits', () => {
	test('is false for safe items', () => {
		assert.strictEqual(hasBranchCleanupUnmergedCommits(merged), false);
		assert.strictEqual(hasBranchCleanupUnmergedCommits(prunable), false);
	});

	test('is true for an unmerged review branch with own commits or an unknown count', () => {
		assert.strictEqual(hasBranchCleanupUnmergedCommits(stale), true);
		assert.strictEqual(hasBranchCleanupUnmergedCommits({ ...stale, ownCommits: undefined }), true);
	});

	test('is false for a review branch that landed', () => {
		const landed = branch('landed', { kind: 'review', reasons: ['worktreeHasChanges', 'merged'] });

		assert.strictEqual(hasBranchCleanupUnmergedCommits(landed), false);
	});

	test('is false for a review branch without own commits', () => {
		assert.strictEqual(hasBranchCleanupUnmergedCommits({ ...stale, ownCommits: 0 }), false);
	});

	test('is true only for a worktree record whose commit no ref holds', () => {
		assert.strictEqual(hasBranchCleanupUnmergedCommits(detachedLost), true);
		assert.strictEqual(hasBranchCleanupUnmergedCommits({ ...prunable, kind: 'review', ownCommits: 2 }), false);
	});
});

suite('buildBranchCleanupPlan', () => {
	const dirty = branch('feature/dirty', {
		kind: 'review',
		reasons: ['worktreeHasChanges', 'merged'],
		worktree: { path: '/worktrees/dirty', hasWorkingChanges: true, agentActive: false },
	});
	const agent = branch('feature/agent', {
		kind: 'review',
		reasons: ['worktreeAgentActive', 'worktreeChangesUnknown', 'stale'],
		ownCommits: undefined,
		mergedInto: undefined,
		upstream: { name: 'origin/feature/agent', state: 'tracking' },
		worktree: { path: '/worktrees/agent', hasWorkingChanges: undefined, agentActive: true },
	});
	const tracked = branch('feature/tracked', { upstream: { name: 'origin/feature/tracked', state: 'tracking' } });
	const gone = branch('feature/gone', {
		reasons: ['upstreamGoneNoOwnCommits'],
		ownCommits: 0,
		upstream: { name: 'origin/feature/gone', state: 'gone' },
	});

	test('puts safe items in the nothing lost group only', () => {
		const plan = buildBranchCleanupPlan([merged, prunable, gone], { deleteRemotes: false });

		assert.deepStrictEqual(plan.items, [merged, prunable, gone]);
		assert.deepStrictEqual(plan.nothingLost, [merged, prunable, gone]);
		assert.deepStrictEqual(plan.unmergedCommits, []);
		assert.deepStrictEqual(plan.uncommittedChanges, []);
		assert.deepStrictEqual(plan.agentSessions, []);
		assert.deepStrictEqual(plan.remoteBranches, []);
		assert.deepStrictEqual(plan.lockedWorktrees, []);
	});

	test('puts an unmerged review branch in the unmerged commits group', () => {
		const plan = buildBranchCleanupPlan([stale], { deleteRemotes: false });

		assert.deepStrictEqual(plan.unmergedCommits, [stale]);
		assert.deepStrictEqual(plan.nothingLost, []);
	});

	test('puts a detached worktree record whose commit no ref holds in the unmerged commits group', () => {
		const plan = buildBranchCleanupPlan([prunable, detachedLost], { deleteRemotes: true });

		assert.deepStrictEqual(plan.unmergedCommits, [detachedLost]);
		assert.deepStrictEqual(plan.nothingLost, [prunable]);
		assert.deepStrictEqual(plan.remoteBranches, []);
	});

	test('puts a landed branch with worktree changes only in the uncommitted changes group', () => {
		const plan = buildBranchCleanupPlan([dirty], { deleteRemotes: false });

		assert.deepStrictEqual(plan.uncommittedChanges, [dirty]);
		assert.deepStrictEqual(plan.unmergedCommits, []);
		assert.deepStrictEqual(plan.nothingLost, []);
	});

	test('lists an item in every group whose consequence applies', () => {
		const plan = buildBranchCleanupPlan([agent], { deleteRemotes: true });

		assert.deepStrictEqual(plan.items, [agent]);
		assert.deepStrictEqual(plan.unmergedCommits, [agent]);
		assert.deepStrictEqual(plan.uncommittedChanges, [agent]);
		assert.deepStrictEqual(plan.agentSessions, [agent]);
		assert.deepStrictEqual(plan.remoteBranches, [agent]);
		assert.deepStrictEqual(plan.nothingLost, []);
	});

	test('lists remote branches only when the option is on and the remote branch still exists', () => {
		assert.deepStrictEqual(
			buildBranchCleanupPlan([tracked, gone, merged], { deleteRemotes: true }).remoteBranches,
			[tracked],
		);
		assert.deepStrictEqual(
			buildBranchCleanupPlan([tracked, gone, merged], { deleteRemotes: false }).remoteBranches,
			[],
		);
	});

	test('drops a removed item from every group', () => {
		const all = [merged, stale, agent, tracked];
		const selected = setBranchCleanupItemSelected(keys(all), getBranchCleanupItemKey(agent), false);
		const plan = buildBranchCleanupPlan(getSelectedBranchCleanupItems(all, selected), { deleteRemotes: true });

		assert.deepStrictEqual(plan.items, [merged, stale, tracked]);
		assert.deepStrictEqual(plan.nothingLost, [merged, tracked]);
		assert.deepStrictEqual(plan.unmergedCommits, [stale]);
		assert.deepStrictEqual(plan.uncommittedChanges, []);
		assert.deepStrictEqual(plan.agentSessions, []);
		assert.deepStrictEqual(plan.remoteBranches, [tracked]);
	});

	test('puts a locked worktree only in the locked group, never under nothing lost', () => {
		const locked = branch('feature/locked', {
			kind: 'review',
			reasons: ['worktreeLocked', 'worktreeHasChanges', 'merged'],
			upstream: { name: 'origin/feature/locked', state: 'tracking' },
			worktree: { path: '/worktrees/locked', hasWorkingChanges: true, agentActive: false },
		});
		const plan = buildBranchCleanupPlan([merged, locked], { deleteRemotes: true });

		assert.deepStrictEqual(plan.items, [merged, locked]);
		assert.deepStrictEqual(plan.lockedWorktrees, [locked]);
		assert.deepStrictEqual(plan.nothingLost, [merged]);
		assert.deepStrictEqual(plan.uncommittedChanges, []);
		assert.deepStrictEqual(plan.unmergedCommits, []);
		assert.deepStrictEqual(plan.remoteBranches, []);
	});

	test('is empty when nothing is selected', () => {
		assert.strictEqual(buildBranchCleanupPlan([], { deleteRemotes: true }).items.length, 0);
	});
});

suite('createBranchCleanupDeleteRequest', () => {
	const tracked = branch('tracked', { upstream: { name: 'origin/tracked', state: 'tracking', sha: 'remote-sha' } });
	const withWorktree = branch('wt', {
		kind: 'review',
		reasons: ['worktreeHasChanges', 'merged'],
		worktree: { path: '/worktrees/wt', hasWorkingChanges: true, agentActive: false },
	});
	const orphan = worktree('orphan');
	const scan: BranchCleanupScan = {
		repoPath: '/repo',
		scannedAt: 42,
		items: [tracked, withWorktree, orphan],
		summary: { safe: 2, review: 1 },
	};

	test('sends only the identity of each planned item and the scan it came from', () => {
		const plan = buildBranchCleanupPlan(scan.items, { deleteRemotes: true });

		assert.deepStrictEqual(createBranchCleanupDeleteRequest(scan, plan, { deleteRemotes: true }), {
			scannedAt: 42,
			items: [
				{ type: 'branch', name: 'tracked', sha: 'tracked-sha', worktreePath: undefined },
				{ type: 'branch', name: 'wt', sha: 'wt-sha', worktreePath: '/worktrees/wt' },
				{ type: 'worktree', name: 'orphan', sha: '', worktreePath: '/worktrees/orphan' },
			],
			deleteRemotes: true,
		});
	});

	test('asks for no remote deletes when the option is off or no planned branch has one', () => {
		const all = buildBranchCleanupPlan(scan.items, { deleteRemotes: false });
		assert.strictEqual(createBranchCleanupDeleteRequest(scan, all, { deleteRemotes: false }).deleteRemotes, false);

		const noRemotes = buildBranchCleanupPlan([withWorktree, orphan], { deleteRemotes: true });
		assert.strictEqual(
			createBranchCleanupDeleteRequest(scan, noRemotes, { deleteRemotes: true }).deleteRemotes,
			false,
		);
	});
});

suite('branch cleanup delete results', () => {
	function item(name: string, overrides: Partial<BranchCleanupDeleteItem>): BranchCleanupDeleteItem {
		return { type: 'branch', name: name, sha: `${name}-sha`, status: 'pending', ...overrides };
	}

	function result(
		items: BranchCleanupDeleteItem[],
		overrides: Partial<BranchCleanupDeleteResult> = {},
	): BranchCleanupDeleteResult {
		const count = (status: BranchCleanupDeleteItem['status']) => items.filter(i => i.status === status).length;
		return {
			repoPath: '/repo',
			startedAt: 1000,
			completedAt: 2000,
			cancelled: false,
			items: items,
			totals: {
				total: items.length,
				pending: count('pending') + count('running'),
				deleted: count('deleted'),
				failed: count('failed'),
				skipped: count('skipped'),
				remotesDeleted: 0,
				remotesFailed: 0,
				remotesSkipped: 0,
			},
			...overrides,
		};
	}

	const deleted = item('deleted', { status: 'deleted' });
	const deletedWithRemote = item('with-remote', {
		status: 'deleted',
		remote: { name: 'origin/with-remote', status: 'skipped', reason: 'remoteChanged' },
	});
	const failed = item('failed', { status: 'failed', reason: 'error', message: 'boom' });
	const skipped = item('skipped', { status: 'skipped', reason: 'changed' });
	const running = item('running', { status: 'running' });
	const pending = item('pending', {});

	test('groups items by outcome and lists remote outcomes separately', () => {
		assert.deepStrictEqual(
			groupBranchCleanupDeleteResult(result([deleted, failed, deletedWithRemote, skipped, pending])),
			{
				failed: [failed],
				skipped: [skipped],
				deleted: [deleted, deletedWithRemote],
				remotes: [deletedWithRemote],
			},
		);
	});

	test('counts finished items for the progress', () => {
		assert.deepStrictEqual(getBranchCleanupDeleteProgress(undefined), { completed: 0, total: 0 });
		assert.deepStrictEqual(
			getBranchCleanupDeleteProgress(result([deleted, failed, running, pending], { completedAt: undefined })),
			{ completed: 2, total: 4 },
		);
	});

	test('has leftovers only when something failed or was skipped', () => {
		assert.strictEqual(hasBranchCleanupDeleteLeftovers(result([deleted, deletedWithRemote])), false);
		assert.strictEqual(hasBranchCleanupDeleteLeftovers(result([deleted, failed])), true);
		assert.strictEqual(hasBranchCleanupDeleteLeftovers(result([deleted, skipped])), true);
	});

	test('treats a running or recently finished run as recent', () => {
		assert.strictEqual(
			isBranchCleanupDeleteResultRecent(result([running], { completedAt: undefined }), 1e12),
			true,
		);
		assert.strictEqual(isBranchCleanupDeleteResultRecent(result([deleted]), 2000 + 60 * 1000), true);
		assert.strictEqual(isBranchCleanupDeleteResultRecent(result([deleted]), 2000 + 60 * 60 * 1000), false);
	});
});
