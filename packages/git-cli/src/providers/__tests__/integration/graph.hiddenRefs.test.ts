import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import type { GitGraph, GraphIncrementalSeed, IncrementalGraphOutcome } from '@gitlens/git/models/graph.js';
import { normalizeHiddenRefPatterns } from '@gitlens/git/utils/hiddenRefs.utils.js';
import { assertGraphsEquivalent, FlagsRowProcessor } from './graphEquivalence.js';
import type { TestRepo } from './helpers.js';
import {
	addEmptyCommits,
	checkout,
	createBranchAt,
	createStash,
	createTestRepo,
	deleteBranch,
	getHeadSha,
	mergeBranch,
	revParse,
} from './helpers.js';

const pageSize = 5;

function createCheckpoint(repoPath: string, ref: string, parent: string, message: string, date: string): string {
	const env = { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
	const sha = execFileSync('git', ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], {
		cwd: repoPath,
		encoding: 'utf-8',
		env: env,
	}).trim();
	execFileSync('git', ['update-ref', ref, sha], { cwd: repoPath, stdio: 'pipe' });
	return sha;
}

function createHiddenRefsRepo(hiddenRefPatterns: Record<string, boolean>): TestRepo {
	return createTestRepo({ config: { commits: {}, hiddenRefPatterns: hiddenRefPatterns } });
}

function rowShas(graph: GitGraph): string[] {
	return graph.rows.map(r => r.sha);
}

async function assertMatchesFreshWalkWithNextPage(
	repo: TestRepo,
	actual: GitGraph,
	actualMore: () => Promise<GitGraph>,
) {
	repo.provider.cache.clearCaches(repo.path);
	const fresh = await repo.provider.graph.getGraph(repo.path, undefined, {
		rowProcessor: new FlagsRowProcessor(),
		limit: pageSize,
	});
	assertGraphsEquivalent(fresh, actual);

	const freshPage = await fresh.more!(pageSize);
	assert.ok(freshPage != null, 'the fresh walk pages');
	assertGraphsEquivalent(freshPage, await actualMore());
}

