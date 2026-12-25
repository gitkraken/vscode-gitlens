import type { UnifiedDisposable } from '@gitlens/utils/disposable.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import { isDescendant, relative } from '@gitlens/utils/path.js';
import { isLinux, isWindows } from '@gitlens/utils/platform.js';
import type { ResourceUsage } from '@gitlens/utils/resourceUsage.js';
import { getRepositoryKey } from '@gitlens/utils/uri.js';
import type { GitDir, RepositoryChange } from '../models/repository.js';
import type { WatcherRepoChangeEvent } from './changeEvent.js';
import { getRefChangeKind } from './changeEvent.js';
import type { PollTarget } from './gitDirPoller.js';
import { GitDirPoller } from './gitDirPoller.js';
import type { GitIgnoreFilter } from './gitIgnoreFilter.js';
import type {
	FileWatcher,
	FileWatcherOptions,
	FileWatcherReliability,
	FileWatchEvent,
	FileWatchingProvider,
	GitIgnoreRefreshReason,
	GitIgnoreWatchInputs,
	GitIgnoringFileWatcher,
} from './provider.js';
import { createWorkingTreeNoiseFilter, workingTreeExcludes } from './watcherPatterns.js';
import type { WatchGroupHooks } from './watchGroup.js';
import { WatchGroup } from './watchGroup.js';
import { defaultRepoDelay, RepositoryWatchSession } from './watchSession.js';

/**
 * Cap on paths held while the gitignore filter loads. Higher than the session's own cap because these are
 * pre-filter — most of a build's output is typically gitignored and would be discarded on replay, so a
 * tighter bound here would mark batches incomplete when they filter down to almost nothing.
 */
const maxBufferedWorkingTreePaths = 5000;

const maxIgnoreCheckPaths = 1000;
const ignoreCheckDelayMs = 100;
const leadingRefQuietMs = 120;

interface LeadingRefWindow {
	lastRefAt: number;
	batch?: symbol;
	qualification?: { batch: symbol; timer: ReturnType<typeof setTimeout> };
}

type IgnorePathChecker = (paths: readonly string[], cancellation: AbortSignal) => Promise<ReadonlySet<string>>;

interface IgnoreCheckBatch {
	readonly check: IgnorePathChecker;
	paths: Map<string, { relativePath: string; deleted: boolean }>;
	timer?: ReturnType<typeof setTimeout>;
	controller?: AbortController;
	incomplete: boolean;
}

const ignorePruningRefreshDelayMs = 500;

interface GitIgnoreDelegation {
	readonly watcher: GitIgnoringFileWatcher;
	initialApplied: boolean;
	refreshing: boolean;
	verified: boolean;
	pendingRefresh?: Exclude<GitIgnoreRefreshReason, 'initial'>;
}

interface CreatedWorkingTreeWatcher {
	readonly watcher: FileWatcher;
	readonly reliability: FileWatcherReliability;
	readonly awaitingStartAck: boolean;
	readonly delegation?: GitIgnoreDelegation;
}

interface WorkingTreeWatcherEntry {
	readonly session: RepositoryWatchSession;
	/** The event handler shared by every watcher this entry has had — a re-created watcher reuses it */
	readonly onEvent: (event: FileWatchEvent) => void;
	readonly ignoreCheck?: IgnoreCheckBatch;
	readonly filter?: GitIgnoreFilter;
	watcher: FileWatcher | undefined;
	delegation?: GitIgnoreDelegation;
	/** The git-ignored directories the live watcher was created excluding (on top of the static set) */
	ignoredDirectories: readonly string[];
	/** Bumped by every ignore-rule change and by stopping; a read that lands under a different value is stale */
	generation: number;
	reading: boolean;
	/** A refresh came due while a read was in flight */
	rereadQueued: boolean;
	refreshTimer?: ReturnType<typeof setTimeout>;
	/** What the live watcher last reported; a re-created watcher starts over from its own report */
	reliability: FileWatcherReliability;
	starting: boolean;
	awaitingStartAck: boolean;
	reliablyLive: boolean;
	/** Compares the host's working-tree fingerprint while the watcher isn't `reliable` */
	pollTarget?: PollTarget;
	/**
	 * Git-ignored directories (repo-relative) whose events reached the post-filter, so the watcher isn't pruning them —
	 * typically created after the last read (a first build's `dist/`). Each waits for a read that started after it.
	 */
	unpruned?: Set<string>;
	/**
	 * Directories a read showed git won't prune (they hold tracked files, or glob metacharacters in their names);
	 * cleared when ignore rules change
	 */
	unprunable?: Set<string>;
}

/**
 * A host whose watchers can report they can't be trusted (see `FileWatcherOptions.onDidChangeReliability`) passes
 * these to have core poll in their place. A `.git` directory is polled by statting the files its watchers read and
 * feeding each one that moved through the same interpretation as a watcher event; a working tree is never walked.
 */
export interface WatchPollingOptions {
	/**
	 * Reads a path's modification time (ms) and size; `undefined` when it doesn't exist. A rejection means unknown:
	 * the last reading stands, so it never counts as a change.
	 */
	readonly stat: (path: string) => Promise<{ readonly mtime: number; readonly size: number } | undefined>;
	/** Whether a poll is worth running now. Default: the service isn't suspended (`suspendAll`/`resumeAll`) */
	readonly isActive?: () => boolean;
	/** How often each untrusted watcher is polled. Default: 60000ms */
	readonly intervalMs?: number;
	/**
	 * How often `isActive` is looked at, which bounds how late the first poll after it turns true can be. Only with
	 * `isActive`: the default gate wakes only for a poll. Default: 5000ms
	 */
	readonly activeCheckMs?: number;
	/**
	 * Refs to poll for a repository beyond its subscribers' `relevantRefs`: one with none (a host listing every branch)
	 * still needs its checked-out branch's upstream, which a push moves without writing `FETCH_HEAD`
	 */
	readonly getRefs?: (repoPath: string) => Iterable<string>;
	/**
	 * Something that changes whenever the repository's working tree does (e.g. a digest of its status and the
	 * changed files' stats), compared at each poll while working-tree subscribers are watching a working tree whose
	 * watcher can't be trusted; a change is reported with no paths. `undefined` or a rejection skips that poll. With or
	 * without it, a working tree whose watcher is `unwatchable` is reported changed (no paths) whenever its index or
	 * `HEAD` changes.
	 */
	readonly getWorkingTreeFingerprint?: (repoPath: string) => Promise<string | undefined>;
}

