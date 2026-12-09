import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as sinon from 'sinon';
import { ReferenceUpdateError } from '@gitlens/git/errors.js';
import { fileUri } from '@gitlens/utils/uri.js';
import type { TestRepo } from './helpers.js';
import {
	addCommit,
	addWorktree,
	createBranch,
	createBranchAt,
	createTag,
	createTestRepo,
	createWorktree,
	getHeadSha,
	makeTempDir,
	revParse,
} from './helpers.js';

/** 40 hex chars — well-formed but not an object any test repo here ever writes. */
const unknownSha = 'd34dbeefd34dbeefd34dbeefd34dbeefd34dbeef';

/** The ref's own name when it exists, or an empty string when it doesn't. */
function listRef(repoPath: string, ref: string): string {
	return execFileSync('git', ['for-each-ref', '--format=%(refname)', ref], {
		cwd: repoPath,
		encoding: 'utf-8',
	}).trim();
}

suite('RefsSubProvider', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
		addCommit(repo.path, 'file1.txt', 'content', 'Second commit');
		createBranch(repo.path, 'feature/refs-test');
		createTag(repo.path, 'v1.0.0');
		addCommit(repo.path, 'file2.txt', 'content', 'Third commit');
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('isValidReference validates HEAD', async () => {
		const valid = await repo.provider.refs.isValidReference(repo.path, 'HEAD');
		assert.strictEqual(valid, true);
	});

	test('isValidReference validates a branch name', async () => {
		const valid = await repo.provider.refs.isValidReference(repo.path, 'main');
		assert.strictEqual(valid, true);
	});

	test('isValidReference validates a tag name', async () => {
		const valid = await repo.provider.refs.isValidReference(repo.path, 'v1.0.0');
		assert.strictEqual(valid, true);
	});

	test('isValidReference rejects invalid refs', async () => {
		const valid = await repo.provider.refs.isValidReference(repo.path, 'nonexistent-ref-12345');
		assert.strictEqual(valid, false);
	});

	test('getMergeBase finds common ancestor', async () => {
		const mergeBase = await repo.provider.refs.getMergeBase(repo.path, 'main', 'feature/refs-test');
		assert.ok(mergeBase, 'Should find merge base');
		assert.ok(mergeBase.length >= 7, 'Merge base should be a valid sha');
	});

	test('getMergeBase between HEAD and HEAD~1', async () => {
		const mergeBase = await repo.provider.refs.getMergeBase(repo.path, 'HEAD', 'HEAD~1');
		assert.ok(mergeBase, 'Should find merge base');
		// Merge base of HEAD and HEAD~1 should be HEAD~1
		const head1 = getHeadSha(repo.path).slice(0, 7);
		assert.notStrictEqual(mergeBase.slice(0, 7), head1, 'Merge base should not be HEAD itself');
	});

	test('hasBranchOrTag returns true when branches exist', async () => {
		const has = await repo.provider.refs.hasBranchOrTag(repo.path);
		assert.strictEqual(has, true);
	});

	test('isReachableFromRefs reports whether a branch, remote branch or tag holds a commit', async () => {
		const refs = repo.provider.refs;
		const dangling = execFileSync('git', ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'dangling'], {
			cwd: repo.path,
			encoding: 'utf-8',
		}).trim();

		assert.strictEqual(await refs.isReachableFromRefs(repo.path, getHeadSha(repo.path)), true);
		assert.strictEqual(await refs.isReachableFromRefs(repo.path, dangling), false);
		assert.strictEqual(await refs.isReachableFromRefs(repo.path, unknownSha), undefined);

		execFileSync('git', ['tag', 'reachability-test', dangling], { cwd: repo.path, stdio: 'pipe' });
		try {
			assert.strictEqual(await refs.isReachableFromRefs(repo.path, dangling), true);
		} finally {
			execFileSync('git', ['tag', '-d', 'reachability-test'], { cwd: repo.path, stdio: 'pipe' });
		}
	});

	test('getReference resolves a branch name', async () => {
		const ref = await repo.provider.refs.getReference(repo.path, 'main');
		assert.ok(ref, 'Should resolve main');
		assert.strictEqual(ref.name, 'main');
		assert.strictEqual(ref.refType, 'branch');
	});

	test('getSymbolicReferenceNameOrMissing reports only a ref git confirms is gone as missing', async () => {
		const refs = repo.provider.refs;

		assert.deepStrictEqual(await refs.getSymbolicReferenceNameOrMissing(repo.path, 'feature/refs-test'), {
			name: 'feature/refs-test',
			missing: false,
		});
		assert.deepStrictEqual(await refs.getSymbolicReferenceNameOrMissing(repo.path, 'feature/deleted'), {
			name: undefined,
			missing: true,
		});
		// A SHA exists but has no symbolic name
		assert.deepStrictEqual(await refs.getSymbolicReferenceNameOrMissing(repo.path, getHeadSha(repo.path)), {
			name: undefined,
			missing: false,
		});
	});
});

