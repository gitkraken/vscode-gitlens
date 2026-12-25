import { stat } from 'fs/promises';
import { resolve as resolvePath } from 'path';
import * as process from 'process';
import type {
	BranchErrorReason,
	CheckoutErrorReason,
	CherryPickErrorReason,
	CommitErrorReason,
	FetchErrorReason,
	GitCommandError,
	GitSearchErrorReason,
	GitWarningKey,
	MergeErrorReason,
	PausedOperationAbortErrorReason,
	PausedOperationContinueErrorReason,
	PullErrorReason,
	PushErrorReason,
	RebaseErrorReason,
	ReferenceUpdateErrorReason,
	ResetErrorReason,
	RevertErrorReason,
	ShowErrorReason,
	SigningErrorReason,
	StashApplyErrorReason,
	StashPushErrorReason,
	TagErrorReason,
	WorktreeCreateErrorReason,
	WorktreeDeleteErrorReason,
} from '@gitlens/git/errors.js';
import { getGitWarning, GitWarnings, WorkspaceUntrustedError } from '@gitlens/git/errors.js';
import type { GitHealthSlownessCategory } from '@gitlens/git/gitHealth.js';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import type { SigningFormat } from '@gitlens/git/models/signature.js';
import type { GitRunCancellation } from '@gitlens/git/run.types.js';
import { CancellationError, getAbortSignalId, isCancellationError } from '@gitlens/utils/cancellation.js';
import { getScopedCounter } from '@gitlens/utils/counter.js';
import { spawnProcess } from '@gitlens/utils/env/node/exec.js';
import { getDurationMilliseconds, hrtime } from '@gitlens/utils/hrtime.js';
import { chunkByStringLength } from '@gitlens/utils/iterable.js';
import type { LogChannel } from '@gitlens/utils/logger.js';
import { Logger } from '@gitlens/utils/logger.js';
import { formatLoggableScopeBlock } from '@gitlens/utils/logger.scoped.js';
import { arePathsEqual, dirname, isAbsolute, isDescendant, joinPaths, normalizePath } from '@gitlens/utils/path.js';
import { defer } from '@gitlens/utils/promise.js';
import type { Mutable } from '@gitlens/utils/types.js';
import { compare, fromString } from '@gitlens/utils/version.js';
import type { CommandChanges, LeadingCommand } from './commandClassifier.js';
import { getChangesForCommand, leadingCommand, scanLeadingOptions } from './commandClassifier.js';
import { EventLoopMonitor } from './eventLoopMonitor.js';
import { CancelledRunError, RunError } from './exec.errors.js';
import type { ProcessSpawner, ProcessSpawnOptions, RunOptions, RunResult } from './exec.js';
import { endStdin, fsExists, runSpawn, withoutTrace2EventLines } from './exec.js';
import type { GitCommandPriority, GitResult, GitRunOptions, GitSpawnOptions } from './exec.types.js';
import type { FilteredGitFeatures, GitFeatureOrPrefix, GitFeatures } from './features.js';
import { gitFeaturesByVersion } from './features.js';
import type { GitQueueConfig } from './gitQueue.js';
import { getPrimaryGitCommand, GitQueue, inferGitCommandPriority } from './gitQueue.js';
import type { HeadState } from './headState.js';
import { getMovedHead } from './headState.js';
import {
	extendedIndexLockRetryDelays,
	gitFatalExitCode,
	indexLockRetryDelays,
	isConfigCommand,
	isIndexWriteCommand,
	KeyedSequencer,
	retryWhileConfigLocked,
	retryWhileIndexLocked,
	toExitCode,
} from './indexLock.js';
import type { GitLocation } from './locator.js';
import { InvalidGitConfigError, UnableToFindGitError } from './locator.js';

export const slowCallWarningThreshold = 2000;
export type GitFeatureUnsupportedMessage = (requiredVersion: string, installedVersion: string) => string;
/** Below this, a queue-wait annotation isn't worth adding to the log line. */
const queueWaitAnnotationThreshold = 100;
/** Below this, a measured event-loop stall isn't worth annotating — see {@link EventLoopMonitor}. */
const eventLoopDelayAnnotationThreshold = 500;
export const maxGitCliLength = 30000;

/** The time limit, in milliseconds, of a run that sets none of its own when `GitOptions.gitTimeout` isn't set either */
export const defaultGitTimeout = 60000;

/** Rejections from a host's `beforeIndexLockRetry` — typed writes rethrow these as thrown instead of mapping them to their own error. */
const runHookFailures = new WeakSet<object>();

export function isRunHookFailure(ex: unknown): boolean {
	return typeof ex === 'object' && ex != null && runHookFailures.has(ex);
}

interface PendingCommand {
	readonly cwd: string | undefined;
	readonly promise: Promise<RunResult<string | Buffer>>;
	spawned: boolean;
	/** The `onSpawn` of the run and of every call that joined it before it spawned */
	readonly spawnListeners: (() => void)[];
}

function notifySpawned(listeners: readonly (() => void)[]): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch (ex) {
			Logger.error(ex, 'GitRunOptions.onSpawn');
		}
	}
}

/**
 * Splits `paths` into `:(literal)` pathspec batches that each fit the command-line length limit after `prefix`, so a
 * folder named like a glob (`[id]/`) doesn't match its siblings.
 */
export function batchLiteralPathspecs(
	paths: readonly string[],
	prefix: readonly string[],
): Iterable<readonly string[]> {
	// Reserve the prefix and a per-arg overhead (separator + possible quoting), so neither a run of long paths nor
	// many short ones can push a batch past the OS limit
	const perArgOverhead = 3;
	const prefixLength = [...prefix, '--'].reduce((sum, arg) => sum + arg.length + perArgOverhead, 0);
	return chunkByStringLength(
		paths.map(p => `:(literal)${p}`),
		maxGitCliLength - prefixLength,
		perArgOverhead,
	);
}

export const gitConfigsBranch = ['-c', 'color.branch=false'] as const;
// Settings that change the shape of the output, so every caller sees the same hunks whatever the repository's config:
// every file header carries the `a/` and `b/` prefixes the parser expects, hunks join by git's default rule only, a
// blank context line keeps its leading space, and a submodule change is a normal diff section rather than a log glued
// onto the previous file. A git older than `diff.srcPrefix`/`diff.dstPrefix` ignores them
export const gitConfigsDiff = [
	'-c',
	'color.diff=false',
	'-c',
	'diff.mnemonicPrefix=false',
	'-c',
	'diff.noprefix=false',
	'-c',
	'diff.srcPrefix=a/',
	'-c',
	'diff.dstPrefix=b/',
	'-c',
	'diff.interHunkContext=0',
	'-c',
	'diff.suppressBlankEmpty=false',
	'-c',
	'diff.submodule=short',
] as const;
// These are background reads, so they must never rewrite the index or take its lock (a stat-dirty file otherwise makes
// git refresh and write it). Only for a git supporting `git:diff:autoRefreshIndex:off`. Caveat: a
// `--name-status`/`--name-only`/`--raw` diff against the working tree reports a file whose timestamps moved but whose
// content did not as modified, so those forms must not use this against a working tree.
export const gitConfigsDiffNoIndexRefresh = [...gitConfigsDiff, '-c', 'diff.autoRefreshIndex=false'] as const;
export const gitConfigsLog = ['-c', 'log.showSignature=false'] as const;
export const gitConfigsLogWithFiles = ['-c', 'log.showSignature=false', '-c', 'diff.renameLimit=0'] as const;
export const gitConfigsLogWithSignatures = ['-c', 'log.showSignature=true'] as const;
export const gitConfigsPull = ['-c', 'merge.autoStash=true', '-c', 'rebase.autoStash=true'] as const;
export const gitConfigsStatus = ['-c', 'color.status=false'] as const;

export const lazyFetchRefused = /^warning: lazy fetching disabled/im;

export function getLazyFetchEnv(lazyFetch: boolean | undefined): { GIT_NO_LAZY_FETCH: string } | undefined {
	return lazyFetch === false ? { GIT_NO_LAZY_FETCH: '1' } : undefined;
}

