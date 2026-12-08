import * as assert from 'assert';
import { createWipRowId } from '@gitkraken/commit-graph/wip/identity.js';
import * as sinon from 'sinon';
import type { GraphWorkingTreeChange, GraphWorktreeEnrichment } from '../graphService.js';
import { GraphWipService, rebaseWorktreeEnrichment } from '../graphWipService.js';

// `probeSecondaryWipInBackground` reaches only `this.repository`, `this.getWipRows`, `this.host.visible`,
// `this.context.fireWorktreeEnrichment`, `this._disposed`, its own probe fields, and the module-level
// `configuration` (for the overview bar's visibility gate — read off the workspace, not `this`), so we
// exercise it against a minimal fake `this` rather than constructing the service (which would need a real
// Container). That couples these tests to private field NAMES — a rename breaks them noisily, which is the
// intended trade.
//
// Under test: the probe fans a `git diff`/`ls-files` walk across EVERY worktree, and its only caller is the
// graph state build, which fires 2-3 times per logical change (the notify freshness gate defers rather than
// drops). One fan-out per burst, not one per build.

type ProbeFn = () => void;
type ProbeRun = { repoPath: string; startedAt: number; running: boolean } | undefined;

type FakeThis = {
	repository: { path: string } | undefined;
	getWipRows: sinon.SinonStub;
	host: { visible: boolean };
	context: { fireWorktreeEnrichment: sinon.SinonStub };
	_disposed: boolean;
	_wipProbeGeneration: number;
	_wipProbeCancellation: { cancel: () => void; dispose: () => void } | undefined;
	_wipProbeRun: ProbeRun;
	_lastWorktreeEnrichment?: GraphWorktreeEnrichment;
};

function invoke(fakeThis: FakeThis): void {
	const fn = (GraphWipService.prototype as unknown as { probeSecondaryWipInBackground: ProbeFn })
		.probeSecondaryWipInBackground;
	fn.call(fakeThis);
}

function toEnrichmentPlanes(repoPath: string) {
	const { rows, state } = rowsWithPeer(repoPath);
	return { wipRowsById: rows, wipStateById: state };
}

/** Rows carrying a PEER, so the probe gets past its "nothing to report without a peer" guard and fires. */
function rowsWithPeer(repoPath: string) {
	return { rows: { [`wip:${repoPath}`]: {}, 'wip:/other/worktree': {} }, state: {} };
}

function createFakeThis(repoPath = '/repo'): FakeThis {
	return {
		repository: { path: repoPath },
		getWipRows: sinon.stub().resolves(rowsWithPeer(repoPath)),
		host: { visible: true },
		context: { fireWorktreeEnrichment: sinon.stub() },
		_disposed: false,
		_wipProbeGeneration: 0,
		_wipProbeCancellation: undefined,
		_wipProbeRun: undefined,
	};
}

function readLatch(fakeThis: object): GraphWorktreeEnrichment | undefined {
	return Object.getOwnPropertyDescriptor(GraphWipService.prototype, 'lastWorktreeEnrichment')!.get!.call(fakeThis) as
		| GraphWorktreeEnrichment
		| undefined;
}

/** Lets the probe's async IIFE run to completion. */
function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

