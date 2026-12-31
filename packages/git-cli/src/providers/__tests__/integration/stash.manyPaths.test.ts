import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StashPushError } from '@gitlens/git/errors.js';
import { isWindows } from '@gitlens/utils/platform.js';
import type { TestRepo } from './helpers.js';
import { addCommit, addSubmodule, createTestRepo, makeTempDir } from './helpers.js';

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

	test('removes a selected untracked folder whole, its emptied folders included', async () => {
		mkdirSync(join(repo.path, 'feat/sub'), { recursive: true });
		writeFileSync(join(repo.path, 'feat/b.ts'), 'b\n');
		writeFileSync(join(repo.path, 'feat/sub/a.ts'), 'a\n');

		await repo.provider.stash?.saveStash(repo.path, 'feat', [join(repo.path, 'feat')], { includeUntracked: true });

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.ok(!existsSync(join(repo.path, 'feat')));
		assert.strictEqual(git(repo, 'ls-tree', '-r', '--name-only', 'stash@{0}^3'), 'feat/b.ts\nfeat/sub/a.ts\n');
	});

	test('stashes a file removed from the index but kept on disk, restoring it from HEAD', async () => {
		git(repo, 'rm', '-q', '--cached', 'a.txt');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'kept', [join(repo.path, 'a.txt')], {
			includeUntracked: true,
		});

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'a.txt'), 'utf8'), 'base\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}^3:a.txt'), 'changed\n');
	});

	test('names the branch, not a tag of the same name', async () => {
		git(repo, 'checkout', '-q', '-b', 'v2');
		git(repo, 'tag', 'v2');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'tagged', [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'stash', 'list', '--format=%gs').trim(), 'On v2: tagged');
	});

	test('leaves a selected untracked repository in place, stashing the rest', async () => {
		git(repo, 'init', '-q', 'nested');
		writeFileSync(join(repo.path, 'nested/n.txt'), 'nested\n');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(
			repo.path,
			'nested',
			[join(repo.path, 'a.txt'), join(repo.path, 'nested')],
			{ includeUntracked: true },
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '?? nested/\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}:a.txt'), 'changed\n');
		assert.ok(existsSync(join(repo.path, 'nested/n.txt')));
	});

	test('runs no post-checkout hook, as git does', async () => {
		mkdirSync(join(repo.path, '.git/test-hooks'));
		writeFileSync(join(repo.path, '.git/test-hooks/post-checkout'), '#!/bin/sh\nexit 2\n', { mode: 0o755 });
		git(repo, 'config', 'core.hooksPath', '.git/test-hooks');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'hook', [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
	});

	test('leaves the new commits of a selected submodule out, as git does', async () => {
		const sub = createTestRepo();
		try {
			addSubmodule(repo.path, sub.path, 'lib');
			addCommit(join(repo.path, 'lib'), 'new.txt', 'new\n', 'new commit');

			await assert.rejects(repo.provider.stash.saveStash(repo.path, 'submodule', [join(repo.path, 'lib')]), ex =>
				StashPushError.is(ex, 'nothingToSave'),
			);
			assert.strictEqual(git(repo, 'stash', 'list'), '');
			assert.strictEqual(git(repo, 'status', '--porcelain'), ' M lib\n');
		} finally {
			sub.cleanup();
		}
	});

	test('stashes a new .gitattributes together with a file it applies to', async () => {
		git(repo, 'config', 'filter.upper.clean', 'tr a-z A-Z');
		writeFileSync(join(repo.path, '.gitattributes'), '*.txt filter=upper\n');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');
		// KEEP: git reads a file changed in the same second as the index again, by then without the attributes
		const edited = new Date(Date.now() - 60000);
		utimesSync(join(repo.path, 'a.txt'), edited, edited);

		await repo.provider.stash?.saveStash(
			repo.path,
			'attributes',
			[join(repo.path, '.gitattributes'), join(repo.path, 'a.txt')],
			{ includeUntracked: true },
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'a.txt'), 'utf8'), 'base\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}:a.txt'), 'CHANGED\n');
	});

	test('leaves the files of a selected submodule alone', async () => {
		const sub = createTestRepo();
		try {
			addSubmodule(repo.path, sub.path, 'lib');
			git(repo, 'config', 'submodule.recurse', 'true');
			addCommit(join(repo.path, 'lib'), 'new.txt', 'new\n', 'new commit');
			git(repo, 'add', 'lib');
			writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

			await repo.provider.stash?.saveStash(repo.path, 'bump', [join(repo.path, 'lib'), join(repo.path, 'a.txt')]);

			assert.strictEqual(git(repo, 'status', '--porcelain'), ' M lib\n');
			assert.ok(existsSync(join(repo.path, 'lib/new.txt')));
		} finally {
			sub.cleanup();
		}
	});

	test('stashes a submodule taken out of the index, leaving its folder in place', async () => {
		const sub = createTestRepo();
		try {
			addSubmodule(repo.path, sub.path, 'lib');
			git(repo, 'rm', '-q', '--cached', 'lib');
			writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

			await repo.provider.stash?.saveStash(repo.path, 'removed', [
				join(repo.path, 'lib'),
				join(repo.path, 'a.txt'),
			]);

			assert.strictEqual(git(repo, 'status', '--porcelain'), '');
			assert.ok(existsSync(join(repo.path, 'lib/.git')));
		} finally {
			sub.cleanup();
		}
	});

	test('stashes a tracked folder replaced by a file of the same name', async () => {
		mkdirSync(join(repo.path, 'dir'));
		writeFileSync(join(repo.path, 'dir/t.txt'), 'base\n');
		git(repo, 'add', 'dir/t.txt');
		git(repo, 'commit', '-q', '-m', 'add dir');
		rmSync(join(repo.path, 'dir'), { recursive: true });
		writeFileSync(join(repo.path, 'dir'), 'file\n');

		await repo.provider.stash?.saveStash(
			repo.path,
			'replaced',
			[join(repo.path, 'dir'), join(repo.path, 'dir/t.txt')],
			{ includeUntracked: true },
		);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'dir/t.txt'), 'utf8'), 'base\n');
		assert.strictEqual(git(repo, 'show', 'stash@{0}^3:dir'), 'file\n');
	});

	test('stashes a tracked file replaced by a staged folder of the same name', async () => {
		rmSync(join(repo.path, 'a.txt'));
		mkdirSync(join(repo.path, 'a.txt'));
		writeFileSync(join(repo.path, 'a.txt/n.txt'), 'new\n');
		git(repo, 'add', '-A');

		await repo.provider.stash?.saveStash(repo.path, 'folder', [
			join(repo.path, 'a.txt'),
			join(repo.path, 'a.txt/n.txt'),
		]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'a.txt'), 'utf8'), 'base\n');
	});

	test('restores a file renamed only by case', async () => {
		git(repo, 'mv', 'a.txt', 'A.txt');

		await repo.provider.stash?.saveStash(repo.path, 'case', [join(repo.path, 'A.txt'), join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'a.txt'), 'utf8'), 'base\n');
	});

	test('restores a folder renamed only by case', async () => {
		mkdirSync(join(repo.path, 'Dir'));
		writeFileSync(join(repo.path, 'Dir/x.txt'), 'base\n');
		git(repo, 'add', 'Dir/x.txt');
		git(repo, 'commit', '-q', '-m', 'add dir');
		git(repo, 'mv', 'Dir', 'moving');
		git(repo, 'mv', 'moving', 'dir');

		await repo.provider.stash?.saveStash(repo.path, 'folder', [
			join(repo.path, 'dir/x.txt'),
			join(repo.path, 'Dir/x.txt'),
		]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(readFileSync(join(repo.path, 'Dir/x.txt'), 'utf8'), 'base\n');
	});

	test('leaves the staged and unstaged changes of unselected files as they are', async () => {
		git(repo, 'rm', '-q', '--cached', 'b.txt');
		writeFileSync(join(repo.path, 'n.txt'), 'staged\n');
		git(repo, 'add', 'n.txt');
		writeFileSync(join(repo.path, 'n.txt'), 'unstaged\n');
		writeFileSync(join(repo.path, 'i.txt'), 'new\n');
		git(repo, 'add', '-N', 'i.txt');
		const before = git(repo, 'status', '--porcelain');
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'others', [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), before);
		assert.strictEqual(git(repo, 'show', ':n.txt'), 'staged\n');
		assert.strictEqual(readFileSync(join(repo.path, 'n.txt'), 'utf8'), 'unstaged\n');
	});

	test('rejects a selection with nothing to save, leaving no stash entry', async () => {
		writeFileSync(join(repo.path, 'b.txt'), 'changed\n');

		await assert.rejects(
			repo.provider.stash.saveStash(repo.path, 'nothing', [join(repo.path, 'a.txt')]),
			ex => StashPushError.is(ex, 'nothingToSave') && ex.details.gitCommand == null,
		);
		assert.strictEqual(git(repo, 'stash', 'list'), '');
		assert.strictEqual(git(repo, 'status', '--porcelain'), ' M b.txt\n');
	});
});

