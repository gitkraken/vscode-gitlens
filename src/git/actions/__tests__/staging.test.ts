import * as assert from 'node:assert';
import * as sinon from 'sinon';
import { window } from 'vscode';
import { runIndexWriteWithRetry } from '../staging.js';

function lockHeld(): Error {
	// The shape core rethrows: the git process's exit code and its stderr, which is where the lock failure lives
	return Object.assign(new Error('Unable to create index.lock'), {
		code: 128,
		stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
	});
}

suite('runIndexWriteWithRetry', () => {
	let sandbox: sinon.SinonSandbox;
	let showErrorMessage: sinon.SinonStub;

	setup(() => {
		sandbox = sinon.createSandbox();
		// VS Code hands back the very MessageItem it was given for the button the user picked
		showErrorMessage = sandbox
			.stub(window, 'showErrorMessage')
			.callsFake(
				(_message: string, ...items: unknown[]) => Promise.resolve(items[0]) as unknown as Thenable<undefined>,
			);
	});

	teardown(() => {
		sandbox.restore();
	});

	test('runs the write once, and asks nothing, when it succeeds', async () => {
		let calls = 0;
		await runIndexWriteWithRetry(() => {
			calls++;
			return Promise.resolve();
		}, 'stage file');

		assert.strictEqual(calls, 1);
		assert.strictEqual(showErrorMessage.callCount, 0);
	});

	test('asks whether to retry on a held lock, and reruns the write when the user chooses Retry', async () => {
		let calls = 0;
		await runIndexWriteWithRetry(() => {
			calls++;
			return calls === 1 ? Promise.reject(lockHeld()) : Promise.resolve();
		}, 'stage file');

		assert.strictEqual(calls, 2);
		assert.strictEqual(showErrorMessage.callCount, 1);
		assert.strictEqual(showErrorMessage.firstCall.args.at(-1).title, 'Retry');
	});

	test('keeps asking while the lock is still held, so a longer hold can still finish', async () => {
		let calls = 0;
		await runIndexWriteWithRetry(() => {
			calls++;
			return calls < 3 ? Promise.reject(lockHeld()) : Promise.resolve();
		}, 'stage file');

		assert.strictEqual(calls, 3);
		assert.strictEqual(showErrorMessage.callCount, 2);
	});

	test('stops without rerunning when the user dismisses the prompt', async () => {
		showErrorMessage.resolves(undefined);

		let calls = 0;
		await runIndexWriteWithRetry(() => {
			calls++;
			return Promise.reject(lockHeld());
		}, 'stage file');

		assert.strictEqual(calls, 1);
		assert.strictEqual(showErrorMessage.callCount, 1);
	});

	test('rethrows any other failure without asking, leaving it to its own handler', async () => {
		const failure = new Error('fatal: pathspec did not match');

		await assert.rejects(
			runIndexWriteWithRetry(() => Promise.reject(failure), 'stage file'),
			(ex: unknown) => ex === failure,
		);
		assert.strictEqual(showErrorMessage.callCount, 0);
	});

	test('does not treat a hook that printed the lock line and exited 1 as a held lock', async () => {
		const hookFailure = Object.assign(new Error('hook failed'), {
			code: 1,
			stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
		});

		await assert.rejects(
			runIndexWriteWithRetry(() => Promise.reject(hookFailure), 'stage file'),
			(ex: unknown) => ex === hookFailure,
		);
		assert.strictEqual(showErrorMessage.callCount, 0);
	});
});