export const GitErrors = {
	alreadyCheckedOut: /already checked out/i,
	alreadyExists: /already exists/i,
	ambiguousArgument: /fatal:\s*ambiguous argument ['"](.+?)['"]: unknown revision or path not in the working tree/i,
	badObject: /fatal:\s*bad object (.*?)/i,
	badRevision: /bad revision '(.*?)'/i,
	branchAlreadyExists: /fatal:\s*A branch named '.+?' already exists/i,
	notFullyMerged: /error:\s*The branch '.+?' is not fully merged/i,
	cantLockRef: /cannot lock ref|unable to update local ref/i,
	changesWouldBeOverwritten:
		/Your local changes to the following files would be overwritten|Your local changes would be overwritten|overwritten by checkout/i,
	cherryPickAborted: /cherry-pick.*aborted/i,
	cherryPickInProgress: /cherry-pick is already in progress|You have not concluded your cherry-pick/i,
	commitChangesFirst: /Please, commit your changes before you can/i,
	conflict: /^CONFLICT \([^)]+\): \b/m,
	detachedHead: /You are in 'detached HEAD' state/i,
	entryNotUpToDate: /error:\s*Entry ['"].+['"] not uptodate\. Cannot merge\./i,
	failedToDeleteDirectoryNotEmpty: /failed to delete '(.*?)': Directory not empty/i,
	gpgNotFound: /gpg:?\s*(?:command\s+)?not found|'gpg' is not recognized as|cannot run gpg:/i,
	gpgSignFailed: /^error:\s*gpg failed to sign the data/im,
	invalidName: /fatal:\s*'.+?' is not a valid branch name/i,
	invalidLineCount: /file .+? has only (\d+) lines/i,
	invalidObjectName: /invalid object name: (.*)\s/i,
	invalidObjectNameList: /could not open object name list: (.*)\s/i,
	// Regcomp failure reasons from `-G`/pathspec regex compilation (search); matched without a known
	// prefix as a fallback when the reason appears in an unrecognized stderr shape
	invalidSearchPattern:
		/Unmatched \( or \\\(|Unmatched \[|Unmatched \) or \\\)|Invalid content of \\\{\\\}|Invalid preceding regular expression|Invalid regular expression|Trailing backslash|invalid regex/i,
	invalidTagName: /invalid tag name/i,
	mainWorkingTree: /is a main working tree/i,
	mergeAborted: /merge.*aborted/i,
	mergeInProgress: /^fatal:\s*You have not concluded your merge/i,
	noFastForward: /\(non-fast-forward\)/i,
	noMergeBase: /no merge base/i,
	noRemoteReference: /unable to delete '.+?': remote ref does not exist/i,
	noRemoteRepositorySpecified: /No remote repository specified\./i,
	noUpstream: /^fatal:\s*The current branch .* has no upstream branch/i,
	// `git pull` (not `push`) on a branch with no upstream — distinct wording from `noUpstream` above
	noTrackingInformation: /There is no tracking information for the current branch/i,
	notAValidObjectName: /Not a valid object name/i,
	notPossibleToFastForward: /Not possible to fast-forward/i,
	notAWorkingTree: /'(.*?)' is not a working tree/i,
	noUserNameConfigured: /Please tell me who you are\./i,
	nothingToCommit: /nothing(?: added)? to commit|no changes added to commit/i,
	noPausedOperation:
		/no merge (?:in progress|to abort)|no cherry-pick(?: or revert)? in progress|no rebase in progress/i,
	// A path git dies on rather than answers: beyond a symlink, inside a submodule, outside the repository, or empty
	pathspecRefused:
		/pathspec '.*' is (?:beyond a symbolic link|in submodule)|' is outside repository|empty string is not a valid pathspec/is,
	permissionDenied: /Permission.*denied/i,
	previousOperationEmpty: /The previous (?:cherry-pick|revert) is now empty/i,
	problemWithEditor: /there was a problem with the editor/i,
	pushRejected: /^error:\s*failed to push some refs to\b/m,
	pushRejectedRefDoesNotExists: /error:\s*unable to delete '(.*?)': remote ref does not exist/m,
	rebaseAborted: /Nothing to do|rebase.*aborted/i,
	rebaseInProgress: /It seems that there is already a rebase-(?:merge|apply) directory/i,
	rebaseMissingTodo: /error:\s*could not read file .*\/git-rebase-todo': No such file or directory/,
	rebaseMultipleBranches: /cannot rebase onto multiple branches/i,
	revertAborted: /revert.*aborted/i,
	revertInProgress: /^(error: )?(revert|cherry-pick) is already in progress/i,
	refAlreadyExists: /cannot lock ref '.*?': reference already exists/i,
	refBadName: /refusing to update ref with bad name/i,
	refLocked: /fatal:\s*cannot lock ref ['"].+['"]: unable to create file/i,
	refNonexistentObject: /trying to write ref '.*?' with nonexistent object/i,
	refNotAValidSha: /not a valid (?:old )?SHA1/i,
	refUnableToResolve: /cannot lock ref '.*?': unable to resolve reference/i,
	refValueMismatch: /cannot lock ref '.*?': is at [0-9a-f]+ but expected/i,
	remoteAhead: /rejected because the remote contains work/i,
	// SSH/git transports report "Could not read from remote repository"; HTTP(S) reports the curl failure after
	// "unable to access '<url>':", so only the connection-level curl reasons are matched (an HTTP status like
	// 403/404 reaches the host fine and is a different problem)
	remoteConnectionFailed:
		/Could not read from remote repository|unable to access '[^']+': (?:Could not resolve host|Failed to connect|Couldn't connect|Connection (?:refused|timed out|reset)|Operation timed out|Recv failure|Empty reply)/i,
	remoteRejected: /rejected because the remote contains work/i,
	signingKeyNotAvailable: /secret key not available|no secret key|no signing key/i,
	sshNotFound: /ssh-keygen[^\n]*(?:not found|No such file or directory|is not recognized)/i,
	stashConflictingStagedAndUnstagedLines: /Cannot remove worktree changes/i,
	stashNothingToSave: /No local changes to save/i,
	stashSavedWorkingDirAndIndexState: /Saved working directory and index state/i,
	tagAlreadyExists: /tag .* already exists/i,
	tagConflict: /! \[rejected\].*\(would clobber existing tag\)/m,
	tagNotFound: /tag .* not found/i,
	uncommittedChanges: /contains modified or untracked files/i,
	unmergedChanges: /error:\s*you need to resolve your current index first/i,
	unmergedFiles: /is not possible because you have unmerged files|You have unmerged files/i,
	unresolvedConflicts:
		/You must edit all merge conflicts|Resolve all conflicts|^CONFLICT \(|^Automatic merge failed|could not apply .*/im,
	unsafeRepository:
		/(?:^fatal:\s*detected dubious ownership in repository at '([^']+)'|unsafe repository \('([^']+)' is owned by someone else\))[\s\S]*(git config --global --add safe\.directory [^\n•]+)/m,
	unstagedChanges: /You have unstaged changes/i,
	// Matches both variants: with a lock reason (`..., lock reason: <reason>`) and without (`...;`)
	worktreeLocked: /fatal:\s*cannot remove a locked working tree/i,
	// Only matches the variant where Git reports a lock reason; the reason is free text, so capture the whole line
	worktreeLockedReason: /cannot remove a locked working tree,[ \t]*lock reason:[ \t]*(.*)/i,
} as const;

// `GitWarnings` moved to `@gitlens/git/errors.js` so the shared run contract can name its keys; re-exported
// here because it's long-established as part of this module's surface.
export { GitWarnings };
export type { GitWarningKey } from '@gitlens/git/errors.js';

function getRunKey(configs: readonly string[] | undefined, gitCommand: string): string {
	return configs?.length ? `${configs.join(' ')} ${gitCommand}` : gitCommand;
}

export class GitError extends Error {
	readonly cmd: string | undefined;
	readonly exitCode: number | string | undefined;
	readonly stdout: string | undefined;
	readonly stderr: string | undefined;

	constructor(readonly original: Error) {
		let message: string;
		let stdout: string | undefined;
		let stderr: string | undefined;
		let cmd: string | undefined;
		let exitCode: number | string | undefined;

		if (original instanceof RunError) {
			stdout = original.stdout;
			stderr = original.stderr;
			message = stderr || stdout || original.message;
			cmd = original.cmd;
			exitCode = original.code;
		} else {
			message = original.message;
		}

		super(message);

		this.stdout = stdout;
		this.stderr = stderr;
		this.cmd = cmd;
		this.exitCode = exitCode;

		Error.captureStackTrace?.(this, new.target);
	}
}

/**
 * Whether a failed `rev-parse` is git's own answer, where one killed, cut short or never started says nothing. Only
 * for `rev-parse`, which fails only by dying: any other code came from around git, a wrapper reporting a kill (137), or
 * Windows, where a killed process reports 1. Other commands exit 1 as an answer (`config --get`, `diff --quiet`).
 */
export function isGitAnswer(ex: unknown): boolean {
	return ex instanceof GitError && ex.exitCode === gitFatalExitCode;
}

/** Whether a `rev-parse` failed without an answer from git (see {@link isGitAnswer}), so says nothing about its path */
export function isGitUnanswered(ex: unknown): boolean {
	return (
		isCancellationError(ex) ||
		ex instanceof UnableToFindGitError ||
		ex instanceof InvalidGitConfigError ||
		(ex instanceof GitError && !isGitAnswer(ex))
	);
}

/** Rejects an `errors: 'ignore'` `rev-parse` that gave no answer (see {@link isGitAnswer}), whose empty output would read as one */
export function throwIfUnanswered(result: GitResult): void {
	const { completion } = result;
	if (completion.status === 'cancelled') throw new CancellationError(completion.error, completion.reason);
	if (completion.status === 'failed') throw new GitError(completion.error);
	if (completion.status === 'exited' && completion.code !== 0 && completion.code !== gitFatalExitCode) {
		throw new GitError(
			new RunError(
				{ message: `Command exited with code ${completion.code}`, code: completion.code },
				'',
				result.stderr ?? '',
			),
		);
	}
}

export async function isFolder(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}

export type PushForceOptions = { withLease: true; ifIncludes?: boolean } | { withLease: false; ifIncludes?: never };

type GitCommand =
	| 'branch'
	| 'checkout'
	| 'cherry-pick'
	| 'commit'
	| 'fetch'
	| 'merge'
	| 'paused-operation-abort'
	| 'paused-operation-continue'
	| 'pull'
	| 'push'
	| 'rebase'
	| 'reset'
	| 'revert'
	| 'show'
	| 'stash-apply'
	| 'stash-push'
	| 'tag'
	| 'update-ref'
	| 'update-ref-delete'
	| 'worktree-create'
	| 'worktree-delete';

type GitCommandToReasonMap = {
	branch: BranchErrorReason;
	checkout: CheckoutErrorReason;
	'cherry-pick': CherryPickErrorReason;
	commit: CommitErrorReason;
	fetch: FetchErrorReason;
	merge: MergeErrorReason;
	'paused-operation-abort': PausedOperationAbortErrorReason;
	'paused-operation-continue': PausedOperationContinueErrorReason;
	pull: PullErrorReason;
	push: PushErrorReason;
	rebase: RebaseErrorReason;
	reset: ResetErrorReason;
	revert: RevertErrorReason;
	show: ShowErrorReason;
	'stash-apply': StashApplyErrorReason;
	'stash-push': StashPushErrorReason;
	tag: TagErrorReason;
	'update-ref': ReferenceUpdateErrorReason;
	'update-ref-delete': ReferenceUpdateErrorReason;
	'worktree-create': WorktreeCreateErrorReason;
	'worktree-delete': WorktreeDeleteErrorReason;
};

const errorToReasonMap = new Map<GitCommand, [RegExp, GitCommandToReasonMap[GitCommand]][]>([
	[
		'branch',
		[
			[GitErrors.branchAlreadyExists, 'alreadyExists'],
			[GitErrors.invalidName, 'invalidName'],
			[GitErrors.notFullyMerged, 'notFullyMerged'],
			[GitErrors.noRemoteReference, 'noRemoteReference'],
		],
	],
	[
		'checkout',
		[
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
			[GitErrors.ambiguousArgument, 'pathspecNotFound'],
			[GitErrors.notAValidObjectName, 'invalidRef'],
		],
	],
	[
		'cherry-pick',
		[
			[GitErrors.cherryPickAborted, 'aborted'],
			[GitErrors.cherryPickInProgress, 'alreadyInProgress'],
			[GitErrors.conflict, 'conflicts'],
			[GitErrors.previousOperationEmpty, 'emptyCommit'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
		],
	],
	[
		'commit',
		[
			[GitErrors.nothingToCommit, 'nothingToCommit'],
			[GitErrors.unmergedFiles, 'conflicts'],
			[GitErrors.unresolvedConflicts, 'conflicts'],
			[GitErrors.noUserNameConfigured, 'noUserNameConfigured'],
		],
	],
	[
		'fetch',
		[
			[GitErrors.noFastForward, 'noFastForward'],
			[GitErrors.noRemoteRepositorySpecified, 'noRemote'],
			[GitErrors.remoteConnectionFailed, 'remoteConnectionFailed'],
		],
	],
	[
		'merge',
		[
			[GitErrors.mergeAborted, 'aborted'],
			[GitErrors.mergeInProgress, 'alreadyInProgress'],
			[GitErrors.unresolvedConflicts, 'conflicts'],
			[GitErrors.uncommittedChanges, 'uncommittedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
		],
	],
	['paused-operation-abort', [[GitErrors.noPausedOperation, 'nothingToAbort']]],
	[
		'paused-operation-continue',
		[
			// Kept FIRST: an editor failure's stderr can also carry broader messages ("could not
			// commit staged changes", …) that later patterns would otherwise claim
			[GitErrors.problemWithEditor, 'messageEditFailed'],
			[GitErrors.previousOperationEmpty, 'emptyCommit'],
			[GitErrors.noPausedOperation, 'nothingToContinue'],
			[GitErrors.uncommittedChanges, 'uncommittedChanges'],
			[GitErrors.unmergedFiles, 'unmergedFiles'],
			[GitErrors.unresolvedConflicts, 'conflicts'],
			[GitErrors.unstagedChanges, 'unstagedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
			// A single (non-sequencer) revert resolved to a no-op never gets git's "previous revert is now
			// empty" message — its `--continue` falls through to the commit, which reports having nothing to
			// commit. Mid-paused-op that means the step became empty, so it earns the same choice.
			//
			// Kept LAST because the pattern is deliberately broad: it also matches "no changes added to
			// commit" and "nothing added to commit", which appear alongside the more specific unmerged /
			// conflict / unstaged messages. Matching first would shadow those. It isn't narrowed to the
			// "working tree clean" variant because an empty step with untracked files present instead reports
			// "nothing added to commit but untracked files present".
			[GitErrors.nothingToCommit, 'emptyCommit'],
		],
	],
	[
		'pull',
		[
			[GitErrors.conflict, 'conflict'],
			[GitErrors.noUserNameConfigured, 'gitIdentity'],
			[GitErrors.remoteConnectionFailed, 'remoteConnectionFailed'],
			[GitErrors.unstagedChanges, 'unstagedChanges'],
			[GitErrors.unmergedFiles, 'unmergedFiles'],
			[GitErrors.commitChangesFirst, 'uncommittedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
			[GitErrors.cantLockRef, 'refLocked'],
			[GitErrors.rebaseMultipleBranches, 'rebaseMultipleBranches'],
			[GitErrors.tagConflict, 'tagConflict'],
			[GitErrors.notPossibleToFastForward, 'noFastForward'],
			[GitErrors.noTrackingInformation, 'noUpstream'],
		],
	],
	[
		'push',
		[
			[GitErrors.remoteAhead, 'remoteAhead'],
			[GitWarnings.tipBehind, 'tipBehind'],
			// Kept BEFORE the generic push rejection: a failed `push -d` of a missing ref reports both
			// "unable to delete '<ref>': remote ref does not exist" and "failed to push some refs to ...",
			// and the specific reason is the actionable one.
			[GitErrors.pushRejectedRefDoesNotExists, 'rejectedRefDoesNotExist'],
			[GitErrors.pushRejected, 'rejected'],
			[GitErrors.permissionDenied, 'permissionDenied'],
			[GitErrors.remoteConnectionFailed, 'remoteConnectionFailed'],
			[GitErrors.noUpstream, 'noUpstream'],
		],
	],
	[
		'rebase',
		[
			[GitErrors.rebaseAborted, 'aborted'],
			[GitErrors.rebaseMissingTodo, 'aborted'],
			[GitErrors.rebaseInProgress, 'alreadyInProgress'],
			[GitErrors.unresolvedConflicts, 'conflicts'],
			[GitErrors.uncommittedChanges, 'uncommittedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
		],
	],
	[
		'reset',
		[
			[GitErrors.ambiguousArgument, 'ambiguousArgument'],
			[GitErrors.detachedHead, 'detachedHead'],
			[GitErrors.refLocked, 'refLocked'],
			[GitErrors.entryNotUpToDate, 'notUpToDate'],
			[GitErrors.permissionDenied, 'permissionDenied'],
			[GitErrors.unmergedChanges, 'unmergedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
		],
	],
	[
		'revert',
		[
			[GitErrors.revertAborted, 'aborted'],
			[GitErrors.revertInProgress, 'alreadyInProgress'],
			[GitErrors.unresolvedConflicts, 'conflicts'],
			[GitErrors.uncommittedChanges, 'uncommittedChanges'],
			[GitErrors.changesWouldBeOverwritten, 'wouldOverwriteChanges'],
		],
	],
	[
		'show',
		[
			[GitErrors.badObject, 'invalidObject'],
			[GitErrors.badRevision, 'invalidRevision'],
			[GitErrors.notAValidObjectName, 'invalidRevision'],
			[GitWarnings.notFound, 'notFound'],
			[GitWarnings.foundButNotInRevision, 'notInRevision'],
		],
	],
	['stash-apply', [[GitErrors.changesWouldBeOverwritten, 'uncommittedChanges']]],
	[
		'stash-push',
		[
			[GitErrors.stashConflictingStagedAndUnstagedLines, 'conflictingStagedAndUnstagedLines'],
			[GitErrors.stashNothingToSave, 'nothingToSave'],
			[GitErrors.stashSavedWorkingDirAndIndexState, 'conflictingStagedAndUnstagedLines'],
		],
	],
	[
		'tag',
		[
			[GitErrors.tagAlreadyExists, 'alreadyExists'],
			[GitErrors.invalidTagName, 'invalidName'],
			[GitErrors.tagNotFound, 'notFound'],
			[GitErrors.permissionDenied, 'permissionDenied'],
			[GitErrors.remoteRejected, 'remoteRejected'],
			[GitErrors.tagConflict, 'tagConflict'],
		],
	],
	[
		'update-ref',
		[
			// Every entry below also matches the broad `cantLockRef` catch-all that closes the list, so
			// order is load-bearing — the specific shapes must be claimed first.
			[GitErrors.refBadName, 'invalidRef'],
			[GitErrors.refNonexistentObject, 'invalidObject'],
			[GitErrors.refNotAValidSha, 'invalidObject'],
			[GitErrors.refValueMismatch, 'conflict'],
			[GitErrors.refAlreadyExists, 'conflict'],
			// A ref that vanished under a compare-and-swap lost the same race as one that moved, so an
			// update reports both as a conflict — the caller's response (re-read, retry) is identical.
			[GitErrors.refUnableToResolve, 'conflict'],
			// Directory/file collisions and any other lock refusal
			[GitErrors.cantLockRef, 'conflict'],
		],
	],
	[
		'update-ref-delete',
		[
			[GitErrors.refBadName, 'invalidRef'],
			[GitErrors.refNotAValidSha, 'invalidObject'],
			// Kept BEFORE the generic lock failures, and split from the update table above: a deleter
			// that finds its target already gone has reached the state it wanted, while one that finds
			// the target moved has not. Collapsing both into `conflict` would force every caller to
			// re-read just to tell an idempotent no-op from a real race.
			[GitErrors.refUnableToResolve, 'notFound'],
			[GitErrors.refValueMismatch, 'conflict'],
			[GitErrors.cantLockRef, 'conflict'],
		],
	],
	[
		'worktree-create',
		[
			[GitErrors.alreadyCheckedOut, 'alreadyCheckedOut'],
			[GitErrors.alreadyExists, 'alreadyExists'],
		],
	],
	[
		'worktree-delete',
		[
			// Must come first -- a locked worktree's lock reason is free text that can otherwise match the errors below
			[GitErrors.worktreeLocked, 'locked'],
			[GitErrors.mainWorkingTree, 'defaultWorkingTree'],
			[GitErrors.uncommittedChanges, 'uncommittedChanges'],
			[GitErrors.failedToDeleteDirectoryNotEmpty, 'directoryNotEmpty'],
		],
	],
]);

export function getGitCommandError<T extends GitCommand, TReturn extends GitCommandError<any>>(
	command: T,
	ex: GitError,
	creator: (reason: GitCommandToReasonMap[T] | undefined) => TReturn,
): TReturn {
	const msg: string = ex?.toString() ?? '';

	const errorsToReasons = errorToReasonMap.get(command) as [RegExp, GitCommandToReasonMap[T]][] | undefined;
	if (errorsToReasons != null) {
		for (const [error, reason] of errorsToReasons) {
			if (error.test(msg) || (ex.stderr && error.test(ex.stderr)) || (ex.stdout && error.test(ex.stdout))) {
				return creator(reason);
			}
		}
	}

	return creator(undefined);
}

function extractSigningErrorText(ex: unknown): string {
	if (ex == null) return '';
	if (ex instanceof GitError) return ex.stderr || ex.stdout || ex.message || '';
	if (ex instanceof Error) return ex.message || '';
	if (typeof ex === 'string') return ex;
	if (typeof ex === 'number' || typeof ex === 'boolean' || typeof ex === 'bigint') return String(ex);
	if (typeof ex === 'object' && 'message' in ex && typeof ex.message === 'string') return ex.message;
	return '';
}

/**
 * Classifies a Git error as a signing-related failure using the {@link GitErrors}
 * signing regexes. Returns the matched {@link SigningErrorReason}, or `undefined`
 * when the error is not a recognized signing failure.
 *
 * Precedence is significant: `passphraseFailed` (gpg sign failure) is checked
 * before `noKey`, matching the ordering used historically in patch.ts — a
 * combined stderr like "error: gpg failed to sign … gpg: No secret key"
 * resolves to `passphraseFailed`, the outer cause.
 */
export function classifySigningError(ex: unknown): SigningErrorReason | undefined {
	const text = extractSigningErrorText(ex);
	if (!text) return undefined;
	if (GitErrors.gpgSignFailed.test(text)) return 'passphraseFailed';
	if (GitErrors.signingKeyNotAvailable.test(text)) return 'noKey';
	if (GitErrors.gpgNotFound.test(text)) return 'gpgNotFound';
	if (GitErrors.sshNotFound.test(text)) return 'sshNotFound';
	return undefined;
}

/**
 * Infers the {@link SigningFormat} from stderr hints (e.g., mentions of
 * `ssh-keygen` or `gpg.ssh.*` config keys). Returns `undefined` when no hints
 * are present so callers can supply their own default (typically `'gpg'`).
 *
 * Used as a fallback when `config.getSigningConfig` is unavailable or rejects
 * on the error path.
 */
export function inferSigningFormatFromError(ex: unknown): SigningFormat | undefined {
	const text = extractSigningErrorText(ex);
	if (!text) return undefined;
	if (/\bssh-keygen\b|gpg\.ssh\.(?:program|allowedsignersfile)/i.test(text)) return 'ssh';
	if (/\bgpg\b/i.test(text)) return 'gpg';
	return undefined;
}

export interface SearchErrorClassification {
	reason: GitSearchErrorReason;
	detail?: string;
}

/**
 * Classifies a graph search failure from its stderr into an {@link GitSearchErrorReason}, with the
 * offending pattern/ref text (when git reports one) as `detail`. Returns `undefined` when the error
 * isn't a `GitError` with stderr, or the stderr doesn't match a recognized shape.
 */
export function classifySearchError(ex: unknown): SearchErrorClassification | undefined {
	if (!(ex instanceof GitError) || !ex.stderr) return undefined;

	const stderr = ex.stderr;

	// `-G<pattern>`/pathspec regex compile failures report one of two shapes:
	//   fatal: command line, '<pattern>': <regcomp reason>
	//   fatal: invalid regex: <regcomp reason>
	// The pattern itself may contain "': ", so anchor on the known prefixes and let the greedy `.*`
	// resolve to the LAST matching delimiter rather than splitting on the first occurrence.
	const patternDetail =
		/^fatal:\s*command line,\s*'.*':\s*(.+)$/im.exec(stderr)?.[1] ??
		/^fatal:\s*invalid regex:\s*(.+)$/im.exec(stderr)?.[1];
	if (patternDetail != null) return { reason: 'invalidPattern', detail: patternDetail.trim() };

	if (GitErrors.invalidSearchPattern.test(stderr)) return { reason: 'invalidPattern' };

	const ambiguous = GitErrors.ambiguousArgument.exec(stderr);
	if (ambiguous != null) return { reason: 'invalidRef', detail: ambiguous[1] };

	const badRevision = GitErrors.badRevision.exec(stderr);
	if (badRevision != null) return { reason: 'invalidRef', detail: badRevision[1] };

	if (/unknown revision/i.test(stderr)) return { reason: 'invalidRef' };

	return undefined;
}

/**
 * Environment variables that point git at another repository's files: its git dir, the common dir its config and
 * hooks are read from, or its working tree. Upper-case, as the names are compared after upper-casing.
 */
const repositoryEnvKeys: ReadonlySet<string> = new Set(['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']);
/** The longest of {@link repositoryEnvKeys}, so keys that can't match are never upper-cased */
const repositoryEnvKeyMaxLength = Math.max(...Array.from(repositoryEnvKeys, k => k.length));

/**
 * Whether `path` resolves the same wherever it is resolved from. On Windows a rooted path with no drive (`\x`) takes
 * the drive of the directory it is resolved against.
 */
function isFullyQualified(path: string): boolean {
	return isAbsolute(path) && (process.platform !== 'win32' || !/^[\\/](?![\\/])/.test(path));
}

export interface GitOptions {
	/** Tracks the lifetime of potentially mutating commands for a watcher that delivers idle ref changes early. */
	trackRefWrites?: boolean;
	/** Custom environment variables to add to every git command */
	env?: Record<string, string | undefined>;
	/** Dynamic environment provider called for each command (e.g., host-discovered SCM credentials) */
	getEnvironment?: () => Record<string, string | undefined> | undefined;
	/**
	 * The environment for network commands core runs without a person present (a default-branch lookup,
	 * a remote probe, a background `remote set-head`), which is how a host supplies an askpass that ends the asking
	 * ssh without answering, so a jump host isn't sent empty answers. When it returns an environment, the host owns
	 * the ssh askpass of those commands: core drops its own `SSH_ASKPASS*` defaults (an empty `SSH_ASKPASS`, plus
	 * `SSH_ASKPASS_REQUIRE=never` on the default-branch reads), so an `SSH_ASKPASS*` key the host leaves out comes
	 * from the inherited environment and `{}` means "use the inherited askpass".
	 * A key set to `undefined` leaves that variable unset; a key core doesn't set (`DISPLAY`, a helper's own
	 * variables) is added. `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=''` and `GCM_INTERACTIVE` keep core's values
	 * whatever it returns, as does `credential.interactive=false` on the default-branch reads (the probe sets none).
	 * Called per command; return the same object while nothing changes. Without it, core's defaults apply unchanged.
	 */
	getQuietNetworkEnvironment?: () => Record<string, string | undefined> | undefined;
	/** Git command timeout in milliseconds, for runs that don't set their own. Defaults to {@link defaultGitTimeout}. Set to 0 to disable. */
	gitTimeout?: number;
	/**
	 * Returns whether git may be run in `repoPath`. Defaults to trusted when not provided. Called on every exec/stream,
	 * so it must be cheap; a refusal rejects with `WorkspaceUntrustedError` before any process starts.
	 *
	 * `repoPath` is the run's `cwd` resolved to an absolute path (so a `..` segment can't lead a path that only starts
	 * under a trusted folder out of it) and normalized, and, when the run re-scopes itself with `-C`, that target
	 * resolved against `cwd` the same way; an absolute `-C` target is asked about alone, as git applies `-C` before it
	 * looks at anything, so `cwd` doesn't matter. A run with no (or an empty) `cwd` executes in the process's working
	 * directory, so that is the path asked about; when that folder no longer exists the run is refused, with no path.
	 * A run that moves the repository without `-C` is asked about where it moves it too: a leading `--git-dir` (the
	 * git dir path itself, so a host that trusts `/repo` sees `/repo/.git` as inside it, and a bare repository at
	 * `/srv/x.git` is asked as itself) or `--work-tree`, and `GIT_DIR`, `GIT_COMMON_DIR` or `GIT_WORK_TREE` in the
	 * run's own `env` (every key spelling one without regard to case), each resolved against the directory the run
	 * ends up in. One refused path refuses the run.
	 * A single-workspace host (VS Code) answers for the whole workspace and ignores it; a host serving several
	 * repositories answers per path (it should compare normalized paths).
	 *
	 * Git searches upward from a path for a repository, so answer for the repository git would find there (an
	 * enclosing repository's mark counts), not by a bare path-prefix match. A run with no `cwd` (global config reads)
	 * is asked about the process's working directory because git discovers a repository from there too; trust that
	 * folder unless it is inside a refused repository.
	 *
	 * Only a return of exactly `true` trusts, so a predicate that returns anything else refuses. Without a predicate
	 * every path is trusted.
	 *
	 * Nothing tells core when an answer changes. A host that starts trusting a path should reset that repository's
	 * caches (`hooks.cache.onReset`, or unregister and register it again) so nothing read while it was refused is kept.
	 */
	isTrusted?: (repoPath: string) => boolean;
	/** Queue configuration (max concurrent processes, etc.) */
	queue?: GitQueueConfig;
	/** Decodes non-UTF-8 git output. Required when repositories use non-UTF-8 encodings. */
	decode?: (data: Uint8Array, options?: { readonly encoding: string }) => string | Promise<string>;
	/** Hooks for observing git execution events */
	hooks?: GitHooks;
	/** Optional dedicated logger for git command logging */
	logger?: LogChannel;
	/** Launches the git process of every run and stream (not the locator's); defaults to `spawnProcess`. Set it to start git from a helper process when the host's own is too large to fork cheaply. */
	spawn?: ProcessSpawner;
}

export interface GitHooks {
	/** Called when a git command is aborted (timeout or cancellation) */
	onAborted?(info: {
		operation: string;
		reason: 'timeout' | 'cancellation' | 'unknown';
		duration: number;
		timeout: number;
	}): void;
	/** Called when a queued command waited longer than 1s before executing */
	onSlowQueue?(info: {
		priority: GitCommandPriority;
		waitTime: number;
		active: number;
		queued: Record<GitCommandPriority, number>;
		maxConcurrent: number;
	}): void;
	/**
	 * Called once per git command that ran slowly (over the slow-call threshold). Fired only for the
	 * command that actually executed, never for a deduplicated rider that merely awaited it, so a single
	 * slow subprocess counts once. `operation` is the primary git subcommand (e.g. `status`, `rev-list`).
	 */
	onSlowCommand?(info: {
		operation: string | undefined;
		cwd: string | undefined;
		duration: number;
		/** Measured event-loop stall overlapping the command; omitted (or 0) when none was observed. */
		eventLoopDelay?: number;
		/** Caller-declared operation family, see `GitRunOptions.slownessCategory`. */
		slownessCategory?: GitHealthSlownessCategory;
	}): void;
}

/**
 * Keys dropped from the INHERITED `process.env` before it seeds the base git environment. git hands these
 * to anything it launches (a hook, `rebase -x`, an editor invoked as `GIT_EDITOR`) to describe the command
 * it is running; a host started that way would otherwise run every command against THAT repository with
 * THAT command's settings, whatever `cwd` we pass. None is worth keeping when set deliberately either: a
 * `GIT_DIR` would point every repository the host opens at one. `options.env`, `options.getEnvironment()`
 * and a per-call `env` are merged in afterwards, so any of them can still set these keys (e.g. a temporary
 * `GIT_INDEX_FILE` for a call).
 */
const inheritedEnvKeysToDrop: ReadonlySet<string> = new Set([
	// The parent's repository location — must come from our own cwd
	'GIT_DIR',
	'GIT_WORK_TREE',
	'GIT_INDEX_FILE',
	'GIT_COMMON_DIR',
	'GIT_OBJECT_DIRECTORY',
	'GIT_ALTERNATE_OBJECT_DIRECTORIES',
	'GIT_NAMESPACE',
	// What git tells a child about the command it's running: its `-c` overrides, its helpers' location, the
	// subdirectory it ran from, and the label for its reflog entries
	'GIT_CONFIG_PARAMETERS',
	'GIT_EXEC_PATH',
	'GIT_PREFIX',
	'GIT_REFLOG_ACTION',
]);

/**
 * Dropped only when git launched the host, which it always marks by exporting `GIT_EXEC_PATH`: an editor
 * opened for `commit --amend` gets that commit's author and date, while an identity set deliberately (e.g.
 * by direnv) must still reach our commits.
 */
const inheritedIdentityKeysToDrop: ReadonlySet<string> = new Set([
	'GIT_AUTHOR_NAME',
	'GIT_AUTHOR_EMAIL',
	'GIT_AUTHOR_DATE',
	'GIT_COMMITTER_NAME',
	'GIT_COMMITTER_EMAIL',
	'GIT_COMMITTER_DATE',
]);

/** `process.env` with {@link inheritedEnvKeysToDrop} removed, and {@link inheritedIdentityKeysToDrop} when git launched us. */
function getInheritedEnv(): Record<string, string | undefined> {
	const launchedByGit = process.env.GIT_EXEC_PATH != null;
	return Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !inheritedEnvKeysToDrop.has(key) && !(launchedByGit && inheritedIdentityKeysToDrop.has(key)),
		),
	);
}

const emptyArray: readonly never[] = Object.freeze([]);
const emptyObj = Object.freeze({});
const trailingNewlineRegex = /[\r|\n]+$/;
const unsharedRunCounter = getScopedCounter();
const uniqueCounterForStream = getScopedCounter();

type ExitCodeOnlyGitCommandOptions = GitRunOptions & { exitCodeOnly: true };

/** What a `notify`-flagged run announces once it settles, worked out before it spawns */
type PendingNotify =
	/** An explicit `notify` list, announced as given */
	| { readonly cwd: string; readonly pathOverride: string | undefined; readonly changes: readonly RepositoryChange[] }
	/** `notify: 'infer'`'s classification, with HEAD before the run when the verb moves only HEAD's branch */
	| { readonly cwd: string; readonly command: CommandChanges; readonly headBefore: HeadState };

/** The refs a `notify`-flagged run proved it moved, as {@link Git.bindChangeNotifier} passes them on */
export type NamedRefs = { readonly refs: readonly string[]; readonly configConfinedToRefs?: boolean };

const refWriteEchoWindowMs = 250;

export class Git {
	/** Map of running git commands — avoids running duplicate overlapping commands */
	private readonly pendingCommands = new Map<string, PendingCommand>();
	/** Queue for throttling background git operations */
	private readonly _queue: GitQueue;
	/** Orders the index-writing runs of each checkout, so they don't race for its `index.lock` */
	private readonly _indexWrites = new KeyedSequencer();
	/** The spawn behind every non-streaming run — a field only so tests can substitute it */
	private readonly _runSpawn: typeof runSpawn = runSpawn;
	/** Detects event-loop stalls while at least one git command is in flight */
	private readonly _eventLoopMonitor = new EventLoopMonitor();
	/** Count of git commands currently in flight, across both the exec and streaming paths */
	private _activeCommandCount = 0;

	/** Cached base environment: process.env (minus {@link inheritedEnvKeysToDrop}) + static options.env + GCM/LC_ALL vars */
	private _baseEnv: Record<string, string | undefined> | undefined;
	/** Cached full environment: base + dynamic getEnvironment() result */
	private _fullEnv: Record<string, string | undefined> | undefined;
	/** Last dynamic env reference, used to detect when getEnvironment() returns a new object */
	private _lastDynamicEnv: Record<string, string | undefined> | undefined | null;

	/** Merged quiet-network environments, by the defaults they extend, rebuilt only when the host returns a new reference */
	private readonly _quietNetworkEnvs = new WeakMap<
		Record<string, string>,
		{ hostEnv: Record<string, string | undefined>; merged: Record<string, string | undefined> }
	>();

	/** Bound via {@link bindChangeNotifier}; announces a `notify`-flagged run's changes. No-op until bound. */
	private _changeNotifier:
		| ((
				repoPaths: readonly string[],
				changes: readonly RepositoryChange[],
				sharedPaths?: readonly string[],
				named?: NamedRefs,
		  ) => void)
		| undefined;
	/** Bound via {@link bindHeadReader}; reads HEAD around a `notify: 'infer'` run that moves only HEAD's branch */
	private _headReader: ((path: string) => Promise<HeadState>) | undefined;
	/** Bound via {@link bindIgnoredWorktreeRootsReader}; read before a `notify: 'infer'` worktree write */
	private _ignoredWorktreeRootsReader: ((path: string) => Promise<readonly string[] | undefined>) | undefined;
	/** The classifier behind `notify: 'infer'` — a field only so tests can substitute it */
	private readonly _classify: typeof getChangesForCommand = getChangesForCommand;

	private refWrites = 0;
	private lastRefWriteAt = -Infinity;

	get hasRecentRefWrites(): boolean {
		return this.refWrites > 0 || performance.now() - this.lastRefWriteAt < refWriteEchoWindowMs;
	}

	constructor(
		private readonly _locator: () => Promise<GitLocation>,
		readonly options: GitOptions = {},
	) {
		this._queue = new GitQueue(options.queue, { onSlowQueue: options.hooks?.onSlowQueue });
	}

	/**
	 * Binds the callback a `notify`-flagged {@link run} calls once it settles. `CliGitProvider` wires this
	 * to its own `notifyChanged` from its constructor — including when it's handed a pre-built `Git` via
	 * `options.git`, so a host-supplied instance gets bound too. With nothing bound, `notify` is a no-op.
	 * `repoPaths` holds more than one path only for a `-C`-scoped shared-state verb: the `-C` target, then the
	 * caller's own `cwd`. `sharedPaths` names the paths that were not run in but share the repository, which
	 * hear only the part of `changes` every worktree sees (the caller's `cwd`, when the verb also changed
	 * something local to the `-C` target). `named.refs`, given only when the run proved them, are the full ref
	 * names it moved, as `repository.onChanged`'s `refs` are: `repoPaths` hear all of them, `sharedPaths` those of
	 * the kinds they hear. `named.configConfinedToRefs` confines a `config` change to those branches' sections.
	 */
	bindChangeNotifier(
		fn: (
			repoPaths: readonly string[],
			changes: readonly RepositoryChange[],
			sharedPaths?: readonly string[],
			named?: NamedRefs,
		) => void,
	): void {
		this._changeNotifier = fn;
	}

	/**
	 * Binds the reader a `notify: 'infer'` {@link run} of a verb that moves only HEAD's branch (a commit, a reset)
	 * calls on the tree it runs in, before and after the run, to name that branch. It must not run git, and resolves
	 * `undefined` when HEAD can't be read. With nothing bound, such a run announces its branch move unnamed.
	 */
	bindHeadReader(fn: (path: string) => Promise<HeadState>): void {
		this._headReader = fn;
	}

	/**
	 * Binds the reader a `notify: 'infer'` {@link run} of a worktree write calls on the tree it runs in: the absolute
	 * folders, under that repository's common git dir, whose worktrees the host has core ignore. No worktree list shows
	 * one, so its add, remove, lock, unlock or move announces no `worktrees` change. Each folder comes in every spelling
	 * a path may take (as the host spells the git dir, and resolved through symlinks); a path spelled through some other
	 * symlink keeps the change. It runs git at most once per repository (for a common git dir its files don't show),
	 * resolves `[]` (or `undefined`) when nothing is ignored, and rejects when the folders can't be read, which keeps the
	 * change. With nothing bound, every worktree write announces `worktrees`.
	 */
	bindIgnoredWorktreeRootsReader(fn: (path: string) => Promise<readonly string[] | undefined>): void {
		this._ignoredWorktreeRootsReader = fn;
	}

	/**
	 * Returns the base environment for git commands. Cached to avoid spreading
	 * process.env (30-100+ keys) on every call. Includes static options.env and
	 * GCM/LC_ALL vars but NOT dynamic getEnvironment() or per-call env overrides.
	 */
	private getBaseEnv(): Record<string, string | undefined> {
		return (this._baseEnv ??= {
			...getInheritedEnv(),
			...(this.options.env ?? emptyObj),
			GCM_INTERACTIVE: 'NEVER',
			GCM_PRESERVE_CREDS: 'TRUE',
			LC_ALL: 'C',
		});
	}

	/**
	 * Returns the full environment (base + dynamic). Cached and invalidated
	 * when getEnvironment() returns a different object reference.
	 */
	private getFullEnv(): Record<string, string | undefined> {
		const dynamicEnv = this.options.getEnvironment?.() ?? undefined;
		if (this._fullEnv != null && dynamicEnv === this._lastDynamicEnv) return this._fullEnv;

		this._lastDynamicEnv = dynamicEnv;
		this._fullEnv = dynamicEnv != null ? { ...this.getBaseEnv(), ...dynamicEnv } : this.getBaseEnv();
		return this._fullEnv;
	}

	/**
	 * Returns `defaults` with its `SSH_ASKPASS*` keys replaced by the host's quiet-network environment. Every other
	 * default key is pinned. Returns `defaults` itself without a host environment, and the same merged object while
	 * the host returns the same reference.
	 */
	quietNetworkEnv(defaults: Record<string, string>): Record<string, string | undefined> {
		const hostEnv = this.options.getQuietNetworkEnvironment?.() ?? undefined;
		if (hostEnv == null) return defaults;

		let cached = this._quietNetworkEnvs.get(defaults);
		if (cached?.hostEnv === hostEnv) return cached.merged;

		const merged: Record<string, string | undefined> = { ...hostEnv };
		for (const [key, value] of Object.entries(defaults)) {
			if (!key.startsWith('SSH_ASKPASS')) {
				merged[key] = value;
			}
		}
		cached = { hostEnv: hostEnv, merged: merged };
		this._quietNetworkEnvs.set(defaults, cached);
		return merged;
	}

	/** The environment git runs with, before a run's own `env` */
	getRunEnvironment(): Readonly<Record<string, string | undefined>> {
		return this.getFullEnv();
	}

	/**
	 * Builds the environment for a git command. Returns the cached full env
	 * directly when there are no per-call overrides (the common case).
	 * Only allocates a new object when per-call env overrides are provided.
	 */
	private buildEnv(perCallEnv: Record<string, string | undefined> | undefined): Record<string, string | undefined> {
		if (perCallEnv == null) return this.getFullEnv();

		return { ...this.getFullEnv(), ...perCallEnv };
	}

	dispose(): void {
		this._queue.dispose();
		this._eventLoopMonitor.dispose();
	}

	/**
	 * Drops in-flight commands so a later identical call spawns its own run instead of joining one that
	 * started before a change. With `repoPaths`, drops only runs whose `cwd` is one of them or inside one;
	 * without, drops every run.
	 */
	clearPendingCommands(repoPaths?: readonly string[]): void {
		if (repoPaths == null) {
			this.pendingCommands.clear();
			return;
		}

		for (const [key, { cwd }] of this.pendingCommands) {
			if (cwd == null) continue;

			if (repoPaths.some(p => arePathsEqual(cwd, p) || isDescendant(cwd, p))) {
				this.pendingCommands.delete(key);
			}
		}
	}

	/** Marks one more git command as in flight; starts the event-loop monitor on the first. */
	private beginActiveCommand(): void {
		this._activeCommandCount++;
		if (this._activeCommandCount === 1) {
			this._eventLoopMonitor.start();
		}
	}

	/** Marks a git command as finished; stops the event-loop monitor once none remain. */
	private endActiveCommand(): void {
		this._activeCommandCount--;
		if (this._activeCommandCount === 0) {
			this._eventLoopMonitor.stop();
		}
	}

	/** Formats the shared "event loop blocked" log annotation; undefined below {@link eventLoopDelayAnnotationThreshold}. */
	private formatEventLoopDelayAnnotation(sinceEpochMs: number): string | undefined {
		const delay = this._eventLoopMonitor.maxDelaySince(sinceEpochMs);
		return delay >= eventLoopDelayAnnotationThreshold ? `event loop blocked ~${delay}ms` : undefined;
	}

	private _gitLocation: GitLocation | undefined;
	private _gitLocationPromise: Promise<GitLocation> | undefined;

	private async getLocation(): Promise<GitLocation> {
		if (this._gitLocation == null) {
			const promise = (this._gitLocationPromise ??= this._locator());
			try {
				this._gitLocation = await promise;
			} catch (ex) {
				// Concurrent callers share the failure, but the next call looks again — a locator that failed once
				// (git not installed yet, a transient spawn error) must not fail every call for the process lifetime
				if (this._gitLocationPromise === promise) {
					this._gitLocationPromise = undefined;
				}
				throw ex;
			}
		}
		return this._gitLocation;
	}

	async path(): Promise<string> {
		return (await this.getLocation()).path;
	}

	async version(): Promise<string> {
		return (await this.getLocation()).version;
	}

	supports(feature: GitFeatures): boolean | Promise<boolean> {
		const version = gitFeaturesByVersion.get(feature);
		if (version == null) return true;

		return this._gitLocation != null
			? compare(fromString(this._gitLocation.version), fromString(version)) !== -1
			: this.version().then(v => compare(fromString(v), fromString(version)) !== -1);
	}

	/** The configs for a diff read of the working tree: ones that leave the index alone when this git can do so safely. */
	async getDiffReadConfigs(): Promise<readonly string[]> {
		return (await this.supports('git:diff:autoRefreshIndex:off')) ? gitConfigsDiffNoIndexRefresh : gitConfigsDiff;
	}

	supported<T extends GitFeatureOrPrefix>(feature: T): FilteredGitFeatures<T>[] | Promise<FilteredGitFeatures<T>[]> {
		function supportedCore(gitVersion: string): FilteredGitFeatures<T>[] {
			return [...gitFeaturesByVersion]
				.filter(([f, v]) => f.startsWith(feature) && compare(fromString(gitVersion), v) !== -1)
				.map(([f]) => f as FilteredGitFeatures<T>);
		}

		if (this._gitLocation == null) {
			return this.version().then(v => supportedCore(v));
		}
		return supportedCore(this._gitLocation.version);
	}

	async ensureSupports(feature: GitFeatures, prefix: string, suffix: string): Promise<void>;
	async ensureSupports(feature: GitFeatures, message: GitFeatureUnsupportedMessage): Promise<void>;
	async ensureSupports(
		feature: GitFeatures,
		prefixOrMessage: string | GitFeatureUnsupportedMessage,
		suffix?: string,
	): Promise<void> {
		const version = gitFeaturesByVersion.get(feature);
		if (version == null) return;

		const gitVersion = await this.version();
		if (compare(fromString(gitVersion), fromString(version)) !== -1) return;

		const message =
			typeof prefixOrMessage === 'function'
				? prefixOrMessage(version, gitVersion)
				: `${prefixOrMessage} requires a newer version of Git (>= ${version}) than is currently installed (${gitVersion}).${suffix}`;
		throw new Error(message);
	}

	/**
	 * Whether git may be run in `repoPath`. Trusted when the host gave no {@link GitOptions.isTrusted}; with one,
	 * only an answer of exactly `true` trusts, so a predicate that returns nothing (or anything but a boolean)
	 * refuses.
	 */
	isPathTrusted(repoPath: string): boolean {
		const isTrusted = this.options.isTrusted;
		return isTrusted == null || (isTrusted(repoPath) as unknown) === true;
	}

	/** Throws {@link WorkspaceUntrustedError}, carrying `path`, when the host refuses it */
	private assertPathTrusted(path: string): void {
		if (!this.isPathTrusted(path)) throw new WorkspaceUntrustedError(path);
	}

	/**
	 * Throws {@link WorkspaceUntrustedError} when the host refuses `cwd` (or the process's working directory when
	 * there is none) or any other path the run moves git to: a leading `-C`, a leading `--git-dir` or
	 * `--work-tree`, or `GIT_DIR` / `GIT_COMMON_DIR` / `GIT_WORK_TREE` in the run's own `env`. Runs before anything
	 * is spawned. A working directory that can't be resolved (the process's own was deleted) refuses without a path.
	 */
	private assertTrusted(
		cwd: string | undefined,
		configs: readonly (string | undefined)[] | undefined,
		args: readonly (string | undefined)[],
		env: Record<string, string | undefined> | undefined,
	): void {
		if (this.options.isTrusted == null) return;

		// Only the global options ahead of the verb move git, so a long argv costs a walk to its verb, not its length
		const { pathOverride, gitDir, workTree } = scanLeadingOptions(configs, args, false);

		let where: string;
		if (pathOverride != null && isFullyQualified(pathOverride)) {
			// Git applies `-C` before it discovers or reads anything, so where the run starts is irrelevant to it
			where = normalizePath(resolvePath(pathOverride));
			this.assertPathTrusted(where);
		} else {
			let base;
			try {
				// An empty `cwd` is spawned in the process's working directory too (global config reads pass one), and
				// a relative one resolves against it; either throws when that folder was deleted. Normalized, so the
				// host sees this path in the same form as every other path it is asked about
				base = normalizePath(resolvePath(cwd || process.cwd()));
			} catch {
				throw new WorkspaceUntrustedError();
			}
			this.assertPathTrusted(base);

			where = base;
			if (pathOverride != null) {
				where = this.resolveNotifyPath(base, pathOverride);
				if (where !== base) {
					this.assertPathTrusted(where);
				}
			}
		}

		// Git resolves these against the directory it ends up in after every `-C`. A leading option wins over the
		// environment variable, but both are asked about, so a refused one can't hide behind the other.
		if (gitDir) {
			this.assertPathTrusted(this.resolveNotifyPath(where, gitDir));
		}
		if (workTree) {
			this.assertPathTrusted(this.resolveNotifyPath(where, workTree));
		}
		if (env == null) return;

		// Every key spelling a name is asked about, not just the first: git elsewhere reads only the exact upper-case
		// name, and Node on Windows keeps whichever spelling sorts first, so no single match stands for what git sees
		for (const key of Object.keys(env)) {
			if (key.length > repositoryEnvKeyMaxLength || !repositoryEnvKeys.has(key.toUpperCase())) continue;

			const path = env[key];
			if (!path) continue;

			this.assertPathTrusted(this.resolveNotifyPath(where, path));
		}
	}

	async run(
		options: ExitCodeOnlyGitCommandOptions,
		...args: readonly (string | undefined)[]
	): Promise<GitResult<unknown>>;
	async run<T extends string | Buffer = string>(
		options: GitRunOptions,
		...args: readonly (string | undefined)[]
	): Promise<GitResult<T>>;
	async run<T extends string | Buffer = string>(
		options: GitRunOptions,
		...args: readonly (string | undefined)[]
	): Promise<GitResult<T | unknown>> {
		this.assertTrusted(options.cwd, options.configs, args, options.env);

		const runArgs = args.filter(a => a != null);
		if (!this.options.trackRefWrites) return this.runTrusted<T>(options, runArgs);

		const parsed =
			options.notify == null || options.notify === 'infer'
				? leadingCommand(options.configs?.length ? [...options.configs, ...runArgs] : runArgs)
				: undefined;
		if (parsed?.readOnly) return this.runTrusted<T>(options, runArgs, parsed);

		this.refWrites++;
		try {
			return await this.runTrusted<T>(options, runArgs, parsed);
		} finally {
			this.endRefWrite();
		}
	}

	private endRefWrite(): void {
		this.lastRefWriteAt = performance.now();
		this.refWrites--;
	}

	/** The body of {@link run} once the trust gate has passed, so a re-entry (`notify`) doesn't ask the host again */
	private async runTrusted<T extends string | Buffer = string>(
		options: GitRunOptions,
		runArgs: string[],
		parsed?: LeadingCommand,
	): Promise<GitResult<T | unknown>> {
		if (options.notify != null) {
			const pending = await this.prepareNotify(options, runArgs, parsed);
			try {
				return await this.runTrusted<T>({ ...options, notify: undefined }, runArgs);
			} finally {
				if (pending != null) {
					await this.applyNotify(pending);
				}
			}
		}

		const gitCommand = `git ${runArgs.join(' ')}`;

		// If cache is provided, use it to cache the full result. Never for a run that names `FETCH_HEAD`: a fetch can
		// rewrite it without moving any ref, and nothing clears the cache for that
		if (options.caching != null && !gitCommand.includes('FETCH_HEAD')) {
			const cachePath = options.caching.commonPath ?? options.cwd!;
			// Drop the cached (or in-flight) entry first so `getOrCreate` below always creates a fresh
			// entry with its own `AbortAggregate` — the underlying spawn can then never join an in-flight
			// run that started before this caller's own write.
			if (options.caching.force) {
				options.caching.cache.delete(cachePath, getRunKey(options.configs, gitCommand));
			}

			return options.caching.cache.getOrCreate(
				cachePath,
				getRunKey(options.configs, gitCommand),
				async (cacheable, signal) => {
					// Bind the shared spawn to the aggregate `signal` (fires only when ALL current callers
					// abort), not this-caller's `options.cancellation` — otherwise a superseded caller's
					// abort would kill the shared command and reject concurrent riders that never cancelled.
					const result = await this.runCore<T>(
						{ ...options, caching: undefined, cancellation: signal ?? options.cancellation },
						runArgs,
						gitCommand,
					);
					// Never cache a result that isn't a genuine command outcome. Under `errors: 'ignore'` a
					// cancelled/aborted run RESOLVES an empty result, which — left cached — would be served as a
					// real empty result for the full TTL (e.g. a valid merge-base read back as "none").
					// Invalidate on anything that isn't an answer, or whenever the aggregate signal aborted,
					// so the entry self-evicts instead of poisoning later callers.
					//
					// An answer is a clean exit, or an exit the caller listed in `expectedExitCodes`, which
					// `runCore` resolves as `exited` under every `errors` mode. Any other non-zero exit stays
					// uncached: nothing says it is stable, and it may be a failure that a retry clears.
					//
					// `status !== 'exited'` is what catches the case a bare `exitCode` check cannot. A swallowed
					// `GitWarnings` match used to report `exitCode: 0` UNCONDITIONALLY — the old code read it off
					// a `result` that is only ever assigned on the non-throwing path, so it was always the `?? 0`
					// fallback — which meant `exitCode !== 0` could never fire and every swallowed failure was
					// cached. A `warned` result now carries git's real code, so it's the status, not the code,
					// that has to do the work here.
					const exitCode = result.exitCode;
					const answered =
						result.completion.status === 'exited' &&
						exitCode != null &&
						(exitCode === 0 || options.expectedExitCodes?.includes(exitCode) === true);
					if (!answered || signal?.aborted) {
						cacheable.invalidate();
					}
					return result;
				},
				// Forward this caller's cancellation so `getOrCreate` races each caller's own wait — an
				// aborting caller rejects only itself, leaving the shared work (and its riders) intact.
				{ ...options.caching.options, cancellation: options.cancellation },
			);
		}

		return this.runCore<T>(options, runArgs, gitCommand);
	}

	/**
	 * Works out, before a `notify`-flagged {@link run} spawns, what it announces once it settles — `undefined` unless
	 * both `notify` and a {@link bindChangeNotifier bound} notifier are present, so an unflagged caller pays nothing.
	 * A verb that moves only HEAD's branch reads HEAD here, since the run may move it.
	 */
	private async prepareNotify(
		options: GitRunOptions,
		args: readonly string[],
		parsed?: LeadingCommand,
	): Promise<PendingNotify | undefined> {
		const notify = options.notify;
		if (notify == null || this._changeNotifier == null || options.cwd == null) return undefined;

		// The argv git sees, which `options.configs` (a `-c`, or even a `-C`) leads
		const argv = options.configs?.length ? [...options.configs, ...args] : args;
		if (notify !== 'infer') {
			// The caller decided exactly what changed; still resolve WHERE it changed the same way `infer`
			// does, since the caller may have passed its own `-C` in the argv.
			return { cwd: options.cwd, pathOverride: leadingCommand(argv).pathOverride, changes: notify };
		}

		let command = this._classify(argv, parsed);
		if (command == null) return undefined; // read-only or object-store-only — nothing to announce

		if (command.worktreePaths != null && command.changes.includes('worktrees')) {
			command = await this.withoutIgnoredWorktrees(
				command,
				command.worktreePaths,
				this.resolveNotifyPath(options.cwd, command.pathOverride),
			);
			if (command == null) return undefined;
		}

		const headBefore =
			command.movesHeadBranch && this._headReader != null
				? await this.readHead(this.resolveNotifyPath(options.cwd, command.pathOverride))
				: undefined;
		return { cwd: options.cwd, command: command, headBefore: headBefore };
	}

	/** Announces what {@link prepareNotify} worked out, once the run has settled */
	private async applyNotify(pending: PendingNotify): Promise<void> {
		if (!('command' in pending)) {
			this._changeNotifier?.([this.resolveNotifyPath(pending.cwd, pending.pathOverride)], pending.changes);
			return;
		}

		const command = pending.command;
		const ranIn = this.resolveNotifyPath(pending.cwd, command.pathOverride);
		let changes = command.changes;
		let sharedChanges = command.sharedChanges;
		const refs = [...(command.refs ?? [])];
		if (command.movesHeadBranch && this._headReader != null) {
			const moved = getMovedHead(pending.headBefore, await this.readHead(ranIn));
			if (moved === 'detached') {
				// A detached HEAD moving moves no branch
				changes = changes.filter(c => c !== 'heads');
				sharedChanges = sharedChanges.filter(c => c !== 'heads');
				// Nothing else changed, and announcing `[]` would reset everything
				if (!changes.length) return;
			} else if (moved != null && changes.includes('heads') && !refs.includes(moved.branch)) {
				refs.push(moved.branch);
			}
		}

		const notifier = this._changeNotifier;
		if (notifier == null) return;

		let named: NamedRefs | undefined;
		if (refs.length) {
			named = command.configConfinedToRefs ? { refs: refs, configConfinedToRefs: true } : { refs: refs };
		}

		// A `-C`-scoped write also changes what the caller's own `cwd` sees when both share a `.git`: a branch,
		// tag or stash it wrote. The target may be a worktree the cache never registered, so its eviction can't be
		// trusted to reach `cwd`; announce the shared kinds there too, and only those. A write it can't classify
		// (`[]`) resets both, since what it shares is unknown.
		const cwd = normalizePath(pending.cwd);
		if (command.pathOverride != null && cwd !== ranIn && (sharedChanges.length || !changes.length)) {
			if (sharedChanges.length === changes.length) {
				notifier([ranIn, cwd], changes, undefined, named);
			} else {
				notifier([ranIn], changes, [cwd], named);
			}
			return;
		}

		notifier([ranIn], changes, undefined, named);
	}

	/**
	 * `command` without its `worktrees` and `worktreeHead` changes when every worktree it acts on lies under a folder
	 * whose worktrees are ignored, read before the run while the tree it runs in surely exists; `undefined` when nothing
	 * else is left to announce, since announcing `[]` would reset everything. Git first matches an argument against the
	 * trailing path components of every worktree, so a relative one may name a worktree outside those folders whatever
	 * it resolves to, and keeps the change.
	 */
	private async withoutIgnoredWorktrees(
		command: CommandChanges,
		worktreePaths: readonly string[],
		ranIn: string,
	): Promise<CommandChanges | undefined> {
		const reader = this._ignoredWorktreeRootsReader;
		if (reader == null || !worktreePaths.every(p => isAbsolute(p))) return command;

		let roots: readonly string[] | undefined;
		try {
			roots = await reader(ranIn);
		} catch {}
		if (!roots?.length) return command;

		// Resolved as git resolves them, so a `..` segment can't lead a path that only starts under a folder out of it
		const resolved = worktreePaths.map(p => normalizePath(resolvePath(ranIn, p)));
		if (!resolved.every(p => roots.some(root => isDescendant(p, root)))) return command;

		const changes = command.changes.filter(c => c !== 'worktrees' && c !== 'worktreeHead');
		if (!changes.length) return undefined;

		return {
			...command,
			changes: changes,
			sharedChanges: command.sharedChanges.filter(c => c !== 'worktrees' && c !== 'worktreeHead'),
		};
	}

	/** HEAD of `path` through the {@link bindHeadReader bound} reader, or `undefined` when it can't be read */
	private async readHead(path: string): Promise<HeadState> {
		try {
			return await this._headReader?.(path);
		} catch {
			return undefined;
		}
	}

	private resolveNotifyPath(cwd: string, pathOverride: string | undefined): string {
		return normalizePath(pathOverride != null ? resolvePath(cwd, pathOverride) : cwd);
	}

	private async runCore<T extends string | Buffer>(
		options: GitRunOptions,
		args: string[],
		gitCommand: string,
	): Promise<GitResult<T | unknown>> {
		const start = hrtime();
		const startEpochMs = Date.now();

		gitCommand = `[${options.cwd}] ${gitCommand}`;
		const {
			beforeIndexLockRetry,
			cancellation,
			configs,
			correlationKey,
			onSpawn,
			errors: errorHandling,
			encoding,
			expectedExitCodes,
			indexLockWait,
			runLocally: _,
			selfMaintenance,
			slownessCategory,
			...opts
		} = options;

		// A run's own timeout holds even when the default is disabled (0), so an unrequested background run stays capped
		const runTimeout = opts.timeout ?? this.options.gitTimeout ?? defaultGitTimeout;
		const runOpts: Mutable<RunOptions> = {
			...opts,
			timeout: runTimeout === 0 ? undefined : runTimeout,
			encoding: (encoding ?? 'utf8') === 'utf8' ? 'utf8' : 'buffer',
			decode: this.options.decode,
			env: this.buildEnv(options.env),
			quiet: errorHandling === 'ignore',
			spawn: this.options.spawn,
		};

		// A run fed its own stdin or per-call env is never shared: the same argv can answer differently for
		// each (a temporary index through `GIT_INDEX_FILE`, config injected through `GIT_CONFIG_*`). Nor is one
		// carrying a retry hook, since the check it makes is that caller's own. Nor one answering raw bytes: a caller
		// may transfer the buffer's memory to a worker, which would empty every other caller's copy.
		const unshared =
			options?.stdin != null ||
			(options?.env != null && Object.keys(options.env).length > 0) ||
			beforeIndexLockRetry != null ||
			encoding === 'buffer';
		const cacheKey = `${correlationKey !== undefined ? `${correlationKey}:` : ''}${
			unshared ? `${unsharedRunCounter.next()}:` : ''
		}${encoding != null && encoding !== 'utf8' ? `${encoding}:` : ''}${cancellation != null ? `${getAbortSignalId(cancellation)}:` : ''}${
			indexLockWait != null ? `indexLockWait=${indexLockWait}:` : ''
		}${getRunKey(configs, gitCommand)}`;

		// When the subprocess actually started — `start` includes GitQueue wait, which is congestion rather
		// than anything the repository did. Stays undefined for a dedup rider or a command aborted while queued.
		let execStart: ReturnType<typeof hrtime> | undefined;
		// What the caller's retry hook threw. It is the caller's own failure, so it must reach them as thrown
		// rather than be classified like a git failure below.
		let hookFailure: { error: unknown } | undefined;
		let waiting;
		let promise: Promise<RunResult<string | Buffer>>;
		// Before the run is registered: with git not located nothing would ever settle it for an identical call after this
		const gitPath = await this.path();
		const pending = this.pendingCommands.get(cacheKey);
		if (pending == null) {
			waiting = false;

			// Create a deferred promise and store it immediately to prevent duplicate commands
			// Note: the cancellation signal is part of the dedup key — calls with different AbortSignals are not deduplicated
			const deferred = defer<RunResult<string | Buffer>>();
			promise = deferred.promise;
			const command: PendingCommand = {
				cwd: options.cwd,
				promise: promise,
				spawned: false,
				spawnListeners: onSpawn != null ? [onSpawn] : [],
			};
			this.pendingCommands.set(cacheKey, command);

			// A write to the index takes `index.lock` and fails at once if another process holds it, so these
			// runs queue behind one another per checkout and retry briefly when something outside still beats
			// them to it. A temporary index (`GIT_INDEX_FILE`) has a lock of its own, so it never joins the order.
			const writesIndex = isIndexWriteCommand(args);
			const checkoutKey =
				writesIndex && options.cwd != null && runOpts.env?.GIT_INDEX_FILE == null
					? this.resolveNotifyPath(options.cwd, leadingCommand(args).pathOverride)
					: undefined;

			// Fixes https://github.com/gitkraken/vscode-gitlens/issues/73 & https://github.com/gitkraken/vscode-gitlens/issues/161
			// See https://stackoverflow.com/questions/4144417/how-to-handle-asian-characters-in-file-names-in-git-on-os-x
			args.unshift('-c', 'core.quotepath=false', '-c', 'color.ui=false', ...(configs ?? emptyArray));

			if (process.platform === 'win32') {
				args.unshift('-c', 'core.longpaths=true');
			}

			if (cancellation != null) {
				runOpts.cancellation = cancellation;
			}

			// Determine command priority:
			// Priority resolution:
			// 1. Explicit priority from options (highest precedence)
			// 2. Inferred from command type (only downgrades expensive commands to Background)
			const priority = options.priority ?? inferGitCommandPriority(args);

			// Execute through the queue (interactive/normal run immediately, background is throttled)
			const spawnQueued = () =>
				this._queue.run(
					priority,
					() => {
						execStart = hrtime();
						// A lock retry spawns again, but the run has already started
						if (!command.spawned) {
							command.spawned = true;
							notifySpawned(command.spawnListeners.splice(0));
						}
						return this._runSpawn<T>(gitPath, args, encoding ?? 'utf8', runOpts);
					},
					cancellation,
				);
			// The retry wraps the spawn itself, before any `errors` mode turns a failure into a result or a
			// throw, because only the raw `RunError` carries the stderr that says the lock was held. It re-queues
			// each attempt, so waiting between them doesn't hold a queue slot.
			// A config write likewise fails at once on a held `<file>.lock`. Reads never produce that failure, so
			// the retry costs them nothing, and one wrap covers both `errors` modes.
			const beforeRetry =
				beforeIndexLockRetry != null
					? async (lockError: Error) => {
							try {
								await beforeIndexLockRetry(lockError);
							} catch (ex) {
								// The lock error thrown back only declines the retry, leaving the lock failure as the result
								if (ex !== lockError) {
									hookFailure = { error: ex };
								}
								throw ex;
							}
						}
					: undefined;
			const spawnWithRetry = writesIndex
				? () =>
						retryWhileIndexLocked(
							spawnQueued,
							cancellation,
							beforeRetry,
							indexLockWait === 'extended' ? extendedIndexLockRetryDelays : indexLockRetryDelays,
						)
				: isConfigCommand(args)
					? () => retryWhileConfigLocked(spawnQueued, cancellation)
					: spawnQueued;
			void (
				checkoutKey != null
					? this._indexWrites.run(checkoutKey, cancellation, spawnWithRetry)
					: spawnWithRetry()
			)
				.then(deferred.fulfill, (e: unknown) => deferred.cancel(e instanceof Error ? e : new Error(String(e))))
				.finally(() => {
					// A clear may have dropped this run and a later identical call registered its own under the key
					if (this.pendingCommands.get(cacheKey)?.promise === deferred.promise) {
						this.pendingCommands.delete(cacheKey);
					}
				})
				.catch(() => {});
		} else {
			waiting = true;
			promise = pending.promise;
			if (onSpawn != null) {
				if (pending.spawned) {
					notifySpawned([onSpawn]);
				} else {
					pending.spawnListeners.push(onSpawn);
				}
			}
			Logger.trace(`${formatLoggableScopeBlock('GIT')} ${gitCommand} \u00b7 awaiting existing call...`);
		}

		// Placed HERE, not at the top of the method — every path from this point flows through the
		// `finally` below, so the active count can't leak if setup (e.g. locating git) throws.
		this.beginActiveCommand();

		let exception: Error | undefined;
		let result;
		try {
			result = await promise;
			// A normal `runSpawn` only resolves on a clean exit — `code !== 0 || signal` rejects — but the
			// `exitCodeOnly` overload resolves unconditionally, INCLUDING for a signalled run (no code, partial
			// or absent stdout). Coercing that to `0` would report a killed command as a clean success, so
			// classify it as the failure it is.
			if (result.exitCode == null) {
				// SIGTERM groups with cancellations here exactly as it does on the reject path — `failed`/`signal`
				// is for every OTHER signal. Only `exitCodeOnly` reaches this: a native spawn `timeout` fires
				// `close(null, 'SIGTERM')` with no `error` event, so it resolves instead of rejecting (a caller
				// abort never does — `'error'` rejects first). Throwing hands it to the catch below, which owns
				// the ABORTED log and the `onAborted` hook — neither of which a branch here would fire.
				if (result.signal === 'SIGTERM') {
					throw new CancelledRunError(
						gitCommand,
						true,
						undefined,
						result.signal,
						result.killed ? 'timeout' : 'unknown',
					);
				}

				return {
					stdout: result.stdout,
					stderr: result.stderr,
					completion: {
						status: 'failed',
						reason: result.signal != null ? 'signal' : 'unstarted',
						error: new Error(
							`Command terminated without an exit code${result.signal != null ? ` (${result.signal})` : ''}`,
						),
					},
				};
			}

			return {
				stdout: result.stdout,
				stderr: result.stderr,
				exitCode: result.exitCode,
				completion: { status: 'exited', code: result.exitCode },
			};
		} catch (ex) {
			if (hookFailure != null) {
				exception =
					hookFailure.error instanceof Error ? hookFailure.error : new Error(String(hookFailure.error));
				if (typeof hookFailure.error === 'object' && hookFailure.error != null) {
					runHookFailures.add(hookFailure.error);
				}

				throw hookFailure.error;
			}

			if (expectedExitCodes?.length && ex instanceof RunError && !(ex instanceof CancelledRunError)) {
				const code = toExitCode(ex.code);
				if (code != null && expectedExitCodes.includes(code)) {
					return {
						stdout: ex.stdout,
						stderr: ex.stderr,
						exitCode: code,
						completion: { status: 'exited', code: code },
					};
				}
			}

			let cancellationReason: GitRunCancellation = 'unknown';
			if (ex instanceof CancelledRunError) {
				const duration = getDurationMilliseconds(start);
				const timeout = runOpts.timeout ?? 0;
				cancellationReason =
					ex.reason !== 'unknown' ? ex.reason : cancellation?.aborted ? 'aborted' : 'unknown';
				const reason = cancellationReason === 'aborted' ? 'cancellation' : cancellationReason;

				// A stalled event loop can leave a command looking timed out when it merely never got its exit
				// event delivered in time \u2014 surface the same signal here so it isn't misread as a real timeout.
				const loopDelayAnnotation = this.formatEventLoopDelayAnnotation(startEpochMs);
				const loopDelayText = loopDelayAnnotation != null ? ` \u00b7 ${loopDelayAnnotation}` : '';

				Logger.warn(
					`${formatLoggableScopeBlock('GIT')} ${gitCommand} \u00b7 ABORTED after ${duration}ms (${reason})${loopDelayText}`,
				);
				this.options.hooks?.onAborted?.({
					operation: gitCommand,
					reason: reason,
					duration: duration,
					timeout: timeout,
				});
			}

			if (errorHandling === 'ignore') {
				if (ex instanceof RunError) {
					const code = toExitCode(ex.code);

					return {
						stdout: ex.stdout,
						stderr: ex.stderr,
						...(code != null ? { exitCode: code } : {}),
						completion:
							ex instanceof CancelledRunError
								? { status: 'cancelled', reason: cancellationReason, error: ex }
								: code != null
									? { status: 'exited', code: code }
									: {
											status: 'failed',
											// A signal means it ran and was killed (partial `stdout` may exist);
											// no signal and no numeric code means it never got that far.
											reason: ex.signal != null ? 'signal' : 'unstarted',
											error: ex,
										},
					};
				}

				// No cancellation branch here: `CancelledRunError extends RunError`, so reaching this at all
				// proves `ex` is neither.
				return {
					stdout: '',
					stderr: undefined,
					completion: {
						status: 'failed',
						// No `RunError` means no process was ever spawned — a queue rejection or a
						// failure before `spawn` returned. (Not an untrusted workspace: `run` refuses
						// those up front, so they never reach this catch.)
						reason: 'unstarted',
						error: ex instanceof Error ? ex : new Error(String(ex)),
					},
				};
			}

			// The queue refuses an already-aborted signal, or drops a command aborted while it waited, by
			// rejecting with the signal's own reason; that never reached a spawn, so it isn't a `RunError`,
			// and wrapping it as a `GitError` would make a cancellation read as the command failing.
			if (ex instanceof CancelledRunError) {
				exception = new CancellationError(ex, cancellationReason);
			} else if (!(ex instanceof RunError) && cancellation?.aborted) {
				exception = new CancellationError(ex instanceof Error ? ex : undefined, 'aborted');
			} else {
				exception = new GitError(ex);
			}
			if (errorHandling === 'throw') throw exception;

			// Rethrows unless the message matches a `GitWarnings` pattern, in which case it logs and returns the
			// key that matched. Capture the error first — `exception` is cleared to keep it out of the `finally`
			// log, but the result still needs to carry it.
			const swallowed = exception;
			const warning = defaultExceptionHandler(exception, options.cwd, start);
			exception = undefined;
			// The command did NOT produce this empty stdout — a warning was swallowed. Say so, or the caller
			// can't tell a genuinely empty answer (`noCommits`) from a read that never happened
			// (`notARepository`).
			//
			// The process DID exit though (a warning is only ever swallowed for a non-zero exit), so report the
			// code.
			const code = toExitCode(swallowed instanceof GitError ? swallowed.exitCode : undefined);

			// No `stderr`: it belongs to the error here. The top-level field is the channel for runs that
			// completed WITHOUT one (`exited` carries no error, so a successful command's stderr has nowhere
			// else to go) — a swallowed warning always has a `GitError`, and it carries the stderr. Reading
			// `result?.stderr` would be dead anyway: `result` is only assigned on the non-throwing path.
			return {
				stdout: '',
				...(code != null ? { exitCode: code } : {}),
				completion: { status: 'warned', warning: warning, error: swallowed },
			};
		} finally {
			this.logGitCommandComplete(
				gitCommand,
				exception,
				getDurationMilliseconds(start),
				// 0 when the subprocess never started — there is no execution time to attribute. Also 0 for
				// GitLens's own maintenance work, which is slow by design and must not read as repo slowness.
				execStart == null || selfMaintenance ? 0 : getDurationMilliseconds(execStart),
				waiting,
				options.cwd,
				args,
				slownessCategory,
				startEpochMs,
			);
			this.endActiveCommand();
		}
	}

	async *stream(options: GitSpawnOptions, ...args: readonly (string | undefined)[]): AsyncGenerator<string> {
		this.assertTrusted(options.cwd, options.configs, args, options.env);

		const start = hrtime();
		const startEpochMs = Date.now();
		const streamId = uniqueCounterForStream.next();

		const { configs, stdin, stdinEncoding, cancellation, encoding, slownessCategory, cwd, timeout } = options;
		const runArgs = args.filter(a => a != null);

		const spawnOpts: ProcessSpawnOptions = {
			// Unless provided, ignore stdin and leave default streams for stdout and stderr
			stdio: [stdin ? 'pipe' : 'ignore', null, null],
			cwd: cwd,
			env: this.buildEnv(options.env),
			// 0 disables it, which the spawner contract spells as absent
			timeout: timeout === 0 ? undefined : timeout,
			signal: cancellation,
		};

		const gitCommand = `(spawn) [${cwd}] git ${runArgs.join(' ')}`;

		// Fixes https://github.com/gitkraken/vscode-gitlens/issues/73 & https://github.com/gitkraken/vscode-gitlens/issues/161
		// See https://stackoverflow.com/questions/4144417/how-to-handle-asian-characters-in-file-names-in-git-on-os-x
		runArgs.unshift('-c', 'core.quotepath=false', '-c', 'color.ui=false', ...(configs ?? emptyArray));

		if (process.platform === 'win32') {
			runArgs.unshift('-c', 'core.longpaths=true');
		}

		const command = await this.path();
		const potentialWrite = this.options.trackRefWrites === true && !leadingCommand(runArgs).readOnly;
		const proc = (this.options.spawn ?? spawnProcess)(command, runArgs, spawnOpts);
		if (potentialWrite) {
			this.refWrites++;
			proc.once('close', () => this.endRefWrite());
		}

		if (stdin) {
			endStdin(proc.stdin, stdin, stdinEncoding);
		}

		let exception: Error | undefined;

		const promise = new Promise<void>((resolve, reject) => {
			const stderrChunks: string[] = [];
			if (proc.stderr) {
				proc.stderr?.setEncoding('utf8');
				proc.stderr.on('data', chunk => stderrChunks.push(chunk));
			}

			proc.once('error', ex => {
				if (ex?.name === 'AbortError') return;

				exception = new GitError(ex);
			});
			proc.once('close', (code, signal) => {
				if (code === 0) {
					resolve();
					return;
				}

				if (signal === 'SIGTERM') {
					// Rejected as `run` rejects a killed process; output cut short must not read as complete. Only
					// the caller's abort and the time limit kill it from here (`killed`); any other SIGTERM came
					// from outside
					const reason = cancellation?.aborted ? 'aborted' : proc.killed ? 'timeout' : 'unknown';
					reject(
						new CancellationError(
							new CancelledRunError(proc.spawnargs.join(' '), true, code ?? undefined, signal, reason),
							reason,
						),
					);
					return;
				}

				// If the caller didn't read the complete stream, just resolve
				if (
					signal === 'SIGPIPE' ||
					code === 141 /* SIGPIPE */ ||
					(code === 128 && stderrChunks.some(c => c.includes('Connection reset by peer')))
				) {
					resolve();
					return;
				}

				const stderr = stderrChunks.join('').trim();
				reject(
					new GitError(
						new RunError(
							{
								message: `Error (${code}): ${stderr || 'Unknown'}`,
								cmd: proc.spawnargs.join(' '),
								killed: proc.killed,
								code: proc.exitCode,
							},
							'',
							stderr,
						),
					),
				);
			});
		});
		// The process can end while the consumer holds a chunk, a turn or more before the `finally` below awaits this;
		// that await still delivers the rejection
		void promise.catch(() => {});

		let cleanedUp = false;
		const cleanup = () => {
			if (cleanedUp) return;

			cleanedUp = true;

			try {
				proc.removeAllListeners();
			} catch {}
			// Streaming spawns directly, with no GitQueue wait to exclude. It isn't pure subprocess time
			// either — the generator applies backpressure, so a slow consumer stalls the pipe and inflates
			// this — but there's no separate signal to measure here.
			const duration = getDurationMilliseconds(start);
			this.logGitCommandComplete(
				gitCommand,
				exception,
				duration,
				duration,
				false,
				cwd,
				runArgs,
				slownessCategory,
				startEpochMs,
				streamId,
			);
			this.endActiveCommand();
		};

		// Placed HERE, not at the top of the method — every path from this point reaches `cleanup()`
		// (the `finally` below, or the generator-close return), so the active count can't leak if
		// setup (e.g. locating git) throws.
		this.beginActiveCommand();

		// Set while the consumer holds a chunk: if it closes the generator there, it has stopped reading by choice
		let consumerLeft = false;

		try {
			this.logGitCommandStart(gitCommand, streamId);

			try {
				// Only a host spawner can leave it out; reading no output as empty would pass for a clean answer
				if (proc.stdout == null) throw new Error(`'${command}' was spawned without a stdout pipe`);

				const enc = encoding ?? 'utf8';
				if (enc === 'utf8' || enc === 'binary' || enc === 'buffer') {
					proc.stdout.setEncoding(enc === 'buffer' ? 'utf8' : enc);
					for await (const chunk of proc.stdout) {
						consumerLeft = true;
						yield chunk;

						consumerLeft = false;
					}
				} else {
					// Non-UTF-8 encoding: collect raw buffers and decode at the end.
					// Streaming decode is unsafe because chunk boundaries can split
					// multi-byte sequences in the source encoding.
					const decode = this.options.decode;
					if (decode == null) {
						throw new Error(
							`Non-UTF-8 encoding '${enc}' requested for stream but no decode function configured`,
						);
					}

					const buffers: Buffer[] = [];
					for await (const chunk of proc.stdout) {
						buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
					}
					const decoded = await decode(Buffer.concat(buffers), { encoding: enc });
					consumerLeft = true;
					yield decoded;

					consumerLeft = false;
				}
			} finally {
				// This await MUST be in this inner finally block to ensure the child process close event completes
				// before we call removeAllListeners() in the outer finally. When consumers break early from the
				// async generator (e.g., reading only the first chunk), the git process receives SIGPIPE and triggers
				// the close handler asynchronously. Without awaiting here, removeAllListeners() would execute before
				// the close handler finishes, causing a race condition and potential resource leaks.
				await promise.catch((ex: unknown) => {
					// A consumer that stopped reading took what it wanted, even when it (or its caller) aborted the
					// signal as it left, or git ran on until its time limit killed it; failing its `break`, or the
					// `return()` a disposer fires without waiting, would only surface an error nobody handles. Every
					// kill rejects as a cancellation (above), while a git error still fails it
					if (consumerLeft && isCancellationError(ex)) return;

					throw ex;
				});
			}
		} catch (ex) {
			exception = ex;
			throw ex;
		} finally {
			cleanup();
		}

		// Ensure cleanup happens immediately when the generator is explicitly closed (e.g., via break or return)
		// This is called by JavaScript when the generator is abandoned, ensuring logGitCommand is called
		// synchronously rather than waiting for garbage collection.
		// oxlint-disable-next-line typescript/no-meaningless-void-operator
		return void cleanup();
	}

	/**
	 * Resolves the git dir (and common dir, for a linked worktree) of `cwd`.
	 *
	 * Resolves `undefined` when `cwd` is not in a repository: git reported so, or `cwd` doesn't exist. Any
	 * other failure (unsafe ownership, a timeout or cancellation, a missing git binary) rejects.
	 */
	async rev_parse__git_dir(cwd: string): Promise<{ path: string; commonPath?: string } | undefined> {
		let result;
		try {
			result = await this.run({ cwd: cwd, errors: 'throw' }, 'rev-parse', '--git-dir', '--git-common-dir');
		} catch (ex) {
			if (ex instanceof GitError && GitWarnings.notARepository.test(ex.stderr ?? '')) return undefined;
			// A missing `cwd` fails the spawn itself (ENOENT) before git can say anything about it
			if (!(await fsExists(cwd))) return undefined;
			throw ex;
		}
		if (!result.stdout) return undefined;

		// Keep trailing spaces which are part of the directory name
		let [dotGitPath, commonDotGitPath] = result.stdout.split('\n').map(r => r.trimStart());

		// Make sure to normalize: https://github.com/git-for-windows/git/issues/2478

		if (!isAbsolute(dotGitPath)) {
			dotGitPath = joinPaths(cwd, dotGitPath);
		}
		dotGitPath = normalizePath(dotGitPath);

		if (commonDotGitPath) {
			if (!isAbsolute(commonDotGitPath)) {
				commonDotGitPath = joinPaths(cwd, commonDotGitPath);
			}
			commonDotGitPath = normalizePath(commonDotGitPath);

			return { path: dotGitPath, commonPath: commonDotGitPath !== dotGitPath ? commonDotGitPath : undefined };
		}

		return { path: dotGitPath };
	}

	/**
	 * `[]` when git says `cwd` isn't a repository it can use, or `cwd` is a file; a missing `cwd` answers for the nearest
	 * folder above it. Rejects when git gives no answer (see {@link isGitAnswer}), which says nothing about `cwd`.
	 */
	async rev_parse__show_toplevel(cwd: string): Promise<[safe: true, repoPath: string] | [safe: false] | []> {
		let result;

		if (!this.isPathTrusted(cwd)) {
			// Check if the folder is a bare clone: if it has a file named HEAD && `rev-parse --show-cdup` is empty
			if (await fsExists(joinPaths(cwd, 'HEAD'))) {
				try {
					result = await this.run(
						{ cwd: cwd, errors: 'throw', configs: ['-C', cwd] },
						'rev-parse',
						'--show-cdup',
					);
					if (!result.stdout.trim()) {
						Logger.warn(`Skipping (untrusted workspace); bare clone repository detected in '${cwd}'`);
						return emptyArray as [];
					}
				} catch {
					// If this throws, we should be good to open the repo (e.g. HEAD doesn't exist)
				}
			}
		}

		try {
			result = await this.run({ cwd: cwd, errors: 'throw' }, 'rev-parse', '--show-toplevel');
			// Make sure to normalize: https://github.com/git-for-windows/git/issues/2478
			// Keep trailing spaces which are part of the directory name
			return !result.stdout
				? (emptyArray as [])
				: [true, normalizePath(result.stdout.trimStart().replace(trailingNewlineRegex, ''))];
		} catch (ex) {
			if (ex instanceof WorkspaceUntrustedError) return emptyArray as [];
			if (!(ex instanceof GitError)) throw ex;
			// A `cwd` that's missing or not a folder fails the spawn itself, before git can say anything about it
			if (!isGitAnswer(ex) && (await isFolder(cwd))) throw ex;

			const unsafeMatch = GitErrors.unsafeRepository.exec(ex.stderr ?? '');
			if (unsafeMatch != null) {
				Logger.warn(
					`Skipping; unsafe repository detected in '${unsafeMatch[1] || unsafeMatch[2]}'; run '${
						unsafeMatch[3]
					}' to allow it`,
				);
				return [false];
			}

			const inDotGit = GitWarnings.mustRunInWorkTree.test(ex.stderr ?? '');
			// Check if we are in a bare clone
			if (inDotGit && this.isPathTrusted(cwd)) {
				result = await this.run({ cwd: cwd, errors: 'ignore' }, 'rev-parse', '--is-bare-repository');
				throwIfUnanswered(result);

				if (result.stdout.trim() === 'true') {
					const result = await this.rev_parse__git_dir(cwd).catch((ex: unknown) => {
						if (isGitAnswer(ex)) return undefined;

						throw ex;
					});
					const repoPath = result?.commonPath ?? result?.path;
					if (repoPath?.length) {
						const workTree = await this.rev_parse__work_tree_of_git_dir(repoPath);
						return [true, workTree ?? repoPath];
					}
				}
			}

			if (inDotGit || (ex.original as NodeJS.ErrnoException)?.code === 'ENOENT') {
				// If the `cwd` doesn't exist, walk backward to see if any parent folder exists
				let exists = inDotGit ? false : await fsExists(cwd);
				if (!exists) {
					do {
						const parent = dirname(cwd);
						if (parent === cwd || parent.length === 0) return emptyArray as [];

						cwd = parent;
						exists = await fsExists(cwd);
					} while (!exists);

					return this.rev_parse__show_toplevel(cwd);
				}
			}
			return emptyArray as [];
		}
	}

	/**
	 * Returns the working tree in `gitDir`'s parent folder that uses `gitDir` as its git dir, if any. Rejects when git
	 * gives no answer (see {@link isGitAnswer}), rather than calling `gitDir` a bare repository.
	 * Inside the git dir of a non-bare repo whose config lacks `core.bare`, git guesses the repo is bare
	 */
	async rev_parse__work_tree_of_git_dir(gitDir: string): Promise<string | undefined> {
		const parent = dirname(gitDir);
		if (parent === gitDir) return undefined;
		// A trusted bare repository can sit in a folder the host refuses; git isn't run there, and no working tree of
		// its own is the bare answer
		if (!this.isPathTrusted(parent)) return undefined;

		// A bare repo's parent fails `--show-toplevel`, or belongs to some other repo's git dir
		const result = await this.run({ cwd: parent, errors: 'ignore' }, 'rev-parse', '--show-toplevel', '--git-dir');
		throwIfUnanswered(result);

		const [toplevel, parentGitDir] = result.stdout.split('\n').map(r => r.trimStart());
		if (!toplevel || !parentGitDir) return undefined;

		if (!arePathsEqual(isAbsolute(parentGitDir) ? parentGitDir : joinPaths(parent, parentGitDir), gitDir)) {
			return undefined;
		}

		return normalizePath(toplevel);
	}

	private logGitCommandStart(command: string, id: number): void {
		Logger.info(`${formatLoggableScopeBlock(`GIT:\u2192${id}`)} ${command} \u00b7 starting...`);
		this.options.logger?.info(`${formatLoggableScopeBlock(`\u2192${id}`, '')} ${command} \u2022 starting...`);
	}

	private logGitCommandComplete(
		command: string,
		ex: Error | undefined,
		duration: number,
		/** Subprocess-only duration (excludes GitQueue wait); 0 when it never ran. */
		execDuration: number,
		waiting: boolean,
		cwd: string | undefined,
		args: readonly (string | undefined)[] | undefined,
		slownessCategory: GitHealthSlownessCategory | undefined,
		startEpochMs: number,
		id?: number,
	): void {
		const slow = duration > slowCallWarningThreshold;

		const annotations: string[] = [];
		if (slow) {
			annotations.push('slow');
		}

		if (waiting) {
			annotations.push('waiting');
		} else if (execDuration > 0) {
			// Dedup riders (`waiting`) and never-started commands (`execDuration === 0`) have no queue
			// wait of their own to report.
			const queued = duration - execDuration;
			if (queued >= queueWaitAnnotationThreshold) {
				annotations.push(`queued ${queued}ms`);
			}
		}

		// `hrtime` spans don't correlate with the monitor's wall-clock ring, so the lookup needs the
		// command's own start time — only worth measuring once the command is already slow. Whole-call
		// window on purpose: the annotation explains the TOTAL duration this log line reports.
		if (slow) {
			const loopDelayAnnotation = this.formatEventLoopDelayAnnotation(startEpochMs);
			if (loopDelayAnnotation != null) {
				annotations.push(loopDelayAnnotation);
			}
		}

		const status = annotations.length > 0 ? ` (${annotations.join(', ')})` : '';

		// The health signal is gated on the SUBPROCESS time, not the total: time spent queued behind other
		// git work is congestion, not repository slowness, and counting it would let a busy queue (including
		// our own background maintenance holding slots) manufacture the evidence that recommends more
		// maintenance. Logging keeps the total — the wait is exactly what you want to see when diagnosing.
		//
		// A deduplicated rider (`waiting`) shares the executed command's duration, so counting it too
		// would double-count a single slow subprocess — fire only for the command that actually ran.
		// Guarded: this runs inside the command's `finally`, so a hook throw would otherwise replace
		// the command's real result/error for the caller.
		if (execDuration > slowCallWarningThreshold && !waiting) {
			// Scoped to the SUBPROCESS window, matching the hook's `duration`: `duration - execDuration`
			// is the queue wait, and a stall while queued is congestion, not the command's own signal
			// (same reasoning as the `execDuration` gate above). The subprocess ends at log time, so it
			// started `duration - execDuration` after the call did.
			const execEventLoopDelay = this._eventLoopMonitor.maxDelaySince(startEpochMs + (duration - execDuration));
			try {
				this.options.hooks?.onSlowCommand?.({
					operation: args != null ? getPrimaryGitCommand(args) : undefined,
					cwd: cwd,
					duration: execDuration,
					eventLoopDelay: execEventLoopDelay,
					slownessCategory: slownessCategory,
				});
			} catch {}
		}

		const exMessage = ex != null ? withoutTrace2EventLines(ex.message) : undefined;
		if (ex != null) {
			Logger.error(
				undefined,
				`${formatLoggableScopeBlock(id ? `GIT:\u2190${id}` : 'GIT')} ${command} \u00b7 ${
					isCancellationError(ex)
						? `cancelled${ex.reason != null ? ` (${ex.reason === 'aborted' ? 'cancellation' : ex.reason})` : ''}`
						: (exMessage || ex.name)
								.trim()
								.replace(/fatal:\s*/g, '')
								.replace(/\r?\n|\r/g, ' \u00b7 ')
				} [${duration}ms]${status}`,
			);
		} else if (slow) {
			Logger.warn(
				`${formatLoggableScopeBlock(id ? `GIT:\u2190${id}` : 'GIT', `*${duration}ms`)} ${command} [*${duration}ms]${status}`,
			);
		} else {
			Logger.info(
				`${formatLoggableScopeBlock(id ? `GIT:\u2190${id}` : 'GIT', `${duration}ms`)} ${command} [${duration}ms]${status}`,
			);
		}

		const logMessage = `${formatLoggableScopeBlock(
			`${id ? `\u2190${id}` : ''}${slow ? '*' : ''}`,
			`${duration}ms`,
		)} ${command}${status}`;
		if (ex != null) {
			this.options.logger?.error(
				`${logMessage} \u2022 FAILED\n${exMessage === ex.message ? String(ex) : `${ex.name}: ${exMessage}`}`,
			);
		} else {
			this.options.logger?.info(`${logMessage} \u2022 completed`);
		}
	}
}

/**
 * Swallows an error whose message matches a known-benign {@link GitWarnings} pattern, returning WHICH one
 * matched so the caller can record it — the distinction matters, since `noCommits` is a real answer while
 * `notARepository` is a failed read. Rethrows anything else.
 */
export function defaultExceptionHandler(
	ex: Error,
	cwd: string | undefined,
	start?: [number, number],
): GitWarningKey | undefined {
	if (isCancellationError(ex)) throw ex;

	const msg = ex.message || ex.toString();
	if (msg) {
		const warning = getGitWarning(ex);
		if (warning != null) {
			const duration = start !== undefined ? ` [${getDurationMilliseconds(start)}ms]` : '';
			Logger.warn(
				`[${cwd}] Git ${msg
					.trim()
					.replace(/fatal:\s*/g, '')
					.replace(/\r?\n|\r/g, ' \u00b7 ')}${duration}`,
			);
			return warning;
		}

		const match = GitErrors.badRevision.exec(msg);
		if (match != null) {
			const [, ref] = match;

			// Since looking up a ref with ^3 (e.g. looking for untracked files in a stash) can error on some versions of git just ignore it
			// Swallowed, but it matched no `GitWarnings` entry — `undefined` records "unclassified", which
			// callers must treat as "not a real answer" exactly like any warning they don't whitelist.
			if (ref?.endsWith('^3')) return undefined;
		}
	}

	throw ex;
}
