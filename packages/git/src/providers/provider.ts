import type { Event } from '@gitlens/utils/event.js';
import type { Uri } from '@gitlens/utils/uri.js';
import type { CachedGitTypes, MergeTargetsChangeEvent } from '../cache.js';
import type { GitDir, RepositoryChange } from '../models/repository.js';
import type { GitCommandPriority } from '../run.types.js';
import type { GitIgnoreFilter } from '../watching/gitIgnoreFilter.js';
import type { GitIgnoreWatchInputs } from '../watching/provider.js';
import type { GitBlameSubProvider } from './blame.js';
import type { GitBranchesSubProvider } from './branches.js';
import type { GitCommitsSubProvider } from './commits.js';
import type { GitConfigSubProvider } from './config.js';
import type { GitContributorsSubProvider } from './contributors.js';
import type { GitDiffSubProvider } from './diff.js';
import type { GitGraphSubProvider } from './graph.js';
import type { GitMaintenanceSubProvider } from './maintenance.js';
import type { GitOperationRunOptions, GitOperationsSubProvider } from './operations.js';
import type { GitPatchSubProvider } from './patch.js';
import type { GitPausedOperationsSubProvider } from './pausedOperations.js';
import type { GitRefsSubProvider } from './refs.js';
import type { GitRemotesSubProvider } from './remotes.js';
import type { GitRevisionSubProvider } from './revision.js';
import type { GitStagingSubProvider } from './staging.js';
import type { GitStashSubProvider } from './stash.js';
import type { GitStatusSubProvider } from './status.js';
import type { GitTagsSubProvider } from './tags.js';
import type { GitProviderDescriptor } from './types.js';
import type { GitWorktreesSubProvider } from './worktrees.js';

export type { GitProviderDescriptor } from './types.js';

/** One path a provider announced its own write for, with the changes it announced there */
export interface AnnouncedRepositoryChanges {
	readonly repoPath: string;
	readonly changes: readonly RepositoryChange[];
	/** Full ref names the write moved, when it knows them — see `GitServiceHooks.repository.onChanged` */
	readonly refs?: readonly string[];
	/**
	 * The write's `config` change touched only the `branch.<name>` sections of the local branches in {@link refs} —
	 * see `GitServiceHooks.repository.onChanged`
	 */
	readonly configConfinedToRefs?: boolean;
	/**
	 * With `worktreeHead` among {@link changes}, the admin ids (the `<id>` of `.git/worktrees/<id>`) of the linked
	 * worktrees whose HEAD the write rewrote, or whose admin entry it added or removed; none for a write that moved only
	 * the main checkout's HEAD. A watcher's report of a linked worktree it doesn't name is taken for an outside move.
	 * Absent, the write may have moved any linked worktree's HEAD.
	 */
	readonly movedWorktrees?: readonly string[];
}

/**
 * Common interface for all git providers (CLI, GitHub, etc.).
 * Consumers can register multiple providers and route operations transparently.
 *
 * Core sub-providers are required; CLI-only sub-providers are optional.
 */
export interface GitProvider {
	readonly descriptor: GitProviderDescriptor;

	getAbsoluteUri(pathOrUri: string | Uri, base: string | Uri): Uri;
	getRelativePath(pathOrUri: string | Uri, base: string | Uri): string;

