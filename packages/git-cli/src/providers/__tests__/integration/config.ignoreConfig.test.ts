import * as assert from 'assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProcessSpawner } from '@gitlens/utils/env/node/exec.js';
import { spawnProcess } from '@gitlens/utils/env/node/exec.js';
import type { LogChannel } from '@gitlens/utils/logger.js';
import { defer, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import { fileUri } from '@gitlens/utils/uri.js';
import type { CliGitProvider } from '../../../cliGitProvider.js';
import type { TestRepo } from './helpers.js';
import { createBranch, createProvider, createTestRepo, createWorktree, makeTempDir, setConfig } from './helpers.js';

/**
 * Every checkout of a repository shares one read of the config its gitignore filter loads (`core.excludesFile`,
 * `core.ignorecase`), unless that config can differ by checkout. Processes are told apart by the `• completed` line
 * each logs.
 */
suite('Ignore config is read once per repository', () => {
	const envKeys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const;
	const completed: string[] = [];
	const logger: LogChannel = {
		name: 'spawn-counter',
		logLevel: 0,
		dispose: () => {},
		trace: () => {},
		debug: () => {},
		info: (msg: string) => {
			if (msg.includes('• completed')) {
				completed.push(msg);
			}
		},
		warn: () => {},
		error: () => {},
	};

	let repo: TestRepo;
	let provider: CliGitProvider;
	let worktrees: { path: string; cleanup: () => void }[];
	let sandbox: string;
	let previousEnv: Record<(typeof envKeys)[number], string | undefined>;

	setup(() => {
		// The user's own global config would put `core.excludesFile` and `core.ignorecase` in every listing
		sandbox = makeTempDir('gitlens-ignore-config-');
		previousEnv = {
			GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
			GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
		};
		process.env.GIT_CONFIG_GLOBAL = join(sandbox, 'gitconfig');
		process.env.GIT_CONFIG_NOSYSTEM = '1';
		repo = createTestRepo();
		provider = createProvider({ gitOptions: { logger: logger } });
		worktrees = [];
		completed.length = 0;
	});

	teardown(() => {
		provider.dispose();
		for (const wt of worktrees) {
			wt.cleanup();
		}
		repo.cleanup();
		for (const key of envKeys) {
			if (previousEnv[key] === undefined) {
				Reflect.deleteProperty(process.env, key);
			} else {
				process.env[key] = previousEnv[key];
			}
		}
		rmSync(sandbox, { recursive: true, force: true });
	});

	function linkedWorktree(branch: string): string {
		createBranch(repo.path, branch);
		const wt = createWorktree(repo.path, branch);
		worktrees.push(wt);
		return wt.path;
	}

	async function register(...paths: string[]): Promise<void> {
		for (const path of paths) {
			provider.cache.registerRepoPath(fileUri(path), await provider.config.getGitDir(path));
		}
	}

	function writeExcludes(name: string, content: string): string {
		const path = join(repo.path, '.git', name);
		writeFileSync(path, content);
		return path;
	}

	async function loadFilter(path: string): Promise<ReturnType<CliGitProvider['getIgnoreFilter']>> {
		const filter = provider.getIgnoreFilter(path);
		await filter.ready();
		return filter;
	}

	const listingReads = (): string[] => completed.filter(m => m.includes(' config --null --get-regexp '));
	const ownReads = (): string[] =>
		completed.filter(
			m => m.includes(' config --get core.excludesFile') || m.includes(' config --get core.ignorecase'),
		);

	function holdGitRead(commandArgs: readonly string[]) {
		const captured = defer<() => void>();
		const spawn: ProcessSpawner = (command, args, options) => {
			if (!captured.pending || !commandArgs.every((arg, i) => arg === args.at(i - commandArgs.length))) {
				return spawnProcess(command, args, options);
			}

			const output = execFileSync(command, args, { cwd: options.cwd, env: options.env });
			const child = spawnProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
				...options,
				stdio: ['pipe', null, null],
			});
			captured.fulfill(() => child.stdin!.end(output));
			return child;
		};
		return { spawn: spawn, captured: captured.promise };
	}

	test('an ignore fallback bypasses a raw config command still running under the previous environment', async () => {
		const linked = linkedWorktree('linked');
		setConfig(repo.path, 'extensions.worktreeConfig', 'true');
		const before = join(sandbox, 'before');
		const after = join(sandbox, 'after');
		for (const file of [before, after]) {
			execFileSync('git', ['config', '--file', file, 'core.excludesFile', file]);
		}
		let environment = { GIT_CONFIG_GLOBAL: before };
		const held = holdGitRead(['config', '--get', 'core.excludesFile']);
		const host = createProvider({ gitOptions: { getEnvironment: () => environment, spawn: held.spawn } });
		try {
			host.cache.registerRepoPath(fileUri(linked), await host.config.getGitDir(linked));
			assert.strictEqual(
				(await host.config.getIgnoreConfig(linked, { observableOnly: true }))?.excludesFile,
				before,
			);
			const raw = host.config.getConfig(linked, 'core.excludesFile');
			const release = await held.captured;
			try {
				environment = { GIT_CONFIG_GLOBAL: after };
				const fresh = await pauseOnCancelOrTimeout(host.config.getIgnoreConfig(linked), undefined, 10_000);
				assert.ok(!fresh.paused, 'fallback joined the previous raw config command');
				assert.strictEqual(fresh.value.excludesFile, after);
			} finally {
				release();
				assert.strictEqual(await raw, before);
			}
		} finally {
			host.dispose();
		}
	});

	async function assertIndependentSnapshot(args: readonly string[]): Promise<void> {
		const held = holdGitRead(args);
		const home = join(repo.path, '.git');
		let environment = { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: undefined };
		const host = createProvider({ gitOptions: { spawn: held.spawn, getEnvironment: () => environment } });
		try {
			const dir = await host.config.getGitDir(repo.path);
			const old = host.git.run({ cwd: repo.path }, ...args);
			const release = await held.captured;
			try {
				environment = { ...environment, HOME: sandbox, XDG_CONFIG_HOME: sandbox };
				writeFileSync(join(repo.path, '.gitignore'), '*.log\n');
				writeFileSync(join(repo.path, 'promoted.log'), 'tracked');
				execFileSync('git', ['add', '-f', 'promoted.log'], { cwd: repo.path });
				const fresh = await pauseOnCancelOrTimeout(
					host.getGitIgnoreWatchInputs(repo.path, dir),
					undefined,
					10_000,
				);
				assert.ok(!fresh.paused, 'snapshot joined the pending Git command');
				assert.ok(fresh.value?.configWatchPaths?.includes(join(sandbox, '.gitconfig').replaceAll('\\', '/')));
				assert.deepStrictEqual(fresh.value?.protectedPaths, ['promoted.log']);
			} finally {
				release();
				await old;
			}
		} finally {
			host.dispose();
		}
	}

	for (const args of [
		['var', 'GIT_CONFIG_GLOBAL'],
		['rev-parse', '--shared-index-path'],
		['ls-files', '-z', '--cached', '--ignored', '--exclude-standard', '--stage'],
	]) {
		test(`a fresh snapshot runs its own ${args.join(' ')} across an environment or index change`, () =>
			assertIndependentSnapshot(args));
	}

	test('reuses config candidates across checkouts and resolves them again under a new Git environment', async () => {
		const first = linkedWorktree('first');
		const home = join(repo.path, '.git');
		let environment = {
			HOME: home,
			XDG_CONFIG_HOME: home,
			GIT_CONFIG_GLOBAL: undefined,
			GIT_CONFIG_SYSTEM: undefined,
		};
		const host = createProvider({ gitOptions: { logger: logger, getEnvironment: () => environment } });
		try {
			const rootDir = await host.config.getGitDir(repo.path);
			const linkedDir = await host.config.getGitDir(first);
			const [before, linked] = await Promise.all([
				host.getGitIgnoreWatchInputs(repo.path, rootDir),
				host.getGitIgnoreWatchInputs(first, linkedDir),
			]);
			assert.ok(before?.configWatchPaths?.includes(join(home, '.gitconfig').replaceAll('\\', '/')));
			assert.deepStrictEqual(linked?.configWatchPaths, before?.configWatchPaths);
			const reads = () => completed.filter(line => line.includes(' var GIT_CONFIG_')).length;
			assert.strictEqual(reads(), 2);

			environment = { ...environment, HOME: sandbox, XDG_CONFIG_HOME: sandbox };
			const explicit = join(sandbox, 'other ignores');
			execFileSync('git', ['config', '--file', join(sandbox, '.gitconfig'), 'core.excludesFile', explicit]);
			const after = await host.getGitIgnoreWatchInputs(first, linkedDir);
			assert.ok(after?.configWatchPaths?.includes(join(sandbox, '.gitconfig').replaceAll('\\', '/')));
			assert.strictEqual(after?.excludesFilePath, explicit);
			assert.strictEqual((await host.getGitIgnoreWatchInputs(repo.path, rootDir))?.excludesFilePath, explicit);
			assert.strictEqual(reads(), 4);
		} finally {
			host.dispose();
		}
	});

	test('two checkouts load their filters from one listing and spawn no read of their own', async () => {
		const excludes = writeExcludes('shared-excludes', '*.shared\n');
		setConfig(repo.path, 'core.excludesFile', excludes);
		const first = linkedWorktree('first');
		const second = linkedWorktree('second');
		await register(repo.path, first, second);

		completed.length = 0;
		const filters = [await loadFilter(repo.path), await loadFilter(first), await loadFilter(second)];

		for (const filter of filters) {
			assert.ok(filter.isIgnored('a.shared'));
			assert.ok(!filter.isIgnored('a.other'));
		}
		const ignoreListings = listingReads().filter(m => m.includes('core\\.excludesfile'));
		assert.strictEqual(ignoreListings.length, 1, completed.join('\n'));
		assert.deepStrictEqual(ownReads(), [], completed.join('\n'));
	});

	test('a checkout-specific core.excludesFile in config.worktree is honoured by that checkout', async () => {
		const mainExcludes = writeExcludes('main-excludes', '*.mainonly\n');
		setConfig(repo.path, 'core.excludesFile', mainExcludes);
		setConfig(repo.path, 'extensions.worktreeConfig', 'true');
		const linked = linkedWorktree('linked');
		const linkedExcludes = writeExcludes('linked-excludes', '*.linkedonly\n');
		execFileSync('git', ['config', '--worktree', 'core.excludesFile', linkedExcludes], {
			cwd: linked,
			stdio: 'pipe',
		});
		await register(repo.path, linked);

		completed.length = 0;
		const mainFilter = await loadFilter(repo.path);
		assert.deepStrictEqual(ownReads(), [], 'the main checkout takes the shared listing');
		const linkedFilter = await loadFilter(linked);
		assert.strictEqual(ownReads().length, 2, 'the linked checkout reads its own');

		assert.ok(mainFilter.isIgnored('a.mainonly'));
		assert.ok(!mainFilter.isIgnored('a.linkedonly'));
		assert.ok(linkedFilter.isIgnored('a.linkedonly'));
		assert.ok(!linkedFilter.isIgnored('a.mainonly'));
	});

	test('a conditional include that follows a checkout’s branch is read by that checkout', async () => {
		const featureExcludes = writeExcludes('feature-excludes', '*.feature\n');
		const include = writeExcludes('feature-config', `[core]\n\texcludesFile = ${featureExcludes}\n`);
		setConfig(repo.path, 'includeIf.onbranch:feature.path', include);
		const linked = linkedWorktree('feature');
		await register(repo.path, linked);

		completed.length = 0;
		const mainFilter = await loadFilter(repo.path);
		assert.deepStrictEqual(ownReads(), [], 'the main checkout takes the shared listing');
		const linkedFilter = await loadFilter(linked);
		assert.strictEqual(ownReads().length, 2, 'the linked checkout reads its own');

		assert.ok(linkedFilter.isIgnored('a.feature'));
		assert.ok(!mainFilter.isIgnored('a.feature'));
	});

	test('a config change makes the next read spawn the listing again', async () => {
		const before = writeExcludes('before-excludes', '*.before\n');
		const after = writeExcludes('after-excludes', '*.after\n');
		setConfig(repo.path, 'core.excludesFile', before);
		const linked = linkedWorktree('linked');
		await register(repo.path, linked);

		completed.length = 0;
		assert.strictEqual((await provider.config.getIgnoreConfig(linked)).excludesFile, before);
		setConfig(repo.path, 'core.excludesFile', after);
		assert.strictEqual(
			(await provider.config.getIgnoreConfig(linked)).excludesFile,
			before,
			'the read is cached until a change is reported',
		);
		assert.strictEqual(listingReads().length, 1, completed.join('\n'));

		provider.cache.onRepositoryChanged(repo.path, ['config']);
		assert.strictEqual((await provider.config.getIgnoreConfig(linked)).excludesFile, after);
		assert.strictEqual(listingReads().length, 2, completed.join('\n'));
	});

	test('a core.ignorecase set without a value is true', async () => {
		appendFileSync(join(repo.path, '.git', 'config'), '[core]\n\tignorecase\n');
		writeFileSync(join(repo.path, '.gitignore'), 'build/\n');
		const linked = linkedWorktree('linked');
		await register(repo.path, linked);

		assert.strictEqual((await provider.config.getIgnoreConfig(repo.path)).ignoreCase, 'true');
		assert.strictEqual((await provider.config.getIgnoreConfig(linked)).ignoreCase, 'true');

		const filter = await loadFilter(repo.path);
		assert.ok(filter.isIgnored('Build/x.js'));
	});

	test('the last value of a repeated key wins, as in git', async () => {
		execFileSync('git', ['config', '--add', 'core.excludesFile', '/first'], { cwd: repo.path, stdio: 'pipe' });
		execFileSync('git', ['config', '--add', 'core.excludesFile', '/last'], { cwd: repo.path, stdio: 'pipe' });
		execFileSync('git', ['config', '--add', 'core.ignorecase', 'false'], { cwd: repo.path, stdio: 'pipe' });
		execFileSync('git', ['config', '--add', 'core.ignorecase', 'true'], { cwd: repo.path, stdio: 'pipe' });
		await register(repo.path);

		assert.deepStrictEqual(await provider.config.getIgnoreConfig(repo.path), {
			excludesFile: '/last',
			ignoreCase: 'true',
		});
	});

	test('an unset key reads as undefined and the empty answer is cached', async () => {
		// `git init` records it on a case-insensitive filesystem
		spawnSync('git', ['config', '--unset', 'core.ignorecase'], { cwd: repo.path });
		const linked = linkedWorktree('linked');
		await register(repo.path, linked);

		completed.length = 0;
		for (const path of [repo.path, linked, repo.path]) {
			assert.deepStrictEqual(await provider.config.getIgnoreConfig(path), {
				excludesFile: undefined,
				ignoreCase: undefined,
			});
		}
		assert.strictEqual(listingReads().length, 1, completed.join('\n'));
		assert.deepStrictEqual(ownReads(), [], completed.join('\n'));
	});

	test('a failed listing read is not cached, and the checkout reads its own meanwhile', async () => {
		const excludes = writeExcludes('later-excludes', '*.later\n');
		await register(repo.path);
		const config = join(repo.path, '.git', 'config');
		const valid = readFileSync(config, 'utf-8');
		writeFileSync(config, `${valid}[core\n`);

		completed.length = 0;
		assert.deepStrictEqual(await provider.config.getIgnoreConfig(repo.path), {
			excludesFile: undefined,
			ignoreCase: undefined,
		});
		assert.strictEqual(listingReads().length, 1, completed.join('\n'));

		writeFileSync(config, `${valid}[core]\n\texcludesFile = ${excludes}\n`);
		await provider.config.getIgnoreConfig(repo.path);
		assert.strictEqual(listingReads().length, 2, completed.join('\n'));
	});

	test('a read still in flight when config changes is not joined by the next one', async () => {
		await register(repo.path);
		let release!: () => void;
		const held = new Promise<void>(resolve => (release = resolve));

		const stale = provider.cache.getIgnoreConfigListing(repo.path, async () => {
			await held;
			return 'stale';
		});
		provider.cache.onRepositoryChanged(repo.path, ['config']);
		const fresh = provider.cache.getIgnoreConfigListing(repo.path, () => 'fresh');
		release();

		assert.strictEqual(await fresh, 'fresh');
		assert.strictEqual(await stale, 'stale');
	});

	test('a checkout in the main checkout re-reads config its branch selects', async () => {
		const featureExcludes = writeExcludes('feature-excludes', '*.feature\n');
		const include = writeExcludes('feature-config', `[core]\n\texcludesFile = ${featureExcludes}\n`);
		setConfig(repo.path, 'includeIf.onbranch:feature.path', include);
		await register(repo.path);

		assert.strictEqual((await provider.config.getIgnoreConfig(repo.path)).excludesFile, undefined);
		execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: repo.path, stdio: 'pipe' });
		provider.cache.onRepositoryChanged(repo.path, ['head']);

		assert.strictEqual((await provider.config.getIgnoreConfig(repo.path)).excludesFile, featureExcludes);
	});
});
