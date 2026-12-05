import * as assert from 'assert';
import type { SearchRowWidths } from '../searchRowFold.utils.js';
import { resolveSearchRowFold, searchFieldFoldThreshold } from '../searchRowFold.utils.js';

const atRest: Omit<SearchRowWidths, 'available'> = {
	gaps: 10,
	others: 57,
	layoutButton: 26,
	quickToggles: 78,
	searchBoxMin: 220,
	resultControls: 0,
};

const searching: Omit<SearchRowWidths, 'available'> = {
	...atRest,
	gaps: 15,
	others: 70,
	searchBoxMin: 279,
	resultControls: 90,
};

function fieldAt(widths: Omit<SearchRowWidths, 'available'>, available: number): number {
	return available - widths.gaps - widths.others - widths.layoutButton - widths.quickToggles - widths.resultControls;
}

function availableForField(widths: Omit<SearchRowWidths, 'available'>, field: number): number {
	return field + widths.gaps + widths.others + widths.layoutButton + widths.quickToggles + widths.resultControls;
}

suite('resolveSearchRowFold', () => {
	test('the threshold is 280px', () => {
		assert.strictEqual(searchFieldFoldThreshold, 280);
	});

	test('folds when the field would be under 280px with the full toolbar', () => {
		const available = availableForField(atRest, searchFieldFoldThreshold - 1);
		assert.strictEqual(fieldAt(atRest, available), 279);
		assert.deepStrictEqual(resolveSearchRowFold({ ...atRest, available: available }, false), {
			folded: true,
			compact: false,
		});
	});

	test('stays wide when the field would be exactly 280px', () => {
		const available = availableForField(atRest, searchFieldFoldThreshold);
		assert.deepStrictEqual(resolveSearchRowFold({ ...atRest, available: available }, false), {
			folded: false,
			compact: false,
		});
	});

	test('a wider scope chip or hidden-refs chip folds a row that fit before', () => {
		const available = availableForField(atRest, 300);
		assert.strictEqual(resolveSearchRowFold({ ...atRest, available: available }, false).folded, false);
		assert.strictEqual(
			resolveSearchRowFold({ ...atRest, others: atRest.others + 40, available: available }, false).folded,
			true,
		);
	});

	test('result controls count against the field', () => {
		const available = availableForField(atRest, 300);
		assert.strictEqual(
			resolveSearchRowFold({ ...atRest, resultControls: 30, available: available }, true).folded,
			true,
		);
	});

	test('the sidebar at 297px with results showing folds and goes compact', () => {
		assert.deepStrictEqual(resolveSearchRowFold({ ...searching, available: 297 }, true), {
			folded: true,
			compact: true,
		});
	});

	test('compact only while results show', () => {
		assert.deepStrictEqual(resolveSearchRowFold({ ...searching, available: 297 }, false), {
			folded: true,
			compact: false,
		});
	});

	test('a folded row that fits the search box keeps its controls', () => {
		const available = searching.searchBoxMin + searching.gaps + searching.others + searching.layoutButton;
		assert.deepStrictEqual(resolveSearchRowFold({ ...searching, available: available }, true), {
			folded: true,
			compact: false,
		});
		assert.deepStrictEqual(resolveSearchRowFold({ ...searching, available: available - 1 }, true), {
			folded: true,
			compact: true,
		});
	});

	test('never compact while wide', () => {
		const available = availableForField(searching, 400);
		assert.deepStrictEqual(resolveSearchRowFold({ ...searching, searchBoxMin: 2000, available: available }, true), {
			folded: false,
			compact: false,
		});
	});

	test('one width and one set of contents give one answer across a resize sweep', () => {
		for (let available = 150; available <= 900; available++) {
			const first = resolveSearchRowFold({ ...searching, available: available }, true);
			const again = resolveSearchRowFold({ ...searching, available: available }, true);
			assert.deepStrictEqual(again, first);

			const expectedFolded = fieldAt(searching, available) < searchFieldFoldThreshold;
			assert.strictEqual(first.folded, expectedFolded, `available ${available}`);
		}
	});
});
