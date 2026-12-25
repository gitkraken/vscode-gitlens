import assert from 'node:assert';
import type { TestContext } from 'node:test';
import { describe, it, mock } from 'node:test';
import { mixinDisposable } from '@gitlens/utils/disposable.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { defer } from '@gitlens/utils/promise.js';
import { fileUri, getRepositoryKey } from '@gitlens/utils/uri.js';
import { Cache } from '../../cache.js';
import { FileType } from '../../context.js';
import type { GitDir } from '../../models/repository.js';
import type { WatcherRepoChangeEvent, WorkingTreeChangeEvent } from '../changeEvent.js';
import { GitIgnoreFilter } from '../gitIgnoreFilter.js';
import type {
	FileWatcher,
	FileWatcherOptions,
	FileWatcherReliability,
	FileWatchEvent,
	FileWatchingProvider,
	GitIgnoreRefreshReason,
	GitIgnoringFileWatcher,
} from '../provider.js';
import { dotGitGlobCombined, dotGitGlobCommon, workingTreeExcludes } from '../watcherPatterns.js';
import { RepositoryWatchService } from '../watchService.js';

interface MockWatcher extends FileWatcher {
	readonly basePath: string;
	readonly pattern: string;
	readonly options: FileWatcherOptions | undefined;
	fire(event: FileWatchEvent): void;
	/** Reports a reliability the way a provider would, after `createWatcher` returned */
	report(state: FileWatcherReliability): void;
	/** Reports the watch live the way a provider that places it asynchronously would */
	start(): void;
	disposed: boolean;
}

