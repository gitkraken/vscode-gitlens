import * as assert from 'node:assert';
import { Selection } from 'vscode';
import { getEffectiveSelection, hasSameEffectiveLines } from '../vscode/range.js';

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

suite('hasSameEffectiveLines', () => {
	test('an end that moves from the start of its last line into the line is different', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(5, 0, 6, 0), new Selection(5, 0, 6, 2)), false);
	});

	test('an end that moves from within its last line back to the start of it is different', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(5, 0, 6, 2), new Selection(5, 0, 6, 0)), false);
	});

	test('an end that moves within its last line past the start is the same', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(5, 0, 6, 2), new Selection(5, 0, 6, 5)), true);
	});

	test('a cursor that moves within a line is the same', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(3, 1, 3, 1), new Selection(3, 6, 3, 6)), true);
	});

	test('a cursor that moves to another line is different', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(3, 1, 3, 1), new Selection(4, 1, 4, 1)), false);
	});

	test('a reversed selection whose active end moves from the start of its last line into the line is different', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(6, 0, 5, 0), new Selection(6, 2, 5, 0)), false);
	});

	test('a reversed selection whose active end moves within its first line is the same', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(6, 3, 5, 1), new Selection(6, 3, 5, 4)), true);
	});

	test('a selection that grows to another line is different', () => {
		assert.strictEqual(hasSameEffectiveLines(new Selection(5, 0, 6, 2), new Selection(5, 0, 7, 2)), false);
	});
});
