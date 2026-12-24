import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblems } from '../check-e2e-lint-ratchet.mjs';

const wait = 'playwright/no-wait-for-timeout';
const exists = () => true;
const base = { 'tests/e2e/a.ts': { [wait]: { count: 2 } } };

test('accepts an unchanged, a lowered and a moved baseline', () => {
	assert.deepEqual(findProblems(base, base, exists), []);
	assert.deepEqual(findProblems({}, base, exists), []);
	assert.deepEqual(findProblems({ 'tests/e2e/b.ts': { [wait]: { count: 2 } } }, base, exists), []);
});

test('rejects a raised total, even when it is spread over a new file', () => {
	const raised = { ...base, 'tests/e2e/b.ts': { [wait]: { count: 1 } } };
	assert.deepEqual(findProblems(raised, base, exists), [`${wait}: 3 suppressed, at most 2 allowed`]);
});

test('rejects suppressions outside the E2E Playwright rules', () => {
	assert.equal(findProblems({ 'src/a.ts': { [wait]: { count: 1 } } }, undefined, exists).length, 1);
	assert.equal(findProblems({ 'tests/e2e/a.ts': { eqeqeq: { count: 1 } } }, undefined, exists).length, 1);
});

test('rejects an entry left behind by a deleted file', () => {
	assert.equal(findProblems(base, base, () => false).length, 1);
});
