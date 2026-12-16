import * as assert from 'assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import type { MergeTargetsChangeEvent } from '@gitlens/git/cache.js';
import { Cache } from '@gitlens/git/cache.js';
import type { FileSystemProvider } from '@gitlens/git/context.js';
import { FileType } from '@gitlens/git/context.js';
import type { GitService } from '@gitlens/git/service.js';
import type { WatcherRepoChangeEvent } from '@gitlens/git/watching/changeEvent.js';
import type { FileWatcherReliability, FileWatchEvent, FileWatchingProvider } from '@gitlens/git/watching/provider.js';
import { createDisposable } from '@gitlens/utils/disposable.js';
import { first } from '@gitlens/utils/iterable.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { fileUri, getRepositoryKey, toFsPath } from '@gitlens/utils/uri.js';
import { CliGitProvider } from '../cliGitProvider.js';
import { StatWorkerPool } from '../exec/statWorkers.js';
import { createCliGitService } from '../service.js';

suite('createCliGitService — watch bridging', () => {
	const repoPath = '/test/repo';

	let cache: Cache;
	let service: GitService;
	let watchers: {
		basePath: string;
		fire: (event: FileWatchEvent) => void;
		report: (state: FileWatcherReliability) => void;
	}[];

	setup(() => {
		cache = new Cache();
		watchers = [];
		const watchingProvider: FileWatchingProvider = {
			createWatcher: function (basePath, _pattern, onEvent, options) {
				watchers.push({
					basePath: basePath,
					fire: onEvent,
					report: state => options?.onDidChangeReliability?.(state),
				});
				return createDisposable(() => {});
			},
		};
		service = createCliGitService({
			context: { fs: {} as unknown as FileSystemProvider },
			locator: async () => ({ path: '/nonexistent/git-binary', version: '2.40.0' }),
			cache: cache,
			watchingProvider: watchingProvider,
			watchPolling: { stat: () => Promise.resolve(undefined) },
		});
	});

	teardown(() => {
		service.dispose();
		cache.dispose();
	});

	test('a FETCH_HEAD change drops the cached last-fetched time', async () => {
		let reads = 0;
		const read = () => cache.getLastFetchedTimestamp(repoPath, () => ++reads);

		assert.strictEqual(await read(), 1);
		assert.strictEqual(await read(), 1, 'served from the cache until something changes');

		const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();

		const gitDirWatcher = watchers.find(w => w.basePath === fileUri(`${repoPath}/.git`).fsPath);
		assert.ok(gitDirWatcher != null);
		gitDirWatcher.fire({ path: `${gitDirWatcher.basePath}/FETCH_HEAD`, reason: 'change' });

		assert.strictEqual(await read(), 2);

		sub.dispose();
		handle.dispose();
	});

	test('an announced kind is not evicted again when its event fires; a raw kind beside it is', async () => {
		const provider = first(service.getProviders());
		assert.ok(provider instanceof CliGitProvider);

		const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();
		const fired = new Promise<WatcherRepoChangeEvent>(resolve => {
			const listener = service.watchService!.onDidChangeRepository(e => {
				listener.dispose();
				resolve(e);
			});
		});

		let reads = 0;
		const read = () => cache.getLastFetchedTimestamp(repoPath, () => ++reads);
		assert.strictEqual(await read(), 1);

		provider.notifyChanged(repoPath, ['lastFetched']);
		// The host's re-read after the announcement, inside the debounce window
		assert.strictEqual(await read(), 2);

		const gitDirWatcher = watchers.find(w => w.basePath === fileUri(`${repoPath}/.git`).fsPath);
		assert.ok(gitDirWatcher != null);
		gitDirWatcher.fire({ path: `${gitDirWatcher.basePath}/refs/heads/main`, reason: 'change' });
		const generation = cache.getStatusGeneration(repoPath);

		const e = await fired;
		assert.deepStrictEqual([...e.announced], ['lastFetched']);
		assert.ok(e.changed('heads'));

		assert.strictEqual(await read(), 2, 'the re-read survives the announced-only kind');
		assert.strictEqual(cache.getStatusGeneration(repoPath), generation + 1, 'the raw heads change still applies');

		sub.dispose();
		handle.dispose();
	});

	test('an announced-only event evicts nothing', async () => {
		const provider = first(service.getProviders());
		assert.ok(provider instanceof CliGitProvider);

		const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();
		const fired = new Promise<WatcherRepoChangeEvent>(resolve => {
			const listener = service.watchService!.onDidChangeRepository(e => {
				listener.dispose();
				resolve(e);
			});
		});

		let reads = 0;
		const read = () => cache.getLastFetchedTimestamp(repoPath, () => ++reads);

		provider.notifyChanged(repoPath, ['heads', 'lastFetched']);
		assert.strictEqual(await read(), 1);
		const generation = cache.getStatusGeneration(repoPath);

		const e = await fired;
		assert.deepStrictEqual(new Set(e.announced), new Set(['heads', 'lastFetched']));

		assert.strictEqual(await read(), 1, 'the re-read after the announcement is kept');
		assert.strictEqual(cache.getStatusGeneration(repoPath), generation, 'the status clock does not advance again');

		sub.dispose();
		handle.dispose();
	});

	test('forwards merge-target changes once, even from two providers sharing one cache', async () => {
		const received: MergeTargetsChangeEvent[] = [];
		service.onDidChangeMergeTargets(e => received.push(e));

		const second = new CliGitProvider({
			context: { fs: {} as unknown as FileSystemProvider },
			locator: async () => ({ path: '/nonexistent/git-binary', version: '2.40.0' }),
			cache: cache,
		});
		const registration = service.register(second, () => false);

		// No baseline was ever read, so whatever the reconcile finds, any branch may have changed
		cache.onRepositoryChanged(repoPath, ['gkConfig']);
		await new Promise(resolve => setTimeout(resolve, 50));

		assert.deepStrictEqual(received, [{ repoPath: repoPath, refs: undefined }]);

		registration.dispose();
		second.dispose();
	});

	test('lets a status be reused only while the checkout is watched, and advances the status clock as it becomes watched', () => {
		const key = getRepositoryKey(repoPath);
		assert.strictEqual(cache.canReuseStatus(key), false);

		const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
		assert.ok(handle != null);
		let generation = cache.getStatusGeneration(key);
		const sub = handle.session.subscribe();
		assert.ok(cache.getStatusGeneration(key) > generation, 'the git dir became watched');
		assert.strictEqual(cache.canReuseStatus(key), false, 'the working tree is not watched yet');

		generation = cache.getStatusGeneration(key);
		const wtSub = handle.session.subscribeToWorkingTree();
		assert.ok(cache.getStatusGeneration(key) > generation, 'the working tree became watched');
		assert.strictEqual(cache.canReuseStatus(key), true);

		wtSub.dispose();
		assert.strictEqual(cache.canReuseStatus(key), false);

		sub.dispose();
		handle.dispose();
	});

	test('lets no status be reused while the .git directory is polled, and advances the status clock as it is watched natively again', () => {
		const key = getRepositoryKey(repoPath);
		const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();
		const wtSub = handle.session.subscribeToWorkingTree();
		assert.strictEqual(cache.canReuseStatus(key), true);

		const gitDirWatcher = watchers.find(w => w.basePath === fileUri(`${repoPath}/.git`).fsPath);
		assert.ok(gitDirWatcher != null);
		gitDirWatcher.report('unwatchable');
		assert.strictEqual(cache.canReuseStatus(key), false);

		const generation = cache.getStatusGeneration(key);
		gitDirWatcher.report('reliable');
		assert.strictEqual(cache.canReuseStatus(key), true);
		assert.ok(cache.getStatusGeneration(key) > generation, 'the git dir is watched natively again');

		wtSub.dispose();
		sub.dispose();
		handle.dispose();
	});
});