suite('RefsSubProvider ref updates', () => {
	let repo: TestRepo;
	let c1: string;
	let c2: string;

	setup(() => {
		repo = createTestRepo();
		c1 = getHeadSha(repo.path);
		addCommit(repo.path, 'file1.txt', 'content', 'Second commit');
		c2 = getHeadSha(repo.path);
	});

	teardown(() => {
		repo.cleanup();
	});

	test('CAS update succeeds when expected matches', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c2, { expected: c1 });

		assert.strictEqual(revParse(repo.path, 'refs/kepler/test'), c2);
	});

	test('CAS update rejects conflict when the ref moved', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);

		await assert.rejects(
			repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c2, { expected: c2 }),
			(err: unknown) => ReferenceUpdateError.is(err, 'conflict'),
		);
		assert.strictEqual(
			revParse(repo.path, 'refs/kepler/test'),
			c1,
			'a lost compare-and-swap must not move the ref',
		);
	});

	test("'absent' creates once and conflicts the second time", async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1, { expected: 'absent' });
		assert.strictEqual(revParse(repo.path, 'refs/kepler/test'), c1);

		await assert.rejects(
			repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c2, { expected: 'absent' }),
			(err: unknown) => ReferenceUpdateError.is(err, 'conflict'),
		);
		assert.strictEqual(
			revParse(repo.path, 'refs/kepler/test'),
			c1,
			'the second create-only call must not overwrite',
		);
	});

	test('a plain update with no expected overwrites', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c2);

		assert.strictEqual(revParse(repo.path, 'refs/kepler/test'), c2);
	});

	test('invalidObject for a sha that does not exist in the repo', async () => {
		await assert.rejects(
			repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', unknownSha),
			(err: unknown) => ReferenceUpdateError.is(err, 'invalidObject'),
		);
	});

	test('invalidRef for a malformed ref name', async () => {
		await assert.rejects(
			repo.provider.refs.updateReference(repo.path, 'refs/heads/bad..name', c1),
			(err: unknown) => ReferenceUpdateError.is(err, 'invalidRef'),
		);
	});

	test('deleteReference deletes with a correct expected', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);

		await repo.provider.refs.deleteReference(repo.path, 'refs/kepler/test', { expected: c1 });

		// Asked via `for-each-ref` rather than `rev-parse`: an unresolvable revision is the expected
		// outcome here, and rev-parse would spill its fatal onto the suite's stderr on a passing run.
		assert.strictEqual(listRef(repo.path, 'refs/kepler/test'), '', 'the ref must no longer exist');
	});

	test('deleteReference conflicts on a wrong expected', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);

		await assert.rejects(
			repo.provider.refs.deleteReference(repo.path, 'refs/kepler/test', { expected: c2 }),
			(err: unknown) => ReferenceUpdateError.is(err, 'conflict'),
		);
		assert.strictEqual(
			revParse(repo.path, 'refs/kepler/test'),
			c1,
			'a lost compare-and-swap must not delete the ref',
		);
	});

	test('deleteReference reports notFound for a missing ref with an expected sha', async () => {
		await assert.rejects(
			repo.provider.refs.deleteReference(repo.path, 'refs/kepler/missing', { expected: c1 }),
			(err: unknown) => ReferenceUpdateError.is(err, 'notFound'),
		);
	});

	test('deleteReference with no expected on a missing ref resolves', async () => {
		await repo.provider.refs.deleteReference(repo.path, 'refs/kepler/missing');
	});

	test('deleteReference on a branch removes its config section and GitLens metadata', async () => {
		createBranch(repo.path, 'doomed');
		const config = (key: string) => {
			try {
				return execFileSync('git', ['config', '--get', key], { cwd: repo.path, encoding: 'utf-8' }).trim();
			} catch {
				return undefined;
			}
		};
		execFileSync('git', ['config', 'branch.doomed.remote', 'origin'], { cwd: repo.path, stdio: 'pipe' });
		execFileSync('git', ['config', 'branch.doomed.merge', 'refs/heads/doomed'], { cwd: repo.path, stdio: 'pipe' });
		await repo.provider.config.setGkConfig(repo.path, 'branch.doomed.gk-merge-base', 'main');
		assert.strictEqual(await repo.provider.config.getGkConfig(repo.path, 'branch.doomed.gk-merge-base'), 'main');

		await repo.provider.refs.deleteReference(repo.path, 'refs/heads/doomed', { expected: c2 });

		assert.strictEqual(listRef(repo.path, 'refs/heads/doomed'), '');
		assert.strictEqual(config('branch.doomed.remote'), undefined, 'the upstream must not outlive the branch');
		assert.strictEqual(config('branch.doomed.merge'), undefined);
		assert.strictEqual(
			await repo.provider.config.getGkConfig(repo.path, 'branch.doomed.gk-merge-base'),
			undefined,
			'a later branch reusing the name must not inherit its predecessor’s base',
		);
	});

	test('deleteReference refuses a branch checked out in a worktree, and leaves it in place', async () => {
		createBranch(repo.path, 'in-use');
		const worktreePath = makeTempDir('gitlens-delete-ref-checked-out-');
		addWorktree(repo.path, worktreePath, 'in-use');
		try {
			await assert.rejects(repo.provider.refs.deleteReference(repo.path, 'refs/heads/in-use'), (err: unknown) =>
				ReferenceUpdateError.is(err, 'checkedOut'),
			);
			assert.strictEqual(listRef(repo.path, 'refs/heads/in-use'), 'refs/heads/in-use');

			await assert.rejects(
				repo.provider.refs.deleteReference(repo.path, 'refs/heads/main'),
				(err: unknown) => ReferenceUpdateError.is(err, 'checkedOut'),
				'the main worktree’s own branch is checked out too',
			);
		} finally {
			execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repo.path, stdio: 'pipe' });
			rmSync(worktreePath, { recursive: true, force: true });
		}
	});

	test('a cancelled update or delete rejects as CancellationError, not ReferenceUpdateError', async () => {
		await repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c1);
		const aborted = AbortSignal.abort();

		// Pinned by name because that is how a consumer outside this package tells a cancellation from a
		// refused compare-and-swap, and only the latter is an answer about the ref.
		const isCancellation = (err: unknown) => err instanceof Error && err.name === 'CancellationError';
		await assert.rejects(
			repo.provider.refs.updateReference(repo.path, 'refs/kepler/test', c2, { expected: c1 }, aborted),
			isCancellation,
		);
		await assert.rejects(
			repo.provider.refs.deleteReference(repo.path, 'refs/kepler/test', { expected: c1 }, aborted),
			isCancellation,
		);
		assert.strictEqual(revParse(repo.path, 'refs/kepler/test'), c1);
	});

	test('hooks fire per namespace', async () => {
		const onReset = sinon.spy();
		const onChanged = sinon.spy();
		const hookedRepo = createTestRepo({
			hooks: { cache: { onReset: onReset }, repository: { onChanged: onChanged } },
		});
		try {
			const sha = getHeadSha(hookedRepo.path);

			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/heads/hook-test', sha);
			assert.ok(onChanged.calledWith(hookedRepo.path, ['heads']));
			assert.ok(onReset.calledWith(hookedRepo.path, 'branches'));
			onChanged.resetHistory();
			onReset.resetHistory();

			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/tags/hook-test', sha);
			assert.ok(onChanged.calledWith(hookedRepo.path, ['tags']));
			assert.ok(onReset.calledWith(hookedRepo.path, 'tags'));
			onChanged.resetHistory();
			onReset.resetHistory();

			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/kepler/hook-test', sha);
			assert.ok(onChanged.notCalled, 'a ref outside heads/tags/remotes announces nothing');
			assert.ok(onReset.notCalled);
		} finally {
			hookedRepo.cleanup();
		}
	});

	test('hooks fire on delete too', async () => {
		const onReset = sinon.spy();
		const onChanged = sinon.spy();
		const hookedRepo = createTestRepo({
			hooks: { cache: { onReset: onReset }, repository: { onChanged: onChanged } },
		});
		try {
			const sha = getHeadSha(hookedRepo.path);
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/heads/hook-delete', sha);
			onChanged.resetHistory();
			onReset.resetHistory();

			await hookedRepo.provider.refs.deleteReference(hookedRepo.path, 'refs/heads/hook-delete', {
				expected: sha,
			});

			assert.ok(onChanged.calledWith(hookedRepo.path, ['config', 'heads']));
			assert.ok(onReset.calledWith(hookedRepo.path, 'branches'));
		} finally {
			hookedRepo.cleanup();
		}
	});

	test('a write names the ref it moved, and HEAD none', async () => {
		const onChanged = sinon.spy();
		const hookedRepo = createTestRepo({ hooks: { repository: { onChanged: onChanged } } });
		try {
			const sha = getHeadSha(hookedRepo.path);

			for (const [ref, changes] of [
				['refs/heads/named', ['heads']],
				['refs/tags/named', ['tags']],
				['refs/remotes/origin/named', ['remotes']],
				['refs/stash', ['stash']],
			] as const) {
				onChanged.resetHistory();
				await hookedRepo.provider.refs.updateReference(hookedRepo.path, ref, sha);
				assert.deepStrictEqual(onChanged.args, [[hookedRepo.path, changes, [ref]]], ref);
			}

			onChanged.resetHistory();
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'HEAD', sha);
			assert.deepStrictEqual(onChanged.args, [[hookedRepo.path, ['head', 'heads']]]);

			execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/named'], {
				cwd: hookedRepo.path,
				stdio: 'pipe',
			});
			onChanged.resetHistory();
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/remotes/origin/HEAD', sha);
			assert.deepStrictEqual(
				onChanged.args,
				[[hookedRepo.path, ['remotes']]],
				'a symbolic ref moves the ref it points to, so it is not the one named',
			);
		} finally {
			hookedRepo.cleanup();
		}
	});

	test("a delete names the ref, and a branch's confines its config change to the branch's section", async () => {
		const onChanged = sinon.spy();
		const hookedRepo = createTestRepo({ hooks: { repository: { onChanged: onChanged } } });
		try {
			const sha = getHeadSha(hookedRepo.path);
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/heads/doomed', sha);
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/tags/doomed', sha);
			onChanged.resetHistory();

			await hookedRepo.provider.refs.deleteReference(hookedRepo.path, 'refs/heads/doomed');
			await hookedRepo.provider.refs.deleteReference(hookedRepo.path, 'refs/tags/doomed');

			assert.deepStrictEqual(onChanged.args, [
				[hookedRepo.path, ['config', 'heads'], ['refs/heads/doomed'], { configConfinedToRefs: true }],
				[hookedRepo.path, ['tags'], ['refs/tags/doomed']],
			]);
		} finally {
			hookedRepo.cleanup();
		}
	});

	test('no hooks fire when the update failed', async () => {
		const onReset = sinon.spy();
		const onChanged = sinon.spy();
		const hookedRepo = createTestRepo({
			hooks: { cache: { onReset: onReset }, repository: { onChanged: onChanged } },
		});
		try {
			const sha = getHeadSha(hookedRepo.path);
			await hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/heads/hook-fail', sha);
			onChanged.resetHistory();
			onReset.resetHistory();

			await assert.rejects(
				hookedRepo.provider.refs.updateReference(hookedRepo.path, 'refs/heads/hook-fail', sha, {
					expected: unknownSha,
				}),
				(err: unknown) => ReferenceUpdateError.is(err, 'conflict'),
			);

			assert.strictEqual(onChanged.called, false, 'a rejected compare-and-swap must announce nothing');
			assert.strictEqual(onReset.called, false);
		} finally {
			hookedRepo.cleanup();
		}
	});
});

