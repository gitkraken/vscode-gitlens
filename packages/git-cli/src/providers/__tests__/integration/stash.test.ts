import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import type { TestRepo } from './helpers.js';
import { addCommit, createStash, createTestRepo, getHeadSha } from './helpers.js';

suite('StashSubProvider', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
		createStash(repo.path, 'Test stash 1');
		createStash(repo.path, 'Test stash 2');
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('getStash returns stashes', async () => {
		const stash = await repo.provider.stash?.getStash(repo.path);
		assert.ok(stash, 'Stash should not be undefined');
		assert.ok(stash.stashes?.size, 'Should have stash entries');
		assert.ok(stash.stashes.size >= 2, `Expected at least 2 stashes, got ${stash.stashes.size}`);
	});

	test('stash commits have messages', async () => {
		const stash = await repo.provider.stash?.getStash(repo.path);
		assert.ok(stash?.stashes, 'Should have stash entries');

		for (const [, commit] of stash.stashes) {
			assert.ok(commit.message, `Stash ${commit.sha.slice(0, 8)} should have a message`);
		}
	});
});

suite('StashSubProvider.createStash', () => {
	test('returns SHA when working tree is dirty', async () => {
		const r = createTestRepo();
		try {
			writeFileSync(join(r.path, 'README.md'), '# Test Repository\nmodified\n');
			const sha = await r.provider.stash?.createStash(r.path, 'snapshot');
			assert.ok(sha, 'Expected a SHA from createStash');
			assert.match(sha, /^[0-9a-f]{40}$/, 'Expected a full git SHA');

			// Working tree should still be dirty — createStash does NOT push onto the stash list
			// or reset the index/working tree. Verify by reading the file.
			const content = readFileSync(join(r.path, 'README.md'), 'utf-8');
			assert.ok(content.includes('modified'), 'createStash should not reset the working tree');

			// Stash list should remain empty
			const list = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(list?.stashes.size ?? 0, 0, 'createStash should not add to the stash list');
		} finally {
			r.cleanup();
		}
	});

	test('returns undefined when working tree is clean', async () => {
		const r = createTestRepo();
		try {
			const sha = await r.provider.stash?.createStash(r.path);
			assert.strictEqual(sha, undefined, 'Expected undefined on clean repo');
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.applyStash (by SHA)', () => {
	test('applies a stash-like commit by SHA (no stash list entry required)', async () => {
		const r = createTestRepo();
		try {
			// Dirty the tree, snapshot via createStash (no list entry), reset, then apply by SHA
			writeFileSync(join(r.path, 'applied.txt'), 'applied content\n');
			execFileSync('git', ['add', 'applied.txt'], { cwd: r.path, stdio: 'pipe' });

			const sha = await r.provider.stash?.createStash(r.path, 'snapshot');
			assert.ok(sha, 'Expected a SHA');

			// Reset to a clean state — file gone
			execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: r.path, stdio: 'pipe' });
			assert.throws(
				() => readFileSync(join(r.path, 'applied.txt'), 'utf-8'),
				'File should not exist after reset',
			);

			const result = await r.provider.stash?.applyStash(r.path, sha);
			assert.ok(result, 'Expected a result');
			assert.strictEqual(result.conflicted, false);
			assert.strictEqual(readFileSync(join(r.path, 'applied.txt'), 'utf-8'), 'applied content\n');
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.saveStash', () => {
	test('keeps staged changes when including untracked files (no pathspecs)', async () => {
		// Regression for #5281: "Stash Unstaged Changes" (with an untracked file involved) must keep
		// staged changes intact. The SCM group action passes { includeUntracked: true, keepIndex: true }
		// with no pathspecs, which must run `git stash push --keep-index --include-untracked`. A prior
		// bug dropped --keep-index whenever --include-untracked was present, stashing everything —
		// including the staged changes.
		const r = createTestRepo();
		try {
			// One committed file we'll stage a change to, and another we'll modify but leave unstaged
			addCommit(r.path, 'staged.txt', 'staged base\n', 'add staged.txt');
			addCommit(r.path, 'unstaged.txt', 'unstaged base\n', 'add unstaged.txt');

			// Staged change
			writeFileSync(join(r.path, 'staged.txt'), 'staged base\nstaged edit\n');
			execFileSync('git', ['add', 'staged.txt'], { cwd: r.path, stdio: 'pipe' });
			// Unstaged change to a tracked file
			writeFileSync(join(r.path, 'unstaged.txt'), 'unstaged base\nunstaged edit\n');
			// Untracked file
			writeFileSync(join(r.path, 'untracked.txt'), 'untracked\n');

			await r.provider.stash?.saveStash(r.path, 'unstaged + untracked', undefined, {
				includeUntracked: true,
				keepIndex: true,
			});

			// The staged change must still be staged (kept in the index)
			const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
				cwd: r.path,
				encoding: 'utf-8',
			}).trim();
			assert.strictEqual(
				staged,
				'staged.txt',
				'Staged change must remain staged after stashing unstaged + untracked',
			);

			// The unstaged change must have been stashed away (file reverted to its committed content)
			assert.strictEqual(
				readFileSync(join(r.path, 'unstaged.txt'), 'utf-8'),
				'unstaged base\n',
				'Unstaged change should have been stashed',
			);
			// The untracked file must have been stashed away (removed from the working tree)
			assert.throws(
				() => readFileSync(join(r.path, 'untracked.txt'), 'utf-8'),
				'Untracked file should have been stashed',
			);

			// Exactly one stash entry should have been created
			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
		} finally {
			r.cleanup();
		}
	});

	test('avoids the git --keep-index + --include-untracked pathspec bug', async () => {
		// `git stash push --keep-index --include-untracked -- <untracked>` errors in git
		// ("error: pathspec ... did not match any file(s) known to git"). When pathspecs are supplied
		// alongside includeUntracked, --keep-index must be dropped so the stash still succeeds.
		const r = createTestRepo();
		try {
			writeFileSync(join(r.path, 'untracked.txt'), 'untracked\n');

			await assert.doesNotReject(
				() =>
					r.provider.stash?.saveStash(r.path, 'untracked only', [join(r.path, 'untracked.txt')], {
						includeUntracked: true,
						keepIndex: true,
					}),
				'Stashing an untracked file by pathspec should not hit the git --keep-index bug',
			);

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected the untracked file to be stashed');
		} finally {
			r.cleanup();
		}
	});

	test('keeps staged changes when stashing tracked files by pathspec (#5281)', async () => {
		// Regression for #5281 (file-selection path): selecting tracked files and choosing "Keep Staged"
		// must keep the index intact. The selection has no untracked files (includeUntracked: false), so
		// the git --keep-index pathspec bug doesn't apply and --keep-index must NOT be dropped. A prior
		// bug dropped --keep-index for *every* pathspec push (because --include-untracked is auto-added as
		// a safety net), stashing the staged changes too.
		const r = createTestRepo();
		try {
			addCommit(r.path, 'both.txt', 'L1\nL2\n', 'add both.txt');

			// Staged change to a tracked file...
			writeFileSync(join(r.path, 'both.txt'), 'L1-staged\nL2\n');
			execFileSync('git', ['add', 'both.txt'], { cwd: r.path, stdio: 'pipe' });
			// ...plus a further unstaged change to the same file
			writeFileSync(join(r.path, 'both.txt'), 'L1-staged\nL2-unstaged\n');
			// Untracked file present but NOT part of the selection
			writeFileSync(join(r.path, 'untracked.txt'), 'untracked\n');

			// Stash only the tracked file, keeping the index — no untracked files in the selection
			await r.provider.stash?.saveStash(r.path, 'tracked only, keep staged', [join(r.path, 'both.txt')], {
				includeUntracked: false,
				keepIndex: true,
			});

			// The staged change must remain staged (index kept intact)
			assert.strictEqual(
				execFileSync('git', ['show', ':both.txt'], { cwd: r.path, encoding: 'utf-8' }),
				'L1-staged\nL2\n',
				'Staged change must remain staged after stashing tracked files with keepIndex',
			);
			// The working tree must be reset to the staged state (the unstaged change was stashed)
			assert.strictEqual(
				readFileSync(join(r.path, 'both.txt'), 'utf-8'),
				'L1-staged\nL2\n',
				'Unstaged change should have been stashed',
			);
			// The unselected untracked file must be left untouched
			assert.strictEqual(
				readFileSync(join(r.path, 'untracked.txt'), 'utf-8'),
				'untracked\n',
				'Unselected untracked file should be left in the working tree',
			);

			// Exactly one stash entry should have been created
			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
		} finally {
			r.cleanup();
		}
	});

	test('stashes only staged changes, keeping unstaged changes intact (#2539, #5138)', async () => {
		// Regression for #2539/#5138: "Stash Staged Changes" (onlyStaged) must stash only what's staged
		// and leave unstaged changes in the working tree. Staged and unstaged edits are on *different*
		// lines to avoid git's same-line --staged limitation.
		const r = createTestRepo();
		try {
			addCommit(r.path, 'f.txt', 'L1\nL2\nL3\n', 'add f.txt');

			// Staged change on line 1...
			writeFileSync(join(r.path, 'f.txt'), 'L1-staged\nL2\nL3\n');
			execFileSync('git', ['add', 'f.txt'], { cwd: r.path, stdio: 'pipe' });
			// ...unstaged change on a different line (line 3)
			writeFileSync(join(r.path, 'f.txt'), 'L1-staged\nL2\nL3-unstaged\n');

			await r.provider.stash?.saveStash(r.path, 'staged only', undefined, { onlyStaged: true });

			// The index is reset to HEAD — the staged change moved into the stash
			assert.strictEqual(
				execFileSync('git', ['show', ':f.txt'], { cwd: r.path, encoding: 'utf-8' }),
				'L1\nL2\nL3\n',
				'Index should be reset to HEAD after stashing only staged changes',
			);
			// The unstaged change is left untouched in the working tree
			assert.strictEqual(
				readFileSync(join(r.path, 'f.txt'), 'utf-8'),
				'L1\nL2\nL3-unstaged\n',
				'Unstaged changes should remain in the working tree',
			);

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
		} finally {
			r.cleanup();
		}
	});

	test('stashes only staged changes for a specific tracked file by pathspec (#4894)', async () => {
		// Regression for #4894: "--staged" combined with a pathspec for a tracked file must not fail with
		// "pathspec ... did not match any file(s) known to git".
		const r = createTestRepo();
		try {
			addCommit(r.path, 't.txt', 'L1\nL2\n', 'add t.txt');
			writeFileSync(join(r.path, 't.txt'), 'L1-staged\nL2\n');
			execFileSync('git', ['add', 't.txt'], { cwd: r.path, stdio: 'pipe' });

			await assert.doesNotReject(
				() => r.provider.stash?.saveStash(r.path, 'staged file', [join(r.path, 't.txt')], { onlyStaged: true }),
				'Stashing a staged tracked file by pathspec with --staged should not error',
			);

			// The staged change was stashed and the index reset to HEAD
			assert.strictEqual(
				execFileSync('git', ['show', ':t.txt'], { cwd: r.path, encoding: 'utf-8' }),
				'L1\nL2\n',
				'Index should be reset to HEAD',
			);
			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
		} finally {
			r.cleanup();
		}
	});

	test('stashes only the selected staged file, leaving other staged and unstaged changes intact (#6700)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'a.txt', 'A1\nA2\nA3\n', 'add a.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');
			addCommit(r.path, 'c.txt', 'C1\n', 'add c.txt');

			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2\nA3\n');
			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			writeFileSync(join(r.path, 'n.txt'), 'new\n');
			execFileSync('git', ['add', 'a.txt', 'b.txt', 'n.txt'], { cwd: r.path, stdio: 'pipe' });
			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2\nA3-unstaged\n');
			writeFileSync(join(r.path, 'c.txt'), 'C1-unstaged\n');

			await r.provider.stash?.saveStash(r.path, 'a and n', [join(r.path, 'a.txt'), join(r.path, 'n.txt')], {
				onlyStaged: true,
			});

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				' M a.txt\nM  b.txt\n M c.txt\n',
				'Only the selected staged changes should leave the index and working tree',
			);
			assert.strictEqual(readFileSync(join(r.path, 'a.txt'), 'utf-8'), 'A1\nA2\nA3-unstaged\n');
			assert.strictEqual(readFileSync(join(r.path, 'b.txt'), 'utf-8'), 'B1-staged\n');
			assert.strictEqual(readFileSync(join(r.path, 'c.txt'), 'utf-8'), 'C1-unstaged\n');

			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--name-only', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\nn.txt\n',
				'The stash should hold only the selected files',
			);
			assert.strictEqual(
				execFileSync('git', ['show', 'stash@{0}:a.txt'], { cwd: r.path, encoding: 'utf-8' }),
				'A1-staged\nA2\nA3\n',
				'The stash should hold only the staged version of a.txt',
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes only the selected staged file from a clean working tree (#6700)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'a.txt', 'A1\n', 'add a.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');
			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\n');
			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			execFileSync('git', ['add', 'a.txt', 'b.txt'], { cwd: r.path, stdio: 'pipe' });

			await r.provider.stash?.saveStash(r.path, 'a', [join(r.path, 'a.txt')], { onlyStaged: true });

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				'M  b.txt\n',
			);
			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--name-only', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\n',
				'The stash should not hold the unselected staged file',
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes a staged rename by both of its paths, leaving other staged changes intact (#6700)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'old.txt', 'O1\n', 'add old.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');

			execFileSync('git', ['mv', 'old.txt', 'new.txt'], { cwd: r.path, stdio: 'pipe' });
			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			execFileSync('git', ['add', 'b.txt'], { cwd: r.path, stdio: 'pipe' });

			await r.provider.stash?.saveStash(r.path, 'rename', [join(r.path, 'new.txt'), join(r.path, 'old.txt')], {
				onlyStaged: true,
			});

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				'M  b.txt\n',
				'The rename should leave the index and working tree; b.txt should stay staged',
			);
			assert.strictEqual(readFileSync(join(r.path, 'old.txt'), 'utf-8'), 'O1\n');
			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--name-status', '-M', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'R100\told.txt\tnew.txt\n',
				'The stash should hold the rename',
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes only the selected file by pathspec, leaving other staged changes out of the stash (#6744)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'a.txt', 'A1\nA2\n', 'add a.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');
			addCommit(r.path, 'c.txt', 'C1\n', 'add c.txt');

			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2\n');
			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			execFileSync('git', ['add', 'a.txt', 'b.txt'], { cwd: r.path, stdio: 'pipe' });
			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2-unstaged\n');
			writeFileSync(join(r.path, 'c.txt'), 'C1-unstaged\n');
			writeFileSync(join(r.path, 'n.txt'), 'new\n');

			await r.provider.stash?.saveStash(r.path, 'a and n', [join(r.path, 'a.txt'), join(r.path, 'n.txt')], {
				includeUntracked: true,
			});

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				'M  b.txt\n M c.txt\n',
				'Only the selected files should leave the index and working tree',
			);
			assert.strictEqual(readFileSync(join(r.path, 'a.txt'), 'utf-8'), 'A1\nA2\n');
			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--include-untracked', '--name-only', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\nn.txt\n',
				'The stash should hold only the selected files',
			);
			assert.strictEqual(
				execFileSync('git', ['diff', '--name-only', 'stash@{0}^1', 'stash@{0}^2'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\n',
				"The stash's index should hold only the selected file's staged change",
			);
			assert.strictEqual(
				execFileSync('git', ['show', 'stash@{0}:a.txt'], { cwd: r.path, encoding: 'utf-8' }),
				'A1-staged\nA2-unstaged\n',
			);

			execFileSync('git', ['stash', 'pop'], { cwd: r.path, stdio: 'pipe' });
			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				' M a.txt\nM  b.txt\n M c.txt\n?? n.txt\n',
			);
			assert.strictEqual(readFileSync(join(r.path, 'a.txt'), 'utf-8'), 'A1-staged\nA2-unstaged\n');
		} finally {
			r.cleanup();
		}
	});

	test('stashes an unstaged file by pathspec without the staged changes of other files (#6744)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'a.txt', 'A1\n', 'add a.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');

			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			execFileSync('git', ['add', 'b.txt'], { cwd: r.path, stdio: 'pipe' });
			writeFileSync(join(r.path, 'a.txt'), 'A1-unstaged\n');

			await r.provider.stash?.saveStash(r.path, 'a', [join(r.path, 'a.txt')]);

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				'M  b.txt\n',
			);
			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--name-only', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\n',
				'The stash should not hold the unselected staged file',
			);
			assert.strictEqual(
				execFileSync('git', ['diff', '--name-only', 'stash@{0}^1', 'stash@{0}^2'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'',
				"The stash's index should hold no staged changes",
			);
		} finally {
			r.cleanup();
		}
	});

	test('keeps the selected file staged by pathspec with keepIndex, leaving other staged changes out of the stash (#6744)', async () => {
		const r = createTestRepo();
		try {
			addCommit(r.path, 'a.txt', 'A1\nA2\n', 'add a.txt');
			addCommit(r.path, 'b.txt', 'B1\n', 'add b.txt');

			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2\n');
			writeFileSync(join(r.path, 'b.txt'), 'B1-staged\n');
			execFileSync('git', ['add', 'a.txt', 'b.txt'], { cwd: r.path, stdio: 'pipe' });
			writeFileSync(join(r.path, 'a.txt'), 'A1-staged\nA2-unstaged\n');

			await r.provider.stash?.saveStash(r.path, 'a', [join(r.path, 'a.txt')], { keepIndex: true });

			assert.strictEqual(
				execFileSync('git', ['status', '--porcelain'], { cwd: r.path, encoding: 'utf-8' }),
				'M  a.txt\nM  b.txt\n',
			);
			assert.strictEqual(readFileSync(join(r.path, 'a.txt'), 'utf-8'), 'A1-staged\nA2\n');
			assert.strictEqual(
				execFileSync('git', ['stash', 'show', '--name-only', 'stash@{0}'], {
					cwd: r.path,
					encoding: 'utf-8',
				}),
				'a.txt\n',
				'The stash should not hold the unselected staged file',
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes a staged rename whole when given both of its paths', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'old.txt', 'a\nb\nc\nd\n', 'add old.txt');
			addCommit(r.path, 'b.txt', 'b\n', 'add b.txt');
			addCommit(r.path, 'c.txt', 'c\n', 'add c.txt');

			git('mv', 'old.txt', 'new.txt');
			writeFileSync(join(r.path, 'b.txt'), 'b\nstaged\n');
			git('add', 'b.txt');
			writeFileSync(join(r.path, 'c.txt'), 'c\nunstaged\n');

			await r.provider.stash?.saveStash(r.path, 'rename', [join(r.path, 'new.txt'), join(r.path, 'old.txt')], {
				includeUntracked: true,
			});

			assert.strictEqual(git('status', '--porcelain'), 'M  b.txt\n M c.txt\n');
			assert.strictEqual(readFileSync(join(r.path, 'old.txt'), 'utf-8'), 'a\nb\nc\nd\n');
			assert.ok(!existsSync(join(r.path, 'new.txt')), 'new.txt should have been stashed');

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
			assert.strictEqual(
				git('diff', '--name-status', '-M', 'stash@{0}^1', 'stash@{0}', '--', 'old.txt', 'new.txt'),
				'R100\told.txt\tnew.txt\n',
			);
			assert.strictEqual(
				git('diff', '--name-status', '-M', 'stash@{0}^1', 'stash@{0}^2', '--', 'old.txt', 'new.txt'),
				'R100\told.txt\tnew.txt\n',
				"The stash's index should hold the rename",
			);

			git('stash', 'pop', '-q');
			assert.ok(!existsSync(join(r.path, 'old.txt')), 'old.txt should be gone after pop');
			assert.strictEqual(readFileSync(join(r.path, 'new.txt'), 'utf-8'), 'a\nb\nc\nd\n');
		} finally {
			r.cleanup();
		}
	});

	test('keeps a staged rename staged when stashing it by both paths with keepIndex', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'old.txt', 'a\nb\nc\nd\n', 'add old.txt');
			addCommit(r.path, 'c.txt', 'c\n', 'add c.txt');

			git('mv', 'old.txt', 'new.txt');
			writeFileSync(join(r.path, 'c.txt'), 'c\nunstaged\n');

			await r.provider.stash?.saveStash(r.path, 'rename', [join(r.path, 'new.txt'), join(r.path, 'old.txt')], {
				keepIndex: true,
			});

			assert.strictEqual(git('status', '--porcelain'), ' M c.txt\nR  old.txt -> new.txt\n');
			assert.ok(!existsSync(join(r.path, 'old.txt')), 'old.txt should stay deleted');

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');
		} finally {
			r.cleanup();
		}
	});

	test('stashes a file removed from the index but kept on disk as before', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'kept.txt', 'k\n', 'add kept.txt');
			addCommit(r.path, 'b.txt', 'b\n', 'add b.txt');

			git('rm', '-q', '--cached', 'kept.txt');
			writeFileSync(join(r.path, 'b.txt'), 'b\nstaged\n');
			git('add', 'b.txt');

			await r.provider.stash?.saveStash(r.path, 'untrack', [join(r.path, 'kept.txt'), join(r.path, 'b.txt')], {
				includeUntracked: true,
			});

			assert.strictEqual(
				git('diff', '--name-status', 'stash@{0}^1', 'stash@{0}^2', '--', 'kept.txt', 'b.txt'),
				'M\tb.txt\nD\tkept.txt\n',
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes a staged deletion by pathspec', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'x.txt', 'x\n', 'add x.txt');
			addCommit(r.path, 'c.txt', 'c\n', 'add c.txt');

			git('rm', '-q', 'x.txt');
			writeFileSync(join(r.path, 'c.txt'), 'c\nunstaged\n');

			await r.provider.stash?.saveStash(r.path, 'deletion', [join(r.path, 'x.txt')], {
				includeUntracked: true,
			});

			assert.strictEqual(git('status', '--porcelain'), ' M c.txt\n');
			assert.strictEqual(readFileSync(join(r.path, 'x.txt'), 'utf-8'), 'x\n');

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');

			git('stash', 'pop', '-q', '--index');
			assert.strictEqual(git('status', '--porcelain'), ' M c.txt\nD  x.txt\n');
		} finally {
			r.cleanup();
		}
	});

	test('keeps a staged deletion staged when stashing only it with keepIndex', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'x.txt', 'x\n', 'add x.txt');
			addCommit(r.path, 'c.txt', 'c\n', 'add c.txt');

			git('rm', '-q', 'x.txt');
			writeFileSync(join(r.path, 'c.txt'), 'c\nunstaged\n');

			await r.provider.stash?.saveStash(r.path, 'deletion', [join(r.path, 'x.txt')], { keepIndex: true });

			assert.strictEqual(git('status', '--porcelain'), ' M c.txt\nD  x.txt\n');
			assert.strictEqual(
				git('diff', '--name-status', 'stash@{0}^1', 'stash@{0}^2'),
				'D\tx.txt\n',
				"The stash's index should hold the deletion",
			);
		} finally {
			r.cleanup();
		}
	});

	test('stashes a submodule with other files while .gitmodules has unstaged changes', async () => {
		const r = createTestRepo();
		const sub = createTestRepo();
		const git = (...args: string[]) =>
			execFileSync('git', args, { cwd: r.path, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
		try {
			addCommit(r.path, 'a.txt', 'a\n', 'add a.txt');
			git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub.path, 'lib');
			git('commit', '-q', '-m', 'add lib');
			git('-C', 'lib', 'config', 'user.email', 'test@gitlens.test');
			git('-C', 'lib', 'config', 'user.name', 'Test User');
			git('-C', 'lib', 'config', 'commit.gpgsign', 'false');

			addCommit(join(r.path, 'lib'), 'b.txt', 'b\n', 'add b.txt');
			git('add', 'lib');
			writeFileSync(join(r.path, 'a.txt'), 'a\nchanged\n');
			writeFileSync(join(r.path, '.gitmodules'), `${readFileSync(join(r.path, '.gitmodules'), 'utf-8')}# note\n`);

			await r.provider.stash?.saveStash(r.path, 'submodule', [join(r.path, 'lib'), join(r.path, 'a.txt')], {
				includeUntracked: true,
			});

			assert.strictEqual(git('status', '--porcelain'), ' M .gitmodules\n M lib\n');
			assert.strictEqual(readFileSync(join(r.path, 'a.txt'), 'utf-8'), 'a\n');
		} finally {
			sub.cleanup();
			r.cleanup();
		}
	});

	test('brings a staged rename and deletion stashed with other files back staged on pop --index', async () => {
		const r = createTestRepo();
		const git = (...args: string[]) => execFileSync('git', args, { cwd: r.path, encoding: 'utf-8' });
		try {
			addCommit(r.path, 'old.txt', 'l1\nl2\nl3\n', 'add old.txt');
			addCommit(r.path, 'x.txt', 'x\n', 'add x.txt');
			addCommit(r.path, 'c.txt', 'c\n', 'add c.txt');

			git('mv', 'old.txt', 'new.txt');
			writeFileSync(join(r.path, 'new.txt'), 'l1\nl2\nl3\nl4\n');
			git('rm', '-q', 'x.txt');
			writeFileSync(join(r.path, 'c.txt'), 'c\nunstaged\n');

			await r.provider.stash?.saveStash(
				r.path,
				'rename and deletion',
				[join(r.path, 'new.txt'), join(r.path, 'old.txt'), join(r.path, 'x.txt'), join(r.path, 'c.txt')],
				{ includeUntracked: true },
			);

			assert.strictEqual(git('status', '--porcelain'), '');
			assert.strictEqual(readFileSync(join(r.path, 'old.txt'), 'utf-8'), 'l1\nl2\nl3\n');
			assert.strictEqual(readFileSync(join(r.path, 'x.txt'), 'utf-8'), 'x\n');
			assert.ok(!existsSync(join(r.path, 'new.txt')), 'new.txt should have been stashed');

			const stash = await r.provider.stash?.getStash(r.path);
			assert.strictEqual(stash?.stashes.size, 1, 'Expected exactly one stash entry');

			git('stash', 'pop', '-q', '--index');
			assert.strictEqual(git('status', '--porcelain'), ' M c.txt\nRM old.txt -> new.txt\nD  x.txt\n');
			assert.strictEqual(readFileSync(join(r.path, 'new.txt'), 'utf-8'), 'l1\nl2\nl3\nl4\n');
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.saveStash with line-ending conversion', () => {
	const cases: { name: string; setup: (git: (...args: string[]) => string, path: string) => void; eol: string }[] = [
		{ name: 'core.autocrlf=true and an LF file', setup: git => git('config', 'core.autocrlf', 'true'), eol: '\n' },
		{
			name: 'eol=crlf in .gitattributes and an LF file',
			setup: (git, path) => {
				writeFileSync(join(path, '.gitattributes'), '* text eol=crlf\n');
				git('add', '.gitattributes');
				git('commit', '-q', '-m', 'add .gitattributes');
			},
			eol: '\n',
		},
		{
			name: 'core.autocrlf=input and a CRLF file',
			setup: git => git('config', 'core.autocrlf', 'input'),
			eol: '\r\n',
		},
	];

	// KEEP: an index entry as new as the index makes git compare content, which hides the stale size
	const backdate = (...files: string[]) => {
		for (const f of files) {
			utimesSync(f, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
		}
	};

	for (const c of cases) {
		test(`leaves a stashed file unchanged with ${c.name}`, async () => {
			const r = createTestRepo();
			const git = (...args: string[]) =>
				execFileSync('git', args, { cwd: r.path, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
			const lines = (...l: string[]) => l.map(x => `${x}${c.eol}`).join('');
			try {
				c.setup(git, r.path);
				writeFileSync(join(r.path, 'notes.txt'), lines('a', 'b', 'c'));
				writeFileSync(join(r.path, 'other.txt'), lines('x'));
				backdate(join(r.path, 'notes.txt'), join(r.path, 'other.txt'));
				git('add', 'notes.txt', 'other.txt');
				git('commit', '-q', '-m', 'add files');

				writeFileSync(join(r.path, 'notes.txt'), lines('A', 'b', 'c'));
				writeFileSync(join(r.path, 'other.txt'), lines('y'));
				git('add', 'other.txt');

				await r.provider.stash?.saveStash(r.path, 'notes', [join(r.path, 'notes.txt')], {
					includeUntracked: true,
				});

				assert.strictEqual(git('status', '--porcelain'), 'M  other.txt\n');

				git('stash', 'pop', '-q');
				assert.strictEqual(git('status', '--porcelain'), ' M notes.txt\nM  other.txt\n');
				assert.match(readFileSync(join(r.path, 'notes.txt'), 'utf-8'), /^A\r?\nb\r?\nc\r?\n$/);
			} finally {
				r.cleanup();
			}
		});

		test(`keeps a stashed file staged with keepIndex and ${c.name}`, async () => {
			const r = createTestRepo();
			const git = (...args: string[]) =>
				execFileSync('git', args, { cwd: r.path, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
			const lines = (...l: string[]) => l.map(x => `${x}${c.eol}`).join('');
			try {
				c.setup(git, r.path);
				writeFileSync(join(r.path, 'notes.txt'), lines('a', 'b', 'c'));
				git('add', 'notes.txt');
				git('commit', '-q', '-m', 'add notes.txt');

				writeFileSync(join(r.path, 'notes.txt'), lines('A', 'b', 'c'));
				backdate(join(r.path, 'notes.txt'));
				git('add', 'notes.txt');
				writeFileSync(join(r.path, 'notes.txt'), lines('A', 'b', 'C'));

				await r.provider.stash?.saveStash(r.path, 'notes', [join(r.path, 'notes.txt')], { keepIndex: true });

				assert.strictEqual(git('status', '--porcelain'), 'M  notes.txt\n');
				assert.match(readFileSync(join(r.path, 'notes.txt'), 'utf-8'), /^A\r?\nb\r?\nc\r?\n$/);
			} finally {
				r.cleanup();
			}
		});
	}
});

suite('StashSubProvider untracked files', () => {
	test('lists and restores untracked files stashed with --include-untracked (#2033, #1890)', async () => {
		// Regression for #2033/#1890: untracked files captured in a stash must be listed and restored on
		// apply (git stores them in the stash's third parent).
		const r = createTestRepo();
		try {
			writeFileSync(join(r.path, 'untracked.txt'), 'untracked content\n');
			await r.provider.stash?.saveStash(r.path, 'with untracked', undefined, { includeUntracked: true });

			// The untracked file was stashed away (removed from the working tree)
			assert.throws(
				() => readFileSync(join(r.path, 'untracked.txt'), 'utf-8'),
				'Untracked file should have been stashed',
			);

			const stash = await r.provider.stash?.getStash(r.path);
			const commit = [...(stash?.stashes.values() ?? [])][0];
			const stashName = commit?.stashName;
			assert.ok(stashName, 'Expected a stash entry with a name');

			// The untracked file is listed among the stash's files
			const files = await r.provider.stash?.getStashCommitFiles(r.path, stashName);
			assert.ok(
				files?.some(f => f.path === 'untracked.txt'),
				'Untracked file should be listed in the stash',
			);

			// Applying the stash restores the untracked file to the working tree
			const result = await r.provider.stash?.applyStash(r.path, stashName);
			assert.strictEqual(result?.conflicted, false, 'Apply should not conflict');
			assert.strictEqual(
				readFileSync(join(r.path, 'untracked.txt'), 'utf-8'),
				'untracked content\n',
				'Untracked file should be restored on apply',
			);
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.applyStash (pop)', () => {
	test('pop removes the entry from the stash list (#3163)', async () => {
		// Regression for #3163: applying with deleteAfter (pop) must drop the entry from the stash list.
		const r = createTestRepo();
		try {
			writeFileSync(join(r.path, 'README.md'), '# changed\n');
			await r.provider.stash?.saveStash(r.path, 'popme');

			const stash = await r.provider.stash?.getStash(r.path);
			const stashName = [...(stash?.stashes.values() ?? [])][0]?.stashName;
			assert.ok(stashName, 'Expected a stash entry');

			await r.provider.stash?.applyStash(r.path, stashName, { deleteAfter: true });

			// Assert against git directly: the provider's cached getStash isn't invalidated without the
			// cache-reset hooks the extension wires up, so it can return a stale entry here.
			const remaining = execFileSync('git', ['stash', 'list'], { cwd: r.path, encoding: 'utf-8' })
				.split('\n')
				.filter(Boolean);
			assert.strictEqual(remaining.length, 0, 'pop should drop the stash entry');
			// The changes were applied to the working tree
			assert.strictEqual(readFileSync(join(r.path, 'README.md'), 'utf-8'), '# changed\n');
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.deleteStash', () => {
	test('drops the targeted entry by name + sha, leaving others intact (#1971)', async () => {
		// Regression for #1971: dropping must target the exact entry (verified by sha), not be confused by
		// stash-number/index shifts.
		const r = createTestRepo();
		try {
			writeFileSync(join(r.path, 'README.md'), '# first\n');
			await r.provider.stash?.saveStash(r.path, 'first');
			writeFileSync(join(r.path, 'README.md'), '# second\n');
			await r.provider.stash?.saveStash(r.path, 'second');

			const stash = await r.provider.stash?.getStash(r.path);
			const first = [...(stash?.stashes.values() ?? [])].find(c => c.message === 'first');
			assert.ok(first?.stashName, 'Expected to find the "first" stash');

			// Pass the sha so git drops the exact entry even if list indices have shifted
			await r.provider.stash?.deleteStash(r.path, first.stashName, first.sha);

			// Assert against git directly (the provider's cached getStash isn't invalidated in tests)
			const remaining = execFileSync('git', ['stash', 'list'], { cwd: r.path, encoding: 'utf-8' }).trim();
			assert.match(remaining, /second/, 'The "second" stash should remain');
			assert.doesNotMatch(remaining, /first/, 'The "first" stash should have been dropped');
			assert.strictEqual(
				remaining.split('\n').filter(Boolean).length,
				1,
				'Exactly one stash should remain after dropping the other',
			);
		} finally {
			r.cleanup();
		}
	});
});

suite('StashSubProvider.renameStash', () => {
	function setupRepo(): { r: TestRepo; announced: RepositoryChange[][] } {
		const announced: RepositoryChange[][] = [];
		const r = createTestRepo({
			hooks: { repository: { onChanged: (_repoPath, changes) => announced.push(changes) } },
		});
		createStash(r.path, 'original');
		return { r: r, announced: announced };
	}

	function stashList(repoPath: string): string {
		return execFileSync('git', ['stash', 'list'], { cwd: repoPath, encoding: 'utf-8' }).trim();
	}

	test('renames the entry and announces the stash change once', async () => {
		const { r, announced } = setupRepo();
		try {
			const sha = execFileSync('git', ['rev-parse', 'stash@{0}'], { cwd: r.path, encoding: 'utf-8' }).trim();

			await r.provider.stash?.renameStash(r.path, 'stash@{0}', sha, 'renamed', 'main');

			assert.match(stashList(r.path), /On main: renamed/);
			assert.strictEqual(announced.filter(c => c.includes('stash')).length, 1);
		} finally {
			r.cleanup();
		}
	});

	test('announces nothing when the sha does not match the stash', async () => {
		const { r, announced } = setupRepo();
		try {
			await assert.rejects(
				r.provider.stash?.renameStash(r.path, 'stash@{0}', getHeadSha(r.path), 'renamed'),
				/mismatch/,
			);
			assert.match(stashList(r.path), /original/);
			assert.deepStrictEqual(announced, []);
		} finally {
			r.cleanup();
		}
	});
});

suite('CommitsSubProvider.getLog with stashes after rebase', () => {
	test('does not include pre-rebase commits anchored only by the stash', async () => {
		// Regression: a stash on a branch was anchoring its parent chain into the branch
		// log via `git log <ref> --stdin <stash> <stash^2>`, leaking commits no longer
		// reachable from the branch tip after a rebase / reset.
		const r = createTestRepo();
		try {
			// Layout:
			//   A (initial) - B - C   <- stash created on top of C
			// After reset:
			//   A - D                 <- main now; B and C unreachable from main
			const shaA = getHeadSha(r.path);
			addCommit(r.path, 'b.txt', 'b\n', 'Commit B', { date: '2024-01-02T00:00:00Z' });
			const shaB = getHeadSha(r.path);
			addCommit(r.path, 'c.txt', 'c\n', 'Commit C', { date: '2024-01-03T00:00:00Z' });
			const shaC = getHeadSha(r.path);

			createStash(r.path, 'wip');

			execFileSync('git', ['reset', '--hard', shaA], { cwd: r.path, stdio: 'pipe' });
			addCommit(r.path, 'd.txt', 'd\n', 'Commit D', { date: '2024-01-04T00:00:00Z' });
			const shaD = getHeadSha(r.path);

			// Use 'main' (not 'HEAD') so `getStash({reachableFrom})` matches `stashOnRef`
			// (parsed from the `On main: …` stash subject) and the stash actually reaches
			// the merge step — otherwise the leak path isn't exercised.
			const log = await r.provider.commits.getLog(r.path, 'main', { stashes: true, limit: 50 });
			assert.ok(log, 'Expected a log result');

			const shas = new Set(log.commits.keys());
			assert.ok(shas.has(shaA), 'Branch tip ancestor A must be present');
			assert.ok(shas.has(shaD), 'New tip D must be present');
			assert.strictEqual(shas.has(shaB), false, 'Pre-reset commit B must not leak via stash');
			assert.strictEqual(shas.has(shaC), false, 'Pre-reset commit C must not leak via stash');

			// The stash's first parent (C) was reset away, so the stash has no anchor in the
			// branch result and is dropped. The dedicated Stashes view still surfaces it.
			const stashCount = [...log.commits.values()].filter(c => c.refType === 'stash').length;
			assert.strictEqual(stashCount, 0, 'Stash without a reachable parent should not appear in this view');
		} finally {
			r.cleanup();
		}
	});

	test('places a stash directly above its parent commit when the parent is in the branch', async () => {
		// Layout:
		//   A - B - C   <- stash created on top of B (not C)
		// Branch is unchanged. The stash's parent (B) is still reachable, so the stash should
		// sit immediately above B in the result, not be ordered purely by date.
		const r = createTestRepo();
		try {
			addCommit(r.path, 'b.txt', 'b\n', 'Commit B', { date: '2024-01-02T00:00:00Z' });
			const shaB = getHeadSha(r.path);

			// Create the stash on top of B (parent[0] = B)
			createStash(r.path, 'wip-on-b');

			// Now add C on top of B (after stash, but C has a more recent date than the stash)
			addCommit(r.path, 'c.txt', 'c\n', 'Commit C', { date: '2024-12-31T00:00:00Z' });
			const shaC = getHeadSha(r.path);

			const log = await r.provider.commits.getLog(r.path, 'main', { stashes: true, limit: 50 });
			assert.ok(log, 'Expected a log result');

			// Walk the result map (preserves insertion order) and assert ordering: C → stash → B
			const order = Array.from(log.commits.values(), c => ({ sha: c.sha, isStash: c.refType === 'stash' }));
			const cIdx = order.findIndex(e => e.sha === shaC);
			const bIdx = order.findIndex(e => e.sha === shaB);
			const stashIdx = order.findIndex(e => e.isStash);

			assert.ok(cIdx >= 0 && bIdx >= 0 && stashIdx >= 0, 'C, B, and stash must all be present');
			assert.ok(
				cIdx < stashIdx && stashIdx < bIdx,
				`Stash should sit between C and its parent B (got order: C@${cIdx}, stash@${stashIdx}, B@${bIdx}). ` +
					`Pure date-sorting would have placed C above the stash; parent-matching anchors the stash to B.`,
			);
		} finally {
			r.cleanup();
		}
	});
});
