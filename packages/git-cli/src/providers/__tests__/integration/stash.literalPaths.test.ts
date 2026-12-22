import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestRepo } from './helpers.js';
import { createTestRepo } from './helpers.js';

const bracketFile = 'app/[id]/page.tsx';
const globMatch = 'app/i/page.tsx';

function git(repo: TestRepo, ...args: string[]): string {
	return execFileSync('git', args, { cwd: repo.path, encoding: 'utf8', stdio: 'pipe' });
}

function write(repo: TestRepo, name: string, content: string): void {
	const path = join(repo.path, name);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function read(repo: TestRepo, name: string): string {
	return readFileSync(join(repo.path, name), 'utf8');
}

suite('StashSubProvider.saveStash by literal path (#6744)', () => {
	let repo: TestRepo;

	setup(() => {
		repo = createTestRepo();
		for (const name of [bracketFile, globMatch, 'other.txt']) {
			write(repo, name, 'base\n');
		}
		git(repo, 'add', '-A');
		git(repo, 'commit', '-m', 'baseline');
	});

	teardown(() => {
		repo.cleanup();
	});

	test('stashes only the selected staged file whose path holds brackets', async () => {
		write(repo, bracketFile, 'staged\n');
		write(repo, globMatch, 'staged\n');
		git(repo, 'add', '-A');
		write(repo, 'other.txt', 'unstaged\n');

		await repo.provider.stash?.saveStash(repo.path, 'brackets', [join(repo.path, bracketFile)], {
			onlyStaged: true,
		});

		assert.strictEqual(git(repo, 'status', '--porcelain'), `M  ${globMatch}\n M other.txt\n`);
		assert.strictEqual(read(repo, bracketFile), 'base\n');
		assert.strictEqual(read(repo, globMatch), 'staged\n');
		assert.strictEqual(git(repo, 'stash', 'show', '--name-only', 'stash@{0}'), `${bracketFile}\n`);
	});

	test('stashes only the selected working tree file whose path holds brackets', async () => {
		write(repo, bracketFile, 'changed\n');
		write(repo, globMatch, 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'brackets', [join(repo.path, bracketFile)]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), ` M ${globMatch}\n`);
		assert.strictEqual(read(repo, bracketFile), 'base\n');
		assert.strictEqual(read(repo, globMatch), 'changed\n');
		assert.strictEqual(git(repo, 'stash', 'show', '--name-only', 'stash@{0}'), `${bracketFile}\n`);
	});

	test('stashes files named with a leading dash, a space and non-ASCII characters', async () => {
		const names = ['-dash.txt', 'with space.txt', 'ünïcødé.txt'];
		for (const name of names) {
			write(repo, name, 'new\n');
		}
		write(repo, 'other.txt', 'unstaged\n');

		await repo.provider.stash?.saveStash(
			repo.path,
			'names',
			names.map(n => join(repo.path, n)),
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), ' M other.txt\n');
		assert.deepStrictEqual(
			git(repo, '-c', 'core.quotePath=false', 'show', '--name-only', '--format=', 'stash@{0}^3')
				.split('\n')
				.filter(Boolean)
				.sort(),
			[...names].sort(),
		);
	});

	test('stashes staged files named with a leading dash, a space and non-ASCII characters', async () => {
		const names = ['-dash.txt', 'with space.txt', 'ünïcødé.txt'];
		for (const name of names) {
			write(repo, name, 'new\n');
		}
		write(repo, globMatch, 'staged\n');
		git(repo, 'add', '-A');

		await repo.provider.stash?.saveStash(
			repo.path,
			'names',
			names.map(n => join(repo.path, n)),
			{ onlyStaged: true },
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), `M  ${globMatch}\n`);
		assert.deepStrictEqual(
			git(repo, '-c', 'core.quotePath=false', 'stash', 'show', '--name-only', 'stash@{0}')
				.split('\n')
				.filter(Boolean)
				.sort(),
			[...names].sort(),
		);
	});
});
