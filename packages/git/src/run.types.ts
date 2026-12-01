import type { CancellationReason } from '@gitlens/utils/cancellation.js';
import type { CacheController } from '@gitlens/utils/promiseCache.js';
import type { GitWarningKey } from './errors.js';
import type { GitHealthSlownessCategory } from './gitHealth.js';
import type { RepositoryChange } from './models/repository.js';

export type GitErrorHandling = 'throw' | 'ignore';

/**
 * Why a run was cancelled. Exact, read from how the process ended: a caller abort, the run's own `timeout`, or a
 * SIGTERM from outside (`unknown`).
 */
export type GitRunCancellation = CancellationReason;

/**
 * Why a run produced no answer. Every value is structurally distinguishable, so these are safe to branch on.
 *
 * There is deliberately no `untrusted` member: an untrusted workspace is refused before the command is ever
 * attempted, so it REJECTS with `WorkspaceUntrustedError` rather than resolving a result.
 */
export type GitRunFailure =
	/** Terminated by a signal other than SIGTERM. Any `stdout` is partial. */
	| 'signal'
	/** No process ever ran — queue rejection, spawn failure (e.g. ENOENT). */
	| 'unstarted';

/**
 * How a run ended — the answer to "can I trust `stdout`?", which `exitCode` alone cannot give.
 *
 * A non-zero exit is NOT a failure: `diff --quiet` exits 1 for "differences found", `merge-base
 * --is-ancestor` for "no". Those are answers, and they're `exited`. What callers must not do is read the
 * empty `stdout` of a `warned`/`cancelled`/`failed` run as a real result — which is what a bare
 * `exitCode === 0` check does, since several failure paths report zero.
 */
export type GitRunCompletion =
	/** Ran to completion. Interpreting `code` is the caller's business; `stdout` is trustworthy. */
	| { readonly status: 'exited'; readonly code: number }
	/**
	 * Exited non-zero, but stderr matched a known-benign pattern, so the error was swallowed and `stdout`
	 * is empty. Whether that empty is a real ANSWER (`noCommits` on a fresh repo) or a failure
	 * (`notARepository`) depends on `warning` — it is never safe to read as a plain empty result.
	 *
	 * `warning` is `undefined` for a swallow that matched no table entry; treat that like any warning you
	 * haven't explicitly whitelisted, i.e. not an answer. The process did exit, so `exitCode` is present
	 * whenever git reported a numeric one.
	 */
	| { readonly status: 'warned'; readonly warning: GitWarningKey | undefined; readonly error: Error }
	| { readonly status: 'cancelled'; readonly reason: GitRunCancellation; readonly error: Error }
	| { readonly status: 'failed'; readonly reason: GitRunFailure; readonly error: Error };

export type GitResult<T extends string | Buffer | unknown = string> = {
	/**
	 * The process's exit code. ABSENT when no process exited — see {@link completion}. Deliberately optional:
	 * defaulting to `0` made a failed run indistinguishable from a clean success.
	 */
	readonly exitCode?: number;
	readonly stdout: T;
	readonly stderr?: T;

	readonly completion: GitRunCompletion;
};

/**
 * Cache store interface for git command output caching.
 * Stores full GitResult to preserve exitCode/stderr.
 */
export interface GitResultCache {
	getOrCreate(
		repoPath: string,
		key: string,
		// `signal` is the aggregate cancellation — it fires only when every current caller has aborted.
		// Bind shared work to it (not any single caller's signal) so one caller's abort can't reject riders.
		factory: (cacheable: CacheController, signal?: AbortSignal) => Promise<GitResult<unknown>>,
		options?: { createTTL?: number; accessTTL?: number; cancellation?: AbortSignal },
	): Promise<GitResult<unknown>>;
	delete(repoPath: string, key: string): void;
}

/**
 * Priority levels for git commands.
 * - `interactive`: User-initiated operations (blame, hover) - highest priority
 * - `normal`: Standard operations (status, config) - default priority
 * - `background`: Expensive operations (graph rendering, full history walks) - can be throttled
 */
export type GitCommandPriority = 'interactive' | 'normal' | 'background';

export interface GitRunOptions {
	cancellation?: AbortSignal;
	configs?: readonly string[];
	readonly correlationKey?: string;
	errors?: GitErrorHandling;
	/**
	 * Called before core retries a write that found `index.lock` held by another process — after the wait, right
	 * before the next attempt. The index may have changed while the other process held the lock, so this lets the
	 * caller re-check what the retry will act on (e.g. the staged set a `commit` records). Rejecting gives up: the
	 * rejection reaches the caller as thrown — from `run` and from every typed write that takes run options — in every
	 * `errors` mode. Reject with an `Error` (an object), as only an object can be told apart from git's own failure.
	 * Throwing `lockError` back opts out of the retry, leaving the lock failure as the result.
	 *
	 * It runs while this checkout's index writes are held in order, so it must not write the index through core
	 * (it would wait on itself). A run given this hook is never shared with an identical concurrent run. Only the
	 * index-lock retry calls it, not the config-lock retry.
	 */
	beforeIndexLockRetry?: (lockError: Error) => void | Promise<void>;
	/**
	 * How long a write that finds `index.lock` held by another process keeps retrying before it fails. Left unset, it
	 * gives up after about 0.7s; `'extended'` waits about 3s, for a write the user started and is waiting on. A run is
	 * only shared with an identical concurrent run asking for the same wait.
	 */
	indexLockWait?: 'extended';
	/**
	 * Non-zero exit codes that are answers rather than failures (e.g. `1` from `diff --quiet`, "has differences");
	 * a listed code resolves as `exited` with that `exitCode` in every `errors` mode.
	 */
	expectedExitCodes?: readonly number[];
	/**
	 * Called once, when the git process starts: after any wait in core's queue, and not again for a lock retry. A call
	 * that joins an identical run already in flight is told when that run starts, or at once if it already has. Not
	 * called for a run that never starts (cancelled while queued), nor for one `caching` answers, even from a run
	 * still in flight.
	 */
	onSpawn?: () => void;
	/** Priority level for queue ordering. If not specified, will be inferred from the command type. */
	priority?: GitCommandPriority;
	/** Specifies that this command should always be executed locally if possible (for live share sessions) */
	runLocally?: boolean;
	/**
	 * Marks a command GitLens issues as its OWN maintenance work (the Git Health auto pass, the
	 * commit-graph write, an explicit "Run Maintenance Now"). Such commands are legitimately slow by
	 * design, so they are excluded from the `onSlowCommand` health signal — otherwise our own
	 * optimization work becomes the evidence that recommends more of it. Matching on the git
	 * subcommand can't express this: the same `update-index`/`status` also serve real user work.
	 */
	selfMaintenance?: boolean;

