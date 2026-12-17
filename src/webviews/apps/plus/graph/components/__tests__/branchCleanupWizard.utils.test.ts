import * as assert from 'assert';
import type {
	BranchCleanupDeleteItem,
	BranchCleanupDeleteResult,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { getBranchCleanupItemSignature } from '@gitlens/git/utils/branchCleanup.utils.js';
import type { BranchCleanupSelection } from '../branchCleanupWizard.utils.js';
import {
	buildBranchCleanupPlan,
	countBranchCleanupItems,
	countBranchCleanupRemoteBranches,
	createBranchCleanupDeleteRequest,
	filterBranchCleanupItems,
	getBranchCleanupAnnouncedProgress,
	getBranchCleanupDeleteProgress,
	getBranchCleanupItemKey,
	getBranchCleanupPlanDeleteCount,
	getBranchCleanupSelectAllState,
	getDefaultBranchCleanupSelection,
	getSelectedBranchCleanupItems,
	groupBranchCleanupDeleteResult,
	hasBranchCleanupDeleteLeftovers,
	hasBranchCleanupRemoteBranch,
	hasBranchCleanupUnmergedCommits,
	hasBranchCleanupWorktreeFolder,
	isBranchCleanupDeleteResultRecent,
	isBranchCleanupItemRiskier,
	isSameBranchCleanupPlan,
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

function keys(items: readonly BranchCleanupScanItem[]): Map<string, BranchCleanupScanItem> {
	return new Map(items.map(item => [getBranchCleanupItemKey(item), item]));
}

function keySet(selected: BranchCleanupSelection): Set<string> {
	return new Set(selected.keys());
}

function names(items: readonly BranchCleanupScanItem[]): string[] {
	return items.map(item => item.name);
}

const merged = branch('feature/merged');
const rebased = branch('feature/rebased', { reasons: ['rebaseMerged'] });
const stale = branch('feature/stale', { kind: 'review', reasons: ['stale'], ownCommits: 3, mergedInto: undefined });
const prunable = worktree('old-tree');
const detachedLost = worktree('lost-tree', {
	sha: 'lost-sha',
	kind: 'review',
	reasons: ['worktreeDetachedUnreachable', 'worktreePrunable'],
});
const items = [merged, rebased, prunable, stale];

suite('hasBranchCleanupRemoteBranch', () => {
	test('is true for a tracked, unprotected remote upstream', () => {
		assert.strictEqual(
			hasBranchCleanupRemoteBranch(branch('a', { upstream: { name: 'origin/a', state: 'tracking' } })),
			true,
		);
	});

	test('is false when the upstream is a local branch', () => {
		assert.strictEqual(
			hasBranchCleanupRemoteBranch(branch('a', { upstream: { name: 'main', state: 'tracking', local: true } })),
			false,
		);
	});
});

suite('getBranchCleanupItemKey', () => {
	test('distinguishes a branch from a worktree with the same name', () => {
		assert.notStrictEqual(getBranchCleanupItemKey(branch('x')), getBranchCleanupItemKey(worktree('x')));
	});

	test('stays the same when the sha changes, so a moved item is matched to its selection', () => {
		assert.strictEqual(
			getBranchCleanupItemKey(branch('x')),
			getBranchCleanupItemKey(branch('x', { sha: 'other' })),
		);
	});

	test('changes with the worktree path', () => {
		assert.notStrictEqual(
			getBranchCleanupItemKey(worktree('x')),
			getBranchCleanupItemKey(
				worktree('x', { worktree: { path: '/elsewhere', hasWorkingChanges: false, agentActive: false } }),
			),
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
			'feature/rebased',
			'old-tree',
		]);
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'review', '')), ['feature/stale']);
	});

	test('matches the name case-insensitively and ignores surrounding whitespace', () => {
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'all', '  REBASED ')), ['feature/rebased']);
	});

	test('combines the kind filter with the query', () => {
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'review', 'merged')), []);
		assert.deepStrictEqual(names(filterBranchCleanupItems(items, 'safe', 'feature')), [
			'feature/merged',
			'feature/rebased',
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
		assert.deepStrictEqual(getDefaultBranchCleanupSelection(items), keys([merged, rebased, prunable]));
		assert.strictEqual(getDefaultBranchCleanupSelection(items).get(getBranchCleanupItemKey(merged)), merged);
	});

	test('selects nothing when there are no items', () => {
		assert.strictEqual(getDefaultBranchCleanupSelection([]).size, 0);
	});
});

