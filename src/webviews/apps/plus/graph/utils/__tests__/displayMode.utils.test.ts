import * as assert from 'assert';
import { getAvailableHealthTabs, getEffectiveDisplayMode, isRepositoryHealthAvailable } from '../displayMode.utils.js';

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
