import * as assert from 'assert';
import { createRpcEvent } from '../../../rpc/eventVisibilityBuffer.js';
import type { GraphFiltersState } from '../graphService.js';
import { GraphWebviewProvider } from '../graphWebview.js';

suite('GraphWebviewProvider filters', () => {
	const proto = GraphWebviewProvider.prototype;

	type Harness = Record<string, unknown>;

	function priv<T>(name: string): T {
		return Reflect.get(proto, name) as T;
	}

	function snapshot(tag: string): GraphFiltersState {
		return {
			branchesVisibility: 'current',
			excludeRefs: {},
			excludeTypes: {},
			includeOnlyRefs: { [tag]: {} },
		} as unknown as GraphFiltersState;
	}

	suite('getIncludedRefs', () => {
		const getIncludedRefs =
			priv<
				(
					this: Harness,
					filters: unknown,
					graph: unknown,
				) => Promise<{ refs: Record<string, unknown>; continuation?: unknown }>
			>('getIncludedRefs');

		const main = {
			id: 'repo|refs/heads/main',
			name: 'main',
			repoPath: '/repo',
			sha: 'a'.repeat(40),
			current: true,
			remote: false,
			remoteName: 'origin',
			upstream: { name: 'origin/main', missing: false, local: false },
		};
		const graph = { branches: new Map([['main', main]]), remotes: new Map() };

		function createHarness(virtual: boolean): Harness {
			const harness = Object.create(proto) as Harness;
			harness._repository = { virtual: virtual };
			harness._cancellations = new Map();
			harness._includedRefTipShas = ['stale'];
			return harness;
		}

		test('a virtual repo includes no refs and clears the tip shas', async () => {
			const harness = createHarness(true);

			const result = await getIncludedRefs.call(harness, { branchesVisibility: 'current' }, graph);

			assert.deepStrictEqual(result.refs, {});
			assert.strictEqual(harness._includedRefTipShas, undefined);
		});

		test('a non-virtual repo in current mode includes the branch and its upstream', async () => {
			const harness = createHarness(false);

			const result = await getIncludedRefs.call(harness, { branchesVisibility: 'current' }, graph);

			assert.deepStrictEqual(
				Object.values(result.refs).map(r => (r as { name: string }).name),
				['main', 'main'],
			);
			assert.deepStrictEqual(harness._includedRefTipShas, [main.sha]);
		});
	});

	suite('filters snapshot replay', () => {
		const fireFiltersChanged =
			priv<(this: Harness, includeOnlyRefs?: unknown) => Promise<void>>('fireFiltersChanged');
		const runFireFiltersChanged = priv<(this: Harness) => Promise<void>>('runFireFiltersChanged');
		const resetRepositoryState = priv<(this: Harness) => void>('resetRepositoryState');

		function createHarness(getFiltersState: () => Promise<GraphFiltersState>): Harness {
			const harness = Object.create(proto) as Harness;
			harness._repository = { path: '/repo-a' };
			harness._filtersChangedEvent = createRpcEvent<GraphFiltersState>('filtersChanged', 'save-last');
			harness.getFiltersState = getFiltersState;
			harness._filtersChangedNotify = { run: () => runFireFiltersChanged.call(harness) };
			harness._data = {
				resetStateNotify: () => {},
				clearStateFreshnessRetryTimer: () => {},
				setGraph: () => {},
			};
			harness._producers = { setLastSentBranchState: () => {} };
			harness._inspect = { resetCaches: () => {} };
			harness.invalidateScopeAnchors = () => {};
			return harness;
		}

		// KEEP: mirrors the replay argument `getRpcServices` passes to `_filtersChangedEvent.subscribe`
		function subscribe(harness: Harness): GraphFiltersState[] {
			const received: GraphFiltersState[] = [];
			const event = harness._filtersChangedEvent as ReturnType<typeof createRpcEvent<GraphFiltersState>>;
			void event.subscribe(
				undefined,
				undefined,
				() => harness._lastFiltersState as GraphFiltersState | undefined,
			)(s => received.push(s));
			return received;
		}

		test('a snapshot fired before anyone subscribes is replayed to a late subscriber', async () => {
			const state = snapshot('a');
			const harness = createHarness(() => Promise.resolve(state));

			await fireFiltersChanged.call(harness);
			const received = subscribe(harness);

			assert.deepStrictEqual(received, [state]);
		});

		test('a two-phase snapshot replaces the stored one', async () => {
			const first = snapshot('first');
			const second = snapshot('second');
			const harness = createHarness(() => Promise.resolve(first));
			harness.getFiltersState = (refs?: unknown) => Promise.resolve(refs != null ? second : first);

			await fireFiltersChanged.call(harness);
			await fireFiltersChanged.call(harness, { x: {} });

			assert.deepStrictEqual(subscribe(harness), [second]);
		});

		test('nothing is replayed after a repository reset', async () => {
			const harness = createHarness(() => Promise.resolve(snapshot('a')));

			await fireFiltersChanged.call(harness);
			resetRepositoryState.call(harness);

			assert.deepStrictEqual(subscribe(harness), []);
		});

		test('a snapshot that finishes after the repository changed is neither stored nor fired', async () => {
			let release!: () => void;
			const gate = new Promise<void>(resolve => (release = resolve));
			const harness = createHarness(async () => {
				await gate;
				return snapshot('stale');
			});
			const live = subscribe(harness);

			const pending = runFireFiltersChanged.call(harness);
			harness._repository = { path: '/repo-b' };
			release();
			await pending;

			assert.deepStrictEqual(live, []);
			assert.deepStrictEqual(subscribe(harness), []);
		});
	});
});
