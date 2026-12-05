import * as assert from 'assert';
import type { HeaderCollapseState } from '../headerCollapse.utils.js';
import {
	fitHeaderCollapse,
	getHeaderCollapseAction,
	getHeaderCollapseCaps,
	headerCollapseMaxLevel,
	headerCollapseRepoLevel,
	headerCollapseSteps,
	isHeaderCollapseCacheStale,
	isHeaderCollapseLevelStale,
} from '../headerCollapse.utils.js';

const singleRepo = [590, 559, 528, 528, 501, 473, 409, 383, 383];
const multiRepo = [620, 590, 560, 560, 530, 502, 470, 450, 392];
const publish = [undefined, 672, 672, 629, 580, 557, 557, 557, 557];
const pull = [720, 700, 700, 655, 610, 582, 557, 557, 557];
const names = { repo: 100, branch: 170 };
const repoMinWidth = 55;

const neverAbsorbs = (): boolean => false;
const repoAbsorbs = (deficit: number): boolean => names.repo - deficit >= repoMinWidth;

interface FitResult {
	readonly state: HeaderCollapseState;
	readonly measured: number[];
	readonly applied: number[];
	readonly fitted: boolean;
}

async function fit(
	widths: readonly number[],
	available: number,
	options?: { state?: HeaderCollapseState; absorbs?: (deficit: number) => boolean },
): Promise<FitResult> {
	const state = options?.state ?? { level: 0, requiredByLevel: [] };
	const measured: number[] = [];
	const applied: number[] = [];
	const fitted = await fitHeaderCollapse(state, available, {
		repoAbsorbs: options?.absorbs ?? neverAbsorbs,
		applyLevel: level => applied.push(level),
		measure: () => {
			measured.push(state.level);
			return Promise.resolve(widths[state.level]);
		},
	});
	return { state: state, measured: measured, applied: applied, fitted: fitted };
}

suite('headerCollapseSteps', () => {
	test('collapses in the designed order', () => {
		assert.deepStrictEqual(
			headerCollapseSteps.map(step => step.attribute),
			[
				'hide-fetch',
				'hide-force-push',
				'short-label',
				'no-label',
				'compact',
				'no-counts',
				'changes-total',
				'repo-folded',
			],
		);
		assert.strictEqual(headerCollapseMaxLevel, 8);
		assert.strictEqual(headerCollapseRepoLevel, 7);
	});

	test('drops the chevrons before the counts', () => {
		const attributes = headerCollapseSteps.map(step => step.attribute);
		assert.ok(attributes.indexOf('compact') < attributes.indexOf('no-counts'));
		assert.strictEqual(attributes.indexOf('compact'), attributes.indexOf('no-label') + 1);
	});

	test('drops the chevrons from both indicators in one step', () => {
		const compact = headerCollapseSteps.filter(step => step.attribute === 'compact');
		assert.deepStrictEqual(compact, [{ target: 'indicators', attribute: 'compact' }]);
	});
});