suite('GraphWipService.probeSecondaryWipInBackground Test Suite', () => {
	test('joins the fan-out already in flight instead of restarting it', async () => {
		const fakeThis = createFakeThis();
		let release!: (value: unknown) => void;
		fakeThis.getWipRows.returns(new Promise(resolve => (release = resolve)));

		invoke(fakeThis);
		invoke(fakeThis);
		invoke(fakeThis);

		assert.strictEqual(fakeThis.getWipRows.callCount, 1, 'a burst of builds must cost ONE fan-out');

		release(rowsWithPeer('/repo'));
		await settle();
		assert.strictEqual(fakeThis.context.fireWorktreeEnrichment.callCount, 1);
	});

	// The enrichment event is `save-last` buffered, but a probe result landing while the panel is hidden is
	// DROPPED rather than buffered: the payload is enrichment-only, the client's `mergeWipState` keeps the
	// last probe's fields, and the next visible state build past the cooldown re-probes. (The working-tree
	// TICK can't drop like this — it's the only source of the primary's `wip` — so it defers instead.)
	test('drops the fan-out result while the graph is hidden', async () => {
		const fakeThis = createFakeThis();
		fakeThis.host.visible = false;

		invoke(fakeThis);
		await settle();

		assert.strictEqual(fakeThis.context.fireWorktreeEnrichment.callCount, 0, 'nothing published to a hidden panel');
	});

	test('drops a repeat landing inside the cooldown window', async () => {
		const fakeThis = createFakeThis();
		invoke(fakeThis);
		await settle();
		assert.strictEqual(fakeThis.getWipRows.callCount, 1);

		// The burst's tail arrives just AFTER the first walk settles — the case an in-flight check alone misses.
		invoke(fakeThis);
		assert.strictEqual(fakeThis.getWipRows.callCount, 1, 'still inside the window, so no second fan-out');
	});

	test('probes again once the cooldown window has elapsed', async () => {
		const fakeThis = createFakeThis();
		invoke(fakeThis);
		await settle();

		// Seed the run as long-settled rather than faking the clock: nothing in this repo fakes
		// `performance.now()`, and patching it in the shared extension-host process is the riskier move.
		fakeThis._wipProbeRun!.startedAt -= 60_000;
		invoke(fakeThis);
		assert.strictEqual(fakeThis.getWipRows.callCount, 2, 'the window must not suppress forever');
	});

	test('a different repo bypasses the window and fences the outgoing run', async () => {
		const fakeThis = createFakeThis('/repo-a');
		let release!: (value: unknown) => void;
		fakeThis.getWipRows.returns(new Promise(resolve => (release = resolve)));
		invoke(fakeThis);
		assert.strictEqual(fakeThis.getWipRows.callCount, 1);

		fakeThis.repository = { path: '/repo-b' };
		fakeThis.getWipRows.returns(new Promise(() => {}));
		invoke(fakeThis);
		assert.strictEqual(fakeThis.getWipRows.callCount, 2, 'a swap must re-probe, not ride /repo-a`s window');

		// /repo-a's walk resolving after the swap must not publish over /repo-b.
		release(rowsWithPeer('/repo-a'));
		await settle();
		assert.strictEqual(
			fakeThis.context.fireWorktreeEnrichment.callCount,
			0,
			'a superseded repo must never publish',
		);
	});

	test('a repo swap back re-probes rather than reusing the original window', async () => {
		const fakeThis = createFakeThis('/repo-a');
		invoke(fakeThis);
		await settle();

		fakeThis.repository = { path: '/repo-b' };
		invoke(fakeThis);
		await settle();

		fakeThis.repository = { path: '/repo-a' };
		invoke(fakeThis);
		assert.strictEqual(fakeThis.getWipRows.callCount, 3, 'A->B->A must re-probe A');
	});

	test('latches the fired payload as the replay for a late subscriber', async () => {
		const fakeThis = createFakeThis();
		invoke(fakeThis);
		await settle();

		assert.strictEqual(fakeThis.context.fireWorktreeEnrichment.callCount, 1);
		assert.strictEqual(readLatch(fakeThis), fakeThis.context.fireWorktreeEnrichment.firstCall.args[0]);
		assert.deepStrictEqual(readLatch(fakeThis), { repoPath: '/repo', ...toEnrichmentPlanes('/repo') });
	});

	test('latches the result even while hidden, without firing it', async () => {
		const fakeThis = createFakeThis();
		fakeThis.host.visible = false;
		invoke(fakeThis);
		await settle();

		assert.strictEqual(fakeThis.context.fireWorktreeEnrichment.callCount, 0);
		assert.deepStrictEqual(readLatch(fakeThis), { repoPath: '/repo', ...toEnrichmentPlanes('/repo') });
	});

	test('a probe that finds no peers clears the latch', async () => {
		const fakeThis = createFakeThis();
		invoke(fakeThis);
		await settle();
		assert.notStrictEqual(readLatch(fakeThis), undefined);

		fakeThis._wipProbeRun!.startedAt -= 60_000;
		fakeThis.getWipRows.resolves({ rows: { [createWipRowId('/repo')]: {} }, state: {} });
		invoke(fakeThis);
		await settle();

		assert.strictEqual(readLatch(fakeThis), undefined, 'a removed peer must not be resurrected by a replay');
	});

	test("never replays another repo's latch", async () => {
		const fakeThis = createFakeThis('/repo-a');
		invoke(fakeThis);
		await settle();

		fakeThis.repository = { path: '/repo-b' };
		assert.strictEqual(readLatch(fakeThis), undefined);
	});

	test('resetSendState clears the latch', async () => {
		const fakeThis = createFakeThis();
		invoke(fakeThis);
		await settle();

		const resetThis = Object.assign(fakeThis, { _lastWorktreeChanges: new Map() });
		(GraphWipService.prototype as unknown as { resetSendState: () => void }).resetSendState.call(resetThis);

		assert.strictEqual(readLatch(fakeThis), undefined);
	});

	test('does nothing without a repository', () => {
		const fakeThis = createFakeThis();
		fakeThis.repository = undefined;

		invoke(fakeThis);

		assert.strictEqual(fakeThis.getWipRows.callCount, 0);
		assert.strictEqual(fakeThis._wipProbeRun, undefined);
	});
});

// Same minimal-fake approach for `runWipRefetch`, which reaches only its own maps, the host's
// ready/visible flags, and the fetch + `wipRefetched` fire pair.
type RefetchEntry = { repo: { path: string }; dirty: boolean; deferred?: boolean; inFlight?: Promise<void> };

type FakeRefetchThis = {
	_wipRefetches: Map<string, RefetchEntry>;
	_wipWatches: Map<string, unknown>;
	_disposed: boolean;
	host: { ready: boolean; visible: boolean };
	context: { fireWipRefetched: sinon.SinonStub };
	getWipForRepoAndStats: sinon.SinonStub;
	onWipServedOutOfBand: sinon.SinonStub;
};

