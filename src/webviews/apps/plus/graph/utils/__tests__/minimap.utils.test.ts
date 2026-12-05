import * as assert from 'assert';
import { getMinimapShownState, resolveMinimapShown } from '../minimap.utils.js';

suite('resolveMinimapShown', () => {
	suite('policy `always`', () => {
		test('no stored value → shown', () => {
			assert.strictEqual(resolveMinimapShown('always', undefined, false, false), true);
		});

		test('stored `true` → shown', () => {
			assert.strictEqual(resolveMinimapShown('always', true, false, false), true);
		});

		test('stored `false` → hidden, even while searching', () => {
			assert.strictEqual(resolveMinimapShown('always', false, false, false), false);
			assert.strictEqual(resolveMinimapShown('always', false, true, false), false);
		});
	});

	suite('policy `onSearch`', () => {
		test('no stored value → follows the search', () => {
			assert.strictEqual(resolveMinimapShown('onSearch', undefined, false, false), false);
			assert.strictEqual(resolveMinimapShown('onSearch', undefined, true, false), true);
		});

		test('stored `false` is not an override — still follows the search', () => {
			assert.strictEqual(resolveMinimapShown('onSearch', false, false, false), false);
			assert.strictEqual(resolveMinimapShown('onSearch', false, true, false), true);
		});

		test('stored `true` pins it open regardless of the search', () => {
			assert.strictEqual(resolveMinimapShown('onSearch', true, false, false), true);
			assert.strictEqual(resolveMinimapShown('onSearch', true, true, false), true);
		});

		test('dismissal suppresses the auto-show while the search is still running', () => {
			assert.strictEqual(resolveMinimapShown('onSearch', undefined, true, true), false);
			assert.strictEqual(resolveMinimapShown('onSearch', false, true, true), false);
		});

		test('dismissal never overrides a pin', () => {
			assert.strictEqual(resolveMinimapShown('onSearch', true, true, true), true);
		});
	});

	suite('policy `hidden`', () => {
		test('no stored value → hidden', () => {
			assert.strictEqual(resolveMinimapShown('hidden', undefined, false, false), false);
		});

		test('stored `false` → hidden', () => {
			assert.strictEqual(resolveMinimapShown('hidden', false, false, false), false);
		});

		test('stored `true` pins it open', () => {
			assert.strictEqual(resolveMinimapShown('hidden', true, false, false), true);
		});

		test('a running search does not show it', () => {
			assert.strictEqual(resolveMinimapShown('hidden', undefined, true, false), false);
			assert.strictEqual(resolveMinimapShown('hidden', false, true, false), false);
		});
	});
});

suite('getMinimapShownState', () => {
	test('onSearch, not pinned, no search → off, shows while searching', () => {
		assert.deepStrictEqual(getMinimapShownState('onSearch', undefined, false, false), {
			shown: false,
			reason: 'showsWhileSearching',
		});
		assert.deepStrictEqual(getMinimapShownState('onSearch', false, false, true), {
			shown: false,
			reason: 'showsWhileSearching',
		});
	});

	test('onSearch, not pinned, search active → on, shown for this search', () => {
		assert.deepStrictEqual(getMinimapShownState('onSearch', undefined, true, false), {
			shown: true,
			reason: 'shownForSearch',
		});
		assert.deepStrictEqual(getMinimapShownState('onSearch', false, true, false), {
			shown: true,
			reason: 'shownForSearch',
		});
	});

	test('onSearch, not pinned, dismissed this search → off, hidden for this search', () => {
		assert.deepStrictEqual(getMinimapShownState('onSearch', undefined, true, true), {
			shown: false,
			reason: 'hiddenForSearch',
		});
	});

	test('stored `true` under any policy → on, always shown in this workspace', () => {
		for (const policy of ['onSearch', 'always', 'hidden'] as const) {
			for (const searchActive of [false, true]) {
				assert.deepStrictEqual(getMinimapShownState(policy, true, searchActive, searchActive), {
					shown: true,
					reason: 'alwaysShown',
				});
			}
		}
	});

	test('always, unset → on, no reason', () => {
		assert.deepStrictEqual(getMinimapShownState('always', undefined, false, false), {
			shown: true,
			reason: undefined,
		});
	});

	test('always, stored `false` → off, hidden in this workspace', () => {
		assert.deepStrictEqual(getMinimapShownState('always', false, true, false), {
			shown: false,
			reason: 'hiddenInWorkspace',
		});
	});

	test('hidden, not pinned → off, no reason', () => {
		assert.deepStrictEqual(getMinimapShownState('hidden', undefined, true, false), {
			shown: false,
			reason: undefined,
		});
		assert.deepStrictEqual(getMinimapShownState('hidden', false, false, false), {
			shown: false,
			reason: undefined,
		});
	});

	test('the switch always matches resolveMinimapShown', () => {
		for (const policy of ['onSearch', 'always', 'hidden'] as const) {
			for (const stored of [undefined, false, true]) {
				for (const searchActive of [false, true]) {
					for (const dismissed of [false, true]) {
						assert.strictEqual(
							getMinimapShownState(policy, stored, searchActive, dismissed).shown,
							resolveMinimapShown(policy, stored, searchActive, dismissed),
							`${policy}/${String(stored)}/${String(searchActive)}/${String(dismissed)}`,
						);
					}
				}
			}
		}
	});
});
