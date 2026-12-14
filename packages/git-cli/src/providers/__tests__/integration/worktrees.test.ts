import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as sinon from 'sinon';
import type { CachedGitTypes } from '@gitlens/git/cache.js';
import { WorktreeDeleteError } from '@gitlens/git/errors.js';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import type { GitRunOptions } from '@gitlens/git/run.types.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { fileUri } from '@gitlens/utils/uri.js';
import { GitError } from '../../../exec/git.js';
import type { TestRepo } from './helpers.js';
import { addWorktree, createBranch, createTestRepo, makeTempDir } from './helpers.js';

suite('WorktreesSubProvider', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('getWorktrees returns at least the main worktree', async () => {
		const worktrees = await repo.provider.worktrees?.getWorktrees(repo.path);
		assert.ok(worktrees, 'Worktrees should not be undefined');
		assert.ok(worktrees.length >= 1, 'Should have at least 1 worktree (main)');
	});

	test('default worktree points to repo path', async () => {
		const worktrees = await repo.provider.worktrees?.getWorktrees(repo.path);
		assert.ok(worktrees, 'Worktrees should not be undefined');

		const main = worktrees.find(w => w.isDefault);
		assert.ok(main, 'Should have a default worktree');
		assert.ok(
			main.path.includes(repo.path) || repo.path.includes(main.path),
			`Default worktree path "${main.path}" should relate to repo path "${repo.path}"`,
		);
	});
});