suite('isBranchCleanupItemRiskier', () => {
	const cleanTree = { path: '/worktrees/wt3', hasWorkingChanges: false, agentActive: false };
	const clean = branch('wt3', { worktree: cleanTree });
	const dirty = branch('wt3', {
		kind: 'review',
		reasons: ['worktreeHasChanges', 'merged'],
		worktree: { ...cleanTree, hasWorkingChanges: true },
	});
	const tracked = branch('x', { upstream: { name: 'origin/x', state: 'tracking', sha: 'r1' } });

	test('is false for an unchanged item', () => {
		assert.strictEqual(isBranchCleanupItemRiskier(merged, { ...merged }), false);
	});

	test('is true when a clean worktree gains changes or its changes can no longer be checked', () => {
		const unknown = branch('wt3', {
			kind: 'review',
			reasons: ['worktreeChangesUnknown', 'merged'],
			worktree: { ...cleanTree, hasWorkingChanges: undefined },
		});

		assert.strictEqual(isBranchCleanupItemRiskier(clean, dirty), true);
		assert.strictEqual(isBranchCleanupItemRiskier(clean, unknown), true);
	});

	test('is true when a missing worktree folder reappears, but not when it disappears', () => {
		const missing = branch('wt3', { worktree: { ...cleanTree, prunable: true } });
		const present = branch('wt3', { worktree: { ...cleanTree, prunable: false } });

		assert.strictEqual(isBranchCleanupItemRiskier(missing, present), true);
		assert.strictEqual(isBranchCleanupItemRiskier(missing, { ...missing }), false);
		assert.strictEqual(isBranchCleanupItemRiskier(present, missing), false);
	});

	test('is true when an agent attaches, the branch moves, or more commits would be lost', () => {
		assert.strictEqual(
			isBranchCleanupItemRiskier(clean, branch('wt3', { worktree: { ...cleanTree, agentActive: true } })),
			true,
		);
		assert.strictEqual(isBranchCleanupItemRiskier(merged, { ...merged, sha: 'moved' }), true);
		assert.strictEqual(isBranchCleanupItemRiskier(stale, { ...stale, ownCommits: 4 }), true);
		assert.strictEqual(isBranchCleanupItemRiskier(stale, { ...stale, ownCommits: undefined }), true);
	});

	test('is true when a worktree folder appears on a branch that had none', () => {
		assert.strictEqual(isBranchCleanupItemRiskier(merged, branch(merged.name, { worktree: cleanTree })), true);
		assert.strictEqual(isBranchCleanupItemRiskier(branch('wt3', { worktree: cleanTree }), branch('wt3')), false);
	});

	test('is true when the worktree folder is a different one', () => {
		assert.strictEqual(
			isBranchCleanupItemRiskier(
				clean,
				branch('wt3', { worktree: { ...cleanTree, path: '/worktrees/elsewhere' } }),
			),
			true,
		);
	});

	test('is true when a landed branch no longer counts as landed', () => {
		assert.strictEqual(isBranchCleanupItemRiskier(dirty, { ...dirty, reasons: ['worktreeHasChanges'] }), true);
		assert.strictEqual(isBranchCleanupItemRiskier(merged, { ...stale, name: merged.name, sha: merged.sha }), true);
	});

	test('is true when its remote branch appears or moves', () => {
		assert.strictEqual(isBranchCleanupItemRiskier(branch('x'), tracked), true);
		assert.strictEqual(
			isBranchCleanupItemRiskier(
				tracked,
				branch('x', { upstream: { name: 'origin/x', state: 'tracking', sha: 'r2' } }),
			),
			true,
		);
	});

	test('is false for a change that only makes the item safer', () => {
		assert.strictEqual(isBranchCleanupItemRiskier(dirty, clean), false);
		assert.strictEqual(isBranchCleanupItemRiskier(stale, { ...stale, ownCommits: 1 }), false);
		assert.strictEqual(
			isBranchCleanupItemRiskier(stale, { ...stale, kind: 'safe', reasons: ['merged'], ownCommits: 0 }),
			false,
		);
		assert.strictEqual(
			isBranchCleanupItemRiskier(tracked, branch('x', { upstream: { name: 'origin/x', state: 'gone' } })),
			false,
		);
		assert.strictEqual(
			isBranchCleanupItemRiskier(merged, { ...merged, reasons: ['upstreamGoneNoOwnCommits'] }),
			false,
		);
	});
});

