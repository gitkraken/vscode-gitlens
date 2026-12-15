import * as assert from 'assert';
import { GraphWebviewProvider } from '../graphWebview.js';

suite('GraphWebviewProvider filters', () => {
	const proto = GraphWebviewProvider.prototype;

	type Harness = Record<string, unknown>;

	function priv<T>(name: string): T {
		return Reflect.get(proto, name) as T;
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
});