	clone?(
		url: string,
		parentPath: string,
		options?: {
			/** Used exactly, with no collision probing or auto-numbering; git itself refuses a non-empty target. */
			folderName?: string;
		},
		/** Spread into the run (`env`, `cancellation`, `timeout`) — the caller decides the timeout for a large clone. */
		runOptions?: GitOperationRunOptions,
	): Promise<string | undefined>;
	excludeIgnoredUris?(repoPath: string, uris: Uri[]): Promise<Uri[]>;
	getIgnoreFilter?(repoPath: string, gitDirPath: string): GitIgnoreFilter;
	getGitIgnoreWatchInputs?(
		repoPath: string,
		gitDir: GitDir,
		options?: { refreshConfig?: boolean },
	): Promise<GitIgnoreWatchInputs | undefined>;
	/**
	 * The directories in the working tree that an ignore rule matches, as repo-relative `/`-separated paths — each
	 * to be pruned from a file watcher along with its subtree. Nested entries are collapsed into their outermost
	 * ancestor, and literal paths containing glob metacharacters are dropped (a watcher can't express them safely).
	 */
	getIgnoredDirectories?(repoPath: string, cancellation?: AbortSignal): Promise<string[]>;
	/**
	 * The working tree's ignored entries as repo-relative `/`-separated paths, the way `git status --ignored` lists
	 * them: an ignored file is one entry, and a directory whose entire contents are ignored is one entry with a
	 * trailing `/` (its contents aren't listed). Empty directories and `.git/` aren't listed. Sorted, and not capped —
	 * the caller limits what it shows. Unlike `getIgnoredDirectories` this is a listing, not a watcher-pruning set, so
	 * nothing is dropped or re-confirmed against the rules. `options.paths` limits the listing to those repo-relative
	 * folders (or files), matched literally rather than as globs, so only they are walked — an empty array answers
	 * empty without running git, and omitting it lists the whole working tree. A scope that is itself ignored, or lies
	 * inside an ignored folder, is answered as one entry in the caller's scope (`dir/` for a folder, the path for a
	 * file), never an ancestor outside it. `options.priority` (e.g.
	 * `'interactive'`) is for a caller waiting on the answer.
	 */
	getIgnoredEntries?(
		repoPath: string,
		options?: { paths?: readonly string[]; priority?: GitCommandPriority },
		cancellation?: AbortSignal,
	): Promise<string[]>;
	/**
	 * An exact check of which of `paths` (repo-relative) git's ignore rules match — the subset that is ignored, as
	 * given. A tracked file isn't reported as ignored, even when a rule matches it. This is git's answer, where the
	 * in-memory `GitIgnoreFilter` errs toward not-ignored. Each path is checked as that exact file, never as pathspec
	 * magic (a file named `:secret` is not `secret`), and comes back in the caller's spelling. A path git can't answer
	 * (inside a submodule, beyond a symlink, outside the repository, or empty) isn't ignored, and doesn't cost the
	 * others their answer; it rejects only when git fails for any other reason. Pass `options.priority` (e.g.
	 * `'interactive'` when opening a file) for a caller waiting on the answer.
	 */
	getIgnoredPaths?(
		repoPath: string,
		paths: readonly string[],
		options?: { priority?: GitCommandPriority },
		cancellation?: AbortSignal,
	): Promise<Set<string>>;
	getIgnoredUrisFilter?(repoPath: string): Promise<(uri: Uri) => boolean>;
	getLastFetchedTimestamp?(repoPath: string): Promise<number | undefined>;
	/**
	 * Fires when a write changed a branch's merge-relevant `.git/gk/config` keys — not for activity timestamps. The
	 * provider's own key store fires it once, naming the branch, as the write completes; its section remove and
	 * rename don't, nor do its internal saves while answering a read (only another process's watcher reports those).
	 * See `Cache.onDidChangeMergeTargets`.
	 */
	readonly onDidChangeMergeTargets?: Event<MergeTargetsChangeEvent>;
	/**
	 * The repository's common path, as it appears in {@link onDidChangeMergeTargets} events; `undefined` when the
	 * provider can't tell, because `repoPath` was never registered with it
	 */
	getCommonPath?(repoPath: string): string | undefined;
	/**
	 * Has the host register `repoPath` before it is first read, when the host asked to be (see
	 * `Cache.setRepoPathRegistrar`): `undefined` when the read can go ahead at once (nothing to register, already
	 * registered, or declined), or a promise, never rejecting, to read after. `GitService`'s per-repository
	 * sub-providers ask it before each call, and wait on it for each method that answers only a promise.
	 */
	ensureRegistered?(repoPath: string): Promise<void> | undefined;
	/**
	 * The absolute, normalized folders under `repoPath`'s common git dir whose worktrees core acts as if didn't exist:
	 * they are left out of worktree lists, and their add, remove, lock, unlock or move run through `notify: 'infer'`,
	 * and the watcher's reports of their admin entries, raise no `worktrees` change (the typed worktree writes still
	 * announce one). A host registers them, relative to the common git dir, for a tool's throwaway worktrees, which no
	 * host shows (sync-tools' `sync-tools-worktrees`, for one). Each comes both as the common git dir is spelled and as
	 * it resolves through symlinks, since git and such tools write resolved paths. `[]` when none is registered; rejects
	 * when they can't be read, or not in time.
	 */
	getIgnoredWorktreeRoots?(repoPath: string): Promise<readonly string[]>;
	/**
	 * The folders of {@link getIgnoredWorktreeRoots}, relative to `repoPath`'s common git dir, as the host registered
	 * them less any that isn't a literal path strictly inside it (see `sanitizeIgnoredWorktreeFolders`), read without
	 * touching the disk: the watcher leaves them unwatched, unless one shares a directory the `.git` watch reads. `[]`
	 * when none is registered.
	 */
	getIgnoredWorktreeFolders?(repoPath: string): readonly string[];
	/**
	 * Fires as the provider announces one of its own writes to the host (`hooks.repository.onChanged`), once for each
	 * path it announces it for, sibling worktrees included — after the write finished and its caches were evicted.
	 * `GitService` forwards it to its watch service, so the write's own file events aren't announced a second time.
	 */
	readonly onDidAnnounceChanges?: Event<AnnouncedRepositoryChanges>;
	/** Creates a new repository at `path` (`git init`), creating `path` itself if it doesn't yet exist. */
	init?(path: string, options?: { defaultBranch?: string; bare?: boolean }): Promise<void>;
	/**
	 * Notifies the provider that `repoPath` was mutated outside of a typed sub-provider method — e.g. a
	 * consumer that ran a command through the raw `git.run`/`provider.git.run` escape hatch. Fires the same
	 * `cache.onReset`/`repository.onChanged` hooks a typed mutator would, so, exactly as after a typed write,
	 * the provider clears its own caches for `repoPath` and the repository's pending commands before the
	 * host's handlers run.
	 *
	 * What is reset: `options.cache` when given (`'all'` for everything, `[]` for nothing); otherwise the
	 * cache types `changes` map to, the same mapping a file watcher's changes get. An empty `changes`, or one
	 * naming `'unknown'` or `'closed'`, resets everything. Changes that map to no cache type (e.g.
	 * `'starred'`) reset nothing and fire no `onReset`; `onChanged` always fires.
	 */
	notifyChanged?(
		repoPath: string,
		changes: readonly RepositoryChange[],
		options?: { cache?: readonly CachedGitTypes[] | 'all' },
	): void;

	readonly branches: GitBranchesSubProvider;
	readonly commits: GitCommitsSubProvider;
	readonly config: GitConfigSubProvider;
	readonly contributors: GitContributorsSubProvider;
	readonly diff: GitDiffSubProvider;
	readonly graph: GitGraphSubProvider;
	readonly refs: GitRefsSubProvider;
	readonly remotes: GitRemotesSubProvider;
	readonly revision: GitRevisionSubProvider;
	readonly status: GitStatusSubProvider;
	readonly tags: GitTagsSubProvider;

	readonly blame?: GitBlameSubProvider;
	readonly maintenance?: GitMaintenanceSubProvider;
	readonly ops?: GitOperationsSubProvider;
	readonly patch?: GitPatchSubProvider;
	readonly pausedOps?: GitPausedOperationsSubProvider;
	readonly staging?: GitStagingSubProvider;
	readonly stash?: GitStashSubProvider;
	readonly worktrees?: GitWorktreesSubProvider;
}
