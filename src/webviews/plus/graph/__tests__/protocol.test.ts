import * as assert from 'assert';
import { getStateHealthTab, graphHealthTabs, normalizeHealthTab, normalizeVisualizationMode } from '../protocol.js';

suite('normalizeVisualizationMode', () => {
	test('maps the retired health visualization to timeline', () => {
		assert.strictEqual(normalizeVisualizationMode('health'), 'timeline');
	});

	test('keeps current visualization modes', () => {
		assert.strictEqual(normalizeVisualizationMode('timeline'), 'timeline');
		assert.strictEqual(normalizeVisualizationMode('treemap'), 'treemap');
	});

	test('leaves an unset choice unset', () => {
		assert.strictEqual(normalizeVisualizationMode(undefined), undefined);
	});

	test('maps an unknown value to timeline', () => {
		assert.strictEqual(normalizeVisualizationMode('bogus'), 'timeline');
	});
});

suite('normalizeHealthTab', () => {
	test('defaults to overview when unset', () => {
		assert.strictEqual(normalizeHealthTab(undefined), 'overview');
	});

	test('keeps every known tab', () => {
		for (const tab of graphHealthTabs) {
			assert.strictEqual(normalizeHealthTab(tab), tab);
		}
	});

	test('orders the tabs overview, branches, optimizations', () => {
		assert.deepStrictEqual([...graphHealthTabs], ['overview', 'branches', 'optimizations']);
	});

	test('falls back to overview for an unknown tab', () => {
		assert.strictEqual(normalizeHealthTab('bogus'), 'overview');
	});
});

suite('getStateHealthTab', () => {
	test('ships a requested tab on any state build', () => {
		assert.strictEqual(getStateHealthTab('branches', 'overview', true), 'branches');
		assert.strictEqual(getStateHealthTab('branches', 'overview', false), 'branches');
	});

	test('seeds the stored tab only on the bootstrap build', () => {
		assert.strictEqual(getStateHealthTab(undefined, 'optimizations', true), 'optimizations');
		assert.strictEqual(getStateHealthTab(undefined, undefined, true), 'overview');
	});

	test('leaves the tab out of a later state push so it cannot replace the shown tab', () => {
		assert.strictEqual(getStateHealthTab(undefined, 'overview', false), undefined);
	});
});