suite('WorktreesSubProvider mutations', () => {
	let repo: TestRepo;
	let cacheResets: { repoPath: string; types: CachedGitTypes[] }[];
	let repoChanges: { repoPath: string; changes: RepositoryChange[] }[];

	suiteSetup(() => {
		cacheResets = [];
		repoChanges = [];
		repo = createTestRepo({
			hooks: {
				cache: { onReset: (repoPath, ...types) => cacheResets.push({ repoPath: repoPath, types: types }) },
				repository: {
					onChanged: (repoPath, changes) => repoChanges.push({ repoPath: repoPath, changes: changes }),
				},
			},
		});
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	setup(() => {
		cacheResets.length = 0;
		repoChanges.length = 0;
	});

	function porcelainWorktreeCount(): number {
		const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
		return out.split('\n').filter(l => l.startsWith('worktree ')).length;
	}

	test('pruneWorktrees removes the admin entry of a worktree whose directory was deleted out from under git', async () => {
		const before = porcelainWorktreeCount();

		createBranch(repo.path, 'prune-target');
		const worktreePath = makeTempDir('gitlens-worktree-prune-');
		addWorktree(repo.path, worktreePath, 'prune-target');
		assert.strictEqual(porcelainWorktreeCount(), before + 1, 'the new worktree should be listed');

		rmSync(worktreePath, { recursive: true, force: true });
		// Git still carries the admin entry for a directory that was deleted out from under it.
		assert.strictEqual(
			porcelainWorktreeCount(),
			before + 1,
			'the admin entry should survive the directory going missing',
		);

		await repo.provider.worktrees.pruneWorktrees(repo.path);

		assert.strictEqual(porcelainWorktreeCount(), before, 'the pruned worktree admin entry should be gone');
		// A prune deletes the entry's HEAD, so it evicts in full and announces the HEAD its watchers report
		assert.deepStrictEqual(cacheResets, [{ repoPath: repo.path, types: ['worktrees'] }]);
		assert.ok(
			repoChanges.some(c => c.changes.includes('worktrees') && c.changes.includes('worktreeHead')),
			'onChanged should fire for worktrees and worktreeHead',
		);
	});

	test('pruneWorktrees unregisters the cache entry for a worktree it removes', async () => {
		createBranch(repo.path, 'prune-unregister-target');
		const worktreePath = makeTempDir('gitlens-worktree-prune-unregister-');
		addWorktree(repo.path, worktreePath, 'prune-unregister-target');

		// Register the worktree's path the way the host does for an opened repo.
		const gitDir = await repo.provider.config.getGitDir(worktreePath);
		repo.provider.cache.registerRepoPath(fileUri(worktreePath), gitDir);

		const normalizedPath = normalizePath(worktreePath);
		assert.strictEqual(
			repo.provider.cache.isRegistered(normalizedPath),
			true,
			'the worktree should be registered before pruning',
		);

		rmSync(worktreePath, { recursive: true, force: true });
		await repo.provider.worktrees.pruneWorktrees(repo.path);

		assert.strictEqual(
			repo.provider.cache.isRegistered(normalizedPath),
			false,
			'pruning should unregister the cache entry for the worktree it removed',
		);
	});

	test('lockWorktree records a reason and unlockWorktree clears it', async () => {
		createBranch(repo.path, 'lock-target');
		const worktreePath = makeTempDir('gitlens-worktree-lock-');
		addWorktree(repo.path, worktreePath, 'lock-target');

		try {
			await repo.provider.worktrees.lockWorktree(repo.path, worktreePath, { reason: 'testing lock' });
			assert.deepStrictEqual(
				cacheResets,
				[{ repoPath: repo.path, types: ['worktreeList'] }],
				'a lock resets only the worktree list',
			);
			assert.deepStrictEqual(
				repoChanges.filter(c => c.repoPath === repo.path).map(c => c.changes),
				[['worktrees']],
				'onChanged should fire for worktrees alone on lock',
			);

			// The provider's own `onReset` handling evicted the list, so the re-read sees the lock
			let worktrees = await repo.provider.worktrees.getWorktrees(repo.path);
			const locked = worktrees.find(w => w.branch?.name === 'lock-target');
			assert.ok(locked, 'the locked worktree should be listed');
			assert.strictEqual(locked.locked, 'testing lock');

			cacheResets.length = 0;
			repoChanges.length = 0;

			await repo.provider.worktrees.unlockWorktree(repo.path, worktreePath);
			assert.deepStrictEqual(
				cacheResets,
				[{ repoPath: repo.path, types: ['worktreeList'] }],
				'an unlock resets only the worktree list',
			);

			worktrees = await repo.provider.worktrees.getWorktrees(repo.path);
			const unlocked = worktrees.find(w => w.branch?.name === 'lock-target');
			assert.ok(unlocked, 'the worktree should still be listed');
			assert.strictEqual(unlocked.locked, false);
		} finally {
			execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repo.path, stdio: 'pipe' });
			rmSync(worktreePath, { recursive: true, force: true });
		}
	});

	test("locking and unlocking a worktree keeps a sibling worktree's cached git results", async () => {
		createBranch(repo.path, 'lock-sibling');
		const worktreePath = makeTempDir('gitlens-worktree-lock-sibling-');
		addWorktree(repo.path, worktreePath, 'lock-sibling');
		const gitDir = await repo.provider.config.getGitDir(worktreePath);
		repo.provider.cache.registerRepoPath(fileUri(worktreePath), gitDir);

		const readHead = () =>
			repo.provider.git.run(
				{ cwd: worktreePath, caching: { cache: repo.provider.cache.gitResults } },
				'rev-parse',
				'HEAD',
			);
		// Below the result cache: what actually runs git
		const spy = sinon.spy(repo.provider.git as unknown as { runCore: (...args: unknown[]) => unknown }, 'runCore');
		const spawns = () => spy.getCalls().filter(c => c.args[2] === 'git rev-parse HEAD').length;
		try {
			await readHead();
			assert.strictEqual(spawns(), 1, 'the first read spawns git');

			await repo.provider.worktrees.lockWorktree(repo.path, worktreePath, { reason: 'task' });
			await repo.provider.worktrees.unlockWorktree(repo.path, worktreePath);
			await readHead();
			assert.strictEqual(spawns(), 1, "the sibling's read is still served from the cache");

			// What a sibling's HEAD moving still costs, so the read above would have noticed an eviction
			repo.provider.cache.clearCaches(repo.path, 'worktrees');
			await readHead();
			assert.strictEqual(spawns(), 2, "a 'worktrees' reset evicts the sibling's read");
		} finally {
			spy.restore();
			repo.provider.cache.unregisterRepoPath(normalizePath(worktreePath));
			execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repo.path, stdio: 'pipe' });
			rmSync(worktreePath, { recursive: true, force: true });
		}
	});

	test('a forced getWorktrees sees a worktree created outside the provider, and matches its new branch', async () => {
		assert.ok(repo.provider.worktrees);
		await repo.provider.worktrees.getWorktrees(repo.path);
		await repo.provider.branches.getBranches(repo.path);

		const worktreePath = makeTempDir('gitlens-worktree-fresh-');
		const spy = sinon.spy(repo.provider.git, 'run');
		try {
			execFileSync('git', ['worktree', 'add', '-b', 'fresh-branch', worktreePath], {
				cwd: repo.path,
				stdio: 'pipe',
			});

			const worktrees = await repo.provider.worktrees.getWorktrees(repo.path, { force: true });
			const created = worktrees.find(w => normalizePath(w.path) === normalizePath(worktreePath));
			assert.ok(created, 'the new worktree should be listed');
			assert.strictEqual(created.branchName, 'fresh-branch');
			assert.strictEqual(created.branch?.name, 'fresh-branch', 'the stale branch list should be refreshed');
			assert.ok(
				spy.getCalls().some(c => c.args.includes('worktree') && c.args.includes('list')),
				'a `worktree list` should have run',
			);

			spy.resetHistory();
			await repo.provider.branches.getBranches(repo.path);
			assert.ok(
				!spy.getCalls().some(c => c.args.includes('for-each-ref')),
				'the refreshed branch list should be served from cache',
			);
		} finally {
			spy.restore();
			execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repo.path, stdio: 'pipe' });
			rmSync(worktreePath, { recursive: true, force: true });
		}
	});

	test('a forced getWorktrees sees the main checkout detach from a branch the cached list still places there', async function () {
		const own = createTestRepo();
		const linkedPath = makeTempDir('gitlens-worktree-linked-');
		try {
			createBranch(own.path, 'linked-branch');
			addWorktree(own.path, linkedPath, 'linked-branch');
			assert.ok(own.provider.worktrees);

			const before = await own.provider.branches.getBranches(own.path);
			if (before.values.find(b => b.name === 'main')?.worktree == null) {
				// git < 2.23 lists no `%(worktreepath)`
				this.skip();
			}

			// Outside core: the branch list misses it, as after a missed watcher event, while the current branch is seen
			execFileSync('git', ['checkout', '--detach'], { cwd: own.path, stdio: 'pipe' });
			own.provider.cache.evictCaches(own.path, 'branch');

			const spy = sinon.spy(own.provider.git, 'run');
			try {
				await own.provider.worktrees.getWorktrees(own.path, { force: true });
				assert.ok(
					spy.getCalls().some(c => c.args.includes('for-each-ref')),
					'the stale branch list should be read again',
				);
			} finally {
				spy.restore();
			}

			const { values } = await own.provider.branches.getBranches(own.path);
			assert.notDeepStrictEqual(
				values.find(b => b.name === 'main')?.worktree,
				{ path: own.path, isDefault: true },
				'main should no longer be placed at the main checkout',
			);
		} finally {
			execFileSync('git', ['worktree', 'remove', '--force', linkedPath], { cwd: own.path, stdio: 'pipe' });
			rmSync(linkedPath, { recursive: true, force: true });
			own.cleanup();
		}
	});

	test('a forced getWorktrees of an unchanged repository re-reads only the worktree list', async () => {
		assert.ok(repo.provider.worktrees);
		createBranch(repo.path, 'steady-branch');
		const branchPath = makeTempDir('gitlens-worktree-steady-');
		const detachedPath = makeTempDir('gitlens-worktree-detached-');
		let spy: sinon.SinonSpy | undefined;
		try {
			addWorktree(repo.path, branchPath, 'steady-branch');
			execFileSync('git', ['worktree', 'add', '--detach', detachedPath], { cwd: repo.path, stdio: 'pipe' });

			// Settles whatever earlier tests left stale, so what follows reads a repository that hasn't changed
			await repo.provider.worktrees.getWorktrees(repo.path, { force: true });
			await repo.provider.branches.getBranches(repo.path);

			spy = sinon.spy(repo.provider.git, 'run');
			const worktrees = await repo.provider.worktrees.getWorktrees(repo.path, { force: true });

			assert.strictEqual(
				worktrees.find(w => normalizePath(w.path) === normalizePath(branchPath))?.branch?.name,
				'steady-branch',
			);
			assert.strictEqual(
				worktrees.find(w => normalizePath(w.path) === normalizePath(detachedPath))?.type,
				'detached',
			);
			const calls = spy.getCalls();
			assert.strictEqual(
				calls.filter(c => c.args.includes('worktree') && c.args.includes('list')).length,
				1,
				'exactly one `worktree list` should run',
			);
			assert.ok(
				!calls.some(c => c.args.includes('for-each-ref')),
				'an unchanged repository should not re-read its branches',
			);
		} finally {
			spy?.restore();
			for (const path of [branchPath, detachedPath]) {
				try {
					execFileSync('git', ['worktree', 'remove', '--force', path], { cwd: repo.path, stdio: 'pipe' });
				} catch {}
				try {
					rmSync(path, { recursive: true, force: true });
				} catch {}
			}
		}
	});

	test('deleteWorktree accepts run options', async () => {
		createBranch(repo.path, 'delete-target');
		const worktreePath = makeTempDir('gitlens-worktree-delete-');
		addWorktree(repo.path, worktreePath, 'delete-target');

		await repo.provider.worktrees.deleteWorktree(repo.path, worktreePath, undefined, { timeout: 0 });

		const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
		assert.ok(!out.includes(worktreePath), 'the deleted worktree should no longer be listed');
	});

	test('deleteWorktree removes only the record of a missing worktree it names, without force', async () => {
		const parent = makeTempDir('gitlens-worktree-orphans-');
		const selected = join(parent, 'selected');
		const other = join(parent, 'other');
		try {
			createBranch(repo.path, 'orphan-selected-target');
			addWorktree(repo.path, selected, 'orphan-selected-target');
			execFileSync('git', ['worktree', 'add', '--detach', other], { cwd: repo.path, stdio: 'pipe' });
			execFileSync('git', ['commit', '--allow-empty', '-m', 'only in the other worktree'], {
				cwd: other,
				stdio: 'pipe',
			});
			rmSync(selected, { recursive: true, force: true });
			rmSync(other, { recursive: true, force: true });

			const prunable = (await repo.provider.worktrees.getWorktrees(repo.path, { force: true })).filter(
				w => w.prunable,
			);
			assert.strictEqual(prunable.length, 2, 'both records should be listed as prunable');

			await repo.provider.worktrees.deleteWorktree(repo.path, selected);

			const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
			assert.ok(!out.includes('branch refs/heads/orphan-selected-target'), 'the named record should be gone');
			assert.ok(/^detached$/m.test(out), 'the other missing worktree should keep its record');
		} finally {
			execFileSync('git', ['worktree', 'prune'], { cwd: repo.path, stdio: 'pipe' });
			rmSync(parent, { recursive: true, force: true });
		}
	});

	test('deleteWorktree refuses the record of a missing worktree that is locked', async () => {
		const parent = makeTempDir('gitlens-worktree-locked-orphan-');
		const path = join(parent, 'locked');
		try {
			createBranch(repo.path, 'orphan-locked-target');
			addWorktree(repo.path, path, 'orphan-locked-target');
			execFileSync('git', ['worktree', 'lock', path], { cwd: repo.path, stdio: 'pipe' });
			rmSync(path, { recursive: true, force: true });

			await assert.rejects(repo.provider.worktrees.deleteWorktree(repo.path, path), (err: unknown) =>
				WorktreeDeleteError.is(err, 'locked'),
			);

			const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
			assert.ok(out.includes('branch refs/heads/orphan-locked-target'), 'the locked record should remain');
		} finally {
			execFileSync('git', ['worktree', 'unlock', path], { cwd: repo.path, stdio: 'pipe' });
			execFileSync('git', ['worktree', 'prune'], { cwd: repo.path, stdio: 'pipe' });
			rmSync(parent, { recursive: true, force: true });
		}
	});

	test('deleteWorktree reports a notAWorktree error for a record whose folder exists without a .git file', async () => {
		const parent = makeTempDir('gitlens-worktree-no-gitfile-');
		const path = join(parent, 'folder');
		try {
			createBranch(repo.path, 'orphan-no-gitfile-target');
			addWorktree(repo.path, path, 'orphan-no-gitfile-target');
			rmSync(join(path, '.git'), { force: true });

			await assert.rejects(repo.provider.worktrees.deleteWorktree(repo.path, path), (err: unknown) =>
				WorktreeDeleteError.is(err, 'notAWorktree'),
			);

			const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
			assert.ok(out.includes('branch refs/heads/orphan-no-gitfile-target'), 'the record should remain');
		} finally {
			execFileSync('git', ['worktree', 'prune'], { cwd: repo.path, stdio: 'pipe' });
			rmSync(parent, { recursive: true, force: true });
		}
	});

	test('deleteWorktree with noRemoveFallback leaves a folder git could not empty, and only then', async () => {
		const parent = makeTempDir('gitlens-worktree-not-empty-');
		const kept = join(parent, 'kept');
		const removed = join(parent, 'removed');
		const real = repo.provider.git.run.bind(repo.provider.git);
		const stub = sinon
			.stub(repo.provider.git, 'run')
			.callsFake(async (options: GitRunOptions, ...args: readonly (string | undefined)[]) => {
				if (args[0] !== 'worktree' || args[1] !== 'remove') return real(options, ...args);

				throw new GitError(new Error(`error: failed to delete '${args.at(-1)}': Directory not empty`));
			});
		try {
			createBranch(repo.path, 'not-empty-kept-target');
			createBranch(repo.path, 'not-empty-removed-target');
			addWorktree(repo.path, kept, 'not-empty-kept-target');
			addWorktree(repo.path, removed, 'not-empty-removed-target');
			writeFileSync(join(kept, 'new.log'), 'written after the check');
			writeFileSync(join(removed, 'new.log'), 'written after the check');

			await assert.rejects(
				repo.provider.worktrees.deleteWorktree(repo.path, kept, { noRemoveFallback: true }),
				(err: unknown) => WorktreeDeleteError.is(err, 'directoryNotEmpty'),
			);
			assert.ok(existsSync(join(kept, 'new.log')), 'the leftover file must not be force-removed');

			await repo.provider.worktrees.deleteWorktree(repo.path, removed);
			assert.ok(!existsSync(removed), 'without the option the folder is removed by hand');
		} finally {
			stub.restore();
			rmSync(parent, { recursive: true, force: true });
			execFileSync('git', ['worktree', 'prune'], { cwd: repo.path, stdio: 'pipe' });
		}
	});

	test('a cancelled createWorktree rejects as CancellationError, not WorktreeCreateError', async () => {
		createBranch(repo.path, 'create-cancelled-target');
		const parent = makeTempDir('gitlens-worktree-create-cancelled-');
		const isCancellation = (err: unknown) => err instanceof Error && err.name === 'CancellationError';

		try {
			const runOptions = { cancellation: AbortSignal.abort() };
			await assert.rejects(
				repo.provider.worktrees.createWorktree(
					repo.path,
					join(parent, 'direct'),
					{ commitish: 'create-cancelled-target' },
					runOptions,
				),
				isCancellation,
			);
			await assert.rejects(
				repo.provider.worktrees.createWorktreeWithResult(
					repo.path,
					join(parent, 'with-result'),
					{ commitish: 'create-cancelled-target' },
					runOptions,
				),
				isCancellation,
			);

			const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, encoding: 'utf8' });
			assert.ok(
				!out.includes('branch refs/heads/create-cancelled-target'),
				'a cancelled checkout must not add the worktree',
			);
		} finally {
			rmSync(parent, { recursive: true, force: true });
		}
	});

	test('a cancelled deleteWorktree rejects as CancellationError, not WorktreeDeleteError', async () => {
		createBranch(repo.path, 'delete-cancelled-target');
		const worktreePath = makeTempDir('gitlens-worktree-delete-cancelled-');
		addWorktree(repo.path, worktreePath, 'delete-cancelled-target');

		try {
			await assert.rejects(
				repo.provider.worktrees.deleteWorktree(repo.path, worktreePath, undefined, {
					cancellation: AbortSignal.abort(),
				}),
				(err: unknown) => err instanceof Error && err.name === 'CancellationError',
			);

			const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
				cwd: repo.path,
				encoding: 'utf8',
			});
			// Matched by branch, not path — git may record the realpath of a symlinked temp dir.
			assert.ok(
				out.includes('branch refs/heads/delete-cancelled-target'),
				'a cancelled removal must leave the worktree in place',
			);
		} finally {
			execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repo.path, stdio: 'pipe' });
			rmSync(worktreePath, { recursive: true, force: true });
		}
	});
});
