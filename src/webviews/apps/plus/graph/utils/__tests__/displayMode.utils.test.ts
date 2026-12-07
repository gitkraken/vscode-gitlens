import * as assert from 'assert';
import { getEffectiveDisplayMode } from '../displayMode.utils.js';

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
