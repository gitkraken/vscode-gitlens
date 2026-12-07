import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileUri } from '@gitlens/utils/uri.js';
import type { TestRepo } from './helpers.js';
import { createBranch, createProvider, createTestRepo, createWorktree, makeTempDir } from './helpers.js';

suite('CliGitProvider reads on a sparse-index checkout', () => {
	let repo: TestRepo;
	let provider: ReturnType<typeof createProvider>;
	let traceDir: string;
	let tracePath: string;
	const worktrees: { path: string; cleanup: () => void }[] = [];

	function write(relativePath: string, content = 'x\n'): void {
		const path = join(repo.path, relativePath);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}

	function git(...args: string[]): string {
		return execFileSync('git', args, { cwd: repo.path, stdio: 'pipe', encoding: 'utf8' });
	}

	function expandingCommands(): string[] {
		const argvBySid = new Map<string, string>();
		const expanded = new Set<string>();
		for (const line of readFileSync(tracePath, 'utf8').split('\n')) {
			if (!line) continue;

			const event = JSON.parse(line) as { event: string; sid: string; argv?: string[]; label?: string };
			if (event.event === 'start') {
				argvBySid.set(event.sid, event.argv?.join(' ') ?? '');
			} else if (event.label === 'ensure_full_index') {
				expanded.add(event.sid);
			}
		}
		return Array.from(expanded, sid => argvBySid.get(sid) ?? sid);
	}

	suiteSetup(async function () {
		const probe = createProvider();
		try {
			if (!(await probe.git.supports('git:ls-files:sparse'))) {
				this.skip();
			}
		} finally {
			probe.dispose();
		}
	});

	setup(() => {
		traceDir = makeTempDir('gitlens-trace-');
		tracePath = join(traceDir, 'trace2.json');
		repo = createTestRepo();
		provider = createProvider({
			gitOptions: {
				env: {
					HOME: join(repo.path, '.git'),
					XDG_CONFIG_HOME: join(repo.path, '.git'),
					GIT_CONFIG_GLOBAL: undefined,
					GIT_CONFIG_SYSTEM: undefined,
					GIT_CONFIG_NOSYSTEM: '1',
					GIT_TRACE2_EVENT: tracePath,
				},
			},
		});

		const excludesFile = join(repo.path, '.git', 'test-excludes');
		writeFileSync(excludesFile, '');
		git('config', 'core.excludesFile', excludesFile);

		write('.gitignore', '*.log\n');
		write('in/a.txt');
		write('in/.gitignore', '/local.tmp\n');
		write('out/sub/b.txt');
		write('out/.gitignore', '/skip.tmp\n');
		write('out/sub/tracked.log');
		git('add', '-f', '.');
		git('commit', '-m', 'Add files');
		git('sparse-checkout', 'init', '--cone', '--sparse-index');
		git('sparse-checkout', 'set', 'in');
		assert.ok(git('ls-files', '--sparse').split('\n').includes('out/'), 'the index should be sparse');
	});

	teardown(() => {
		provider.dispose();
		for (const wt of worktrees.splice(0)) {
			wt.cleanup();
		}
		repo.cleanup();
		rmSync(traceDir, { recursive: true, force: true });
	});

	function useFullIndex(): void {
		git('sparse-checkout', 'init', '--cone', '--no-sparse-index');
		git('sparse-checkout', 'set', 'in');
	}

	test('getGitIgnoreWatchInputs gives none while the index is sparse, as listing protected paths expands it', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };

		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
		assert.deepStrictEqual(expandingCommands(), []);

		useFullIndex();
		const inputs = await provider.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true });
		assert.ok(inputs != null);
		assert.deepStrictEqual(inputs.protectedPaths, ['out/sub/tracked.log']);
		assert.ok(inputs.configWatchPaths?.includes(join(repo.path, '.git', 'config.worktree')));
	});

	test('getGitIgnoreWatchInputs honours a core.excludesFile set in config.worktree', async () => {
		useFullIndex();
		const excludesFile = join(repo.path, '.git', 'worktree-excludes');
		git('config', '--worktree', 'core.excludesFile', excludesFile);

		const inputs = await provider.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) });

		assert.strictEqual(inputs?.excludesFilePath, excludesFile);
	});

	test('getGitIgnoreWatchInputs reads and watches a linked checkout’s own config.worktree', async () => {
		useFullIndex();
		const mainExcludes = join(repo.path, '.git', 'main-excludes');
		const linkedExcludes = join(repo.path, '.git', 'linked-excludes');
		git('config', '--worktree', 'core.excludesFile', mainExcludes);
		createBranch(repo.path, 'linked');
		const linked = createWorktree(repo.path, 'linked');
		worktrees.push(linked);
		execFileSync('git', ['config', '--worktree', 'core.excludesFile', linkedExcludes], {
			cwd: linked.path,
			stdio: 'pipe',
		});
		const mainGitDir = await provider.config.getGitDir(repo.path);
		const linkedGitDir = await provider.config.getGitDir(linked.path);
		provider.cache.registerRepoPath(fileUri(repo.path), mainGitDir);
		provider.cache.registerRepoPath(fileUri(linked.path), linkedGitDir);

		const main = await provider.getGitIgnoreWatchInputs(repo.path, mainGitDir);
		const inputs = await provider.getGitIgnoreWatchInputs(linked.path, linkedGitDir);

		assert.strictEqual(main?.excludesFilePath, mainExcludes);
		assert.strictEqual(inputs?.excludesFilePath, linkedExcludes);
		assert.ok(inputs?.configWatchPaths?.includes(join(repo.path, '.git', 'worktrees', 'wt', 'config.worktree')));
		assert.ok(!inputs?.configWatchPaths?.includes(join(repo.path, '.git', 'config.worktree')));

		execFileSync('git', ['config', '--worktree', 'include.path', 'unwatched-config'], { cwd: linked.path });
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(linked.path, linkedGitDir), undefined);
	});

	test('getGitIgnoreWatchInputs leaves a linked checkout unaffected by the main checkout’s config.worktree', async () => {
		useFullIndex();
		createBranch(repo.path, 'linked');
		const linked = createWorktree(repo.path, 'linked');
		worktrees.push(linked);
		git('config', '--worktree', 'include.path', 'unwatched-config');
		const mainGitDir = await provider.config.getGitDir(repo.path);
		const linkedGitDir = await provider.config.getGitDir(linked.path);
		provider.cache.registerRepoPath(fileUri(repo.path), mainGitDir);
		provider.cache.registerRepoPath(fileUri(linked.path), linkedGitDir);

		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, mainGitDir), undefined);
		assert.ok((await provider.getGitIgnoreWatchInputs(linked.path, linkedGitDir)) != null);
	});

	test('getGitIgnoreWatchInputs gives up on config that follows the checked-out branch', async () => {
		useFullIndex();
		git('config', 'includeIf.onbranch:main.path', join(repo.path, '.git', 'main-config'));

		assert.strictEqual(
			await provider.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) }),
			undefined,
		);
	});

	test('the .gitignore listing leaves the sparse index alone', async () => {
		const filter = provider.getIgnoreFilter(repo.path);
		await filter.ready();
		write('in/local.tmp');

		assert.ok(filter.isIgnored('in/local.tmp'));
		const listed = expandingCommands().filter(c => c.includes('--others'));
		assert.deepStrictEqual(listed, []);
	});

	test('the conflicted-file reads leave the sparse index alone', async () => {
		git('checkout', '-b', 'other');
		write('in/a.txt', 'other\n');
		git('commit', '-am', 'Other');
		git('checkout', 'main');
		write('in/a.txt', 'main\n');
		git('commit', '-am', 'Main');
		try {
			git('merge', '--no-ff', 'other');
		} catch {}

		const files = await provider.status.getConflictingFiles(repo.path);
		assert.deepStrictEqual(
			files.map(f => f.path),
			['in/a.txt'],
		);
		assert.strictEqual(await provider.status.hasConflictingFiles(repo.path), true);
		assert.deepStrictEqual(
			expandingCommands().filter(c => c.includes('--unmerged')),
			[],
		);
	});
});
