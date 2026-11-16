import type { Uri } from '@gitlens/utils/uri.js';
import type {
	GitDiff,
	GitDiffFiles,
	GitDiffFilter,
	GitDiffShortStat,
	ParsedGitDiff,
	ParsedGitDiffHunks,
} from '../models/diff.js';
import type { GitFile } from '../models/file.js';
import type { GitRevisionRange, GitRevisionRangeNotation } from '../models/revision.js';
import type { GitCommandPriority, GitErrorHandling } from '../run.types.js';
import type { DisposableTemporaryGitIndex } from './staging.js';
import type { DiffRange, RevisionUri } from './types.js';

export interface NextComparisonUrisResult {
	current: RevisionUri;
	next: RevisionUri | undefined;
	deleted?: boolean | undefined;
}

export interface PreviousComparisonUrisResult {
	current: RevisionUri;
	previous: RevisionUri | undefined;
}

export interface PreviousRangeComparisonUrisResult extends PreviousComparisonUrisResult {
	range: DiffRange;
}

export interface GitDiffSubProvider {
	getChangedFilesCount(
		repoPath: string,
		to?: string,
		from?: string,
		options?: {
			uris?: (string | Uri)[];
			includeUntracked?: boolean;
			errors?: GitErrorHandling;
			/** As on `getDiffStatus` */
			lazyFetch?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<GitDiffShortStat | undefined>;
	/**
	 * Each commit's `--shortstat` against its first parent (a root commit against the empty tree), as
	 * `getChangedFilesCount(repoPath, sha)` reads it, for many commits in one git process, keyed by each commit's full
	 * sha whatever form `shas` named it in. A commit with no changes maps to zeros, an empty `shas` resolves an empty map
	 * without running git, and an unknown sha rejects.
	 */
	getChangedFilesCountByCommit?(
		repoPath: string,
		shas: readonly string[],
		options?: {
			priority?: GitCommandPriority;
			/** As on `getDiffStatus` */
			lazyFetch?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<Map<string, GitDiffShortStat>>;
	getDiff?(
		repoPath: string,
		to: string,
		from?: string,
		options?: {
			context?: number;
			index?: DisposableTemporaryGitIndex;
			notation?: GitRevisionRangeNotation;
			/**
			 * `true` detects renames (`-M`, at `similarityThreshold` or the configured one) and `false` turns them
			 * off (`--no-renames`), whatever `diff.renames` says; omitted, `diff.renames` decides. `getDiffStatus`
			 * always detects them, so pass `true` for the hunks to agree with its list. `'copies'` detects copies too
			 * (`-C`, at `similarityThreshold` or the configured one), whatever `diff.renames` says, where `true`'s
			 * `-M` turns off a `diff.renames=copies`
			 */
			renames?: boolean | 'copies';
			similarityThreshold?: number;
			uris?: (string | Uri)[];
			/**
			 * Limits the diff to these repo-relative paths, matched literally and exactly as given (a name with glob
			 * characters matches only itself, a backslash is a file-name character rather than a separator, and a
			 * folder is everything under it). Wins over `uris`; an empty list resolves `undefined` without running
			 * git. Batched to fit the command line, so a rename whose two sides fall in different batches reads as a
			 * delete and an add
			 */
			paths?: string[];
			/**
			 * Reads a submodule whose only change is untracked files as a `Subproject commit … -dirty` hunk, as
			 * `git status` counts it as modified; a `diff.ignoreSubmodules` the user set decides instead. Applies
			 * only when the diff reads the working tree. Off by default, matching `git diff`
			 */
			untrackedInSubmodules?: boolean;
			/**
			 * `'throw'` rejects with the failure (a `GitError` carrying git's `stderr` when git ran) rather than
			 * resolving `undefined`, which is the default for every failure
			 */
			errors?: GitErrorHandling;
		},
		cancellation?: AbortSignal,
	): Promise<GitDiff | undefined>;
	/**
	 * Runs `git diff` and returns the fully parsed structure (files with hunks together) in a
	 * single call. Equivalent to `getDiff` followed by `parseGitDiff` on the resulting contents.
	 *
	 * For rendering-friendly line ordering, split each `hunk.content` on newlines and read the
	 * `+`/`-`/` ` prefix on each line.
	 */
	getParsedDiff?(
		repoPath: string,
		to: string,
		from?: string,
		options?: {
			context?: number;
			notation?: GitRevisionRangeNotation;
			/** As on `getDiff` */
			renames?: boolean | 'copies';
			similarityThreshold?: number;
			uris?: (string | Uri)[];
			/** As on `getDiff` */
			paths?: string[];
			/** As on `getDiff` */
			untrackedInSubmodules?: boolean;
			errors?: GitErrorHandling;
		},
		cancellation?: AbortSignal,
	): Promise<ParsedGitDiff | undefined>;
	getDiffFiles?(repoPath: string, contents: string, cancellation?: AbortSignal): Promise<GitDiffFiles | undefined>;
	getDiffStatus(
		repoPath: string,
		ref1OrRange: string | GitRevisionRange,
		ref2?: string,
		options?: {
			filters?: GitDiffFilter[];
			includeUntracked?: boolean;
			path?: string;
			/**
			 * Limits the status to these paths, matched literally (a name with glob characters matches only itself, a
			 * folder everything under it). Wins over `path`; an empty list
			 * resolves `undefined` without running git. Batched to fit the command line, so a rename whose two sides
			 * fall in different batches reads as a delete and an add
			 */
			paths?: string[];
			renameLimit?: number;
			similarityThreshold?: number;
			/**
			 * Counts a submodule whose only change is untracked files as modified, as `git status` does; a
			 * `diff.ignoreSubmodules` the user set decides instead. Off by default, matching `git diff`
			 */
			untrackedInSubmodules?: boolean;
			errors?: GitErrorHandling;
			/**
			 * Pass `false` to keep git from downloading missing objects in a partial clone; a read that needs one then
			 * fails as it would offline (git 2.45+; older git downloads regardless); pass `errors: 'throw'` to tell that
			 * failure from no changes
			 */
			lazyFetch?: boolean;
		},
	): Promise<GitFile[] | undefined>;
	getDiffTool?(repoPath?: string): Promise<string | undefined>;
	getNextComparisonUris(
		repoPath: string,
		pathOrUri: string | Uri,
		rev: string | undefined,
		skip?: number,
		options?: { ordering?: 'date' | 'author-date' | 'topo' | null },
		cancellation?: AbortSignal,
	): Promise<NextComparisonUrisResult | undefined>;
	getPreviousComparisonUris(
		repoPath: string,
		pathOrUri: string | Uri,
		rev: string | undefined,
		skip?: number,
		unsaved?: boolean,
		options?: { ordering?: 'date' | 'author-date' | 'topo' | null },
		cancellation?: AbortSignal,
	): Promise<PreviousComparisonUrisResult | undefined>;
	getPreviousComparisonUrisForRange(
		repoPath: string,
		pathOrUri: string | Uri,
		rev: string | undefined,
		range: DiffRange,
		options?: { ordering?: 'date' | 'author-date' | 'topo' | null; skipFirstRev?: boolean },
		cancellation?: AbortSignal,
	): Promise<PreviousRangeComparisonUrisResult | undefined>;
	openDiffTool?(
		repoPath: string,
		pathOrUri: string | Uri,
		options?: {
			ref1?: string | undefined;
			ref2?: string | undefined;
			staged?: boolean | undefined;
			tool?: string | undefined;
		},
	): Promise<void>;
	openDirectoryCompare?(repoPath: string, ref1: string, ref2?: string, tool?: string): Promise<void>;

	getDiffForFile?(
		repoPath: string,
		path: string,
		ref1: string | undefined,
		ref2?: string,
		options?: { encoding?: string; originalPath?: string },
	): Promise<ParsedGitDiffHunks | undefined>;
	getDiffForFileContents?(
		repoPath: string,
		path: string,
		ref: string,
		contents: string,
		options?: { encoding?: string },
	): Promise<ParsedGitDiffHunks | undefined>;
}