suite('reconcileBranchCleanupSelection', () => {
	const cleanTree = { path: '/worktrees/wt3', hasWorkingChanges: false, agentActive: false };
	const clean = branch('wt3', { worktree: cleanTree });
	const dirty = branch('wt3', {
		kind: 'review',
		reasons: ['worktreeHasChanges', 'merged'],
		worktree: { ...cleanTree, hasWorkingChanges: true },
	});

	test('keeps the selected items that are still present and unchanged', () => {
		const selected = keys([merged, stale]);
		const result = reconcileBranchCleanupSelection(selected, items);

		assert.deepStrictEqual(result.selected, selected);
		assert.strictEqual(result.changed.size, 0);
		assert.strictEqual(result.missing, 0);
	});

	test('drops items that disappeared without reporting them as changed, and counts them as missing', () => {
		const result = reconcileBranchCleanupSelection(keys([merged, rebased]), [merged, stale]);

		assert.deepStrictEqual(keySet(result.selected), keySet(keys([merged])));
		assert.strictEqual(result.changed.size, 0);
		assert.strictEqual(result.missing, 1);
	});

	test('counts a selected item whose key changed because a worktree appeared as missing', () => {
		const withWorktree = branch('feature/merged', {
			worktree: { path: '/worktrees/m', hasWorkingChanges: false, agentActive: false },
		});

		const result = reconcileBranchCleanupSelection(keys([merged]), [withWorktree]);

		assert.strictEqual(result.selected.size, 0);
		assert.strictEqual(result.changed.size, 0);
		assert.strictEqual(result.missing, 1);
	});

	test('does not count unselected items or changed items as missing', () => {
		const moved = branch('feature/merged', { sha: 'new-sha' });

		const result = reconcileBranchCleanupSelection(keys([merged]), [moved, stale]);

		assert.strictEqual(result.changed.size, 1);
		assert.strictEqual(result.missing, 0);
	});

	test('counts every selected item as missing when nothing is listed', () => {
		assert.strictEqual(reconcileBranchCleanupSelection(keys([merged, stale]), []).missing, 2);
	});

	test('deselects and reports an item that got riskier', () => {
		const moved = branch('feature/merged', { sha: 'new-sha' });

		const result = reconcileBranchCleanupSelection(keys([clean, merged, rebased]), [dirty, moved, rebased]);

		assert.deepStrictEqual(keySet(result.selected), keySet(keys([rebased])));
		assert.deepStrictEqual(result.changed, keySet(keys([dirty, moved])));
	});

	test('keeps an item that only got safer, and remembers its new state', () => {
		const result = reconcileBranchCleanupSelection(keys([dirty]), [clean]);

		assert.strictEqual(result.selected.get(getBranchCleanupItemKey(clean)), clean);
		assert.strictEqual(result.changed.size, 0);
	});

	test('does not select new items', () => {
		const added = branch('feature/new');

		assert.deepStrictEqual(
			keySet(reconcileBranchCleanupSelection(keys([merged]), [merged, added]).selected),
			keySet(keys([merged])),
		);
	});
});