suite('RefsSubProvider.validateReference — force bypasses the cache', () => {
	let repo: TestRepo;

	setup(() => {
		repo = createTestRepo();
	});

	teardown(() => {
		repo.cleanup();
	});

	test('an unforced read stays stale after an external move; force sees the new sha and stores it', async () => {
		const oldSha = getHeadSha(repo.path);

		const warmed = await repo.provider.refs.validateReference(repo.path, 'main');
		assert.strictEqual(warmed, oldSha);

		// Moves `main` outside the provider — GitLens's cache-invalidation hooks never fire.
		addCommit(repo.path, 'file1.txt', 'content', 'Second commit');
		const newSha = getHeadSha(repo.path);
		assert.notStrictEqual(newSha, oldSha);

		const stale = await repo.provider.refs.validateReference(repo.path, 'main');
		assert.strictEqual(stale, oldSha, 'an unforced read must still answer from the cache');

		const forced = await repo.provider.refs.validateReference(repo.path, 'main', { force: true });
		assert.strictEqual(forced, newSha, 'a forced read must see the external move');

		const afterForce = await repo.provider.refs.validateReference(repo.path, 'main');
		assert.strictEqual(afterForce, newSha, 'the forced answer must be stored for later unforced reads');
	});

	test('a forced read never joins an unforced read that started before it', async () => {
		// Started but deliberately not awaited — its underlying `git rev-parse` may or may not have
		// spawned yet by the time the ref moves below.
		const unawaited = repo.provider.refs.validateReference(repo.path, 'main');

		addCommit(repo.path, 'file2.txt', 'content', 'Move while the unforced read is in flight');
		const newSha = getHeadSha(repo.path);

		const forced = await repo.provider.refs.validateReference(repo.path, 'main', { force: true });
		assert.strictEqual(forced, newSha, 'the forced read must see the move regardless of the unawaited read');

		await unawaited.catch(() => {});
	});
});