export interface WatchServiceOptions {
	readonly watchingProvider: FileWatchingProvider;
	readonly canLeadRefChanges?: () => boolean;
	/** Default debounce for repo changes when subscriber doesn't specify. Default: 250ms */
	readonly defaultRepoDelayMs?: number;
	/** Default debounce for working tree changes when subscriber doesn't specify. Default: 2500ms */
	readonly defaultWorkingTreeDelayMs?: number;
	/** Default cap on how long continuous repo activity can defer a flush. `Infinity` disables it. Default: 2000ms */
	readonly defaultRepoMaxWaitMs?: number;
	/** Default cap on how long continuous working tree activity can defer a flush. `Infinity` disables it. Default: 10000ms */
	readonly defaultWorkingTreeMaxWaitMs?: number;
	/** Returns a GitIgnoreFilter for a given repo. When absent or returns undefined, gitignore filtering is skipped. */
	readonly getIgnoreFilter?: (repoPath: string, gitDirPath: string) => GitIgnoreFilter | undefined;
	/**
	 * Confirms rule matches against the checkout's current Git index when processing a batch of events.
	 * A provider can prune ahead of the checker when it preserves indexed paths under live metadata coverage.
	 */
	readonly getIgnorePathChecker?: (repoPath: string) => IgnorePathChecker | undefined;
	/**
	 * Returns repo-relative ignored directories for legacy native exclude pruning (`supportsExcludes`).
	 * A rejection keeps the existing excludes.
	 */
	readonly getIgnoredDirectories?: (repoPath: string) => Promise<readonly string[]>;
	/** Inputs for a provider-managed watch. Undefined or a rejection selects ordinary watching. */
	readonly getGitIgnoreWatchInputs?: (
		repoPath: string,
		gitDir: GitDir,
		options?: { refreshConfig?: boolean },
	) => Promise<GitIgnoreWatchInputs | undefined>;
	/**
	 * Returns the absolute, normalized folders whose worktrees are ignored (see `GitProvider.getIgnoredWorktreeRoots`):
	 * with a `readFile` and a `readDirectory`, the watcher's reports of their admin entries reach no session. Asked
	 * once per common git dir, when its first session starts watching, and never without both. When absent, empty or
	 * rejected, no admin entry is read.
	 */
	readonly getIgnoredWorktreeRoots?: (repoPath: string) => Promise<readonly string[]>;
	/**
	 * Returns the folders whose worktrees are ignored, relative to a repository's common git dir (see
	 * `GitProvider.getIgnoredWorktreeFolders`): the `.git` watchers whose tree holds the common git dir leave
	 * them unwatched. Asked once per common git dir, when its first session starts watching.
	 */
	readonly getIgnoredWorktreeFolders?: (repoPath: string) => readonly string[];
	/** Opts into polling the watchers that report they can't be trusted. Metadata coverage for tracked-path protection is independent of polling. */
	readonly polling?: WatchPollingOptions;
	/**
	 * Reads a file's bytes; a rejection means it couldn't be read. With it, each report of a repository's shared
	 * `.git/config` is classified by what changed in the file: a change confined to some branches' `branch.<name>`
	 * sections reaches only the subscribers following those branches, and carries no `remotes`. Without it, every
	 * config change concerns everyone, as before.
	 */
	readonly readFile?: (path: string) => Promise<Uint8Array>;
	/**
	 * Returns a directory's entries with their types, as the host file system's `readDirectory` does; only the
	 * directories count as admin entries (a stray `.DS_Store` is no worktree's). A rejection means it couldn't be
	 * listed, and one whose `code` is `ENOENT` or `FileNotFound` that the directory isn't there. With it and a
	 * `readFile`, the admin entries of a repository's worktrees are listed and read once as its first session starts
	 * watching, so the reports of an ignored worktree's (see `getIgnoredWorktreeRoots`) reach no session, and the others
	 * aren't held back.
	 */
	readonly readDirectory?: (path: string) => Promise<readonly (readonly [string, number])[]>;
}

export interface WatchHooks {
	/** Called when FETCH_HEAD changed (for last-fetched tracking) */
	readonly onFetchHeadChanged?: (repoPath: string) => void;
	/** Called when .git/info/exclude changed */
	readonly onIgnoresChanged?: (repoPath: string) => void;
	/** Called when .gitignore changed in the working tree (extension watches this separately) */
	readonly onGitIgnoreChanged?: (repoPath: string) => void;
}

export interface WatchHandle {
	readonly session: RepositoryWatchSession;
	dispose(): void;
}

interface SessionRecord {
	readonly session: RepositoryWatchSession;
	readonly gitDir: GitDir;
	/**
	 * Hooks contributed by all current `watch()` callers for this repo path. Earlier
	 * implementations stored just the first caller's hooks (`WatchHooks | undefined`) and
	 * silently dropped subsequent callers' hooks — that broke the case where a low-level
	 * subscriber (e.g. the Graph's secondary-worktree WIP watcher) opened the session
	 * first without hooks, and a later `Repository.watch()` for the same path lost
	 * its `markFetched` / `onIgnoresChanged` wiring. Each `watch()` call adds its hooks
	 * to this set and removes them on dispose; fire sites iterate the set.
	 */
	readonly watchHooks: Set<WatchHooks>;
	refCount: number;
	/** The mode {@link RepositoryWatchService.onDidChangeWatchMode} last announced; `'events'` while unwatched */
	watchMode: 'events' | 'poll';
}

/**
 * Global service that multiplexes repository watching across all repos.
 *
 * Manages:
 * - Session map: one `RepositoryWatchSession` per repo path (ref-counted)
 * - Watch groups: shared `.git` watchers across worktrees
 * - Working tree watchers: per-repo filesystem watchers with gitignore filtering
 *
 * Sessions and watch groups are created lazily on first `subscribe()`
 * within a session, and destroyed when the last subscriber leaves.
 */
export class RepositoryWatchService implements UnifiedDisposable {
	private readonly _onDidChangeRepository = new Emitter<WatcherRepoChangeEvent>();
	/** Global multiplexed event for ALL watched repos */
	get onDidChangeRepository(): Event<WatcherRepoChangeEvent> {
		return this._onDidChangeRepository.event;
	}

	private readonly _onDidChangeWorkingTree = new Emitter<string>();
	/** Global multiplexed working-tree change event (repo path) for ALL watched repos. Fires once per
	 *  debounced flush per session, and as a working tree's watch goes live and `reliable` again, since it may have
	 *  missed changes before — the single point that drives the cache's status clock for working-tree edits. */
	get onDidChangeWorkingTree(): Event<string> {
		return this._onDidChangeWorkingTree.event;
	}

	private readonly _onDidChangeFetchHead = new Emitter<string>();
	/**
	 * Global FETCH_HEAD change event (repo path) for ALL watched repos, fired as each change is seen (no debounce).
	 * FETCH_HEAD maps to no {@link RepositoryChange} on the session, so this is how a host invalidates its cached
	 * last-fetched time — the standalone service bridges it to the cache's `lastFetched`.
	 */
	get onDidChangeFetchHead(): Event<string> {
		return this._onDidChangeFetchHead.event;
	}

	private readonly _onDidChangeWatchMode = new Emitter<{ repoPath: string; mode: 'events' | 'poll' }>();
	/**
	 * Fires as a watched repository starts being polled in place of a watcher (see {@link getWatchMode}), and with
	 * `'events'` as it is watched natively again. Never fires as the repository stops being watched; one watched again
	 * later starts from `'events'`.
	 */
	get onDidChangeWatchMode(): Event<{ repoPath: string; mode: 'events' | 'poll' }> {
		return this._onDidChangeWatchMode.event;
	}

	private readonly _onDidChangeRepoWatched = new Emitter<{ repoPath: string; watched: boolean }>();
	/**
	 * Fires as a repository's `.git` directory starts being watched (its session's first repo subscriber connected it
	 * to its watch group) and as it stops (its last one left, or its session was disposed); see {@link isRepoWatched}.
	 * `repoPath` is the session's key ({@link getRepositoryKey}). Never fires as the service itself is disposed, nor as
	 * the session suspends or resumes: a suspended session still reports what it held once it resumes, so there is
	 * nothing to hand off, and {@link isRepoWatched} answers `false` meanwhile without announcing it.
	 */
	get onDidChangeRepoWatched(): Event<{ repoPath: string; watched: boolean }> {
		return this._onDidChangeRepoWatched.event;
	}

	private readonly defaultRepoDelayMs?: number;
	private readonly canLeadRefChanges?: () => boolean;
	private readonly defaultWorkingTreeDelayMs?: number;
	private readonly defaultRepoMaxWaitMs?: number;
	private readonly defaultWorkingTreeMaxWaitMs?: number;
	private readonly getIgnoreFilter?: (repoPath: string, gitDirPath: string) => GitIgnoreFilter | undefined;
	private readonly getIgnorePathChecker?: WatchServiceOptions['getIgnorePathChecker'];
	private readonly getIgnoredDirectories?: (repoPath: string) => Promise<readonly string[]>;
	private readonly getGitIgnoreWatchInputs?: WatchServiceOptions['getGitIgnoreWatchInputs'];
	private readonly getIgnoredWorktreeRoots?: (repoPath: string) => Promise<readonly string[]>;
	private readonly getIgnoredWorktreeFolders?: (repoPath: string) => readonly string[];
	private readonly provider: FileWatchingProvider;
	private readonly trackedPruning: boolean;
	private readonly poller: GitDirPoller | undefined;
	private readonly readFile: ((path: string) => Promise<Uint8Array>) | undefined;
	private readonly readDirectory: ((path: string) => Promise<readonly (readonly [string, number])[]>) | undefined;

	private readonly sessionMap = new Map<string, SessionRecord>();
	private readonly watchGroups = new Map<string, WatchGroup>();
	private readonly leadingRefWindows = new Map<WatchGroup, LeadingRefWindow>();
	private readonly wtWatchers = new Map<string, WorkingTreeWatcherEntry>();
	/**
	 * The last git-ignored directory read under each filter's current rules, kept across a working-tree watcher's
	 * stop and start so a restart can skip the read; dropped with the filter
	 */
	private readonly keptIgnoredDirectories = new WeakMap<GitIgnoreFilter, readonly string[]>();
	private _disposed = false;
	/** Global suspend state (driven by window focus); inherited by sessions created via {@link watch}. */
	private _suspended = false;

