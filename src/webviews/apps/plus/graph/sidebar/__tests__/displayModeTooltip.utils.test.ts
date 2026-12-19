import * as assert from 'assert';
import { getHealthToggleAriaLabel, getHealthToggleStats } from '../displayModeTooltip.utils.js';

suite('Display Mode Tooltip Test Suite', () => {
	suite('getHealthToggleStats', () => {
		test('returns no lines when every count is zero', () => {
			assert.deepStrictEqual(getHealthToggleStats({ suggested: 0, safe: 0, review: 0 }), []);
		});

		test('returns the lines in suggested, safe, review order', () => {
			const stats = getHealthToggleStats({ suggested: 2, safe: 11, review: 9 });
			assert.deepStrictEqual(
				stats.map(s => s.kind),
				['suggested', 'safe', 'review'],
			);
			assert.deepStrictEqual(
				stats.map(s => s.text),
				[
					'2 optimizations suggested',
					'11 branches or worktrees safe to delete',
					'9 branches or worktrees need review',
				],
			);
		});

		test('uses singular forms for a count of one', () => {
			assert.deepStrictEqual(
				getHealthToggleStats({ suggested: 1, safe: 1, review: 1 }).map(s => s.text),
				[
					'1 optimization suggested',
					'1 branch or worktree safe to delete',
					'1 branch or worktree needs review',
				],
			);
		});

		test('omits only the lines whose count is zero', () => {
			assert.deepStrictEqual(
				getHealthToggleStats({ suggested: 0, safe: 0, review: 3 }).map(s => s.kind),
				['review'],
			);
			assert.deepStrictEqual(
				getHealthToggleStats({ suggested: 4, safe: 0, review: 0 }).map(s => s.kind),
				['suggested'],
			);
			assert.deepStrictEqual(
				getHealthToggleStats({ suggested: 0, safe: 5, review: 2 }).map(s => s.kind),
				['safe', 'review'],
			);
		});
	});

	suite('getHealthToggleAriaLabel', () => {
		test('is the bare label when there are no stats', () => {
			assert.strictEqual(getHealthToggleAriaLabel('Show Repository Health', []), 'Show Repository Health');
		});

		test('appends a single stat after a dash', () => {
			const stats = getHealthToggleStats({ suggested: 0, safe: 1, review: 0 });
			assert.strictEqual(
				getHealthToggleAriaLabel('Show Repository Health', stats),
				'Show Repository Health — 1 branch or worktree safe to delete',
			);
		});

		test('joins multiple stats with commas', () => {
			const stats = getHealthToggleStats({ suggested: 2, safe: 11, review: 9 });
			assert.strictEqual(
				getHealthToggleAriaLabel('Show Commit Graph', stats),
				'Show Commit Graph — 2 optimizations suggested, 11 branches or worktrees safe to delete, 9 branches or worktrees need review',
			);
		});
	});
});
