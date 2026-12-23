import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StashPushError } from '@gitlens/git/errors.js';
import { isWindows } from '@gitlens/utils/platform.js';
import type { TestRepo } from './helpers.js';
import { createTestRepo, makeTempDir } from './helpers.js';

const commandLineLimit = 20000;

function git(repo: TestRepo, ...args: string[]): string {
	return execFileSync('git', args, { cwd: repo.path, encoding: 'utf8', stdio: 'pipe' });
}

// KEEP: git starts its own child processes through the `git` it finds first in its exec path, so this one refuses
// a command line over `commandLineLimit` the way Windows refuses one over ~32K characters
function createCommandLineLimitedExecPath(): string {
	const dir = makeTempDir('gitlens-exec-path-');
	const realExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
	const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
	const script = join(dir, 'git');
	writeFileSync(
		script,
		[
			'#!/bin/sh',
			`len=$(printf '%s ' "$@" | wc -c)`,
			`if [ "$len" -gt ${commandLineLimit} ]; then echo "fatal: command line too long ($len)" >&2; exit 126; fi`,
			`GIT_EXEC_PATH='${realExecPath}' exec '${realGit}' "$@"`,
			'',
		].join('\n'),
	);
	chmodSync(script, 0o755);
	return dir;
}

suite('StashSubProvider.saveStash with many selected paths (#6753)', () => {
	const fileCount = 400;
	const dir = 'a-directory-name-long-enough-to-push-the-selected-paths-past-the-limit';
	const names = Array.from({ length: fileCount }, (_, i) => `${dir}/file-${i}.txt`);

	let repo: TestRepo;

	setup(function () {
		if (isWindows) {
			this.skip();
		}

		repo = createTestRepo({ gitOptions: { env: { GIT_EXEC_PATH: createCommandLineLimitedExecPath() } } });
		mkdirSync(join(repo.path, dir));
		for (const name of [...names, 'other.txt']) {
			writeFileSync(join(repo.path, name), 'base\n');
		}
		git(repo, 'add', '-A');
		git(repo, 'commit', '-q', '-m', 'baseline');
	});

	teardown(() => {
		repo?.cleanup();
	});

	test('stashes every selected file and leaves the working tree clean of them', async () => {
		for (const name of [...names, 'other.txt']) {
			writeFileSync(join(repo.path, name), 'changed\n');
		}
		git(repo, 'add', names[0]);
		writeFileSync(join(repo.path, `${dir}/new.txt`), 'new\n');

		await repo.provider.stash?.saveStash(
			repo.path,
			'many',
			[...names, `${dir}/new.txt`].map(n => join(repo.path, n)),
			{ includeUntracked: true },
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), ' M other.txt\n');
		assert.strictEqual(git(repo, 'stash', 'list', '--format=%gs').trim(), 'On main: many');
		assert.strictEqual(
			git(repo, 'diff', '--name-only', 'stash@{0}^1', 'stash@{0}^2'),
			`${names[0]}\n`,
			"The stash's index should hold only the staged file",
		);
		assert.strictEqual(
			git(repo, 'ls-tree', '-r', '--name-only', 'stash@{0}^3'),
			`${dir}/new.txt\n`,
			'The stash should hold the selected untracked file',
		);

		git(repo, 'stash', 'pop', '-q', '--index');
		const status = git(repo, 'status', '--porcelain').split('\n').filter(Boolean);
		assert.strictEqual(status.length, fileCount + 2);
		assert.ok(status.includes(`M  ${names[0]}`));
		assert.ok(status.includes(`?? ${dir}/new.txt`));
	});
});

suite('StashSubProvider.saveStash by path', () => {
	let repo: TestRepo;

	setup(() => {
		repo = createTestRepo();
		for (const name of ['a.txt', 'b.txt']) {
			writeFileSync(join(repo.path, name), 'base\n');
		}
		git(repo, 'add', '-A');
		git(repo, 'commit', '-q', '-m', 'baseline');
	});

	teardown(() => {
		repo.cleanup();
	});

	test('stashes an intent-to-add file as untracked instead of deleting it', async () => {
		writeFileSync(join(repo.path, 'n.txt'), 'new\n');
		git(repo, 'add', '-N', 'n.txt');
		writeFileSync(join(repo.path, 'b.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'ita', [join(repo.path, 'n.txt')], {
			includeUntracked: true,
		});

		assert.strictEqual(git(repo, 'status', '--porcelain'), ' M b.txt\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}^3:n.txt'), 'new\n');

		git(repo, 'stash', 'pop', '-q');
		assert.strictEqual(readFileSync(join(repo.path, 'n.txt'), 'utf8'), 'new\n');
	});

	test('stashes without signing when commits are signed by default', async () => {
		git(repo, 'config', 'commit.gpgSign', 'true');
		git(repo, 'config', 'gpg.program', 'false');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, undefined, [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.match(git(repo, 'stash', 'list', '--format=%gs').trim(), /^WIP on main: [0-9a-f]+ baseline$/);
	});

	test('names a detached HEAD the way git does', async () => {
		git(repo, 'checkout', '-q', '--detach');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'detached', [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'stash', 'list', '--format=%gs').trim(), 'On (no branch): detached');
		assert.strictEqual(git(repo, 'log', '-1', '--format=%s', 'stash@{0}').trim(), 'On (no branch): detached');
	});

	test('stashes a selected folder whole, leaving its untracked files in the untracked parent', async () => {
		mkdirSync(join(repo.path, 'dir'));
		writeFileSync(join(repo.path, 'dir/t.txt'), 'base\n');
		git(repo, 'add', 'dir/t.txt');
		git(repo, 'commit', '-q', '-m', 'add dir');
		writeFileSync(join(repo.path, 'dir/t.txt'), 'changed\n');
		writeFileSync(join(repo.path, 'dir/u.txt'), 'untracked\n');
		writeFileSync(join(repo.path, 'dirx.txt'), 'untracked\n');

		await repo.provider.stash?.saveStash(repo.path, 'dir', [join(repo.path, 'dir')], { includeUntracked: true });

		assert.strictEqual(git(repo, 'status', '--porcelain'), '?? dirx.txt\n');
		assert.strictEqual(git(repo, 'ls-tree', '-r', '--name-only', 'stash@{0}^3'), 'dir/u.txt\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}:dir/t.txt'), 'changed\n');
		assert.ok(!existsSync(join(repo.path, 'dir/u.txt')));
	});

	test('rejects a selection with nothing to save, leaving no stash entry', async () => {
		writeFileSync(join(repo.path, 'b.txt'), 'changed\n');

		await assert.rejects(repo.provider.stash.saveStash(repo.path, 'nothing', [join(repo.path, 'a.txt')]), ex =>
			StashPushError.is(ex, 'nothingToSave'),
		);
		assert.strictEqual(git(repo, 'stash', 'list'), '');
		assert.strictEqual(git(repo, 'status', '--porcelain'), ' M b.txt\n');
	});
});