	constructor(options: WatchServiceOptions) {
		this.provider = options.watchingProvider;
		this.trackedPruning = this.provider.supportsTrackedGitIgnorePaths === true;
		this.defaultRepoDelayMs = options.defaultRepoDelayMs;
		this.canLeadRefChanges = options.canLeadRefChanges;
		this.defaultWorkingTreeDelayMs = options.defaultWorkingTreeDelayMs;
		this.defaultRepoMaxWaitMs = options.defaultRepoMaxWaitMs;
		this.defaultWorkingTreeMaxWaitMs = options.defaultWorkingTreeMaxWaitMs;
		this.getIgnoreFilter = options.getIgnoreFilter;
		this.getIgnorePathChecker = options.getIgnorePathChecker;
		this.getIgnoredDirectories = options.getIgnoredDirectories;
		this.getGitIgnoreWatchInputs = options.getGitIgnoreWatchInputs;
		this.getIgnoredWorktreeRoots = options.getIgnoredWorktreeRoots;
		this.getIgnoredWorktreeFolders = options.getIgnoredWorktreeFolders;
		this.readFile = options.readFile;
		this.readDirectory = options.readDirectory;
		if (options.polling != null) {
			this.poller = new GitDirPoller(options.polling);
		}
	}

	[Symbol.dispose](): void {
		this.dispose();
	}

	dispose(): void {
		if (this._disposed) return;

		this._disposed = true;

		for (const record of this.sessionMap.values()) {
			this.disposeSessionRecord(record);
		}
		this.sessionMap.clear();

		for (const group of this.watchGroups.values()) {
			this.clearLeadingRefWindow(group);
			group.dispose();
		}
		this.watchGroups.clear();

		for (const repoPath of [...this.wtWatchers.keys()]) {
			this.stopWorkingTreeWatcher(repoPath);
		}

		this.poller?.dispose();

		this._onDidChangeRepository.dispose();
		this._onDidChangeWorkingTree.dispose();
		this._onDidChangeFetchHead.dispose();
		this._onDidChangeWatchMode.dispose();
		this._onDidChangeRepoWatched.dispose();
	}

	/**
	 * Start watching a repository. Reference-counted:
	 * same repoPath → same session (refCount++).
	 * Worktrees sharing a .git dir share the WatchGroup.
	 *
	 * Returns a handle with the session and a dispose function.
	 * Disposing the handle decrements the ref count.
	 *
	 * `repoPath` is keyed by {@link getRepositoryKey}, and every session, event and hook carries that key — the
	 * same one the cache fences status reads on — so a host passing `C:\repo\` and one passing `c:/repo` share
	 * a session and advance the same status clock.
	 */
	watch(repoPath: string, gitDir: GitDir, watchHooks?: WatchHooks): WatchHandle | undefined {
		if (this._disposed) return undefined;

		repoPath = getRepositoryKey(repoPath);

		let record = this.sessionMap.get(repoPath);
		if (record != null) {
			record.refCount++;
			if (watchHooks != null) {
				record.watchHooks.add(watchHooks);
			}
		} else {
			const session = new RepositoryWatchSession({
				repoPath: repoPath,
				leadingRefChanges: this.canLeadRefChanges != null,
				defaultRepoDelayMs: this.defaultRepoDelayMs,
				defaultWorkingTreeDelayMs: this.defaultWorkingTreeDelayMs,
				defaultRepoMaxWaitMs: this.defaultRepoMaxWaitMs,
				defaultWorkingTreeMaxWaitMs: this.defaultWorkingTreeMaxWaitMs,
				suspended: this._suspended,
				lifecycle: {
					onFirstRepoSubscriber: (): void => {
						const rec = this.sessionMap.get(repoPath);
						if (rec != null) {
							this.connectToWatchGroup(rec);
						}
					},
					onLastRepoSubscriber: (): void => {
						const rec = this.sessionMap.get(repoPath);
						if (rec != null) {
							const entry = this.wtWatchers.get(repoPath);
							if (entry?.delegation != null) {
								this.relinquishIgnoreDelegation(entry);
							}
							this.disconnectFromWatchGroup(rec);
						}
					},
					onFirstWorkingTreeSubscriber: (): void => {
						const rec = this.sessionMap.get(repoPath);
						if (rec != null) {
							this.startWorkingTreeWatcher(rec);
						}
					},
					onLastWorkingTreeSubscriber: (): void => {
						this.stopWorkingTreeWatcher(repoPath);
						const rec = this.sessionMap.get(repoPath);
						if (rec != null) {
							this.updateWatchMode(rec);
						}
					},
				},
				onDidFireRepoChange: (event): void => {
					this._onDidChangeRepository.fire(event);
					const entry = this.wtWatchers.get(repoPath);
					if (entry?.delegation == null || this.trackedPruning) return;

					if (
						event.changes.has('index') ||
						event.changes.has('head') ||
						(event.changes.has('config') && !event.configConfined)
					) {
						this.refreshWorkingTreeFilter(repoPath);
					}
				},
				onDidFireWorkingTreeChange: (repoPath): void => {
					this._onDidChangeWorkingTree.fire(repoPath);
				},
			});

			const watchHooksSet = new Set<WatchHooks>();
			if (watchHooks != null) {
				watchHooksSet.add(watchHooks);
			}

			record = {
				session: session,
				gitDir: gitDir,
				watchHooks: watchHooksSet,
				refCount: 1,
				watchMode: 'events',
			};
			this.sessionMap.set(repoPath, record);
		}

		const sessionRef = record.session;
		let handleDisposed = false;

		return {
			session: sessionRef,
			dispose: (): void => {
				if (handleDisposed) return;

				handleDisposed = true;

				const rec = this.sessionMap.get(repoPath);
				if (rec == null) return;

				rec.refCount--;
				if (watchHooks != null) {
					rec.watchHooks.delete(watchHooks);
				}
				if (rec.refCount <= 0) {
					this.sessionMap.delete(repoPath);
					this.disposeSessionRecord(rec);
				}
			},
		};
	}

	/**
	 * Core announced one of its own writes for `repoPath`; the session watching it fires the announcement in place of
	 * the write's own `.git` events (see {@link RepositoryWatchSession.noteSelfWrite}); `refs` are the full ref names it
	 * moved, when it knows them, and `options.configConfinedToRefs` confines its `config` change to the sections of the
	 * local branches among them (see `GitServiceHooks.repository.onChanged`); `options.movedWorktrees` confines its
	 * `worktreeHead` change to those linked worktrees (see `AnnouncedRepositoryChanges.movedWorktrees`). A path no session
	 * watches is ignored.
	 */
	noteSelfWrite(
		repoPath: string,
		changes: readonly RepositoryChange[],
		refs?: readonly string[],
		options?: { readonly configConfinedToRefs?: boolean; readonly movedWorktrees?: readonly string[] },
	): void {
		if (this._disposed) return;

		const key = getRepositoryKey(repoPath);
		const entry = this.wtWatchers.get(key);
		if (
			entry != null &&
			(entry.ignoreCheck != null || this.trackedPruning) &&
			(changes.length === 0 ||
				changes.some(
					change =>
						change === 'index' ||
						change === 'head' ||
						change === 'config' ||
						change === 'ignores' ||
						change === 'unknown',
				))
		) {
			if (entry.delegation != null) {
				this.refreshWorkingTreeFilter(key);
			} else {
				this.invalidateIgnoreCheck(entry);
			}
		}
		this.sessionMap.get(key)?.session.noteSelfWrite(changes, refs, options);
	}

	/**
	 * Whether `repoPath`'s `.git` directory is watched: its session has a repo subscriber, so it is connected to its
	 * watch group (natively, or polled in place of a watcher that can't be trusted). A session with only working-tree
	 * subscribers, or none, doesn't count, nor does a suspended one: it holds what its watcher hears until it resumes,
	 * and the poller doesn't poll meanwhile, so a read is served stale. Suspending or resuming announces nothing (see
	 * {@link onDidChangeRepoWatched}).
	 */
	isRepoWatched(repoPath: string): boolean {
		const record = this.sessionMap.get(getRepositoryKey(repoPath));
		return record != null && this.isConnected(record) && !record.session.suspended;
	}

