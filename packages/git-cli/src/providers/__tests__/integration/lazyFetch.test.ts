import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { LazyFetchRefusedError } from '@gitlens/git/errors.js';
import { compare, fromString } from '@gitlens/utils/version.js';
import { GitError } from '../../../exec/git.js';
import {
	addCommit,
	addEmptyCommits,
	checkout,
	cloneTestRepo,
	createBranch,
	createProvider,
	createTestRepo,
	getHeadSha,
} from './helpers.js';
import type { TestRepo } from './helpers.js';

function missingObjects(repoPath: string): number {
	const out = execFileSync('git', ['rev-list', '--objects', '--all', '--missing=print'], {
		cwd: repoPath,
		encoding: 'utf8',
		env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
	});
	return out.split('\n').filter(l => l.startsWith('?')).length;
}

function hasObject(repoPath: string, oid: string): boolean {
	try {
		execFileSync('git', ['cat-file', '-e', oid], {
			cwd: repoPath,
			stdio: 'pipe',
			env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
		});
		return true;
	} catch {
		return false;
	}
}

suite('lazyFetch: false in a partial clone', () => {
	let source: TestRepo;
	let partial: TestRepo;
	let shas: string[];

	suiteSetup(async function () {
		if (compare(fromString(await createProvider().git.version()), fromString('2.45')) === -1) {
			this.skip();
		}
	});

	setup(() => {
		source = createTestRepo();
		shas = [];
		for (let i = 1; i <= 3; i++) {
			addCommit(
				source.path,
				'f.txt',
				`${Array.from({ length: i }, (_, n) => `line ${n}`).join('\n')}\n`,
				`c${i}`,
			);
			shas.push(getHeadSha(source.path));
		}
		partial = cloneTestRepo(source.path, { filter: 'blob:none' });
	});

	teardown(() => {
		source.cleanup();
		partial.cleanup();
	});

	test('getDiffStatus reads nothing it would have to download, and downloads without the option', async () => {
		const before = missingObjects(partial.path);
		assert.ok(before > 0, 'the clone should be missing blobs');

		const files = await partial.provider.diff.getDiffStatus(partial.path, shas[0], shas[2], { lazyFetch: false });
		assert.strictEqual(files, undefined);
		assert.strictEqual(missingObjects(partial.path), before);

		await assert.rejects(
			partial.provider.diff.getDiffStatus(partial.path, shas[0], shas[2], { lazyFetch: false, errors: 'throw' }),
		);
		assert.strictEqual(missingObjects(partial.path), before);

		const fetched = await partial.provider.diff.getDiffStatus(partial.path, shas[0], shas[2]);
		assert.strictEqual(fetched?.length, 1);
		assert.ok(missingObjects(partial.path) < before);
	});

	test('getChangedFilesCount reads nothing it would have to download', async () => {
		const before = missingObjects(partial.path);

		await assert.rejects(
			partial.provider.diff.getChangedFilesCount(partial.path, shas[2], shas[0], {
				lazyFetch: false,
				errors: 'throw',
			}),
		);
		assert.strictEqual(missingObjects(partial.path), before);

		const stat = await partial.provider.diff.getChangedFilesCount(partial.path, shas[2], shas[0]);
		assert.strictEqual(stat?.files, 1);
	});

	test('getChangedFilesCountByCommit reads nothing it would have to download', async () => {
		const before = missingObjects(partial.path);

		await assert.rejects(
			partial.provider.diff.getChangedFilesCountByCommit(partial.path, [shas[1]], { lazyFetch: false }),
		);
		assert.strictEqual(missingObjects(partial.path), before);

		const stats = await partial.provider.diff.getChangedFilesCountByCommit(partial.path, [shas[1]]);
		assert.strictEqual(stats.get(shas[1])?.files, 1);
	});

	test('getCommitPatchIds and getDiffPatchId read nothing they would have to download', async () => {
		const before = missingObjects(partial.path);

		assert.strictEqual(
			await partial.provider.commits.getCommitPatchIds(partial.path, [shas[1]], { lazyFetch: false }),
			undefined,
		);
		assert.strictEqual(
			await partial.provider.commits.getDiffPatchId(partial.path, shas[0], shas[2], { lazyFetch: false }),
			undefined,
		);
		assert.strictEqual(missingObjects(partial.path), before);

		const ids = await partial.provider.commits.getCommitPatchIds(partial.path, [shas[1]]);
		assert.ok(ids?.get(shas[1]));
	});

	test('getCommitPatchIds and getDiffPatchId reject under errors: throw, download nothing and cache nothing', async () => {
		const before = missingObjects(partial.path);
		const off = { lazyFetch: false, errors: 'throw' } as const;
		const refused = (ex: unknown) =>
			LazyFetchRefusedError.is(ex) &&
			ex.cause instanceof GitError &&
			/lazy fetching disabled/i.test(ex.cause.stderr ?? '');

		await assert.rejects(partial.provider.commits.getCommitPatchIds(partial.path, [shas[1]], off), refused);
		await assert.rejects(partial.provider.commits.getDiffPatchId(partial.path, shas[0], shas[2], off), refused);
		assert.strictEqual(missingObjects(partial.path), before);

		assert.strictEqual(
			await partial.provider.commits.getCommitPatchIds(partial.path, [shas[1]], { lazyFetch: false }),
			undefined,
		);
		assert.strictEqual(
			await partial.provider.commits.getDiffPatchId(partial.path, shas[0], shas[2], { lazyFetch: false }),
			undefined,
		);
		assert.strictEqual(missingObjects(partial.path), before);

		const ids = await partial.provider.commits.getCommitPatchIds(partial.path, [shas[1]]);
		assert.ok(ids?.get(shas[1]));
		assert.ok(await partial.provider.commits.getDiffPatchId(partial.path, shas[0], shas[2]));
	});

	test('getCommitPatchIds rejects under errors: throw for a full sha missing locally', async () => {
		addCommit(source.path, 'f.txt', 'line 0\nline 1\nline 2\nline 3\n', 'c4');
		const remoteOnly = getHeadSha(source.path);

		await assert.rejects(
			partial.provider.commits.getCommitPatchIds(partial.path, [remoteOnly], {
				lazyFetch: false,
				errors: 'throw',
			}),
			(ex: unknown) => LazyFetchRefusedError.is(ex) && ex.oids?.includes(remoteOnly) === true,
		);
		assert.strictEqual(hasObject(partial.path, remoteOnly), false);

		const ids = await partial.provider.commits.getCommitPatchIds(partial.path, [remoteOnly]);
		assert.ok(ids?.get(remoteOnly));
	});

	test('getDiffStatus downloads no commit to tell whether it is a root', async () => {
		addCommit(source.path, 'f.txt', 'line 0\nline 1\nline 2\nline 3\n', 'c4');
		const remoteOnly = getHeadSha(source.path);

		const off = { lazyFetch: false };
		assert.strictEqual(
			await partial.provider.diff.getDiffStatus(partial.path, `${remoteOnly}^`, remoteOnly, off),
			undefined,
		);
		assert.strictEqual(
			await partial.provider.diff.getDiffStatus(partial.path, `${remoteOnly}^..${remoteOnly}`, undefined, off),
			undefined,
		);
		assert.strictEqual(hasObject(partial.path, remoteOnly), false);
	});

	test('getCommitPatchIds caches no answer for a full sha it would have to download', async () => {
		addCommit(source.path, 'f.txt', 'line 0\nline 1\nline 2\nline 3\n', 'c4');
		const remoteOnly = getHeadSha(source.path);

		assert.strictEqual(
			await partial.provider.commits.getCommitPatchIds(partial.path, [remoteOnly], { lazyFetch: false }),
			undefined,
		);
		assert.strictEqual(hasObject(partial.path, remoteOnly), false);

		const ids = await partial.provider.commits.getCommitPatchIds(partial.path, [remoteOnly]);
		assert.ok(ids?.get(remoteOnly));
	});

	test('getPotentialMergeConflicts answers lazyFetchDisabled, downloads nothing and caches nothing', async () => {
		createBranch(source.path, 'a', { checkout: true });
		addCommit(source.path, 'f.txt', 'a\nline 1\nline 2\n', 'a1');
		checkout(source.path, 'main');
		createBranch(source.path, 'b', { checkout: true });
		addCommit(source.path, 'f.txt', 'b\nline 1\nline 2\n', 'b1');
		execFileSync(
			'git',
			[
				'fetch',
				'--filter=blob:none',
				'origin',
				'refs/heads/a:refs/remotes/origin/a',
				'refs/heads/b:refs/remotes/origin/b',
			],
			{ cwd: partial.path, stdio: 'pipe' },
		);

		const before = missingObjects(partial.path);
		const a = 'refs/remotes/origin/a';
		const b = 'refs/remotes/origin/b';

		const refused = await partial.provider.branches.getPotentialMergeConflicts?.(partial.path, a, b, {
			lazyFetch: false,
		});
		assert.strictEqual(refused?.status, 'error');
		assert.strictEqual(refused.reason, 'lazyFetchDisabled');
		assert.strictEqual(missingObjects(partial.path), before);

		const fetched = await partial.provider.branches.getPotentialMergeConflicts?.(partial.path, a, b);
		assert.strictEqual(fetched?.status, 'conflicts');

		const afterFetch = await partial.provider.branches.getPotentialMergeConflicts?.(partial.path, a, b, {
			lazyFetch: false,
		});
		assert.strictEqual(afterFetch?.status, 'conflicts');
	});
});

