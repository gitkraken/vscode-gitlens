import * as assert from 'assert';
import type * as sinon from 'sinon';
import type { GitGraph } from '@gitlens/git/models/graph.js';
import type { GitGraphSearch } from '@gitlens/git/models/graphSearch.js';
import type { GitGraphCommitVisibility, GitGraphSession } from '@gitlens/git/models/graphSession.js';
import { GraphDataController } from '../graphDataController.js';
import type { GraphSearchServiceContext } from '../graphSearchService.js';
import { buildGitGraphSearch, createSearchHarness } from './graphSearchServiceHarness.js';

suite('Graph hidden targets', () => {
	const proto = GraphDataController.prototype;

	function priv(t: object): Record<string, unknown> {
		return t as unknown as Record<string, unknown>;
	}

	function createFakeSession(options: {
		visibility?: Record<string, GitGraphCommitVisibility>;
		unreachable?: string[];
	}): {
		session: GitGraphSession;
		more: { limit: number | undefined; targetId: string | undefined }[];
		probed: string[];
	} {
		const more: { limit: number | undefined; targetId: string | undefined }[] = [];
		const probed: string[] = [];
		const session = {
			repoPath: '/repo',
			window: [],
			current: { ids: new Set<string>(), rows: [], paging: { hasMore: true } } as unknown as GitGraph,
			tainted: false,
			more: (limit?: number, targetId?: string) => {
				more.push({ limit: limit, targetId: targetId });
				return Promise.resolve('none' as const);
			},
			getCommitVisibility: (sha: string) => {
				probed.push(sha);
				return Promise.resolve(options.visibility?.[sha] ?? { status: 'visible' });
			},
			getUnreachableCommits: (shas: readonly string[]) =>
				Promise.resolve(new Set(shas.filter(sha => options.unreachable?.includes(sha)))),
		} as unknown as GitGraphSession;
		return { session: session, more: more, probed: probed };
	}

	function createFakeThis(session: GitGraphSession): GraphDataController {
		const fake = Object.create(proto) as GraphDataController;
		priv(fake)._graphSession = session;
		priv(fake)._graphLoading = undefined;
		priv(fake)._pendingRowsQuery = undefined;
		const sync = { hold: () => {}, release: () => {}, flush: () => Promise.resolve(), requireSnapshot: () => {} };
		priv(fake).context = {
			host: { sendTelemetryEvent: () => {} },
			getIncludedRefTipShas: () => undefined,
			getSync: () => sync,
			getSearch: () => undefined,
		};
		priv(fake).setGraph = () => {};
		priv(fake).notifyDidChangeRows = () => {};
		return fake;
	}

	test('an uncapped page toward a hidden target never walks', async () => {
		const id = 'a'.repeat(40);
		const { session, more, probed } = createFakeSession({ visibility: { [id]: { status: 'hidden' } } });

		const result = await proto.updateGraphWithMoreRows.call(createFakeThis(session), id, undefined, 0);

		assert.strictEqual(result, 'none');
		assert.deepStrictEqual(probed, [id]);
		assert.deepStrictEqual(more, []);
	});

	test('an uncapped page toward a visible target walks', async () => {
		const id = 'b'.repeat(40);
		const { session, more } = createFakeSession({});

		await proto.updateGraphWithMoreRows.call(createFakeThis(session), id, undefined, 0);

		assert.deepStrictEqual(more, [{ limit: 0, targetId: id }]);
	});

	test('a capped page is never probed', async () => {
		const id = 'c'.repeat(40);
		const { session, more, probed } = createFakeSession({ visibility: { [id]: { status: 'hidden' } } });

		await proto.updateGraphWithMoreRows.call(createFakeThis(session), id, undefined, 7);

		assert.deepStrictEqual(probed, []);
		assert.deepStrictEqual(more, [{ limit: 7, targetId: id }]);
	});

	test('loadRow reports a hidden target with its pattern', async () => {
		const id = 'd'.repeat(40);
		const { session, more } = createFakeSession({
			visibility: { [id]: { status: 'hidden', pattern: 'refs/agents/*' } },
		});

		const result = await proto.loadRow.call(createFakeThis(session), id);

		assert.deepStrictEqual(result, { id: undefined, reason: 'hiddenRefPattern', pattern: 'refs/agents/*' });
		assert.deepStrictEqual(more, []);
	});

	test('filter-mode search paging targets the last reachable result', async () => {
		const [first, reachable, hidden] = ['e', 'f', 'g'].map(c => c.repeat(40));
		const { session, more } = createFakeSession({ unreachable: [hidden] });
		const search = {
			query: { query: 'x', filter: true },
			results: new Map([
				[first, { date: 3, i: 0 }],
				[reachable, { date: 2, i: 1 }],
				[hidden, { date: 1, i: 2 }],
			]),
			hasMore: false,
		} as unknown as GitGraphSearch;

		await proto.updateGraphWithMoreRows.call(createFakeThis(session), undefined, search);

		assert.deepStrictEqual(more, [{ limit: 0, targetId: reachable }]);
	});

	test('the first search result to page toward skips unreachable results', async () => {
		const harness = createSearchHarness({ graphIds: [] });
		const context = priv(harness.service).context as GraphSearchServiceContext;
		const session = context.getSession() as unknown as Record<string, unknown>;
		session.getUnreachableCommits = (shas: readonly string[]) => Promise.resolve(new Set([shas[0]]));
		const updateGraphWithMoreRows = context.updateGraphWithMoreRows as sinon.SinonStub;

		const search = buildGitGraphSearch({ query: 'x' }, [
			['hidden', { date: 2, i: 0 }],
			['shown', { date: 1, i: 1 }],
		]);
		const ensure = priv(harness.service).ensureSearchStartsInRange as (
			graph: GitGraph,
			results: GitGraphSearch['results'],
		) => Promise<string | undefined>;
		await ensure.call(harness.service, context.getSession()!.current, search.results);

		assert.deepStrictEqual(updateGraphWithMoreRows.firstCall.args, ['shown', 0]);
	});
});