	/** Get an existing session by repo path */
	getSession(repoPath: string): RepositoryWatchSession | undefined {
		return this.sessionMap.get(getRepositoryKey(repoPath))?.session;
	}

	/**
	 * Whether every change to `repoPath` reaches {@link onDidChangeWorkingTree} or {@link onDidChangeRepository}: its
	 * `.git` directory is watched ({@link isRepoWatched}), not polled in place of its watcher ({@link getWatchMode}), and
	 * its working tree's watch is live and `reliable`.
	 */
	isWorkingTreeWatched(repoPath: string): boolean {
		const key = getRepositoryKey(repoPath);
		if (!this.isRepoWatched(key)) return false;

		const entry = this.wtWatchers.get(key);
		return (
			entry != null && !entry.starting && entry.reliability === 'reliable' && this.getWatchMode(key) === 'events'
		);
	}

	/**
	 * Whether the working tree's watch has yet to go live, owing a rescan once it does (see
	 * `FileWatchingProvider.callsOnDidStart`). Not while it's `unwatchable`: it rescans when it comes back.
	 */
	isWorkingTreeStarting(repoPath: string): boolean {
		const entry = this.wtWatchers.get(getRepositoryKey(repoPath));
		return entry?.starting === true && entry.reliability !== 'unwatchable';
	}

	/**
	 * `'poll'` while a watcher the repository is watched through — its `.git` watchers or its working tree's — can't
	 * watch, and is polled instead; `'events'` while it is watched natively (polled beside an `unreliable` watcher
	 * included); `undefined` when nothing watches it, which {@link onDidChangeWatchMode} doesn't announce.
	 */
	getWatchMode(repoPath: string): 'events' | 'poll' | undefined {
		const record = this.sessionMap.get(getRepositoryKey(repoPath));
		return record != null ? this.computeWatchMode(record) : undefined;
	}

	/** Resource usage retained by repository watchers. */
	getResourceUsage(): ResourceUsage {
		const usage: ResourceUsage = {
			'watch.sessions.count': this.sessionMap.size,
			'watch.groups.count': this.watchGroups.size,
			'watch.workingTreeWatchers.count': this.wtWatchers.size,
		};
		if (this.poller != null) {
			usage['watch.pollTargets.count'] = this.poller.size;
		}
		return usage;
	}

	/** Suspend all sessions and mark the service suspended so late-joining sessions start suspended */
	suspendAll(): void {
		this._suspended = true;
		for (const group of this.leadingRefWindows.keys()) {
			this.clearLeadingRefWindow(group);
		}
		for (const record of this.sessionMap.values()) {
			record.session.suspend();
		}
		for (const entry of this.wtWatchers.values()) {
			this.invalidateIgnoreCheck(entry);
		}
		this.poller?.suspend();
	}

	/** Resume all sessions (clearing the global suspend state), with optional per-session delay */
	resumeAll(getDelay?: (session: RepositoryWatchSession) => number): void {
		this._suspended = false;
		for (const record of this.sessionMap.values()) {
			const delayMs = getDelay?.(record.session);
			record.session.resume(delayMs);
			const entry = this.wtWatchers.get(record.session.repoPath);
			if (entry == null) continue;

			if (this.poller == null && entry.watcher == null) {
				this.placeFallbackWorkingTreeWatcher(entry);
			}
			if (entry.ignoreCheck != null) {
				this.scheduleIgnoreCheck(entry, entry.ignoreCheck);
			}
		}
		this.poller?.resume();
	}

	private getOrCreateWatchGroup(commonGitDir: string, repoPath: string): WatchGroup {
		let group = this.watchGroups.get(commonGitDir);
		if (group == null) {
			group = new WatchGroup(
				commonGitDir,
				this.provider,
				this.poller,
				this.readFile,
				this.readDirectory,
				// Only a group that can read the admin entries waits on the folders; asking otherwise reads for nothing,
				// and leaves a rejection unhandled
				this.readFile != null && this.readDirectory != null
					? this.getIgnoredWorktreeRoots?.(repoPath)
					: undefined,
				this.getIgnoredWorktreeFolders?.(repoPath),
			);
			this.watchGroups.set(commonGitDir, group);
		}
		return group;
	}

	private maybeDisposeWatchGroup(commonGitDir: string): void {
		const group = this.watchGroups.get(commonGitDir);
		if (group == null) return;

		if (group.sessions.size === 0) {
			this.clearLeadingRefWindow(group);
			group.dispose();
			this.watchGroups.delete(commonGitDir);
		}
	}

	private leadingObservationBatch(group: WatchGroup): symbol {
		let window = this.leadingRefWindows.get(group);
		if (window == null) {
			window = { lastRefAt: -Infinity };
			this.leadingRefWindows.set(group, window);
		}
		if (window.batch == null) {
			window.batch = Symbol();
			const active = window;
			queueMicrotask(() => {
				active.batch = undefined;
			});
		}

		return window.batch;
	}

	private considerLeadingRefFlush(group: WatchGroup, batch: symbol): void {
		const window = this.leadingRefWindows.get(group);
		if (window == null) return;

		const now = performance.now();
		const idle = now - window.lastRefAt >= defaultRepoDelay;
		window.lastRefAt = now;
		if (window.qualification != null) {
			if (window.qualification.batch !== batch) {
				clearTimeout(window.qualification.timer);
				window.qualification = undefined;
			}
			return;
		}

		if (!idle || this.canLeadRefChanges?.() !== true) return;

		window.qualification = {
			batch: batch,
			timer: setTimeout(() => {
				window.qualification = undefined;
				if (this.canLeadRefChanges?.()) {
					this.flushLeadingRefChanges(group);
				}
			}, leadingRefQuietMs),
		};
	}

	private flushLeadingRefChanges(group: WatchGroup): void {
		const ready: { session: RepositoryWatchSession; observedAt: number }[] = [];
		for (const path of group.sessions.keys()) {
			const session = this.sessionMap.get(path)?.session;
			if (session == null) return;

			const observedAt = session.leadingRefOrdinal;
			if (observedAt == null) return;

			ready.push({ session: session, observedAt: observedAt });
		}

		for (const { session, observedAt } of ready) {
			session.flushLeadingRefChanges(observedAt);
		}
	}

	private clearLeadingRefWindow(group: WatchGroup): void {
		clearTimeout(this.leadingRefWindows.get(group)?.qualification?.timer);
		this.leadingRefWindows.delete(group);
	}