suite('RefsSubProvider.getReference — force bypasses the branch cache', () => {
	let repo: TestRepo;

	setup(() => {
		repo = createTestRepo();
	});

	teardown(() => {
		repo.cleanup();
	});

	test('force refreshes the resolved branch and stores it for later unforced reads', async () => {
		createBranch(repo.path, 'getref-target');
		const oldSha = getHeadSha(repo.path);

		const warmedRef = await repo.provider.refs.getReference(repo.path, 'getref-target');
		assert.ok(warmedRef, 'should resolve the branch');
		assert.strictEqual(warmedRef.refType, 'branch');
		const warmedBranch = await repo.provider.branches.getBranch(repo.path, 'getref-target');
		assert.strictEqual(warmedBranch?.sha, oldSha);

		addCommit(repo.path, 'file3.txt', 'content', 'Move target commit');
		const newSha = getHeadSha(repo.path);
		// Moves the (non-current) branch's ref outside the provider.
		execFileSync('git', ['update-ref', 'refs/heads/getref-target', newSha], { cwd: repo.path, stdio: 'pipe' });

		const staleBranch = await repo.provider.branches.getBranch(repo.path, 'getref-target');
		assert.strictEqual(staleBranch?.sha, oldSha, 'an unforced branch read must still answer from the cache');

		const forcedRef = await repo.provider.refs.getReference(repo.path, 'getref-target', { force: true });
		assert.ok(forcedRef, 'should still resolve the branch');
		assert.strictEqual(forcedRef.refType, 'branch');
		assert.strictEqual(forcedRef.name, 'getref-target');

		const freshBranch = await repo.provider.branches.getBranch(repo.path, 'getref-target');
		assert.strictEqual(
			freshBranch?.sha,
			newSha,
			'getReference({ force: true }) must refresh and store the branch it resolves',
		);
	});
});

