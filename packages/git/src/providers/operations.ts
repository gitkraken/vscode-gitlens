import type { GitBranchReference, GitReference } from '../models/reference.js';
import type { GitConflictFile } from '../models/staging.js';
import type { GitRunOptions } from '../run.types.js';

export interface GitOperationResult {
	readonly conflicted: boolean;
	/** Populated when {@link conflicted} is `true`. May be empty if the conflict file list couldn't be read. */
	readonly conflicts?: GitConflictFile[];
}

/**
 * Spawn-layer overrides callers can pass to user-initiated git operations to inject per-call
 * environment variables, an `AbortSignal` for cancellation, a custom `timeout`, a `beforeIndexLockRetry`
 * hook to re-verify state before an index write is retried, or an `indexLockWait` to wait longer for a held
 * `index.lock`. Forwarded
 * verbatim to the underlying `git.run(...)` invocation; cannot override op-owned fields like
 * `cwd`, `configs`, `errors`, or `stdin`.
 *
 * Note: passing `timeout` overrides per-op safety defaults. `merge`, `rebase`, and `revert`
 * intentionally disable the timeout (set it to 0) because those operations can take a long
 * time; a caller-supplied `timeout` will replace that "no timeout" setting, so use with care.
 */
export type GitOperationRunOptions = Pick<
	GitRunOptions,
	'env' | 'cancellation' | 'timeout' | 'beforeIndexLockRetry' | 'indexLockWait'
>;