	private connectToWatchGroup(record: SessionRecord): void {
		const { session, gitDir, watchHooks } = record;
		const commonGitDir = (gitDir.commonUri ?? gitDir.uri).fsPath;
		const group = this.getOrCreateWatchGroup(commonGitDir, session.repoPath);

		const hooks: WatchGroupHooks = {
			onRepoChanged: (
				_repoPath: string,
				changes: RepositoryChange[],
				ref?: string | false,
				overflow?: boolean,
				configBranches?: ReadonlySet<string>,
				movedWorktree?: string,
				polled?: boolean,
			): void => {
				const entry = this.wtWatchers.get(session.repoPath);
				const indexMayHaveChanged = changes.includes('index') || changes.includes('head');
				if (!overflow && entry != null && (indexMayHaveChanged || changes.includes('config'))) {
					if (
						this.trackedPruning &&
						entry.delegation != null &&
						(indexMayHaveChanged || configBranches == null)
					) {
						this.refreshWorkingTreeFilter(session.repoPath);
					} else {
						this.invalidateIgnoreCheck(entry);
					}
				}
				if (overflow) {
					session.pushUnfencedRepoChanges(changes);
				} else {
					let batch: symbol | undefined;
					let namedRef = false;
					if (this.canLeadRefChanges != null && !this._suspended && !polled && changes.length === 1) {
						const refName = ref || undefined;
						const refKind = refName?.startsWith('refs/') ? getRefChangeKind(refName) : undefined;
						namedRef =
							changes[0] === refKind &&
							(refKind === 'heads' || refKind === 'remotes' || refKind === 'tags');
						if (namedRef || changes[0] === 'index') {
							batch = this.leadingObservationBatch(group);
						}
					}
					session.pushRepoChanges(changes, ref, configBranches, movedWorktree, batch);
					if (batch != null && namedRef) {
						this.considerLeadingRefFlush(group, batch);
					}
				}

				// A working tree nothing watches is read again whenever the index or HEAD says it may have moved
				if (
					this.poller != null &&
					(changes.includes('index') || changes.includes('head')) &&
					this.wtWatchers.get(session.repoPath)?.reliability === 'unwatchable'
				) {
					session.pushWorkingTreeChanges([], true);
				}
			},
			onFetchHeadChanged: (repoPath: string): void => {
				// Global first, so a host's cache drops its last-fetched time before any hook re-reads it
				this._onDidChangeFetchHead.fire(repoPath);
				// Iterate at fire time so callers that joined after the group was wired up
				// still receive events (e.g. a `Repository.watch()` whose hooks landed
				// after a hookless `GitRepositoryService.watch` registered first).
				for (const h of watchHooks) {
					h.onFetchHeadChanged?.(repoPath);
				}
			},
			onIgnoresChanged: (repoPath, overflow): void => {
				this.refreshWorkingTreeFilter(repoPath, overflow ? 'recovery' : 'metadata');
				for (const h of watchHooks) {
					h.onIgnoresChanged?.(repoPath);
				}
			},
			getProbeRefs: (): Iterable<string> => {
				const refs = session.getRelevantRefs();
				for (const ref of this.poller?.options.getRefs?.(session.repoPath) ?? []) {
					refs.add(ref);
				}
				return refs;
			},
			onMetadataCoverageChanged: live => {
				const entry = this.wtWatchers.get(session.repoPath);
				if (entry == null || !this.trackedPruning) return;

				if (!live) {
					this.relinquishIgnoreDelegation(entry);
				} else if (
					entry.delegation == null &&
					this.provider.createGitIgnoringWatcher != null &&
					this.getGitIgnoreWatchInputs != null
				) {
					this.replaceWithCoveredWatcher(entry);
				}
			},
			onUnwatchableChanged: (): void => this.updateWatchMode(record),
		};

		const wasConnected = group.sessions.has(session.repoPath);
		group.addSession(session.repoPath, gitDir, hooks);
		this.updateWatchMode(record);
		if (!wasConnected) {
			this.fireRepoWatchedIfConnected(record, true);
		}
	}

	private disconnectFromWatchGroup(record: SessionRecord): void {
		const { session, gitDir } = record;
		const commonGitDir = (gitDir.commonUri ?? gitDir.uri).fsPath;
		const group = this.watchGroups.get(commonGitDir);
		if (group == null) return;

		const wasConnected = group.sessions.has(session.repoPath);
		group.removeSession(session.repoPath);
		this.maybeDisposeWatchGroup(commonGitDir);
		this.updateWatchMode(record);
		if (wasConnected) {
			this.fireRepoWatchedIfConnected(record, false);
		}
	}

	private isConnected(record: SessionRecord): boolean {
		const group = this.watchGroups.get((record.gitDir.commonUri ?? record.gitDir.uri).fsPath);
		return group?.sessions.has(record.session.repoPath) ?? false;
	}

	/** Announces that `record` was just connected (`watched`) or disconnected, once that is what it is */
	private fireRepoWatchedIfConnected(record: SessionRecord, watched: boolean): void {
		if (this._disposed || this.isConnected(record) !== watched) return;

		this._onDidChangeRepoWatched.fire({ repoPath: record.session.repoPath, watched: watched });
	}

	private computeWatchMode(record: SessionRecord): 'events' | 'poll' | undefined {
		const repoPath = record.session.repoPath;
		const group = this.watchGroups.get((record.gitDir.commonUri ?? record.gitDir.uri).fsPath);
		const connected = group?.sessions.has(repoPath) ?? false;
		const wt = this.wtWatchers.get(repoPath);
		if (!connected && wt == null) return undefined;
		if (this.poller == null && wt?.watcher == null) return connected ? 'events' : undefined;

		return group?.isUnwatchable(repoPath) || wt?.reliability === 'unwatchable' ? 'poll' : 'events';
	}

	private updateWatchMode(record: SessionRecord): void {
		if (this._disposed) return;

		const mode = this.computeWatchMode(record);
		if (mode == null) {
			record.watchMode = 'events';
			return;
		}
		if (mode === record.watchMode) return;

		record.watchMode = mode;
		this._onDidChangeWatchMode.fire({ repoPath: record.session.repoPath, mode: mode });
	}

	private startWorkingTreeWatcher(record: SessionRecord): void {
		const { session, gitDir, watchHooks } = record;
		const repoPath = session.repoPath;
		if (this.wtWatchers.has(repoPath)) return;

		const canPrune = this.canPruneIgnoredDirectories();
		let entry: WorkingTreeWatcherEntry | undefined;

		let filter: GitIgnoreFilter | undefined;
		if (this.getIgnoreFilter != null) {
			filter = this.getIgnoreFilter(repoPath, gitDir.uri.fsPath);
		}

		const check = this.getIgnorePathChecker?.(repoPath);
		const deliverUnchecked = this.trackedPruning && check == null;
		let filterReady = filter == null || deliverUnchecked;
		let buffered: FileWatchEvent[] | undefined = filterReady ? undefined : [];
		let bufferIncomplete = false;

		const rootPrefix = repoPath.endsWith('/') ? repoPath : `${repoPath}/`;
		const getRelativeEventPath = (path: string): string | undefined => {
			if (!isWindows && path.startsWith('/') && repoPath.startsWith('/')) {
				const prefix = path.slice(0, rootPrefix.length);
				if (prefix !== rootPrefix && (isLinux || prefix.toLowerCase() !== rootPrefix.toLowerCase())) {
					return undefined;
				}

				return path.slice(prefix.length);
			}

			return isDescendant(path, repoPath) ? relative(repoPath, path) : undefined;
		};
		const revalidated = filter?.revalidate();
		if (!filterReady && filter != null) {
			const replay = (): void => {
				const pending = buffered;
				const incomplete = bufferIncomplete;
				filterReady = true;
				buffered = undefined;
				bufferIncomplete = false;

				if (entry == null || this.wtWatchers.get(repoPath) !== entry) return;

				const deliver: string[] = [];
				for (const event of pending ?? []) {
					const relativePath = getRelativeEventPath(event.path);
					if (
						relativePath != null &&
						this.shouldDeliverWorkingTreePath(entry, event.path, relativePath, event.reason === 'delete')
					) {
						deliver.push(event.path);
					}
				}
				if (deliver.length || incomplete) {
					session.pushWorkingTreeChanges(deliver, incomplete);
				}
			};
			void filter
				.ready()
				.then(replay, replay)
				.catch(() => {});
		}

		const onIgnoreRulesChanged = (refreshFilter: boolean, reason: 'worktree' | 'recovery' = 'worktree'): void => {
			if (refreshFilter && filter != null) {
				this.reloadIgnoreFilter(filter, reason !== 'worktree' && entry?.delegation != null);
			}
			if (entry != null) {
				this.invalidateIgnoreCheck(entry);
				this.scheduleIgnorePruningRefresh(entry, reason);
			}
			for (const h of watchHooks) {
				h.onGitIgnoreChanged?.(repoPath);
			}
			session.pushUnfencedRepoChanges(['ignores']);
		};

		const isNoise = createWorkingTreeNoiseFilter(repoPath);

		const onEvent = (event: FileWatchEvent): void => {
			const startingDelegation = entry?.starting === true && entry.delegation != null;
			if (event.reason === 'overflow') {
				onIgnoreRulesChanged(true, 'recovery');
				if (entry?.delegation == null || !this.trackedPruning) {
					session.pushWorkingTreeChanges([], true);
				}
				return;
			}

			if (isNoise(event.path)) return;

			const relativePath = getRelativeEventPath(event.path);
			if (relativePath === '.gitignore') {
				onIgnoreRulesChanged(true);
				return;
			}

			if (
				relativePath?.endsWith('/.gitignore') &&
				(deliverUnchecked ||
					entry?.delegation != null ||
					!(filterReady && filter?.isIgnored(relativePath.slice(0, -'.gitignore'.length))))
			) {
				onIgnoreRulesChanged(true);
			}

			if (startingDelegation) return;

			if (!filterReady) {
				if (buffered != null && buffered.length >= maxBufferedWorkingTreePaths) {
					bufferIncomplete = true;
					return;
				}

				buffered?.push(event);
				return;
			}

			if (entry != null && this.wtWatchers.get(repoPath) !== entry) return;

			if (
				deliverUnchecked ||
				entry == null ||
				this.shouldDeliverWorkingTreePath(entry, event.path, relativePath, event.reason === 'delete')
			) {
				session.pushWorkingTreeChanges([event.path]);
			}
		};

		const kept = check == null && canPrune && filter != null ? this.keptIgnoredDirectories.get(filter) : undefined;
		const eligible =
			this.getGitIgnoreWatchInputs != null &&
			(this.trackedPruning
				? this.watchGroups.get((gitDir.commonUri ?? gitDir.uri).fsPath)?.hasLiveMetadataCoverage(repoPath)
				: check == null && this.isConnected(record));
		const created =
			(eligible ? this.createWorkingTreeWatcher(repoPath, onEvent, workingTreeExcludes, true) : undefined) ??
			this.createWorkingTreeWatcher(
				repoPath,
				onEvent,
				kept != null ? [...workingTreeExcludes, ...kept] : workingTreeExcludes,
			);
		entry = {
			ignoreCheck: check && {
				check: check,
				paths: new Map(),
				incomplete: false,
			},
			session: session,
			onEvent: onEvent,
			filter: filter,
			watcher: created.watcher,
			delegation: created.delegation,
			ignoredDirectories: created.delegation == null ? (kept ?? []) : [],
			generation: 0,
			reading: false,
			rereadQueued: false,
			reliability: 'reliable',
			starting: created.awaitingStartAck || created.delegation != null,
			awaitingStartAck: created.awaitingStartAck,
			reliablyLive: false,
		};
		this.wtWatchers.set(repoPath, entry);
		this.reconcileWorkingTreeLifecycle(entry, created.reliability, { initial: true });

		if (entry.delegation != null || (canPrune && kept == null)) {
			this.refreshIgnorePruning(entry);
		}

		void revalidated?.then(
			changed => {
				if (!changed) return;

				if (filter != null) {
					this.keptIgnoredDirectories.delete(filter);
				}
				if (this.wtWatchers.get(repoPath) === entry) {
					onIgnoreRulesChanged(false);
				}
			},
			() => {
				if (filter != null) {
					this.keptIgnoredDirectories.delete(filter);
				}
				if (this.wtWatchers.get(repoPath) === entry) {
					onIgnoreRulesChanged(true);
				}
			},
		);
	}