/** `initialReliability` is reported synchronously inside `createWatcher`, for the watchers it returns one for */
function createMockFactory(
	supportsExcludes?: boolean,
	initialReliability?: (basePath: string, index: number) => FileWatcherReliability | undefined,
): {
	factory: FileWatchingProvider;
	watchers: MockWatcher[];
	/** `create:<n>` / `dispose:<n>` in the order they happened, `n` being the watcher's index in `watchers` */
	log: string[];
} {
	const watchers: MockWatcher[] = [];
	const log: string[] = [];
	const factory: FileWatchingProvider = {
		supportsExcludes: supportsExcludes,
		createWatcher: function (
			basePath: string,
			pattern: string,
			onEvent: (event: FileWatchEvent) => void,
			options?: FileWatcherOptions,
		): FileWatcher {
			const w: MockWatcher = mixinDisposable(
				{
					// Watchers get the git dir's OS path (`fsPath`), which is backslashed on Windows; normalize it so
					// the assertions can name the POSIX paths the fixtures are written in.
					basePath: normalizePath(basePath),
					pattern: pattern,
					options: options,
					disposed: false,
					fire: function (event: FileWatchEvent): void {
						onEvent(event);
					},
					report: function (state: FileWatcherReliability): void {
						options?.onDidChangeReliability?.(state);
					},
					start: function (): void {
						options?.onDidStart?.();
					},
				},
				() => {
					w.disposed = true;
					log.push(`dispose:${watchers.indexOf(w)}`);
				},
			);
			watchers.push(w);
			log.push(`create:${watchers.length - 1}`);
			const initial = initialReliability?.(w.basePath, watchers.length - 1);
			if (initial != null) {
				options?.onDidChangeReliability?.(initial);
			}
			return w;
		},
	};
	return { factory: factory, watchers: watchers, log: log };
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function standardGitDir(path: string): GitDir {
	return { uri: fileUri(path) };
}

function worktreeGitDir(path: string, commonPath: string): GitDir {
	return { uri: fileUri(path), commonUri: fileUri(commonPath) };
}

/** Assert that `watch()` returned a handle (service is not disposed). */
function assertHandle(
	handle: ReturnType<RepositoryWatchService['watch']>,
): asserts handle is NonNullable<typeof handle> {
	assert.ok(handle != null, 'expected watch() to return a WatchHandle, got undefined');
}

describe('RepositoryWatchService', () => {
	describe('leading external named ref changes', () => {
		function setupLeadingWatch(canLeadRefChanges?: () => boolean) {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				canLeadRefChanges: canLeadRefChanges,
			});
			const primary = service.watch('/repo', standardGitDir('/repo/.git'));
			const linked = service.watch('/linked', worktreeGitDir('/repo/.git/worktrees/linked', '/repo/.git'));
			assertHandle(primary);
			assertHandle(linked);
			const primarySub = primary.session.subscribe();
			const linkedSub = linked.session.subscribe();
			const primaryWatch = watchers.find(w => w.basePath === '/repo/.git');
			const linkedWatch = watchers.find(w => w.basePath === '/repo/.git/worktrees/linked');
			assert.ok(primaryWatch);
			assert.ok(linkedWatch);
			const global: WatcherRepoChangeEvent[] = [];
			const local: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => global.push(e));
			primarySub.onDidChange(e => {
				assert.strictEqual(global.at(-1), e);
				local.push(e);
			});
			linkedSub.onDidChange(e => {
				assert.strictEqual(global.at(-1), e);
				local.push(e);
			});
			return {
				service: service,
				primarySub: primarySub,
				linkedSub: linkedSub,
				global: global,
				local: local,
				fire: (path: string) => primaryWatch.fire({ path: `/repo/.git/${path}`, reason: 'change' }),
				fireLinked: (path: string) =>
					linkedWatch.fire({ path: `/repo/.git/worktrees/linked/${path}`, reason: 'change' }),
			};
		}

		function clockFor(t: TestContext): (ms: number) => void {
			t.mock.timers.enable({ apis: ['setTimeout'] });
			let now = 0;
			t.mock.method(performance, 'now', () => now);
			return ms => {
				now += ms;
				t.mock.timers.tick(ms);
			};
		}

		it('delivers one cache-fenced event to each worktree after a quiet multi-ref batch', t => {
			const tick = clockFor(t);
			const { service, local, fire } = setupLeadingWatch(() => true);
			using cleanup = service;

			fire('refs/heads/main');
			fire('refs/tags/v1');
			tick(119);
			assert.strictEqual(local.length, 0);
			tick(1);
			assert.strictEqual(local.length, 2);
			assert.deepStrictEqual(new Set(local.map(e => e.repoPath)), new Set(['/repo', '/linked']));
			for (const event of local) {
				assert.deepStrictEqual([...event.refs], ['refs/heads/main', 'refs/tags/v1']);
				assert.strictEqual(event.unnamedRefKinds.size, 0);
				assert.ok(event.observedAt != null);
			}
			tick(250);
			assert.strictEqual(local.length, 2);
		});

		for (const interval of [75, 119]) {
			it(`delivers independent batches ${interval} ms apart only on the trailing path`, async t => {
				const tick = clockFor(t);
				const { service, local, fire } = setupLeadingWatch(() => true);
				using cleanup = service;
				const expected = ['refs/heads/one', 'refs/heads/two', 'refs/heads/three'];
				for (const [index, ref] of expected.entries()) {
					if (index > 0) {
						tick(interval);
					}
					fire(ref);
					await Promise.resolve();
				}
				tick(249);
				assert.strictEqual(local.length, 0);
				tick(1);
				assert.strictEqual(local.length, 2);
				for (const event of local) {
					assert.deepStrictEqual([...event.refs], expected);
				}
				const previousOrdinal = Math.max(...local.map(e => e.observedAt!));
				fire('refs/heads/final');
				tick(120);
				assert.strictEqual(local.length, 4);
				for (const event of local.slice(2)) {
					assert.deepStrictEqual([...event.refs], ['refs/heads/final']);
					assert.ok(event.observedAt! > previousOrdinal);
				}
			});
		}

		it('delivers the linked index alongside a same-batch branch ref without widening sibling events', t => {
			const tick = clockFor(t);
			const { service, local, fire, fireLinked } = setupLeadingWatch(() => true);
			using cleanup = service;

			fireLinked('index');
			fire('refs/heads/main');
			tick(120);
			assert.strictEqual(local.length, 2);
			const primary = local.find(e => e.repoPath === '/repo');
			const linked = local.find(e => e.repoPath === '/linked');
			assert.deepStrictEqual([...primary!.changes], ['heads']);
			assert.deepStrictEqual([...linked!.changes], ['index', 'heads']);
			assert.deepStrictEqual([...linked!.refs], ['refs/heads/main']);
		});

		for (const mode of [
			'disabled',
			'index only',
			'index with tag',
			'index with remote',
			'late index',
			'late HEAD',
			'packed',
			'in-flight',
			'announcement',
			'suspended',
			'disposed',
		] as const) {
			it(`keeps ${mode} reports on the ordinary path`, async t => {
				const tick = clockFor(t);
				let inFlight = mode === 'in-flight';
				const { service, primarySub, linkedSub, global, local, fire, fireLinked } = setupLeadingWatch(
					mode === 'disabled' ? undefined : () => !inFlight,
				);
				using cleanup = service;

				if (mode === 'index only' || mode === 'index with tag' || mode === 'index with remote') {
					fireLinked('index');
					if (mode !== 'index only') {
						fire(mode === 'index with tag' ? 'refs/tags/v1' : 'refs/remotes/origin/main');
					}
				} else {
					fire('refs/heads/main');
				}
				if (mode === 'late index' || mode === 'late HEAD') {
					await Promise.resolve();
					fireLinked(mode === 'late index' ? 'index' : 'HEAD');
				} else if (mode === 'packed') {
					fire('packed-refs');
				} else if (mode === 'announcement') {
					service.noteSelfWrite('/linked', ['heads'], ['refs/heads/main']);
					fire('refs/heads/main');
				} else if (mode === 'suspended') {
					service.suspendAll();
				} else if (mode === 'disposed') {
					primarySub.dispose();
					linkedSub.dispose();
				}
				tick(1);
				inFlight = false;
				tick(119);
				assert.strictEqual(local.length, 0);
				if (mode === 'suspended') {
					tick(250);
					assert.strictEqual(local.length, 0);
					service.resumeAll();
					tick(120);
				}
				tick(130);
				assert.strictEqual(local.length, mode === 'disposed' ? 0 : mode === 'index only' ? 1 : 2);
				assert.strictEqual(global.length, local.length);
				const linked = local.find(e => e.repoPath === '/linked');
				if (mode.startsWith('index') || mode === 'late index') {
					assert.ok(linked?.changes.has('index'));
				} else if (mode === 'late HEAD') {
					assert.ok(linked?.changes.has('head'));
				} else if (mode === 'packed') {
					assert.ok(linked?.unnamedRefKinds.has('heads'));
				} else if (mode === 'announcement') {
					assert.deepStrictEqual([...linked!.announced], ['heads']);
				}
			});
		}
	});

	describe('watch', () => {
		it('returns a handle with a session', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);

			assert.ok(handle.session);
			assert.strictEqual(handle.session.repoPath, '/repo');

			handle.dispose();
			service.dispose();
		});

		it('returns the same session for the same repoPath', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle1 = service.watch('/repo', standardGitDir('/repo/.git'));
			const handle2 = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			assert.strictEqual(handle1.session, handle2.session);

			handle1.dispose();
			handle2.dispose();
			service.dispose();
		});

		it('creates different sessions for different repoPaths', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle1 = service.watch('/repo1', standardGitDir('/repo1/.git'));
			const handle2 = service.watch('/repo2', standardGitDir('/repo2/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			assert.notStrictEqual(handle1.session, handle2.session);

			handle1.dispose();
			handle2.dispose();
			service.dispose();
		});
	});

	describe('getSession', () => {
		it('returns the session for a watched repo', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);

			assert.strictEqual(service.getSession('/repo'), handle.session);

			handle.dispose();
			service.dispose();
		});

		it('returns undefined for an unwatched repo', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			assert.strictEqual(service.getSession('/nonexistent'), undefined);

			service.dispose();
		});

		it('returns undefined after handle is disposed', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			handle.dispose();

			assert.strictEqual(service.getSession('/repo'), undefined);

			service.dispose();
		});
	});

	describe('ref-counting', () => {
		it('keeps session alive while any handle is held', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle1 = service.watch('/repo', standardGitDir('/repo/.git'));
			const handle2 = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			handle1.dispose();
			assert.ok(service.getSession('/repo') != null);

			handle2.dispose();
			assert.strictEqual(service.getSession('/repo'), undefined);

			service.dispose();
		});

		it('handle dispose is idempotent', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			handle.dispose();
			handle.dispose(); // Should not throw or double-decrement

			assert.strictEqual(service.getSession('/repo'), undefined);

			service.dispose();
		});
	});

	describe('watcher lifecycle — opt-in', () => {
		it('creates no watchers until subscribe() is called', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);

			// Just watch() — no watchers yet
			assert.strictEqual(watchers.length, 0);

			handle.dispose();
			service.dispose();
		});

		it('creates watchers when first subscriber joins', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 30 });

			// Now watchers should exist
			assert.ok(watchers.length > 0);

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('disposes watchers when last subscriber leaves', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 30 });

			assert.ok(watchers.length > 0);
			const allDisposed = () => watchers.every(w => w.disposed);

			sub.dispose();

			// After last subscriber, watchers should be disposed
			assert.ok(allDisposed());

			handle.dispose();
			service.dispose();
		});
	});

	describe('full pipeline — standard repo', () => {
		it('delivers file system events through the full pipeline', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const received: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 30 });
			sub.onDidChange(e => received.push(e));

			// Find the root watcher created by the subscription
			const rootWatcher = watchers.find(w => w.basePath === '/repo/.git');
			assert.ok(rootWatcher, 'Root watcher should be created');

			// Simulate HEAD change
			rootWatcher.fire({ path: '/repo/.git/HEAD', reason: 'change' });

			// Wait for debounce
			await delay(60);

			assert.strictEqual(received.length, 1);
			assert.ok(received[0].changes.has('head'));
			assert.ok(received[0].changes.has('heads'));
			assert.strictEqual(received[0].repoPath, '/repo');

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('delivers events to multiple subscribers', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const received1: WatcherRepoChangeEvent[] = [];
			const received2: WatcherRepoChangeEvent[] = [];
			const sub1 = handle.session.subscribe({ delayMs: 30 });
			const sub2 = handle.session.subscribe({ delayMs: 50 });
			sub1.onDidChange(e => received1.push(e));
			sub2.onDidChange(e => received2.push(e));

			const rootWatcher = watchers.find(w => w.basePath === '/repo/.git');
			assert.ok(rootWatcher);

			rootWatcher.fire({ path: '/repo/.git/refs/heads/main', reason: 'change' });

			await delay(60);

			assert.strictEqual(received1.length, 1);
			assert.strictEqual(received2.length, 1);

			sub1.dispose();
			sub2.dispose();
			handle.dispose();
			service.dispose();
		});

		it('coalesces multiple events within debounce window', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 50,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const received: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 50 });
			sub.onDidChange(e => received.push(e));

			const rootWatcher = watchers.find(w => w.basePath === '/repo/.git');
			assert.ok(rootWatcher);

			rootWatcher.fire({ path: '/repo/.git/HEAD', reason: 'change' });
			rootWatcher.fire({ path: '/repo/.git/refs/tags/v1.0', reason: 'create' });

			await delay(80);

			assert.strictEqual(received.length, 1);
			assert.ok(received[0].changes.has('head'));
			assert.ok(received[0].changes.has('tags'));

			sub.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('full pipeline — worktree repos', () => {
		it('shares common watcher across worktrees', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handleA = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			const handleB = service.watch('/worktrees/B', worktreeGitDir('/repo/.git/worktrees/B', '/repo/.git'));
			assertHandle(handleA);
			assertHandle(handleB);

			const receivedA: WatcherRepoChangeEvent[] = [];
			const receivedB: WatcherRepoChangeEvent[] = [];

			const subA = handleA.session.subscribe({ delayMs: 30 });
			subA.onDidChange(e => receivedA.push(e));
			const subB = handleB.session.subscribe({ delayMs: 30 });
			subB.onDidChange(e => receivedB.push(e));

			// Count common watchers (pattern includes 'config')
			const commonWatchers = watchers.filter(w => w.basePath === '/repo/.git');
			// Should have at most 1 common watcher (shared)
			// Note: global forwarding also creates subscriptions which trigger watchers
			// The important thing is that the common git dir watcher is shared
			assert.ok(commonWatchers.length >= 1);

			// Fire a common event (refs/heads change)
			const commonWatcher = commonWatchers[0];
			commonWatcher.fire({ path: '/repo/.git/refs/heads/main', reason: 'change' });

			await delay(60);

			// Both sessions should receive the event
			assert.ok(receivedA.length >= 1);
			assert.ok(receivedB.length >= 1);

			subA.dispose();
			subB.dispose();
			handleA.dispose();
			handleB.dispose();
			service.dispose();
		});

		it('root watcher events go only to owning session', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handleA = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			const handleB = service.watch('/worktrees/B', worktreeGitDir('/repo/.git/worktrees/B', '/repo/.git'));
			assertHandle(handleA);
			assertHandle(handleB);

			const receivedA: WatcherRepoChangeEvent[] = [];
			const receivedB: WatcherRepoChangeEvent[] = [];

			const subA = handleA.session.subscribe({ delayMs: 30 });
			subA.onDidChange(e => receivedA.push(e));
			const subB = handleB.session.subscribe({ delayMs: 30 });
			subB.onDidChange(e => receivedB.push(e));

			// Find root watcher for worktree A
			const rootA = watchers.find(w => w.basePath === '/repo/.git/worktrees/A');
			assert.ok(rootA, 'Root watcher for worktree A should exist');

			rootA.fire({ path: '/repo/.git/worktrees/A/HEAD', reason: 'change' });

			await delay(60);

			assert.ok(receivedA.length >= 1);
			// B should not receive root events from A's watcher
			assert.strictEqual(receivedB.length, 0);

			subA.dispose();
			subB.dispose();
			handleA.dispose();
			handleB.dispose();
			service.dispose();
		});

		it("filters a sibling branch's commit out of a subscription scoped to its own refs, but not out of the global event", async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const globalReceived: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => globalReceived.push(e));

			const handleA = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			assertHandle(handleA);

			const receivedA: WatcherRepoChangeEvent[] = [];
			const subA = handleA.session.subscribe({ delayMs: 30, relevantRefs: () => ['refs/heads/A'] });
			subA.onDidChange(e => receivedA.push(e));

			const common = watchers.find(w => w.pattern === dotGitGlobCommon);
			assert.ok(common);

			// A commit on B, as git writes it: lock file, then rename over the ref
			common.fire({ path: '/repo/.git/refs/heads/B.lock', reason: 'create' });
			common.fire({ path: '/repo/.git/refs/heads/B', reason: 'create' });
			common.fire({ path: '/repo/.git/refs/heads/B.lock', reason: 'delete' });

			await delay(60);

			assert.strictEqual(receivedA.length, 0);
			assert.strictEqual(globalReceived.length, 1);
			assert.strictEqual(globalReceived[0].repoPath, '/worktrees/A');
			assert.ok(globalReceived[0].mayHaveChangedRef('refs/heads/B'));

			// A commit on A itself still arrives
			common.fire({ path: '/repo/.git/refs/heads/A', reason: 'change' });
			await delay(60);

			assert.strictEqual(receivedA.length, 1);
			assert.ok(receivedA[0].mayHaveChangedRef('refs/heads/A'));

			subA.dispose();
			handleA.dispose();
			service.dispose();
		});

		it("reports no change for a ref's lock file git removes without writing the ref", async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const globalReceived: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => globalReceived.push(e));

			const handleA = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			assertHandle(handleA);

			const receivedA: WatcherRepoChangeEvent[] = [];
			const subA = handleA.session.subscribe({ delayMs: 30, relevantRefs: () => ['refs/remotes/origin/HEAD'] });
			subA.onDidChange(e => receivedA.push(e));

			const common = watchers.find(w => w.pattern === dotGitGlobCommon);
			assert.ok(common);

			// A fetch that moved nothing: it locks the remote's HEAD to check its default branch, then releases it
			common.fire({ path: '/repo/.git/refs/remotes/origin/HEAD.lock', reason: 'create' });
			common.fire({ path: '/repo/.git/refs/remotes/origin/HEAD.lock', reason: 'delete' });

			await delay(60);

			assert.strictEqual(receivedA.length, 0);
			assert.strictEqual(globalReceived.length, 0);

			subA.dispose();
			handleA.dispose();
			service.dispose();
		});

		it('drops the admin entry reports of a worktree under a folder its provider ignores, in either spelling', async () => {
			const { factory, watchers } = createMockFactory();
			const gitdirs: Record<string, string> = {
				'/repo/.git/worktrees/x-1/gitdir': '/repo/.git/sync-tools-worktrees/x/.git\n',
				// Git writes the path the common git dir resolves to, through a symlink
				'/repo/.git/worktrees/x-2/gitdir': '/private/repo/.git/sync-tools-worktrees/y/.git\n',
				// Inside the git dir, but under no folder the provider registered: a user's own worktree
				'/repo/.git/worktrees/mine/gitdir': '/repo/.git/my-worktrees/x/.git\n',
			};
			const asked: string[] = [];
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
				readFile: path => {
					const normalized = normalizePath(path);
					if (normalized === '/repo/.git/config') {
						return Promise.resolve(new TextEncoder().encode('[core]\n'));
					}

					const content = gitdirs[normalized];
					return content != null
						? Promise.resolve(new TextEncoder().encode(content))
						: Promise.reject(new Error('ENOENT'));
				},
				readDirectory: path =>
					normalizePath(path) === '/repo/.git/worktrees'
						? Promise.resolve([
								['x-1', FileType.Directory],
								['x-2', FileType.Directory],
								['mine', FileType.Directory],
							] as [string, number][])
						: Promise.reject(new Error('ENOENT')),
				getIgnoredWorktreeRoots: repoPath => {
					asked.push(repoPath);
					return Promise.resolve([
						'/repo/.git/sync-tools-worktrees',
						'/private/repo/.git/sync-tools-worktrees',
					]);
				},
			});

			const handleA = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			assertHandle(handleA);

			const receivedA: WatcherRepoChangeEvent[] = [];
			const subA = handleA.session.subscribe({ delayMs: 30 });
			subA.onDidChange(e => receivedA.push(e));

			const common = watchers.find(w => w.pattern === dotGitGlobCommon);
			assert.ok(common);
			// A report arriving before the admin entries are first read is told at once
			for (let i = 0; i < 5; i++) {
				await new Promise(resolve => setImmediate(resolve));
			}

			common.fire({ path: '/repo/.git/worktrees/x-1/HEAD', reason: 'change' });
			common.fire({ path: '/repo/.git/worktrees/x-2/HEAD', reason: 'change' });
			await delay(60);
			assert.strictEqual(receivedA.length, 0);

			common.fire({ path: '/repo/.git/worktrees/mine/HEAD', reason: 'change' });
			await delay(60);
			assert.strictEqual(receivedA.length, 1);
			assert.deepStrictEqual(asked, ['/worktrees/A']);

			subA.dispose();
			handleA.dispose();
			service.dispose();
		});

		it('leaves the folders its provider ignores worktrees under unwatched beneath the common git dir', () => {
			const { factory, watchers } = createMockFactory();
			const asked: string[] = [];
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				getIgnoredWorktreeFolders: repoPath => {
					asked.push(repoPath);
					return ['sync-tools-worktrees'];
				},
			});

			const main = service.watch('/repo', standardGitDir('/repo/.git'));
			const linked = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
			assertHandle(main);
			assertHandle(linked);
			const subs = [main.session.subscribe({ delayMs: 30 }), linked.session.subscribe({ delayMs: 30 })];

			const excludes = (basePath: string, pattern?: string) =>
				watchers.find(w => w.basePath === basePath && (pattern == null || w.pattern === pattern))?.options
					?.excludes;
			assert.ok(excludes('/repo/.git', dotGitGlobCombined)?.includes('sync-tools-worktrees'));
			// Beside the main checkout, linked worktrees hear the common files through its root watcher
			assert.strictEqual(excludes('/repo/.git', dotGitGlobCommon), undefined);
			assert.ok(!excludes('/repo/.git/worktrees/A')?.includes('sync-tools-worktrees'));
			assert.ok(watchers.every(w => !w.options?.excludes?.includes('worktrees')));
			assert.deepStrictEqual(asked, ['/repo']);

			for (const sub of subs) {
				sub.dispose();
			}
			linked.dispose();
			main.dispose();
			service.dispose();
		});
	});

	describe('global onDidChangeRepository', () => {
		it('fires for all watched repos', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const globalReceived: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => globalReceived.push(e));

			const handle1 = service.watch('/repo1', standardGitDir('/repo1/.git'));
			const handle2 = service.watch('/repo2', standardGitDir('/repo2/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			const sub1 = handle1.session.subscribe({ delayMs: 30 });
			const sub2 = handle2.session.subscribe({ delayMs: 30 });

			// Fire events on both repos
			const watcher1 = watchers.find(w => w.basePath === '/repo1/.git');
			const watcher2 = watchers.find(w => w.basePath === '/repo2/.git');
			assert.ok(watcher1);
			assert.ok(watcher2);

			watcher1.fire({ path: '/repo1/.git/HEAD', reason: 'change' });
			watcher2.fire({ path: '/repo2/.git/refs/tags/v1.0', reason: 'create' });

			await delay(60);

			assert.strictEqual(globalReceived.length, 2);
			const repoPaths = globalReceived.map(e => e.repoPath);
			assert.ok(repoPaths.includes('/repo1'));
			assert.ok(repoPaths.includes('/repo2'));

			sub1.dispose();
			sub2.dispose();
			handle1.dispose();
			handle2.dispose();
			service.dispose();
		});

		it('treats a nested .gitignore change as an ignore change and a working-tree change', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
				defaultWorkingTreeDelayMs: 30,
			});

			const globalReceived: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => globalReceived.push(e));

			let gitIgnoreChanges = 0;
			const handle = service.watch('/repo', standardGitDir('/repo/.git'), {
				onGitIgnoreChanged: () => gitIgnoreChanges++,
			});
			assertHandle(handle);

			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			const repoSub = handle.session.subscribe({ delayMs: 30 });
			const workingTreeReceived: string[][] = [];
			wtSub.onDidChangeWorkingTree(e => workingTreeReceived.push([...e.paths]));

			const wtWatcher = watchers.find(w => w.basePath === '/repo');
			assert.ok(wtWatcher, 'working-tree watcher should exist');

			wtWatcher.fire({ path: '/repo/packages/a/.gitignore', reason: 'change' });
			await delay(60);

			assert.strictEqual(gitIgnoreChanges, 1);
			assert.strictEqual(globalReceived.filter(e => e.changed('ignores')).length, 1);
			assert.deepStrictEqual(
				workingTreeReceived,
				[['/repo/packages/a/.gitignore']],
				'a nested .gitignore is also a working-tree file (a tracked one shows as modified)',
			);

			// The root .gitignore stays an ignore change only
			wtWatcher.fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(60);

			assert.strictEqual(gitIgnoreChanges, 2);
			assert.strictEqual(globalReceived.filter(e => e.changed('ignores')).length, 2);
			assert.strictEqual(workingTreeReceived.length, 1, 'the root .gitignore is not a working-tree change');

			wtSub.dispose();
			repoSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('gates a nested .gitignore change on whether its directory is ignored, not the file', async () => {
			const files = new Map<string, string>([
				['/repo/.gitignore', 'dist/\n'],
				// Matches its own `*`, so the loaded rules call the file itself ignored
				['/repo/cache/.gitignore', '*\n'],
				['/repo/pkg/.gitignore', '*.gen.ts\n'],
				// Inside an ignored directory — git never reads it
				['/repo/dist/.gitignore', '!*\n'],
			]);
			const filter = new GitIgnoreFilter({
				repoPath: '/repo',
				gitDirPath: '/repo/.git',
				fs: {
					readFile: async uri => {
						const content = files.get(uri.path);
						if (content == null) throw new Error(`ENOENT: ${uri.path}`);
						return new TextEncoder().encode(content);
					},
					stat: async () => undefined,
					readDirectory: async () => [],
				},
				getGitIgnorePaths: async () => Array.from(files.keys(), p => p.slice('/repo/'.length)),
			});
			await filter.ready();
			assert.ok(filter.isIgnored('cache/.gitignore'), 'fixture: the loaded rules ignore the file itself');
			assert.ok(!filter.isIgnored('cache/'), "fixture: a directory's own rules don't ignore the directory");

			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				defaultWorkingTreeDelayMs: 20,
				getIgnoreFilter: () => filter,
			});
			let gitIgnoreChanges = 0;
			const handle = service.watch('/repo', standardGitDir('/repo/.git'), {
				onGitIgnoreChanged: () => gitIgnoreChanges++,
			});
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			await filter.ready();
			const wtWatcher = watchers.find(w => w.basePath === '/repo')!;

			files.set('/repo/cache/.gitignore', '*.bin\n');
			wtWatcher.fire({ path: '/repo/cache/.gitignore', reason: 'change' });
			await delay(40);
			assert.strictEqual(gitIgnoreChanges, 1, 'an edit of a .gitignore that ignores itself is an ignore change');
			await filter.ready();
			assert.ok(!filter.isIgnored('cache/a.txt'), 'the edit was read');

			files.delete('/repo/cache/.gitignore');
			wtWatcher.fire({ path: '/repo/cache/.gitignore', reason: 'delete' });
			await delay(40);
			assert.strictEqual(gitIgnoreChanges, 2, 'so is its deletion');
			await filter.ready();
			assert.ok(!filter.isIgnored('cache/a.bin'), 'the deleted rules no longer apply');

			wtWatcher.fire({ path: '/repo/dist/.gitignore', reason: 'change' });
			await delay(40);
			assert.strictEqual(gitIgnoreChanges, 2, 'a .gitignore in an ignored directory is not an ignore change');

			wtWatcher.fire({ path: '/repo/pkg/.gitignore', reason: 'change' });
			await delay(40);
			assert.strictEqual(gitIgnoreChanges, 3, 'an ordinary nested .gitignore is an ignore change');

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('routes a .gitignore change through the repo channel as an `ignores` change (fences closed worktrees)', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
				defaultWorkingTreeDelayMs: 30,
			});

			const globalReceived: WatcherRepoChangeEvent[] = [];
			service.onDidChangeRepository(e => globalReceived.push(e));

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);

			// Subscribing to the working tree starts the WT watcher — the one that sees `.gitignore`.
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			const repoSub = handle.session.subscribe({ delayMs: 30 });

			const wtWatcher = watchers.find(w => w.basePath === '/repo');
			assert.ok(wtWatcher, 'working-tree watcher should exist');

			wtWatcher.fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(60);

			// A closed secondary worktree has no `onGitIgnoreChanged` hook, so the ignore change must reach it as a
			// repo change (like `info/exclude`) to advance its status clock.
			const ignores = globalReceived.filter(e => e.repoPath === '/repo' && e.changed('ignores'));
			assert.strictEqual(ignores.length, 1, 'a .gitignore change must produce exactly one `ignores` repo change');

			wtSub.dispose();
			repoSub.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('global onDidChangeFetchHead', () => {
		it('fires with the repo key as FETCH_HEAD changes, before any hook', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const order: string[] = [];
			service.onDidChangeFetchHead(p => order.push(`global:${p}`));

			const handle = service.watch('/repo/', standardGitDir('/repo/.git'), {
				onFetchHeadChanged: p => order.push(`hook:${p}`),
			});
			assertHandle(handle);
			const sub = handle.session.subscribe();

			const gitDirWatcher = watchers.find(w => w.basePath === '/repo/.git');
			assert.ok(gitDirWatcher);
			gitDirWatcher.fire({ path: '/repo/.git/FETCH_HEAD', reason: 'change' });

			assert.deepStrictEqual(order, ['global:/repo', 'hook:/repo']);

			sub.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('working-tree noise filter', () => {
		/** Delivers one working-tree event per path and returns the paths the service reported */
		async function deliveredFor(repoPath: string, eventPaths: string[]): Promise<string[]> {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
				defaultWorkingTreeDelayMs: 30,
			});

			const handle = service.watch(repoPath, standardGitDir(`${repoPath}/.git`));
			assertHandle(handle);

			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			const received: string[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(...e.paths));

			const wtWatcher = watchers.find(w => w.basePath === repoPath);
			assert.ok(wtWatcher, 'working-tree watcher should exist');

			for (const path of eventPaths) {
				wtWatcher.fire({ path: path, reason: 'change' });
			}
			await delay(60);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
			return received.sort();
		}

		it('delivers changes in a worktree whose ancestor folder ends in .git', async () => {
			const root = '/home/u/src/app.git/feature';
			assert.deepStrictEqual(await deliveredFor(root, [`${root}/src/a.ts`]), [`${root}/src/a.ts`]);
		});

		it('delivers changes in a repository under a node_modules ancestor', async () => {
			const root = '/x/node_modules/pkg/repo';
			assert.deepStrictEqual(await deliveredFor(root, [`${root}/src/a.ts`]), [`${root}/src/a.ts`]);
		});

		it('still drops node_modules, nested .git and watchman cookies inside the tree', async () => {
			const root = '/home/u/src/app.git/feature';
			assert.deepStrictEqual(
				await deliveredFor(root, [
					`${root}/node_modules/x/index.js`,
					`${root}/packages/a/node_modules/x/index.js`,
					`${root}/vendor/lib/.git/HEAD`,
					`${root}/vendor/lib/.git/index.lock`,
					`${root}/.watchman-cookie-host-1-2`,
					`${root}/src/.watchman-cookie-host-1-3`,
					`${root}/src/a.ts`,
					`${root}/src/my.watchman-cookie-host-1-4`,
				]),
				[`${root}/src/a.ts`, `${root}/src/my.watchman-cookie-host-1-4`],
			);
		});

		it('delivers a tracked folder inside the tree whose name merely ends in .git', async () => {
			const root = '/repo';
			assert.deepStrictEqual(
				await deliveredFor(root, [`${root}/fixtures/repo.git/HEAD`, `${root}/my.github.io/x`]),
				[`${root}/fixtures/repo.git/HEAD`, `${root}/my.github.io/x`],
			);
		});

		it('keeps judging a path outside the root as a whole, and delivers it unfiltered otherwise', async () => {
			const root = '/repo';
			assert.deepStrictEqual(await deliveredFor(root, ['/elsewhere/node_modules/a', '/elsewhere/b.ts']), [
				'/elsewhere/b.ts',
			]);
		});

		it('buffers and replays with the same answer while the gitignore filter loads', async () => {
			const root = '/home/u/src/app.git/feature';
			const { factory, watchers } = createMockFactory();
			let load!: () => void;
			const filter = {
				ready: () =>
					new Promise<void>(resolve => {
						load = resolve;
					}),
				isIgnored: () => false,
				refresh: () => Promise.resolve(),
				revalidate: () => Promise.resolve(false),
			} as unknown as GitIgnoreFilter;
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				getIgnoreFilter: () => filter,
			});
			const handle = service.watch(root, standardGitDir(`${root}/.git`));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: string[][] = [];
			wtSub.onDidChangeWorkingTree(e => received.push([...e.paths].sort()));

			const wtWatcher = watchers.find(w => w.basePath === root);
			assert.ok(wtWatcher, 'working-tree watcher should exist');
			for (const path of [`${root}/src/a.ts`, `${root}/node_modules/x/i.js`, `${root}/vendor/.git/HEAD`]) {
				wtWatcher.fire({ path: path, reason: 'change' });
			}
			await delay(60);
			assert.deepStrictEqual(received, [], 'held back until the filter settles');

			load();
			await delay(60);
			assert.deepStrictEqual(received, [[`${root}/src/a.ts`]]);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('repo keys', () => {
		it('keys a Windows-shaped path the way status reads do, so every event lands on the cache key', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
				defaultWorkingTreeDelayMs: 30,
			});

			const raw = 'C:\\repo\\';
			const key = getRepositoryKey(raw);
			assert.notStrictEqual(key, raw);

			const repoEvents: string[] = [];
			const workingTreeEvents: string[] = [];
			service.onDidChangeRepository(e => repoEvents.push(e.repoPath));

			const handle = service.watch(raw, standardGitDir('C:/repo/.git'));
			assertHandle(handle);
			assert.strictEqual(handle.session.repoPath, key);

			// A host spelling the same repository differently joins the same session
			const other = service.watch('C:/repo', standardGitDir('C:/repo/.git'));
			assertHandle(other);
			assert.strictEqual(other.session, handle.session);
			assert.strictEqual(service.getSession('C:\\repo'), handle.session);

			const repoSub = handle.session.subscribe();
			const wtSub = handle.session.subscribeToWorkingTree();
			service.onDidChangeWorkingTree(p => workingTreeEvents.push(p));
			const [gitDirWatcher, wtWatcher] = watchers;
			assert.ok(gitDirWatcher != null && wtWatcher != null);

			gitDirWatcher.fire({ path: `${gitDirWatcher.basePath}/HEAD`, reason: 'change' });
			wtWatcher.fire({ path: `${wtWatcher.basePath}/src/a.ts`, reason: 'change' });
			await delay(60);

			assert.deepStrictEqual(repoEvents, [key]);
			assert.deepStrictEqual(workingTreeEvents, [key]);

			wtSub.dispose();
			repoSub.dispose();
			other.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('suspendAll / resumeAll', () => {
		it('suspends all sessions', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			const handle1 = service.watch('/repo1', standardGitDir('/repo1/.git'));
			const handle2 = service.watch('/repo2', standardGitDir('/repo2/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			service.suspendAll();

			assert.ok(handle1.session.suspended);
			assert.ok(handle2.session.suspended);

			handle1.dispose();
			handle2.dispose();
			service.dispose();
		});

		it('resumes all sessions with optional stagger delay', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle1 = service.watch('/repo1', standardGitDir('/repo1/.git'));
			const handle2 = service.watch('/repo2', standardGitDir('/repo2/.git'));
			assertHandle(handle1);
			assertHandle(handle2);

			const sub1 = handle1.session.subscribe({ delayMs: 30 });
			const sub2 = handle2.session.subscribe({ delayMs: 30 });

			// Suspend
			service.suspendAll();

			// Push events while suspended
			handle1.session.pushRepoChanges(['head']);
			handle2.session.pushRepoChanges(['tags']);

			// Resume with stagger
			service.resumeAll(session => {
				if (session.repoPath === '/repo1') return 0;
				return 50;
			});

			assert.ok(!handle1.session.suspended);
			assert.ok(!handle2.session.suspended);

			sub1.dispose();
			sub2.dispose();
			handle1.dispose();
			handle2.dispose();
			service.dispose();
		});

		it('a session created while globally suspended starts suspended', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			// Suspend globally before any session for this path exists (e.g. window blurred)
			service.suspendAll();

			const handle = service.watch('/late', standardGitDir('/late/.git'));
			assertHandle(handle);
			assert.ok(handle.session.suspended, 'late-joining session should inherit the global suspended state');

			handle.dispose();
			service.dispose();
		});

		it('resumeAll clears the global suspend so later-created sessions start unsuspended', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			service.suspendAll();
			service.resumeAll();

			const handle = service.watch('/after-resume', standardGitDir('/after-resume/.git'));
			assertHandle(handle);
			assert.ok(!handle.session.suspended, 'session created after resumeAll should not be suspended');

			handle.dispose();
			service.dispose();
		});
	});

	describe('dispose', () => {
		it('watch() returns undefined when service is already disposed', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });

			service.dispose();

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assert.strictEqual(handle, undefined);
		});

		it('disposes all sessions, watchers, and groups', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 30,
			});

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assert.ok(handle != null);
			handle.session.subscribe({ delayMs: 30 });

			assert.ok(watchers.length > 0);

			service.dispose();

			for (const w of watchers) {
				assert.ok(w.disposed, `Watcher at ${w.basePath} should be disposed`);
			}

			assert.strictEqual(service.getSession('/repo'), undefined);
		});
	});

	describe('overflow', () => {
		it('pushes one incomplete working-tree change', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultWorkingTreeDelayMs: 20 });
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));

			watchers.find(w => w.basePath === '/repo')!.fire({ path: '/repo', reason: 'overflow' });
			await delay(60);

			assert.deepStrictEqual(received, [true]);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('pushes it before the gitignore filter is ready', async () => {
			const { factory, watchers } = createMockFactory();
			const filter = {
				ready: () => new Promise<void>(() => {}),
				isIgnored: () => false,
				refresh: () => Promise.resolve(),
				revalidate: () => Promise.resolve(false),
			} as unknown as GitIgnoreFilter;
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				getIgnoreFilter: () => filter,
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));

			watchers.find(w => w.basePath === '/repo')!.fire({ path: '/repo/sub', reason: 'overflow' });
			await delay(60);

			assert.deepStrictEqual(received, [true]);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('replays the paths buffered while the gitignore filter loaded when the load fails', async () => {
			const { factory, watchers } = createMockFactory();
			let failLoad!: (reason: Error) => void;
			const filter = {
				ready: () =>
					new Promise<void>((_, reject) => {
						failLoad = reject;
					}),
				isIgnored: () => false,
				refresh: () => Promise.resolve(),
				revalidate: () => Promise.resolve(false),
			} as unknown as GitIgnoreFilter;
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				getIgnoreFilter: () => filter,
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: string[][] = [];
			wtSub.onDidChangeWorkingTree(e => received.push([...e.paths]));

			watchers.find(w => w.basePath === '/repo')!.fire({ path: '/repo/src/a.ts', reason: 'change' });
			await delay(60);
			assert.deepStrictEqual(received, [], 'held back until the filter settles');

			failLoad(new Error('load failed'));
			await delay(60);

			assert.deepStrictEqual(received, [['/repo/src/a.ts']]);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('reloads the ignore rules, since a lost .gitignore edit would leave them stale', async () => {
			const { factory, watchers } = createMockFactory();
			let refreshes = 0;
			const filter = {
				ready: () => Promise.resolve(),
				isIgnored: () => false,
				refresh: () => {
					refreshes++;
					return Promise.resolve();
				},
				revalidate: () => Promise.resolve(false),
			} as unknown as GitIgnoreFilter;
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				defaultWorkingTreeDelayMs: 20,
				getIgnoreFilter: () => filter,
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 20 });
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const changes: string[][] = [];
			sub.onDidChange(e => changes.push([...e.changes]));

			watchers.find(w => w.basePath === '/repo')!.fire({ path: '/repo', reason: 'overflow' });
			await delay(60);

			assert.strictEqual(refreshes, 1);
			assert.deepStrictEqual(changes, [['ignores']]);

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('a .git overflow clears the cache without unregistering the worktree', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const cache = new Cache();
			const gitDir = worktreeGitDir('/repo/.git/worktrees/wt', '/repo/.git');
			cache.registerRepoPath(fileUri('/worktrees/wt'), gitDir);
			assert.ok(cache.isRegistered('/worktrees/wt'));

			const changes: string[][] = [];
			service.onDidChangeRepository(e => {
				changes.push([...e.changes]);
				cache.onRepositoryChanged(e.repoPath, e.changes);
			});

			const handle = service.watch('/worktrees/wt', gitDir);
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 20 });

			watchers
				.find(w => w.basePath === '/repo/.git/worktrees/wt')!
				.fire({
					path: '/repo/.git/worktrees/wt',
					reason: 'overflow',
				});
			await delay(60);

			assert.strictEqual(changes.length, 1);
			assert.ok(changes[0].includes('heads'));
			assert.ok(!changes[0].includes('unknown'));
			assert.ok(cache.isRegistered('/worktrees/wt'), 'overflow must not unregister the path');
			assert.strictEqual(cache.isWorktree('/worktrees/wt'), true);

			// Control: 'unknown' is what would have unregistered it
			cache.onRepositoryChanged('/worktrees/wt', ['unknown']);
			assert.ok(!cache.isRegistered('/worktrees/wt'));

			sub.dispose();
			handle.dispose();
			service.dispose();
		});
	});

	describe('a watch placed asynchronously', () => {
		it("rescans the working tree once as the working-tree watch goes live, and doesn't ask the .git watcher", async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultWorkingTreeDelayMs: 20 });
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe();
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: { paths: number; incomplete: boolean }[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push({ paths: e.paths.size, incomplete: e.incomplete }));

			const gitDirWatchers = watchers.filter(w => w.basePath !== '/repo');
			assert.ok(gitDirWatchers.length > 0);
			for (const w of gitDirWatchers) {
				assert.ok(!('onDidStart' in (w.options ?? {})), `watcher at ${w.basePath}`);
			}

			const workingTree = watchers.find(w => w.basePath === '/repo')!;
			workingTree.start();
			await delay(60);
			assert.deepStrictEqual(received, [{ paths: 0, incomplete: true }]);

			workingTree.start();
			await delay(60);
			assert.strictEqual(received.length, 1, 'only the first report counts');

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('asks the working-tree watcher with polling on too', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				polling: { stat: () => Promise.resolve(undefined) },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree();

			const workingTree = watchers.find(w => w.basePath === '/repo');
			assert.strictEqual(typeof workingTree?.options?.onDidStart, 'function');

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		describe('isWorkingTreeStarting', () => {
			it('is true from placing the working-tree watch until it goes live, for a provider that says it will', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({ watchingProvider: { ...factory, callsOnDidStart: true } });
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false, 'no working-tree watch yet');

				const wtSub = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), true);

				watchers.find(w => w.basePath === '/repo')!.start();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it("is false for a provider that doesn't say it will", () => {
				const { factory } = createMockFactory();
				const service = new RepositoryWatchService({ watchingProvider: factory });
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree();

				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('is false, with no rescan, for a watch that went live inside createWatcher', async () => {
				const { factory } = createMockFactory();
				const provider: FileWatchingProvider = {
					...factory,
					callsOnDidStart: true,
					createWatcher: function (basePath, pattern, onEvent, options) {
						const watcher = factory.createWatcher(basePath, pattern, onEvent, options);
						if (basePath === '/repo') {
							options?.onDidStart?.();
						}
						return watcher;
					},
				};
				const service = new RepositoryWatchService({
					watchingProvider: provider,
					defaultWorkingTreeDelayMs: 20,
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
				let received = 0;
				wtSub.onDidChangeWorkingTree(() => received++);

				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);
				await delay(60);
				assert.strictEqual(received, 0);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('is false while the watch is unwatchable, and once it comes back', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({
					watchingProvider: { ...factory, callsOnDidStart: true },
					polling: { stat: () => Promise.resolve(undefined) },
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), true);

				const watcher = watchers.find(w => w.basePath === '/repo')!;
				watcher.report('unwatchable');
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				// Coming back rescans in place of a start the provider may never report
				watcher.report('reliable');
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('starts over with a re-created watcher, which only its own start ends', async () => {
				const { factory, watchers } = createMockFactory(true);
				const service = new RepositoryWatchService({
					watchingProvider: { ...factory, callsOnDidStart: true },
					getIgnoredDirectories: async () => ['dist'],
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree();
				const [first] = watchers.filter(w => w.basePath === '/repo');
				first.start();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				await delay(20);
				const [, second, ...rest] = watchers.filter(w => w.basePath === '/repo');
				assert.ok(second != null && rest.length === 0, 'the watcher was re-created excluding `dist`');
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), true);

				second.start();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), false);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it("isn't ended by a replaced watcher's start", async () => {
				const { factory, watchers } = createMockFactory(true);
				const service = new RepositoryWatchService({
					watchingProvider: { ...factory, callsOnDidStart: true },
					getIgnoredDirectories: async () => ['dist'],
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree();

				await delay(20);
				const [first, second] = watchers.filter(w => w.basePath === '/repo');
				assert.ok(first.disposed && second != null);

				first.start();
				assert.strictEqual(service.isWorkingTreeStarting('/repo'), true);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});
		});

		describe('isWorkingTreeWatched', () => {
			it('is true only while the .git directory is watched and the working-tree watch is live', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({ watchingProvider: { ...factory, callsOnDidStart: true } });
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const wtSub = handle.session.subscribeToWorkingTree();
				watchers.find(w => w.basePath === '/repo')!.start();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), false, 'no repo subscriber');

				const sub = handle.session.subscribe();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);

				wtSub.dispose();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), false, 'no working-tree subscriber');

				const again = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), false, 'the new watch has yet to go live');

				watchers
					.filter(w => w.basePath === '/repo')
					.at(-1)!
					.start();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);

				again.dispose();
				sub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('is false while the working-tree watch is unreliable, and each return to a live reliable watch fires onDidChangeWorkingTree', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({
					watchingProvider: factory,
					polling: { stat: () => Promise.resolve(undefined) },
				});
				let fired = 0;
				service.onDidChangeWorkingTree(() => fired++);
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const sub = handle.session.subscribe();

				const wtSub = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);
				assert.strictEqual(fired, 1, 'went live');

				wtSub.dispose();
				const again = handle.session.subscribeToWorkingTree();
				assert.strictEqual(fired, 2, 'went live again after the watch stopped');

				const watcher = watchers.filter(w => w.basePath === '/repo').at(-1)!;
				watcher.report('unreliable');
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), false);
				assert.strictEqual(fired, 2);

				watcher.report('reliable');
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);
				assert.strictEqual(fired, 3, 'reliable again');

				again.dispose();
				sub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('is false while the .git directory is polled in place of its watcher', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({
					watchingProvider: factory,
					polling: { stat: () => Promise.resolve(undefined) },
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const sub = handle.session.subscribe();
				const wtSub = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);

				const root = watchers.find(w => w.basePath === '/repo/.git')!;
				root.report('unwatchable');
				assert.strictEqual(service.isRepoWatched('/repo'), true, 'polled still counts as watched');
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), false);

				root.report('reliable');
				assert.strictEqual(service.isWorkingTreeWatched('/repo'), true);

				wtSub.dispose();
				sub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('is false for a linked worktree while its common files are polled, announcing each change of it', () => {
				const { factory, watchers } = createMockFactory();
				const service = new RepositoryWatchService({
					watchingProvider: factory,
					polling: { stat: () => Promise.resolve(undefined) },
				});
				const modes: string[] = [];
				service.onDidChangeWatchMode(e => modes.push(`${e.repoPath} ${e.mode}`));
				const handle = service.watch('/worktrees/A', worktreeGitDir('/repo/.git/worktrees/A', '/repo/.git'));
				assertHandle(handle);
				const sub = handle.session.subscribe();
				const wtSub = handle.session.subscribeToWorkingTree();
				assert.strictEqual(service.isWorkingTreeWatched('/worktrees/A'), true);

				const common = watchers.find(w => w.basePath === '/repo/.git')!;
				common.report('unwatchable');
				assert.strictEqual(service.isWorkingTreeWatched('/worktrees/A'), false);

				common.report('reliable');
				assert.strictEqual(service.isWorkingTreeWatched('/worktrees/A'), true);
				assert.deepStrictEqual(modes, ['/worktrees/A poll', '/worktrees/A events']);

				wtSub.dispose();
				sub.dispose();
				handle.dispose();
				service.dispose();
			});
		});
	});

	describe('index-aware working-tree event filtering', () => {
		function createIgnoredLogFilter(): GitIgnoreFilter {
			return new GitIgnoreFilter({
				repoPath: '/repo',
				gitDirPath: '/repo/.git',
				fs: {
					readFile: async uri => {
						if (uri.path !== '/repo/.gitignore') throw new Error('ENOENT');
						return new TextEncoder().encode('*.log\n');
					},
					stat: async () => undefined,
					readDirectory: async () => [],
				},
			});
		}

		it('delivers native matches and keeps them after metadata coverage is lost', { timeout: 5000 }, async () => {
			const { factory, watchers } = createMockFactory();
			const filter = createIgnoredLogFilter();
			using service = new RepositoryWatchService({
				watchingProvider: {
					...factory,
					supportsTrackedGitIgnorePaths: true,
					createGitIgnoringWatcher: (basePath, emit, options) => {
						options.onDidStart?.();
						return Object.assign(factory.createWatcher(basePath, '**', emit, options), {
							refreshGitIgnores: async () => {},
						});
					},
				},
				getIgnoreFilter: () => filter,
				getGitIgnoreWatchInputs: async () => ({
					infoExcludePath: '/repo/.git/info/exclude',
					excludesFilePath: null,
					configWatchPaths: [],
					ignoreCase: false,
					protectedDirectories: [],
					protectedPaths: ['protected.log'],
				}),
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			using repo = handle.session.subscribe();
			watchers[0].start();
			using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
			let ready = defer<void>();
			let delivered = defer<WorkingTreeChangeEvent>();
			using listener = tree.onDidChangeWorkingTree(event => {
				if (event.incomplete) {
					ready.fulfill();
				} else {
					delivered.fulfill(event);
				}
			});
			await ready.promise;
			const delegate = watchers.at(-1)!;
			delegate.fire({ path: '/repo/promoted.log', reason: 'change' });
			assert.deepStrictEqual((await delivered.promise).paths, new Set(['/repo/promoted.log']));

			ready = defer<void>();
			watchers[0].report('unwatchable');
			await ready.promise;
			assert.ok(delegate.disposed);
			delivered = defer<WorkingTreeChangeEvent>();
			const fallback = watchers.at(-1)!;
			fallback.fire({ path: '/repo/.git/index', reason: 'change' });
			fallback.fire({ path: '/repo/protected.log', reason: 'change' });
			assert.deepStrictEqual((await delivered.promise).paths, new Set(['/repo/protected.log']));
		});

		for (const tracked of [true, false]) {
			it(
				`handles startup ignore matches without metadata coverage for tracked protection ${tracked}`,
				{ timeout: 5000 },
				async () => {
					const { factory, watchers } = createMockFactory();
					const filter = createIgnoredLogFilter();
					using service = new RepositoryWatchService({
						watchingProvider: { ...factory, supportsTrackedGitIgnorePaths: tracked },
						getIgnoreFilter: () => filter,
					});
					const handle = service.watch('/repo', standardGitDir('/repo/.git'));
					assertHandle(handle);
					using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
					const received = defer<WorkingTreeChangeEvent>();
					using listener = tree.onDidChangeWorkingTree(event => received.fulfill(event));
					const watcher = watchers.at(-1)!;
					watcher.fire({ path: '/repo/protected.log', reason: 'change' });
					watcher.fire({ path: '/repo/visible', reason: 'change' });
					assert.deepStrictEqual(
						(await received.promise).paths,
						new Set(tracked ? ['/repo/protected.log', '/repo/visible'] : ['/repo/visible']),
					);
				},
			);
		}

		it(
			'keeps literal POSIX backslashes in a name resembling a metadata path',
			{
				skip: process.platform === 'win32',
				timeout: 5_000,
			},
			async () => {
				const { factory, watchers } = createMockFactory();
				const filter = createIgnoredLogFilter();
				const check = mock.fn(async (_paths: readonly string[]) => new Set<string>());
				using service = new RepositoryWatchService({
					watchingProvider: factory,
					getIgnoreFilter: () => filter,
					getIgnorePathChecker: () => check,
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
				const received = defer<WorkingTreeChangeEvent>();
				using listener = tree.onDidChangeWorkingTree(received.fulfill);
				const name = 'asset\\.git\\tracked.log';
				watchers[0].fire({ path: '/repo/.git/ignored.log', reason: 'change' });
				watchers[0].fire({ path: `/repo/${name}`, reason: 'change' });
				assert.deepStrictEqual([...(await received.promise).paths], [`/repo/${name}`]);
				assert.deepStrictEqual(check.mock.calls[0]?.arguments[0], [name]);
			},
		);

		it('cancels a pending Git check while suspended and reconciles on resume', { timeout: 5_000 }, async () => {
			const { factory, watchers } = createMockFactory();
			const filter = createIgnoredLogFilter();
			const checking = defer<AbortSignal>();
			const result = defer<ReadonlySet<string>>();
			using service = new RepositoryWatchService({
				watchingProvider: factory,
				getIgnoreFilter: () => filter,
				getIgnorePathChecker: () => (_, cancellation) => {
					checking.fulfill(cancellation);
					return result.promise;
				},
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			using subscription = handle.session.subscribeToWorkingTree({ delayMs: 0 });
			const watcher = watchers.find(w => w.basePath === '/repo');
			assert.ok(watcher != null);

			watcher.fire({ path: '/repo/tracked.log', reason: 'change' });
			const signal = await checking.promise;
			service.suspendAll();
			assert.ok(signal.aborted);
			result.fulfill(new Set<string>());

			const reconciled = defer<WorkingTreeChangeEvent>();
			using listener = subscription.onDidChangeWorkingTree(reconciled.fulfill);
			service.resumeAll(() => 0);
			const event = await reconciled.promise;
			assert.ok(event.incomplete);
			assert.strictEqual(event.paths.size, 0);
			handle.dispose();
		});

		it(
			'invalidates a pending ignore check after an announced index write without a metadata watch',
			{ timeout: 5000 },
			async () => {
				const { factory, watchers } = createMockFactory();
				const filter = createIgnoredLogFilter();
				const checking = defer<AbortSignal>();
				const result = defer<ReadonlySet<string>>();
				using service = new RepositoryWatchService({
					watchingProvider: factory,
					getIgnoreFilter: () => filter,
					getIgnorePathChecker: () => (_, cancellation) => {
						checking.fulfill(cancellation);
						return result.promise;
					},
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using subscription = handle.session.subscribeToWorkingTree({ delayMs: 0 });
				assert.strictEqual(watchers.length, 1);
				watchers[0].fire({ path: '/repo/output.log', reason: 'change' });
				const signal = await checking.promise;
				const reconciled = defer<WorkingTreeChangeEvent>();
				using listener = subscription.onDidChangeWorkingTree(reconciled.fulfill);
				service.noteSelfWrite('/repo', ['index']);
				assert.ok(signal.aborted);
				result.fulfill(new Set(['output.log']));
				assert.ok((await reconciled.promise).incomplete);
			},
		);

		it('invalidates an in-flight ignore check when shared excludes change', { timeout: 5000 }, async () => {
			const { factory, watchers } = createMockFactory();
			const filter = createIgnoredLogFilter();
			const checking = defer<AbortSignal>();
			const result = defer<ReadonlySet<string>>();
			using service = new RepositoryWatchService({
				watchingProvider: factory,
				getIgnoreFilter: () => filter,
				getIgnorePathChecker: () => (_, cancellation) => {
					checking.fulfill(cancellation);
					return result.promise;
				},
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			using repo = handle.session.subscribe({ delayMs: 0 });
			using subscription = handle.session.subscribeToWorkingTree({ delayMs: 0 });
			const tree = watchers.find(w => w.basePath === '/repo')!;
			const gitDir = watchers.find(w => w.basePath === '/repo/.git')!;
			tree.fire({ path: '/repo/output.log', reason: 'change' });
			const signal = await checking.promise;
			const reconciled = defer<WorkingTreeChangeEvent>();
			using listener = subscription.onDidChangeWorkingTree(reconciled.fulfill);
			gitDir.fire({ path: '/repo/.git/info/exclude', reason: 'change' });
			assert.ok(signal.aborted);
			result.fulfill(new Set(['output.log']));
			assert.ok((await reconciled.promise).incomplete);
		});

		for (const indexFirst of [true, false]) {
			it(
				`reconciles an ignored rename when the index notification comes ${indexFirst ? 'first' : 'last'}`,
				{ timeout: 5_000 },
				async () => {
					const { factory, watchers } = createMockFactory(true);
					const filter = createIgnoredLogFilter();
					using service = new RepositoryWatchService({
						watchingProvider: factory,
						getIgnoreFilter: () => filter,
						getIgnorePathChecker: () => async () => new Set(['old.log']),
						getIgnoredDirectories: async () => [],
					});
					const handle = service.watch('/repo', standardGitDir('/repo/.git'));
					assertHandle(handle);
					using repo = handle.session.subscribe({ delayMs: 0 });
					using subscription = handle.session.subscribeToWorkingTree({ delayMs: 0 });
					const tree = watchers.find(w => w.basePath === '/repo');
					const gitDir = watchers.find(w => w.basePath === '/repo/.git');
					assert.ok(tree != null && gitDir != null);
					gitDir.start();

					const delivered = defer<void>();
					const reconciled = defer<void>();
					using listener = subscription.onDidChangeWorkingTree(event => {
						if (event.paths.has('/repo/new.log')) {
							delivered.fulfill();
						}
						if (event.incomplete) {
							reconciled.fulfill();
						}
					});
					if (indexFirst) {
						gitDir.fire({ path: '/repo/.git/index', reason: 'change' });
					}

					tree.fire({ path: '/repo/old.log', reason: 'delete' });
					tree.fire({ path: '/repo/new.log', reason: 'create' });
					await delivered.promise;
					await reconciled.promise;
					if (!indexFirst) {
						gitDir.fire({ path: '/repo/.git/index', reason: 'change' });
					}
					handle.dispose();
				},
			);
		}
	});

	describe('provider-managed Git ignore pruning', () => {
		const inputs = {
			infoExcludePath: '/repo/.git/info/exclude',
			excludesFilePath: null,
			ignoreCase: false,
			protectedDirectories: [],
		};

		for (const partial of [
			{ ...inputs, configWatchPaths: [] },
			{ ...inputs, protectedPaths: [] },
		]) {
			it(`withdraws an opted-in watcher without ${'protectedPaths' in partial ? 'config candidates' : 'indexed paths'}`, async () => {
				const { factory, watchers } = createMockFactory();
				const refresh = mock.fn(async () => {});
				const withdrawn = defer<void>();
				using service = new RepositoryWatchService({
					watchingProvider: {
						...factory,
						supportsTrackedGitIgnorePaths: true,
						createGitIgnoringWatcher: () =>
							mixinDisposable({ refreshGitIgnores: refresh }, withdrawn.fulfill),
					},
					getGitIgnoreWatchInputs: async () => partial,
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using repo = handle.session.subscribe();
				watchers[0].start();
				using tree = handle.session.subscribeToWorkingTree();
				await withdrawn.promise;
				assert.strictEqual(refresh.mock.callCount(), 0);
				assert.deepStrictEqual(watchers.at(-1)?.options?.excludes, workingTreeExcludes);
			});
		}

		for (const supported of [true, false]) {
			it(`requires live linked and common metadata coverage with tracked protection support ${supported}`, async () => {
				const { factory, watchers } = createMockFactory();
				const create = mock.fn<FileWatchingProvider['createWatcher']>(factory.createWatcher);
				using service = new RepositoryWatchService({
					watchingProvider: {
						...factory,
						supportsTrackedGitIgnorePaths: supported,
						createGitIgnoringWatcher: (basePath, emit, options) =>
							Object.assign(create(basePath, '**', emit, options), { refreshGitIgnores: async () => {} }),
					},
					getIgnorePathChecker: () => async () => new Set(),
					getGitIgnoreWatchInputs: async () => ({ ...inputs, protectedPaths: [], configWatchPaths: [] }),
				});
				const handle = service.watch('/linked', worktreeGitDir('/main/.git/worktrees/linked', '/main/.git'));
				assertHandle(handle);
				using tree = handle.session.subscribeToWorkingTree();
				using repo = handle.session.subscribe();
				const checkout = watchers.find(w => w.basePath === '/main/.git/worktrees/linked')!;
				const common = watchers.find(w => w.basePath === '/main/.git')!;
				checkout.report('unwatchable');
				common.start();
				checkout.report('reliable');
				assert.strictEqual(create.mock.callCount(), 0);
				checkout.start();
				assert.strictEqual(create.mock.callCount(), supported ? 1 : 0);
				const delegated = watchers.at(-1)!;
				common.report('unreliable');
				if (supported) {
					assert.ok(delegated.disposed);
					assert.deepStrictEqual(watchers.at(-1)?.options?.excludes, workingTreeExcludes);
				}

				common.report('reliable');
				assert.strictEqual(create.mock.callCount(), supported ? 2 : 0);
			});
		}

		it('keeps an ordinary watch when a tracked provider declines after both metadata watches start', () => {
			const { factory, watchers } = createMockFactory(true);
			const decline = mock.fn(() => undefined);
			const directories = mock.fn(async () => ['build']);
			using service = new RepositoryWatchService({
				watchingProvider: {
					...factory,
					supportsTrackedGitIgnorePaths: true,
					createGitIgnoringWatcher: decline,
				},
				getGitIgnoreWatchInputs: async () => ({ ...inputs, protectedPaths: [], configWatchPaths: [] }),
				getIgnoredDirectories: directories,
			});
			const handle = service.watch('/linked', worktreeGitDir('/main/.git/worktrees/linked', '/main/.git'));
			assertHandle(handle);
			using repo = handle.session.subscribe();
			using tree = handle.session.subscribeToWorkingTree();
			const ordinary = watchers.find(w => w.basePath === '/linked')!;
			const common = watchers.find(w => w.basePath === '/main/.git')!;
			const checkout = watchers.find(w => w.basePath === '/main/.git/worktrees/linked')!;
			common.start();
			assert.strictEqual(decline.mock.callCount(), 0);
			checkout.start();
			assert.strictEqual(decline.mock.callCount(), 1);
			assert.strictEqual(ordinary.disposed, false);
			assert.strictEqual(watchers.filter(w => w.basePath === '/linked').length, 1);
			assert.strictEqual(directories.mock.callCount(), 0);
		});

		it(
			'fences tracked recovery by working-tree readiness and ownership without a checker or polling',
			{ timeout: 5000 },
			async () => {
				const { factory, watchers } = createMockFactory(true);
				const first = defer<void>();
				const recovering = defer<void>();
				const pending = defer<void>();
				const pendingStarted = defer<void>();
				const refresh = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(async reason => {
					if (reason === 'initial') {
						first.fulfill();
					} else if (reason === 'recovery' && !recovering.pending && pendingStarted.pending) {
						pendingStarted.fulfill();
						await pending.promise;
					} else {
						recovering.fulfill();
					}
				});
				using service = new RepositoryWatchService({
					watchingProvider: {
						...factory,
						supportsTrackedGitIgnorePaths: true,
						createGitIgnoringWatcher: (basePath, emit, options) =>
							Object.assign(factory.createWatcher(basePath, '**', emit, options), {
								refreshGitIgnores: refresh,
							}),
					},
					getGitIgnoreWatchInputs: async () => ({ ...inputs, protectedPaths: [], configWatchPaths: [] }),
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using repo = handle.session.subscribe();
				const metadata = watchers[0];
				metadata.start();
				using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
				const delegate = watchers.at(-1)!;
				await first.promise;
				delegate.report('unwatchable');
				delegate.report('reliable');
				await delay(550);
				assert.strictEqual(refresh.mock.callCount(), 1);
				delegate.start();
				await recovering.promise;
				await delay(20);
				assert.ok(!service.isWorkingTreeStarting('/repo'));

				delegate.report('unwatchable');
				delegate.report('reliable');
				await pendingStarted.promise;
				assert.strictEqual(refresh.mock.callCount(), 3);
				delegate.fire({ path: '/repo/brought-in/.gitignore', reason: 'create' });
				metadata.report('unreliable');
				const ordinary = watchers.at(-1)!;
				assert.ok(delegate.disposed);
				assert.deepStrictEqual(ordinary.options?.excludes, workingTreeExcludes);
				pending.cancel(new Error('disposed during recovery'));
				metadata.report('reliable');
				const replacement = watchers.at(-1)!;
				delegate.report('unwatchable');
				delegate.fire({ path: '/repo', reason: 'overflow' });
				replacement.start();
				await delay(550);
				assert.strictEqual(replacement.disposed, false);
				assert.strictEqual(refresh.mock.callCount(), 5);
				assert.ok(!service.isWorkingTreeStarting('/repo'));
			},
		);

		for (const invalidator of ['unwatchable', 'index'] as const) {
			it(
				`restores ordinary watching when a delegated refresh rejects after ${invalidator}`,
				{ timeout: 5000 },
				async () => {
					const { factory, watchers } = createMockFactory();
					const refreshStarted = defer<void>();
					const refresh = defer<void>();
					using service = new RepositoryWatchService({
						watchingProvider: {
							...factory,
							supportsTrackedGitIgnorePaths: true,
							createGitIgnoringWatcher: (basePath, emit, options) =>
								Object.assign(factory.createWatcher(basePath, '**', emit, options), {
									refreshGitIgnores: async (reason: GitIgnoreRefreshReason) => {
										if (reason === 'worktree') {
											refreshStarted.fulfill();
											await refresh.promise;
										}
									},
								}),
						},
						getGitIgnoreWatchInputs: async () => ({ ...inputs, protectedPaths: [], configWatchPaths: [] }),
					});
					const checkoutGitDir = '/main/.git/worktrees/linked';
					const handle = service.watch('/linked', worktreeGitDir(checkoutGitDir, '/main/.git'));
					assertHandle(handle);
					using repo = handle.session.subscribe();
					const checkout = watchers.find(w => w.basePath === checkoutGitDir)!;
					const common = watchers.find(w => w.basePath === '/main/.git')!;
					checkout.start();
					common.start();
					using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
					const ready = defer<void>();
					const edited = defer<WorkingTreeChangeEvent>();
					using listener = tree.onDidChangeWorkingTree(event => {
						if (event.incomplete) {
							ready.fulfill();
						}
						if (event.paths.has('/linked/visible.js')) {
							edited.fulfill(event);
						}
					});
					const delegate = watchers.findLast(w => w.basePath === '/linked')!;
					delegate.start();
					await ready.promise;
					delegate.fire({ path: '/linked/.gitignore', reason: 'change' });
					await refreshStarted.promise;

					if (invalidator === 'unwatchable') {
						delegate.report('unwatchable');
					} else {
						checkout.fire({ path: `${checkoutGitDir}/index`, reason: 'change' });
					}
					assert.strictEqual(delegate.disposed, false);
					refresh.cancel(new Error('provider gave up delegation'));
					await new Promise<void>(resolve => setImmediate(resolve));

					assert.ok(delegate.disposed);
					assert.ok(!checkout.disposed && !common.disposed);
					const ordinary = watchers.findLast(w => w.basePath === '/linked')!;
					assert.notStrictEqual(ordinary, delegate);
					ordinary.start();
					assert.strictEqual(service.isWorkingTreeStarting('/linked'), false);
					ordinary.fire({ path: '/linked/visible.js', reason: 'change' });
					assert.strictEqual((await edited.promise).repoPath, '/linked');
				},
			);
		}

		it(
			're-reads new nested rules and tracked protections after native coverage starts',
			{ timeout: 5000 },
			async () => {
				const { factory, watchers } = createMockFactory(true);
				const initial = defer<void>();
				const started = defer<void>();
				const verification = defer<void>();
				const verifying = defer<void>();
				const latestVerification = defer<void>();
				const verifyingLatest = defer<void>();
				let refreshedInputs = { ...inputs, protectedDirectories: ['out'] };
				let edited = false;
				const filter = new GitIgnoreFilter({
					repoPath: '/repo',
					gitDirPath: '/repo/.git',
					fs: {
						readFile: async uri => {
							if (uri.path.endsWith('/nested/.gitignore')) return new TextEncoder().encode('hidden.js\n');

							assert.strictEqual(uri.path, '/repo/.gitignore');
							return new TextEncoder().encode(edited ? '' : 'out/\n');
						},
						stat: async () => undefined,
						readDirectory: async () => [],
					},
					getGitIgnorePaths: async () => (edited ? ['nested/.gitignore'] : []),
				});
				const refreshGitIgnores = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(reason => {
					if (reason === 'initial') {
						started.fulfill();
						return initial.promise;
					}

					if (verifying.pending) {
						verifying.fulfill();
						return verification.promise;
					}

					verifyingLatest.fulfill();
					return latestVerification.promise;
				});
				using service = new RepositoryWatchService({
					watchingProvider: {
						...factory,
						callsOnDidStart: true,
						createGitIgnoringWatcher: (basePath, onEvent, options) =>
							Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
								refreshGitIgnores: refreshGitIgnores,
							}),
					},
					getGitIgnoreWatchInputs: async (_, __, options) =>
						options?.refreshConfig && edited ? refreshedInputs : inputs,
					getIgnoreFilter: () => filter,
					defaultWorkingTreeDelayMs: 20,
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using repoSub = handle.session.subscribe();
				using wtSub = handle.session.subscribeToWorkingTree();
				const readyEvent = defer<WorkingTreeChangeEvent>();
				using listener = wtSub.onDidChangeWorkingTree(readyEvent.fulfill);
				await started.promise;
				await filter.ready();
				assert.ok(filter.isIgnored('out/file'));

				edited = true;
				const watcher = watchers.find(w => w.basePath === '/repo')!;
				watcher.start();
				initial.fulfill();
				await verifying.promise;
				assert.ok(service.isWorkingTreeStarting('/repo'));
				assert.ok(readyEvent.pending);
				assert.ok(!filter.isIgnored('out/file'));
				assert.ok(filter.isIgnored('nested/hidden.js'));
				assert.deepStrictEqual(
					refreshGitIgnores.mock.calls.map(call => call.arguments),
					[
						['initial', inputs],
						['recovery', refreshedInputs],
					],
				);

				refreshedInputs = { ...inputs, protectedDirectories: ['latest'] };
				watcher.fire({ path: '/repo/.gitignore', reason: 'change' });
				verification.fulfill();
				await verifyingLatest.promise;
				assert.ok(service.isWorkingTreeStarting('/repo'));
				assert.ok(readyEvent.pending);
				assert.deepStrictEqual(refreshGitIgnores.mock.calls[2].arguments, ['recovery', refreshedInputs]);

				latestVerification.fulfill();
				assert.deepStrictEqual(await readyEvent.promise, {
					repoPath: '/repo',
					paths: new Set(),
					incomplete: true,
				});
				assert.ok(!service.isWorkingTreeStarting('/repo'));
			},
		);

		for (const unavailableAtPlacement of [true, false]) {
			it(
				`waits for verified rules after ${unavailableAtPlacement ? 'synchronous unavailability' : 'loss during verification'} without a start callback`,
				{ timeout: 5000 },
				async () => {
					const { factory, watchers } = createMockFactory(true, basePath =>
						unavailableAtPlacement && basePath === '/repo' ? 'unwatchable' : undefined,
					);
					const initialRequested = defer<void>();
					const staleRequested = defer<void>();
					const stale = defer<void>();
					const currentRequested = defer<void>();
					const current = defer<void>();
					const refresh = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(reason => {
						if (reason === 'initial') {
							initialRequested.fulfill();
							return Promise.resolve();
						}
						if (!unavailableAtPlacement && staleRequested.pending) {
							staleRequested.fulfill();
							return stale.promise;
						}

						currentRequested.fulfill();
						return current.promise;
					});
					using service = new RepositoryWatchService({
						watchingProvider: {
							...factory,
							callsOnDidStart: true,
							createGitIgnoringWatcher: (basePath, onEvent, options) =>
								Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
									refreshGitIgnores: refresh,
								}),
						},
						polling: { stat: async () => undefined },
						getGitIgnoreWatchInputs: async () => inputs,
						defaultWorkingTreeDelayMs: 20,
					});
					const handle = service.watch('/repo', standardGitDir('/repo/.git'));
					assertHandle(handle);
					using repoSub = handle.session.subscribe();
					using wtSub = handle.session.subscribeToWorkingTree();
					const loss = defer<WorkingTreeChangeEvent>();
					const ready = defer<WorkingTreeChangeEvent>();
					const changed = mock.fn((event: WorkingTreeChangeEvent) => {
						if (!unavailableAtPlacement && loss.pending) {
							loss.fulfill(event);
						} else {
							ready.fulfill(event);
						}
					});
					using listener = wtSub.onDidChangeWorkingTree(changed);
					await initialRequested.promise;

					const candidate = watchers.find(w => w.basePath === '/repo')!;
					if (!unavailableAtPlacement) {
						await staleRequested.promise;
						candidate.report('unwatchable');
						assert.deepStrictEqual(await loss.promise, {
							repoPath: '/repo',
							paths: new Set(),
							incomplete: true,
						});
					}
					assert.ok(!service.isWorkingTreeStarting('/repo'));

					stale.fulfill();
					await new Promise<void>(resolve => setImmediate(resolve));
					assert.ok(currentRequested.pending);
					assert.ok(ready.pending);

					candidate.report('reliable');
					await currentRequested.promise;
					assert.ok(service.isWorkingTreeStarting('/repo'));
					assert.ok(ready.pending);

					current.fulfill();
					assert.deepStrictEqual(await ready.promise, {
						repoPath: '/repo',
						paths: new Set(),
						incomplete: true,
					});
					assert.ok(!service.isWorkingTreeStarting('/repo'));

					candidate.start();
					await delay(40);
					assert.strictEqual(changed.mock.callCount(), unavailableAtPlacement ? 1 : 2);
				},
			);
		}

		for (const overflow of [true, false]) {
			it(
				`waits for new verification after ${overflow ? 'overflow during refresh' : 'an ignore edit before a late start callback'}`,
				{ timeout: 5000 },
				async () => {
					const { factory, watchers } = createMockFactory(true);
					const firstRequested = defer<void>();
					const first = defer<void>();
					const latestRequested = defer<void>();
					const latest = defer<void>();
					const refresh = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(reason => {
						if (reason === 'initial') return Promise.resolve();

						if (firstRequested.pending) {
							firstRequested.fulfill();
							return first.promise;
						}

						latestRequested.fulfill();
						return latest.promise;
					});
					using service = new RepositoryWatchService({
						watchingProvider: {
							...factory,
							callsOnDidStart: true,
							createGitIgnoringWatcher: (basePath, onEvent, options) =>
								Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
									refreshGitIgnores: refresh,
								}),
						},
						getGitIgnoreWatchInputs: async () => inputs,
						defaultWorkingTreeDelayMs: 20,
					});
					const handle = service.watch('/repo', standardGitDir('/repo/.git'));
					assertHandle(handle);
					using repoSub = handle.session.subscribe();
					using wtSub = handle.session.subscribeToWorkingTree();
					const loss = defer<WorkingTreeChangeEvent>();
					const ready = defer<WorkingTreeChangeEvent>();
					using listener = wtSub.onDidChangeWorkingTree(event => {
						if (overflow && loss.pending) {
							loss.fulfill(event);
						} else {
							ready.fulfill(event);
						}
					});

					await firstRequested.promise;
					const candidate = watchers.find(w => w.basePath === '/repo')!;
					if (overflow) {
						candidate.fire({ path: '/repo', reason: 'overflow' });
						assert.deepStrictEqual(await loss.promise, {
							repoPath: '/repo',
							paths: new Set(),
							incomplete: true,
						});
						assert.ok(latestRequested.pending);
						first.fulfill();
					} else {
						first.fulfill();
						await new Promise<void>(resolve => setImmediate(resolve));
						candidate.fire({ path: '/repo/.gitignore', reason: 'change' });
					}

					candidate.start();
					assert.ok(service.isWorkingTreeStarting('/repo'));
					await latestRequested.promise;
					assert.ok(service.isWorkingTreeStarting('/repo'));
					assert.ok(ready.pending);
					assert.strictEqual(refresh.mock.calls[2].arguments[0], 'recovery');

					latest.fulfill();
					assert.deepStrictEqual(await ready.promise, {
						repoPath: '/repo',
						paths: new Set(),
						incomplete: true,
					});
					assert.ok(!service.isWorkingTreeStarting('/repo'));
				},
			);
		}

		for (const polling of [true, false]) {
			it(`withdraws a pending delegate on failed placement and recovers ${polling ? 'through polling' : 'on resume'}`, async () => {
				const { factory, watchers } = createMockFactory(true);
				const started = defer<void>();
				const initial = defer<void>();
				let canPlaceFallback = false;
				const changed = mock.fn<(event: WorkingTreeChangeEvent) => void>();
				const refreshGitIgnores = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(() => {
					started.fulfill();
					return initial.promise;
				});
				using service = new RepositoryWatchService({
					watchingProvider: {
						...factory,
						callsOnDidStart: true,
						createWatcher: (basePath, pattern, onEvent, options) => {
							if (basePath === '/repo' && !canPlaceFallback) {
								throw new Error('temporary placement failure');
							}

							return factory.createWatcher(basePath, pattern, onEvent, options);
						},
						createGitIgnoringWatcher: (basePath, onEvent, options) =>
							Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
								refreshGitIgnores: refreshGitIgnores,
							}),
					},
					polling: polling ? { stat: async () => undefined } : undefined,
					getGitIgnoreWatchInputs: async () => inputs,
					defaultWorkingTreeDelayMs: 20,
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				using repoSub = handle.session.subscribe();
				using wtSub = handle.session.subscribeToWorkingTree();
				using listener = wtSub.onDidChangeWorkingTree(changed);
				await started.promise;
				const candidate = watchers.find(w => w.basePath === '/repo')!;
				candidate.report('unwatchable');
				repoSub.dispose();

				assert.ok(candidate.disposed);
				assert.ok(!service.isWorkingTreeStarting('/repo'));
				assert.strictEqual(service.getWatchMode('/repo'), polling ? 'poll' : undefined);
				assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], polling ? 1 : undefined);
				candidate.start();
				candidate.report('reliable');
				candidate.fire({ path: '/repo/stale.js', reason: 'change' });
				initial.fulfill();
				await delay(40);
				assert.strictEqual(refreshGitIgnores.mock.callCount(), 1);
				assert.strictEqual(service.getWatchMode('/repo'), polling ? 'poll' : undefined);
				assert.deepStrictEqual(
					changed.mock.calls.map(call => call.arguments[0]),
					[{ repoPath: '/repo', paths: new Set(), incomplete: true }],
				);

				if (!polling) {
					service.resumeAll();
					await delay(40);
					assert.strictEqual(changed.mock.callCount(), 1);
					assert.strictEqual(service.getWatchMode('/repo'), undefined);
				}

				canPlaceFallback = true;
				service.resumeAll();
				await delay(40);
				const fallback = watchers.findLast(w => w.basePath === '/repo')!;
				assert.notStrictEqual(fallback, candidate);
				assert.strictEqual(service.getWatchMode('/repo'), 'events');
				assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], polling ? 0 : undefined);
				assert.ok(service.isWorkingTreeStarting('/repo'));

				fallback.start();
				await delay(40);
				assert.ok(!service.isWorkingTreeStarting('/repo'));
				assert.strictEqual(changed.mock.callCount(), 2);
			});
		}

		it('keeps startup pending until eligibility settles and ignores a rejected watcher', async () => {
			const { factory, watchers } = createMockFactory(true);
			const eligibility = defer<void>();
			const getIgnoredDirectories = mock.fn(async () => []);
			using service = new RepositoryWatchService({
				watchingProvider: {
					...factory,
					callsOnDidStart: true,
					createGitIgnoringWatcher: (basePath, onEvent, options) =>
						Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
							refreshGitIgnores: () => eligibility.promise,
						}),
				},
				getIgnoredDirectories: getIgnoredDirectories,
				getGitIgnoreWatchInputs: async () => inputs,
				defaultWorkingTreeDelayMs: 20,
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			using repoSub = handle.session.subscribe();
			using wtSub = handle.session.subscribeToWorkingTree();
			const changed = mock.fn<(event: WorkingTreeChangeEvent) => void>();
			using listener = wtSub.onDidChangeWorkingTree(changed);

			const [candidate] = watchers.filter(w => w.basePath === '/repo');
			candidate.start();
			candidate.fire({ path: '/repo/provisional.js', reason: 'change' });
			await delay(40);
			assert.ok(service.isWorkingTreeStarting('/repo'));
			assert.strictEqual(changed.mock.callCount(), 0);

			eligibility.cancel(new Error('unsupported checkout'));
			await delay(40);
			const [, fallback] = watchers.filter(w => w.basePath === '/repo');
			assert.ok(candidate.disposed);
			assert.deepStrictEqual(fallback.options?.excludes, workingTreeExcludes);
			assert.strictEqual(getIgnoredDirectories.mock.callCount(), 1);
			assert.ok(service.isWorkingTreeStarting('/repo'));

			candidate.fire({ path: '/repo/stale.js', reason: 'change' });
			fallback.start();
			await delay(40);
			assert.ok(!service.isWorkingTreeStarting('/repo'));
			assert.deepStrictEqual(
				changed.mock.calls.map(c => c.arguments[0]),
				[{ repoPath: '/repo', paths: new Set(), incomplete: true }],
			);
		});

		it('refreshes shared metadata for linked checkouts and revalidates the changed index only', async () => {
			const { factory, watchers } = createMockFactory(true);
			const requests = mock.fn<(basePath: string, reason: GitIgnoreRefreshReason) => void>();
			const getIgnoredDirectories = mock.fn(async () => []);
			using service = new RepositoryWatchService({
				watchingProvider: {
					...factory,
					createGitIgnoringWatcher: (basePath, onEvent, options) =>
						Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
							refreshGitIgnores: async function (reason: GitIgnoreRefreshReason) {
								requests(basePath, reason);
							},
						}),
				},
				getIgnoredDirectories: getIgnoredDirectories,
				getGitIgnoreWatchInputs: async () => inputs,
				defaultRepoDelayMs: 20,
				defaultWorkingTreeDelayMs: 20,
			});
			const main = service.watch('/main', standardGitDir('/main/.git'));
			const linked = service.watch('/linked', worktreeGitDir('/main/.git/worktrees/linked', '/main/.git'));
			assertHandle(main);
			assertHandle(linked);

			using mainRepo = main.session.subscribe();
			using linkedRepo = linked.session.subscribe();
			using mainTree = main.session.subscribeToWorkingTree();
			using linkedTree = linked.session.subscribeToWorkingTree();
			await delay(40);
			function takeRequests(): string[] {
				const calls = requests.mock.calls.map(c => c.arguments.join(' '));
				requests.mock.resetCalls();
				return calls.sort();
			}
			assert.deepStrictEqual(takeRequests(), [
				'/linked initial',
				'/linked recovery',
				'/main initial',
				'/main recovery',
			]);

			const common = watchers.find(w => w.basePath === '/main/.git')!;
			common.fire({ path: '/main/.git/info/exclude', reason: 'change' });
			await delay(570);
			assert.deepStrictEqual(takeRequests(), ['/linked metadata', '/main metadata']);

			common.fire({ path: '/main/.git/config', reason: 'change' });
			await delay(570);
			assert.deepStrictEqual(takeRequests(), ['/linked metadata', '/main metadata']);

			const linkedAdmin = watchers.find(w => w.basePath === '/main/.git/worktrees/linked')!;
			linkedAdmin.fire({ path: '/main/.git/worktrees/linked/index', reason: 'change' });
			await delay(570);
			assert.deepStrictEqual(takeRequests(), ['/linked metadata']);

			const linkedWatcher = watchers.find(w => w.basePath === '/linked')!;
			linkedWatcher.fire({ path: '/linked', reason: 'overflow' });
			await delay(570);
			assert.deepStrictEqual(takeRequests(), ['/linked recovery']);
			assert.strictEqual(getIgnoredDirectories.mock.callCount(), 0);
			assert.strictEqual(watchers.filter(w => w.basePath === '/linked').length, 1);

			linkedRepo.dispose();
			await delay(40);
			assert.ok(linkedWatcher.disposed);
			assert.strictEqual(getIgnoredDirectories.mock.callCount(), 1);
			assert.strictEqual(watchers.filter(w => w.basePath === '/linked').length, 2);
		});

		it('opts in per checkout and passes only the fixed exclusions to the delegated watcher', async () => {
			const { factory, watchers } = createMockFactory(true);
			const acceptDelegation = mock.fn<NonNullable<FileWatchingProvider['createGitIgnoringWatcher']>>(
				(basePath, onEvent, options) => {
					if (basePath !== '/linked') return undefined;

					return Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
						refreshGitIgnores: () => Promise.resolve(),
					});
				},
			);
			const getIgnoredDirectories = mock.fn(async (_: string) => ['out']);
			const getGitIgnoreWatchInputs = mock.fn(async (_: string, gitDir: GitDir) => ({
				...inputs,
				infoExcludePath: `${normalizePath((gitDir.commonUri ?? gitDir.uri).fsPath)}/info/exclude`,
			}));
			using service = new RepositoryWatchService({
				watchingProvider: { ...factory, createGitIgnoringWatcher: acceptDelegation },
				getIgnoredDirectories: getIgnoredDirectories,
				getGitIgnoreWatchInputs: getGitIgnoreWatchInputs,
			});
			const main = service.watch('/main', standardGitDir('/main/.git'));
			const linked = service.watch('/linked', worktreeGitDir('/main/.git/worktrees/linked', '/main/.git'));
			const standalone = service.watch('/standalone', standardGitDir('/standalone/.git'));
			assertHandle(main);
			assertHandle(linked);
			assertHandle(standalone);

			using mainRepoSub = main.session.subscribe();
			using linkedRepoSub = linked.session.subscribe();
			using mainSub = main.session.subscribeToWorkingTree();
			using linkedSub = linked.session.subscribeToWorkingTree();
			using standaloneSub = standalone.session.subscribeToWorkingTree();
			await delay(20);

			assert.deepStrictEqual(
				acceptDelegation.mock.calls.map(c => c.arguments[0]),
				['/main', '/linked'],
			);
			assert.strictEqual(getGitIgnoreWatchInputs.mock.callCount(), 2);
			const gitDir = getGitIgnoreWatchInputs.mock.calls[0].arguments[1];
			assert.strictEqual(normalizePath(gitDir.uri.fsPath), '/main/.git/worktrees/linked');
			assert.strictEqual(normalizePath(gitDir.commonUri!.fsPath), '/main/.git');
			assert.deepStrictEqual(getIgnoredDirectories.mock.calls.map(c => c.arguments[0]).sort(), [
				'/main',
				'/standalone',
			]);
			const linkedWatchers = watchers.filter(w => w.basePath === '/linked');
			assert.strictEqual(linkedWatchers.length, 1);
			assert.deepStrictEqual(linkedWatchers[0].options?.excludes, workingTreeExcludes);
			assert.deepStrictEqual(watchers.findLast(w => w.basePath === '/main')?.options?.excludes, [
				...workingTreeExcludes,
				'out',
			]);
		});

		it('refreshes root and nested ignore changes and reconciles once the delegate applies them', async () => {
			const { factory, watchers } = createMockFactory(true);
			const read = defer<void>();
			const latestRead = defer<void>();
			const refreshGitIgnores = mock.fn<GitIgnoringFileWatcher['refreshGitIgnores']>(reason =>
				reason === 'worktree' ? read.promise : Promise.resolve(),
			);
			const getIgnoredDirectories = mock.fn(async () => ['out']);
			const onGitIgnoreChanged = mock.fn();
			const filter = new GitIgnoreFilter({
				repoPath: '/repo',
				gitDirPath: '/repo/.git',
				fs: {
					readFile: async uri => {
						assert.strictEqual(uri.path, '/repo/.gitignore');
						return new TextEncoder().encode('**/.gitignore\nout/\n');
					},
					stat: async () => undefined,
					readDirectory: async () => [],
				},
			});
			using service = new RepositoryWatchService({
				watchingProvider: {
					...factory,
					createGitIgnoringWatcher: (basePath, onEvent, options) =>
						Object.assign(factory.createWatcher(basePath, '**', onEvent, options), {
							refreshGitIgnores: refreshGitIgnores,
						}),
				},
				getIgnoredDirectories: getIgnoredDirectories,
				getGitIgnoreWatchInputs: async () => inputs,
				getIgnoreFilter: () => filter,
				defaultRepoDelayMs: 20,
				defaultWorkingTreeDelayMs: 20,
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'), {
				onGitIgnoreChanged: onGitIgnoreChanged,
			});
			assertHandle(handle);
			using repoSub = handle.session.subscribe();
			using wtSub = handle.session.subscribeToWorkingTree();
			await filter.ready();
			await delay(40);

			const repoChanged = defer<WatcherRepoChangeEvent>();
			const treeChanged = mock.fn();
			const reconciled = defer<void>();
			using repoListener = repoSub.onDidChange(repoChanged.fulfill);
			using wtListener = wtSub.onDidChangeWorkingTree(e => {
				treeChanged(e);
				if (e.incomplete) {
					reconciled.fulfill();
				}
			});

			const watcher = watchers.find(w => w.basePath === '/repo')!;
			watcher.fire({ path: '/repo/out/file.js', reason: 'change' });
			watcher.fire({ path: '/repo/.gitignore', reason: 'change' });
			watcher.fire({ path: '/repo/pkg/.gitignore', reason: 'delete' });
			assert.ok((await repoChanged.promise).changes.has('ignores'));
			assert.strictEqual(onGitIgnoreChanged.mock.callCount(), 2);

			await delay(550);
			assert.deepStrictEqual(
				refreshGitIgnores.mock.calls.map(c => c.arguments[0]),
				['initial', 'recovery', 'worktree'],
			);
			assert.deepStrictEqual(refreshGitIgnores.mock.calls[2].arguments[1], inputs);
			assert.strictEqual(treeChanged.mock.callCount(), 0);

			refreshGitIgnores.mock.mockImplementation(() => latestRead.promise);
			watcher.fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(550);
			read.fulfill();
			await delay(40);
			assert.deepStrictEqual(
				refreshGitIgnores.mock.calls.map(c => c.arguments[0]),
				['initial', 'recovery', 'worktree', 'worktree'],
			);
			assert.strictEqual(treeChanged.mock.callCount(), 0);

			latestRead.fulfill();
			await reconciled.promise;
			assert.deepStrictEqual(treeChanged.mock.calls[0].arguments[0], {
				repoPath: '/repo',
				paths: new Set(),
				incomplete: true,
			});
			assert.strictEqual(getIgnoredDirectories.mock.callCount(), 0);
			assert.deepStrictEqual(
				watchers.filter(w => w.basePath === '/repo'),
				[watcher],
			);
		});
	});

	describe('working-tree watcher excludes', () => {
		const wtPath = '/repo';
		const ignoredReadDelayMs = 700; // past the service's 500ms refresh debounce

		function workingTreeWatchers(watchers: MockWatcher[]): MockWatcher[] {
			return watchers.filter(w => w.basePath === wtPath);
		}

		function startService(
			supportsExcludes: boolean | undefined,
			getIgnoredDirectories?: (repoPath: string) => Promise<readonly string[]>,
			filter?: GitIgnoreFilter,
		) {
			const { factory, watchers, log } = createMockFactory(supportsExcludes);
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 30,
				getIgnoredDirectories: getIgnoredDirectories,
				getIgnoreFilter: filter != null ? () => filter : undefined,
			});
			const handle = service.watch(wtPath, standardGitDir('/repo/.git'));
			assertHandle(handle);
			return { service: service, handle: handle, watchers: watchers, log: log };
		}

		it('creates the working-tree watcher with the static excludes', () => {
			const { service, handle, watchers } = startService(undefined);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });

			const [watcher, ...rest] = workingTreeWatchers(watchers);
			assert.strictEqual(rest.length, 0);
			assert.deepStrictEqual(watcher.options?.excludes, ['**/node_modules', '**/.git', '**/.watchman-cookie-*']);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it(
			'keeps ignored directories open with an index checker, even with a pruning provider',
			{ timeout: 5000 },
			async () => {
				const { factory, watchers } = createMockFactory(true);
				const filter = {
					ready: async () => {},
					isIgnored: (path: string) => path.startsWith('dist/'),
					refresh: async () => {},
					revalidate: async () => false,
				} as unknown as GitIgnoreFilter;
				const read = mock.fn(async () => ['dist']);
				const delegate = mock.fn(() => undefined);
				using service = new RepositoryWatchService({
					watchingProvider: { ...factory, createGitIgnoringWatcher: delegate },
					getIgnoreFilter: () => filter,
					getIgnorePathChecker: () => async () => new Set(),
					getIgnoredDirectories: read,
					getGitIgnoreWatchInputs: async () => undefined,
				});
				const handle = service.watch(wtPath, standardGitDir('/repo/.git'));
				assertHandle(handle);
				using repo = handle.session.subscribe();
				using tree = handle.session.subscribeToWorkingTree({ delayMs: 0 });
				const received = defer<WorkingTreeChangeEvent>();
				using listener = tree.onDidChangeWorkingTree(received.fulfill);
				const watcher = workingTreeWatchers(watchers)[0];
				watcher.fire({ path: '/repo/dist/nested/tracked', reason: 'change' });
				assert.deepStrictEqual([...(await received.promise).paths], ['/repo/dist/nested/tracked']);
				assert.deepStrictEqual(watcher.options?.excludes, workingTreeExcludes);
				assert.strictEqual(workingTreeWatchers(watchers).length, 1);
				assert.strictEqual(read.mock.callCount(), 0);
				assert.strictEqual(delegate.mock.callCount(), 0);
			},
		);

		it('uses fixed exclusions when an index checker is supplied without a rules filter', () => {
			const { factory, watchers } = createMockFactory(true);
			const delegate = mock.fn(() => undefined);
			const read = mock.fn(async () => ['dist']);
			using service = new RepositoryWatchService({
				watchingProvider: { ...factory, createGitIgnoringWatcher: delegate },
				getIgnorePathChecker: () => async () => new Set(),
				getIgnoredDirectories: read,
				getGitIgnoreWatchInputs: async () => undefined,
			});
			const handle = service.watch(wtPath, standardGitDir('/repo/.git'));
			assertHandle(handle);
			using repo = handle.session.subscribe();
			using tree = handle.session.subscribeToWorkingTree();
			assert.deepStrictEqual(workingTreeWatchers(watchers)[0].options?.excludes, workingTreeExcludes);
			assert.strictEqual(delegate.mock.callCount(), 0);
			assert.strictEqual(read.mock.callCount(), 0);
		});

		it('never reads the ignored directories for a provider that cannot prune', async () => {
			let reads = 0;
			const { service, handle, watchers } = startService(undefined, async () => {
				reads++;
				return ['dist'];
			});
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });

			workingTreeWatchers(watchers)[0].fire({ path: '/repo/packages/a/.gitignore', reason: 'change' });
			await delay(ignoredReadDelayMs);

			assert.strictEqual(reads, 0);
			assert.strictEqual(workingTreeWatchers(watchers).length, 1);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('re-creates the watcher with the static and ignored excludes, new before old', async () => {
			const { service, handle, watchers, log } = startService(true, async () => ['dist', 'packages/app/out']);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			const first = workingTreeWatchers(watchers)[0];
			const firstIndex = watchers.indexOf(first);

			await delay(20);

			const created = workingTreeWatchers(watchers);
			assert.strictEqual(created.length, 2);
			assert.deepStrictEqual(created[1].options?.excludes, [...workingTreeExcludes, 'dist', 'packages/app/out']);
			assert.ok(first.disposed);
			assert.ok(!created[1].disposed);

			const secondIndex = watchers.indexOf(created[1]);
			assert.ok(
				log.indexOf(`create:${secondIndex}`) < log.indexOf(`dispose:${firstIndex}`),
				'the new watcher is created before the old one is disposed',
			);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('keeps the static set when the read fails', async () => {
			const { service, handle, watchers } = startService(true, () => Promise.reject(new Error('git failed')));
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });

			await delay(30);

			const created = workingTreeWatchers(watchers);
			assert.strictEqual(created.length, 1);
			assert.ok(!created[0].disposed);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('does not re-create the watcher when the set is unchanged', async () => {
			let reads = 0;
			const { service, handle, watchers } = startService(true, async () => {
				reads++;
				return ['dist'];
			});
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			await delay(20);
			assert.strictEqual(workingTreeWatchers(watchers).length, 2);

			workingTreeWatchers(watchers)[1].fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(ignoredReadDelayMs);

			assert.strictEqual(reads, 2, 'the set was read again');
			assert.strictEqual(workingTreeWatchers(watchers).length, 2, 'but nothing was re-created');

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('re-reads after the debounce on a nested .gitignore change and re-creates', async () => {
			let sets: string[][] = [['dist']];
			let reads = 0;
			const { service, handle, watchers } = startService(true, async () => {
				reads++;
				return sets[Math.min(reads - 1, sets.length - 1)];
			});
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			await delay(20);
			sets = [['dist'], ['dist', 'packages/a/out']];

			const live = workingTreeWatchers(watchers)[1];
			live.fire({ path: '/repo/packages/a/.gitignore', reason: 'change' });
			live.fire({ path: '/repo/packages/a/.gitignore', reason: 'change' });
			await delay(100);
			assert.strictEqual(reads, 1, 'the re-read waits for the debounce');

			await delay(ignoredReadDelayMs);
			assert.strictEqual(reads, 2, 'bursts coalesce into one read');

			const created = workingTreeWatchers(watchers);
			assert.strictEqual(created.length, 3);
			assert.deepStrictEqual(created[2].options?.excludes, [...workingTreeExcludes, 'dist', 'packages/a/out']);
			assert.ok(live.disposed);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('pushes an incomplete working-tree change when a directory is watched again, not when the set grows', async () => {
			let reads = 0;
			const sets = [['dist'], ['dist', 'out'], ['out']];
			const { service, handle, watchers } = startService(true, async () => sets[Math.min(reads++, 2)]);

			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			const received: string[] = [];
			service.onDidChangeWorkingTree(p => received.push(p));

			await delay(100);
			assert.strictEqual(workingTreeWatchers(watchers).length, 2);
			assert.deepStrictEqual(received, [], 'first read pushes nothing');

			// Grows: ['dist'] -> ['dist', 'out']
			workingTreeWatchers(watchers)[1].fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(ignoredReadDelayMs + 100);
			assert.strictEqual(workingTreeWatchers(watchers).length, 3);
			assert.deepStrictEqual(received, [], 'a grown set pushes nothing');

			// Shrinks: ['dist', 'out'] -> ['out']
			workingTreeWatchers(watchers)[2].fire({ path: '/repo/.gitignore', reason: 'change' });
			await delay(ignoredReadDelayMs + 100);
			assert.strictEqual(workingTreeWatchers(watchers).length, 4);
			assert.deepStrictEqual(received, ['/repo'], 'a directory watched again pushes an incomplete change');

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('refreshes on an info/exclude change', async () => {
			let reads = 0;
			const { service, handle, watchers } = startService(true, async () => (reads++ === 0 ? [] : ['dist']));
			const repoSub = handle.session.subscribe({ delayMs: 30 });
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			await delay(20);
			assert.strictEqual(workingTreeWatchers(watchers).length, 1);

			const gitDirWatcher = watchers.find(w => w.basePath === '/repo/.git');
			assert.ok(gitDirWatcher);
			gitDirWatcher.fire({ path: '/repo/.git/info/exclude', reason: 'change' });
			await delay(ignoredReadDelayMs);

			assert.strictEqual(reads, 2);
			assert.deepStrictEqual(workingTreeWatchers(watchers).at(-1)?.options?.excludes, [
				...workingTreeExcludes,
				'dist',
			]);

			repoSub.dispose();
			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('creates nothing when stopped during an in-flight read', async () => {
			let resolveRead: ((dirs: string[]) => void) | undefined;
			const { service, handle, watchers } = startService(
				true,
				() => new Promise<string[]>(resolve => (resolveRead = resolve)),
			);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			assert.strictEqual(workingTreeWatchers(watchers).length, 1);

			wtSub.dispose();
			assert.ok(workingTreeWatchers(watchers)[0].disposed);

			resolveRead?.(['dist']);
			await delay(20);

			assert.strictEqual(workingTreeWatchers(watchers).length, 1, 'no watcher after stop');

			handle.dispose();
			service.dispose();
		});

		it('drops a pending refresh when stopped', async () => {
			let reads = 0;
			const { service, handle, watchers } = startService(true, async () => {
				reads++;
				return [];
			});
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 30 });
			await delay(20);

			workingTreeWatchers(watchers)[0].fire({ path: '/repo/.gitignore', reason: 'change' });
			wtSub.dispose();
			await delay(ignoredReadDelayMs);

			assert.strictEqual(reads, 1, 'the debounced re-read never ran');

			handle.dispose();
			service.dispose();
		});

		describe('ignored directories created after the watcher started', () => {
			/** Ignores `dist/` and `out/` (with everything beneath them) and the root `.env` file */
			function ignoringFilter(): GitIgnoreFilter {
				return {
					ready: () => Promise.resolve(),
					isIgnored: (path: string) => path === '.env' || /^(dist|out)(\/|$)/.test(path),
					refresh: () => Promise.resolve(),
					revalidate: () => Promise.resolve(false),
				} as unknown as GitIgnoreFilter;
			}

			async function startPruning(getIgnoredDirectories: () => Promise<readonly string[]>) {
				const started = startService(true, getIgnoredDirectories, ignoringFilter());
				const wtSub = started.handle.session.subscribeToWorkingTree({ delayMs: 30 });
				const received: string[][] = [];
				wtSub.onDidChangeWorkingTree(e => received.push([...e.paths]));
				// Let the start-up read settle
				await delay(20);
				return { ...started, wtSub: wtSub, received: received };
			}

			it('re-reads once and re-creates the watcher excluding a newly ignored directory', async () => {
				let reads = 0;
				const { service, handle, watchers, wtSub, received } = await startPruning(async () =>
					reads++ === 0 ? [] : ['dist'],
				);
				assert.strictEqual(reads, 1);
				assert.strictEqual(workingTreeWatchers(watchers).length, 1, 'nothing to prune at start');

				const live = workingTreeWatchers(watchers)[0];
				live.fire({ path: '/repo/dist/main.js', reason: 'create' });
				live.fire({ path: '/repo/dist/chunks/a.js', reason: 'create' });
				await delay(ignoredReadDelayMs);

				assert.strictEqual(reads, 2, 'exactly one re-read');
				const created = workingTreeWatchers(watchers);
				assert.strictEqual(created.length, 2);
				assert.deepStrictEqual(created[1].options?.excludes, [...workingTreeExcludes, 'dist']);
				assert.ok(live.disposed);
				assert.deepStrictEqual(received, [], 'the ignored events never reach subscribers');

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('arms one timer for a burst of events under an unpruned directory', async () => {
				let reads = 0;
				const { service, handle, watchers, wtSub } = await startPruning(async () =>
					reads++ === 0 ? [] : ['dist'],
				);
				const live = workingTreeWatchers(watchers)[0];

				const realSetTimeout = globalThis.setTimeout;
				let timers = 0;
				globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
					timers++;
					return realSetTimeout(...args);
				}) as typeof setTimeout;
				try {
					for (let i = 0; i < 1000; i++) {
						live.fire({ path: `/repo/dist/file${i}.js`, reason: 'create' });
					}
				} finally {
					globalThis.setTimeout = realSetTimeout;
				}
				assert.strictEqual(timers, 1, 'one timer for the whole burst');

				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 2, 'and one re-read');

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('triggers nothing for an ignored file in a watched directory', async () => {
				let reads = 0;
				const { service, handle, watchers, wtSub, received } = await startPruning(async () => {
					reads++;
					return [];
				});

				const live = workingTreeWatchers(watchers)[0];
				live.fire({ path: '/repo/.env', reason: 'change' });
				await delay(ignoredReadDelayMs);

				assert.strictEqual(reads, 1, 'no re-read');
				assert.strictEqual(workingTreeWatchers(watchers).length, 1);
				assert.deepStrictEqual(received, []);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('re-reads once for a directory git will not prune, then not again until an ignore rule changes', async () => {
				let reads = 0;
				// `dist` holds tracked files, so git never lists it as ignored
				const { service, handle, watchers, wtSub } = await startPruning(async () => {
					reads++;
					return [];
				});

				const live = workingTreeWatchers(watchers)[0];
				live.fire({ path: '/repo/dist/main.js', reason: 'change' });
				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 2, 'one re-read');

				live.fire({ path: '/repo/dist/main.js', reason: 'change' });
				live.fire({ path: '/repo/dist/other.js', reason: 'change' });
				live.fire({ path: '/repo/dist/chunks/a/b.js', reason: 'create' });
				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 2, 'never again for that directory, its subdirectories included');

				// Another unpruned directory still triggers its own re-read
				live.fire({ path: '/repo/out/a.js', reason: 'create' });
				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 3);

				// An ignore-rule change re-reads and forgets what wasn't prunable
				live.fire({ path: '/repo/.gitignore', reason: 'change' });
				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 4);

				live.fire({ path: '/repo/dist/main.js', reason: 'change' });
				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 5, 'the directory triggers again after the rule change');

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});

			it('queues one re-read for an unpruned directory seen while a read is in flight', async () => {
				const pending: ((dirs: readonly string[]) => void)[] = [];
				const { service, handle, watchers, wtSub } = await startPruning(
					() => new Promise<readonly string[]>(resolve => pending.push(resolve)),
				);
				assert.strictEqual(pending.length, 1, 'the start-up read is in flight');

				const live = workingTreeWatchers(watchers)[0];
				live.fire({ path: '/repo/dist/main.js', reason: 'create' });
				live.fire({ path: '/repo/dist/other.js', reason: 'create' });

				// The start-up read began before `dist` existed
				pending[0]([]);
				await delay(20);
				assert.strictEqual(pending.length, 2, 'one immediate re-read');

				pending[1](['dist']);
				await delay(20);
				assert.strictEqual(pending.length, 2);
				assert.deepStrictEqual(workingTreeWatchers(watchers).at(-1)?.options?.excludes, [
					...workingTreeExcludes,
					'dist',
				]);

				wtSub.dispose();
				handle.dispose();
				service.dispose();
			});
		});

		describe('a watch that stops and starts again', () => {
			const ignoresDist = /^dist(\/|$)/;

			/** A fake filter whose `revalidate` reports `next` (then false), and whose `ready` waits on it */
			function revalidatingFilter() {
				const state = {
					revalidations: 0,
					refreshes: 0,
					next: undefined as Promise<boolean> | boolean | undefined,
					revalidating: undefined as Promise<boolean> | undefined,
					ignored: ignoresDist,
				};
				const filter = {
					ready: () => state.revalidating?.then(noop, noop) ?? Promise.resolve(),
					isIgnored: (path: string) => state.ignored.test(path),
					refresh: () => {
						state.refreshes++;
						return Promise.resolve();
					},
					revalidate: () => {
						state.revalidations++;
						state.revalidating = Promise.resolve(state.next ?? false);
						state.next = undefined;
						return state.revalidating;
					},
				} as unknown as GitIgnoreFilter;
				return { filter: filter, state: state };
			}

			function noop(): void {}

			function startRestartable(
				filter: GitIgnoreFilter,
				getIgnoredDirectories: () => Promise<readonly string[]>,
			) {
				const { factory, watchers } = createMockFactory(true);
				const service = new RepositoryWatchService({
					watchingProvider: factory,
					defaultRepoDelayMs: 20,
					defaultWorkingTreeDelayMs: 20,
					getIgnoredDirectories: getIgnoredDirectories,
					getIgnoreFilter: () => filter,
				});
				const counts = { gitIgnoreChanges: 0 };
				const handle = service.watch(wtPath, standardGitDir('/repo/.git'), {
					onGitIgnoreChanged: () => counts.gitIgnoreChanges++,
				});
				assertHandle(handle);
				const repoChanges: string[][] = [];
				const repoSub = handle.session.subscribe({ delayMs: 20 });
				repoSub.onDidChange(e => repoChanges.push([...e.changes]));
				const received: string[][] = [];
				const subscribe = () => {
					const sub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
					// The event is the session's, so a listener outlives its subscription unless disposed with it
					const listener = sub.onDidChangeWorkingTree(e => received.push([...e.paths]));
					return {
						dispose: () => {
							listener.dispose();
							sub.dispose();
						},
					};
				};
				const dispose = () => {
					repoSub.dispose();
					handle.dispose();
					service.dispose();
				};
				return {
					watchers: watchers,
					counts: counts,
					repoChanges: repoChanges,
					received: received,
					subscribe: subscribe,
					dispose: dispose,
				};
			}

			it('starts excluding the last read, without reading again, when the rules held', async () => {
				const { filter, state } = revalidatingFilter();
				let reads = 0;
				const started = startRestartable(filter, async () => {
					reads++;
					return ['dist'];
				});
				const first = started.subscribe();
				await delay(20);
				assert.strictEqual(reads, 1);
				first.dispose();
				assert.ok(workingTreeWatchers(started.watchers).every(w => w.disposed));

				const second = started.subscribe();
				await delay(ignoredReadDelayMs);

				assert.strictEqual(state.revalidations, 2);
				assert.strictEqual(reads, 1, 'no read on the restart');
				const created = workingTreeWatchers(started.watchers);
				assert.strictEqual(created.length, 3, 'one watcher for the restart, never swapped');
				assert.deepStrictEqual(created[2].options?.excludes, [...workingTreeExcludes, 'dist']);
				assert.strictEqual(started.counts.gitIgnoreChanges, 0);

				second.dispose();
				started.dispose();
			});

			it('re-reads and announces an ignore change when revalidation finds the rules moved', async () => {
				const { filter, state } = revalidatingFilter();
				let reads = 0;
				const started = startRestartable(filter, async () => (reads++ === 0 ? ['dist'] : ['dist', 'out']));
				const first = started.subscribe();
				await delay(20);
				first.dispose();

				state.next = true;
				const second = started.subscribe();
				await delay(60);

				assert.strictEqual(started.counts.gitIgnoreChanges, 1);
				assert.ok(
					started.repoChanges.some(c => c.includes('ignores')),
					"'ignores' reaches the session",
				);
				assert.strictEqual(state.refreshes, 0, 'the filter already reloaded');

				await delay(ignoredReadDelayMs);
				assert.strictEqual(reads, 2);
				assert.deepStrictEqual(workingTreeWatchers(started.watchers).at(-1)?.options?.excludes, [
					...workingTreeExcludes,
					'dist',
					'out',
				]);

				second.dispose();
				started.dispose();
			});

			it('refreshes the filter and announces an ignore change when revalidation fails', async () => {
				const { filter, state } = revalidatingFilter();
				const started = startRestartable(filter, async () => ['dist']);
				const first = started.subscribe();
				await delay(20);
				first.dispose();

				state.next = Promise.reject(new Error('stat failed'));
				const second = started.subscribe();
				await delay(60);

				assert.strictEqual(state.refreshes, 1);
				assert.strictEqual(started.counts.gitIgnoreChanges, 1);

				// The re-read matches what the restart's watcher already excludes
				await delay(ignoredReadDelayMs);
				assert.strictEqual(workingTreeWatchers(started.watchers).length, 3, 'nothing re-created');

				second.dispose();
				started.dispose();
			});

			it('ignores a revalidation that lands after the watch stopped again', async () => {
				const { filter, state } = revalidatingFilter();
				const started = startRestartable(filter, async () => ['dist']);
				const first = started.subscribe();
				await delay(20);
				first.dispose();

				let resolve!: (changed: boolean) => void;
				state.next = new Promise<boolean>(r => (resolve = r));
				const second = started.subscribe();
				second.dispose();
				resolve(true);
				await delay(60);

				assert.strictEqual(started.counts.gitIgnoreChanges, 0);

				started.dispose();
			});

			it('reads again on the next start when a revalidation found the rules moved after the watch stopped', async () => {
				const { filter, state } = revalidatingFilter();
				let reads = 0;
				const started = startRestartable(filter, async () => {
					reads++;
					return ['dist'];
				});
				const first = started.subscribe();
				await delay(20);
				first.dispose();

				let resolve!: (changed: boolean) => void;
				state.next = new Promise<boolean>(r => (resolve = r));
				const second = started.subscribe();
				second.dispose();
				resolve(true);
				await delay(20);
				assert.strictEqual(reads, 1);

				// The filter already reloaded, so this start's revalidation finds nothing; the list from before must go
				const third = started.subscribe();
				await delay(20);
				assert.strictEqual(reads, 2, 'the list from before the rule change is not reused');

				third.dispose();
				started.dispose();
			});

			it('reads again on restart when the rules changed and the watch stopped before the re-read', async () => {
				const { filter } = revalidatingFilter();
				let reads = 0;
				const started = startRestartable(filter, async () => {
					reads++;
					return ['dist'];
				});
				const first = started.subscribe();
				await delay(20);
				assert.strictEqual(reads, 1);

				workingTreeWatchers(started.watchers).at(-1)!.fire({ path: '/repo/.gitignore', reason: 'change' });
				first.dispose();

				const second = started.subscribe();
				await delay(20);
				assert.strictEqual(reads, 2, 'the list from before the rule change is not reused');

				second.dispose();
				started.dispose();
			});

			it('holds events arriving during revalidation, then filters them under the rules it lands on', async () => {
				const { filter, state } = revalidatingFilter();
				const started = startRestartable(filter, async () => ['dist']);
				const first = started.subscribe();
				await delay(20);
				first.dispose();

				// `dist` stopped being ignored while nothing watched; the restart's revalidation is what notices
				state.ignored = /(?!)/;
				let resolve!: (changed: boolean) => void;
				state.next = new Promise<boolean>(r => (resolve = r));
				const second = started.subscribe();
				const live = workingTreeWatchers(started.watchers).at(-1)!;
				live.fire({ path: '/repo/dist/a.js', reason: 'change' });
				live.fire({ path: '/repo/src/b.ts', reason: 'change' });
				await delay(60);
				assert.deepStrictEqual(started.received, [], 'held until the revalidation lands');

				state.ignored = ignoresDist;
				resolve(true);
				await delay(60);
				assert.deepStrictEqual(started.received, [['/repo/src/b.ts']]);

				second.dispose();
				started.dispose();
			});

			it('with a real filter: a first start stats nothing beyond its load, a restart under unchanged rules reloads nothing', async () => {
				const stats: string[] = [];
				const reads: string[] = [];
				let discovered!: () => void;
				const discovery = new Promise<void>(r => (discovered = r));
				const filter = new GitIgnoreFilter({
					repoPath: wtPath,
					gitDirPath: '/repo/.git',
					fs: {
						readFile: async uri => {
							reads.push(uri.path);
							if (uri.path !== '/repo/.gitignore') throw new Error('ENOENT');
							return new TextEncoder().encode('dist/\n');
						},
						stat: async uri => {
							stats.push(uri.path);
							return uri.path === '/repo/.gitignore'
								? { type: FileType.File, ctime: 0, mtime: 1, size: 6 }
								: undefined;
						},
						readDirectory: async () => [],
					},
					getGitIgnorePaths: async () => {
						await discovery;
						return ['.gitignore', 'pkg/.gitignore'];
					},
				});
				let dirReads = 0;
				const started = startRestartable(filter, async () => {
					dirReads++;
					return ['dist'];
				});

				// The filter's first load is still discovering nested files
				const first = started.subscribe();
				await delay(20);
				assert.ok(!stats.includes('/repo/pkg/.gitignore'), "a revalidation would have stat'ed it");
				discovered();
				await filter.ready();
				first.dispose();
				const loadStats = stats.length;
				const loadReads = reads.length;

				const second = started.subscribe();
				await delay(ignoredReadDelayMs);

				assert.deepStrictEqual(stats.slice(loadStats).sort(), [
					'/repo/.git/info/exclude',
					'/repo/.gitignore',
					'/repo/pkg/.gitignore',
				]);
				assert.strictEqual(reads.length, loadReads, 'nothing re-read');
				assert.strictEqual(dirReads, 1);
				assert.strictEqual(started.counts.gitIgnoreChanges, 0);

				second.dispose();
				started.dispose();
			});
		});
	});

	describe('isRepoWatched / onDidChangeRepoWatched', () => {
		it("follows the session's repo subscribers, not its working-tree ones", () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const events: string[] = [];
			service.onDidChangeRepoWatched(e =>
				events.push(`${e.repoPath}:${e.watched}:${service.isRepoWatched(e.repoPath)}`),
			);

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			assert.strictEqual(service.isRepoWatched('/repo'), false, 'a session alone watches nothing');

			const wt = handle.session.subscribeToWorkingTree();
			assert.strictEqual(service.isRepoWatched('/repo'), false);

			const first = handle.session.subscribe();
			const second = handle.session.subscribe();
			assert.strictEqual(service.isRepoWatched('/repo'), true);
			assert.strictEqual(service.isRepoWatched('/repo/'), true, 'keyed as the session is');

			first.dispose();
			assert.strictEqual(service.isRepoWatched('/repo'), true);
			second.dispose();
			assert.strictEqual(service.isRepoWatched('/repo'), false);

			assert.deepStrictEqual(events, ['/repo:true:true', '/repo:false:false']);

			wt.dispose();
			handle.dispose();
			service.dispose();
		});

		it('does not count a suspended session as watched, and announces neither its suspending nor its resuming', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const events: string[] = [];
			service.onDidChangeRepoWatched(e => events.push(`${e.repoPath}:${e.watched}`));

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe();
			assert.strictEqual(service.isRepoWatched('/repo'), true);

			service.suspendAll();
			assert.strictEqual(service.isRepoWatched('/repo'), false);

			service.resumeAll();
			assert.strictEqual(service.isRepoWatched('/repo'), true);

			assert.deepStrictEqual(events, ['/repo:true']);

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('announces the stop as a watched session is disposed, but not as the service is', () => {
			const { factory } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const events: string[] = [];
			service.onDidChangeRepoWatched(e => events.push(`${e.repoPath}:${e.watched}`));

			const a = service.watch('/a', standardGitDir('/a/.git'));
			const b = service.watch('/b', standardGitDir('/b/.git'));
			assertHandle(a);
			assertHandle(b);
			a.session.subscribe();
			b.session.subscribe();

			a.dispose();
			assert.strictEqual(service.isRepoWatched('/a'), false);
			service.dispose();

			assert.deepStrictEqual(events, ['/a:true', '/b:true', '/a:false']);
		});
	});

	describe('noteSelfWrite', () => {
		function watchRepo(): {
			service: RepositoryWatchService;
			watchers: MockWatcher[];
			received: WatcherRepoChangeEvent[];
			dispose: () => void;
		} {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe();
			const received: WatcherRepoChangeEvent[] = [];
			sub.onDidChange(e => received.push(e));
			return {
				service: service,
				watchers: watchers,
				received: received,
				dispose: () => {
					sub.dispose();
					handle.dispose();
					service.dispose();
				},
			};
		}

		it('routes to the session watching the path, however the path is spelled', async () => {
			const { service, watchers, received, dispose } = watchRepo();
			const gitDirWatcher = watchers.find(w => w.basePath === '/repo/.git')!;

			gitDirWatcher.fire({ path: '/repo/.git/index', reason: 'change' });
			service.noteSelfWrite('/repo/', ['index']);
			gitDirWatcher.fire({ path: '/repo/.git/index', reason: 'change' });
			await delay(60);

			assert.strictEqual(received.length, 1, 'the announcement fires once in place of the echo');
			assert.deepStrictEqual([...received[0].changes], ['index']);
			assert.deepStrictEqual([...received[0].announced], ['index']);
			dispose();
		});

		it('reports a .git change of an announced kind after the announcement fired, unannounced', async () => {
			const { service, watchers, received, dispose } = watchRepo();

			service.noteSelfWrite('/repo', ['remotes']);
			await delay(60);
			watchers
				.find(w => w.basePath === '/repo/.git')!
				.fire({ path: '/repo/.git/refs/remotes/origin/main', reason: 'change' });
			await delay(60);

			assert.strictEqual(received.length, 2);
			assert.deepStrictEqual([...received[0].announced], ['remotes']);
			assert.deepStrictEqual([...received[1].changes], ['remotes']);
			assert.deepStrictEqual([...received[1].announced], []);
			assert.ok(received[1].mayHaveChangedRef('refs/remotes/origin/main'));
			dispose();
		});

		it('is a no-op for a path no session watches', async () => {
			const { service, watchers, received, dispose } = watchRepo();

			service.noteSelfWrite('/other', []);
			watchers.find(w => w.basePath === '/repo/.git')!.fire({ path: '/repo/.git/index', reason: 'change' });
			await delay(60);

			assert.strictEqual(received.length, 1);
			assert.deepStrictEqual([...received[0].changes], ['index']);
			assert.deepStrictEqual([...received[0].announced], []);
			dispose();
		});

		it('never holds back an overflow rescan', async () => {
			const { service, watchers, received, dispose } = watchRepo();

			service.noteSelfWrite('/repo', []);
			watchers.find(w => w.basePath === '/repo/.git')!.fire({ path: '/repo/.git', reason: 'overflow' });
			await delay(60);

			assert.strictEqual(received.length, 1);
			assert.ok(received[0].changes.has('heads'));
			assert.ok(received[0].changes.has('index'));
			assert.deepStrictEqual([...received[0].announced], [], 'the rescan reports every kind itself');
			dispose();
		});
	});
	describe('polling', () => {
		/**
		 * Files and directories keyed by POSIX path; `touch` moves one's mtime, and `remove` and `rename` take a path with
		 * everything beneath it, moving its parent directory's mtime as a filesystem does
		 */
		function createFs(paths: readonly string[]): {
			stat: (path: string) => Promise<{ mtime: number; size: number } | undefined>;
			touch: (path: string) => void;
			remove: (path: string) => void;
			rename: (from: string, to: string) => void;
		} {
			const files = new Map<string, { mtime: number; size: number }>(paths.map(p => [p, { mtime: 1, size: 1 }]));
			const touch = (path: string): void => {
				const file = files.get(path);
				files.set(path, { mtime: (file?.mtime ?? 0) + 1, size: file?.size ?? 1 });
			};
			const take = (path: string): [string, { mtime: number; size: number }][] => {
				const taken = [...files].filter(([p]) => p === path || p.startsWith(`${path}/`));
				for (const [p] of taken) {
					files.delete(p);
				}
				touch(path.substring(0, path.lastIndexOf('/')));
				return taken;
			};
			return {
				stat: function (path: string): Promise<{ mtime: number; size: number } | undefined> {
					return Promise.resolve(files.get(normalizePath(path)));
				},
				touch: touch,
				remove: function (path: string): void {
					take(path);
				},
				rename: function (from: string, to: string): void {
					for (const [p, file] of take(from)) {
						files.set(`${to}${p.substring(from.length)}`, file);
					}
				},
			};
		}

		function noFiles(): Promise<undefined> {
			return Promise.resolve(undefined);
		}

		/** Lets a nudged pass (stat reads, then the session's debounce) finish */
		function settle(): Promise<void> {
			return delay(60);
		}

		it('creates watchers without a reliability callback when polling is off', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory });
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe();
			const wtSub = handle.session.subscribeToWorkingTree();

			for (const w of watchers) {
				assert.ok(!('onDidChangeReliability' in (w.options ?? {})), `watcher at ${w.basePath}`);
			}
			assert.ok(!('watch.pollTargets.count' in service.getResourceUsage()));

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('reports the watch mode, and announces each change of it while the repository is watched', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, polling: { stat: noFiles } });
			const modes: string[] = [];
			service.onDidChangeWatchMode(e => modes.push(`${e.repoPath} ${e.mode}`));

			assert.strictEqual(service.getWatchMode('/repo'), undefined);
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			assert.strictEqual(service.getWatchMode('/repo'), undefined, 'nothing watches it before a subscriber');

			const sub = handle.session.subscribe();
			assert.strictEqual(service.getWatchMode('/repo'), 'events');

			const root = watchers.find(w => w.basePath === '/repo/.git')!;
			root.report('unreliable');
			assert.strictEqual(service.getWatchMode('/repo'), 'events', 'polled beside a watcher that still works');
			root.report('unwatchable');
			assert.strictEqual(service.getWatchMode('/repo'), 'poll');
			assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], 1);
			root.report('reliable');
			assert.strictEqual(service.getWatchMode('/repo'), 'events');
			root.report('unwatchable');

			sub.dispose();
			assert.strictEqual(service.getWatchMode('/repo'), undefined);
			assert.deepStrictEqual(
				modes,
				['/repo poll', '/repo events', '/repo poll'],
				'no longer watched is not announced',
			);

			// Watched again, it starts over from 'events'
			const resub = handle.session.subscribe();
			assert.strictEqual(service.getWatchMode('/repo'), 'events');
			watchers.findLast(w => w.basePath === '/repo/.git')!.report('unwatchable');
			assert.strictEqual(service.getWatchMode('/repo'), 'poll');
			assert.deepStrictEqual(modes, ['/repo poll', '/repo events', '/repo poll', '/repo poll']);

			resub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('announces no mode change as a polled repository with a working-tree watcher goes away', () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, polling: { stat: noFiles } });
			const modes: string[] = [];
			service.onDidChangeWatchMode(e => modes.push(e.mode));

			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			handle.session.subscribe();
			handle.session.subscribeToWorkingTree();
			watchers.find(w => w.basePath === '/repo/.git')!.report('unwatchable');
			assert.deepStrictEqual(modes, ['poll']);

			handle.dispose();

			assert.strictEqual(service.getWatchMode('/repo'), undefined);
			assert.deepStrictEqual(modes, ['poll'], 'no longer watched is not announced');
			service.dispose();
		});

		it('counts an unwatchable working tree as polled, and re-reads it on a .git index change', async () => {
			const { factory, watchers } = createMockFactory(undefined, basePath =>
				basePath === '/repo' ? 'unwatchable' : undefined,
			);
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				polling: { stat: noFiles },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 20 });
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));

			assert.strictEqual(service.getWatchMode('/repo'), 'poll');
			await settle();
			assert.deepStrictEqual(received, [], 'no rescan for a watcher that never worked');

			watchers.find(w => w.basePath === '/repo/.git')!.fire({ path: '/repo/.git/index', reason: 'change' });
			await settle();
			assert.deepStrictEqual(received, [true]);

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('leaves a watched working tree alone on a .git index change', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				polling: { stat: noFiles },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const sub = handle.session.subscribe({ delayMs: 20 });
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));

			watchers.find(w => w.basePath === '/repo/.git')!.fire({ path: '/repo/.git/index', reason: 'change' });
			await settle();
			assert.deepStrictEqual(received, []);

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('polls an unwatchable repository on resumeAll, mid-interval, through its subscribers', async () => {
			const fs = createFs(['/repo/.git/HEAD', '/repo/.git/index', '/repo/.git/refs/heads/main']);
			const { factory } = createMockFactory(undefined, () => 'unwatchable');
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				defaultWorkingTreeDelayMs: 20,
				polling: { stat: fs.stat, intervalMs: 60_000, activeCheckMs: 60_000 },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const repoEvents: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 20, relevantRefs: () => ['refs/heads/main'] });
			sub.onDidChange(e => repoEvents.push(e));
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const wtEvents: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => wtEvents.push(e.incomplete));

			service.resumeAll();
			await settle();
			assert.strictEqual(repoEvents.length, 0, 'the first pass only records');

			fs.touch('/repo/.git/index');
			fs.touch('/repo/.git/refs/heads/main');
			service.resumeAll();
			await settle();

			assert.strictEqual(repoEvents.length, 1);
			assert.deepStrictEqual([...repoEvents[0].changes].sort(), ['heads', 'index']);
			assert.ok(repoEvents[0].mayHaveChangedRef('refs/heads/main'));
			assert.deepStrictEqual(wtEvents, [true]);

			wtSub.dispose();
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it("reports every remote-tracking ref as possibly moved when a polled remote's directory goes", async () => {
			// What `git remote remove origin` leaves: a rewritten config, and the remote's directory deleted with its
			// loose refs, which moves `refs/remotes`
			const fs = createFs([
				'/repo/.git/HEAD',
				'/repo/.git/config',
				'/repo/.git/refs/heads/main',
				'/repo/.git/refs/remotes',
				'/repo/.git/refs/remotes/origin',
				'/repo/.git/refs/remotes/origin/main',
			]);
			const { factory } = createMockFactory(undefined, () => 'unwatchable');
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				polling: { stat: fs.stat, intervalMs: 60_000, activeCheckMs: 60_000 },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const repoEvents: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 20 });
			sub.onDidChange(e => repoEvents.push(e));
			// A subscriber narrowed to the refs it follows still hears it, whether or not it names a remote ref
			const narrowedEvents: WatcherRepoChangeEvent[] = [];
			const narrowedSubs = [['refs/heads/main', 'refs/remotes/origin/main'], ['refs/heads/main']].map(refs => {
				const narrowed = handle.session.subscribe({ delayMs: 20, relevantRefs: () => refs });
				narrowed.onDidChange(e => narrowedEvents.push(e));
				return narrowed;
			});

			service.resumeAll();
			await settle();
			assert.strictEqual(repoEvents.length, 0, 'the first pass only records');

			fs.touch('/repo/.git/config');
			fs.remove('/repo/.git/refs/remotes/origin');
			service.resumeAll();
			await settle();

			assert.strictEqual(repoEvents.length, 1);
			const [e] = repoEvents;
			assert.deepStrictEqual([...e.changes].sort(), ['config', 'remotes']);
			assert.ok(e.unnamedRefKinds.has('remotes'), "the poll can't tell which remote went");
			assert.ok(e.mayHaveChangedRef('refs/remotes/origin/main'), "the removed remote's refs may have moved");
			assert.ok(e.mayHaveChangedRef('refs/remotes/upstream/main'), 'as may any remote-tracking ref');
			assert.ok(!e.mayHaveChangedRef('refs/heads/main'), 'no branch moved');

			assert.strictEqual(narrowedEvents.length, 2);
			for (const narrowed of narrowedEvents) {
				assert.deepStrictEqual([...narrowed.changes].sort(), ['config', 'remotes']);
				assert.ok(narrowed.mayHaveChangedRef('refs/remotes/origin/main'));
				assert.ok(!narrowed.mayHaveChangedRef('refs/heads/main'));
			}

			narrowedSubs.forEach(s => s.dispose());
			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it("reports every remote-tracking ref as possibly moved when a polled remote's directory is renamed", async () => {
			// What `git remote rename origin upstream` leaves: a rewritten config, and the remote's loose refs moved to a
			// new directory, which moves `refs/remotes`
			const fs = createFs([
				'/repo/.git/HEAD',
				'/repo/.git/config',
				'/repo/.git/refs/heads/main',
				'/repo/.git/refs/remotes',
				'/repo/.git/refs/remotes/origin',
				'/repo/.git/refs/remotes/origin/main',
			]);
			const { factory } = createMockFactory(undefined, () => 'unwatchable');
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				polling: { stat: fs.stat, intervalMs: 60_000, activeCheckMs: 60_000 },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const repoEvents: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 20 });
			sub.onDidChange(e => repoEvents.push(e));

			service.resumeAll();
			await settle();
			assert.strictEqual(repoEvents.length, 0, 'the first pass only records');

			fs.touch('/repo/.git/config');
			fs.rename('/repo/.git/refs/remotes/origin', '/repo/.git/refs/remotes/upstream');
			service.resumeAll();
			await settle();

			assert.strictEqual(repoEvents.length, 1);
			const [e] = repoEvents;
			assert.deepStrictEqual([...e.changes].sort(), ['config', 'remotes']);
			assert.ok(e.unnamedRefKinds.has('remotes'));
			assert.ok(e.mayHaveChangedRef('refs/remotes/origin/main'), 'the old name is gone');
			assert.ok(e.mayHaveChangedRef('refs/remotes/upstream/main'), 'and the new one appeared');
			assert.ok(!e.mayHaveChangedRef('refs/heads/main'), 'no branch moved');

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it("names no ref for a polled config write that leaves every remote's directory alone", async () => {
			// What `git branch --set-upstream-to` leaves: only the config moves, so no remote-tracking ref did
			const fs = createFs([
				'/repo/.git/HEAD',
				'/repo/.git/config',
				'/repo/.git/refs/heads/main',
				'/repo/.git/refs/remotes',
				'/repo/.git/refs/remotes/origin',
				'/repo/.git/refs/remotes/origin/main',
			]);
			const { factory } = createMockFactory(undefined, () => 'unwatchable');
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultRepoDelayMs: 20,
				polling: { stat: fs.stat, intervalMs: 60_000, activeCheckMs: 60_000 },
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const repoEvents: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 20 });
			sub.onDidChange(e => repoEvents.push(e));

			service.resumeAll();
			await settle();
			assert.strictEqual(repoEvents.length, 0, 'the first pass only records');

			fs.touch('/repo/.git/config');
			service.resumeAll();
			await settle();

			assert.strictEqual(repoEvents.length, 1);
			const [e] = repoEvents;
			assert.deepStrictEqual([...e.changes].sort(), ['config', 'remotes']);
			assert.strictEqual(e.unnamedRefKinds.size, 0);
			assert.ok(!e.mayHaveChangedRef('refs/remotes/origin/main'));
			assert.ok(!e.mayHaveChangedRef('refs/heads/main'));

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it('names no ref for a config write the watcher reports, which reports the moved refs itself', async () => {
			const { factory, watchers } = createMockFactory();
			const service = new RepositoryWatchService({ watchingProvider: factory, defaultRepoDelayMs: 20 });
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const repoEvents: WatcherRepoChangeEvent[] = [];
			const sub = handle.session.subscribe({ delayMs: 20 });
			sub.onDidChange(e => repoEvents.push(e));

			watchers.find(w => w.basePath === '/repo/.git')!.fire({ path: '/repo/.git/config', reason: 'change' });
			await settle();

			assert.strictEqual(repoEvents.length, 1);
			const [e] = repoEvents;
			assert.deepStrictEqual([...e.changes].sort(), ['config', 'remotes']);
			assert.strictEqual(e.unnamedRefKinds.size, 0);
			assert.ok(!e.mayHaveChangedRef('refs/remotes/origin/main'));
			assert.ok(!e.mayHaveChangedRef('refs/heads/main'));

			sub.dispose();
			handle.dispose();
			service.dispose();
		});

		it("reports the working tree changed when the host's fingerprint of it moves", async () => {
			let fingerprint = 'a';
			const { factory } = createMockFactory(undefined, basePath =>
				basePath === '/repo' ? 'unreliable' : undefined,
			);
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				polling: {
					stat: noFiles,
					intervalMs: 60_000,
					getWorkingTreeFingerprint: () => Promise.resolve(fingerprint),
				},
			});
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));
			assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], 1);

			service.resumeAll();
			await settle();
			service.resumeAll();
			await settle();
			assert.deepStrictEqual(received, [], 'an unchanged fingerprint is quiet');

			fingerprint = 'b';
			service.resumeAll();
			await settle();
			assert.deepStrictEqual(received, [true]);

			wtSub.dispose();
			assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], 0);
			handle.dispose();
			service.dispose();
		});

		it("takes the working tree's reliability from its live watcher only, across a re-creation", async () => {
			const { factory, watchers } = createMockFactory(true, (_basePath, index) =>
				index === 0 ? 'unwatchable' : undefined,
			);
			const service = new RepositoryWatchService({
				watchingProvider: factory,
				defaultWorkingTreeDelayMs: 20,
				getIgnoredDirectories: () => Promise.resolve(['dist']),
				polling: { stat: noFiles },
			});
			const modes: string[] = [];
			service.onDidChangeWatchMode(e => modes.push(e.mode));
			const handle = service.watch('/repo', standardGitDir('/repo/.git'));
			assertHandle(handle);
			const wtSub = handle.session.subscribeToWorkingTree({ delayMs: 20 });
			const received: boolean[] = [];
			wtSub.onDidChangeWorkingTree(e => received.push(e.incomplete));
			assert.strictEqual(service.getWatchMode('/repo'), 'poll');

			// The ignored-directory read re-creates the watcher; the new one reports nothing, so it is reliable
			await settle();
			assert.strictEqual(watchers.length, 2);
			assert.ok(watchers[0].disposed);
			assert.strictEqual(service.getWatchMode('/repo'), 'events');
			assert.deepStrictEqual(received, [true], 'coming back rescans the working tree');

			watchers[0].report('reliable');
			watchers[0].report('unwatchable');
			assert.strictEqual(service.getWatchMode('/repo'), 'events', 'the replaced watcher is not heard');

			watchers[1].report('unwatchable');
			assert.strictEqual(service.getWatchMode('/repo'), 'poll');
			assert.deepStrictEqual(modes, ['poll', 'events', 'poll']);

			wtSub.dispose();
			handle.dispose();
			service.dispose();
		});

		/** The poller's timer under the default gate: the one timeout set for the default 60000ms interval */
		function spyPollTimer(): { readonly timers: unknown[]; readonly cleared: unknown[]; restore(): void } {
			const timers: unknown[] = [];
			const cleared: unknown[] = [];
			const originalSetTimeout = globalThis.setTimeout;
			const originalClearTimeout = globalThis.clearTimeout;
			const set = mock.method(globalThis, 'setTimeout', (callback: () => void, ms?: number) => {
				const timer = originalSetTimeout(callback, ms);
				if (ms === 60_000) {
					timers.push(timer);
				}
				return timer;
			});
			const clear = mock.method(globalThis, 'clearTimeout', (timer: unknown) => {
				cleared.push(timer);
				originalClearTimeout(timer as ReturnType<typeof setTimeout>);
			});
			return {
				timers: timers,
				cleared: cleared,
				restore: () => {
					set.mock.restore();
					clear.mock.restore();
				},
			};
		}

		it('clears its timer on dispose', () => {
			const spy = spyPollTimer();
			try {
				const { factory } = createMockFactory(undefined, () => 'unwatchable');
				const service = new RepositoryWatchService({ watchingProvider: factory, polling: { stat: noFiles } });
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				handle.session.subscribe();
				assert.strictEqual(service.getResourceUsage()['watch.pollTargets.count'], 1);
				assert.strictEqual(spy.timers.length, 1);

				service.dispose();

				assert.ok(spy.cleared.includes(spy.timers[0]));
				assert.strictEqual(service.getWatchMode('/repo'), undefined);
			} finally {
				spy.restore();
			}
		});

		it('stops polling on suspendAll and polls at once on resumeAll', async () => {
			const fs = createFs(['/repo/.git/HEAD', '/repo/.git/index']);
			let stats = 0;
			const spy = spyPollTimer();
			try {
				const { factory } = createMockFactory(undefined, () => 'unwatchable');
				const service = new RepositoryWatchService({
					watchingProvider: factory,
					polling: {
						stat: path => {
							stats++;
							return fs.stat(path);
						},
					},
				});
				const handle = service.watch('/repo', standardGitDir('/repo/.git'));
				assertHandle(handle);
				const sub = handle.session.subscribe();
				await settle();
				assert.ok(stats > 0, 'the first reading');
				assert.strictEqual(spy.timers.length, 1);

				service.suspendAll();
				assert.ok(spy.cleared.includes(spy.timers[0]), 'no wakeup while suspended');

				const before = stats;
				service.resumeAll();
				await settle();
				assert.ok(stats > before, 'the resumed pass');
				assert.strictEqual(spy.timers.length, 2, 'the timer runs again from the resumed pass');

				sub.dispose();
				handle.dispose();
				service.dispose();
			} finally {
				spy.restore();
			}
		});
	});
});