	/**
	 * Files this command's `onSlowCommand` health sample under this operation family instead of the one
	 * inferred from its git subcommand. A paged `log` carrying per-commit file details is slow because
	 * `--numstat` diffs every changed blob, not because history is slow — only the caller knows which.
	 */
	slownessCategory?: GitHealthSlownessCategory;

	/**
	 * If provided, cache the command's result (stdout, stderr, exitCode) in this store via an auto-generated cache key
	 * Only use for commands with stable output (e.g., `git remote -v`)
	 */
	caching?: {
		cache: GitResultCache;
		/** The common repository path for worktree-shared caching. If not provided, defaults to cwd. */
		commonPath?: string;
		options?: { createTTL?: number; accessTTL?: number };
		/**
		 * Drops this command's cached result first, so the run neither returns the stale value nor joins
		 * an in-flight run of it, and stores the fresh result for later unforced reads.
		 */
		force?: boolean;
	};

	/**
	 * Opt-in: after the run settles (success, failure, or cancellation), announce a change to the provider
	 * for this run's repository, the same way a typed sub-provider mutator does. `'infer'` classifies the
	 * command's argv (a `-C <path>` re-scopes which repository); a read-only or object-store-only command
	 * then announces nothing. An explicit array announces exactly those {@link RepositoryChange} kinds,
	 * regardless of what the argv looks like. Left unset, nothing is classified or announced — zero cost
	 * for every existing caller. The change is announced for `cwd`, or the `-C` target, as given: run from the
	 * repository root, since that's the path core's caches are keyed by. A `-C`-scoped verb whose effect every
	 * worktree shares (`branch`, `fetch`, …) is announced for the caller's `cwd` too, resetting once per repository.
	 * `'infer'` names the refs the argv proves it moved, and for a verb that moves only HEAD's branch (a commit, a
	 * reset) reads HEAD before and after the run: on one branch both times it names that branch, detached both times
	 * it announces no branch move.
	 *
	 * The announcement resets only the caches the announced kinds can have made stale, the same ones a file
	 * watcher's change of those kinds clears, and drops the repository's pending git runs. A write `'infer'`
	 * can't classify announces `[]`, which resets everything, as does `['unknown']`.
	 */
	notify?: 'infer' | readonly RepositoryChange[];

	// Below options comes from RunOptions<BufferEncoding | 'buffer' | string>
	cwd?: string;
	readonly env?: Record<string, string | undefined>;
	readonly encoding?: BufferEncoding | 'buffer' | string;
	/** The most bytes each of stdout and stderr may produce, else the run is killed and rejects; unlimited if absent */
	readonly maxBuffer?: number;
	readonly stdin?: string | Buffer;
	readonly stdinEncoding?: string;
	// Set to 0 to disable
	readonly timeout?: number;
}

/**
 * Untyped escape hatch for raw `git <args>` invocation, returned by
 * `GlGitProvider.createUnsafeGit`.
 *
 * "Unsafe" here means **bypasses the typed safety net** the rest of GitLens relies on
 * — sub-provider cancellation/caching/decorator behaviors and signing-awareness do
 * not apply when commands are issued through this object. It does NOT imply command
 * injection risk; the caller still controls the args.
 *
 * Hand instances to libraries that need to issue arbitrary git commands
 * (`@gitkraken/compose-tools`, `@gitkraken/shared-tools` undo). Inside GitLens
 * itself, prefer the typed sub-providers on `RepositoryService` (`branches`,
 * `commits`, `diff`, `staging`, `stash`, `status`, …). Holding an `UnsafeGit`
 * just to call `run(...)` for an ad-hoc command is almost always wrong — the
 * abstraction exists so it can be handed off, not used directly.
 */
export interface UnsafeGit {
	run(args: readonly string[], options?: GitRunOptions): Promise<GitResult>;
}

export interface GitSpawnOptions {
	cancellation?: AbortSignal;
	configs?: readonly string[];

	/**
	 * Files this command's `onSlowCommand` health sample under this operation family instead of the one
	 * inferred from its git subcommand. A paged `log` carrying per-commit file details is slow because
	 * `--numstat` diffs every changed blob, not because history is slow — only the caller knows which.
	 */
	slownessCategory?: GitHealthSlownessCategory;

	// Below options comes from SpawnOptions
	cwd?: string;
	readonly env?: Record<string, string | undefined>;
	readonly encoding?: BufferEncoding | 'buffer' | string;
	readonly stdin?: string | Buffer;
	readonly stdinEncoding?: string;
	// Set to 0 to disable
	readonly timeout?: number;
}