	private shouldDeliverWorkingTreePath(
		entry: WorkingTreeWatcherEntry,
		path: string,
		relativePath: string | undefined,
		deleted = false,
	): boolean {
		const filter = entry.filter;
		if (relativePath == null || filter == null) return true;

		const batch = entry.ignoreCheck;
		if (!filter.isIgnored(relativePath) && !(batch != null && filter.isIgnored(`${relativePath}/`))) return true;

		if (batch == null) {
			if (entry.delegation == null && this.canPruneIgnoredDirectories()) {
				this.onIgnoredEvent(entry, filter, relativePath);
			}
			return false;
		}

		if (batch.incomplete) return false;

		const previous = batch.paths.get(path);
		if (this._suspended || (batch.paths.size >= maxIgnoreCheckPaths && previous == null)) {
			batch.paths.clear();
			batch.incomplete = true;
		} else {
			batch.paths.set(path, { relativePath: relativePath, deleted: deleted || previous?.deleted === true });
		}
		this.scheduleIgnoreCheck(entry, batch);
		return false;
	}

	private invalidateIgnoreCheck(entry: WorkingTreeWatcherEntry): void {
		const batch = entry.ignoreCheck;
		if (batch == null) return;

		if (batch.controller != null || batch.paths.size) {
			clearTimeout(batch.timer);
			batch.timer = undefined;
			batch.controller?.abort();
			batch.controller = undefined;
			batch.paths.clear();
			batch.incomplete = true;
		}
		this.scheduleIgnoreCheck(entry, batch);
	}

	private scheduleIgnoreCheck(entry: WorkingTreeWatcherEntry, batch: IgnoreCheckBatch): void {
		if (
			this._suspended ||
			batch.controller != null ||
			batch.timer != null ||
			(!batch.paths.size && !batch.incomplete)
		) {
			return;
		}

		batch.timer = setTimeout(() => {
			batch.timer = undefined;
			void this.flushIgnoreCheck(entry, batch);
		}, ignoreCheckDelayMs);
	}

	private async flushIgnoreCheck(entry: WorkingTreeWatcherEntry, batch: IgnoreCheckBatch): Promise<void> {
		if (batch.incomplete) {
			batch.incomplete = false;
			entry.session.pushWorkingTreeChanges([], true);
			return;
		}

		const paths = batch.paths;
		const generation = entry.generation;
		batch.paths = new Map();
		const controller = new AbortController();
		batch.controller = controller;
		let ignored: ReadonlySet<string> | undefined;
		try {
			ignored = await batch.check(
				Array.from(paths.values(), item => item.relativePath),
				controller.signal,
			);
		} catch {
			// KEEP: a failed index check can conceal edits to tracked files.
		}
		if (this.wtWatchers.get(entry.session.repoPath) !== entry || batch.controller !== controller) return;

		batch.controller = undefined;

		if (ignored == null || generation !== entry.generation) {
			entry.session.pushWorkingTreeChanges([], true);
		} else {
			const delivered: string[] = [];
			let ignoredDeletion = false;
			for (const [path, { relativePath, deleted }] of paths) {
				if (!ignored.has(relativePath)) {
					delivered.push(path);
				} else {
					ignoredDeletion ||= deleted;
				}
			}
			if (delivered.length || ignoredDeletion) {
				entry.session.pushWorkingTreeChanges(delivered, ignoredDeletion);
			}
		}
		this.scheduleIgnoreCheck(entry, batch);
	}

	private stopWorkingTreeWatcher(repoPath: string): void {
		const entry = this.wtWatchers.get(repoPath);
		if (entry == null) return;

		entry.generation++;
		clearTimeout(entry.ignoreCheck?.timer);
		entry.ignoreCheck?.controller?.abort();
		clearTimeout(entry.refreshTimer);
		entry.refreshTimer = undefined;
		this.wtWatchers.delete(repoPath);
		entry.watcher?.dispose();
		if (entry.pollTarget != null) {
			this.poller?.delete(entry.pollTarget);
			entry.pollTarget = undefined;
		}
	}

	private createWorkingTreeWatcher(
		repoPath: string,
		onEvent: (event: FileWatchEvent) => void,
		excludes: readonly string[],
	): CreatedWorkingTreeWatcher;
	private createWorkingTreeWatcher(
		repoPath: string,
		onEvent: (event: FileWatchEvent) => void,
		excludes: readonly string[],
		tryDelegation: true,
	): CreatedWorkingTreeWatcher | undefined;
	private createWorkingTreeWatcher(
		repoPath: string,
		onEvent: (event: FileWatchEvent) => void,
		excludes: readonly string[],
		tryDelegation = false,
	): CreatedWorkingTreeWatcher | undefined {
		let watcher: FileWatcher | undefined;
		let started = false;
		const onDidStart = (): void => {
			if (started) return;

			started = true;
			const entry = this.wtWatchers.get(repoPath);
			if (watcher != null && entry?.watcher === watcher) {
				entry.awaitingStartAck = false;
				this.reconcileWorkingTreeLifecycle(entry, entry.reliability, { rescan: entry.delegation == null });
				if (this.trackedPruning && entry.delegation?.initialApplied && !entry.delegation.verified) {
					this.refreshIgnorePruning(entry);
				}
			}
		};

		let reliability: FileWatcherReliability = 'reliable';
		const onDidChangeReliability = (state: FileWatcherReliability): void => {
			if (watcher == null) {
				reliability = state;
				return;
			}

			const entry = this.wtWatchers.get(repoPath);
			if (entry?.watcher === watcher) {
				this.reconcileWorkingTreeLifecycle(entry, state);
			}
		};
		const options: FileWatcherOptions = {
			excludes: excludes,
			onDidStart: onDidStart,
			...(this.poller != null || this.trackedPruning
				? { onDidChangeReliability: onDidChangeReliability }
				: undefined),
		};
		const emit = (event: FileWatchEvent): void => {
			if (watcher == null ? !tryDelegation : this.wtWatchers.get(repoPath)?.watcher === watcher) {
				onEvent(event);
			}
		};
		if (tryDelegation) {
			const delegated = this.provider.createGitIgnoringWatcher?.(repoPath, emit, options);
			if (delegated == null) return undefined;

			watcher = delegated;
			return {
				watcher: watcher,
				reliability: reliability,
				awaitingStartAck: (this.provider.callsOnDidStart === true || this.trackedPruning) && !started,
				delegation: { watcher: delegated, initialApplied: false, refreshing: false, verified: false },
			};
		}

		watcher = this.provider.createWatcher(repoPath, '**', emit, options);
		return {
			watcher: watcher,
			reliability: reliability,
			awaitingStartAck: this.provider.callsOnDidStart === true && !started,
		};
	}