suite('Graph hidden ref patterns', () => {
	test('the first walk and a more() page spawn with identical argv and stdin', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true, 'refs/prefetch': true });
		try {
			addEmptyCommits(repo.path, 12, 'a');
			createStash(repo.path, 'wip');

			const walks: { args: string[]; stdin: unknown }[] = [];
			const stream = repo.provider.git.stream.bind(repo.provider.git);
			repo.provider.git.stream = ((options: { stdin?: unknown }, ...args: (string | undefined)[]) => {
				const defined = args.filter((a): a is string => a != null);
				if (defined[0] === 'log' && defined.includes('--all')) {
					walks.push({ args: defined, stdin: options.stdin });
				}
				return (stream as (...a: unknown[]) => AsyncGenerator<string>)(options, ...args);
			}) as typeof repo.provider.git.stream;

			try {
				const graph = await repo.provider.graph.getGraph(repo.path, undefined, {
					rowProcessor: new FlagsRowProcessor(),
					limit: pageSize,
				});
				assert.strictEqual(graph.paging?.hasMore, true, 'the window pages');
				await graph.more!(pageSize);
			} finally {
				repo.provider.git.stream = stream;
			}

			assert.strictEqual(walks.length, 2, 'one first walk and one page');
			const [first, page] = walks;
			assert.deepStrictEqual(
				page.args.filter(a => !a.startsWith('--skip=')),
				first.args,
				'the page reuses the first walk argv',
			);
			assert.ok(
				page.args.some(a => a.startsWith('--skip=')),
				'the page continues from a skip cursor',
			);
			assert.strictEqual(page.stdin, first.stdin, 'the page reuses the first walk stdin');
			assert.ok(typeof first.stdin === 'string' && first.stdin.length > 0, 'the stash rides stdin');

			const all = first.args.indexOf('--all');
			assert.deepStrictEqual(
				first.args.slice(all - 3, all),
				['--exclude=refs/agents/*', '--exclude=refs/prefetch', '--exclude=refs/prefetch/*'],
				'the exclusions sit immediately before --all',
			);
		} finally {
			repo.cleanup();
		}
	});

	test('a seed walked under different exclusions falls back to a full walk', async () => {
		const hidden: Record<string, boolean> = { 'refs/agents/*': true };
		const repo = createHiddenRefsRepo(hidden);
		try {
			addEmptyCommits(repo.path, 8, 'b');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const rowProcessor = new FlagsRowProcessor();

			const pre = await repo.provider.graph.getGraph(repo.path, undefined, { rowProcessor: rowProcessor });
			assert.ok(!rowShas(pre).includes(checkpoint), 'the checkpoint is hidden');

			const seed: GraphIncrementalSeed = {
				rows: pre.rows,
				tips: pre.refTips!,
				ordering: 'date',
				reachability: pre.reachability,
				rowsStats: pre.rowsStats,
				hasMore: pre.paging?.hasMore,
				onlyFollowFirstParent: false,
				hiddenRefsKey: normalizeHiddenRefPatterns(hidden).key,
				shallowBoundary: pre.shallowBoundary,
				decorationFingerprint: pre.decorationFingerprint,
			};

			hidden['refs/agents/*'] = false;
			repo.provider.cache.clearCaches(repo.path);

			const expected = await repo.provider.graph.getGraph(repo.path, undefined, { rowProcessor: rowProcessor });
			assert.ok(rowShas(expected).includes(checkpoint), 'the checkpoint is shown once un-hidden');

			let outcome: IncrementalGraphOutcome | undefined;
			const actual = await repo.provider.graph.getGraph(repo.path, undefined, {
				rowProcessor: rowProcessor,
				incrementalSeed: seed,
				reachabilitySeed: pre.reachability,
				onIncrementalResult: o => {
					outcome = o;
				},
			});

			assert.deepStrictEqual(outcome, { path: 'fallback', reason: 'hidden-refs-changed' });
			assertGraphsEquivalent(expected, actual);
		} finally {
			repo.cleanup();
		}
	});

	test('turning a pattern off re-walks the session and matches a fresh walk, including the next page', async () => {
		const hidden: Record<string, boolean> = { 'refs/agents/*': true };
		const repo = createHiddenRefsRepo(hidden);
		try {
			addEmptyCommits(repo.path, 12, 'c');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const session = await repo.provider.graph.openGraphSession(repo.path, {
				rowProcessor: new FlagsRowProcessor(),
				limit: pageSize,
			});
			assert.ok(!session.window.some(r => r.sha === checkpoint), 'the checkpoint starts hidden');

			hidden['refs/agents/*'] = false;
			repo.provider.cache.clearCaches(repo.path);
			const result = await session.refresh({ limit: pageSize });

			assert.strictEqual(result.path, 'full', 'a changed exclusion set never reuses the prior rows');
			assert.strictEqual(session.window[0].sha, checkpoint, 'the un-hidden checkpoint heads the window');
			await assertMatchesFreshWalkWithNextPage(repo, session.current, async () => {
				assert.strictEqual(await session.more(pageSize), 'added');
				return session.current;
			});
		} finally {
			repo.cleanup();
		}
	});

	test('turning a pattern on re-walks the session and matches a fresh walk, including the next page', async () => {
		const hidden: Record<string, boolean> = {};
		const repo = createHiddenRefsRepo(hidden);
		try {
			addEmptyCommits(repo.path, 12, 'd');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const session = await repo.provider.graph.openGraphSession(repo.path, {
				rowProcessor: new FlagsRowProcessor(),
				limit: pageSize,
			});
			assert.strictEqual(session.window[0].sha, checkpoint, 'the checkpoint starts shown');

			hidden['refs/agents/*'] = true;
			repo.provider.cache.clearCaches(repo.path);
			const result = await session.refresh({ limit: pageSize });

			assert.strictEqual(result.path, 'full', 'a changed exclusion set never reuses the prior rows');
			assert.ok(!session.window.some(r => r.sha === checkpoint), 'the checkpoint is hidden');
			await assertMatchesFreshWalkWithNextPage(repo, session.current, async () => {
				assert.strictEqual(await session.more(pageSize), 'added');
				return session.current;
			});
		} finally {
			repo.cleanup();
		}
	});

	test('a new checkpoint under unchanged patterns keeps the fast path and matches a fresh walk, including the next page', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 12, 'e');
			const session = await repo.provider.graph.openGraphSession(repo.path, {
				rowProcessor: new FlagsRowProcessor(),
				limit: pageSize,
			});

			const head = getHeadSha(repo.path);
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				head,
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			execFileSync('git', ['update-ref', 'refs/agents/session/at-head', head], {
				cwd: repo.path,
				stdio: 'pipe',
			});
			repo.provider.cache.clearCaches(repo.path);
			const result = await session.refresh({ limit: pageSize });

			assert.strictEqual(result.path, 'fast', 'a hidden checkpoint moves no visible ref');
			assert.strictEqual(result.added, 0, 'the hidden checkpoint is never enumerated');
			assert.ok(!session.window.some(r => r.sha === checkpoint), 'the checkpoint stays hidden');
			await assertMatchesFreshWalkWithNextPage(repo, session.current, async () => {
				assert.strictEqual(await session.more(pageSize), 'added');
				return session.current;
			});
		} finally {
			repo.cleanup();
		}
	});
});