suite('StashSubProvider.saveStash by path with content the stash does not hold', () => {
	const unstashed: { name: string; select: string[]; keeps: string; arrange: (repo: TestRepo) => void }[] = [
		{
			name: 'an ignored file taken out of the index',
			select: ['a.txt', '.gitignore'],
			keeps: 'a.txt',
			arrange: repo => {
				git(repo, 'rm', '-q', '--cached', 'a.txt');
				writeFileSync(join(repo.path, '.gitignore'), 'a.txt\n');
				writeFileSync(join(repo.path, 'a.txt'), 'kept\n');
			},
		},
		{
			name: 'an ignored folder in place of a tracked file',
			select: ['a.txt'],
			keeps: 'a.txt/data',
			arrange: repo => {
				writeFileSync(join(repo.path, '.git/info/exclude'), 'a.txt/\n');
				rmSync(join(repo.path, 'a.txt'));
				mkdirSync(join(repo.path, 'a.txt'));
				writeFileSync(join(repo.path, 'a.txt/data'), 'kept\n');
			},
		},
		{
			name: 'a repository in place of a tracked file',
			select: ['a.txt'],
			keeps: 'a.txt/data',
			arrange: repo => {
				rmSync(join(repo.path, 'a.txt'));
				git(repo, 'init', '-q', 'a.txt');
				writeFileSync(join(repo.path, 'a.txt/data'), 'kept\n');
			},
		},
		{
			name: 'an unselected file in place of a tracked folder',
			select: ['dir/t.txt'],
			keeps: 'dir',
			arrange: repo => {
				rmSync(join(repo.path, 'dir'), { recursive: true });
				writeFileSync(join(repo.path, 'dir'), 'kept\n');
			},
		},
		{
			name: 'an ignored file in a folder that replaced a tracked file',
			select: ['a.txt', 'a.txt/n.txt'],
			keeps: 'a.txt/data',
			arrange: repo => {
				writeFileSync(join(repo.path, '.git/info/exclude'), 'data\n');
				rmSync(join(repo.path, 'a.txt'));
				mkdirSync(join(repo.path, 'a.txt'));
				writeFileSync(join(repo.path, 'a.txt/n.txt'), 'new\n');
				writeFileSync(join(repo.path, 'a.txt/data'), 'kept\n');
				git(repo, 'add', '-A');
			},
		},
		{
			name: 'an edit of a staged file marked skip-worktree',
			select: ['a.txt'],
			keeps: 'a.txt',
			arrange: repo => {
				writeFileSync(join(repo.path, 'a.txt'), 'staged\n');
				git(repo, 'add', 'a.txt');
				git(repo, 'update-index', '--skip-worktree', 'a.txt');
				writeFileSync(join(repo.path, 'a.txt'), 'kept\n');
			},
		},
	];
	for (const c of unstashed) {
		test(`fails rather than lose ${c.name}`, async () => {
			const repo = createTestRepo();
			try {
				mkdirSync(join(repo.path, 'dir'));
				for (const name of ['a.txt', 'dir/t.txt']) {
					writeFileSync(join(repo.path, name), 'base\n');
				}
				git(repo, 'add', '-A');
				git(repo, 'commit', '-q', '-m', 'baseline');
				c.arrange(repo);

				await assert.rejects(
					repo.provider.stash.saveStash(
						repo.path,
						'unstashed',
						c.select.map(p => join(repo.path, p)),
						{ includeUntracked: true },
					),
					ex => StashPushError.is(ex, 'workingTreeNotUpdated'),
				);
				assert.strictEqual(readFileSync(join(repo.path, c.keeps), 'utf8'), 'kept\n');
			} finally {
				repo.cleanup();
			}
		});
	}
});

suite('StashSubProvider.saveStash by path without an identity', () => {
	let repo: TestRepo;

	setup(() => {
		repo = createTestRepo({ gitOptions: { env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } } });
		writeFileSync(join(repo.path, 'a.txt'), 'base\n');
		git(repo, 'add', '-A');
		git(repo, 'commit', '-q', '-m', 'baseline');
		git(repo, 'config', '--unset', 'user.name');
		git(repo, 'config', '--unset', 'user.email');
		git(repo, 'config', 'user.useConfigOnly', 'true');
	});

	teardown(() => {
		repo.cleanup();
	});

	test("falls back to git stash's own identity, as git does", async () => {
		writeFileSync(join(repo.path, 'a.txt'), 'changed\n');

		await repo.provider.stash?.saveStash(repo.path, 'anonymous', [join(repo.path, 'a.txt')]);

		assert.strictEqual(git(repo, 'status', '--porcelain'), '');
		assert.strictEqual(git(repo, 'log', '-1', '--format=%an <%ae>', 'stash@{0}').trim(), 'git stash <git@stash>');
	});
});
