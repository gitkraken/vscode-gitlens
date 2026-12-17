import * as assert from 'assert';
import type { Remote } from '@eamodio/supertalk';
import type { ReactiveControllerHost } from 'lit';
import * as sinon from 'sinon';
import type { BranchCleanupSummary } from '@gitlens/git/utils/branchCleanup.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import type { GraphServices } from '../../../../plus/graph/graphService.js';
import { BranchCleanupSummaryController, branchCleanupSummaryRetryDelayMs } from '../branchCleanupSummaryController.js';
import type { AppState } from '../context.js';

const repoPath = '/repo';
const delay = branchCleanupSummaryRetryDelayMs;

suite('BranchCleanupSummaryController', () => {
	let clock: sinon.SinonFakeTimers;
	let state: Pick<AppState, 'branchCleanupSummary'>;
	let results: (() => Promise<BranchCleanupSummary | undefined>)[];
	let calls: number;
	let onChanged: ((e: { repoPath: string }) => void) | undefined;
	let controller: BranchCleanupSummaryController;

	const summary = (safe: number, review: number): BranchCleanupSummary => ({ safe: safe, review: review });
	const resolve = (value: BranchCleanupSummary | undefined) => () => Promise.resolve(value);
	const reject = (ex: Error) => () => Promise.reject(ex);
	const flush = async (): Promise<void> => {
		await clock.tickAsync(0);
	};

	function start(...queued: (() => Promise<BranchCleanupSummary | undefined>)[]): void {
		results = queued;
		const cleanup = {
			getSummary: () => {
				calls++;
				const next = results.shift();
				return next != null ? next() : Promise.resolve(summary(0, 0));
			},
			onChanged: (listener: (e: { repoPath: string }) => void) => {
				onChanged = listener;
				return () => {};
			},
			onDeleteProgress: () => () => {},
		};
		const services = { branchCleanup: Promise.resolve(cleanup) } as unknown as Remote<GraphServices>;
		state = {
			config: { branchCleanupAvailable: true },
			repositories: [{ id: repoPath, path: repoPath }],
			selectedRepository: repoPath,
			branchCleanupSummary: undefined,
		} as unknown as AppState;

		const host = { addController: () => {} } as unknown as ReactiveControllerHost;
		controller = new BranchCleanupSummaryController(host, {
			graphState: () => state as AppState,
			services: () => services,
		});
		controller.hostUpdated();
	}

	setup(() => {
		clock = sinon.useFakeTimers();
		calls = 0;
		onChanged = undefined;
	});

	teardown(() => {
		controller.hostDisconnected();
		clock.restore();
	});

	test('loads the summary', async () => {
		start(resolve(summary(2, 1)));
		await flush();

		assert.deepStrictEqual(state.branchCleanupSummary, {
			repoPath: repoPath,
			status: 'loaded',
			summary: summary(2, 1),
		});
		assert.strictEqual(calls, 1);
	});

	test('retries once after a failure and shows the retried summary', async () => {
		start(reject(new Error('boom')), resolve(summary(1, 0)));
		await flush();

		assert.strictEqual(calls, 1);
		assert.strictEqual(state.branchCleanupSummary?.status, 'loading');

		await clock.tickAsync(delay);

		assert.strictEqual(calls, 2);
		assert.deepStrictEqual(state.branchCleanupSummary, {
			repoPath: repoPath,
			status: 'loaded',
			summary: summary(1, 0),
		});
	});

	test('a failed retry shows the error and does not try again', async () => {
		start(reject(new Error('boom')), reject(new Error('boom again')));
		await flush();
		await clock.tickAsync(delay);

		assert.strictEqual(calls, 2);
		assert.deepStrictEqual(state.branchCleanupSummary, {
			repoPath: repoPath,
			status: 'error',
			summary: undefined,
		});

		await clock.tickAsync(delay * 10);
		assert.strictEqual(calls, 2);
	});

	test('a missing summary is retried like a failure', async () => {
		start(resolve(undefined), resolve(undefined));
		await flush();
		await clock.tickAsync(delay * 10);

		assert.strictEqual(calls, 2);
		assert.strictEqual(state.branchCleanupSummary?.status, 'error');
	});

	test('keeps the previous summary when a reload and its retry fail', async () => {
		start(resolve(summary(3, 2)), reject(new Error('boom')), reject(new Error('boom again')));
		await flush();

		onChanged?.({ repoPath: repoPath });
		await flush();
		assert.deepStrictEqual(state.branchCleanupSummary, {
			repoPath: repoPath,
			status: 'loading',
			summary: summary(3, 2),
		});

		await clock.tickAsync(delay * 10);
		assert.strictEqual(calls, 3);
		assert.deepStrictEqual(state.branchCleanupSummary, {
			repoPath: repoPath,
			status: 'loaded',
			summary: summary(3, 2),
		});
	});

	test('a new trigger cancels the pending retry and gets its own single retry', async () => {
		start(reject(new Error('boom')), reject(new Error('boom again')), reject(new Error('boom once more')));
		await flush();

		await clock.tickAsync(delay / 2);
		onChanged?.({ repoPath: repoPath });
		await flush();
		assert.strictEqual(calls, 2);

		await clock.tickAsync(delay / 2 + 1);
		assert.strictEqual(calls, 2);

		await clock.tickAsync(delay);
		assert.strictEqual(calls, 3);

		await clock.tickAsync(delay * 10);
		assert.strictEqual(calls, 3);
		assert.strictEqual(state.branchCleanupSummary?.status, 'error');
	});

	test('does not retry a cancellation', async () => {
		start(reject(new CancellationError()));
		await flush();
		await clock.tickAsync(delay * 10);

		assert.strictEqual(calls, 1);
		assert.strictEqual(state.branchCleanupSummary?.status, 'error');
	});

	test('disconnecting cancels the pending retry', async () => {
		start(reject(new Error('boom')));
		await flush();

		controller.hostDisconnected();
		await clock.tickAsync(delay * 10);

		assert.strictEqual(calls, 1);
	});
});
