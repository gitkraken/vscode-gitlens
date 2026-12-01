import * as assert from 'assert';
import * as sinon from 'sinon';
import type { Cache } from '@gitlens/git/cache.js';
import type { GitServiceContext } from '@gitlens/git/context.js';
import { StageError } from '@gitlens/git/errors.js';
import type { GitOperationRunOptions } from '@gitlens/git/providers/operations.js';
import type { DisposableTemporaryGitIndex } from '@gitlens/git/providers/staging.js';
import type { GitResult } from '@gitlens/git/run.types.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { CliGitProviderInternal } from '../../cliGitProvider.js';
import { RunError } from '../../exec/exec.errors.js';
import type { RunResult } from '../../exec/exec.js';
import { Git, GitError } from '../../exec/git.js';
import { indexLockRetryDelays } from '../../exec/indexLock.js';
import { StagingGitSubProvider } from '../staging.js';

suite('StagingGitSubProvider — runOptions passthrough', () => {
	const repoPath = '/repo';

	let run: sinon.SinonStub;
	let staging: StagingGitSubProvider;

	function successResult(): GitResult {
		return { stdout: '', stderr: undefined, exitCode: 0, completion: { status: 'exited', code: 0 } };
	}

	setup(() => {
		run = sinon.stub().resolves(successResult());
		const git = { run: run } as unknown as Git;
		const context = { hooks: {} } as unknown as GitServiceContext;
		const cache = {} as unknown as Cache;
		const provider = {} as unknown as CliGitProviderInternal;

		staging = new StagingGitSubProvider(context, git, cache, provider);
	});

	test('clean reaches git.run with a caller-passed runOptions, and none without it', async () => {
		await staging.clean(repoPath);
		assert.strictEqual(run.getCall(0).args[0].timeout, undefined, 'no runOptions: no timeout is set');

		const cancellation = new AbortController().signal;
		const runOptions: GitOperationRunOptions = { timeout: 1234, env: { X: '1' }, cancellation: cancellation };
		await staging.clean(repoPath, undefined, runOptions);

		const call = run.getCall(1);
		assert.strictEqual(call.args[0].timeout, 1234);
		assert.deepStrictEqual(call.args[0].env, { X: '1' });
		assert.strictEqual(call.args[0].cancellation, cancellation);
	});

	test('stageFile announces the index change even when git rejects', async () => {
		const onReset = sinon.spy();
		const onChanged = sinon.spy();
		const git = { run: sinon.stub().rejects(new Error('fatal: unable to write new index file')) } as unknown as Git;
		const context = {
			hooks: { cache: { onReset: onReset }, repository: { onChanged: onChanged } },
		} as unknown as GitServiceContext;
		const failing = new StagingGitSubProvider(
			context,
			git,
			{} as unknown as Cache,
			{} as unknown as CliGitProviderInternal,
		);

		await assert.rejects(
			failing.stageFile(repoPath, '/repo/a.txt'),
			(ex: unknown) =>
				StageError.is(ex, 'other') && ex.original?.message === 'fatal: unable to write new index file',
		);

		assert.deepStrictEqual(onReset.lastCall.args, [repoPath, 'status', 'diff', 'tracking']);
		assert.deepStrictEqual(onChanged.lastCall.args, [repoPath, ['index']]);
		assert.strictEqual(onChanged.callCount, 1);
	});

	test('stageFiles against a temporary index never announces, even when git rejects', async () => {
		const onChanged = sinon.spy();
		const git = { run: sinon.stub().rejects(new Error('boom')) } as unknown as Git;
		const context = { hooks: { repository: { onChanged: onChanged } } } as unknown as GitServiceContext;
		const failing = new StagingGitSubProvider(
			context,
			git,
			{} as unknown as Cache,
			{} as unknown as CliGitProviderInternal,
		);

		const index = {
			path: '/tmp/idx',
			env: { GIT_INDEX_FILE: '/tmp/idx' },
		} as unknown as DisposableTemporaryGitIndex;
		await assert.rejects(
			failing.stageFiles(repoPath, ['/repo/a.txt'], { index: index }),
			(ex: unknown) => StageError.is(ex, 'other') && ex.original?.message === 'boom',
		);

		assert.ok(onChanged.notCalled);
	});

	test('the staging writes reach git.run with a caller-passed runOptions', async () => {
		const cancellation = new AbortController().signal;
		const runOptions: GitOperationRunOptions = { indexLockWait: 'extended', cancellation: cancellation };

		await staging.stageFile(repoPath, '/repo/a.txt', runOptions);
		await staging.stageFiles(repoPath, ['/repo/a.txt'], undefined, runOptions);
		await staging.stageDirectory(repoPath, '/repo/dir', runOptions);
		await staging.unstageFile(repoPath, '/repo/a.txt', runOptions);
		await staging.unstageFiles(repoPath, ['/repo/a.txt'], runOptions);
		await staging.unstageDirectory(repoPath, '/repo/dir', runOptions);
		await staging.stageAll(repoPath, runOptions);
		await staging.unstageAll(repoPath, runOptions);

		assert.strictEqual(run.callCount, 8);
		for (const call of run.getCalls()) {
			assert.strictEqual(call.args[0].cwd, repoPath);
			assert.strictEqual(call.args[0].indexLockWait, 'extended');
			assert.strictEqual(call.args[0].cancellation, cancellation);
		}
	});

	test('stageFiles against a temporary index keeps its GIT_INDEX_FILE over a caller-passed env', async () => {
		const index = {
			path: '/tmp/idx',
			env: { GIT_INDEX_FILE: '/tmp/idx' },
		} as unknown as DisposableTemporaryGitIndex;

		await staging.stageFiles(
			repoPath,
			['/repo/a.txt'],
			{ index: index },
			{ env: { GIT_INDEX_FILE: '/other', X: '1' }, indexLockWait: 'extended' },
		);

		assert.deepStrictEqual(run.getCall(0).args[0].env, { GIT_INDEX_FILE: '/tmp/idx', X: '1' });
		assert.strictEqual(run.getCall(0).args[0].indexLockWait, 'extended');
	});
});

