import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import type { FileWatchEvent, GitIgnoreRefreshReason, GitIgnoreWatchInputs } from '@gitlens/git/watching/provider.js';
import { RepositoryWatchService } from '@gitlens/git/watching/watchService.js';
import { createDisposable } from '@gitlens/utils/disposable.js';
import { normalizePath } from '@gitlens/utils/path.js';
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
	test('uses the effective core.ignoreCase for tracked aliases and returns ignored paths in their original spelling', async () => {
		const repo = createTestRepo();
		try {
			const root = join(repo.path, process.platform === 'win32' ? '[checkout]' : '[checkout]\\literal');
			mkdirSync(root);
			const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
			git('init', '-q');
			writeFileSync(join(root, '.gitignore'), '*.log\n');
			mkdirSync(join(root, '[Assets]'));
			writeFileSync(join(root, '[Assets]', 'Keep.log'), 'tracked\n');
			writeFileSync(join(root, 'Root.log'), 'tracked\n');
			git('--literal-pathspecs', 'add', '-f', '--', '[Assets]/Keep.log', 'Root.log');
			renameSync(join(root, '[Assets]', 'Keep.log'), join(root, '[Assets]', 'keep.log'));
			const names = ['./[Assets]/keep.log', 'root.log', './[Assets]/New.log'];

			for (const [setting, expected] of [
				['yes', [names[2]]],
				['off', names],
				['2', [names[2]]],
			] as const) {
				git('config', 'core.ignorecase', setting);
				assert.deepStrictEqual(await repo.provider.getIgnoredPaths(root, names), new Set(expected), setting);
			}
		} finally {
			repo.cleanup();
		}
	});

	test('delivers tracked edits beneath an ignored directory and at the root while filtering an ignored sibling', async function () {
		this.timeout(5_000);
		const repo = createTestRepo();
		try {
			const tracked = ['assets/tracked.txt', 'root.log', 'ab.log', 'indexed[1].log'];
			const generated = ['assets/generated.txt', 'a[b].log', 'indexed1.log'];
			if (process.platform !== 'win32') {
				tracked.push('a\\b.log');
				generated.push('a/b.log', 'a?.log', 'a*.log');
			}
			const gitDir = { uri: fileUri(join(repo.path, '.git')) };
			for (const name of [...tracked, ...generated]) {
				const file = join(repo.path, name);
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, 'before\n');
			}
			execFileSync('git', ['--literal-pathspecs', 'add', '-f', '--', ...tracked], {
				cwd: repo.path,
				stdio: 'pipe',
			});
			execFileSync('git', ['commit', '-m', 'Track assets'], { cwd: repo.path, stdio: 'pipe' });
			writeFileSync(join(repo.path, '.gitignore'), 'assets/\nempty/\n*.log\n');
			assert.deepStrictEqual(
				await repo.provider.getIgnoredPaths(repo.path, [...tracked, ...generated]),
				new Set(generated),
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

			const empty = join(repo.path, 'empty');
			mkdirSync(empty);
			const expected = new Set(tracked.map(name => join(repo.path, name)));
			for (const phase of ['startup', 'live']) {
				const seen = new Set<string>();
				const delivered = defer<void>();
				using listener = subscription.onDidChangeWorkingTree(event => {
					for (const file of event.paths) {
						seen.add(file);
					}
					if ([...expected].every(file => seen.has(file))) {
						delivered.fulfill();
					}
				});
				emit({ path: empty, reason: 'create' });
				for (const name of [...generated, ...tracked]) {
					const file = join(repo.path, name);
					writeFileSync(file, phase);
					emit({ path: file, reason: 'change' });
				}
				assert.ok(
					!(await pauseOnCancelOrTimeout(delivered.promise, undefined, 2_000)).paused,
					`${phase} tracked edits`,
				);
				assert.deepStrictEqual(seen, expected);
			}
			handle.dispose();
		} finally {
			repo.cleanup();
		}
	});
});