export interface GitOperationsSubProvider {
	/**
	 * Switches the repository to a branch or ref. Pure branch/ref switching — does not accept
	 * a path. For path-level operations use {@link restore}.
	 */
	checkout(
		repoPath: string,
		ref: string,
		options?: { createBranch?: string | undefined; noTracking?: boolean },
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	cherryPick(
		repoPath: string,
		revs: string[],
		options?: { edit?: boolean; noCommit?: boolean; source?: unknown },
		runOptions?: GitOperationRunOptions,
	): Promise<GitOperationResult>;
	commit(
		repoPath: string,
		message: string,
		options?: {
			all?: boolean;
			allowEmpty?: boolean;
			amend?: boolean;
			author?: string;
			date?: string;
			signoff?: boolean;
			source?: unknown;
		},
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	fetch(
		repoPath: string,
		options?:
			| {
					all?: boolean | undefined;
					branch?: GitBranchReference | undefined;
					prune?: boolean | undefined;
					pull?: boolean | undefined;
					remote?: string | undefined;
					refspecs?: undefined;
					/** Leaves `FETCH_HEAD` for a user's own `git pull` to read (`--no-write-fetch-head`); ignored on git older than 2.29 */
					preserveFetchHead?: boolean | undefined;
			  }
			| {
					all?: undefined;
					branch?: undefined;
					prune?: boolean | undefined;
					pull?: undefined;
					remote: string;
					/** Passed verbatim after `remote`; never adds `-u`, so git keeps refusing to write into a checked-out branch. */
					refspecs: readonly string[];
					/** Leaves `FETCH_HEAD` for a user's own `git pull` to read (`--no-write-fetch-head`); ignored on git older than 2.29 */
					preserveFetchHead?: boolean | undefined;
			  },
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	merge(
		repoPath: string,
		ref: string,
		options?: { fastForward?: boolean | 'only'; noCommit?: boolean; squash?: boolean; source?: unknown },
		runOptions?: GitOperationRunOptions,
	): Promise<GitOperationResult>;
	pull(
		repoPath: string,
		options?: {
			branch?: GitBranchReference | undefined;
			/**
			 * `'only'` requires a fast-forward (`--ff-only`) and refuses rather than merging or rebasing — a
			 * `branch` checked out nowhere is then fast-forwarded by fetching `<upstream>:<branch>`. Spelled as
			 * `merge`'s option; `--ff`/`--no-ff` are left out because a pull configured to rebase ignores them.
			 */
			fastForward?: 'only' | undefined;
			rebase?: boolean | undefined;
			tags?: boolean | undefined;
			source?: unknown;
		},
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	push(
		repoPath: string,
		options?: {
			reference?: GitReference | undefined;
			force?: boolean | undefined;
			publish?: { remote: string };
		},
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	rebase(
		repoPath: string,
		upstream: string,
		options?: {
			autoStash?: boolean;
			branch?: string;
			/** Command set as `sequence.editor` — edits the interactive rebase todo list. */
			editor?: string;
			interactive?: boolean;
			/**
			 * Set when the `editor` is a script that rewrites the todo by command word + SHA (e.g. the
			 * Commit Graph's headless squash/drop/reword) rather than a human. Forces git to emit a plain,
			 * natural-order todo by disabling `rebase.autosquash` (which would reorder commits and rewrite
			 * `pick`→`fixup` for `fixup!`/`squash!` commits) and `rebase.abbreviateCommands` (which would
			 * emit `p` instead of `pick`). Both honor the user's git config otherwise.
			 */
			programmaticEditor?: boolean;
			/**
			 * Tri-state autosquash control. `true` passes `--autosquash`, folding every pending
			 * `fixup!`/`squash!` commit into its target and reordering the todo accordingly; `false` passes
			 * `--no-autosquash`, explicitly overriding a `rebase.autosquash=true` git config (omitting the
			 * flag would let the config fold anyway); `undefined` passes neither, deferring to git config.
			 * `true` is mutually exclusive with {@link programmaticEditor}, which forces
			 * `rebase.autosquash=false` so its script-based editor sees a plain, natural-order todo —
			 * combining them is a programmer error; the CLI provider throws rather than silently dropping one.
			 */
			autosquash?: boolean;
			/**
			 * Command git uses to edit per-commit messages (the combined message a `squash` produces, or a
			 * `reword`). Applied as `GIT_EDITOR` — which git's interactive-rebase `reword`/`squash` step honors,
			 * unlike `core.editor` — with `core.editor` also set as a fallback. When omitted, git falls back to
			 * the user's configured editor.
			 */
			messageEditor?: string;
			onto?: string;
			/** `true` → `--update-refs`, `false` → `--no-update-refs`, omitted → git config (`rebase.updateRefs`) decides. */
			updateRefs?: boolean;
			source?: unknown;
		},
		runOptions?: GitOperationRunOptions,
	): Promise<GitOperationResult>;
	reset(
		repoPath: string,
		rev: string,
		options?: { mode?: 'hard' | 'keep' | 'merge' | 'mixed' | 'soft' },
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	/**
	 * Restores the working-tree copy of one or more paths. Single path or array; arrays are
	 * chunked under the CLI length limit and dispatched as one git invocation per chunk
	 * (typically one for normal-sized batches).
	 *
	 * Source selection — `options` is mutually exclusive (`side` wins if both are supplied):
	 *
	 * - **No options** (`git checkout -- <paths>`): copies the index to the working tree, leaving
	 *   the index untouched. Use to drop unstaged changes (mixed-file partial discard preserves
	 *   the staged portion this way).
	 * - **`{ ref }`** (`git checkout <ref> -- <paths>`): resets BOTH the index and the working
	 *   tree of the path(s) to `<ref>`. Use to fully revert files to HEAD, a specific commit, etc.
	 * - **`{ side }`** (`git checkout --ours|--theirs -- <paths>`): conflict-resolution
	 *   shortcut, valid only during a paused merge/rebase/cherry-pick. Leaves files unstaged.
	 */
	restore(
		repoPath: string,
		path: string | string[],
		options?: { ref?: string; side?: 'ours' | 'theirs' },
		runOptions?: GitOperationRunOptions,
	): Promise<void>;
	revert(
		repoPath: string,
		refs: string[],
		options?: { editMessage?: boolean; mainline?: number; source?: unknown },
		runOptions?: GitOperationRunOptions,
	): Promise<GitOperationResult>;
	/**
	 * Refreshes, in the background, the index of the checkout at `repoPath` once the clock has moved past the second it
	 * was written in, so that git trusts the timestamps of the files written alongside it. A write that rewrites many
	 * files (a clone, a worktree add, a branch switch, a fast-forward) leaves them all "racily clean", and every later
	 * status or diff re-hashes them until something rewrites the index, which core's own status reads (run with
	 * `GIT_OPTIONAL_LOCKS=0`) never do.
	 *
	 * With the git-cli provider's `refreshIndexAfterWrites` on, core's own `checkout`, `restore`, `merge`, `pull`,
	 * `reset`, `cherryPick`, `revert` and `rebase`, stash apply, pop and push, abort and continue of a paused operation,
	 * and worktree and clone writes do this themselves, including one that stops on conflicts, so only a host that
	 * rewrote the checkout through a raw git command needs to call it; it runs whether or not that option is on. Calls
	 * share one queue per checkout: one made while a refresh is waiting joins it, and one made while its status runs
	 * causes one more after it. Never throws.
	 */
	scheduleIndexRefresh?(repoPath: string): void;
}