function runRefetch(fakeThis: FakeRefetchThis, sha: string): Promise<void> {
	const fn = (GraphWipService.prototype as unknown as { runWipRefetch: (sha: string) => Promise<void> })
		.runWipRefetch;
	return fn.call(fakeThis, sha);
}

function createFakeRefetchThis(sha = 'wip::/peer'): FakeRefetchThis {
	return {
		_wipRefetches: new Map([[sha, { repo: { path: '/peer' }, dirty: false }]]),
		_wipWatches: new Map([[sha, {}]]),
		_disposed: false,
		host: { ready: true, visible: true },
		context: { fireWipRefetched: sinon.stub() },
		getWipForRepoAndStats: sinon.stub().resolves({ wip: { revision: 1 } }),
		onWipServedOutOfBand: sinon.stub(),
	};
}

suite('GraphWipService.runWipRefetch Test Suite', () => {
	const sha = 'wip::/peer';

	// A watcher tick landing inside a reveal/rebuild window used to be DELETED. Nothing re-reads a peer
	// worktree on its own, so that single dropped tick left the row showing pre-change values until the
	// user happened to touch that worktree again. `!ready` is a moment, not a verdict.
	test('defers rather than drops when the host is not ready', async () => {
		const fakeThis = createFakeRefetchThis();
		fakeThis.host.ready = false;

		await runRefetch(fakeThis, sha);

		assert.strictEqual(fakeThis.getWipForRepoAndStats.callCount, 0, 'no git work for a host still coming up');
		assert.strictEqual(fakeThis._wipRefetches.get(sha)?.deferred, true, 'the tick must survive for recovery');
	});

	test('defers rather than drops while the graph is hidden', async () => {
		const fakeThis = createFakeRefetchThis();
		fakeThis.host.visible = false;

		await runRefetch(fakeThis, sha);

		assert.strictEqual(fakeThis.getWipForRepoAndStats.callCount, 0);
		assert.strictEqual(fakeThis._wipRefetches.get(sha)?.deferred, true);
	});

	// A disposed watcher is a real verdict — that row is no longer tracked, so there is nothing to recover.
	test('drops when the watcher is gone', async () => {
		const fakeThis = createFakeRefetchThis();
		fakeThis._wipWatches.delete(sha);

		await runRefetch(fakeThis, sha);

		assert.strictEqual(fakeThis.getWipForRepoAndStats.callCount, 0);
		assert.strictEqual(fakeThis._wipRefetches.has(sha), false);
	});

	test('fetches and fires when ready and visible', async () => {
		const fakeThis = createFakeRefetchThis();

		await runRefetch(fakeThis, sha);

		assert.strictEqual(fakeThis.getWipForRepoAndStats.callCount, 1);
		assert.strictEqual(fakeThis.context.fireWipRefetched.callCount, 1);
		// Every channel that serves the client directly must invalidate the tick's content dedup, or a later
		// push carrying this same content is suppressed as "identical".
		assert.strictEqual(fakeThis.onWipServedOutOfBand.callCount, 1);
	});
});

suite('rebaseWorktreeEnrichment Test Suite', () => {
	const primary = 'wip:/repo';
	const localOnly = 'wip:/local-only';
	const tracked = 'wip:/tracked';
	const removed = 'wip:/removed';
	const added = 'wip:/added';

	const probe = {
		repoPath: '/repo',
		wipRowsById: { [primary]: {}, [localOnly]: {}, [tracked]: {}, [removed]: {} },
		wipStateById: {
			[localOnly]: { hasChanges: true, hasUnpushed: true },
			[tracked]: { hasChanges: false, ahead: 3, hasUnpushed: true },
			[removed]: { hasChanges: true, hasUnpushed: true },
		},
	} as unknown as GraphWorktreeEnrichment;

	const tick = {
		repoPath: '/repo',
		wipRowsById: { [primary]: {}, [localOnly]: {}, [tracked]: { label: 'newer' }, [added]: {} },
		wipStateById: {
			[primary]: {
				workDirStats: { added: 1, deleted: 0, modified: 0, renamed: 0 },
				hasConflicts: false,
				conflictsCount: 0,
				ahead: 1,
				hasUnpushed: true,
			},
			[localOnly]: {},
			[tracked]: { ahead: 0, hasUnpushed: false },
			[added]: {},
		},
		wip: undefined,
	} as unknown as GraphWorkingTreeChange;

	test('takes the newer topology and keeps only the probed bits the tick does not carry', () => {
		const rebased = rebaseWorktreeEnrichment(probe, tick);

		assert.strictEqual(rebased.wipRowsById, tick.wipRowsById);
		assert.deepStrictEqual(rebased.wipStateById, {
			[primary]: { ahead: 1, hasUnpushed: true },
			[localOnly]: { hasChanges: true, hasUnpushed: true },
			[tracked]: { ahead: 0, hasUnpushed: false, hasChanges: false },
			[added]: {},
		});
	});
});