suite('getHeaderCollapseAction', () => {
	test('measures a level it has no width for', () => {
		assert.strictEqual(getHeaderCollapseAction([], 0, 500, neverAbsorbs), 'measure');
		assert.strictEqual(getHeaderCollapseAction([600], 1, 500, neverAbsorbs), 'measure');
	});

	test('collapses while the row overflows', () => {
		assert.strictEqual(getHeaderCollapseAction([600], 0, 500, neverAbsorbs), 'collapse');
	});

	test('stops at the last step even when the row still overflows', () => {
		const required = [...singleRepo];
		assert.strictEqual(getHeaderCollapseAction(required, headerCollapseMaxLevel, 300, neverAbsorbs), 'done');
	});

	test('stays put when nothing is applied and the row fits', () => {
		assert.strictEqual(getHeaderCollapseAction([400], 0, 500, neverAbsorbs), 'done');
	});

	test('expands when the previous level is known to fit', () => {
		assert.strictEqual(getHeaderCollapseAction([450, 400], 1, 500, neverAbsorbs), 'expand');
	});

	test('expands at exactly the width the previous level needs', () => {
		assert.strictEqual(getHeaderCollapseAction([500, 400], 1, 500, neverAbsorbs), 'expand');
	});

	test('probes when the previous level is unmeasured', () => {
		assert.strictEqual(getHeaderCollapseAction([undefined, 400], 1, 500, neverAbsorbs), 'probe');
	});

	test('stays when the previous level would overflow', () => {
		assert.strictEqual(getHeaderCollapseAction([550, 400], 1, 500, neverAbsorbs), 'done');
	});

	test('shortens the repo instead of folding it when that absorbs the overflow', () => {
		const required = multiRepo.slice(0, headerCollapseRepoLevel + 1);
		assert.strictEqual(getHeaderCollapseAction(required, headerCollapseRepoLevel, 430, repoAbsorbs), 'done');
	});

	test('folds the repo when shortening would leave too little of it', () => {
		const required = multiRepo.slice(0, headerCollapseRepoLevel + 1);
		assert.strictEqual(getHeaderCollapseAction(required, headerCollapseRepoLevel, 380, repoAbsorbs), 'collapse');
	});

	test('unfolds the repo when a shortened repo absorbs the overflow', () => {
		const required = multiRepo.slice(0, headerCollapseRepoLevel + 2);
		assert.strictEqual(getHeaderCollapseAction(required, headerCollapseRepoLevel + 1, 440, repoAbsorbs), 'expand');
	});
});

suite('getHeaderCollapseCaps', () => {
	test('caps nothing when the row fits', () => {
		let measured = false;
		const caps = getHeaderCollapseCaps(singleRepo, 2, 530, () => {
			measured = true;
			return names;
		});
		assert.deepStrictEqual(caps, {});
		assert.strictEqual(measured, false);
	});

	test('shortens the repo name by the overflow at the repo level', () => {
		assert.deepStrictEqual(
			getHeaderCollapseCaps(multiRepo, headerCollapseRepoLevel, 430.5, () => names),
			{ repoMaxWidth: 80 },
		);
	});

	test('shrinks the branch name by the overflow once every step is applied', () => {
		assert.deepStrictEqual(
			getHeaderCollapseCaps(singleRepo, headerCollapseMaxLevel, 300, () => names),
			{ nameMaxWidth: 87 },
		);
	});

	test('leaves no room for the name when the overflow is larger than it', () => {
		assert.deepStrictEqual(
			getHeaderCollapseCaps(singleRepo, headerCollapseMaxLevel, 150, () => names),
			{ nameMaxWidth: 0 },
		);
	});

	test('caps nothing at a level where a step should have been applied instead', () => {
		assert.deepStrictEqual(
			getHeaderCollapseCaps(singleRepo, 3, 400, () => names),
			{},
		);
	});
});