suite('lazyFetch: false in a full clone', () => {
	test('reads as it does without the option', async () => {
		const source = createTestRepo();
		addCommit(source.path, 'f.txt', 'a\n', 'c1');
		const first = getHeadSha(source.path);
		addCommit(source.path, 'f.txt', 'a\nb\n', 'c2');
		const second = getHeadSha(source.path);
		addEmptyCommits(source.path, 1);
		const empty = getHeadSha(source.path);
		const full = cloneTestRepo(source.path);
		try {
			const off = { lazyFetch: false };
			assert.deepStrictEqual(
				await full.provider.diff.getDiffStatus(full.path, first, second, off),
				await full.provider.diff.getDiffStatus(full.path, first, second),
			);
			assert.deepStrictEqual(
				await full.provider.diff.getChangedFilesCount(full.path, second, first, off),
				await full.provider.diff.getChangedFilesCount(full.path, second, first),
			);
			assert.deepStrictEqual(
				await full.provider.diff.getChangedFilesCountByCommit(full.path, [second], off),
				await full.provider.diff.getChangedFilesCountByCommit(full.path, [second]),
			);
			const ids = await full.provider.commits.getCommitPatchIds(full.path, [second, empty], off);
			assert.ok(ids?.get(second));
			assert.strictEqual(ids?.has(empty), false);
			assert.ok(await full.provider.commits.getDiffPatchId(full.path, first, second, off));

			const strict = { lazyFetch: false, errors: 'throw' } as const;
			const cold = createProvider();
			try {
				assert.deepStrictEqual(await cold.commits.getCommitPatchIds(full.path, [second, empty], strict), ids);
			} finally {
				cold.dispose();
			}
			assert.strictEqual(
				await full.provider.commits.getDiffPatchId(full.path, first, second, strict),
				await full.provider.commits.getDiffPatchId(full.path, first, second),
			);
		} finally {
			full.cleanup();
			source.cleanup();
		}
	});
});
