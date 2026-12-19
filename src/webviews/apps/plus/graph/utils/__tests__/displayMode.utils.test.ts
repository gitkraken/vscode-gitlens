import * as assert from 'assert';
import {
	getAvailableHealthTabs,
	getEffectiveDisplayMode,
	getEffectiveHealthTab,
	getHealthOverviewPrimaryTab,
	isRepositoryHealthAvailable,
	shouldLeaveHealthDisplayMode,
} from '../displayMode.utils.js';

suite('getEffectiveDisplayMode', () => {
	test('defaults to graph when unset', () => {
		assert.strictEqual(getEffectiveDisplayMode(undefined, true), 'graph');
	});

	test('keeps health while Repository Health is available', () => {
		assert.strictEqual(getEffectiveDisplayMode('health', true), 'health');
	});

	test('falls back to graph from health when Repository Health is unavailable', () => {
		assert.strictEqual(getEffectiveDisplayMode('health', false), 'graph');
		assert.strictEqual(getEffectiveDisplayMode('health', undefined), 'graph');
	});

	test('keeps the other modes regardless of Repository Health availability', () => {
		assert.strictEqual(getEffectiveDisplayMode('visualizations', false), 'visualizations');
		assert.strictEqual(getEffectiveDisplayMode('kanban', false), 'kanban');
		assert.strictEqual(getEffectiveDisplayMode('graph', true), 'graph');
	});
});

suite('isRepositoryHealthAvailable', () => {
	test('is available when either optimizations or cleanup is', () => {
		assert.strictEqual(isRepositoryHealthAvailable({ gitHealthAvailable: true }), true);
		assert.strictEqual(isRepositoryHealthAvailable({ branchCleanupAvailable: true }), true);
		assert.strictEqual(
			isRepositoryHealthAvailable({ gitHealthAvailable: true, branchCleanupAvailable: true }),
			true,
		);
	});

	test('is unavailable when neither is', () => {
		assert.strictEqual(isRepositoryHealthAvailable(undefined), false);
		assert.strictEqual(isRepositoryHealthAvailable({}), false);
		assert.strictEqual(
			isRepositoryHealthAvailable({ gitHealthAvailable: false, branchCleanupAvailable: false }),
			false,
		);
	});
});

suite('shouldLeaveHealthDisplayMode', () => {
	test('leaves health once the config says Repository Health is unavailable', () => {
		assert.strictEqual(shouldLeaveHealthDisplayMode('health', {}), true);
		assert.strictEqual(
			shouldLeaveHealthDisplayMode('health', { gitHealthAvailable: false, branchCleanupAvailable: false }),
			true,
		);
	});

	test('stays in health while Repository Health is available', () => {
		assert.strictEqual(shouldLeaveHealthDisplayMode('health', { branchCleanupAvailable: true }), false);
		assert.strictEqual(shouldLeaveHealthDisplayMode('health', { gitHealthAvailable: true }), false);
	});

	test('waits for a config before leaving health', () => {
		assert.strictEqual(shouldLeaveHealthDisplayMode('health', undefined), false);
	});

	test('never leaves the other modes', () => {
		assert.strictEqual(shouldLeaveHealthDisplayMode(undefined, {}), false);
		assert.strictEqual(shouldLeaveHealthDisplayMode('graph', {}), false);
		assert.strictEqual(shouldLeaveHealthDisplayMode('visualizations', {}), false);
		assert.strictEqual(shouldLeaveHealthDisplayMode('kanban', {}), false);
	});
});

suite('getAvailableHealthTabs', () => {
	test('orders overview, branches, then optimizations when everything is available', () => {
		assert.deepStrictEqual(getAvailableHealthTabs({ gitHealthAvailable: true, branchCleanupAvailable: true }), [
			'overview',
			'branches',
			'optimizations',
		]);
	});

	test('gates each tab on its own availability', () => {
		assert.deepStrictEqual(getAvailableHealthTabs({ branchCleanupAvailable: true }), ['overview', 'branches']);
		assert.deepStrictEqual(getAvailableHealthTabs({ gitHealthAvailable: true }), ['overview', 'optimizations']);
		assert.deepStrictEqual(getAvailableHealthTabs(undefined), ['overview']);
	});
});

suite('getHealthOverviewPrimaryTab', () => {
	test('prefers branches whenever there is anything to clean up', () => {
		assert.strictEqual(getHealthOverviewPrimaryTab(3, 2), 'branches');
		assert.strictEqual(getHealthOverviewPrimaryTab(1, 0), 'branches');
		assert.strictEqual(getHealthOverviewPrimaryTab(1, undefined), 'branches');
	});

	test('falls to optimizations when there is nothing to clean up but suggestions exist', () => {
		assert.strictEqual(getHealthOverviewPrimaryTab(0, 2), 'optimizations');
		assert.strictEqual(getHealthOverviewPrimaryTab(undefined, 1), 'optimizations');
	});

	test('has no primary when neither card has anything, or neither is known yet', () => {
		assert.strictEqual(getHealthOverviewPrimaryTab(0, 0), undefined);
		assert.strictEqual(getHealthOverviewPrimaryTab(undefined, 0), undefined);
		assert.strictEqual(getHealthOverviewPrimaryTab(0, undefined), undefined);
		assert.strictEqual(getHealthOverviewPrimaryTab(undefined, undefined), undefined);
	});
});

suite('getEffectiveHealthTab', () => {
	test('defaults to overview', () => {
		assert.strictEqual(getEffectiveHealthTab(undefined, { branchCleanupAvailable: true }), 'overview');
	});

	test('keeps an available tab', () => {
		assert.strictEqual(getEffectiveHealthTab('branches', { branchCleanupAvailable: true }), 'branches');
	});

	test('falls back to overview when the tab is unavailable', () => {
		assert.strictEqual(getEffectiveHealthTab('branches', { gitHealthAvailable: true }), 'overview');
	});
});