	private replaceWithCoveredWatcher(entry: WorkingTreeWatcherEntry): void {
		const previous = entry.watcher;
		let created: CreatedWorkingTreeWatcher | undefined;
		try {
			created = this.createWorkingTreeWatcher(entry.session.repoPath, entry.onEvent, workingTreeExcludes, true);
			if (created == null) return;
		} catch {
			return;
		}

		entry.watcher = created.watcher;
		entry.delegation = created.delegation;
		entry.awaitingStartAck = created.awaitingStartAck;
		entry.starting = created.awaitingStartAck || created.delegation != null;
		previous?.dispose();
		this.reconcileWorkingTreeLifecycle(entry, created.reliability, { initial: true, rescan: !entry.starting });
		this.refreshIgnorePruning(entry);
	}

	private reconcileWorkingTreeLifecycle(
		entry: WorkingTreeWatcherEntry,
		state: FileWatcherReliability,
		options?: { initial?: boolean; rescan?: boolean },
	): void {
		const unavailable = state === 'unwatchable';
		const availabilityChanged = !options?.initial && unavailable !== (entry.reliability === 'unwatchable');
		const delegation = entry.delegation;
		entry.reliability = state;
		if (unavailable && (delegation == null || !this.trackedPruning)) {
			entry.awaitingStartAck = false;
		}

		if (availabilityChanged && delegation != null) {
			if (unavailable) {
				entry.generation++;
				if (entry.starting) {
					delegation.verified = false;
				}
			} else {
				this.refreshWorkingTreeFilter(entry.session.repoPath, 'recovery');
			}
		}

		const rulesVerified = delegation?.verified !== false;
		const startupReady = entry.starting && !unavailable && !entry.awaitingStartAck && rulesVerified;
		const reconcileAvailability =
			availabilityChanged && (unavailable || (rulesVerified && !(this.trackedPruning && delegation != null)));
		if (startupReady || (availabilityChanged && unavailable && delegation == null)) {
			entry.starting = false;
		}

		this.updateWorkingTreePollTarget(entry);
		if (startupReady || reconcileAvailability || options?.rescan) {
			entry.session.pushWorkingTreeChanges([], true);
		}

		const reliablyLive = !entry.starting && entry.reliability === 'reliable';
		const wentLive = reliablyLive && !entry.reliablyLive;
		entry.reliablyLive = reliablyLive;
		if (wentLive) {
			this._onDidChangeWorkingTree.fire(entry.session.repoPath);
		}

		const record = this.sessionMap.get(entry.session.repoPath);
		if (record != null) {
			this.updateWatchMode(record);
		}
	}

	/** Polls the host's working-tree fingerprint, when it gives one, while the watcher isn't `reliable` */
	private updateWorkingTreePollTarget(entry: WorkingTreeWatcherEntry): void {
		const poller = this.poller;
		const getFingerprint = poller?.options.getWorkingTreeFingerprint;
		if (poller == null) return;

		if (entry.reliability === 'reliable' || (getFingerprint == null && entry.watcher != null)) {
			if (entry.pollTarget != null) {
				poller.delete(entry.pollTarget);
				entry.pollTarget = undefined;
			}
			return;
		}
		if (entry.pollTarget != null) return;

		const repoPath = entry.session.repoPath;
		let last: string | undefined;
		const target: PollTarget = {
			poll: async (): Promise<void> => {
				if (entry.pollTarget !== target) return;

				if (entry.watcher == null) {
					this.placeFallbackWorkingTreeWatcher(entry);
				}
				if (getFingerprint == null || entry.pollTarget !== target) return;

				let fingerprint: string | undefined;
				try {
					fingerprint = await getFingerprint(repoPath);
				} catch {
					return;
				}
				if (fingerprint == null || entry.pollTarget !== target) return;

				const moved = last != null && last !== fingerprint;
				last = fingerprint;
				// A fingerprint says the tree moved, not which files did
				if (moved) {
					entry.session.pushWorkingTreeChanges([], true);
				}
			},
		};
		entry.pollTarget = target;
		poller.add(target);
	}

	private canPruneIgnoredDirectories(): boolean {
		return !this.trackedPruning && this.provider.supportsExcludes === true && this.getIgnoredDirectories != null;
	}

	/**
	 * An event the gitignore post-filter dropped. When its directory is itself ignored, the watcher is watching an
	 * ignored directory it could prune (one created after the last read), so the ignored set is read again. An ignored
	 * file in a watched directory (a root `.env`, `src/debug.log`) triggers nothing.
	 */
	private onIgnoredEvent(entry: WorkingTreeWatcherEntry, filter: GitIgnoreFilter, relativePath: string): void {
		if (entry.refreshTimer != null || entry.rereadQueued) return;

		let ignoredDir: string | undefined;
		for (let slash = relativePath.indexOf('/'); slash !== -1; slash = relativePath.indexOf('/', slash + 1)) {
			const dir = relativePath.slice(0, slash);
			if (entry.unpruned?.has(dir) || entry.unprunable?.has(dir)) return;
			if (filter.isIgnored(`${dir}/`)) {
				ignoredDir = dir;
				break;
			}
		}
		if (ignoredDir == null) return;

		entry.unpruned ??= new Set();
		entry.unpruned.add(ignoredDir);

		if (entry.reading) {
			entry.rereadQueued = true;
			return;
		}

		this.armIgnorePruningRefresh(entry);
	}

	private scheduleIgnorePruningRefresh(
		entry: WorkingTreeWatcherEntry,
		reason: Exclude<GitIgnoreRefreshReason, 'initial'>,
	): void {
		if (entry.filter != null) {
			this.keptIgnoredDirectories.delete(entry.filter);
		}
		if (entry.delegation == null && (entry.ignoreCheck != null || !this.canPruneIgnoredDirectories())) return;

		const delegation = entry.delegation;
		if (delegation != null) {
			if (entry.starting) {
				delegation.verified = false;
			}
			if (
				delegation.pendingRefresh == null ||
				delegation.pendingRefresh === 'worktree' ||
				reason === 'recovery'
			) {
				delegation.pendingRefresh = reason;
			}
		}

		entry.generation++;
		entry.unprunable = undefined;
		clearTimeout(entry.refreshTimer);
		this.armIgnorePruningRefresh(entry);
	}

	private armIgnorePruningRefresh(entry: WorkingTreeWatcherEntry): void {
		entry.refreshTimer = setTimeout(() => {
			entry.refreshTimer = undefined;
			const repoPath = entry.session.repoPath;
			if (this.wtWatchers.get(repoPath) !== entry) return;

			this.refreshIgnorePruning(entry);
		}, ignorePruningRefreshDelayMs);
	}

	private refreshIgnorePruning(entry: WorkingTreeWatcherEntry): void {
		if (this.wtWatchers.get(entry.session.repoPath) !== entry) return;

		const delegation = entry.delegation;
		if (delegation != null) {
			if (this.trackedPruning && delegation.initialApplied && entry.awaitingStartAck) return;

			if (!delegation.refreshing && (!delegation.initialApplied || entry.reliability !== 'unwatchable')) {
				void this.refreshDelegatedIgnores(entry, delegation);
			}
			return;
		}

		if (entry.watcher == null || entry.ignoreCheck != null || !this.canPruneIgnoredDirectories()) {
			return;
		}
		if (entry.reading) {
			entry.rereadQueued = true;
			return;
		}

		void this.refreshIgnoredDirectories(entry);
	}

