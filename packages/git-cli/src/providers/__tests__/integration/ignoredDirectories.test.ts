import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FileWatchEvent } from '@gitlens/git/watching/provider.js';
import { createDisposable } from '@gitlens/utils/disposable.js';
import { defer, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import { fileUri } from '@gitlens/utils/uri.js';
import { createCliGitService } from '../../../service.js';
import type { TestRepo } from './helpers.js';
import { createBranch, createProvider, createTestRepo, createWorktree } from './helpers.js';

suite('CliGitProvider getIgnoredDirectories', () => {
	let repo: TestRepo;

	function write(relativePath: string, content = 'x\n'): void {
		const path = join(repo.path, relativePath);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}

	function git(...args: string[]): void {
		execFileSync('git', args, { cwd: repo.path, stdio: 'pipe' });
	}

	suiteSetup(() => {
		repo = createTestRepo();

		// A repo-local core.excludesFile keeps the user's global excludes out of the result
		const excludesFile = join(repo.path, '.git', 'test-excludes');
		writeFileSync(excludesFile, '');
		git('config', 'core.excludesFile', excludesFile);

		write('.gitignore', '/dist/\n*.log\nbuild/\n/\\[id\\]/\n/tracked/\n');
		write('pkg/.gitignore', '/out\n');
		git('add', '.gitignore', 'pkg/.gitignore');
		write('tracked/sub/keep.js');
		git('add', '-f', 'tracked/sub/keep.js');
		git('commit', '-m', 'Add ignore files');

		// Matched by a rule
		write('dist/a.js');
		write('pkg/out/b.js');
		write('build/x.js');
		write('build/cache/y.js');
		write('[id]/z.js');
		write('tracked/untracked.js');
		// Contents all ignored, but no rule matches the directory itself
		write('logs/a.log');
		write('logs/b.log');
		// Has a file git doesn't ignore
		write('src/index.ts');
		write('src/debug.log');
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('returns the directories a rule matches, including nested ones', async () => {
		const result = await repo.provider.getIgnoredDirectories(repo.path);

		assert.ok(result.includes('dist'), 'dist');
		assert.ok(result.includes('pkg/out'), 'pkg/out');
	});

	test('does not return a directory whose contents are all ignored but which no rule matches', async () => {
		const result = await repo.provider.getIgnoredDirectories(repo.path);

		assert.ok(!result.includes('logs'), 'logs');
		assert.ok(!result.includes('src'), 'src');
	});

	test('keeps a directory with tracked content out of the pruning set even if its rule matches', async () => {
		const filter = repo.provider.getIgnoreFilter(repo.path);
		await filter.ready();
		assert.ok(filter.isIgnored('tracked/sub/keep.js'));
		assert.ok(
			!(await repo.provider.getIgnoredPaths(repo.path, ['tracked/sub/keep.js'])).has('tracked/sub/keep.js'),
		);
		assert.ok(!(await repo.provider.getIgnoredDirectories(repo.path)).includes('tracked'));
	});

	test('collapses nested entries into the outermost ignored directory', async () => {
		const result = await repo.provider.getIgnoredDirectories(repo.path);

		assert.ok(result.includes('build'), 'build');
		assert.ok(!result.includes('build/cache'), 'build/cache');
	});

	test('drops a directory whose name contains glob metacharacters', async () => {
		const result = await repo.provider.getIgnoredDirectories(repo.path);

		// The fixture is ignored by git, so its absence is the filter's doing
		execFileSync('git', ['check-ignore', '-q', '[id]/z.js'], { cwd: repo.path });
		assert.ok(!result.some(d => d.includes('[')), '[id]');
	});

	test('returns the entries sorted, and nothing else', async () => {
		const result = await repo.provider.getIgnoredDirectories(repo.path);

		assert.deepStrictEqual(result, ['build', 'dist', 'pkg/out']);
	});

	test('returns an empty set when no directory is ignored', async () => {
		const clean = createTestRepo();
		try {
			const result = await clean.provider.getIgnoredDirectories(clean.path);
			assert.deepStrictEqual(result, []);
		} finally {
			clean.cleanup();
		}
	});
});

suite('CliGitProvider working-tree ignore events', () => {
	test('delivers tracked edits beneath an ignored directory and at the root while filtering an ignored sibling', async function () {
		this.timeout(5_000);
		const repo = createTestRepo();
		try {
			const tracked = join(repo.path, 'assets', 'tracked.txt');
			const generated = join(repo.path, 'assets', 'generated.txt');
			const rootTracked = join(repo.path, 'root.log');
			const gitDir = { uri: fileUri(join(repo.path, '.git')) };
			mkdirSync(dirname(tracked));
			writeFileSync(tracked, 'before\n');
			writeFileSync(rootTracked, 'before\n');
			execFileSync('git', ['add', '-f', 'assets/tracked.txt', 'root.log'], { cwd: repo.path, stdio: 'pipe' });
			execFileSync('git', ['commit', '-m', 'Track an asset'], { cwd: repo.path, stdio: 'pipe' });
			writeFileSync(join(repo.path, '.gitignore'), 'assets/\n*.log\n');
			writeFileSync(generated, 'generated\n');
			assert.deepStrictEqual(
				await repo.provider.getIgnoredPaths(repo.path, [
					'assets/tracked.txt',
					'assets/generated.txt',
					'root.log',
				]),
				new Set(['assets/generated.txt']),
			);

			let emit: ((event: FileWatchEvent) => void) | undefined;
			using service = createCliGitService({
				context: repo.provider.context,
				watchingProvider: {
					createWatcher: (_basePath, pattern, onEvent) => {
						if (pattern === '**') {
							emit = onEvent;
						}
						return createDisposable(() => {});
					},
				},
			});
			const handle = service.watchService?.watch(repo.path, gitDir);
			assert.ok(handle != null);
			using subscription = handle.session.subscribeToWorkingTree({ delayMs: 0 });
			assert.ok(emit != null);

			const seen = new Set<string>();
			const trackedChange = defer<void>();
			const liveChange = defer<void>();
			using listener = subscription.onDidChangeWorkingTree(event => {
				for (const path of event.paths) {
					seen.add(path);
				}
				if (seen.has(tracked)) {
					trackedChange.fulfill();
				}
				if (seen.has(rootTracked)) {
					liveChange.fulfill();
				}
			});
			writeFileSync(tracked, 'after\n');
			emit({ path: generated, reason: 'create' });
			emit({ path: tracked, reason: 'change' });

			assert.ok(
				!(await pauseOnCancelOrTimeout(trackedChange.promise, undefined, 2_000)).paused,
				'tracked edit was not delivered',
			);
			assert.deepStrictEqual([...seen], [tracked]);

			writeFileSync(rootTracked, 'after\n');
			writeFileSync(generated, 'regenerated\n');
			emit({ path: generated, reason: 'change' });
			emit({ path: rootTracked, reason: 'change' });
			assert.ok(
				!(await pauseOnCancelOrTimeout(liveChange.promise, undefined, 2_000)).paused,
				'tracked edit was not delivered',
			);
			assert.deepStrictEqual([...seen], [tracked, rootTracked]);
			handle.dispose();
		} finally {
			repo.cleanup();
		}
	});
});

suite('CliGitProvider native Git ignore inputs', () => {
	let repo: TestRepo;
	let provider: ReturnType<typeof createProvider>;

	setup(() => {
		repo = createTestRepo();
		provider = createProvider({
			gitOptions: {
				env: {
					HOME: join(repo.path, '.git'),
					XDG_CONFIG_HOME: join(repo.path, '.git'),
					GIT_CONFIG_GLOBAL: undefined,
					GIT_CONFIG_SYSTEM: undefined,
					GIT_CONFIG_NOSYSTEM: '1',
				},
			},
		});
	});

	teardown(() => {
		provider.dispose();
		repo.cleanup();
	});

	function config(...args: string[]): void {
		execFileSync('git', ['config', '--local', ...args], { cwd: repo.path, stdio: 'pipe' });
	}

	test('declines delegation when an ignored nested file enters the index', async () => {
		config('core.ignorecase', 'false');
		config('core.excludesFile', 'user-ignores');
		writeFileSync(join(repo.path, 'user-ignores'), '/build/\n');
		const nested = join(repo.path, 'build', 'nested');
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(nested, 'keep.js'), 'x\n');
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };

		const before = await provider.getGitIgnoreWatchInputs(repo.path, gitDir);
		assert.deepStrictEqual(before, {
			infoExcludePath: join(repo.path, '.git', 'info', 'exclude'),
			excludesFilePath: join(repo.path, 'user-ignores'),
			ignoreCase: false,
			protectedDirectories: [],
		});
		const filter = provider.getIgnoreFilter(repo.path);
		await filter.ready();
		assert.ok(filter.isIgnored('build/nested/keep.js'));

		execFileSync('git', ['add', '-f', 'build/nested/keep.js'], { cwd: repo.path, stdio: 'pipe' });
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
		assert.strictEqual(
			await provider.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true }),
			undefined,
		);

		config('core.excludesFile', 'new-user-ignores');
		const verified = await provider.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true });
		await filter.refresh();
		assert.strictEqual(verified?.excludesFilePath, join(repo.path, 'new-user-ignores'));
		assert.deepStrictEqual(verified?.protectedDirectories, []);
		assert.ok(!filter.isIgnored('build/nested/keep.js'));
	});

	test('declines delegation at startup for a tracked file ignored at the checkout root', async () => {
		writeFileSync(join(repo.path, '.gitignore'), '/keep.js\n');
		writeFileSync(join(repo.path, 'keep.js'), 'x\n');
		execFileSync('git', ['add', '-f', 'keep.js'], { cwd: repo.path, stdio: 'pipe' });
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };

		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
	});

	test('uses a linked checkout’s common exclude file and its own index', async () => {
		writeFileSync(join(repo.path, '.git', 'info', 'exclude'), 'linked-only/\n');
		createBranch(repo.path, 'linked');
		const linked = createWorktree(repo.path, 'linked');
		try {
			const folder = join(linked.path, 'linked-only');
			mkdirSync(folder);
			writeFileSync(join(folder, 'keep.js'), 'x\n');
			const gitDir = await provider.config.getGitDir(linked.path);
			const resolved = await provider.getGitIgnoreWatchInputs(linked.path, gitDir);
			assert.strictEqual(resolved?.infoExcludePath, join(repo.path, '.git', 'info', 'exclude'));

			execFileSync('git', ['add', '-f', 'linked-only/keep.js'], { cwd: linked.path, stdio: 'pipe' });
			assert.strictEqual(await provider.getGitIgnoreWatchInputs(linked.path, gitDir), undefined);
			assert.deepStrictEqual(
				await provider.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) }),
				resolved,
			);
		} finally {
			linked.cleanup();
		}
	});

	test('declines included config and checkout-local config sources', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		config('include.path', 'unwatched-config');
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);

		config('--unset', 'include.path');
		config('extensions.worktreeConfig', 'true');
		provider.cache.onRepositoryChanged(repo.path, ['config']);
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
	});

	test('distinguishes an unreadable config from unset ignore settings', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		config('core.ignorecase', 'false');
		config('--unset', 'core.ignorecase');
		assert.strictEqual((await provider.getGitIgnoreWatchInputs(repo.path, gitDir))?.ignoreCase, false);

		writeFileSync(join(repo.path, '.git', 'config'), '[core\n');
		provider.cache.onRepositoryChanged(repo.path, ['config']);
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
	});

	test('declines delegation for an ignored indexed gitlink', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.path, encoding: 'utf8' }).trim();
		execFileSync('git', ['update-index', '--add', '--cacheinfo', `160000,${commit},submodule`], {
			cwd: repo.path,
			stdio: 'pipe',
		});
		mkdirSync(join(repo.path, 'submodule'));
		writeFileSync(join(repo.path, '.gitignore'), '/submodule/\n');

		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
	});
});