suite('fitHeaderCollapse', () => {
	test('applies no step when the row fits', async () => {
		const result = await fit(singleRepo, 600);
		assert.strictEqual(result.state.level, 0);
		assert.deepStrictEqual(result.measured, [0]);
		assert.deepStrictEqual(result.applied, []);
	});

	test('applies steps in order, measuring each, until the row fits', async () => {
		const result = await fit(singleRepo, 530);
		assert.strictEqual(result.state.level, 2);
		assert.deepStrictEqual(result.measured, [0, 1, 2]);
		assert.deepStrictEqual(result.applied, [1, 2]);
	});

	test('passes a step that frees nothing', async () => {
		const result = await fit(singleRepo, 520);
		assert.strictEqual(result.state.level, 4);
	});

	test('applies every step before the branch name gives anything up', async () => {
		const result = await fit(singleRepo, 300);
		assert.strictEqual(result.state.level, headerCollapseMaxLevel);
		assert.deepStrictEqual(
			getHeaderCollapseCaps(result.state.requiredByLevel, result.state.level, 300, () => names),
			{ nameMaxWidth: 87 },
		);
	});

	test('undoes steps without measuring when their widths are known', async () => {
		const state = { level: headerCollapseMaxLevel, requiredByLevel: [...singleRepo] };
		const result = await fit(singleRepo, 600, { state: state });
		assert.strictEqual(result.state.level, 0);
		assert.deepStrictEqual(result.measured, []);
		assert.deepStrictEqual(result.applied, [7, 6, 5, 4, 3, 2, 1, 0]);
	});

	test('undoes steps in reverse, stopping where the row would overflow', async () => {
		const state = { level: headerCollapseMaxLevel, requiredByLevel: [...singleRepo] };
		const result = await fit(singleRepo, 529, { state: state });
		assert.strictEqual(result.state.level, 2);
		assert.deepStrictEqual(result.measured, []);
	});

	test('probes one level at a time after the content changed', async () => {
		const state = { level: headerCollapseMaxLevel, requiredByLevel: [] };
		const result = await fit(singleRepo, 530, { state: state });
		assert.strictEqual(result.state.level, 2);
		assert.deepStrictEqual(result.measured, [8, 7, 6, 5, 4, 3, 2, 1]);
		assert.deepStrictEqual([...result.state.requiredByLevel], [undefined, ...singleRepo.slice(1)]);
	});

	test('re-collapses after a probe finds the narrower state overflowing', async () => {
		const state = { level: 1, requiredByLevel: [undefined, singleRepo[1]] };
		const result = await fit(singleRepo, 570, { state: state });
		assert.strictEqual(result.state.level, 1);
		assert.deepStrictEqual(result.measured, [0]);
		assert.deepStrictEqual(result.applied, [0, 1]);
	});

	test('is stable: fitting a fitted row again changes nothing', async () => {
		const first = await fit(singleRepo, 450);
		const second = await fit(singleRepo, 450, { state: first.state });
		assert.strictEqual(second.state.level, first.state.level);
		assert.deepStrictEqual(second.measured, []);
		assert.deepStrictEqual(second.applied, []);
	});

	test('collapses and expands at the same widths', async () => {
		for (let available = 360; available <= 620; available++) {
			const collapsed = await fit(singleRepo, available);
			const expanded = await fit(singleRepo, available, {
				state: { level: headerCollapseMaxLevel, requiredByLevel: [...singleRepo] },
			});
			assert.strictEqual(expanded.state.level, collapsed.state.level, `at ${available}px`);
		}
	});

	test('shortens the repo and stops before folding it', async () => {
		const result = await fit(multiRepo, 430, { absorbs: repoAbsorbs });
		assert.strictEqual(result.state.level, headerCollapseRepoLevel);
		assert.deepStrictEqual(
			getHeaderCollapseCaps(result.state.requiredByLevel, result.state.level, 430, () => names),
			{ repoMaxWidth: 80 },
		);
	});

	test('folds the repo, then shrinks the name', async () => {
		const result = await fit(multiRepo, 380, { absorbs: repoAbsorbs });
		assert.strictEqual(result.state.level, headerCollapseMaxLevel);
		assert.deepStrictEqual(
			getHeaderCollapseCaps(result.state.requiredByLevel, result.state.level, 380, () => names),
			{ nameMaxWidth: 158 },
		);
	});

	test('unfolds the repo into a shortened one as the row widens', async () => {
		const state = { level: headerCollapseRepoLevel + 1, requiredByLevel: [...multiRepo] };
		const result = await fit(multiRepo, 440, { state: state, absorbs: repoAbsorbs });
		assert.strictEqual(result.state.level, headerCollapseRepoLevel);
		assert.deepStrictEqual(result.measured, []);
	});

	test('reports an aborted measurement', async () => {
		const state: HeaderCollapseState = { level: 0, requiredByLevel: [] };
		const fitted = await fitHeaderCollapse(state, 500, {
			repoAbsorbs: neverAbsorbs,
			applyLevel: () => {},
			measure: () => Promise.resolve(undefined),
		});
		assert.strictEqual(fitted, false);
		assert.deepStrictEqual(state.requiredByLevel, []);
	});
});