suite('setBranchCleanupItemSelected', () => {
	test('adds and removes an item without mutating the input', () => {
		const selected = keys([merged]);

		const added = setBranchCleanupItemSelected(selected, stale, true);
		assert.deepStrictEqual(added, keys([merged, stale]));
		assert.deepStrictEqual(setBranchCleanupItemSelected(added, stale, false), keys([merged]));
		assert.deepStrictEqual(selected, keys([merged]));
	});
});

suite('getBranchCleanupSelectAllState', () => {
	test('is none when no visible item is selected', () => {
		assert.strictEqual(getBranchCleanupSelectAllState(items, new Map()), 'none');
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
		assert.strictEqual(getBranchCleanupSelectAllState([stale], keys([merged, rebased])), 'none');
		assert.strictEqual(getBranchCleanupSelectAllState([stale], keys([merged, stale])), 'all');
	});
});

suite('setBranchCleanupVisibleSelected', () => {
	test('selects every visible item and keeps hidden selections', () => {
		const selected = keys([merged]);

		assert.deepStrictEqual(setBranchCleanupVisibleSelected([stale], selected, true), keys([merged, stale]));
	});

	test('deselects only the visible items', () => {
		const selected = keys([merged, rebased, stale]);

		assert.deepStrictEqual(setBranchCleanupVisibleSelected([merged, rebased], selected, false), keys([stale]));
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

	test('matches the plan remote group when a locked worktree branch tracks an upstream', () => {
		const tracking = branch('a', { upstream: { name: 'origin/a', state: 'tracking' } });
		const locked = branch('b', {
			reasons: ['worktreeLocked', 'merged'],
			upstream: { name: 'origin/b', state: 'tracking' },
		});
		const selected = [tracking, locked];

		assert.strictEqual(countBranchCleanupRemoteBranches(selected), 1);
		assert.strictEqual(
			countBranchCleanupRemoteBranches(selected),
			buildBranchCleanupPlan(selected, { deleteRemotes: true }).remoteBranches.length,
		);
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

	test('is true for a possibly squash merged branch unless it has no commits of its own', () => {
		const possiblySquashed = branch('squashed', {
			kind: 'review',
			reasons: ['possiblySquashMerged'],
			ownCommits: 2,
		});

		assert.strictEqual(hasBranchCleanupUnmergedCommits(possiblySquashed), true);
		assert.strictEqual(hasBranchCleanupUnmergedCommits({ ...possiblySquashed, ownCommits: 0 }), false);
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

	test('excludes a protected remote branch while keeping the local branch', () => {
		const protectedRemote = branch('dev', {
			upstream: { name: 'origin/develop', state: 'tracking', sha: 'x', protected: true },
		});
		const plan = buildBranchCleanupPlan([protectedRemote, tracked], { deleteRemotes: true });
		assert.deepStrictEqual(plan.items, [protectedRemote, tracked]);
		assert.deepStrictEqual(plan.remoteBranches, [tracked]);
		assert.strictEqual(countBranchCleanupRemoteBranches([protectedRemote, tracked]), 1);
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
		const selected = setBranchCleanupItemSelected(keys(all), agent, false);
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

	test('puts a locked worktree-type item only in the locked group', () => {
		const lockedTree = worktree('locked-tree', { kind: 'review', reasons: ['worktreeLocked', 'worktreePrunable'] });
		const plan = buildBranchCleanupPlan([lockedTree], { deleteRemotes: false });

		assert.deepStrictEqual(plan.lockedWorktrees, [lockedTree]);
		assert.deepStrictEqual(plan.nothingLost, []);
		assert.strictEqual(plan.nothingLostWorktreeFolders, false);
	});

	test('flags a nothing lost group that deletes a worktree folder', () => {
		const withFolder = branch('feature/folder', {
			worktree: { path: '/worktrees/folder', hasWorkingChanges: false, agentActive: false },
		});

		assert.strictEqual(
			buildBranchCleanupPlan([merged, prunable], { deleteRemotes: false }).nothingLostWorktreeFolders,
			false,
		);
		assert.strictEqual(
			buildBranchCleanupPlan([merged, withFolder], { deleteRemotes: false }).nothingLostWorktreeFolders,
			true,
		);
		assert.strictEqual(
			buildBranchCleanupPlan([stale, withFolder], { deleteRemotes: false }).nothingLostWorktreeFolders,
			true,
		);
		assert.strictEqual(buildBranchCleanupPlan([], { deleteRemotes: false }).nothingLostWorktreeFolders, false);
	});

	test('does not flag a worktree folder that is already missing', () => {
		const missing = branch('feature/missing', {
			worktree: { path: '/worktrees/missing', hasWorkingChanges: false, agentActive: false, prunable: true },
		});
		const plan = buildBranchCleanupPlan([merged, missing], { deleteRemotes: false });

		assert.deepStrictEqual(plan.nothingLost, [merged, missing]);
		assert.strictEqual(plan.nothingLostWorktreeFolders, false);
	});

	test('does not flag worktree folders that are warned about or skipped', () => {
		assert.strictEqual(buildBranchCleanupPlan([dirty], { deleteRemotes: false }).nothingLostWorktreeFolders, false);
		assert.strictEqual(
			buildBranchCleanupPlan(
				[
					branch('feature/locked', {
						kind: 'review',
						reasons: ['worktreeLocked', 'merged'],
						worktree: { path: '/worktrees/locked', hasWorkingChanges: false, agentActive: false },
					}),
				],
				{ deleteRemotes: false },
			).nothingLostWorktreeFolders,
			false,
		);
	});

	test('is empty when nothing is selected', () => {
		assert.strictEqual(buildBranchCleanupPlan([], { deleteRemotes: true }).items.length, 0);
	});

	test('counts only the items a delete will attempt, leaving out locked worktrees', () => {
		const locked = branch('feature/locked', { kind: 'review', reasons: ['worktreeLocked', 'merged'] });

		assert.strictEqual(
			getBranchCleanupPlanDeleteCount(buildBranchCleanupPlan([merged, stale, locked], { deleteRemotes: false })),
			2,
		);
		assert.strictEqual(
			getBranchCleanupPlanDeleteCount(buildBranchCleanupPlan([locked], { deleteRemotes: false })),
			0,
		);
	});
});

suite('hasBranchCleanupWorktreeFolder', () => {
	const folder = { path: '/worktrees/x', hasWorkingChanges: false, agentActive: false };

	test('is true only for a branch whose unlocked worktree folder is deleted with it', () => {
		assert.strictEqual(hasBranchCleanupWorktreeFolder(branch('x', { worktree: folder })), true);
		assert.strictEqual(hasBranchCleanupWorktreeFolder(branch('x')), false);
		assert.strictEqual(hasBranchCleanupWorktreeFolder(worktree('x')), false);
		assert.strictEqual(
			hasBranchCleanupWorktreeFolder(branch('x', { reasons: ['worktreeLocked'], worktree: folder })),
			false,
		);
	});
});

suite('isSameBranchCleanupPlan', () => {
	const dirtyMerged = branch('feature/merged', {
		kind: 'review',
		reasons: ['worktreeHasChanges', 'merged'],
		worktree: undefined,
	});
	const plan = (selected: BranchCleanupScanItem[]) => buildBranchCleanupPlan(selected, { deleteRemotes: false });

	test('is true when every group holds the same items', () => {
		assert.strictEqual(
			isSameBranchCleanupPlan(plan([merged, stale]), plan([merged, { ...stale, ownCommits: 2 }])),
			true,
		);
	});

	test('is false when an item was removed or moved to another group', () => {
		assert.strictEqual(isSameBranchCleanupPlan(plan([merged, stale]), plan([merged])), false);
		assert.strictEqual(isSameBranchCleanupPlan(plan([merged, stale]), plan([dirtyMerged, stale])), false);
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

	test('sends the identity and the confirmed consequences of each planned item, and the scan it came from', () => {
		const plan = buildBranchCleanupPlan(scan.items, { deleteRemotes: true });

		assert.deepStrictEqual(
			createBranchCleanupDeleteRequest(scan, plan, keys(scan.items), { deleteRemotes: true }),
			{
				scannedAt: 42,
				items: [
					{
						type: 'branch',
						name: 'tracked',
						sha: 'tracked-sha',
						worktreePath: undefined,
						signature: getBranchCleanupItemSignature(tracked),
					},
					{
						type: 'branch',
						name: 'wt',
						sha: 'wt-sha',
						worktreePath: '/worktrees/wt',
						signature: getBranchCleanupItemSignature(withWorktree),
					},
					{
						type: 'worktree',
						name: 'orphan',
						sha: '',
						worktreePath: '/worktrees/orphan',
						signature: getBranchCleanupItemSignature(orphan),
					},
				],
				deleteRemotes: true,
			},
		);
	});

	test('sends the state the user confirmed, not a newer one the selection was not reconciled with', () => {
		const clean = { ...withWorktree, kind: 'safe' as const, reasons: ['merged' as const] };
		const confirmed = keys([
			{ ...clean, worktree: { path: '/worktrees/wt', hasWorkingChanges: false, agentActive: false } },
		]);
		const plan = buildBranchCleanupPlan([withWorktree], { deleteRemotes: false });
		const [item] = createBranchCleanupDeleteRequest(scan, plan, confirmed, { deleteRemotes: false }).items;

		assert.strictEqual(item.signature, getBranchCleanupItemSignature([...confirmed.values()][0]));
		assert.notStrictEqual(item.signature, getBranchCleanupItemSignature(withWorktree));
	});

	test('leaves out the locked worktrees the plan skips, so it asks for as many items as the delete count', () => {
		const locked = branch('locked', {
			kind: 'review',
			reasons: ['worktreeLocked', 'merged'],
			worktree: { path: '/worktrees/locked', hasWorkingChanges: false, agentActive: false },
		});
		const withLocked: BranchCleanupScan = { ...scan, items: [...scan.items, locked] };
		const plan = buildBranchCleanupPlan(withLocked.items, { deleteRemotes: false });
		const request = createBranchCleanupDeleteRequest(withLocked, plan, keys(withLocked.items), {
			deleteRemotes: false,
		});

		assert.deepStrictEqual(
			request.items.map(i => i.name),
			['tracked', 'wt', 'orphan'],
		);
		assert.strictEqual(request.items.length, getBranchCleanupPlanDeleteCount(plan));
	});

	test('asks for no remote deletes when the option is off or no planned branch has one', () => {
		const all = buildBranchCleanupPlan(scan.items, { deleteRemotes: false });
		assert.strictEqual(
			createBranchCleanupDeleteRequest(scan, all, keys(scan.items), { deleteRemotes: false }).deleteRemotes,
			false,
		);

		const noRemotes = buildBranchCleanupPlan([withWorktree, orphan], { deleteRemotes: true });
		assert.strictEqual(
			createBranchCleanupDeleteRequest(scan, noRemotes, keys(scan.items), { deleteRemotes: true }).deleteRemotes,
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
			scannedAt: 500,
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

	test('does not count items cancelled before they were attempted as progress', () => {
		const cancelled = item('cancelled', { status: 'skipped', reason: 'cancelled' });

		assert.deepStrictEqual(
			getBranchCleanupDeleteProgress(
				result([deleted, skipped, failed, cancelled, cancelled], { cancelled: true }),
			),
			{ completed: 3, total: 5 },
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

suite('getBranchCleanupAnnouncedProgress', () => {
	test('announces every item for small runs', () => {
		assert.deepStrictEqual(
			[0, 1, 2, 3, 4].map(c => getBranchCleanupAnnouncedProgress(c, 4)),
			[0, 1, 2, 3, 4],
		);
	});

	test('announces at most five distinct values for long runs', () => {
		const values = new Set<number>();
		for (let c = 0; c <= 50; c++) {
			values.add(getBranchCleanupAnnouncedProgress(c, 50));
		}
		assert.ok(values.size <= 5);
		assert.strictEqual(getBranchCleanupAnnouncedProgress(50, 50), 50);
		assert.strictEqual(getBranchCleanupAnnouncedProgress(12, 50), 0);
	});
});
