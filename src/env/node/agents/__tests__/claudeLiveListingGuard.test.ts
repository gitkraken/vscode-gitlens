import * as assert from 'node:assert';
import type { StoredClaudeLiveListingPause } from '../../../../constants.storage.js';
import type { ClaudeLiveListingGuardDependencies } from '../claudeLiveListingGuard.js';
import { ClaudeLiveListingGuard } from '../claudeLiveListingGuard.js';
import type { LiveClaudeSessionsResult } from '../claudeSessionFile.js';

const claudePath = '/usr/local/bin/claude';
const dayMs = 24 * 60 * 60 * 1000;

const live: LiveClaudeSessionsResult = {
	sessions: new Map([['s1', { sessionId: 's1' }]]),
	unanswered: false,
	path: claudePath,
};
const timeout: LiveClaudeSessionsResult = { sessions: new Map(), unanswered: true, path: claudePath };

suite('ClaudeLiveListingGuard', () => {
	let pause: StoredClaudeLiveListingPause | undefined;
	let timeouts: number;
	let now: number;
	let listCalls: (number | undefined)[];
	let notifications: string[];
	let refreshes: number;
	let results: LiveClaudeSessionsResult[];
	let fileStats: { ctimeMs: number };
	let resolvedPath: string | undefined;
	let deps: ClaudeLiveListingGuardDependencies;
	let guard: ClaudeLiveListingGuard;

	setup(() => {
		pause = undefined;
		timeouts = 0;
		now = 1_000_000;
		listCalls = [];
		notifications = [];
		refreshes = 0;
		results = [];
		fileStats = { ctimeMs: 100 };
		resolvedPath = claudePath;

		deps = {
			getPause: () => pause,
			setPause: p => {
				pause = p;
				return Promise.resolve();
			},
			getTimeouts: () => timeouts,
			setTimeouts: count => {
				timeouts = count;
				return Promise.resolve();
			},
			list: timeoutMs => {
				listCalls.push(timeoutMs);
				return Promise.resolve(results.shift() ?? live);
			},
			resolvePath: () => Promise.resolve(resolvedPath),
			stat: () => Promise.resolve(fileStats),
			notify: path => notifications.push(path),
			refresh: () => {
				refreshes++;
				return Promise.resolve();
			},
			now: () => now,
		};
		guard = new ClaudeLiveListingGuard(deps);
	});

	test('a single timeout does not pause', async () => {
		results.push(timeout);
		await guard.list();
		assert.strictEqual(pause, undefined);
		assert.strictEqual(notifications.length, 0);
	});

	test('timeouts count across guard instances, so two window opens pause', async () => {
		results.push(timeout, timeout);
		await guard.list();
		const reloaded = new ClaudeLiveListingGuard(deps);
		await reloaded.list();

		assert.strictEqual(pause?.notified, true);
		assert.deepStrictEqual(notifications, [claudePath]);
	});

	test('two consecutive timeouts pause, persist the executable stats, and notify once', async () => {
		results.push(timeout, timeout);
		await guard.list();
		await guard.list();

		assert.deepStrictEqual(pause, {
			path: claudePath,
			ctimeMs: 100,
			pausedAt: now,
			notified: true,
		});
		assert.deepStrictEqual(notifications, [claudePath]);
	});

	test('a success between timeouts resets the counter', async () => {
		results.push(timeout, live, timeout);
		await guard.list();
		await guard.list();
		await guard.list();
		assert.strictEqual(pause, undefined);
	});

	test('does not spawn while paused', async () => {
		results.push(timeout, timeout);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		now += 1000;
		const sessions = await guard.list();

		assert.strictEqual(sessions.size, 0);
		assert.strictEqual(listCalls.length, 0);
	});

	test('retries once after 24h; a timeout re-pauses without a second toast', async () => {
		results.push(timeout, timeout, timeout);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		now += dayMs;
		await guard.list();
		assert.strictEqual(listCalls.length, 1);
		assert.strictEqual(pause?.pausedAt, now);
		assert.strictEqual(pause?.notified, true);

		await guard.list();
		assert.strictEqual(listCalls.length, 1, 'paused again');
		assert.strictEqual(notifications.length, 1);
	});

	test('retries when the executable changed on disk', async () => {
		results.push(timeout, timeout);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		fileStats = { ctimeMs: 200 };
		const sessions = await guard.list();

		assert.strictEqual(listCalls.length, 1);
		assert.strictEqual(sessions.size, 1);
		assert.strictEqual(pause, undefined, 'success clears the pause');
	});

	test('retries when the resolved path changed', async () => {
		results.push(timeout, timeout);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		resolvedPath = '/opt/homebrew/bin/claude';
		await guard.list();
		assert.strictEqual(listCalls.length, 1);
	});

	test('a success clears the pause and resets the counter', async () => {
		results.push(timeout, timeout, live, timeout);
		await guard.list();
		await guard.list();
		now += dayMs;
		await guard.list();
		assert.strictEqual(pause, undefined);

		await guard.list();
		assert.strictEqual(pause, undefined, 'one timeout after recovery does not pause');
	});

	test('toasts again when a pause re-trips after a genuine recovery', async () => {
		results.push(timeout, timeout, live, timeout, timeout);
		await guard.list();
		await guard.list();
		now += dayMs;
		await guard.list();
		await guard.list();
		await guard.list();

		assert.strictEqual(pause != null, true);
		assert.strictEqual(notifications.length, 2, 'a cleared pause forgets that it notified');
	});

	test('manual retry ignores the pause, uses a 60s timeout and clears it on success', async () => {
		results.push(timeout, timeout, live);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		const recovered = await guard.retry();

		assert.strictEqual(recovered, true);
		assert.deepStrictEqual(listCalls, [60_000]);
		assert.strictEqual(pause, undefined);
		assert.strictEqual(refreshes, 1);
	});

	test('manual retry that times out re-pauses without a second toast', async () => {
		results.push(timeout, timeout, timeout);
		await guard.list();
		await guard.list();

		now += 5000;
		const recovered = await guard.retry();

		assert.strictEqual(recovered, false);
		assert.strictEqual(pause?.pausedAt, now);
		assert.strictEqual(pause?.notified, true);
		assert.strictEqual(notifications.length, 1);
		assert.strictEqual(refreshes, 0);
	});

	test('overlapping retries share one attempt', async () => {
		results.push(timeout, timeout, live);
		await guard.list();
		await guard.list();
		listCalls.length = 0;

		const [first, second] = await Promise.all([guard.retry(), guard.retry()]);

		assert.strictEqual(first, true);
		assert.strictEqual(second, true);
		assert.deepStrictEqual(listCalls, [60_000]);
		assert.strictEqual(refreshes, 1);
	});

	test('pausedPath reflects the stored pause', async () => {
		assert.strictEqual(guard.pausedPath, undefined);

		results.push(timeout, timeout, live);
		await guard.list();
		await guard.list();
		assert.strictEqual(guard.pausedPath, claudePath);

		await guard.retry();
		assert.strictEqual(guard.pausedPath, undefined);
	});

	test('overlapping calls share one attempt', async () => {
		results.push(timeout);
		await Promise.all([guard.list(), guard.list()]);
		assert.strictEqual(listCalls.length, 1);
	});
});