suite('isHeaderCollapseCacheStale', () => {
	test('is stale before anything has settled', () => {
		assert.strictEqual(isHeaderCollapseCacheStale(undefined, { contentKey: 'a', reading: 400 }), true);
	});

	test('keeps the cache when the content and the reading are unchanged', () => {
		assert.strictEqual(
			isHeaderCollapseCacheStale({ contentKey: 'a', reading: 400 }, { contentKey: 'a', reading: 400.4 }),
			false,
		);
	});

	test('drops the cache when the reading at the current level changed', () => {
		assert.strictEqual(
			isHeaderCollapseCacheStale({ contentKey: 'a', reading: 400 }, { contentKey: 'a', reading: 412 }),
			true,
		);
	});

	test('drops the cache when collapsed content changed but the reading did not', () => {
		assert.strictEqual(
			isHeaderCollapseCacheStale({ contentKey: 'publish', reading: 557 }, { contentKey: 'pull', reading: 557 }),
			true,
		);
	});
});

suite('isHeaderCollapseLevelStale', () => {
	test('trusts a level measured in this fit, even when it overflows', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(singleRepo, headerCollapseMaxLevel, 300, 320, true), false);
	});

	test('distrusts a cached level whose real reading overflows', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(publish, 4, 590, 610, false), true);
	});

	test('distrusts a cached level whose real reading no longer matches it', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(publish, 4, 590, 560, false), true);
	});

	test('trusts a cached level whose real reading matches it', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(publish, 4, 590, 580.3, false), false);
	});

	test('trusts a capped level that settles within the available width', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(singleRepo, headerCollapseMaxLevel, 300, 299.6, false), false);
	});

	test('tolerates subpixel overflow', () => {
		assert.strictEqual(isHeaderCollapseLevelStale(singleRepo, headerCollapseMaxLevel, 300, 300.4, false), false);
	});
});

suite('fitting after the content changed while collapsed', () => {
	async function fitAndVerify(
		state: HeaderCollapseState,
		widths: readonly number[],
		available: number,
	): Promise<{ level: number; passes: number }> {
		for (let passes = 1; passes <= 4; passes++) {
			const measured = new Set<number>();
			await fitHeaderCollapse(state, available, {
				repoAbsorbs: neverAbsorbs,
				applyLevel: () => {},
				measure: () => {
					measured.add(state.level);
					return Promise.resolve(widths[state.level]);
				},
			});

			const reading = widths[state.level];
			if (
				!isHeaderCollapseLevelStale(
					state.requiredByLevel,
					state.level,
					available,
					reading,
					measured.has(state.level),
				)
			) {
				return { level: state.level, passes: passes };
			}

			state.requiredByLevel = [];
		}

		return { level: state.level, passes: Infinity };
	}

	test('a stale cache alone stops at a level that overflows', async () => {
		const state: HeaderCollapseState = { level: headerCollapseMaxLevel, requiredByLevel: [...publish] };
		const result = await fit(pull, 590, { state: state });
		assert.strictEqual(result.state.level, 4);
		assert.ok(pull[4] > 590);
	});

	test('verifying the settled level refits to one that fits', async () => {
		const state: HeaderCollapseState = { level: headerCollapseMaxLevel, requiredByLevel: [...publish] };
		const result = await fitAndVerify(state, pull, 590);
		assert.deepStrictEqual(result, { level: 5, passes: 2 });
	});

	test('verifying the settled level expands further once narrower collapsed content fits', async () => {
		const narrower = [600, 580, 580, 570, 565, 557, 557, 557, 557];
		const state: HeaderCollapseState = { level: headerCollapseMaxLevel, requiredByLevel: [...publish] };
		const result = await fitAndVerify(state, narrower, 590);
		assert.deepStrictEqual(result, { level: 1, passes: 2 });
	});

	test('verifying a level that was measured in this fit costs no second pass', async () => {
		const state: HeaderCollapseState = { level: 0, requiredByLevel: [] };
		const result = await fitAndVerify(state, pull, 590);
		assert.deepStrictEqual(result, { level: 5, passes: 1 });
	});
});
