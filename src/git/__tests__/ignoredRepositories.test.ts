import * as assert from 'node:assert';
import { join } from 'node:path';
import { isRepositoryIgnored } from '../ignoredRepositories.js';

suite('isRepositoryIgnored', () => {
	const first = join(process.cwd(), 'workspace-one');
	const second = join(process.cwd(), 'workspace-two');

	test('matches an absolute repository path', () =>
		assert.strictEqual(isRepositoryIgnored(join(first, 'repo'), [join(first, 'repo')], []), true));
	test('normalizes absolute paths', () =>
		assert.strictEqual(isRepositoryIgnored(join(first, 'repo'), [`${first}/repo/../repo/`], []), true));
	test('resolves relative paths against every workspace folder', () =>
		assert.strictEqual(
			isRepositoryIgnored(join(second, 'nested', 'repo'), ['nested/repo'], [first, second]),
			true,
		));
	test('matches only the repository root, not descendants', () =>
		assert.strictEqual(isRepositoryIgnored(join(first, 'repo', 'child'), [join(first, 'repo')], [first]), false));
	test('does not match unrelated repositories', () =>
		assert.strictEqual(isRepositoryIgnored(join(first, 'other'), ['repo'], [first]), false));
	test('does not resolve relative paths without workspace folders', () =>
		assert.strictEqual(isRepositoryIgnored(join(first, 'repo'), ['repo'], []), false));
});
