import * as assert from 'node:assert';
// Imported for its side effect, FIRST and deliberately — see pausedOperation.test.ts.
import '../../../container.js';
import * as sinon from 'sinon';
import { window } from 'vscode';
import { StageError } from '@gitlens/git/errors.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { runStagingAction } from '../staging.js';

suite('staging actions Test Suite', () => {
	let sandbox: sinon.SinonSandbox;
	let showErrorMessageStub: sinon.SinonStub;

	const lockedError = (): StageError => new StageError({ reason: 'indexLocked', action: 'stage' });
	const flush = (): Promise<void> => new Promise<void>(resolve => setImmediate(resolve));

	setup(() => {
		sandbox = sinon.createSandbox();
		showErrorMessageStub = sandbox.stub(window, 'showErrorMessage').resolves(undefined);
	});

	teardown(() => {
		sandbox.restore();
	});

	test('runs the action with the extended index lock wait', async () => {
		let received: unknown;
		await runStagingAction(runOptions => {
			received = runOptions;
			return Promise.resolve();
		});

		assert.deepStrictEqual(received, { indexLockWait: 'extended' });
		assert.strictEqual(showErrorMessageStub.callCount, 0);
	});

	test('a failure shows the error with a Retry action and does not reject', async () => {
		await runStagingAction(() => Promise.reject(lockedError()));
		await flush();

		assert.strictEqual(showErrorMessageStub.callCount, 1);
		assert.match(
			showErrorMessageStub.firstCall.args[0] as string,
			/Unable to stage changes because another Git process/,
		);
		assert.ok(
			showErrorMessageStub.firstCall.args.some(
				(a: unknown) => (a as { title?: string } | undefined)?.title === 'Retry',
			),
		);
	});

	test('Retry runs the action again, and a second failure shows the error again', async () => {
		showErrorMessageStub.callsFake((_message: string, ...items: { title: string }[]) =>
			Promise.resolve(showErrorMessageStub.callCount === 1 ? items.find(i => i.title === 'Retry') : undefined),
		);

		let calls = 0;
		await runStagingAction(() => {
			calls++;
			return Promise.reject(lockedError());
		});
		await flush();
		await flush();

		assert.strictEqual(calls, 2);
		assert.strictEqual(showErrorMessageStub.callCount, 2);
	});

	test('a cancellation shows nothing', async () => {
		await runStagingAction(() => Promise.reject(new CancellationError()));
		await flush();

		assert.strictEqual(showErrorMessageStub.callCount, 0);
	});

	test('rethrow still shows the error and rejects with the original', async () => {
		const ex = lockedError();
		await assert.rejects(
			() => runStagingAction(() => Promise.reject(ex), { rethrow: true }),
			(thrown: unknown) => thrown === ex,
		);
		await flush();

		assert.strictEqual(showErrorMessageStub.callCount, 1);
	});

	test('rethrow of a cancellation rejects without showing anything', async () => {
		await assert.rejects(() => runStagingAction(() => Promise.reject(new CancellationError()), { rethrow: true }));
		await flush();

		assert.strictEqual(showErrorMessageStub.callCount, 0);
	});
});