	private async refreshIgnoredDirectories(entry: WorkingTreeWatcherEntry): Promise<void> {
		const getIgnoredDirectories = this.getIgnoredDirectories;
		if (getIgnoredDirectories == null) return;

		entry.reading = true;
		try {
			const generation = entry.generation;
			const unpruned = entry.unpruned?.size ? [...entry.unpruned] : undefined;

			let directories: readonly string[] | undefined;
			try {
				directories = await getIgnoredDirectories(entry.session.repoPath);
			} catch {
				directories = undefined;
			}

			if (entry.generation === generation) {
				if (directories != null) {
					this.swapWorkingTreeWatcher(entry, directories);
					if (entry.filter != null) {
						this.keptIgnoredDirectories.set(entry.filter, directories);
					}
				}
				if (unpruned != null) {
					this.settleUnprunedDirectories(entry, unpruned, directories);
				}
			}
		} finally {
			entry.reading = false;

			if (entry.rereadQueued) {
				entry.rereadQueued = false;
				if (entry.refreshTimer == null && this.wtWatchers.get(entry.session.repoPath) === entry) {
					this.refreshIgnorePruning(entry);
				}
			}
		}
	}

	private async refreshDelegatedIgnores(
		entry: WorkingTreeWatcherEntry,
		delegation: GitIgnoreDelegation,
	): Promise<void> {
		const repoPath = entry.session.repoPath;
		const generation = entry.generation;
		const initial = !delegation.initialApplied;
		const verifyingStartup = !initial && !delegation.verified;
		const reason = initial ? 'initial' : verifyingStartup ? 'recovery' : (delegation.pendingRefresh ?? 'worktree');
		delegation.refreshing = true;

		try {
			const record = this.sessionMap.get(repoPath);
			const refreshConfig = verifyingStartup || (this.trackedPruning && reason !== 'worktree');
			const reloadAfterRead =
				refreshConfig && (initial || verifyingStartup || !entry.filter?.canInvalidateConfig);
			let inputs: GitIgnoreWatchInputs | undefined;
			try {
				if (record != null) {
					inputs = await this.getGitIgnoreWatchInputs?.(repoPath, record.gitDir, {
						refreshConfig: reloadAfterRead,
					});
				}
			} finally {
				if (refreshConfig && entry.generation === generation && entry.delegation === delegation) {
					await (reloadAfterRead ? entry.filter?.refresh() : entry.filter?.ready());
				}
			}
			if (entry.generation !== generation || entry.delegation !== delegation) return;
			if (
				inputs == null ||
				(this.trackedPruning &&
					(!Array.isArray(inputs.protectedPaths) || !Array.isArray(inputs.configWatchPaths)))
			) {
				this.relinquishIgnoreDelegation(entry);
				return;
			}

			try {
				await delegation.watcher.refreshGitIgnores(reason, inputs);
			} catch {
				if (entry.delegation === delegation && this.wtWatchers.get(repoPath) === entry) {
					this.relinquishIgnoreDelegation(entry);
				}
				return;
			}
			if (entry.delegation !== delegation || this.wtWatchers.get(repoPath) !== entry) return;
			if (initial) {
				delegation.initialApplied = true;
				return;
			}

			await entry.filter?.ready().catch(() => undefined);
			if (entry.generation !== generation || entry.delegation !== delegation) return;

			delegation.verified = true;
			this.reconcileWorkingTreeLifecycle(entry, entry.reliability, {
				rescan: !verifyingStartup && !entry.starting,
			});
		} catch {
			if (
				entry.generation === generation &&
				this.wtWatchers.get(repoPath) === entry &&
				entry.delegation === delegation
			) {
				this.relinquishIgnoreDelegation(entry);
			}
		} finally {
			delegation.refreshing = false;
			if (entry.generation === generation) {
				delegation.pendingRefresh = undefined;
			}
			if (
				entry.delegation === delegation &&
				this.wtWatchers.get(repoPath) === entry &&
				entry.refreshTimer == null &&
				(delegation.pendingRefresh != null || (delegation.initialApplied && !delegation.verified))
			) {
				this.refreshIgnorePruning(entry);
			}
		}
	}

	private relinquishIgnoreDelegation(entry: WorkingTreeWatcherEntry): void {
		const delegation = entry.delegation;
		if (delegation == null) return;

		entry.delegation = undefined;
		entry.watcher = undefined;
		entry.starting = false;
		entry.awaitingStartAck = false;
		entry.generation++;
		clearTimeout(entry.refreshTimer);
		entry.refreshTimer = undefined;
		delegation.watcher.dispose();

		this.placeFallbackWorkingTreeWatcher(entry, true);
	}

	private placeFallbackWorkingTreeWatcher(entry: WorkingTreeWatcherEntry, withdrawing = false): void {
		let created: CreatedWorkingTreeWatcher;
		try {
			created = this.createWorkingTreeWatcher(entry.session.repoPath, entry.onEvent, workingTreeExcludes);
		} catch {
			this.reconcileWorkingTreeLifecycle(entry, 'unwatchable', { initial: true, rescan: withdrawing });
			return;
		}

		entry.watcher = created.watcher;
		entry.awaitingStartAck = created.awaitingStartAck;
		entry.starting = created.awaitingStartAck;
		this.reconcileWorkingTreeLifecycle(entry, created.reliability, {
			initial: true,
			rescan: !entry.starting || created.reliability === 'unwatchable',
		});
		this.refreshIgnorePruning(entry);
	}

	/**
	 * A directory the read left unexcluded is one git won't prune (or the read failed), so it never triggers a read
	 * again until ignore rules change — otherwise each of its events would spawn git.
	 */
	private settleUnprunedDirectories(
		entry: WorkingTreeWatcherEntry,
		unpruned: readonly string[],
		directories: readonly string[] | undefined,
	): void {
		for (const dir of unpruned) {
			entry.unpruned?.delete(dir);
			if (directories?.some(d => d === dir || dir.startsWith(`${d}/`))) continue;

			entry.unprunable ??= new Set();
			entry.unprunable.add(dir);
		}
	}

	private swapWorkingTreeWatcher(entry: WorkingTreeWatcherEntry, directories: readonly string[]): void {
		const previous = entry.ignoredDirectories;
		if (previous.length === directories.length && previous.every(d => directories.includes(d))) return;

		let created: CreatedWorkingTreeWatcher;
		try {
			created = this.createWorkingTreeWatcher(entry.session.repoPath, entry.onEvent, [
				...workingTreeExcludes,
				...directories,
			]);
		} catch {
			return;
		}

		const previousWatcher = entry.watcher;
		entry.watcher = created.watcher;
		entry.awaitingStartAck = created.awaitingStartAck;
		entry.starting = created.awaitingStartAck;
		entry.ignoredDirectories = directories;
		previousWatcher?.dispose();
		this.reconcileWorkingTreeLifecycle(entry, created.reliability, {
			rescan: previous.some(d => !directories.some(n => n === d || d.startsWith(`${n}/`))),
		});
	}

	private refreshWorkingTreeFilter(repoPath: string, reason: 'metadata' | 'recovery' = 'metadata'): void {
		const entry = this.wtWatchers.get(repoPath);
		if (entry == null) return;

		this.invalidateIgnoreCheck(entry);
		if (entry.filter != null) {
			this.reloadIgnoreFilter(entry.filter, entry.delegation != null);
		}
		this.scheduleIgnorePruningRefresh(entry, reason);
	}

	private reloadIgnoreFilter(filter: GitIgnoreFilter, delegatedConfigChange: boolean): void {
		const configChanged = delegatedConfigChange && this.trackedPruning;
		if (configChanged && !filter.canInvalidateConfig) return;

		void filter.refresh({ configChanged: configChanged });
	}

	private disposeSessionRecord(record: SessionRecord): void {
		// The working tree first: with it still up, leaving the group would read as a move back to `'events'` and
		// announce one for a repository that is going away
		this.stopWorkingTreeWatcher(record.session.repoPath);
		this.disconnectFromWatchGroup(record);
		this.updateWatchMode(record);
		record.session.dispose();
	}
}
