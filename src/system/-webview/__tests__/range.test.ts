import * as assert from 'node:assert';
import { Selection } from 'vscode';
import { getEffectiveSelection } from '../vscode/range.js';

suite('getEffectiveSelection', () => {
	function lines(selection: Selection): [number, number] {
		const { start, end } = getEffectiveSelection(selection);
		return [start.line, end.line];
	}

	test('a selection that ends at the start of a line excludes that line', () => {
		assert.deepStrictEqual(lines(new Selection(1, 0, 4, 0)), [1, 3]);
	});

	test('a selection that ends mid-line is unchanged', () => {
		const selection = new Selection(1, 2, 4, 3);
		assert.strictEqual(getEffectiveSelection(selection), selection);
	});

	test('an empty selection is unchanged', () => {
		const selection = new Selection(3, 0, 3, 0);
		assert.strictEqual(getEffectiveSelection(selection), selection);
	});

	test('a selection from the middle of a line to the start of the next line is that line only', () => {
		assert.deepStrictEqual(lines(new Selection(2, 4, 3, 0)), [2, 2]);
	});

	test('a selection that starts and ends on one line is unchanged', () => {
		const selection = new Selection(2, 0, 2, 5);
		assert.strictEqual(getEffectiveSelection(selection), selection);
	});

	test('a reversed selection keeps its direction', () => {
		const selection = getEffectiveSelection(new Selection(4, 0, 1, 0));
		assert.ok(selection.isReversed);
		assert.deepStrictEqual([selection.start.line, selection.end.line], [1, 3]);
		assert.strictEqual(selection.start.character, 0);
	});

	test('applying it twice gives the same result', () => {
		const once = getEffectiveSelection(new Selection(1, 0, 4, 0));
		assert.strictEqual(getEffectiveSelection(once), once);
	});
});