suite('RefsSubProvider.getRefs — a forced refresh that finds a ref moved drops the counts keyed by ref names', () => {
	let repo: TestRepo;
	let worktree: { path: string; cleanup: () => void } | undefined;

	setup(() => {
		repo = createTestRepo();
	});

	teardown(() => {
		worktree?.cleanup();
		worktree = undefined;
		repo.cleanup();
	});

	test("a count cached before a forced refresh isn't served after it, in any checkout of the repository", async () => {
		createBranch(repo.path, 'count-base');
		createBranch(repo.path, 'linked');
		addCommit(repo.path, 'file1.txt', 'content', 'Past the base');
		worktree = createWorktree(repo.path, 'linked');
		for (const path of [repo.path, worktree.path]) {
			repo.provider.cache.registerRepoPath(fileUri(path), await repo.provider.config.getGitDir(path));
		}

		const { commits } = repo.provider;
		assert.deepStrictEqual(await commits.getLeftRightCommitCount(repo.path, 'count-base...HEAD'), {
			left: 0,
			right: 1,
		});
		assert.deepStrictEqual(await commits.getLeftRightCommitCount(worktree.path, 'count-base...HEAD'), {
			left: 0,
			right: 0,
		});

		// The refs as the forced refresh will find them changed from
		await repo.provider.refs.getRefs(repo.path);

		// Moves the base outside the provider — GitLens's cache-invalidation hooks never fire.
		execFileSync('git', ['update-ref', 'refs/heads/count-base', getHeadSha(repo.path)], {
			cwd: repo.path,
			stdio: 'pipe',
		});
		assert.deepStrictEqual(
			await commits.getLeftRightCommitCount(repo.path, 'count-base...HEAD'),
			{ left: 0, right: 1 },
			'an unforced count must still answer from the cache',
		);

		await repo.provider.refs.getRefs(repo.path, undefined, { force: true });

		assert.deepStrictEqual(await commits.getLeftRightCommitCount(repo.path, 'count-base...HEAD'), {
			left: 0,
			right: 0,
		});
		assert.deepStrictEqual(
			await commits.getLeftRightCommitCount(worktree.path, 'count-base...HEAD'),
			{ left: 1, right: 0 },
			"a sibling checkout's count must not outlive the refresh either",
		);
	});

	test('a forced refresh that finds no ref moved keeps the counts', async () => {
		createBranch(repo.path, 'count-base');
		addCommit(repo.path, 'file1.txt', 'content', 'Past the base');
		repo.provider.cache.registerRepoPath(fileUri(repo.path), await repo.provider.config.getGitDir(repo.path));

		const { commits } = repo.provider;
		assert.deepStrictEqual(await commits.getLeftRightCommitCount(repo.path, 'count-base...HEAD'), {
			left: 0,
			right: 1,
		});
		await repo.provider.refs.getRefs(repo.path);

		await repo.provider.refs.getRefs(repo.path, undefined, { force: true });

		// Moved only now, outside the provider: a count still answered from before shows the refresh kept it
		execFileSync('git', ['update-ref', 'refs/heads/count-base', getHeadSha(repo.path)], {
			cwd: repo.path,
			stdio: 'pipe',
		});
		assert.deepStrictEqual(await commits.getLeftRightCommitCount(repo.path, 'count-base...HEAD'), {
			left: 0,
			right: 1,
		});
	});
});

