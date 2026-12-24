import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblems } from '../check-e2e-lint-ratchet.mjs';

const wait = 'playwright/no-wait-for-timeout';
const exists = () => true;
const current = { 'tests/e2e/a.ts': { [wait]: { count: 2 } } };
const base = { baseline: current, config: `{ "${wait}": "error" }` };

test('accepts an unchanged, a lowered and a moved baseline', () => {
	assert.deepEqual(findProblems(current, base, exists), []);
	assert.deepEqual(findProblems({}, base, exists), []);
	assert.deepEqual(findProblems({ 'tests/e2e/b.ts': { [wait]: { count: 2 } } }, base, exists), []);
});

test('rejects a raised total, even when it is spread over a new file', () => {
	const raised = { ...current, 'tests/e2e/b.ts': { [wait]: { count: 1 } } };
	assert.deepEqual(findProblems(raised, base, exists), [`${wait}: 3 suppressed, at most 2 allowed`]);
});

test('rejects suppressions outside the E2E Playwright rules', () => {
	assert.equal(findProblems({ 'src/a.ts': { [wait]: { count: 1 } } }, undefined, exists).length, 1);
	assert.equal(findProblems({ 'tests/e2e/a.ts': { eqeqeq: { count: 1 } } }, undefined, exists).length, 1);
});

test('rejects an entry left behind by a deleted file', () => {
	assert.equal(findProblems(current, base, () => false).length, 1);
});

test('accepts the first baseline of a newly enabled rule, but not of a rule already at zero', () => {
	assert.deepEqual(findProblems(current, { baseline: {}, config: '{}' }, exists), []);
	assert.equal(findProblems(current, { baseline: {}, config: base.config }, exists).length, 1);
});
