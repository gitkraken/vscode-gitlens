import type { UnifiedDisposable } from '@gitlens/utils/disposable.js';

/**
 * Event from a filesystem watcher.
 *
 * A reported directory path stands for everything beneath it: a watcher can miss the files of a just-created
 * directory (it only sees the directory after its create event), but never the directory itself.
 */
export interface FileWatchEvent {
	/** Absolute path of the changed file or directory; for `overflow`, the watcher's `basePath` or a subtree of it */
	readonly path: string;
	/**
	 * `overflow`: events under `path` (the watcher's `basePath`, or a subtree of it) were dropped, so core rescans
	 * rather than trusting what it was told. Providers that can't lose events never emit it.
	 */
	readonly reason: 'create' | 'change' | 'delete' | 'overflow';
}

/** Opaque token representing a filesystem watcher */
export interface FileWatcher extends UnifiedDisposable {}

/** An initial eligibility check or an observed reason the watch's Git ignore inputs may have changed. */
export type GitIgnoreRefreshReason = 'initial' | 'worktree' | 'metadata' | 'recovery';

/** Effective rule sources and directory coverage for this checkout, resolved in Core's Git execution context. */
export interface GitIgnoreWatchInputs {
	readonly infoExcludePath: string;
	readonly excludesFilePath: string | null;
	/**
	 * Absolute system, global, shared repository, and checkout `config.worktree` Git config candidates, including missing
	 * files.
	 */
	readonly configWatchPaths?: readonly string[];
	readonly ignoreCase: boolean;
	/** Checkout-relative directories, with `/` separators and no trailing slash. Fixed exclusions take precedence. */
	readonly protectedDirectories: readonly string[];
	/** Literal, slash-separated indexed entries matched by Git ignores, relative to this checkout. Absent for legacy inputs. */
	readonly protectedPaths?: readonly string[];
}

/** A working-tree watch with provider-managed Git ignore pruning. */
export interface GitIgnoringFileWatcher extends FileWatcher {
	/**
	 * Resolves once the watch reflects the current effective rules and tracked paths, including newly visible
	 * subtrees. Core calls this first with `initial` to establish coverage, then with `recovery` to apply sources
	 * read under that coverage before confirming readiness. Later calls follow observed changes or possible loss
	 * of events. A metadata or recovery request can include changes to working-tree rules.
	 * Reject to give up delegation. Initial readiness still uses `onDidStart`.
	 */
	refreshGitIgnores(reason: GitIgnoreRefreshReason, inputs: GitIgnoreWatchInputs): Promise<void>;
}

/**
 * How much of what changes under a watcher's `basePath` it reports:
 * - `reliable`: everything (the state of a watcher that never reports one);
 * - `unreliable`: what changes on this machine, but maybe not another's edits (a network volume), so core polls
 *   beside it;
 * - `unwatchable`: nothing (a filesystem without change notifications, or a watch that went down), so core polls
 *   instead.
 */
export type FileWatcherReliability = 'reliable' | 'unreliable' | 'unwatchable';

export interface FileWatcherOptions {
	/**
	 * Paths to leave unwatched, including anything beneath a matching directory. Entries are `/`-separated and relative to
	 * `basePath`: a glob when it contains glob syntax (`build-*`), otherwise a literal path (`dist`,
	 * `packages/app/out`) — core never emits a literal containing glob metacharacters. A provider that can prune
	 * natively should (no OS watch, no events); one that can't may ignore this, since core filters events itself.
	 * (Map each entry to your backend's syntax — e.g. picomatch-based watchers need both `X` and `X/**`.)
	 */
	readonly excludes?: readonly string[];
	/**
	 * Reports this watcher's {@link FileWatcherReliability} whenever it changes; passed for polling and for working-tree and metadata watches
	 * with tracked pruning support. May be called synchronously inside `createWatcher`, and again later
	 * (a watch going down, or coming back). Each watcher reports its own state, so one created on a path that is
	 * already down reports `unwatchable` itself. Going from `unwatchable` to anything else makes core rescan.
	 */
	readonly onDidChangeReliability?: (state: FileWatcherReliability) => void;
	/**
	 * Called once, when a watch the provider places asynchronously goes live: whatever changed under `basePath` between
	 * `createWatcher` and then went unseen, so core rescans. A provider whose watch is live when `createWatcher` returns
	 * needn't call it, unless it declares `callsOnDidStart`: then it calls it inside `createWatcher`, which costs no
	 * rescan. Also passed to metadata watches for providers declaring supportsTrackedGitIgnorePaths.
	 */
	readonly onDidStart?: () => void;
}

/**
 * Factory for creating filesystem watchers. The library calls this
 * with a base path + glob pattern (plus, optionally, paths to prune);
 * the caller creates platform-specific watchers (e.g., VS Code's
 * `workspace.createFileSystemWatcher`, or a native watcher such as `@parcel/watcher`).
 *
 * This is the only pluggable concern in the watching system.
 * Core owns event interpretation, fixed exclusions and debouncing, and can
 * delegate working-tree Git ignore pruning to a provider.
 */
export interface FileWatchingProvider {
	createWatcher(
		basePath: string,
		pattern: string,
		onEvent: (event: FileWatchEvent) => void,
		options?: FileWatcherOptions,
	): FileWatcher;
	/**
	 * Accept Git ignore pruning for this checkout, or return undefined to use `createWatcher` with Core-managed
	 * pruning. Called only for a recursive working-tree watch. Honor the same fixed excludes, startup and
	 * reliability callbacks, and deliver changes to effective `.gitignore` files even when their own rules match them.
	 * Start the native watch on the initial refresh, once Core supplies its effective sources. Keep directory
	 * and rename reports for protected directories. Decline or reject the refresh if backend rule or entry-kind
	 * semantics would hide paths Core would report. Report overflow if changes may have been lost during operation.
	 */
	createGitIgnoringWatcher?(
		basePath: string,
		onEvent: (event: FileWatchEvent) => void,
		options: FileWatcherOptions,
	): GitIgnoringFileWatcher | undefined;
	/**
	 * True when `createWatcher` prunes `options.excludes` natively. Core only spends git reads on the git-ignored
	 * set for a provider that can use it.
	 */
	readonly supportsExcludes?: boolean;
	/**
	 * Preserves events for protectedPaths and their ancestors (including renames), subject to fixed exclusions.
	 * Honor ignoreCase and literal path characters. Acknowledge each metadata and delegated watch via onDidStart
	 * once live, and report each watch’s reliability changes even without polling. Observe configWatchPaths and the
	 * effective excludesFilePath across creation, removal and atomic replacement before acknowledging a refresh.
	 * Report external source changes via overflow so Core can refresh both rules and tracked paths. Reject a
	 * refresh when coverage is incomplete. Report discovered nested `.gitignore` files, including those in moved
	 * or imported directories and those discovered lazily, or signal overflow. New rules may already have pruned
	 * events before discovery. Core reconciles the checkout after refreshing its protections.
	 */
	readonly supportsTrackedGitIgnorePaths?: boolean;
	/**
	 * True when the provider calls `options.onDidStart` for every working-tree watch once it goes live (unless the watch
	 * reports `unwatchable` first). Core then leaves to that rescan what it would otherwise read at once (a newly
	 * subscribed worktree summary's dirty flag); without it, core can't tell a watch still starting from one that was
	 * live on return, since such a provider never calls `onDidStart`.
	 */
	readonly callsOnDidStart?: boolean;
}