suite('RefsSubProvider.getReflogEntries', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('a branch created from an explicit start-point has exactly one matching reflog entry', async () => {
		const sha = getHeadSha(repo.path);
		createBranchAt(repo.path, 'feature', 'main');

		const entries = await repo.provider.refs.getReflogEntries(repo.path, 'feature', {
			grep: 'branch: Created from .*',
		});

		assert.strictEqual(entries.length, 1);
		assert.strictEqual(entries[0].message, 'branch: Created from main');
		assert.strictEqual(entries[0].sha, sha);
	});

	test('a grep matching nothing returns []', async () => {
		const entries = await repo.provider.refs.getReflogEntries(repo.path, 'feature', {
			grep: 'this pattern matches nothing',
		});

		assert.deepStrictEqual(entries, []);
	});

	test('a nonexistent ref rejects', async () => {
		await assert.rejects(repo.provider.refs.getReflogEntries(repo.path, 'no-such-branch'));
	});

	test('a branch literally named delete reads its own reflog, not `git reflog delete`', async () => {
		createBranchAt(repo.path, 'delete', 'main');

		const entries = await repo.provider.refs.getReflogEntries(repo.path, 'delete');

		assert.ok(entries.length > 0, "should read 'delete' branch's own reflog, not run the delete subcommand");
	});

	test('a branch named like a tracked file reads its reflog rather than failing as ambiguous', async () => {
		createBranchAt(repo.path, 'README.md', 'main');

		const entries = await repo.provider.refs.getReflogEntries(repo.path, 'README.md', {
			grep: 'branch: Created from .*',
		});

		assert.strictEqual(entries.length, 1);
	});
});