suite('CliGitProvider native Git ignore inputs', () => {
	let repo: TestRepo;
	let provider: ReturnType<typeof createProvider>;

	function canonicalRepoPath(path: string): string {
		return normalizePath(realpathSync.native(path));
	}

	setup(() => {
		repo = createTestRepo();
		repo.path = canonicalRepoPath(repo.path);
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

	test('shares effective sources and changes protected ancestors when only the index moves', async () => {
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
			configWatchPaths: [
				join(repo.path, '.git', 'git', 'config').replaceAll('\\', '/'),
				join(repo.path, '.git', '.gitconfig').replaceAll('\\', '/'),
				join(repo.path, '.git', 'config'),
			],
			protectedPaths: [],
			protectedDirectories: [],
		});
		const filter = provider.getIgnoreFilter(repo.path);
		await filter.ready();
		assert.ok(filter.isIgnored('build/nested/keep.js'));

		execFileSync('git', ['add', '-f', 'build/nested/keep.js'], { cwd: repo.path, stdio: 'pipe' });
		const after = await provider.getGitIgnoreWatchInputs(repo.path, gitDir);
		assert.deepStrictEqual(after, {
			...before,
			protectedDirectories: ['build', 'build/nested'],
			protectedPaths: ['build/nested/keep.js'],
		});

		config('core.excludesFile', 'new-user-ignores');
		const verified = await provider.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true });
		await filter.refresh();
		assert.strictEqual(verified?.excludesFilePath, join(repo.path, 'new-user-ignores'));
		assert.deepStrictEqual(verified?.protectedDirectories, []);
		assert.ok(!filter.isIgnored('build/nested/keep.js'));
	});

	test('reconciles an ignored file promoted before native readiness and falls back on a failed overflow refresh', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		writeFileSync(join(repo.path, '.gitignore'), 'out/\n*.log\n');
		mkdirSync(join(repo.path, 'out'));
		const promoted = join(repo.path, 'out', 'promoted.log');
		writeFileSync(promoted, 'before');
		const initial = defer<void>();
		const verified = defer<GitIgnoreWatchInputs>();
		const refreshed = defer<GitIgnoreWatchInputs>();
		const fallback = defer<(event: FileWatchEvent) => void>();
		let metadata: ((event: FileWatchEvent) => void) | undefined;
		let delegated: ((event: FileWatchEvent) => void) | undefined;
		let start: (() => void) | undefined;
		let fail = false;
		using service = createCliGitService({
			context: provider.context,
			gitOptions: {
				env: {
					HOME: join(repo.path, '.git'),
					XDG_CONFIG_HOME: join(repo.path, '.git'),
					GIT_CONFIG_GLOBAL: undefined,
					GIT_CONFIG_SYSTEM: undefined,
					GIT_CONFIG_NOSYSTEM: '1',
				},
			},
			watchingProvider: {
				supportsTrackedGitIgnorePaths: true,
				createWatcher: (_path, pattern, emit, options) => {
					if (pattern === '**') {
						fallback.fulfill(emit);
					} else {
						metadata = emit;
					}
					options?.onDidStart?.();
					return createDisposable(() => {});
				},
				createGitIgnoringWatcher: (_, emit, options) => {
					delegated = emit;
					start = options.onDidStart;
					return Object.assign(
						createDisposable(() => {}),
						{
							refreshGitIgnores: async (reason: GitIgnoreRefreshReason, inputs: GitIgnoreWatchInputs) => {
								if (fail) throw new Error('reload failed');

								if (reason === 'initial') {
									assert.deepStrictEqual(inputs.protectedPaths, []);
									initial.fulfill();
								} else if (reason === 'recovery') {
									verified.fulfill(inputs);
								} else {
									refreshed.fulfill(inputs);
								}
							},
						},
					);
				},
			},
		});
		const handle = service.watchService?.watch(repo.path, gitDir);
		assert.ok(handle != null);
		using repoSubscription = handle.session.subscribe({ delayMs: 0 });
		using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
		const ready = defer<void>();
		using readyListener = tree.onDidChangeWorkingTree(event => {
			if (event.incomplete) {
				ready.fulfill();
			}
		});
		await initial.promise;
		execFileSync('git', ['add', '-f', 'out/promoted.log'], { cwd: repo.path });
		assert.ok(start != null && metadata != null);
		start();
		assert.deepStrictEqual((await verified.promise).protectedPaths, ['out/promoted.log']);
		await ready.promise;
		assert.ok(delegated != null);
		const checked = defer<ReadonlySet<string>>();
		using checkedListener = tree.onDidChangeWorkingTree(event => {
			if (event.paths.size) {
				checked.fulfill(event.paths);
			}
		});
		const generated = join(repo.path, 'out', 'generated.log');
		writeFileSync(generated, 'generated');
		delegated({ path: generated, reason: 'create' });
		delegated({ path: promoted, reason: 'change' });
		assert.deepStrictEqual(await checked.promise, new Set([promoted]));
		writeFileSync(join(repo.path, 'root.log'), 'tracked');
		execFileSync('git', ['add', '-f', 'root.log'], { cwd: repo.path });
		metadata({ path: join(repo.path, '.git', 'index'), reason: 'create' });
		assert.deepStrictEqual((await refreshed.promise).protectedPaths, ['out/promoted.log', 'root.log']);

		fail = true;
		metadata({ path: join(repo.path, '.git'), reason: 'overflow' });
		const emit = await fallback.promise;
		const delivered = defer<void>();
		using listener = tree.onDidChangeWorkingTree(event => {
			if (event.paths.has(promoted)) {
				delivered.fulfill();
			}
		});
		writeFileSync(promoted, 'after');
		emit({ path: promoted, reason: 'change' });
		await delivered.promise;
	});

	test('follows a global config redirect in public queries, delegated refresh and ordinary fallback', async () => {
		const home = join(repo.path, '.git');
		const globalConfig = join(home, '.gitconfig');
		const original = join(home, 'git', 'ignore');
		const explicit = join(home, 'shared ignores');
		mkdirSync(dirname(original), { recursive: true });
		writeFileSync(original, 'original.log\n');
		writeFileSync(explicit, 'explicit.log\n');
		const uris = ['original.log', 'explicit.log'].map(name => fileUri(join(repo.path, name)));
		const gitDir = { uri: fileUri(home) };
		let emit: ((event: FileWatchEvent) => void) | undefined;
		let emitMetadata: ((event: FileWatchEvent) => void) | undefined;
		let latest: GitIgnoreWatchInputs | undefined;
		let rejectReload = false;
		let fallback = false;
		using service = new RepositoryWatchService({
			watchingProvider: {
				supportsTrackedGitIgnorePaths: true,
				createWatcher: (_, pattern, onEvent, options) => {
					if (pattern === '**') {
						fallback = true;
					} else {
						emitMetadata = onEvent;
					}
					options?.onDidStart?.();
					return createDisposable(() => {});
				},
				createGitIgnoringWatcher: (_, onEvent, options) => {
					emit = onEvent;
					options.onDidStart?.();
					return Object.assign(
						createDisposable(() => {}),
						{
							refreshGitIgnores: async (
								_reason: GitIgnoreRefreshReason,
								inputs: GitIgnoreWatchInputs,
							) => {
								if (rejectReload) throw new Error('native reload failed');

								latest = inputs;
							},
						},
					);
				},
			},
			getIgnoreFilter: () => provider.getIgnoreFilter(repo.path),
			getIgnorePathChecker: () => paths => provider.getIgnoredPaths(repo.path, paths),
			getGitIgnoreWatchInputs: (...args) => provider.getGitIgnoreWatchInputs(...args),
		});
		const handle = service.watch(repo.path, gitDir);
		assert.ok(handle != null);
		using metadata = handle.session.subscribe();
		using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
		let rescanned = defer<void>();
		using listener = tree.onDidChangeWorkingTree(event => {
			if (event.incomplete) {
				rescanned.fulfill();
			}
		});
		await rescanned.promise;
		assert.ok(emit != null && latest?.configWatchPaths?.includes(globalConfig.replaceAll('\\', '/')));
		assert.strictEqual(latest?.excludesFilePath, original);
		assert.deepStrictEqual(await provider.excludeIgnoredUris(repo.path, uris), [uris[1]]);

		const refresh = mock.method(provider.getIgnoreFilter(repo.path), 'refresh');
		for (const excludesFile of [explicit, original]) {
			const before = refresh.mock.callCount();
			rejectReload = excludesFile === original;
			execFileSync('git', ['config', '--global', 'core.excludesFile', excludesFile], {
				cwd: repo.path,
				env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: undefined },
			});
			rescanned = defer<void>();
			if (rejectReload) {
				assert.ok(emitMetadata != null);
				emitMetadata({ path: home, reason: 'overflow' });
			} else {
				emit({ path: repo.path, reason: 'overflow' });
			}
			const expected = rejectReload ? [true, false] : [false, true];
			assert.deepStrictEqual(uris.map(await provider.getIgnoredUrisFilter(repo.path)), expected);
			await rescanned.promise;
			assert.deepStrictEqual(uris.map(await provider.getIgnoredUrisFilter(repo.path)), expected);
			assert.strictEqual(refresh.mock.callCount(), before + 1);
			assert.strictEqual(fallback, rejectReload);
			if (!rejectReload) {
				assert.strictEqual(latest?.excludesFilePath, explicit);
			}
		}
	});

	test('invalidates primed checkout config keys across linked siblings on an external include redirect', async () => {
		const home = join(repo.path, '.git');
		const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: undefined };
		createBranch(repo.path, 'first');
		createBranch(repo.path, 'second');
		const first = createWorktree(repo.path, 'first');
		const second = createWorktree(repo.path, 'second');
		try {
			const firstPath = canonicalRepoPath(first.path);
			const paths = [firstPath, canonicalRepoPath(second.path)];
			const gitDir = await provider.config.getGitDir(firstPath);
			config('core.ignorecase', 'false');
			for (const path of paths) {
				const dir = await provider.config.getGitDir(path);
				provider.cache.registerRepoPath(fileUri(path), dir);
				assert.ok(await provider.getGitIgnoreWatchInputs(path, dir));
				assert.strictEqual(await provider.config.getConfig(path, 'core.excludesFile'), undefined);
				assert.strictEqual(await provider.config.getConfig(path, 'core.ignorecase'), 'false');
			}

			const excludes = join(home, 'redirected ignores');
			const include = join(home, 'external-config');
			writeFileSync(excludes, 'hidden.log\n');
			execFileSync('git', ['config', '--file', include, 'core.excludesFile', excludes]);
			execFileSync('git', ['config', '--file', include, 'core.ignorecase', 'true']);
			config('core.ignorecase', 'true');
			execFileSync('git', ['config', '--global', 'includeIf.onbranch:*.path', include], {
				cwd: repo.path,
				env: env,
			});

			assert.strictEqual(
				await provider.getGitIgnoreWatchInputs(firstPath, gitDir, { refreshConfig: true }),
				undefined,
			);
			for (const path of paths) {
				assert.strictEqual(await provider.config.getConfig(path, 'core.excludesFile'), excludes);
				assert.strictEqual(await provider.config.getConfig(path, 'core.ignorecase'), 'true');
				assert.deepStrictEqual(await provider.config.getIgnoreConfig(path), {
					excludesFile: excludes,
					ignoreCase: 'true',
				});
				const uri = fileUri(join(path, 'HIDDEN.LOG'));
				assert.ok((await provider.getIgnoredUrisFilter(path))(uri));
			}
		} finally {
			first.cleanup();
			second.cleanup();
		}
	});

	test('expands configured ~/ paths with an empty HOME and declines one Git cannot expand', async function () {
		if (process.platform === 'win32') return this.skip();

		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		const environment = {
			HOME: '',
			XDG_CONFIG_HOME: undefined,
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: undefined,
			GIT_CONFIG_SYSTEM: undefined,
		};
		const isolated = createProvider({ gitOptions: { env: environment } });
		try {
			config('core.excludesFile', '~/ignores');
			const actual = execFileSync('git', ['config', '--path', '--get', 'core.excludesFile'], {
				cwd: repo.path,
				env: { ...process.env, ...environment },
				encoding: 'utf8',
			}).trimEnd();
			assert.strictEqual(actual, '/ignores');
			assert.strictEqual((await isolated.getGitIgnoreWatchInputs(repo.path, gitDir))?.excludesFilePath, actual);

			config('core.excludesFile', '~');
			assert.strictEqual(
				await isolated.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true }),
				undefined,
			);
		} finally {
			isolated.dispose();
		}
	});

	test('returns the shared repository config when Git has neither system nor global config', async function () {
		if (process.platform === 'win32') return this.skip();

		const isolated = createProvider({
			gitOptions: {
				env: {
					HOME: undefined,
					XDG_CONFIG_HOME: undefined,
					GIT_CONFIG_NOSYSTEM: '1',
					GIT_CONFIG_GLOBAL: undefined,
					GIT_CONFIG_SYSTEM: undefined,
				},
			},
		});
		try {
			const gitDir = { uri: fileUri(join(repo.path, '.git')) };
			const inputs = await isolated.getGitIgnoreWatchInputs(repo.path, gitDir);
			assert.deepStrictEqual(inputs?.configWatchPaths, [join(repo.path, '.git', 'config')]);
			assert.strictEqual(inputs?.excludesFilePath, null);

			config('core.excludesFile', '~/ignores');
			assert.strictEqual(
				await isolated.getGitIgnoreWatchInputs(repo.path, gitDir, { refreshConfig: true }),
				undefined,
			);
		} finally {
			isolated.dispose();
		}
	});

	test('declines ambiguous newline-separated global config paths', async () => {
		const ambiguous = createProvider({
			gitOptions: {
				env: {
					HOME: join(repo.path, '.git'),
					XDG_CONFIG_HOME: join(repo.path, 'two\n/paths'),
					GIT_CONFIG_GLOBAL: undefined,
					GIT_CONFIG_SYSTEM: undefined,
					GIT_CONFIG_NOSYSTEM: '1',
				},
			},
		});
		try {
			assert.strictEqual(
				await ambiguous.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) }),
				undefined,
			);
		} finally {
			ambiguous.dispose();
		}
	});

	test('uses a linked checkout’s common config and exclude file and its own index', async () => {
		writeFileSync(join(repo.path, '.git', 'info', 'exclude'), 'linked-only/\n');
		createBranch(repo.path, 'linked');
		const linked = createWorktree(repo.path, 'linked');
		try {
			const linkedPath = canonicalRepoPath(linked.path);
			const folder = join(linkedPath, 'linked-only');
			mkdirSync(folder);
			writeFileSync(join(folder, 'keep.js'), 'x\n');
			execFileSync('git', ['add', '-f', 'linked-only/keep.js'], { cwd: linkedPath, stdio: 'pipe' });
			const gitDir = await provider.config.getGitDir(linkedPath);
			const resolved = await provider.getGitIgnoreWatchInputs(linkedPath, gitDir);

			assert.strictEqual(resolved?.infoExcludePath, join(repo.path, '.git', 'info', 'exclude'));
			assert.ok(resolved?.configWatchPaths?.includes(join(repo.path, '.git', 'config')));
			assert.deepStrictEqual(resolved?.protectedDirectories, ['linked-only']);
			assert.deepStrictEqual(resolved?.protectedPaths, ['linked-only/keep.js']);
			assert.deepStrictEqual(
				(await provider.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) }))
					?.protectedDirectories,
				[],
			);
		} finally {
			linked.cleanup();
		}
	});

	test('supplies the shared config candidate when its symlink target changes effective ignores', async function () {
		if (process.platform === 'win32') return this.skip();

		createBranch(repo.path, 'linked');
		const linked = createWorktree(repo.path, 'linked');
		try {
			const linkedPath = canonicalRepoPath(linked.path);
			config('core.ignorecase', 'false');
			const configPath = join(repo.path, '.git', 'config');
			const target = join(repo.path, 'external-config');
			renameSync(configPath, target);
			symlinkSync(target, configPath);

			const gitDir = await provider.config.getGitDir(linkedPath);
			const before = await provider.getGitIgnoreWatchInputs(linkedPath, gitDir);
			assert.ok(before?.configWatchPaths);
			assert.ok(before.configWatchPaths.includes(configPath));
			assert.strictEqual(before.ignoreCase, false);

			const originalLink = lstatSync(configPath);
			execFileSync('git', ['config', '--file', target, 'core.ignorecase', 'true']);
			assert.strictEqual(lstatSync(configPath).ino, originalLink.ino);
			const after = await provider.getGitIgnoreWatchInputs(linkedPath, gitDir, { refreshConfig: true });
			assert.deepStrictEqual(after?.configWatchPaths, before.configWatchPaths);
			assert.strictEqual(after?.ignoreCase, true);
		} finally {
			linked.cleanup();
		}
	});

	test('protects directly ignored indexed files and declines a split index', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		writeFileSync(join(repo.path, '.gitignore'), '*.log\n');
		writeFileSync(join(repo.path, 'tracked.log'), 'tracked');
		execFileSync('git', ['add', '-f', 'tracked.log'], { cwd: repo.path });
		const inputs = await provider.getGitIgnoreWatchInputs(repo.path, gitDir);
		assert.deepStrictEqual(inputs?.protectedDirectories, []);
		assert.deepStrictEqual(inputs?.protectedPaths, ['tracked.log']);
		execFileSync('git', ['update-index', '--split-index'], { cwd: repo.path });
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);
	});

	test('declines an oversized indexed protection set without truncating it', async () => {
		const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
			cwd: repo.path,
			input: 'x',
			encoding: 'utf8',
		}).trim();
		writeFileSync(join(repo.path, '.gitignore'), '*.log\n');
		const records = Array.from({ length: 4097 }, (_, index) => `100644 ${oid}\t${index}.log\n`);
		execFileSync('git', ['update-index', '--index-info'], { cwd: repo.path, input: records.join('') });
		assert.strictEqual(
			await provider.getGitIgnoreWatchInputs(repo.path, { uri: fileUri(join(repo.path, '.git')) }),
			undefined,
		);
	});

	test('declines included config, including one set in a checkout’s config.worktree', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		config('include.path', 'unwatched-config');
		assert.strictEqual(await provider.getGitIgnoreWatchInputs(repo.path, gitDir), undefined);

		config('--unset', 'include.path');
		config('extensions.worktreeConfig', 'true');
		execFileSync('git', ['config', '--worktree', 'include.path', 'unwatched-config'], {
			cwd: repo.path,
			stdio: 'pipe',
		});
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

	test('protects an ignored indexed submodule directory', async () => {
		const gitDir = { uri: fileUri(join(repo.path, '.git')) };
		const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.path, encoding: 'utf8' }).trim();
		execFileSync('git', ['update-index', '--add', '--cacheinfo', `160000,${commit},submodule`], {
			cwd: repo.path,
			stdio: 'pipe',
		});
		mkdirSync(join(repo.path, 'submodule'));
		writeFileSync(join(repo.path, '.gitignore'), '/submodule/\n');

		assert.deepStrictEqual((await provider.getGitIgnoreWatchInputs(repo.path, gitDir))?.protectedDirectories, [
			'submodule',
		]);
	});
});
