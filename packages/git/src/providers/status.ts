import type { Uri } from '@gitlens/utils/uri.js';
import type { GitFile } from '../models/file.js';
import type { GitConflictFile } from '../models/staging.js';
import type { GitStatus } from '../models/status.js';
import type { GitStatusFile } from '../models/statusFile.js';
import type { GitCommandPriority } from '../run.types.js';

export interface GitWorkingChangesState {
	staged: boolean;
	unstaged: boolean;
	untracked: boolean;
}

export interface GitStatusSubProvider {
	/** Rejects when git fails; resolves `undefined` only for an undefined `repoPath` */
	getStatus(
		repoPath: string | undefined,
		options?: {
			priority?: GitCommandPriority;
			force?: boolean;
			/** `git status -u<value>`; defaults to `'all'` (today's `-u`, listing files in an untracked directory individually). */
			untracked?: 'no' | 'normal' | 'all';
			/** `false` omits `--branch`, computing no upstream ahead/behind; the result's `branch`, `sha`, `upstream` and `detached` are then not read and mean nothing */
			branch?: false;
			/** Answers from a read with the same options, also made with it, that settled in the current status generation, without running git; ignored with `force`. Reuses only while the checkout's working tree and git dir are watched (the cache's status reuse gate, which `createCliGitService` sets); otherwise it reads */
			reuseGeneration?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<GitStatus | undefined>;
	getStatusForFile?(
		repoPath: string,
		pathOrUri: string | Uri,
		options?: { renames?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitStatusFile | undefined>;
	getStatusForPath?(
		repoPath: string,
		pathOrUri: string | Uri,
		options?: { renames?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitStatusFile[] | undefined>;

	/** Rejects when git fails, rather than answering `false` */
	hasWorkingChanges(
		repoPath: string,
		options?: {
			staged?: boolean;
			unstaged?: boolean;
			untracked?: boolean;
			/**
			 * Counts a submodule whose only change is untracked files as an unstaged change, as `git status` does; a
			 * `diff.ignoreSubmodules` the user set decides instead. Off by default, matching `git diff`
			 */
			untrackedInSubmodules?: boolean;
			priority?: GitCommandPriority;
		},
		cancellation?: AbortSignal,
	): Promise<boolean>;
	/** Rejects when git fails, rather than answering all `false` */
	getWorkingChangesState(repoPath: string, cancellation?: AbortSignal): Promise<GitWorkingChangesState>;
	/** Rejects when git fails, rather than answering `false` */
	hasConflictingFiles(repoPath: string, cancellation?: AbortSignal): Promise<boolean>;
	/** Rejects when git fails, rather than answering empty */
	getConflictingFiles(repoPath: string, cancellation?: AbortSignal): Promise<GitConflictFile[]>;
	/**
	 * Rejects when git fails, rather than answering empty.
	 * `paths` limits the read to repo-relative files or folders (matched literally, never as globs); an empty
	 * array answers empty without running git, and omitting it reads the whole working tree.
	 */
	getUntrackedFiles(
		repoPath: string,
		options?: { paths?: readonly string[] },
		cancellation?: AbortSignal,
	): Promise<GitFile[]>;
}