suite('createCliGitService — worktree admin entries', () => {
	const repoPath = '/test/repo';

	test('lists only the directories in the worktrees directory as admin entries', async () => {
		const reads: string[] = [];
		const fs: FileSystemProvider = {
			readDirectory: uri =>
				Promise.resolve(
					normalizePath(toFsPath(uri)) === `${repoPath}/.git/worktrees`
						? [
								['A', FileType.Directory],
								['.DS_Store', FileType.File],
							]
						: [],
				),
			readFile: uri => {
				const path = normalizePath(toFsPath(uri));
				reads.push(path);
				return path === `${repoPath}/.git/worktrees/A/gitdir`
					? Promise.resolve(new TextEncoder().encode('/worktrees/A/.git\n'))
					: Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
			},
			stat: uri =>
				Promise.resolve(
					normalizePath(toFsPath(uri)) === `${repoPath}/.git`
						? { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 }
						: undefined,
				),
		};
		const service = createCliGitService({
			context: { fs: fs },
			locator: async () => ({ path: '/nonexistent/git-binary', version: '2.40.0' }),
			watchingProvider: { createWatcher: () => createDisposable(() => {}) },
			ignoredWorktreeFolders: ['sync-tools-worktrees'],
		});
		try {
			const handle = service.watchService!.watch(repoPath, { uri: fileUri(`${repoPath}/.git`) });
			assert.ok(handle != null);
			const sub = handle.session.subscribe();

			// KEEP: bound by time, not event loop turns — the read waits on a real `realpath`, which takes a thread-pool slot
			const deadline = Date.now() + 10_000;
			while (!reads.includes(`${repoPath}/.git/worktrees/A/gitdir`) && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 1));
			}

			assert.ok(reads.includes(`${repoPath}/.git/worktrees/A/gitdir`), `read ${reads.join(', ')}`);
			assert.ok(!reads.some(r => r.includes('.DS_Store')), `read ${reads.join(', ')}`);

			sub.dispose();
			handle.dispose();
		} finally {
			service.dispose();
		}
	});
});