suite('Graph hidden commit probe', () => {
	async function openSession(repo: TestRepo) {
		return repo.provider.graph.openGraphSession(repo.path, { rowProcessor: new FlagsRowProcessor(), limit: 5 });
	}

	test('a reachable deep commit with several stashes is visible', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 2, 'deep');
			const deep = getHeadSha(repo.path);
			addEmptyCommits(repo.path, 30, 'f');
			createStash(repo.path, 'one');
			createStash(repo.path, 'two');
			createStash(repo.path, 'three');
			const session = await openSession(repo);
			assert.ok(!session.window.some(r => r.sha === deep), 'the deep commit is outside the first window');

			assert.deepStrictEqual(await session.getCommitVisibility!(deep), { status: 'visible' });
			assert.deepStrictEqual(await session.getCommitVisibility!(revParse(repo.path, 'stash@{2}')), {
				status: 'visible',
			});
		} finally {
			repo.cleanup();
		}
	});

	test('a checkpoint-only commit is hidden by the pattern that holds it', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true, 'refs/prefetch': true });
		try {
			addEmptyCommits(repo.path, 3, 'g');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2001-01-01T00:00:00Z',
			);
			const prefetched = createCheckpoint(
				repo.path,
				'refs/prefetch/remotes/origin/main',
				getHeadSha(repo.path),
				'prefetched',
				'2001-01-01T00:00:00Z',
			);
			createStash(repo.path, 'newer than the checkpoints');
			const session = await openSession(repo);

			assert.deepStrictEqual(await session.getCommitVisibility!(checkpoint), {
				status: 'hidden',
				pattern: 'refs/agents/*',
			});
			assert.deepStrictEqual(await session.getCommitVisibility!(prefetched), {
				status: 'hidden',
				pattern: 'refs/prefetch',
			});
		} finally {
			repo.cleanup();
		}
	});

	test('a ref matched by two patterns is hidden with no single pattern to drop', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true, 'refs/agents/session': true });
		try {
			addEmptyCommits(repo.path, 3, 'h');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const session = await openSession(repo);

			assert.deepStrictEqual(await session.getCommitVisibility!(checkpoint), { status: 'hidden' });
		} finally {
			repo.cleanup();
		}
	});

	test('a dangling commit is outside the walk', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 3, 'i');
			const dangling = execFileSync('git', ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'dangling'], {
				cwd: repo.path,
				encoding: 'utf-8',
			}).trim();
			const session = await openSession(repo);

			assert.deepStrictEqual(await session.getCommitVisibility!(dangling), { status: 'outside' });
		} finally {
			repo.cleanup();
		}
	});

	test('a commit reachable only through a second parent is outside a first-parent walk', async function () {
		const repo = createTestRepo({
			config: {
				commits: {},
				graph: { onlyFollowFirstParent: true },
				hiddenRefPatterns: { 'refs/agents/*': true },
			},
		});
		try {
			if (!(await repo.provider.git.supports('git:rev-list:exclude-first-parent-only'))) {
				this.skip();
			}

			addEmptyCommits(repo.path, 2, 'j');
			createBranchAt(repo.path, 'side', 'HEAD', { checkout: true });
			addEmptyCommits(repo.path, 1, 'side');
			const sideOnly = getHeadSha(repo.path);
			checkout(repo.path, 'main');
			addEmptyCommits(repo.path, 1, 'main');
			mergeBranch(repo.path, 'side', 'merge side');
			deleteBranch(repo.path, 'side');
			const session = await openSession(repo);

			assert.deepStrictEqual(await session.getCommitVisibility!(sideOnly), { status: 'outside' });
		} finally {
			repo.cleanup();
		}
	});

	test('a blob or unknown object is missing', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 2, 'k');
			const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
				cwd: repo.path,
				encoding: 'utf-8',
				input: 'a blob\n',
			}).trim();
			const session = await openSession(repo);

			assert.deepStrictEqual(await session.getCommitVisibility!(blob), { status: 'missing' });
			assert.deepStrictEqual(await session.getCommitVisibility!('0123456789abcdef0123456789abcdef01234567'), {
				status: 'missing',
			});
		} finally {
			repo.cleanup();
		}
	});

	test('a commit held by many nested checkpoint refs is hidden, quickly', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 3, 'l');
			let parent = getHeadSha(repo.path);
			const chain: string[] = [];
			for (let i = 0; i < 20; i++) {
				parent = createCheckpoint(
					repo.path,
					`refs/agents/s/cp${i}`,
					parent,
					`checkpoint ${i}`,
					`2030-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
				);
				chain.push(parent);
			}
			let updates = '';
			for (let i = 0; i < 500; i++) {
				updates += `update refs/agents/session${i % 25}/nested/${i} ${chain[i % chain.length]}\n`;
			}
			execFileSync('git', ['update-ref', '--stdin'], { cwd: repo.path, input: updates, stdio: 'pipe' });
			const session = await openSession(repo);

			const start = performance.now();
			assert.deepStrictEqual(await session.getCommitVisibility!(chain[0]), {
				status: 'hidden',
				pattern: 'refs/agents/*',
			});
			const elapsed = performance.now() - start;
			assert.ok(elapsed < 2000, `probe took ${elapsed}ms`);
		} finally {
			repo.cleanup();
		}
	});

	test('the probe uses the session walk key, not live config', async () => {
		const hidden: Record<string, boolean> = { 'refs/agents/*': true };
		const repo = createHiddenRefsRepo(hidden);
		try {
			addEmptyCommits(repo.path, 3, 'm');
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				getHeadSha(repo.path),
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const session = await openSession(repo);

			hidden['refs/agents/*'] = false;
			assert.strictEqual((await session.getCommitVisibility!(checkpoint)).status, 'hidden');

			repo.provider.cache.clearCaches(repo.path);
			await session.refresh({ limit: 5 });
			assert.strictEqual((await session.getCommitVisibility!(checkpoint)).status, 'visible');
		} finally {
			repo.cleanup();
		}
	});

	test('a batch classifies only the unreachable commits', async () => {
		const repo = createHiddenRefsRepo({ 'refs/agents/*': true });
		try {
			addEmptyCommits(repo.path, 3, 'n');
			const visible = getHeadSha(repo.path);
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				visible,
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			createStash(repo.path, 'wip');
			const stash = revParse(repo.path, 'stash@{0}');
			const session = await openSession(repo);

			assert.deepStrictEqual(
				[...(await session.getUnreachableCommits!([visible, checkpoint, stash]))],
				[checkpoint],
			);
		} finally {
			repo.cleanup();
		}
	});

	test('a rebuild under new patterns drops an anchor they hide', async () => {
		const hidden: Record<string, boolean> = {};
		const repo = createHiddenRefsRepo(hidden);
		try {
			addEmptyCommits(repo.path, 3, 'o');
			const visible = getHeadSha(repo.path);
			const checkpoint = createCheckpoint(
				repo.path,
				'refs/agents/session/cp1',
				visible,
				'checkpoint',
				'2030-01-01T00:00:00Z',
			);
			const session = await openSession(repo);

			const revs: (string | undefined)[] = [];
			const getGraph = repo.provider.graph.getGraph.bind(repo.provider.graph);
			repo.provider.graph.getGraph = (repoPath, rev, ...rest) => {
				revs.push(rev);
				return getGraph(repoPath, rev, ...rest);
			};

			await session.refresh({ rev: checkpoint, limit: 5 });
			hidden['refs/agents/*'] = true;
			repo.provider.cache.clearCaches(repo.path);
			await session.refresh({ rev: checkpoint, limit: 5 });
			await session.refresh({ rev: visible, limit: 5 });
			hidden['refs/agents/*'] = false;
			repo.provider.cache.clearCaches(repo.path);
			await session.refresh({ rev: visible, limit: 5 });

			assert.deepStrictEqual(revs, [checkpoint, undefined, visible, visible]);
		} finally {
			repo.cleanup();
		}
	});
});