suite('StagingGitSubProvider — StageError', () => {
	const repoPath = '/repo';
	const lockMessage = `fatal: Unable to create '/repo/.git/index.lock': File exists.\n\nAnother git process seems to be running`;

	let spawned: number;
	let staging: StagingGitSubProvider;

	function withSpawn(impl: () => Promise<RunResult<string>>): void {
		spawned = 0;
		const git = new Git(async () => ({ path: 'git', version: '2.40.0' }));
		(git as unknown as { _runSpawn: unknown })._runSpawn = () => {
			spawned++;
			return impl();
		};
		staging = new StagingGitSubProvider(
			{ hooks: {} } as unknown as GitServiceContext,
			git,
			{} as unknown as Cache,
			{} as unknown as CliGitProviderInternal,
		);
	}

	function lockHeld(): Promise<never> {
		return Promise.reject(new RunError({ message: 'Command failed', code: 128 }, '', lockMessage));
	}

	test("a lock held past the wait rejects with 'indexLocked', naming the action", async () => {
		withSpawn(lockHeld);

		await assert.rejects(staging.stageFile(repoPath, '/repo/a.txt'), (ex: unknown) => {
			assert.ok(StageError.is(ex, 'indexLocked'));
			assert.strictEqual(ex.details.action, 'stage');
			assert.deepStrictEqual(ex.details.gitCommand, {
				repoPath: repoPath,
				args: ['add', '-A', '--', '/repo/a.txt'],
			});
			assert.ok(ex.original instanceof GitError);
			assert.strictEqual(
				ex.message,
				'Unable to stage changes because another Git process is using the repository. Wait for it to finish, then try again',
			);
			return true;
		});
		assert.strictEqual(spawned, indexLockRetryDelays.length + 1);

		await assert.rejects(staging.unstageAll(repoPath), (ex: unknown) => {
			assert.ok(StageError.is(ex, 'indexLocked'));
			assert.strictEqual(ex.details.action, 'unstage');
			assert.strictEqual(
				ex.message,
				'Unable to unstage changes because another Git process is using the repository. Wait for it to finish, then try again',
			);
			return true;
		});
	});

	test("any other git failure rejects with 'other'", async () => {
		withSpawn(() =>
			Promise.reject(
				new RunError(
					{ message: 'Command failed', code: 128 },
					'',
					"fatal: pathspec 'x' did not match any files",
				),
			),
		);

		await assert.rejects(staging.stageFiles(repoPath, ['x']), (ex: unknown) => {
			assert.ok(StageError.is(ex, 'other'));
			assert.strictEqual(ex.details.action, 'stage');
			assert.strictEqual(ex.message, 'Unable to stage changes');
			return true;
		});
		await assert.rejects(staging.unstageFiles(repoPath, ['x']), (ex: unknown) => {
			assert.ok(StageError.is(ex, 'other'));
			assert.strictEqual(ex.message, 'Unable to unstage changes');
			return true;
		});
		assert.strictEqual(spawned, 2, 'not retried');
	});

	test('a cancellation rejects as is', async () => {
		withSpawn(lockHeld);
		const controller = new AbortController();

		const stage = staging.stageFile(repoPath, '/repo/a.txt', { cancellation: controller.signal });
		await new Promise(r => setTimeout(r, 30));
		controller.abort();

		await assert.rejects(stage, (ex: unknown) => isCancellationError(ex) && !StageError.is(ex));
	});

	test('a rejecting beforeIndexLockRetry rejects as thrown', async () => {
		withSpawn(lockHeld);
		const hookError = new Error('index changed');

		await assert.rejects(
			staging.stageAll(repoPath, {
				beforeIndexLockRetry: () => {
					throw hookError;
				},
			}),
			(ex: unknown) => ex === hookError,
		);
	});
});