suite('createCliGitService — unwatched cache validation', () => {
	let repoPath: string;
	let gitDirPath: string;

	let cache: Cache;
	let service: GitService;
	let now: number;
	const dateNow = Date.now;

	/** Sets `path`'s modification time to `seconds` since the epoch */
	function setMtime(path: string, seconds: number): void {
		utimesSync(path, seconds, seconds);
	}

	/** The file-system calls the validator made since it was created */
	function getFsCalls(): number {
		return cache.getResourceUsage()['unwatchedValidation.fsCalls.count'] ?? 0;
	}

	setup(() => {
		now = 1_000_123;
		Date.now = () => now;

		// The validator stats the local file system itself, as git reads it
		repoPath = normalizePath(realpathSync(mkdtempSync(join(tmpdir(), 'gitlens-validation-'))));
		gitDirPath = `${repoPath}/.git`;
		mkdirSync(`${gitDirPath}/logs`, { recursive: true });
		mkdirSync(`${gitDirPath}/refs/heads`, { recursive: true });
		writeFileSync(`${gitDirPath}/HEAD`, 'ref: refs/heads/main\n');
		writeFileSync(`${gitDirPath}/logs/HEAD`, '');
		for (const path of ['HEAD', 'logs/HEAD', 'logs', 'refs/heads', 'refs', '']) {
			setMtime(`${gitDirPath}/${path}`, 1);
		}

		const notFound = () => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
		const fs: FileSystemProvider = {
			readDirectory: notFound,
			readFile: notFound,
			stat: () => Promise.resolve(undefined),
		};

		cache = new Cache();
		cache.gitDir.set(repoPath, { uri: fileUri(gitDirPath) });
		service = createCliGitService({
			context: { fs: fs },
			locator: async () => ({ path: '/nonexistent/git-binary', version: '2.40.0' }),
			cache: cache,
			watchingProvider: { createWatcher: () => createDisposable(() => {}) },
			validateUnwatchedCaches: true,
		});
	});

	teardown(() => {
		Date.now = dateNow;
		service.dispose();
		cache.dispose();
		rmSync(repoPath, { recursive: true, force: true });
	});

	test('stops its stat workers once the service is disposed', async () => {
		await cache.validateBeforeRead(repoPath);

		const dispose = sinon.spy(StatWorkerPool.prototype, 'dispose');
		try {
			service.dispose();
			assert.strictEqual(dispose.callCount, 1);
		} finally {
			dispose.restore();
		}
	});

	test("drops an unwatched repository's current branch once its HEAD's reflog moved", async () => {
		await cache.validateBeforeRead(repoPath);

		cache.branch.set(repoPath, Promise.resolve(undefined));
		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);

		const validation = cache.validateBeforeRead(repoPath);
		assert.ok(validation != null);
		await validation;
		assert.strictEqual(cache.branch.has(repoPath), false);
	});

	test("reads an unwatched repository's ahead-of-base config again once its HEAD's reflog moved", async () => {
		let reads = 0;
		const read = () => cache.getAheadOfBaseConfigKey(repoPath, () => `key${++reads}`);
		assert.strictEqual(await read(), 'key1');

		// A checkout can change what `includeIf.onbranch` includes
		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);
		assert.strictEqual(await read(), 'key2');
	});

	test("reads an unwatched repository's branch overview again once its heads moved", async () => {
		let reads = 0;
		const read = () =>
			cache.getBranchOverview(repoPath, 'main|', () => {
				reads++;
				return undefined;
			});
		await read();
		await read();
		assert.strictEqual(reads, 1, 'served from the cache until something changes');

		now += 300;
		setMtime(`${gitDirPath}/refs/heads`, 2);
		await read();
		assert.strictEqual(reads, 2);
	});

	test("reads an unwatched repository's contributors again once its heads moved", async () => {
		let reads = 0;
		const read = () =>
			cache.getContributors(repoPath, 'HEAD', () => {
				reads++;
				return { contributors: [] };
			});
		await read();
		await read();
		assert.strictEqual(reads, 1, 'served from the cache until something changes');

		now += 300;
		setMtime(`${gitDirPath}/refs/heads`, 2);
		await read();
		assert.strictEqual(reads, 2);
	});

	test("reads an unwatched repository's gitignore config listing again once its HEAD's reflog moved", async () => {
		let reads = 0;
		const read = () => cache.getIgnoreConfigListing(repoPath, () => `listing${++reads}`);
		assert.strictEqual(await read(), 'listing1');
		assert.strictEqual(await read(), 'listing1', 'served from the cache until something changes');

		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);
		assert.strictEqual(await read(), 'listing2');
	});

	test("reads an unwatched repository's ahead-of-base config listing again once its HEAD's reflog moved", async () => {
		let reads = 0;
		const read = () => cache.getAheadOfBaseConfigListing(repoPath, () => `listing${++reads}`);
		assert.strictEqual(await read(), 'listing1');

		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);
		assert.strictEqual(await read(), 'listing2');
	});

	test('validates a repository whose watch is suspended, and again stats nothing once it resumes', async () => {
		const handle = service.watchService!.watch(repoPath, { uri: fileUri(gitDirPath) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();

		const handoff = cache.validateBeforeRead(repoPath);
		assert.ok(handoff != null);
		await handoff;
		let fsCalls = getFsCalls();

		service.watchService!.suspendAll();
		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);
		const validation = cache.validateBeforeRead(repoPath);
		assert.ok(validation != null);
		await validation;
		assert.ok(getFsCalls() > fsCalls);

		service.watchService!.resumeAll();
		fsCalls = getFsCalls();
		now += 300;
		assert.strictEqual(cache.validateBeforeRead(repoPath), undefined);
		assert.strictEqual(getFsCalls(), fsCalls);

		sub.dispose();
		handle.dispose();
	});

	test('stats nothing for a watched repository once the watch took over', async () => {
		const handle = service.watchService!.watch(repoPath, { uri: fileUri(gitDirPath) });
		assert.ok(handle != null);
		const sub = handle.session.subscribe();

		// What changed before the watcher attached is read as it does
		const handoff = cache.validateBeforeRead(repoPath);
		assert.ok(handoff != null);
		await handoff;
		const fsCalls = getFsCalls();

		now += 300;
		setMtime(`${gitDirPath}/logs/HEAD`, 2);
		assert.strictEqual(cache.validateBeforeRead(repoPath), undefined);
		await cache.getRemotes(repoPath, () => []);
		assert.strictEqual(getFsCalls(), fsCalls);

		sub.dispose();
		handle.dispose();
	});
});
