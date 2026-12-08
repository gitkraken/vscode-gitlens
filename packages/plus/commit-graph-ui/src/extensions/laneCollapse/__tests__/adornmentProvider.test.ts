import * as assert from 'assert';
import type { LaneSegment } from '@gitkraken/commit-graph/engine/types.js';
import { describeLaneFold, formatLaneFoldAriaLabel, formatLaneFoldTooltip } from '../adornmentMessages.js';
import type { LaneCollapseChipContext } from '../adornmentProvider.js';

function createContext(hiddenCount: number, isCollapsed: boolean, branchHint?: string): LaneCollapseChipContext {
	return {
		segment: { tipSha: 'abc', commitShas: ['abc'] } as unknown as LaneSegment,
		branchHint: branchHint,
		column: 0,
		isCollapsed: isCollapsed,
		hiddenCount: hiddenCount,
	};
}

suite('lane collapse messages', () => {
	test('fold tooltip uses the singular for one commit and the plural otherwise', () => {
		assert.strictEqual(formatLaneFoldTooltip(createContext(1, false)), 'Click to fold 1 commit in this lane');
		assert.strictEqual(formatLaneFoldTooltip(createContext(2, false)), 'Click to fold 2 commits in this lane');
		assert.strictEqual(formatLaneFoldTooltip(createContext(1, false, 'feat')), 'Click to fold 1 commit in feat');
		assert.strictEqual(formatLaneFoldTooltip(createContext(2, false, 'feat')), 'Click to fold 2 commits in feat');
		assert.strictEqual(formatLaneFoldTooltip(createContext(1, true)), 'Click to expand 1 hidden commit');
		assert.strictEqual(formatLaneFoldTooltip(createContext(3, true)), 'Click to expand 3 hidden commits');
		assert.strictEqual(
			formatLaneFoldTooltip(createContext(1, true, 'feat')),
			'Click to expand 1 hidden commit from feat',
		);
		assert.strictEqual(
			formatLaneFoldTooltip(createContext(3, true, 'feat')),
			'Click to expand 3 hidden commits from feat',
		);
	});

	test('aria label uses the singular for one commit and the plural otherwise', () => {
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(1, false)), 'Fold lane (1 commit)');
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(2, false)), 'Fold lane (2 commits)');
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(1, false, 'feat')), 'Fold lane feat (1 commit)');
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(2, false, 'feat')), 'Fold lane feat (2 commits)');
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(1, true)), 'Expand collapsed lane (1 commit hidden)');
		assert.strictEqual(formatLaneFoldAriaLabel(createContext(2, true)), 'Expand collapsed lane (2 commits hidden)');
		assert.strictEqual(
			formatLaneFoldAriaLabel(createContext(1, true, 'feat')),
			'Expand collapsed lane feat (1 commit hidden)',
		);
		assert.strictEqual(
			formatLaneFoldAriaLabel(createContext(2, true, 'feat')),
			'Expand collapsed lane feat (2 commits hidden)',
		);
	});

	test('a11y description uses the singular for one commit and the plural otherwise', () => {
		assert.strictEqual(describeLaneFold(createContext(1, true)), 'lane collapsed: 1 commit hidden');
		assert.strictEqual(describeLaneFold(createContext(2, true)), 'lane collapsed: 2 commits hidden');
		assert.strictEqual(describeLaneFold(createContext(1, true, 'feat')), 'lane collapsed: 1 commit hidden in feat');
		assert.strictEqual(
			describeLaneFold(createContext(2, true, 'feat')),
			'lane collapsed: 2 commits hidden in feat',
		);
		assert.strictEqual(describeLaneFold(createContext(1, false)), 'lane expanded: 1 commit can be folded');
		assert.strictEqual(describeLaneFold(createContext(2, false)), 'lane expanded: 2 commits can be folded');
		assert.strictEqual(
			describeLaneFold(createContext(1, false, 'feat')),
			'lane expanded: 1 commit from feat can be folded',
		);
		assert.strictEqual(
			describeLaneFold(createContext(5, false, 'feat')),
			'lane expanded: 5 commits from feat can be folded',
		);
	});
});
