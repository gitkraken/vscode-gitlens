import type {
	Cache,
	CachedMergeTarget,
	ConflictDetectionCacheKey,
	GkConfigInvalidationTarget,
} from '@gitlens/git/cache.js';
import type { GitServiceContext } from '@gitlens/git/context.js';
import { BranchError } from '@gitlens/git/errors.js';
import type { BranchDisposition, BranchMetadata, GitCurrentHead } from '@gitlens/git/models/branch.js';
import { GitBranch } from '@gitlens/git/models/branch.js';
import type { ConflictDetectionErrorReason, ConflictDetectionResult } from '@gitlens/git/models/mergeConflicts.js';
import type { GitBranchReference, RefRecord } from '@gitlens/git/models/reference.js';
import type { GitReflogEntry } from '@gitlens/git/models/reflog.js';
import type { GitRevisionRange } from '@gitlens/git/models/revision.js';
import type {
	AheadOfBase,
	AheadOfBaseTier,
	BranchContributionsOverview,
	GitBranchesSubProvider,
	GitBranchMergedStatus,
	GitPushTarget,
	GitPushTargetRef,
	MergeTarget,
	MergeTargetOptions,
	MergeTargetTier,
} from '@gitlens/git/providers/branches.js';
import type { GitCommandPriority, GitRunOptions } from '@gitlens/git/run.types.js';
import {
	formatDetachedHeadName,
	isDetachedHead,
	isRemoteHEAD,
	parseBranchMetadataGkConfigKey,
	parseRefName,
	parseUpstream,
	setBranchMetadataValue,
	splitRemoteBranchName,
} from '@gitlens/git/utils/branch.utils.js';
import { createConflictDetectionError } from '@gitlens/git/utils/mergeConflicts.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { createRevisionRange, isSha, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import type { BranchSortOptions } from '@gitlens/git/utils/sorting.js';
import { sortBranches, sortContributors } from '@gitlens/git/utils/sorting.js';
import { ensureArray, filterMap } from '@gitlens/utils/array.js';
import { CancellationError, isCancellationError } from '@gitlens/utils/cancellation.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { getBranchId } from '@gitlens/utils/gitRefs.js';
import { HoldOffMap } from '@gitlens/utils/holdOffMap.js';
import { sum } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { LruMap } from '@gitlens/utils/lruMap.js';
import type { PagedResult, PagingOptions } from '@gitlens/utils/paging.js';
import { emptyPagedResult } from '@gitlens/utils/paging.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { getSettledValue, mapBounded } from '@gitlens/utils/promise.js';
import type { CacheController } from '@gitlens/utils/promiseCache.js';
import { maybeStopWatch } from '@gitlens/utils/stopwatch.js';
import type { Uri } from '@gitlens/utils/uri.js';
import { joinUriPath } from '@gitlens/utils/uri.js';
import type { CliGitProviderInternal } from '../cliGitProvider.js';
import { mayWriteTracking } from '../exec/commandClassifier.js';
import type { GitResult } from '../exec/exec.types.js';
import type { Git } from '../exec/git.js';
import {
	getGitCommandError,
	getLazyFetchEnv,
	gitConfigsBranch,
	gitConfigsLog,
	GitError,
	GitErrors,
	GitWarnings,
	lazyFetchRefused,
	maxGitCliLength,
} from '../exec/git.js';
import { readHeadState } from '../exec/headState.js';
import { KeyedSequencer } from '../exec/indexLock.js';
import type { GitMergeConflict } from '../parsers/mergeTreeParser.js';
import { parseMergeTreeConflict } from '../parsers/mergeTreeParser.js';
import { resolveBranchRemote } from './branchRemote.js';
import { mayConfigDifferByCheckout, parseConfigListing } from './config.js';

/** Minimum time between writes to the config for last accessed/modified dates */
const dateMetadataStaleThresholdMs = 5 * 60 * 1000; // 5 minutes

/**
 * Run options that keep an unrequested remote read from prompting for credentials or hanging on a dead host.
 * An empty `GIT_ASKPASS` also stops git consulting `core.askPass` and `SSH_ASKPASS` itself.
 */
const nonInteractiveNetworkOptions = {
	configs: ['-c', 'credential.interactive=false'],
	env: {
		GIT_TERMINAL_PROMPT: '0',
		GIT_ASKPASS: '',
		SSH_ASKPASS: '',
		SSH_ASKPASS_REQUIRE: 'never',
		GCM_INTERACTIVE: 'never',
	},
	timeout: 10_000,
} as const satisfies GitRunOptions;

/** {@link nonInteractiveNetworkOptions} with the host's quiet-network `SSH_ASKPASS` environment, when it supplies one */
function quietNetworkOptions(git: Git) {
	return { ...nonInteractiveNetworkOptions, env: git.quietNetworkEnv(nonInteractiveNetworkOptions.env) };
}

/**
 * How long after a failed read of a remote's default branch off the network (an unreachable host, a refused login, a
 * timeout) the network isn't tried again for that remote
 */
const failedDefaultBranchLookupWait = 60 * 1000;

/** The clock a failed default branch lookup's wait is measured on, exported for testing */
export const defaultBranchLookupClock = { now: (): number => Date.now() };

const branchActivityKeys = ['gk-last-accessed', 'gk-last-modified', 'gk-agent-last-activity'] as const;
type BranchActivityKey = (typeof branchActivityKeys)[number];

const mergeTreeRefNotFound = /^merge-tree: [^\r\n]+ - not something we can merge\s*$/i;
const mergeTreeNoMergeBase = /^fatal: refusing to merge unrelated histories\s*$/i;

/**
 * The most commits a base's reflog may reach off its new tip's history for a re-measure: every worktree's count
 * excludes each of them on its command line, and more come only from a long history force-pushed away, where a full
 * read costs less
 */
const maxOffHistoryCommits = 64;

/**
 * What a ref's reflog reaches: the commits it reaches off the ref's tip's history, and the commits `--fork-point` reads
 * from that reflog besides the tip; for a base that moved only forward, the old tip among them
 */
type BaseMovedForward = { readonly offHistory: readonly string[]; readonly logged: ReadonlySet<string> };

/**
 * A base's fork point and HEAD's count past it; `counted` when the count was taken past a fork point the base was
 * rewritten off, rather than being the count past the merge base it was given
 */
type SettledForkPoint = { readonly forkPoint: string | undefined; readonly ahead: number; readonly counted: boolean };

/**
 * A base's fork point settled from git's reading (see `settleForkPoint`); `rewritten` when it's one the base was
 * rewritten off, past which HEAD's count isn't its count past the merge base
 */
type SettledFork = { readonly forkPoint: string | undefined; readonly rewritten: boolean };

/**
 * How far down a rewritten base's first-parent history its commits are compared by patch with the ones it lacks below
 * the fork point. A rebased parent's replayed commits sit at its tip, but a base far ahead would otherwise cost a diff
 * for each of thousands of commits; one replayed deeper reads as dropped, which shows the commit rather than hides it.
 */
const maxPatchCheckDepth = 256;

/** The longest a rewritten base's patch comparison may run before the merge base is taken instead */
const patchCheckTimeout = 10_000;

/**
 * How long a patch comparison that ran out of time isn't run again. Running out of time usually means the machine was
 * busy rather than that the comparison can't finish, so it's tried again later rather than given up on for good
 */
const unfinishedPatchCheckTtl = 10 * 60 * 1000;

/** The clock an unfinished patch comparison's expiry is read from, exported for testing */
export const patchCheckClock = { now: (): number => Date.now() };

/**
 * One line of a ref's reflog file: the value it moved from, the one it moved to, whether its message shows a move to a
 * descendant (see {@link isForwardReflogMessage}), whether it shows a merge or a rewrite (see
 * {@link isMergeOrRewriteReflogMessage}), and, when it is one the created-from read matches, the name it gives (see
 * {@link getCreatedFromReflogName})
 */
type ReflogLine = {
	readonly from: string;
	readonly to: string;
	readonly forward: boolean;
	readonly mergeOrRewrite: boolean;
	readonly createdFrom: string | undefined;
};

/** `<old> <new> <identity> <time> <zone>\t<message>`, oldest first; `undefined` when a line isn't one */
function parseReflogLines(content: string): ReflogLine[] | undefined {
	const lines: ReflogLine[] = [];
	for (const line of content.split('\n')) {
		if (!line) continue;

		const tab = line.indexOf('\t');
		const first = line.indexOf(' ');
		const second = first < 0 ? -1 : line.indexOf(' ', first + 1);
		if (first !== 40 && first !== 64) return undefined;
		if (second !== first * 2 + 1 || (tab >= 0 && tab < second)) return undefined;

		const message = tab >= 0 ? line.slice(tab + 1) : undefined;
		lines.push({
			from: line.slice(0, first),
			to: line.slice(first + 1, second),
			forward: message != null && isForwardReflogMessage(message),
			mergeOrRewrite: message != null && isMergeOrRewriteReflogMessage(message),
			createdFrom: message != null ? getCreatedFromReflogName(message) : undefined,
		});
	}
	return lines;
}

/**
 * Whether git wrote `message` for a merge commit, an amend or a rebase, none of which leaves the ref on a commit whose
 * only parent is the value it moved from. Any command can write any message (`GIT_REFLOG_ACTION`), so this only ever
 * rules such a commit out, never in.
 */
function isMergeOrRewriteReflogMessage(message: string): boolean {
	return (
		/^commit \((?:amend|merge)\): /.test(message) ||
		/^rebase\b/.test(message) ||
		/^(?:merge|pull)\b.*: Merge made by /i.test(message)
	);
}

/**
 * The name `getReflogCreatedFrom` takes from `message` when its grep (`branch: Created from *.`, a basic regular
 * expression, unanchored) matches it, which a commit's subject can as well as a branch's creation; `undefined` when it
 * doesn't match
 */
function getCreatedFromReflogName(message: string): string | undefined {
	if (!/branch: Created from *./.test(message)) return undefined;

	return /branch: Created from (.*)$/.exec(message)?.[1] ?? '';
}

/**
 * Whether git wrote `message` only for a move to a descendant: a fetch, pull or merge that fast-forwarded, a merge
 * made, or a commit on the ref. Anything else (a forced update, an update by push, a reset, a rebase, an amend) says
 * nothing either way. The fetch, pull and merge notes are read only after their own verb, since the messages that
 * carry a commit's subject (an amend's, a cherry-pick's) can end the same way.
 */
function isForwardReflogMessage(message: string): boolean {
	return (
		/^commit(?: \(merge\))?: /.test(message) ||
		/^(?:fetch|pull|merge)\b.*: (?:fast-forward$|Merge made by )/i.test(message)
	);
}

/**
 * Whether `lines`, a ref's reflog at `tip`, show `forkPoint` in the tip's history: every move since the newest line
 * moving off it shown forward, each from the value the one before moved to. So too when the reflog doesn't hold
 * `forkPoint` at all: `--fork-point` answers only with the tip or a value the reflog holds (the oldest line's old value
 * or any line's new one), so one it doesn't hold is the merge base. `false` when they can't show it: a move whose
 * message doesn't, a reflog that doesn't end at `tip`, or one holding `forkPoint` with no line moving off it (a gap).
 */
function isForkPointKeptByReflog(lines: readonly ReflogLine[], forkPoint: string, tip: string): boolean {
	if (!lines.length) return true;
	if (lines.at(-1)!.to !== tip) return false;

	let held = lines[0].from === forkPoint;
	let off = -1;
	for (let i = 0; i < lines.length; i++) {
		const { from, to } = lines[i];
		if (to === forkPoint) {
			held = true;
		} else if (from === forkPoint) {
			off = i;
		}
	}
	if (!held) return true;
	if (off < 0) return false;

	for (let i = off; i < lines.length; i++) {
		const { from, to, forward } = lines[i];
		const chained = i === off || from === lines[i - 1].to;
		if (!chained || (from !== to && !forward)) return false;
	}
	return true;
}

/**
 * Whether `lines`, a ref's reflog, show every value it took in the history of its newest one: each line, from the value
 * the line before moved to, moving to a descendant (see {@link isForwardReflogMessage}) or nowhere; the oldest may
 * create the ref
 */
function isReflogOnlyForward(lines: readonly ReflogLine[]): boolean {
	for (let i = 0; i < lines.length; i++) {
		const { from, to, forward } = lines[i];
		if (i === 0 && /^0+$/.test(from)) continue;
		if (i !== 0 && from !== lines[i - 1].to) return false;
		if (from !== to && !forward) return false;
	}
	return true;
}

/**
 * Where HEAD forked from a base rewritten off `forkPoint`, from `rev-list --left-only --cherry-mark --parents` of
 * `<forkPoint>...<tip>`: the commits `forkPoint` holds that the base lacks, each `=` when the base holds one of the same
 * patch (it replayed it, as a rebase does) and `+` when not (HEAD's own). That's the newest commit on their line below
 * which every one is `=`, so `forkPoint` when all are. `undefined`, for the merge base, when the oldest is `+`, there
 * are none to read (a fork point git can't find reads as none too), or they aren't one line: a merge has no patch to
 * compare, so it and what it joins are taken as HEAD's.
 *
 * Git takes any two empty commits as the same patch, so an empty commit the base dropped reads as replayed while the
 * base's newest commits hold an unrelated empty one, and can be left out of HEAD's commits.
 */
function getForkPointFromPatches(output: string, forkPoint: string): string | undefined {
	const commits = new Map<string, { readonly equivalent: boolean; readonly parents: readonly string[] }>();
	for (const line of output.split('\n')) {
		if (!line) continue;

		const mark = line[0];
		const [sha, ...parents] = line.slice(1).split(' ');
		if ((mark !== '=' && mark !== '+') || !sha) return undefined;

		commits.set(sha, { equivalent: mark === '=', parents: parents });
	}

	let settled = forkPoint;
	let sha = forkPoint;
	let walked = 0;
	for (let commit = commits.get(sha); commit != null; commit = commits.get(sha)) {
		const [parent] = commit.parents;
		if (parent == null || commit.parents.length !== 1) return undefined;

		walked++;
		sha = parent;
		if (!commit.equivalent) {
			settled = parent;
		}
	}
	// `sha` is now the base's own commit under the line, which is for the merge base to decide
	if (walked === 0 || walked !== commits.size || settled === sha) return undefined;

	return settled;
}

/** Reads a `%(ahead-behind:<base>)` field, `<ahead> <behind>`; `undefined` when it isn't one */
function parseAheadBehindField(field: string | undefined): { ahead: number; behind: number } | undefined {
	const [ahead, behind] = (field ?? '').split(' ').map(n => parseInt(n, 10));
	if (isNaN(ahead) || isNaN(behind)) return undefined;

	return { ahead: ahead, behind: behind };
}

/** The named refs as `for-each-ref` patterns, or `undefined` when they're too many to fit one command line */
function toRefPatterns(refs: ReadonlySet<string>): string[] | undefined {
	return sum(refs, r => r.length + 1) < maxGitCliLength / 2 ? [...refs] : undefined;
}

/** The stored keys a merge target is read from: the user's pick, the detected target and its legacy key, and the recorded base */
const storedMergeKeys = ['gk-merge-target-user', 'gk-merge-target', 'gk-target-base', 'gk-merge-base'] as const;

/**
 * `branch`, from the list shared by a repository's worktrees, as `repoPath` sees it. The copy holds the same metadata
 * object, which `Cache.patchBranchMetadata` updates in place.
 *
 * A list read before a checkout gives the branch now current `worktree: false`, or the worktree it was checked out in
 * then. `keepUnlisted` keeps those placements, so a reader of the whole list (`findStaleBranches`) can tell the list
 * is stale. Otherwise the current branch names `repoPath`, and a branch that isn't current but that the list places at
 * `repoPath` was left by the checkout, so it gets `worktree: false`. `isCurrent` is `undefined` when `repoPath`'s
 * current branch couldn't be read, so the list's placement stands.
 */
function mapSharedBranch(
	branch: GitBranch,
	repoPath: string,
	commonPath: string,
	isCurrent: boolean | undefined,
	defaultWorktreePath: string | undefined,
	keepUnlisted: boolean,
): GitBranch {
	// For current branch, ensure worktree is set (fallback when git doesn't support worktreePath)
	let worktree = branch.worktree;
	if (isCurrent) {
		if (worktree == null || (!keepUnlisted && (worktree === false || worktree.path !== repoPath))) {
			worktree = { path: repoPath, isDefault: repoPath === defaultWorktreePath };
		}
	} else if (!keepUnlisted && isCurrent === false && worktree !== false && worktree?.path === repoPath) {
		worktree = false;
	}

	// Only create new object if something changed
	if (!isCurrent && repoPath === commonPath && worktree === branch.worktree) return branch;

	return new GitBranch(
		repoPath, // Use target worktree path
		branch.refName,
		isCurrent ?? false,
		branch.date,
		branch.metadata,
		branch.sha,
		branch.upstream,
		worktree,
		false, // detached - only true for detached HEAD branch itself
		false, // rebasing - only true for detached HEAD branch in rebase
	);
}

export class BranchesGitSubProvider implements GitBranchesSubProvider {
	/** Ahead/behind counts by `<baseSha>...<tipSha>` range, from the per-tip fallback; a pair of commits always counts the same */
	private readonly aheadBehindBySha = new LruMap<string, { ahead: number; behind: number }>(4096);
	/**
	 * For a base that moved only forward, what its reflog reaches (else `false`), by `<commonPath>\0<ref>`, then by the
	 * tip it moved from. A fetch moves one base under every worktree at once, so they share the one check, joining it
	 * while it runs. The reads hold for the tip the ref moved to, the reflog they read, stamped by its file's size and
	 * mtime (else by the cached ref list, through what it derives so the list itself isn't held, when there's no file
	 * to stamp), and the replace refs, which change what's reachable; a change to any of them starts the ref over. Every
	 * move appends to the reflog, so a ref moved away and back to the same tip between reads doesn't find the answer
	 * taken before
	 */
	private readonly baseMovedForward = new LruMap<
		string,
		{
			readonly newTip: string;
			readonly reflog: string | BaseMoveReadInputs;
			readonly replaced: string;
			readonly reads: Map<string, Promise<BaseMovedForward | false | undefined>>;
		}
	>(64);
	/**
	 * For a base that moved, the count of the commits its new tip lacks for each local branch a worktree has checked
	 * out, by tip sha, by `<commonPath>\0<newTip>`, with the replace refs it was counted under and the tips it counted.
	 * The counts don't depend on the ref or where it moved from, so each worktree the move reached finds its HEAD's
	 * count in the one read, even one whose previous answer was taken at another old tip
	 */
	private readonly aheadOfMovedBase = new LruMap<
		string,
		{
			readonly replaced: string;
			readonly tips: ReadonlySet<string>;
			readonly read: Promise<ReadonlyMap<string, number> | undefined>;
		}
	>(64);
	/**
	 * Each base's reflog file, parsed, by `<commonPath>\0<ref>` and stamped by its size and mtime, so every worktree
	 * measured against one base shares one read of it until it changes
	 */
	private readonly baseReflogs = new LruMap<
		string,
		{ readonly stamp: string; readonly lines: Promise<readonly ReflogLine[] | undefined> }
	>(64);
	/**
	 * The fork points git found in their base's tip's history, by `<commonPath>\0<forkPoint>\0<tip>`, for a base carried
	 * past a commit (see `getAheadOfBaseAfterCommit`): every commit on a branch asks again while neither moves
	 */
	private readonly forkPointsInTipHistory = new LruMap<string, true>(256);
	/**
	 * For the local branch tracking a base, what its reflog reaches at its tip (else `false`), by `<commonPath>\0<ref>`,
	 * held, as {@link baseMovedForward}'s reads are, for the tip, the reflog and the replace refs it was read under. A
	 * move of the branch reaches every worktree measured against the base, so they share the read, and the checked-out
	 * branches holding any commit it reaches off the tip's history (by tip sha), read once for the tips in `heads`
	 */
	private readonly trackingReflogReaches = new LruMap<
		string,
		{
			readonly tip: string;
			readonly reflog: string | BaseMoveReadInputs;
			readonly replaced: string;
			readonly read: Promise<BaseMovedForward | false | undefined>;
			heads?: { readonly tips: ReadonlySet<string>; readonly read: Promise<ReadonlySet<string> | undefined> };
		}
	>(64);
	/** Whether the repository at a common git directory keeps its refs and reflogs in reftables, by `<commonPath>` */
	private readonly reftableRepositories = new LruMap<string, Promise<boolean>>(64);
	/**
	 * When each patch comparison that ran out of time, by `<commonPath>\0<forkPoint>\0<tip>`, may run again (see
	 * {@link patchCheckClock}). The merge base it falls back to is the safe answer, so one that ran out of time isn't
	 * run again on every full read of the base while the machine is likely still as busy
	 */
	private readonly unfinishedPatchChecks = new LruMap<string, number>(256);

	/**
	 * Failed network reads of a remote's default branch, by common path and remote (see {@link getDefaultBranchName}),
	 * each with the drop stamp taken before it. A drop of the repository's cached default branch since (a change to its
	 * remotes or branches, a close or reset) ends it, so a fixed remote is tried again straight away
	 */
	private readonly failedDefaultBranchLookups = new HoldOffMap<string, number>(
		failedDefaultBranchLookupWait,
		256,
		defaultBranchLookupClock,
	);
	/**
	 * When each `commonPath\0branch\0key` was last stamped by this process. Bounded: a dropped entry only costs a
	 * read of the stored stamp, which still holds off a write under 5 minutes old
	 */
	private readonly _branchActivityStamps = new LruMap<string, number>(1024);
	/** One call per `commonPath\0branch` at a time, so a call held off by another's write in flight settles after it */
	private readonly _branchActivityCalls = new KeyedSequencer();
	/**
	 * What each `commonPath\0branch`'s reflog says it was created from, as git wrote it; `undefined` when it says
	 * nothing. A branch's creation never changes, so the base read, which reruns on every commit and ref move, reads
	 * it once
	 */
	private readonly _branchCreatedFrom = new LruMap<string, string | undefined>(1024);
	/**
	 * The branch HEAD was on when each `commonPath\0branch` was first checked out, as git wrote it, for a branch
	 * created from `HEAD`; only found ones, since a later checkout can write one
	 */
	private readonly _branchCheckedOutFrom = new LruMap<string, string>(1024);
	/** Bumped each time a key's created-from is forgotten, so a reflog read in flight across that doesn't store it */
	private readonly _branchCreatedFromGenerations = new LruMap<string, number>(1024);
	/**
	 * The repositories (by common path) whose last config listing showed config that can differ by checkout, so a linked
	 * checkout reads its own listing without first waiting on the main checkout's. Only a shortcut: a listing that shows
	 * otherwise drops the repository again
	 */
	private readonly _configDiffersByCheckout = new Set<string>();

	constructor(
		private readonly context: GitServiceContext,
		private readonly git: Git,
		private readonly cache: Cache,
		private readonly provider: CliGitProviderInternal,
	) {}

	@debug({ quiet: true })
	async getBranch(
		repoPath: string,
		name?: string,
		options?: { force?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitBranch | undefined> {
		const scope = getScopedLogger();

		if (options?.force) {
			this.cache.evictCaches(repoPath, 'branches');
		}

		if (name != null) {
			return (await this.getBranchFromSharedList(repoPath, b => b.name === name, false, scope, cancellation))
				.branch;
		}

		const validation = this.cache.validateBeforeRead(repoPath);
		if (validation != null) {
			await validation;
		}

		return this.cache.branch.getOrCreate(
			repoPath,
			async (cacheable, signal) => {
				const result = await this.getBranchFromSharedList(repoPath, undefined, false, scope, signal);
				const branch = result.branch ?? (await this.getCurrentBranch(repoPath, undefined, undefined, signal));
				// An answer from a list that wasn't kept comes from `git log -n1`, without the ahead/behind counts and date
				// a listing gives. An unborn branch with no upstream has no date either, and nothing a listing could add
				if (
					!result.kept &&
					(branch == null || branch.date != null || branch.sha != null || branch.upstream != null)
				) {
					cacheable.invalidate();
				}
				return branch;
			},
			cancellation,
		);
	}

	/**
	 * What `getBranches(repoPath)` would answer for the first branch `matches` accepts, or for the current one when
	 * `matches` is omitted, without keeping that worktree's copy of the whole list, and whether the shared list it read
	 * is still kept. `matches` sees each entry as the shared list holds it, or as `repoPath` sees it when `mapped`
	 */
	private async getBranchFromSharedList(
		repoPath: string,
		matches: ((branch: GitBranch) => boolean) | undefined,
		mapped: boolean,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal,
	): Promise<{ branch: GitBranch | undefined; kept: boolean }> {
		if (repoPath == null) return { branch: undefined, kept: true };

		const commonPath = this.cache.getCommonPath(repoPath);

		// The list comes first: reading it seeds every worktree's current branch reference, so a sweep of the worktrees
		// runs no rev-parse for each
		const shared = await this.cache.getSharedBranches(
			repoPath,
			(_commonPath, cacheable, signal) =>
				this.getSharedBranchesCore(commonPath, undefined, scope, cacheable, signal),
			cancellation,
		);
		const kept = this.cache.isSharedBranchesKept(repoPath, shared);
		const { values } = shared;
		if (!values.length) return { branch: undefined, kept: kept };

		const { currentRef, defaultWorktreePath, isDetached } = await this.getCurrentRefAndDefaultWorktreePath(
			repoPath,
			commonPath,
			cancellation,
		);

		const isCurrent = (b: GitBranch): boolean => !b.remote && b.name === currentRef?.name && !isDetached;

		if (matches == null) {
			const current = values.find(isCurrent);
			if (current != null) {
				return {
					branch: mapSharedBranch(current, repoPath, commonPath, true, defaultWorktreePath, false),
					kept: kept,
				};
			}
			if (currentRef == null) return { branch: undefined, kept: kept };

			const metadataMap = await this.getBranchMetadataMap(commonPath);
			const branch = await this.getCurrentBranch(
				repoPath,
				metadataMap,
				this.context.config?.commits.ordering ?? undefined,
				cancellation,
			);
			return { branch: branch, kept: kept };
		}

		// A list holding no current branch gets one of its own, as `getBranches` builds it. The cached answer is used so
		// that named reads in a detached worktree don't each run `git log`
		const special =
			isDetached || (currentRef != null && !values.some(isCurrent))
				? await this.getBranch(repoPath, undefined, undefined, cancellation)
				: undefined;

		// That branch replaces the entry with its id, keeping the list's order, otherwise it goes ahead of them all
		const replaced =
			special != null ? values.findIndex(b => b.remote === special.remote && b.name === special.name) : -1;
		if (replaced === -1 && special != null && matches(special)) return { branch: special, kept: kept };

		const mapEntry = (b: GitBranch): GitBranch =>
			mapSharedBranch(
				b,
				repoPath,
				commonPath,
				currentRef != null ? isCurrent(b) : undefined,
				defaultWorktreePath,
				false,
			);

		for (let i = 0; i < values.length; i++) {
			if (i === replaced) {
				if (special != null && matches(special)) return { branch: special, kept: kept };

				continue;
			}

			const entry = mapped ? mapEntry(values[i]) : values[i];
			if (matches(entry)) return { branch: mapped ? entry : mapEntry(entry), kept: kept };
		}

		return { branch: undefined, kept: kept };
	}

	/** The current ref of `repoPath` and the default worktree path of `commonPath`, rejecting if the caller aborted mid-read */
	private async getCurrentRefAndDefaultWorktreePath(
		repoPath: string,
		commonPath: string,
		cancellation?: AbortSignal,
	): Promise<{
		currentRef: GitBranchReference | undefined;
		defaultWorktreePath: string | undefined;
		isDetached: boolean;
	}> {
		const [currentRefResult, defaultWorktreePathResult] = await Promise.allSettled([
			this.getCurrentBranchReferenceCore(repoPath, undefined, cancellation),
			this.provider.config.getDefaultWorktreePath?.(commonPath),
		]);

		if (cancellation?.aborted) throw new CancellationError();

		const currentRef = getSettledValue(currentRefResult);
		return {
			currentRef: currentRef,
			defaultWorktreePath: getSettledValue(defaultWorktreePathResult),
			isDetached: currentRef != null && isDetachedHead(currentRef.name),
		};
	}

	private async getCurrentBranch(
		repoPath: string,
		metadataMap: Map<string, BranchMetadata> | undefined,
		ordering: string | undefined,
		cancellation?: AbortSignal,
	): Promise<GitBranch | undefined> {
		const ref = await this.getCurrentBranchReferenceCore(repoPath, ordering, cancellation);
		if (ref == null) return undefined;

		const [pausedOpStatusResult, committerDateResult, defaultWorktreePathResult, metadataMapResult] =
			await Promise.allSettled([
				isDetachedHead(ref.name)
					? this.provider.pausedOps?.getPausedOperationStatus(repoPath, undefined, cancellation)
					: undefined,
				this.git
					.run(
						{
							cwd: repoPath,
							cancellation: cancellation,
							configs: gitConfigsLog,
							errors: 'ignore',
						},
						'log',
						'-n1',
						'--format=%ct',
						ordering ? `--${ordering}-order` : undefined,
						'--',
					)
					.then(result => (result.stdout ? result.stdout.trim() : undefined)),
				this.provider.config.getDefaultWorktreePath?.(repoPath),
				metadataMap != null ? Promise.resolve(metadataMap) : this.getBranchMetadataMap(repoPath),
			]);

		const committerDate = getSettledValue(committerDateResult);
		const pausedOpStatus = getSettledValue(pausedOpStatusResult);
		const rebaseStatus = pausedOpStatus?.type === 'rebase' ? pausedOpStatus : undefined;
		const defaultWorktreePath = getSettledValue(defaultWorktreePathResult);
		metadataMap ??= getSettledValue(metadataMapResult);
		const metadata = metadataMap?.get(ref.name);

		if (cancellation?.aborted) throw new CancellationError();

		const branchRefName = rebaseStatus?.incoming.name ?? `refs/heads/${ref.name}`;

		const branch = new GitBranch(
			repoPath, // Use worktree-specific path for consistent IDs within each worktree
			branchRefName,
			true,
			committerDate != null ? new Date(Number(committerDate) * 1000) : undefined,
			metadata,
			ref.sha,
			ref.upstream ? { ...ref.upstream, state: { ahead: 0, behind: 0 } } : undefined,
			{ path: repoPath, isDefault: repoPath === defaultWorktreePath },
			undefined,
			rebaseStatus != null,
		);

		return branch;
	}

	/** The branches of the repository at `commonPath`, as the list every one of its worktrees maps from */
	private async getSharedBranchesCore(
		commonPath: string,
		ordering: 'date' | 'author-date' | 'topo' | null | undefined,
		scope: ScopedLogger | undefined,
		cacheable?: CacheController,
		signal?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		try {
			const [recordsResult, supportedResult, defaultWorktreePathResult, metadataMapResult] =
				await Promise.allSettled([
					this.provider.refs.getRefs(commonPath, signal),
					this.git.supported('git:for-each-ref'),
					this.provider.config.getDefaultWorktreePath?.(commonPath),
					this.getBranchMetadataMap(commonPath),
				]);

			const records = getSettledValue(recordsResult) ?? [];
			const supported = getSettledValue(supportedResult) ?? [];
			const metadataMap = getSettledValue(metadataMapResult) ?? new Map<string, BranchMetadata>();
			const defaultWorktreePath = getSettledValue(defaultWorktreePathResult);
			const worktreePathSupported = supported.includes('git:for-each-ref:worktreePath');

			// If we don't get any data, assume the repo doesn't have any commits yet so check if we have a current branch
			if (!records.length) {
				// Never CACHE that conclusion. `getRefs` reports a failed enumeration the same way as a
				// genuinely ref-less repo — an empty array (it invalidates its own entry but doesn't
				// throw) — so a transient `for-each-ref` failure would otherwise pin this degraded
				// current-branch-only list in a map with no TTL, and every branch consumer would see a
				// one-branch repo for the session. A truly empty repo re-reads cheaply, so refusing the
				// entry costs nothing in the case this is actually meant to serve.
				cacheable?.invalidate();

				const current = await this.getCurrentBranch(
					commonPath,
					metadataMap,
					ordering ?? this.context.config?.commits.ordering ?? undefined,
					signal,
				);
				return current != null ? { values: [current] } : emptyPagedResult;
			}

			using sw = maybeStopWatch(scope, { log: { onlyExit: true, level: 'debug' } });

			const branches: GitBranch[] = [];
			/** Each branch checked out in a worktree, with that worktree's path and the record the branch was read from */
			const checkedOut: [path: string, branch: GitBranch, record: RefRecord][] = [];

			// Without `%(upstream:remotename)` (git < 2.23) a remote whose own name contains a `/` can't be
			// told from the upstream's short name alone, so read the remote names once, only if needed
			let remoteNames: Promise<string[]> | undefined;
			const resolveUpstreamRemote = async (upstream: string): Promise<string | undefined> => {
				if (!upstream.startsWith('refs/remotes/')) return undefined;

				const { name } = parseRefName(upstream);
				if (!name.includes('/', name.indexOf('/') + 1)) return undefined;

				remoteNames ??= this.provider.remotes.getRemotes(commonPath, undefined, signal).then(
					remotes => {
						// `getRemotes` answers a failed read as no remotes, which leaves only the first-segment split
						if (!remotes.length) {
							cacheable?.invalidate();
						}
						return remotes.map(r => r.name);
					},
					(ex: unknown) => {
						if (isCancellationError(ex)) throw ex;

						// Fall back to the first-segment split, but don't cache a list read without the remotes
						cacheable?.invalidate();
						return [];
					},
				);
				return splitRemoteBranchName(name, await remoteNames)?.[0];
			};

			for (const record of records) {
				const fullName = record.name;
				// Filter to branches and remote-tracking branches; skip tags from the unified records.
				if (!fullName.startsWith('refs/heads/') && !fullName.startsWith('refs/remotes/')) continue;
				// Skip HEAD refs in remote branches
				if (isRemoteHEAD(fullName)) continue;

				const upstream = parseUpstream(
					record.upstream,
					record.upstreamTracking,
					record.upstreamRemote ??
						(!worktreePathSupported ? await resolveUpstreamRemote(record.upstream) : undefined),
					record.upstreamRemoteRef,
				);

				const metadata = metadataMap.get(parseRefName(fullName).name);
				const worktreePath = record.worktreePath ? normalizePath(record.worktreePath) : undefined;

				const branch = new GitBranch(
					commonPath,
					fullName,
					false, // Don't trust %(HEAD) for current as it's per-worktree -- we will set it later
					record.committerDate ? new Date(record.committerDate) : undefined,
					metadata,
					record.objectname,
					upstream,
					worktreePathSupported
						? worktreePath
							? { path: worktreePath, isDefault: worktreePath === defaultWorktreePath }
							: false
						: undefined,
				);
				branches.push(branch);
				if (worktreePathSupported && worktreePath) {
					checkedOut.push([worktreePath, branch, record]);
				}
			}

			sw?.stop({ suffix: ` parsed ${branches.length} branches` });

			// Pre-populate current branch cache for worktrees based on worktreePath info
			// This eliminates the need for rev-parse calls during branch reconstruction
			for (const [path, branch, record] of checkedOut) {
				const { name } = parseRefName(branch.refName);
				const reference = createReference(name, path, {
					refType: 'branch',
					name: name,
					id: getBranchId(path, false, name),
					remote: false,
					upstream: branch.upstream?.name
						? {
								name: branch.upstream.name,
								missing: branch.upstream.missing,
								remote: branch.upstream.remote,
								remoteBranch: branch.upstream.remoteBranch,
								local: branch.upstream.local,
							}
						: undefined,
					sha: branch.sha,
				});
				this.cache.setCurrentBranchReferenceIfAbsent(path, reference, record);
			}

			return branches.length ? { values: branches } : emptyPagedResult;
		} catch (ex) {
			// Signal cache invalidation so the shared cache entry is cleaned up
			cacheable?.invalidate();
			if (isCancellationError(ex)) throw ex;

			return emptyPagedResult;
		}
	}

	@debug({ quiet: true, args: repoPath => ({ repoPath: repoPath }) })
	async getBranches(
		repoPath: string,
		options?: {
			filter?: (b: GitBranch) => boolean;
			ordering?: 'date' | 'author-date' | 'topo' | null;
			paging?: PagingOptions;
			sort?: boolean | BranchSortOptions;
		},
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		if (repoPath == null) return emptyPagedResult;

		const scope = getScopedLogger();

		// Mapper function that adjusts branches for a specific worktree
		const mapBranches = async (
			shared: PagedResult<GitBranch>,
			targetRepoPath: string,
			commonPath: string,
			mapperSignal?: AbortSignal,
		): Promise<PagedResult<GitBranch>> => {
			if (!shared.values.length) return shared;

			// Prefer the mapper's per-entry aggregate signal when present; fall back to the
			// caller's own cancellation when bypassing the cache (paging-cursor path).
			mapperSignal ??= cancellation;

			// Get current branch info and default worktree path for the target worktree
			const { currentRef, defaultWorktreePath, isDetached } = await this.getCurrentRefAndDefaultWorktreePath(
				targetRepoPath,
				commonPath,
				mapperSignal,
			);

			// Clone branches with correct repoPath and current flag
			const branches: GitBranch[] = shared.values.map(b => {
				// Check if this branch is current in the target worktree
				const isCurrent =
					currentRef != null ? !b.remote && b.name === currentRef.name && !isDetached : undefined;
				return mapSharedBranch(b, targetRepoPath, commonPath, isCurrent, defaultWorktreePath, true);
			});

			// Handle detached HEAD - need to create a special branch for it
			if (isDetached || (currentRef != null && !branches.some(b => b.current))) {
				const metadataMap = await this.getBranchMetadataMap(commonPath);
				const current = await this.getCurrentBranch(
					targetRepoPath,
					metadataMap,
					options?.ordering ?? this.context.config?.commits.ordering ?? undefined,
					mapperSignal,
				);
				if (current != null) {
					// Replace if exists (by id), otherwise prepend
					const index = branches.findIndex(b => b.id === current.id);
					if (index !== -1) {
						branches[index] = current;
					} else {
						branches.unshift(current);
					}
				}
			}

			return { ...shared, values: branches };
		};

		let result: PagedResult<GitBranch>;

		// Use paging cursor to bypass cache if paginating
		if (options?.paging?.cursor != null) {
			const commonPath = this.cache.getCommonPath(repoPath);
			// Bypasses the cache, so it runs under the caller's own cancellation
			const shared = await this.getSharedBranchesCore(
				commonPath,
				options.ordering,
				scope,
				undefined,
				cancellation,
			);
			// Still apply the mapper to ensure correct repoPath and current flag for the requesting worktree
			result = await mapBranches(shared, repoPath, commonPath);
		} else {
			result = await this.cache.getBranches(
				repoPath,
				(commonPath, cacheable, signal) =>
					this.getSharedBranchesCore(commonPath, options?.ordering, scope, cacheable, signal ?? cancellation),
				mapBranches,
				cancellation,
			);
		}

		if (options?.filter != null) {
			result = {
				...result,
				values: result.values.filter(options.filter),
			};
		}

		if (options?.sort) {
			sortBranches(result.values, typeof options.sort === 'boolean' ? undefined : options.sort);
		}

		return result;
	}

	@debug({ quiet: true })
	async getBranchContributionsOverview(
		repoPath: string,
		ref: string,
		options?: {
			associatedPullRequest?: Promise<
				{ refs?: { base?: { branch: string } }; stack?: { position: number } } | undefined
			>;
			getFallbackDefaultBranch?: () => Promise<string | undefined>;
			priority?: GitCommandPriority;
		},
		cancellation?: AbortSignal,
	): Promise<BranchContributionsOverview | undefined> {
		const scope = getScopedLogger();
		const priority = options?.priority;
		const priorityOpts = priority != null ? { priority: priority } : undefined;

		// Expensive body — runs only on cache miss. Closes over `mergeTarget` so the cache key
		// (`${ref}|${mergeTarget}`) fully captures every input that affects the result.
		const fetchBody = async (
			mergeTarget: string,
			signal: AbortSignal | undefined,
		): Promise<BranchContributionsOverview | undefined> => {
			const mergeBase = await this.provider.refs.getMergeBase(repoPath, ref, mergeTarget, priorityOpts, signal);
			if (mergeBase == null) return undefined;

			// Fetch the merge-base commit's dates in parallel with contributors so consumers
			// (e.g. the graph minimap scope window) don't pay a separate round-trip for them.
			// `allSettled` so a transient failure in one side doesn't drop the overview entirely.
			const [contributorsSettled, mergeBaseDatesSettled] = await Promise.allSettled([
				this.provider.contributors.getContributors(
					repoPath,
					createRevisionRange(mergeBase, ref, '..'),
					{ stats: true },
					signal,
				),
				this.provider.commits.getCommitDates(repoPath, mergeBase, signal),
			]);

			if (signal?.aborted) throw new CancellationError();

			const result = getSettledValue(contributorsSettled) ?? { contributors: [] };
			const mergeBaseDates = getSettledValue(mergeBaseDatesSettled);

			sortContributors(result.contributors, { orderBy: 'score:desc' });

			let totalCommits = 0;
			let totalFiles = 0;
			let totalAdditions = 0;
			let totalDeletions = 0;
			let firstCommitTimestamp;
			let latestCommitTimestamp;

			for (const c of result.contributors) {
				totalCommits += c.contributionCount;
				totalFiles += c.stats?.files ?? 0;
				totalAdditions += c.stats?.additions ?? 0;
				totalDeletions += c.stats?.deletions ?? 0;

				const firstTimestamp = c.firstCommitDate?.getTime();
				const latestTimestamp = c.latestCommitDate?.getTime();

				if (firstTimestamp != null || latestTimestamp != null) {
					firstCommitTimestamp =
						firstCommitTimestamp != null
							? Math.min(firstCommitTimestamp, firstTimestamp ?? Infinity, latestTimestamp ?? Infinity)
							: (firstTimestamp ?? latestTimestamp);

					latestCommitTimestamp =
						latestCommitTimestamp != null
							? Math.max(latestCommitTimestamp, firstTimestamp ?? -Infinity, latestTimestamp ?? -Infinity)
							: (latestTimestamp ?? firstTimestamp);
				}
			}

			return {
				repoPath: repoPath,
				branch: ref,
				mergeTarget: mergeTarget,
				mergeBase: mergeBase,
				mergeBaseDate: mergeBaseDates?.committerDate,

				commits: totalCommits,
				files: totalFiles,
				additions: totalAdditions,
				deletions: totalDeletions,

				latestCommitDate: latestCommitTimestamp != null ? new Date(latestCommitTimestamp) : undefined,
				firstCommitDate: firstCommitTimestamp != null ? new Date(firstCommitTimestamp) : undefined,

				contributors: result.contributors,
			};
		};

		try {
			// `getMergeTarget` caches its own answer and confirms it against what it read. Only the expensive body
			// (`getMergeBase` + `getContributors` w/ stats + `getCommitDates`) is cached here, keyed on the resolved
			// target so callers resolving to the same one share it
			const associatedPullRequest = options?.associatedPullRequest;
			const target = await this.getMergeTarget(
				repoPath,
				ref,
				{
					getAssociatedPullRequest: associatedPullRequest != null ? () => associatedPullRequest : undefined,
					inferBase: true,
					defaultBranch: 'remote',
					getFallbackDefaultBranch: options?.getFallbackDefaultBranch,
					keepSelfAtTip: true,
					priority: priority,
				},
				cancellation,
			);
			if (target == null) return undefined;

			const resolvedTarget = target.ref;
			return await this.cache.getBranchOverview(
				repoPath,
				`${ref}|${resolvedTarget}`,
				(_commonPath, _cacheable, signal) => fetchBody(resolvedTarget, signal ?? cancellation),
				{ cancellation: cancellation },
			);
		} catch (ex) {
			scope?.error(ex);
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	@debug({ quiet: true })
	async getBranchesWithCommits(
		repoPath: string,
		commits: string[],
		branch?: string,
		options?:
			| { all?: boolean; commitDate?: Date; mode?: 'contains' | 'pointsAt' }
			| { commitDate?: Date; mode?: 'contains' | 'pointsAt'; remotes?: boolean },
		cancellation?: AbortSignal,
	): Promise<string[]> {
		if (branch != null) {
			const result = await this.branchesContainingCore(
				repoPath,
				commits,
				{ mode: 'contains', name: branch },
				cancellation,
			);
			const data = result.stdout.trim();
			return data ? [data] : [];
		}

		const result = await this.branchesContainingCore(repoPath, commits, options, cancellation);
		if (!result.stdout) return [];

		return filterMap(result.stdout.split('\n'), b => b.trim() || undefined);
	}

	private async branchesContainingCore(
		repoPath: string,
		refs: string[],
		options?: {
			all?: boolean;
			mode?: 'contains' | 'pointsAt';
			name?: string;
			remotes?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<GitResult> {
		const params: string[] = ['branch'];
		if (options?.all) {
			params.push('-a');
		} else if (options?.remotes) {
			params.push('-r');
		}

		params.push('--format=%(refname:short)');

		for (const ref of refs) {
			params.push(options?.mode === 'pointsAt' ? `--points-at=${ref}` : `--contains=${ref}`);
		}

		if (options?.name != null) {
			params.push(options.name);
		}

		return this.git.run(
			{
				cwd: repoPath,
				cancellation: cancellation,
				configs: gitConfigsBranch,
				errors: 'ignore',
			},
			...params,
		);
	}

	@debug({ quiet: true })
	async getCurrentBranchReference(
		repoPath: string,
		cancellation?: AbortSignal,
	): Promise<GitBranchReference | undefined> {
		let ref = await this.getCurrentBranchReferenceCore(repoPath, undefined, cancellation);
		if (ref != null && isDetachedHead(ref.name)) {
			ref = createReference(ref.sha!, repoPath, {
				refType: 'branch',
				name: formatDetachedHeadName(ref.sha!),
				id: getBranchId(repoPath, ref.remote, ref.sha!),
				remote: ref.remote,
				upstream: ref.upstream,
				sha: ref.sha,
			});
		}
		return ref;
	}

	@debug({ quiet: true })
	async getCurrentHead(
		repoPath: string,
		options?: { sha?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitCurrentHead> {
		const [headResult, shaResult] = await Promise.allSettled([
			this.readCurrentHeadBranch(repoPath, cancellation),
			options?.sha
				? this.git.run(
						// Exits 1 with no output when the branch is unborn
						{ cwd: repoPath, cancellation: cancellation, errors: 'throw', expectedExitCodes: [1] },
						'rev-parse',
						'--verify',
						'-q',
						'HEAD^{commit}',
					)
				: undefined,
		]);
		if (cancellation?.aborted) throw new CancellationError();
		if (headResult.status === 'rejected') throw headResult.reason;
		if (shaResult.status === 'rejected') throw shaResult.reason;

		const sha = shaResult.value?.stdout.trim();
		return { branch: headResult.value.branch, sha: sha || undefined, rebasing: headResult.value.rebasing };
	}

	/** The branch `repoPath`'s HEAD is on, or the one a paused rebase is rebasing, read fresh for {@link getCurrentHead} */
	private async readCurrentHeadBranch(
		repoPath: string,
		cancellation: AbortSignal | undefined,
	): Promise<{ branch: string | undefined; rebasing: boolean }> {
		const state = await readHeadState(repoPath, this.context.fs, this.cache);
		if (state == null) {
			// Exits 1 with no output when HEAD is detached, and 128 when `repoPath` isn't a repository
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw', expectedExitCodes: [1] },
				'symbolic-ref',
				'-q',
				'HEAD',
			);
			const ref = result.stdout.trim();
			if (ref.startsWith('refs/heads/')) return { branch: ref.substring('refs/heads/'.length), rebasing: false };
		} else if (state !== 'detached') {
			return { branch: state.branch.substring('refs/heads/'.length), rebasing: false };
		}

		// A paused rebase leaves HEAD detached, and its `head-name` names the branch it rebases (`detached HEAD` for one
		// started on a detached HEAD). Read here rather than as the paused-operation status, which runs git several
		// times over and, for the other operations, reads the current-branch caches.
		const gitDir = await this.provider.config.getGitDir(repoPath).catch(() => undefined);
		if (gitDir == null) return { branch: undefined, rebasing: false };

		for (const dir of ['rebase-apply', 'rebase-merge']) {
			let name: string;
			try {
				name = new TextDecoder()
					.decode(await this.context.fs.readFile(joinUriPath(gitDir.uri, dir, 'head-name')))
					.trim();
			} catch {
				continue;
			}
			return {
				branch: name.startsWith('refs/heads/') ? name.substring('refs/heads/'.length) : undefined,
				rebasing: true,
			};
		}
		return { branch: undefined, rebasing: false };
	}

	private getCurrentBranchReferenceCore(
		repoPath: string,
		ordering?: string,
		cancellation?: AbortSignal,
	): Promise<GitBranchReference | undefined> {
		const validation = this.cache.validateBeforeRead(repoPath);
		return validation != null
			? validation.then(() => this.readCurrentBranchReference(repoPath, ordering, cancellation))
			: this.readCurrentBranchReference(repoPath, ordering, cancellation);
	}

	private readCurrentBranchReference(
		repoPath: string,
		ordering?: string,
		cancellation?: AbortSignal,
	): Promise<GitBranchReference | undefined> {
		return this.cache.currentBranchReference.getOrCreate(
			repoPath,
			async (cacheable, signal) => {
				const commitOrdering = ordering;

				// `upstream` is the full ref (`refs/heads/…` or `refs/remotes/…`) so a local upstream
				// can't be mistaken for a remote's branch of the same short name
				let data:
					| { name: string; upstream?: string; remote?: string; remoteRef?: string; sha?: string }
					| undefined;
				let result;
				try {
					result = await this.git.run(
						{ cwd: repoPath, cancellation: signal, errors: 'throw' },
						'rev-parse',
						'--symbolic-full-name',
						'@',
						'@{u}',
						'--',
					);
					data = parseSymbolicFullNames(result.stdout);
				} catch (ex) {
					if (isCancellationError(ex)) throw ex;

					const msg: string = ex?.toString() ?? '';
					if (GitErrors.badRevision.test(msg) || GitWarnings.noUpstream.test(msg)) {
						if (ex.stdout != null && ex.stdout.length !== 0) {
							data = parseSymbolicFullNames(ex.stdout);
						} else {
							try {
								result = await this.git.run(
									{ cwd: repoPath, cancellation: signal },
									'symbolic-ref',
									'--short',
									'HEAD',
								);
								if (result.stdout) {
									data = { name: result.stdout.trim() };
								}
							} catch {
								if (isCancellationError(ex)) throw ex;
							}

							if (data == null) {
								const symbolicRef = await this.getDefaultBranchName(
									repoPath,
									'origin',
									undefined,
									signal,
								);
								if (symbolicRef != null) {
									data = {
										name: symbolicRef.startsWith('origin/')
											? symbolicRef.substring('origin/'.length)
											: symbolicRef,
									};
								}
							}

							if (data == null) {
								const defaultBranch =
									(await this.provider.config.getConfig(repoPath, 'init.defaultBranch')) ?? 'main';
								let configMap: Map<string, string>;
								try {
									configMap = await this.provider.config.getConfigRegex(
										repoPath,
										`branch\\.${defaultBranch}\\.+`,
										{ runGitLocally: true },
									);
								} catch {
									// The branch name below is still a fair guess, but the upstream it would
									// otherwise take from this config is unknown, so don't keep the answer
									cacheable.invalidate();
									configMap = new Map();
								}

								const remote = configMap.get(`branch.${defaultBranch}.remote`);
								const merge = configMap.get(`branch.${defaultBranch}.merge`);
								const remoteBranch = merge?.startsWith('refs/heads/')
									? merge.substring('refs/heads/'.length)
									: undefined;

								data = { name: defaultBranch };
								if (remote && remoteBranch) {
									data.upstream =
										remote === '.'
											? `refs/heads/${remoteBranch}`
											: `refs/remotes/${remote}/${remoteBranch}`;
									data.remote = remote;
									data.remoteRef = merge;
								}
							}
						}
					} else if (GitWarnings.headNotABranch.test(msg)) {
						result = await this.git.run(
							{
								cwd: repoPath,
								cancellation: signal,
								configs: gitConfigsLog,
								errors: 'ignore',
							},
							'log',
							'-n1',
							'--format=%H',
							commitOrdering ? `--${commitOrdering}-order` : undefined,
							'--',
						);

						if (result.completion.status === 'cancelled' || signal?.aborted) {
							throw new CancellationError();
						}

						const sha = result.stdout.trim();
						if (sha) {
							data = { name: `(HEAD detached at ${shortenRevision(sha)})`, sha: sha };
						}
					} else {
						Logger.warn(`[${repoPath}] Unable to get current branch: ${ex}`);
					}
				}

				if (data == null) return undefined;

				const { name } = data;

				let { remote, remoteRef } = data;
				if (data.upstream?.startsWith('refs/heads/') && remote == null) {
					// Git reports no remote here, but a custom fetch refspec can put a remote's branches under
					// `refs/heads/`, so ask the config whether this upstream is really a remote's
					[remote, remoteRef] = await Promise.all([
						this.provider.config.getConfig(repoPath, `branch.${name}.remote`),
						this.provider.config.getConfig(repoPath, `branch.${name}.merge`),
					]);
				}

				return createReference(name, repoPath, {
					refType: 'branch',
					name: name,
					id: getBranchId(repoPath, false, name),
					remote: false,
					upstream: data.upstream ? parseUpstream(data.upstream, '', remote, remoteRef) : undefined,
					sha: data.sha,
				});
			},
			{ cancellation: cancellation },
		);
	}

	@debug({ quiet: true, exit: true })
	async getDefaultBranchName(
		repoPath: string | undefined,
		remote?: string,
		options?: { priority?: GitCommandPriority; local?: boolean },
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		if (repoPath == null) return undefined;

		remote ??= 'origin';
		const priority = options?.priority;
		const priorityOpts = priority != null ? { priority: priority } : undefined;

		// Local-only: read just the existing local symref, never contacting the remote. Cached under a
		// `${remote}:local` key — a colon can't appear in a refname component, so it can never collide
		// with a real remote name used by the networked variant below. Invalidated by the same
		// remotes/branches cache cascades as the networked lookup.
		if (options?.local) {
			return this.cache.getDefaultBranchName(
				repoPath,
				`${remote}:local`,
				async (commonPath, cacheable, signal) => {
					try {
						// Bind to the aggregate `signal` (fires only when ALL current callers abort), not
						// this-caller's `cancellation` — otherwise a superseded caller's abort would kill the
						// shared command and reject concurrent riders that never cancelled.
						const result = await this.git.run(
							{ cwd: commonPath, cancellation: signal ?? cancellation, ...priorityOpts },
							'symbolic-ref',
							'--short',
							`refs/remotes/${remote}/HEAD`,
						);
						return result.stdout.trim() || undefined;
					} catch (ex) {
						if (isCancellationError(ex)) throw ex;

						// `symbolic-ref` on an absent `refs/remotes/<remote>/HEAD` exits fatal rather than
						// empty, and that message matches no `GitWarnings` entry, so it arrives here as a
						// throw. It is still an ANSWER — the ref genuinely isn't set — and the overwhelmingly
						// common one, so cache it. Invalidating instead means every caller re-probes and the
						// whole point of caching this lookup is lost.
						const stderr = (ex as { stderr?: string }).stderr ?? '';
						if (stderr.includes('is not a symbolic ref')) return undefined;

						// Anything else never produced an answer (spawn failure, queue rejection). This entry
						// has no TTL, so caching that would pin "no default branch" for the session.
						cacheable.invalidate();
						return undefined;
					}
				},
				cancellation,
			);
		}

		return this.cache.getDefaultBranchName(
			repoPath,
			remote,
			async (commonPath, cacheable, signal) => {
				const failedKey = `${commonPath}\0${remote}`;
				let dropStamp = this.cache.getDropStamp('defaultBranchName', commonPath);
				// Built at each network run rather than up front: the local `symbolic-ref` usually answers, and a read
				// that never reaches the network mustn't ask the host for its environment, nor fail when that throws
				const networkOptions = () => ({
					cwd: commonPath,
					cancellation: signal ?? cancellation,
					...priorityOpts,
					...quietNetworkOptions(this.git),
				});

				let retried = false;
				while (true) {
					try {
						const result = await this.git.run(
							{ cwd: commonPath, cancellation: signal ?? cancellation, ...priorityOpts },
							'symbolic-ref',
							'--short',
							`refs/remotes/${remote}/HEAD`,
						);
						this.failedDefaultBranchLookups.release(failedKey);
						return result.stdout.trim() || undefined;
					} catch (ex) {
						// Only "no HEAD ref configured" is an ANSWER here; every other throw means the lookup
						// never happened. This entry has no TTL, so caching a failure — an offline `ls-remote`
						// being the likely one — would pin "no default branch" for the session.
						let answered = false;
						if (/is not a symbolic ref/.test(ex.stderr)) {
							const failedDropStamp = this.failedDefaultBranchLookups.get(failedKey);
							if (failedDropStamp != null && !retried) {
								if (!this.cache.isDroppedSince('defaultBranchName', commonPath, failedDropStamp)) {
									cacheable.invalidate();
									return undefined;
								}

								this.failedDefaultBranchLookups.release(failedKey);
							}

							try {
								if (!retried) {
									retried = true;
									await this.git.run(networkOptions(), 'remote', 'set-head', '-a', remote);
									this.failedDefaultBranchLookups.release(failedKey);
									// This just created `refs/remotes/<remote>/HEAD`, which the `local` variant
									// may already have cached a miss for. The watcher would also catch the new
									// ref, but evict directly so consumers of this package that don't wire up a
									// watcher aren't stuck with that miss.
									this.cache.deleteDefaultBranchName(commonPath, `${remote}:local`);
									// That drop is this lookup's own, so it mustn't void a failure of the read that follows
									dropStamp = this.cache.getDropStamp('defaultBranchName', commonPath);
									continue;
								}

								const result = await this.git.run(
									networkOptions(),
									'ls-remote',
									'--symref',
									remote,
									'HEAD',
								);
								this.failedDefaultBranchLookups.release(failedKey);
								if (result.stdout) {
									const match = /ref:\s(\S+)\s+HEAD/m.exec(result.stdout);
									if (match != null) {
										const [, branch] = match;
										return `${remote}/${branch.substring('refs/heads/'.length).trim()}`;
									}
								}

								// `ls-remote` ran and the remote advertised no HEAD — a real "none".
								answered = true;
							} catch (networkEx) {
								// Running out of time is a `CancellationError` too, but it is the network failing
								// rather than the caller leaving
								if (isCancellationError(networkEx) && networkEx.reason !== 'timeout') throw networkEx;

								// A change mid-attempt may have fixed what failed, so the failure is not held against it;
								// nor may its older stamp replace the hold of an attempt that started after the change
								if (!this.cache.isDroppedSince('defaultBranchName', commonPath, dropStamp)) {
									this.failedDefaultBranchLookups.hold(failedKey, dropStamp);
								}
							}
						}

						if (!answered) {
							cacheable.invalidate();
						}
						return undefined;
					}
				}
			},
			cancellation,
		);
	}

	/**
	 * Writes the missing `refs/remotes/<remote>/HEAD` symref from the remote (`remote set-head -a`) in the background,
	 * never prompting for credentials; nothing runs past the cached local check when the symref exists. Rejects when
	 * the remote can't be read.
	 */
	@debug()
	async setRemoteHeadIfMissing(repoPath: string, remote: string): Promise<void> {
		if ((await this.getDefaultBranchName(repoPath, remote, { priority: 'background', local: true })) != null) {
			return;
		}

		await this.git.run(
			{ cwd: repoPath, priority: 'background', ...quietNetworkOptions(this.git) },
			'remote',
			'set-head',
			'-a',
			remote,
		);
		// The `local` lookup above cached the miss; a host without a ref watcher would otherwise keep it
		this.cache.deleteDefaultBranchName(repoPath, `${remote}:local`);
	}

	@debug()
	async createBranch(repoPath: string, name: string, ref: string, options?: { noTracking?: boolean }): Promise<void> {
		const args = ['branch', name, ref];
		if (options?.noTracking) {
			args.push('--no-track');
		}
		try {
			await this.git.run({ cwd: repoPath }, ...args);
			// Evict the cached base so the new branch re-derives its own. The PERSISTED `branch.<ref>.gk-*`
			// keys are left alone: they're dropped when GitLens deletes a branch, never when one is created.
			// Removing them here would mean treating a reused name as proof of a different branch, which
			// nothing can establish — so the trade is that a branch reusing a name deleted outside GitLens
			// inherits the orphaned section.
			this.cache.deleteBaseBranchName(repoPath, name);
			// Unlike the gk keys, the reflog is the new branch's own: a name deleted outside GitLens left its
			// predecessor's start point cached
			this.forgetBranchCreatedFrom(repoPath, name);
		} catch (ex) {
			throw getGitCommandError(
				'branch',
				ex,
				reason =>
					new BranchError(
						{
							reason: reason ?? 'other',
							action: 'create',
							branch: name,
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		} finally {
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
			// Tracking is written to the new branch's own config section, and nowhere else
			if (mayWriteTracking(ref, options?.noTracking)) {
				this.context.hooks?.repository?.onChanged?.(repoPath, ['config', 'heads'], [`refs/heads/${name}`], {
					configConfinedToRefs: true,
				});
			} else {
				this.context.hooks?.repository?.onChanged?.(repoPath, ['heads'], [`refs/heads/${name}`]);
			}
		}
	}

	@debug()
	async deleteLocalBranch(repoPath: string, names: string | string[], options?: { force?: boolean }): Promise<void> {
		const branches = ensureArray(names);
		const args = ['branch', options?.force ? '-D' : '-d', ...branches];
		try {
			await this.git.run({ cwd: repoPath }, ...args);
			for (const branch of branches) {
				await this.forgetDeletedBranch(repoPath, branch);
			}
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
			// A delete drops the branches' own config sections, and nothing else
			this.context.hooks?.repository?.onChanged?.(
				repoPath,
				['config', 'heads'],
				branches.map(b => `refs/heads/${b}`),
				{ configConfinedToRefs: true },
			);
		} catch (ex) {
			// A multi-name delete partially succeeds: `git branch -d a bad c` removes `a` and `c`, refuses
			// `bad`, and still exits non-zero — so the loop above never ran for the branches that did go.
			// Clean those up here rather than leave persisted gk metadata behind for a name a later branch
			// can reuse.
			const deleted = await this.cleanupDeletedBranchMetadata(repoPath, branches);

			// The success path's notifications never ran, but some branches DID go — without these the
			// branch caches stay stale and consumers wait on the filesystem watcher (which never fires
			// for a packed ref).
			if (deleted.length) {
				this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
				// Names only the branches that went: the watcher takes a report of a named ref for the write's own,
				// so naming one that stayed would pass off an outside change to it as this delete's
				this.context.hooks?.repository?.onChanged?.(
					repoPath,
					['config', 'heads'],
					deleted.map(b => `refs/heads/${b}`),
					{ configConfinedToRefs: true },
				);
			}

			if (ex instanceof BranchError) {
				throw ex.update({
					action: options?.force ? 'force delete' : 'delete',
					branch: branches.join(', '),
					gitCommand: { repoPath: repoPath, args: args },
				});
			}

			// Classify the failure (e.g. not fully merged) so consumers like the delete wizard can offer a
			// force retry — without this the reason would be undefined and every failure reads as 'other'.
			throw getGitCommandError(
				'branch',
				ex,
				reason =>
					new BranchError(
						{
							reason: reason ?? 'other',
							action: options?.force ? 'force delete' : 'delete',
							branch: branches.join(', '),
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		}
	}

	/**
	 * Drops what GitLens keeps for a local branch beyond its ref, for both ways one is deleted
	 * (`deleteLocalBranch` and `refs.deleteReference`). The persisted gk metadata goes too, not just the
	 * cached resolution: `getBaseBranchName` reads `branch.<ref>.gk-merge-base` before falling back to the
	 * reflog, so leaving it behind would hand a later branch reusing this name its predecessor's base.
	 */
	async forgetDeletedBranch(repoPath: string, name: string): Promise<void> {
		this.cache.deleteBaseBranchName(repoPath, name);
		await this.provider.config.removeGkConfigBranchSection(repoPath, name);
		this.clearBranchActivityStamps(repoPath, name);
		this.forgetBranchCreatedFrom(repoPath, name);
	}

	/**
	 * Drops the cached and persisted per-branch metadata for whichever of `names` no longer exists. Only
	 * for the partial-failure path — one extra `for-each-ref` is cheap while already handling an error,
	 * and keeps the success path free of it.
	 *
	 * Returns those of `names` confirmed gone; none when the probe couldn't answer, so a spurious
	 * notification is never fired on an unrelated failure.
	 */
	private async cleanupDeletedBranchMetadata(repoPath: string, names: string[]): Promise<string[]> {
		try {
			const result = await this.git.run(
				{ cwd: repoPath, errors: 'ignore' },
				'for-each-ref',
				// Full refname, stripped here rather than by git. NOT `%(refname:short)`: that yields the
				// shortest UNAMBIGUOUS name, so a branch with a same-named tag comes back as `heads/<name>`,
				// never matches the requested name, and would read as deleted — wiping a live branch's
				// metadata. `%(refname:strip=2)` also solves that, but `%(refname)` is the oldest, plainest
				// field and needs no assumption about which git version gained `strip`.
				'--format=%(refname)',
				...names.map(n => `refs/heads/${n}`),
			);
			// `errors: 'ignore'` means a failed probe RESOLVES empty, which is indistinguishable from "none
			// of them survived" — and would delete every name's metadata, including user-owned keys like
			// `gk-disposition` and `gk-associated-issues`. Only act on a genuine answer.
			//
			// BOTH conditions: `exitCode !== 0` catches a probe git ran and rejected, `status !== 'exited'`
			// catches one that never produced an answer — a spawn failure or queue rejection (no exit code at
			// all), or a swallowed warning (which carries git's real code, so the exit-code test alone can
			// still read it as "none survived").
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return [];

			const prefix = 'refs/heads/';
			const surviving = new Set(
				result.stdout
					.split('\n')
					.map(l => l.trim())
					.filter(l => l.startsWith(prefix))
					.map(l => l.substring(prefix.length)),
			);

			const deleted: string[] = [];
			for (const name of names) {
				if (surviving.has(name)) continue;

				deleted.push(name);
				await this.forgetDeletedBranch(repoPath, name);
			}

			return deleted;
		} catch {
			// Best-effort bookkeeping while already unwinding a failure — never mask the original error.
			return [];
		}
	}

	@debug()
	async deleteRemoteBranch(
		repoPath: string,
		names: string | string[],
		remote: string,
		options?: { expected?: string },
	): Promise<void> {
		const branches = ensureArray(names);
		const expected = options?.expected;
		if (expected != null && branches.length !== 1) {
			throw new Error('A lease-protected remote branch delete takes exactly one branch');
		}

		const args =
			expected != null
				? [
						'push',
						'-d',
						`--force-with-lease=refs/heads/${branches[0]}:${expected}`,
						remote,
						`refs/heads/${branches[0]}`,
					]
				: ['push', '-d', remote, ...branches];
		try {
			await this.git.run({ cwd: repoPath, ...(expected != null ? { errors: 'throw' } : undefined) }, ...args);
		} catch (ex) {
			if (expected != null && ex instanceof GitError && (ex.stderr ?? '').includes('(stale info)')) {
				throw new BranchError(
					{
						reason: 'remoteChanged',
						action: 'delete',
						branch: branches[0],
						gitCommand: { repoPath: repoPath, args: args },
					},
					ex,
				);
			}

			if (ex instanceof BranchError) {
				throw ex.update({
					action: 'delete',
					branch: branches.join(', '),
					gitCommand: { repoPath: repoPath, args: args },
				});
			}

			throw getGitCommandError(
				'push',
				ex,
				reason =>
					new BranchError(
						{
							reason: reason === 'rejectedRefDoesNotExist' ? 'noRemoteReference' : 'other',
							action: 'delete',
							branch: branches.join(', '),
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		} finally {
			// KEEP: also on failure, a rejected multi-branch push may have deleted some refs
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
			this.context.hooks?.repository?.onChanged?.(repoPath, ['remotes']);
		}
	}

	@debug({ quiet: true })
	async getBranchMergedStatus(
		repoPath: string,
		branch: GitBranchReference,
		into: GitBranchReference,
		cancellation?: AbortSignal,
	): Promise<GitBranchMergedStatus> {
		if (branch.name === into.name || branch.upstream?.name === into.name) {
			return { merged: false };
		}

		const merged = await this.getCachedBranchMergedStatus(repoPath, branch, into, cancellation);
		if (merged.merged) return merged;

		// If there is a local branch and it is not the branch we are checking, check if it has been merged into it
		const localInto = into.remote
			? await this.getLocalBranchByUpstream(repoPath, into.name, cancellation)
			: undefined;
		if (localInto == null || localInto.name === branch.name) return { merged: false };

		// Skip the second full merge-check cycle when the local branch points at the same commit as the remote —
		// the merge-base/cherry/diff/apply pipeline would produce the same answer we already got for `into` above
		if (localInto.sha != null && localInto.sha === into.sha) return { merged: false };

		const localMerged = await this.getCachedBranchMergedStatus(repoPath, branch, localInto, cancellation);
		if (!localMerged.merged) return { merged: false };

		// Built here rather than cached, so it always names the requesting worktree
		return {
			...localMerged,
			localBranchOnly: createReference(localInto.ref, repoPath, {
				id: getBranchId(repoPath, localInto.remote, localInto.name),
				refType: 'branch',
				name: localInto.name,
				remote: localInto.remote,
				upstream: localInto.upstream,
				sha: localInto.sha,
			}),
		};
	}

	/**
	 * Whether `branch` is merged into `into`, cached per pair. `into` and its local counterpart are cached apart, so a
	 * move of one (a fetch moving the remote target) doesn't recheck the other.
	 */
	private getCachedBranchMergedStatus(
		repoPath: string,
		branch: GitBranchReference,
		into: GitBranchReference,
		cancellation: AbortSignal | undefined,
	): Promise<GitBranchMergedStatus> {
		// Cache key omits repoPath so worktrees of the same common repo share the cached answer.
		// Content-keyed on the involved tip shas (the result is a pure function of them), so tip
		// movement mints a new key instead of relying on eviction; falls back to the name-only
		// identity when a sha is missing (defensive — the sole caller always supplies both tips).
		const cacheKey =
			branch.sha != null && into.sha != null
				? `${branch.remote ? 'r' : 'l'}:${branch.name}@${branch.sha}|${into.remote ? 'r' : 'l'}:${into.name}@${into.sha}`
				: `${branch.remote ? 'r' : 'l'}:${branch.name}|${into.remote ? 'r' : 'l'}:${into.name}`;

		return this.cache.getBranchMergedStatus(
			repoPath,
			cacheKey,
			(commonPath, _cacheable, signal) => this.getBranchMergedStatusCore(commonPath, branch, into, signal),
			cancellation,
		);
	}

	private async getBranchMergedStatusCore(
		repoPath: string,
		branch: GitBranchReference,
		into: GitBranchReference,
		cancellation?: AbortSignal,
	): Promise<Exclude<GitBranchMergedStatus, 'localBranchOnly'>> {
		const scope = getScopedLogger();

		// KEEP: qualified, since git resolves a short name to a same-named tag before the branch
		const branchRef = getQualifiedBranchRef(branch);
		const intoRef = getQualifiedBranchRef(into);

		try {
			// Check if branch is direct ancestor (handles FF merges)
			try {
				await this.git.run(
					{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
					'merge-base',
					'--is-ancestor',
					branchRef,
					intoRef,
				);
				return { merged: true, confidence: 'highest' };
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;
			}

			// Cherry-pick detection (handles cherry-picks, rebases, etc)
			let result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation },
				'cherry',
				'--abbrev',
				'-v',
				intoRef,
				branchRef,
			);
			// Check if there are no lines or all lines startwith a `-` (i.e. likely merged)
			if (
				!result.stdout ||
				result.stdout
					.trim()
					.split('\n')
					.every(l => l.startsWith('-'))
			) {
				return { merged: true, confidence: 'high' };
			}

			// Attempt to detect squash merges by checking if the diff of the branch can be cleanly removed from the target
			const mergeBase = await this.provider.refs.getMergeBase(
				repoPath,
				intoRef,
				branchRef,
				undefined,
				cancellation,
			);
			result = await this.git.run({ cwd: repoPath, cancellation: cancellation }, 'diff', mergeBase, branchRef);
			if (result.stdout) {
				// Create a temporary index file
				await using disposableIndex = await this.provider.staging.createTemporaryIndex(
					repoPath,
					'ref',
					intoRef,
				);
				const { env } = disposableIndex;

				result = await this.git.run(
					{
						cwd: repoPath,
						cancellation: cancellation,
						env: env,
						errors: 'ignore',
						stdin: result.stdout,
					},
					'apply',
					'--cached',
					'--reverse',
					'--check',
					'-',
				);

				if (result.exitCode === 0 && !result.stdout.trim() && !result.stderr?.trim()) {
					return { merged: true, confidence: 'medium' };
				}
			}

			return { merged: false };
		} catch (ex) {
			if (Logger.enabled('trace')) {
				scope?.error(ex);
			}
			if (isCancellationError(ex)) throw ex;

			return { merged: false };
		}
	}

	@debug({ quiet: true })
	async getLocalBranchByUpstream(
		repoPath: string,
		remoteBranchName: string,
		cancellation?: AbortSignal,
	): Promise<GitBranch | undefined> {
		const scope = getScopedLogger();

		const qualifiedName = remoteBranchName.startsWith('remotes/')
			? remoteBranchName
			: `remotes/${remoteBranchName}`;
		const name = qualifiedName.substring(8);

		return (
			await this.getBranchFromSharedList(
				repoPath,
				b =>
					!b.remote &&
					b.upstream?.name != null &&
					(b.upstream.name === name || b.upstream.name === qualifiedName),
				false,
				scope,
				cancellation,
			)
		).branch;
	}

	/**
	 * Whether `getBranches(repoPath)` holds a branch `matches` accepts (any when omitted), judged on each as that list
	 * would hold it, without keeping that worktree's copy of the list
	 */
	async hasBranch(
		repoPath: string,
		matches: ((branch: GitBranch) => boolean) | undefined,
		cancellation?: AbortSignal,
	): Promise<boolean> {
		const scope = getScopedLogger();

		return (
			(await this.getBranchFromSharedList(repoPath, matches ?? (() => true), true, scope, cancellation)).branch !=
			null
		);
	}

	@trace({ quiet: true, exit: true })
	async getPushTarget(repoPath: string, branch?: string, cancellation?: AbortSignal): Promise<GitPushTarget> {
		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		// `getRefs` answers a failed enumeration with an empty list, which says nothing about any branch
		if (!records.length) return { known: false };

		if (branch == null) {
			// The worktree's own HEAD file names its branch with no git process, and is as current as the file. What
			// it can't answer (a reftable repository, a branch that is a symbolic ref to another, or a HEAD kept as a
			// symlink to its branch) falls back to resolving the reference
			const head = await readHeadState(repoPath, this.context.fs, this.cache);
			if (head === 'detached') return { known: true, push: undefined, upstream: undefined };

			if (head != null) {
				branch = head.branch;
			} else {
				const current = await this.getCurrentBranchReference(repoPath, cancellation);
				if (current == null) return { known: false };
				if (current.remote || isDetachedHead(current.name)) {
					return { known: true, push: undefined, upstream: undefined };
				}

				branch = current.name;
			}
		}

		const record = findRefRecord(records, branch.startsWith('refs/heads/') ? branch : `refs/heads/${branch}`);
		return {
			known: true,
			push: record?.push ? toPushTargetRef(records, record.push) : undefined,
			upstream: record?.upstream ? toPushTargetRef(records, record.upstream) : undefined,
		};
	}

	/** Detects potential conflicts when applying commits onto a target branch (git rebase and cherry-pick) */
	@debug({ quiet: true })
	async getPotentialApplyConflicts(
		repoPath: string,
		targetBranch: string,
		shas: string[],
		options?: { stopOnFirstConflict?: boolean },
		cancellation?: AbortSignal,
	): Promise<ConflictDetectionResult> {
		if (!shas.length) return { status: 'clean' };

		const cacheKey: ConflictDetectionCacheKey = `apply:${targetBranch}:${shas.join(',')}:${options?.stopOnFirstConflict ?? false}`;
		return this.cache.conflictDetection.getOrCreate(
			repoPath,
			cacheKey,
			async (_cacheable, signal) => {
				// Resolve all parent refs in a single call - fails if any commit is a root commit (no parent)
				const parentRefs = shas.map(c => `${c}^`);
				let parentShas: string[];
				try {
					const result = await this.git.run(
						{ cwd: repoPath, cancellation: signal, errors: 'throw' },
						'rev-parse',
						...parentRefs,
					);
					parentShas = result.stdout.trim().split('\n');
				} catch (ex) {
					if (isCancellationError(ex)) throw ex;
					// If any commit doesn't have a parent (root commit), we can't do conflict detection
					return createConflictDetectionError('noParent');
				}

				if (parentShas.length !== shas.length) {
					return createConflictDetectionError('refNotFound');
				}

				const commitsWithParents = shas.map((c, i) => ({ sha: c, parent: parentShas[i] }));
				return this.checkForPotentialConflicts(repoPath, commitsWithParents, targetBranch, signal, options);
			},
			{ cancellation: cancellation },
		);
	}

	/** Detects potential conflict when merge a branch into a target branch (git merge) */
	@debug({ quiet: true })
	async getPotentialMergeConflicts(
		repoPath: string,
		branch: string,
		targetBranch: string,
		options?: { lazyFetch?: boolean },
		cancellation?: AbortSignal,
	): Promise<ConflictDetectionResult> {
		const scope = getScopedLogger();

		const cacheKey: ConflictDetectionCacheKey =
			options?.lazyFetch === false
				? `merge-no-lazy-fetch:${branch}:${targetBranch}`
				: `merge:${branch}:${targetBranch}`;
		return this.cache.conflictDetection.getOrCreate(
			repoPath,
			cacheKey,
			async (cacheable, signal) => {
				if (!(await this.git.supports('git:merge-tree:write-tree'))) {
					return createConflictDetectionError('unsupported');
				}

				let data;
				try {
					const result = await this.git.run(
						{
							cwd: repoPath,
							cancellation: signal,
							errors: 'throw',
							env: getLazyFetchEnv(options?.lazyFetch),
						},
						'merge-tree',
						'-z',
						'--name-only',
						'--no-messages',
						branch,
						targetBranch,
					);
					data = result.stdout;
				} catch (ex) {
					if (isCancellationError(ex)) throw ex;

					const msg: string = ex?.toString() ?? '';
					const stderr = ex instanceof GitError ? (ex.stderr ?? '') : '';
					if (options?.lazyFetch === false && lazyFetchRefused.test(stderr)) {
						cacheable.invalidate();
						scope?.debug(
							`Git refused to download objects needed to merge '${branch}' into '${targetBranch}'`,
						);
						return createConflictDetectionError('lazyFetchDisabled');
					}

					if (GitErrors.notAValidObjectName.test(msg) || mergeTreeRefNotFound.test(stderr)) {
						scope?.error(
							ex,
							`'${targetBranch}' or '${branch}' not found - ensure the branches exist and are fully qualified (e.g. 'refs/heads/main')`,
						);
						return createConflictDetectionError('refNotFound');
					} else if (GitErrors.badRevision.test(msg)) {
						scope?.error(ex, `Invalid branch name: ${msg.slice(msg.indexOf("'"))}`);
						return createConflictDetectionError('refNotFound');
					} else if (GitErrors.noMergeBase.test(msg) || mergeTreeNoMergeBase.test(stderr)) {
						scope?.error(
							ex,
							`Unable to merge '${branch}' and '${targetBranch}' as they have no common ancestor`,
						);
						return createConflictDetectionError('noMergeBase');
					} else if (ex instanceof GitError && ex.stdout) {
						// SEE: a conflicted `git merge-tree -z --name-only` exits 1 yet prints the tree OID (git 2.56.1)
						data = ex.stdout;
					} else {
						scope?.error(ex);
						return createConflictDetectionError('other');
					}
				}
				if (!data) return { status: 'clean' };

				const mergeConflict = parseMergeTreeConflict(data);
				if (!mergeConflict.conflicts.length) return { status: 'clean', treeOid: mergeConflict.treeOid };

				return {
					status: 'conflicts',
					conflict: {
						repoPath: repoPath,
						branch: branch,
						target: targetBranch,
						files: mergeConflict.conflicts,
						shas: undefined,
					},
					treeOid: mergeConflict.treeOid,
				};
			},
			{ cancellation: cancellation },
		);
	}

	/** Detects conflicts when an autostash is reapplied onto the tree an integration produced */
	@debug({ quiet: true })
	async getPotentialStashReapplyConflicts(
		repoPath: string,
		ontoTreeOid: string,
		cancellation?: AbortSignal,
	): Promise<ConflictDetectionResult> {
		// `runMergeTreeStep` passes a tree as `ours`, which needs Git v2.45+
		if (!(await this.git.supports('git:merge-tree:trees'))) {
			return createConflictDetectionError('unsupported');
		}

		// git stash create writes commit objects but touches neither the working tree nor the stash ref, and
		// captures tracked changes only — which is exactly what autostash does
		let stashSha: string;
		try {
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'stash',
				'create',
			);
			stashSha = result.stdout.trim();
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return createConflictDetectionError('other');
		}

		if (!stashSha) return { status: 'clean' };

		// Key on what the simulation actually consumes — the stash's tree and its first parent (the HEAD it was
		// taken against, and so the merge base). The stash SHA itself embeds a commit timestamp, so two runs over
		// an identical tree produce different SHAs and a SHA-keyed entry could never be hit.
		let stashTree: string;
		let stashParent: string;
		try {
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'rev-parse',
				`${stashSha}^{tree}`,
				`${stashSha}^`,
			);
			[stashTree, stashParent] = result.stdout.trim().split('\n');
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return createConflictDetectionError('other');
		}

		const cacheKey: ConflictDetectionCacheKey = `reapply:${ontoTreeOid}:${stashTree}.${stashParent}`;
		return this.cache.conflictDetection.getOrCreate(
			repoPath,
			cacheKey,
			async (_cacheable, signal) => {
				// The stash commit's first parent is the HEAD it was taken against, which is the correct merge
				// base for a reapply — ours is the post-integration tree, theirs is the stash
				const step = await this.runMergeTreeStep(repoPath, `${stashSha}^`, ontoTreeOid, stashSha, signal);
				if (!step.ok) return createConflictDetectionError(step.reason);

				if (!step.result.conflicts.length) return { status: 'clean', treeOid: step.result.treeOid };

				return {
					status: 'conflicts',
					conflict: {
						repoPath: repoPath,
						branch: stashSha,
						target: ontoTreeOid,
						files: step.result.conflicts,
						shas: undefined,
					},
					treeOid: step.result.treeOid,
				};
			},
			{ cancellation: cancellation },
		);
	}

	private async runMergeTreeStep(
		repoPath: string,
		base: string,
		ours: string,
		theirs: string,
		cancellation?: AbortSignal,
	): Promise<{ ok: true; result: GitMergeConflict } | { ok: false; reason: ConflictDetectionErrorReason }> {
		const scope = getScopedLogger();

		let data;
		try {
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'merge-tree',
				'--write-tree',
				'-z',
				'--name-only',
				'--no-messages',
				`--merge-base=${base}`,
				ours,
				theirs,
			);
			data = result.stdout;
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			const msg: string = ex?.toString() ?? '';
			const stderr = ex instanceof GitError ? (ex.stderr ?? '') : '';
			if (GitErrors.notAValidObjectName.test(msg) || mergeTreeRefNotFound.test(stderr)) {
				scope?.error(ex, `'${ours}' or '${theirs}' not found - ensure the branches/commits exist`);
				return { ok: false, reason: 'refNotFound' };
			} else if (GitErrors.badRevision.test(msg)) {
				scope?.error(ex, `Invalid revision: ${msg.slice(msg.indexOf("'"))}`);
				return { ok: false, reason: 'refNotFound' };
			} else if (GitErrors.noMergeBase.test(msg) || mergeTreeNoMergeBase.test(stderr)) {
				scope?.error(ex, `Unable to merge '${ours}' and '${theirs}' as they have no common ancestor`);
				return { ok: false, reason: 'noMergeBase' };
			} else if (ex instanceof GitError && ex.stdout) {
				// A conflicted merge exits non-zero but still writes its result (at least the tree OID); a failure
				// with no output is an error, not a clean merge
				data = ex.stdout;
			} else {
				scope?.error(ex, 'Failed to execute merge-tree for conflict check');
				return { ok: false, reason: 'other' };
			}
		}

		return { ok: true, result: parseMergeTreeConflict(data ?? '') };
	}

	private async checkForPotentialConflicts(
		repoPath: string,
		commits: Iterable<{ sha: string; parent: string }>,
		targetBranch: string,
		cancellation?: AbortSignal,
		options?: { stopOnFirstConflict?: boolean },
	): Promise<ConflictDetectionResult> {
		const scope = getScopedLogger();

		// `runMergeTreeStep` passes a tree as `ours`, which needs Git v2.45+
		if (!(await this.git.supports('git:merge-tree:trees'))) {
			return createConflictDetectionError('unsupported');
		}

		let currentTreeOid: string;
		try {
			// Get the initial target branch tree OID
			const treeResult = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'rev-parse',
				`${targetBranch}^{tree}`,
			);
			currentTreeOid = treeResult.stdout.trim();
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			scope?.error(ex, `Failed to resolve target branch '${targetBranch}'`);
			return createConflictDetectionError('refNotFound');
		}

		const conflictingShas: string[] = [];
		const conflictingFilePaths = new Set<string>();

		for (const commit of commits) {
			if (cancellation?.aborted) throw new CancellationError();

			// Use merge-tree --write-tree with --merge-base to simulate cherry-pick:
			// merge-tree --write-tree --merge-base=<commit-parent> <current-tree> <commit>
			// This performs a 3-way merge where:
			//   - base = commit.parent (where the commit started)
			//   - ours = currentTreeOid (current state of the target)
			//   - theirs = commit.sha (what we're cherry-picking)
			const step = await this.runMergeTreeStep(repoPath, commit.parent, currentTreeOid, commit.sha, cancellation);
			if (!step.ok) return createConflictDetectionError(step.reason);

			const mergeConflict = step.result;

			if (mergeConflict.conflicts.length) {
				conflictingShas.push(commit.sha);
				for (const file of mergeConflict.conflicts) {
					conflictingFilePaths.add(file.path);
				}

				if (options?.stopOnFirstConflict) {
					return {
						status: 'conflicts',
						conflict: {
							repoPath: repoPath,
							branch: commit.sha,
							target: targetBranch,
							files: mergeConflict.conflicts,
							shas: [commit.sha],
						},
						stoppedOnFirstConflict: true,
						treeOid: mergeConflict.treeOid || undefined,
					};
				}
			}

			// Update currentTreeOid to the result tree OID for the next iteration
			// This works even when there are conflicts - the tree contains conflict markers
			if (mergeConflict.treeOid) {
				currentTreeOid = mergeConflict.treeOid;
			}
		}

		if (conflictingShas.length) {
			return {
				status: 'conflicts',
				conflict: {
					repoPath: repoPath,
					branch: conflictingShas[0],
					target: targetBranch,
					files: Array.from(conflictingFilePaths, path => ({ path: path })),
					shas: conflictingShas,
				},
				stoppedOnFirstConflict: false,
				treeOid: currentTreeOid,
			};
		}

		return { status: 'clean', treeOid: currentTreeOid };
	}

	@debug({ quiet: true, exit: true })
	getBaseBranchName(
		repoPath: string,
		ref: string,
		options?: { priority?: GitCommandPriority },
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		const priority = options?.priority;
		const priorityOpts = priority != null ? { priority: priority } : undefined;

		return this.cache.getBaseBranchName(
			repoPath,
			ref,
			async (commonPath, cacheable, signal) => {
				try {
					// getGkConfig has built-in fallback to regular config for backward compatibility
					let mergeBase = await this.provider.config.getGkConfig(commonPath, `branch.${ref}.gk-merge-base`);
					let update = false;

					// Also check vscode-merge-base in regular config (VS Code compatibility)
					if (mergeBase == null) {
						mergeBase = await this.provider.config.getConfig(commonPath, `branch.${ref}.vscode-merge-base`);
						update = mergeBase != null;
					}

					if (mergeBase != null) {
						// Only a base git confirms is gone falls through to the reflog guess. One that couldn't be checked
						// is answered as stored, but not cached
						const { name, missing } = await this.provider.refs.getSymbolicReferenceNameOrMissing(
							commonPath,
							mergeBase,
							priorityOpts,
							signal,
						);
						if (!missing) {
							if (!name) {
								cacheable.invalidate();
								return mergeBase;
							}

							if (update) {
								// Self-write: the value we're storing is exactly what this factory is
								// returning, so any in-flight `branchOverviews` or `baseBranchName` entry
								// being populated against this resolution should NOT be evicted.
								void this.storeBaseBranchName(commonPath, ref, name, {
									skipInvalidation: ['branchOverviews', 'baseBranchName'],
								});
							}
							return name;
						}
					}
				} catch {}

				// Never stored: Kepler shares the file, and takes a stored base for one that was recorded
				const reflog = await this.getBaseBranchFromReflog(repoPath, commonPath, ref, priority, signal);
				if (reflog.branch != null) return reflog.branch;

				// This entry has no TTL and the `'branches'` cascade no longer clears it (a tip move can't
				// change a base), so a failed read cached as `undefined` would read as "no base branch" for
				// the rest of the session. Only a reflog that actually RAN and found nothing is an answer.
				if (reflog.failed) {
					cacheable.invalidate();
				}

				return undefined;
			},
			cancellation,
		);
	}

	/**
	 * The branch `ref` was created from, else the branch HEAD was on when it was first checked out, each as its
	 * upstream when it has one. `failed` separates "the reflog ran and had no answer" from "the read never happened" —
	 * the caller caches the former forever and must not cache the latter.
	 */
	private async getBaseBranchFromReflog(
		repoPath: string,
		commonPath: string,
		ref: string,
		priority: GitCommandPriority | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<{ branch: string | undefined; failed: boolean }> {
		const priorityOpts = priority != null ? { priority: priority } : undefined;

		try {
			const createdFrom = await this.getReflogCreatedFrom(commonPath, ref, priority, cancellation);
			if (createdFrom == null) return { branch: undefined, failed: false };

			// Check if branch created from an explicit branch
			if (createdFrom !== 'HEAD') {
				const upstream = await this.getUpstreamName(commonPath, createdFrom, priorityOpts, cancellation);
				if (upstream) return { branch: upstream, failed: false };

				const name = await this.provider.refs.getSymbolicReferenceName(commonPath, createdFrom, priorityOpts);
				if (name) return { branch: name, failed: false };
			}

			// Check if branch was created from HEAD
			const branch = ref.replace(/^refs\/heads\//, '');
			const source = await this.getCheckoutSource(
				await this.getCheckoutPath(repoPath, branch, cancellation),
				branch,
				priority,
				cancellation,
			);
			if (source == null) return { branch: undefined, failed: false };

			const upstream = await this.getUpstreamName(commonPath, source, priorityOpts, cancellation);
			if (upstream) return { branch: upstream, failed: false };

			const name = await this.provider.refs.getSymbolicReferenceName(commonPath, source, priorityOpts);
			if (name) return { branch: name, failed: false };
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			// A ref that is unborn, or gone since it was listed, has no reflog to read: an answer, not a failure
			const msg: string = ex?.toString() ?? '';
			const stderr = ex instanceof GitError ? ex.stderr : undefined;
			if (
				[GitErrors.badRevision, GitErrors.ambiguousArgument].some(
					error => error.test(msg) || (stderr != null && error.test(stderr)),
				)
			) {
				return { branch: undefined, failed: false };
			}

			// `getReflogEntries` rejects on a failed read, so a read that never happened isn't taken as "no base"
			return { branch: undefined, failed: true };
		}

		return { branch: undefined, failed: false };
	}

	/**
	 * The start point `ref`'s own reflog says it was created from (`branch: Created from <name>`), as git wrote it:
	 * a branch, `HEAD`, a sha, a tag or any other revision. `undefined` unless exactly one entry says so. Read from the
	 * reflog's file (see {@link readBaseReflog}) for a local branch the cached ref list names, else from git. Rejects
	 * when the reflog can't be read, including for a ref that doesn't exist.
	 */
	private async getReflogCreatedFrom(
		repoPath: string,
		ref: string,
		priority: GitCommandPriority | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const lines = await this.readListedBranchReflog(repoPath, ref, cancellation);
		if (lines != null) {
			let name: string | undefined;
			let count = 0;
			for (const line of lines) {
				if (line.createdFrom == null) continue;

				count++;
				name = line.createdFrom;
			}
			if (count !== 1) return undefined;

			// Git trims a reflog message's trailing whitespace, so an empty name is a match with no space after
			// `from`, which git's pattern takes and the name's own doesn't
			return name || undefined;
		}

		const entries = await this.provider.refs.getReflogEntries(
			repoPath,
			ref,
			{ grep: 'branch: Created from *.', priority: priority },
			cancellation,
		);
		if (entries.length !== 1) return undefined;

		return entries[0].message.match(/branch: Created from (.*)$/)?.[1];
	}

	/**
	 * The worktree `branch` is checked out in, whose HEAD reflog holds its checkouts; else the main worktree, never the
	 * caller's, since every worktree of the repository shares the answer
	 */
	private async getCheckoutPath(
		repoPath: string,
		branch: string,
		cancellation: AbortSignal | undefined,
	): Promise<string> {
		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		const worktreePath = findRefRecord(records, `refs/heads/${branch}`)?.worktreePath;
		return worktreePath ? normalizePath(worktreePath) : this.cache.getCommonPath(repoPath);
	}

	/**
	 * The branch HEAD was on when `branch` was first checked out at `repoPath` (the oldest `checkout: moving from
	 * <name> to <branch>` in its HEAD reflog), as git wrote it. `undefined` when there is no such entry. Rejects when the
	 * reflog can't be read.
	 */
	private async getCheckoutSource(
		repoPath: string,
		branch: string,
		priority: GitCommandPriority | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const entries = await this.provider.refs.getReflogEntries(
			repoPath,
			'HEAD',
			{ grep: `checkout: moving from .* to ${toReflogGrepLiteral(branch)}$`, priority: priority },
			cancellation,
		);

		for (let i = entries.length - 1; i >= 0; i--) {
			const match = /^checkout: moving from (\S+) to (.+)$/.exec(entries[i].message);
			if (match?.[2] === branch) return match[1];
		}
		return undefined;
	}

	/**
	 * The branch `branch` was created from, as a base for {@link resolveBase}: the name its own reflog gives, when that
	 * is a local or remote-tracking branch in the cached ref list and not `branch` itself or its copy on a remote
	 * (`git switch <branch>` creates it from `<remote>/<branch>`). Never the checkout history in HEAD's reflog, which
	 * on a long-lived checkout names whatever was checked out last. `fromHead` when the reflog says it was created
	 * from `HEAD`.
	 */
	private async getCreatedFromTarget(
		repoPath: string,
		branch: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<{ name: string | undefined; fromHead: boolean }> {
		const key = this.getBranchActivityKey(repoPath, branch);

		let name: string | undefined;
		if (this._branchCreatedFrom.has(key)) {
			name = this._branchCreatedFrom.get(key);
		} else {
			const generation = this._branchCreatedFromGenerations.get(key);
			try {
				name = await this.getReflogCreatedFrom(repoPath, `refs/heads/${branch}`, undefined, cancellation);
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;

				// Not remembered: a failed read is no answer, and a branch with no ref yet has no creation to read
				reads.pinnable = false;
				return { name: undefined, fromHead: false };
			}
			if (cancellation?.aborted) throw new CancellationError();

			if (this._branchCreatedFromGenerations.get(key) === generation) {
				this._branchCreatedFrom.set(key, name);
			}
		}

		if (name === 'HEAD') return { name: undefined, fromHead: true };

		return { name: await this.getListedBaseName(repoPath, name, branch, reads, cancellation), fromHead: false };
	}

	/**
	 * For a branch its reflog says was created from `HEAD`, the branch HEAD was on when it was first checked out (see
	 * {@link getCheckoutSource}), read in the worktree it is checked out in, else the main worktree, and kept as a base
	 * like {@link getCreatedFromTarget}'s. Remembered once found, as the created-from name is; a reflog with no such
	 * entry yet marks the answer for eviction on the next checkout, which may write one.
	 */
	private async getInferredCreatedFrom(
		repoPath: string,
		branch: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const key = this.getBranchActivityKey(repoPath, branch);

		let source = this._branchCheckedOutFrom.get(key);
		if (source == null) {
			const generation = this._branchCreatedFromGenerations.get(key);
			try {
				source = await this.getCheckoutSource(
					await this.getCheckoutPath(repoPath, branch, cancellation),
					branch,
					reads.priority,
					cancellation,
				);
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;

				reads.pinnable = false;
				return undefined;
			}
			if (cancellation?.aborted) throw new CancellationError();

			if (source == null) {
				reads.evictOnCheckout = true;
				return undefined;
			}

			if (this._branchCreatedFromGenerations.get(key) === generation) {
				this._branchCheckedOutFrom.set(key, source);
			}
		}

		return this.getListedBaseName(repoPath, source, branch, reads, cancellation);
	}

	/**
	 * `name` as a base for `branch`: only a local or remote-tracking branch in the cached ref list — a sha, a tag or a
	 * revision expression (`main~2`) names no `refs/heads/` or `refs/remotes/` ref — and not `branch` itself or its
	 * copy on a remote.
	 */
	private async getListedBaseName(
		repoPath: string,
		name: string | undefined,
		branch: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		// A ref starting with `-` would be parsed as a git flag
		if (!name || name === 'HEAD' || name.startsWith('-')) return undefined;

		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		const fullNames =
			name.startsWith('refs/heads/') || name.startsWith('refs/remotes/')
				? [name]
				: [`refs/heads/${name}`, `refs/remotes/${name}`];
		let listed = false;
		for (const fullName of fullNames) {
			// Its appearance would change the answer, so it is depended on while absent too
			reads.tipRefs.add(fullName);
			if ((await this.getRefTip(repoPath, records, fullName, cancellation)) != null) {
				listed = true;
				break;
			}
		}
		if (!listed) return undefined;

		// The reflog keeps a start point as typed. A full ref is answered by its short name, as `--abbrev-ref` would,
		// when that names the same ref: only a short name has an `@{u}` to defer to, and hosts look branches up by it
		if (fullNames.length === 1 && records.length) {
			const short = name.slice(name.startsWith('refs/heads/') ? 'refs/heads/'.length : 'refs/remotes/'.length);
			if (resolveRefRecord(records, short)?.name === name) {
				name = short;
			}
		}

		if (await this.isSelfRef(repoPath, name, branch, cancellation)) return undefined;

		return name;
	}

	@trace({ quiet: true })
	getAheadOfBaseConfigKey(repoPath: string, cancellation?: AbortSignal): Promise<string | undefined> {
		return this.getAheadOfBaseConfigListing(repoPath, cancellation);
	}

	@trace({ quiet: true })
	async getAheadOfBaseConfigEntries(
		repoPath: string,
		cancellation?: AbortSignal,
	): Promise<readonly (readonly [key: string, value: string | undefined])[] | undefined> {
		const listing = await this.getAheadOfBaseConfigListing(repoPath, cancellation);
		return listing != null ? parseConfigListing(listing) : undefined;
	}

	/**
	 * A checkout's listing of the config inputs to {@link getAheadOfBase}. Every checkout of a repository shares the main
	 * checkout's, unless it shows config that can differ by checkout (see `mayConfigDifferByCheckout`); then
	 * each linked checkout reads its own, and keeps doing so until one of its own reads shows config no longer can.
	 */
	private getAheadOfBaseConfigListing(
		repoPath: string,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		return this.cache.getAheadOfBaseConfigKey(
			repoPath,
			async (checkoutPath, cacheable, signal) => {
				const commonPath = this.cache.getCommonPath(checkoutPath);
				const isMain = checkoutPath === commonPath;
				if (isMain || !this._configDiffersByCheckout.has(commonPath)) {
					const shared = await this.cache.getAheadOfBaseConfigListing(
						checkoutPath,
						(path, sharedCacheable, sharedSignal) =>
							this.readAheadOfBaseConfigListing(path, sharedCacheable, sharedSignal),
						signal,
					);
					// Read in the main checkout, so it is that checkout's own
					if (isMain) {
						if (shared == null) {
							cacheable.invalidate();
						}

						return shared;
					}

					if (shared != null) {
						if (!mayConfigDifferByCheckout(shared)) return shared;

						this._configDiffersByCheckout.add(commonPath);
					}
				}

				const own = await this.readAheadOfBaseConfigListing(checkoutPath, cacheable, signal);
				if (own != null && !mayConfigDifferByCheckout(own)) {
					this._configDiffersByCheckout.delete(commonPath);
				}
				return own;
			},
			cancellation,
		);
	}

	private async readAheadOfBaseConfigListing(
		cwd: string,
		cacheable: CacheController,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		// Include every branch's tracking mapping: a recorded candidate can resolve through its own upstream.
		// Preserve repeated values and order, since multiple fetch refspecs can change that resolution. Conditional
		// includes and `extensions.worktreeConfig` tell whether one checkout's listing holds for the others.
		const result = await this.git.run(
			{ cwd: cwd, cancellation: cancellation, expectedExitCodes: [1] },
			'config',
			'--null',
			'--get-regexp',
			'^(branch\\..*\\.(remote|merge)|remote\\..*|init\\.defaultbranch|includeif\\..*|extensions\\.worktreeconfig)$',
		);
		if (cancellation?.aborted) throw new CancellationError();

		if (result.completion.status !== 'exited') {
			cacheable.invalidate();
			return undefined;
		}
		return result.stdout;
	}

	@debug({ quiet: true, exit: true })
	async getAheadOfBase(
		repoPath: string,
		branch: string | undefined,
		options?: { skipUserTarget?: boolean; preferredTarget?: string },
		cancellation?: AbortSignal,
	): Promise<AheadOfBase> {
		// `undefined`, or a name that stands for a detached HEAD, has no branch to be recorded against or to be its own base
		if (branch != null && isDetachedHead(branch)) {
			branch = undefined;
		}

		// Measured from the branch's tip as the cached ref list gives it, the list a caller's own read of HEAD comes
		// from, so every count, fork point and merge base below is taken at one commit, the one the caller reports:
		// HEAD as git finds it may be a commit that landed during the read. Only while the host validates its reads
		// (a list nothing keeps current would make the count as stale as the list, where HEAD is live), and the list
		// places the branch in this checkout; a branch checked out elsewhere, or a list without placements (git before
		// 2.23), is measured from HEAD as before
		let from = 'HEAD';
		if (branch != null && this.cache.readsAreValidated) {
			const records = (await tolerateRead(() => this.provider.refs.getRefs(repoPath, cancellation))) ?? [];
			if (cancellation?.aborted) throw new CancellationError();

			const record = findRefRecord(records, `refs/heads/${branch}`);
			const tip = record != null ? record.peeledObjectname || record.objectname : undefined;
			if (
				tip != null &&
				isSha(tip) &&
				record?.worktreePath &&
				normalizePath(record.worktreePath) === normalizePath(repoPath)
			) {
				from = tip;
			}
		}

		const reads = createBaseReads(from, branch != null ? [`refs/heads/${branch}`] : [], undefined);
		const { dependsOn } = reads;
		const measured = (answer: AheadOfBase): AheadOfBase =>
			answer.base != null && from !== 'HEAD' ? { ...answer, measuredFrom: from } : answer;

		const resolved = await this.resolveBase(repoPath, branch, branch, false, options, reads, cancellation);
		if (resolved.kind === 'upstream') {
			return withBaseReads(
				measured(await this.measureAheadOfSelfUpstream(repoPath, resolved.upstream, reads, cancellation)),
				reads,
			);
		}

		if (resolved.kind === 'none') {
			let unborn = false;
			// A detached HEAD always has a commit, and so does a branch the cached refs list
			if (branch != null) {
				try {
					const records = await this.provider.refs.getRefs(repoPath, cancellation);
					unborn =
						findRefTip(records, `refs/heads/${branch}`) == null &&
						(await this.isUnbornHead(repoPath, cancellation));
				} catch (ex) {
					if (isCancellationError(ex)) throw ex;
				}
			}

			return withBaseReads(
				{ base: undefined, reason: unborn ? 'unborn' : 'none', dependsOn: [...dependsOn] },
				reads,
			);
		}

		// A base that is the branch itself, locally or as its copy on one of the repo's remotes, at HEAD's own commit has
		// nothing to measure against: no base, not "0 ahead" (an up-to-date `main` targeting `origin/main`). At a different
		// commit it stays the base, since the work ahead of it is work not yet pushed
		if (
			resolved.tier !== 'preferred' &&
			branch != null &&
			(await this.isSelfAtTip(repoPath, resolved.target.ref, branch, reads, cancellation))
		) {
			return withBaseReads({ base: undefined, reason: 'self', dependsOn: [...dependsOn] }, reads);
		}

		// Only `getMergeTarget`'s options reach the pull request and the reflog guess
		const tier = resolved.tier as AheadOfBaseTier;
		return withBaseReads(
			measured(await this.measureAheadOfBase(repoPath, resolved.target, tier, reads, cancellation)),
			reads,
		);
	}

	@debug({ quiet: true, exit: true })
	async getAheadOfBaseAfterBaseMove(
		repoPath: string,
		branch: string | undefined,
		previous: {
			readonly head: string;
			readonly base: NonNullable<AheadOfBase['base']>;
			readonly dependsOn: readonly string[];
			readonly defaultBranch?: string | null;
			readonly measuredFrom?: string;
		},
		moved: readonly string[],
		cancellation?: AbortSignal,
	): Promise<AheadOfBase | undefined> {
		const { head, base } = previous;
		const oldTip = base.sha;
		if (oldTip == null || !moved.length) return undefined;
		// A preferred target comes only from an option this re-measure doesn't take. And the default branch takes an
		// upstream HEAD already contains as its own fork point, which no longer holds once the upstream moves past
		// HEAD's history; a fresh read then asks git for the fork point instead.
		if (base.tier === 'preferred' || (base.tier === 'upstream' && base.forkPoint === oldTip)) return undefined;

		try {
			const records = await this.provider.refs.getRefs(repoPath, cancellation);
			const record = records.length ? resolveRefRecord(records, base.ref) : undefined;
			if (record == null) return undefined;

			// The local branch tracking the base, which the base was chosen over, may have moved instead of it or with it
			const tracking = await this.getMovedTrackingBranch(
				repoPath,
				branch,
				previous,
				moved,
				records,
				record.name,
				cancellation,
			);
			if (cancellation?.aborted) throw new CancellationError();
			if (!moved.includes(record.name) && (tracking == null || moved.some(r => r !== tracking))) return undefined;
			// A name more than one listed ref answers to may now resolve to another ref than the one measured (a tag
			// created over a branch's name), and `--fork-point` refuses it outright, falling back to the merge base
			if (isAmbiguousRefName(records, base.ref)) return undefined;

			if (!moved.includes(record.name)) {
				return await this.getAheadOfBaseAfterTrackingBranchMove(
					repoPath,
					branch,
					previous,
					records,
					record,
					tracking!,
					cancellation,
				);
			}

			const newTip = record.peeledObjectname || record.objectname;
			// Back at the old tip, a move in between may still have left the reflog `--fork-point` reads changed
			if (!newTip || newTip === oldTip) return undefined;
			if (branch != null && !isDetachedHead(branch) && findRefTip(records, `refs/heads/${branch}`) !== head) {
				return undefined;
			}

			let remoteHeadMoved = false;
			for (const ref of moved) {
				if (ref === record.name || ref === tracking) continue;
				// A fetch lists a remote's `HEAD` along with the branch it points at; pointing anywhere else, it was
				// retargeted, which can change the default branch. The listed tip corroborates the cached symref.
				if (
					findRefTip(records, ref) !== newTip ||
					!(await this.isRemoteHeadOf(repoPath, ref, record.name, cancellation))
				) {
					return undefined;
				}

				remoteHeadMoved = true;
			}
			// One retargeted onto the base (from `origin/release` to `origin/main`, say) points at it just the same, but
			// can make another branch the default, and one retargeted to a ref at the same commit isn't named at all, so
			// whenever the previous read consulted the default it is resolved again, from the cached refs and symrefs, and
			// must be the one that read resolved
			if (remoteHeadMoved && previous.defaultBranch === undefined) return undefined;
			if (previous.defaultBranch !== undefined) {
				const defaultBranch = await this.getLocalDefaultBranchName(repoPath, new Set(), cancellation);
				if (cancellation?.aborted) throw new CancellationError();
				if ((defaultBranch ?? null) !== previous.defaultBranch) return undefined;
			}

			// The `upstream` remote's copy of a base is measured against it only while their tips differ, so a ref at
			// the old or the new tip may now be compared where it wasn't, or the other way round
			if (previous.dependsOn.some(r => r.startsWith('refs/remotes/upstream/') && !r.endsWith('/HEAD'))) {
				for (const ref of previous.dependsOn) {
					if (ref === record.name || ref.endsWith('/HEAD')) continue;

					const tip = findRefTip(records, ref);
					if (tip === oldTip || tip === newTip) return undefined;
				}
			}

			// The reasoning below compares counts taken over one history. A shallow fetch cuts the history the previous
			// answer counted (or a deepening one extends it), so the same commits count differently, and git's fork
			// point can change with them; in a shallow repository it's read in full
			if ((await this.isShallowRepository(repoPath)) !== false) return undefined;

			const movedForward = await this.getMovedForward(repoPath, records, record.name, oldTip, newTip);
			if (cancellation?.aborted) throw new CancellationError();
			if (!movedForward) return undefined;

			const { offHistory, logged } = movedForward;

			// The previous count is of HEAD's commits past the previous fork point, so as many of HEAD's commits past the
			// new tip and the commits the reflog reaches off its history, the fork point not among them, are the same
			// commits, none of them reachable from the new tip or the reflog: none reached the base, and HEAD shares no
			// more history with the base's whole reflog than before, so `--fork-point` and the merge base didn't move.
			// The fork point is checked for among them rather than left out of the count: one the reflog no longer holds
			// and the new tip doesn't reach (its entries expired since) would take everything below it out too, matching
			// a count taken past it while a full read can no longer answer it. A forward move adds a move off the fork
			// point only from an old tip that was the fork point, onto a commit holding it, past which HEAD counts the
			// same as past the merge base, so the fork point and the count past it stand.
			//
			// Every worktree the move reached shares one count of each local branch's commits past the new tip alone, for
			// the branches worktrees have checked out: one old or orphan branch no worktree uses would make the shared
			// walk reach deeper than any worktree's own count. That count is at least the count above, which leaves out
			// more. With a fork point in the old tip's history, so in the new tip's, the previous count is the same count
			// taken at the old tip, so at least this one: one that differs from it means the count above does too. An
			// equal one is the count above when leaving out more takes nothing more: with nothing off the new tip's
			// history, everything the reflog holds is in it, so a fork point the reflog supplied is too, as are the old
			// and new tips. With any other fork point (a merge base, or a commit whose reflog entry expired since), commits
			// off the new tip's history, or a HEAD no checked-out branch points at (a detached one included), this
			// worktree counts its own.
			//
			// A fork point the base was rewritten off, still a value of its reflog but off the new tip's history, sits on
			// HEAD's commits the base replayed, which the count past the new tip takes in too, so that count is never the
			// previous one. Instead, the count past the new tip and what the reflog reaches being the previous count, the
			// fork point not among it, shows the fork point is still `--fork-point`'s only answer (the one best common
			// ancestor of HEAD and every value the reflog holds), and settling it again as a full read does must keep it
			// and its count: its patches are compared against the new tip, whose newest commits may no longer hold the
			// copies.
			const forkPoint = base.forkPoint;
			const rewritten = forkPoint != null && logged.has(forkPoint) && offHistory.includes(forkPoint);
			const aheadOfNewTip = rewritten
				? undefined
				: await this.getAheadOfMovedBase(repoPath, records, newTip, head);
			if (cancellation?.aborted) throw new CancellationError();
			if (aheadOfNewTip != null && aheadOfNewTip !== base.ahead) return undefined;

			if (
				aheadOfNewTip == null ||
				offHistory.length !== 0 ||
				(forkPoint != null && forkPoint !== oldTip && forkPoint !== newTip && !logged.has(forkPoint))
			) {
				// Listed, one past the count, so the fork point's presence among them is known as well as their number
				const result = await this.git.run(
					{ cwd: repoPath, cancellation: cancellation, errors: 'ignore' },
					'rev-list',
					`--max-count=${base.ahead + 1}`,
					head,
					'--not',
					newTip,
					...offHistory,
					'--',
				);
				if (cancellation?.aborted) throw new CancellationError();
				if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;

				const past = result.stdout.split('\n').filter(sha => sha.length > 0);
				if (past.length !== base.ahead || (forkPoint != null && past.includes(forkPoint))) return undefined;
			}

			// The fork point and count shown to stand are the base's in a full read only while the tracking branch,
			// which moved too, still loses to it; a rewritten base, settled again below, is left to a full read
			// instead. `getMovedForward` already found the base's reflog at the new tip
			if (
				tracking != null &&
				(rewritten ||
					!(await this.isTrackingBranchBehindBase(
						repoPath,
						records,
						record.name,
						tracking,
						head,
						newTip,
						forkPoint,
						false,
						cancellation,
					)))
			) {
				return undefined;
			}

			if (rewritten) {
				const reads = { from: 'HEAD', priority: undefined, pinnable: true };
				const settled = await this.settleForkPointAndCount(
					repoPath,
					records,
					base.ref,
					newTip,
					forkPoint,
					base.ahead,
					reads,
					cancellation,
				);
				// One that rests on a failed read is left to a full read
				if (!reads.pinnable || !settled.counted || settled.forkPoint !== forkPoint) return undefined;
				if (settled.ahead !== base.ahead) return undefined;
			}

			return withDefaultBranch(
				withMeasuredFrom(
					{ base: { ...base, sha: newTip }, dependsOn: [...previous.dependsOn] },
					previous.measuredFrom,
				),
				previous.defaultBranch,
			);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	@debug({ quiet: true, exit: true })
	async getAheadOfBaseAfterCommit(
		repoPath: string,
		branch: string | undefined,
		previous: {
			readonly head: string;
			readonly base: NonNullable<AheadOfBase['base']>;
			readonly dependsOn: readonly string[];
			readonly defaultBranch?: string | null;
			readonly measuredFrom?: string;
		},
		head: string,
		cancellation?: AbortSignal,
	): Promise<AheadOfBase | undefined> {
		const { base } = previous;
		const { forkPoint, sha: tip } = base;
		if (branch == null || isDetachedHead(branch) || tip == null) return undefined;
		if (head === previous.head || !isSha(head) || !isSha(previous.head)) return undefined;
		// A preferred target comes only from an option this doesn't take, and the default branch takes an upstream HEAD
		// contains as its own fork point, which is left to a full read as for a move of the base. A fork point at the
		// last HEAD, or nothing counted past one, rests on a read that failed or a base at HEAD's own commit
		if (
			forkPoint == null ||
			forkPoint === previous.head ||
			base.ahead < 1 ||
			base.tier === 'preferred' ||
			(base.tier === 'upstream' && forkPoint === tip)
		) {
			return undefined;
		}

		const branchRef = `refs/heads/${branch}`;
		try {
			const records = await this.provider.refs.getRefs(repoPath, cancellation);
			if (findRefTip(records, branchRef) !== head) return undefined;

			const record = resolveRefRecord(records, base.ref);
			if (record == null || (record.peeledObjectname || record.objectname) !== tip) return undefined;
			// As for a move of the base, a name more than one listed ref answers to may now resolve to another ref than
			// the one measured; and a replace ref changes what the previous read and every walk below count
			if (isAmbiguousRefName(records, base.ref) || records.some(r => r.name.startsWith('refs/replace/'))) {
				return undefined;
			}

			// The branch's reflog, read from its file. Its newest line must move from the last HEAD to `head`, and not
			// say a merge or a rewrite did, which saves the walk below when it can't be one commit; but nothing in it
			// proves there is: `GIT_REFLOG_ACTION` lets any command write any message. And a full read takes the branch
			// it was created from only while exactly one line names one, so any line after the first that reads like
			// that (a commit's subject can) may change the base
			const lines = await this.readBaseReflog(repoPath, branchRef);
			if (lines == null) return undefined;

			const last = lines.at(-1);
			if (
				last != null &&
				(last.from !== previous.head || last.to !== head || last.mergeOrRewrite || last.createdFrom != null)
			) {
				return undefined;
			}
			if (lines.some((l, i) => i !== 0 && l.createdFrom != null)) return undefined;
			// Where the created-from and default candidates were compared, a ref the full read would compare once it
			// exists isn't among the refs it depends on while it doesn't, so one that appeared since moved no tip
			if (
				(base.tier === 'created' || base.tier === 'default') &&
				(await this.hasAppearedCandidate(repoPath, branch, previous.dependsOn, records, lines[0]?.createdFrom))
			) {
				return undefined;
			}

			// The walk below compares against one history, which a shallow fetch cuts and grafts rewrite
			if ((await this.isShallowRepository(repoPath)) !== false) return undefined;
			if ((await this.hasGrafts(repoPath)) !== false) return undefined;

			if (previous.defaultBranch !== undefined) {
				const defaultBranch = await this.getLocalDefaultBranchName(repoPath, new Set(), cancellation);
				if (cancellation?.aborted) throw new CancellationError();
				if ((defaultBranch ?? null) !== previous.defaultBranch) return undefined;
			}

			// The count is HEAD's commits not on the base unless the base was rewritten off the fork point, which leaves
			// the fork point off its tip's history. One the base's reflog holds is in that history when every move since
			// it is forward, as the full read trusts too; otherwise git says, from two commits whose answer every
			// worktree shares
			if (forkPoint !== tip) {
				const baseLines = record.name.endsWith('/HEAD')
					? undefined
					: await this.readBaseReflog(repoPath, record.name);
				const held =
					baseLines != null &&
					(baseLines[0]?.from === forkPoint || baseLines.some(l => l.to === forkPoint)) &&
					isForkPointKeptByReflog(baseLines, forkPoint, tip);
				// Kept past the ref changes that clear cached git results: with no replace refs or grafts, which decline
				// above, one commit's ancestry of another never changes
				const key = `${this.cache.getCommonPath(repoPath)}\0${forkPoint}\0${tip}`;
				if (!held && !this.forkPointsInTipHistory.has(key)) {
					const reads = { priority: undefined, pinnable: true };
					const mergeBase = await this.readMergeBase(repoPath, forkPoint, tip, false, reads, cancellation);
					if (cancellation?.aborted) throw new CancellationError();
					if (!reads.pinnable || mergeBase !== forkPoint) return undefined;

					this.forkPointsInTipHistory.set(key, true);
				}
			}

			// Every commit a full read's `--fork-point` readings and merge bases start from: each other ref's tip and
			// every value its reflog took, the one before its oldest entry included
			const refs = previous.dependsOn.filter(r => r !== branchRef);
			const reflogs = await Promise.allSettled(refs.map(r => this.readBaseReflog(repoPath, r)));
			const excluded = new Set<string>([previous.head]);
			for (const [i, ref] of refs.entries()) {
				const refLines = getSettledValue(reflogs[i]);
				if (refLines == null) return undefined;

				const refTip = getListedTip(records, ref);
				if (refTip != null) {
					excluded.add(refTip);
				}
				for (const { from, to } of refLines) {
					if (!/^0+$/.test(from)) {
						excluded.add(from);
					}
					if (!/^0+$/.test(to)) {
						excluded.add(to);
					}
				}
			}

			// The proof, from the graph: `head`'s only parent is the last HEAD, and none of those commits reaches it.
			// Then `head` is in no history but HEAD's, so HEAD shares with each ref's tip and reflog the same commits it
			// did, and every fork point, merge base and ancestry check that chose the base and settled its fork point
			// answers as before, as do the base's commits HEAD lacks. HEAD's own commits gain `head` alone, which is the
			// count a base the fork point is in the history of takes. Beyond the graph, a full read asks of HEAD only
			// whether it is at the base's tip, which `head`, unreached by it, isn't, and the created-from line above.
			const result = await this.git.run(
				{
					cwd: repoPath,
					cancellation: cancellation,
					errors: 'ignore',
					stdin: `${[head, ...Array.from(excluded, sha => `^${sha}`)].join('\n')}\n`,
				},
				'rev-list',
				'--parents',
				'--max-count=2',
				'--stdin',
			);
			if (cancellation?.aborted) throw new CancellationError();
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;
			if (result.stdout.trim() !== `${head} ${previous.head}`) return undefined;

			// The count carried must be the last HEAD's. An answer measured from it says so; one measured from HEAD as git
			// found it may have counted a commit that landed after its caller read the branch, which would be counted
			// here again, so git says
			if (previous.measuredFrom !== previous.head) {
				const counted = await this.git.run(
					{ cwd: repoPath, cancellation: cancellation, errors: 'ignore' },
					'rev-list',
					'--count',
					previous.head,
					`^${tip}`,
					'--',
				);
				if (cancellation?.aborted) throw new CancellationError();
				if (counted.completion.status !== 'exited' || counted.exitCode !== 0) return undefined;
				if (counted.stdout.trim() !== String(base.ahead)) return undefined;
			}

			return withDefaultBranch(
				{ base: { ...base, ahead: base.ahead + 1 }, dependsOn: [...previous.dependsOn], measuredFrom: head },
				previous.defaultBranch,
			);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	/**
	 * The full name of the local branch tracking the base `baseRef` (a remote-tracking ref), when `moved` names it: the
	 * default branch the previous read resolved, which the base was compared with as that branch's tracking ref. Only a
	 * branch that exists is ever named the default, so it existed for that read too. `undefined` when `moved` doesn't
	 * name it, it is the branch measured, or anything else lets its move reach the answer: a ref of an `upstream`
	 * remote, whose copy of a candidate contends with it and is skipped at its tip, or another branch that tracks it
	 * locally, which a read would compare it with as that branch's upstream. Its tracking is read from both the ref list
	 * and the config, which must agree.
	 */
	private async getMovedTrackingBranch(
		repoPath: string,
		branch: string | undefined,
		previous: { readonly dependsOn: readonly string[]; readonly defaultBranch?: string | null },
		moved: readonly string[],
		records: readonly RefRecord[],
		baseRef: string,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const name = previous.defaultBranch;
		if (!name || name === branch || !baseRef.startsWith('refs/remotes/')) return undefined;

		const ref = `refs/heads/${name}`;
		if (!moved.includes(ref)) return undefined;
		if (findRefRecord(records, ref)?.upstream !== baseRef || isAmbiguousRefName(records, name)) return undefined;

		// A contender the previous read found absent isn't among the refs it depends on, so one created since is told
		// only from the refs now listed
		const isUpstreamCopy = (r: string) => r.startsWith('refs/remotes/upstream/') && !r.endsWith('/HEAD');
		if (previous.dependsOn.some(isUpstreamCopy) || records.some(r => isUpstreamCopy(r.name))) return undefined;

		const entries = await this.getAheadOfBaseConfigEntries(repoPath, cancellation);
		if (entries == null) return undefined;

		const config = new Map<string, string[]>();
		for (const [key, value] of entries) {
			if (value == null || !key.startsWith('branch.')) continue;

			const values = config.get(key);
			if (values == null) {
				config.set(key, [value]);
			} else {
				values.push(value);
			}
		}

		// As `<name>@{u}` resolves it through the remote's default fetch refspec; anything else is left to a full read
		const remotes = config.get(`branch.${name}.remote`);
		const merges = config.get(`branch.${name}.merge`);
		if (remotes?.length !== 1 || merges?.length !== 1 || !merges[0].startsWith('refs/heads/')) return undefined;
		if (`refs/remotes/${remotes[0]}/${merges[0].slice('refs/heads/'.length)}` !== baseRef) return undefined;

		for (const [key, values] of config) {
			if (!key.endsWith('.remote') || !values.includes('.')) continue;

			const other = key.slice('branch.'.length, -'.remote'.length);
			if (other === branch) continue;

			const tracked = config.get(`branch.${other}.merge`);
			if (tracked?.includes(ref) || tracked?.includes(name)) return undefined;
		}
		return ref;
	}

	/**
	 * {@link getAheadOfBaseAfterBaseMove} after only `tracking`, the local branch tracking the base (see
	 * {@link getMovedTrackingBranch}), moved: the previous answer, unchanged, while the base, HEAD and the default
	 * branch are as that answer left them and the branch still loses to the base (see
	 * {@link isTrackingBranchBehindBase}). `record` is the base's listed ref.
	 */
	private async getAheadOfBaseAfterTrackingBranchMove(
		repoPath: string,
		branch: string | undefined,
		previous: {
			readonly head: string;
			readonly base: NonNullable<AheadOfBase['base']>;
			readonly dependsOn: readonly string[];
			readonly defaultBranch?: string | null;
			readonly measuredFrom?: string;
		},
		records: readonly RefRecord[],
		record: RefRecord,
		tracking: string,
		cancellation: AbortSignal | undefined,
	): Promise<AheadOfBase | undefined> {
		const { head, base } = previous;
		// A pull can reach the summary as two moves, the branch's named before its tracking ref's
		const tip = record.peeledObjectname || record.objectname;
		if (!tip || tip !== base.sha) return undefined;
		if (branch != null && !isDetachedHead(branch) && findRefTip(records, `refs/heads/${branch}`) !== head) {
			return undefined;
		}

		const defaultBranch = await this.getLocalDefaultBranchName(repoPath, new Set(), cancellation);
		if (cancellation?.aborted) throw new CancellationError();
		if ((defaultBranch ?? null) !== previous.defaultBranch) return undefined;

		// The counts below are compared over one history, as for a move of the base itself
		if ((await this.isShallowRepository(repoPath)) !== false) return undefined;

		const behind = await this.isTrackingBranchBehindBase(
			repoPath,
			records,
			record.name,
			tracking,
			head,
			tip,
			base.forkPoint,
			true,
			cancellation,
		);
		if (!behind) return undefined;

		return withDefaultBranch(
			withMeasuredFrom({ base: { ...base }, dependsOn: [...previous.dependsOn] }, previous.measuredFrom),
			previous.defaultBranch,
		);
	}

	/**
	 * Whether `tracking`, the local branch tracking the base `baseRef` at `baseTip` (see {@link getMovedTrackingBranch}),
	 * still loses to the base for HEAD at `head`, which forked from the base at `forkPoint`.
	 *
	 * A full read compares the branch with the base as its tracking ref (see {@link getNearestForkTarget}), and the base
	 * wins, with its own settled fork point whatever the branch's tip, whenever git reads the branch (`--fork-point`,
	 * else the merge base: either way a commit HEAD shares with the branch's tip or a value of its reflog) at or below
	 * where it reads the base. Nothing else in that read depends on the branch (see {@link getMovedTrackingBranch}), so
	 * the base's answer stands. Git's reading of the base is never below `forkPoint`: settling only moves down from it,
	 * and the base's tip (when the base is in HEAD's history) and the merge base are at or below it too, as the base's
	 * reflog holds its tip. So it is enough that HEAD shares nothing past `forkPoint` with the branch's tip and reflog:
	 * HEAD's commits they don't reach are as many as HEAD's commits past `forkPoint`, which they reach. Those are counted
	 * past the branch's tip and past `forkPoint` once for every checked-out branch, when nothing the reflog reaches off
	 * the tip's history is HEAD's; else listed by HEAD's own walk past all of it, `forkPoint` not among them.
	 *
	 * At the base's own tip no count is needed: with nothing the branch's reflog reaches off the tip's history in HEAD's,
	 * HEAD shares with the branch exactly what it shares with the base's tip, which the base's reflog holds. When git
	 * finds the one best common ancestor of HEAD and the base's reflog, everything the branch shares with HEAD is at or
	 * below it; when it reads the base's merge base with HEAD instead, the branch reads as that same commit, whether as
	 * the one best common ancestor of HEAD and the tip both share or as the merge base of the same two commits.
	 *
	 * The base's reflog must hold its tip as its newest value, or be empty, when `--fork-point` reads the tip alone
	 * (`checkBaseReflog` reads it for a caller that hasn't); the branch's must end at its tip.
	 */
	private async isTrackingBranchBehindBase(
		repoPath: string,
		records: readonly RefRecord[],
		baseRef: string,
		tracking: string,
		head: string,
		baseTip: string,
		forkPoint: string | undefined,
		checkBaseReflog: boolean,
		cancellation: AbortSignal | undefined,
	): Promise<boolean> {
		// With no fork point the base has no reading for the branch to stay below
		if (forkPoint == null) return false;

		const tip = getListedTip(records, tracking);
		if (tip == null) return false;

		if (checkBaseReflog) {
			const reflog = await this.readReflogValues(repoPath, this.cache.getCommonPath(repoPath), baseRef);
			if (cancellation?.aborted) throw new CancellationError();
			if (!reflog || (reflog.values.length !== 0 && reflog.values[0] !== baseTip)) return false;
		}

		const reach = await this.getTrackingReflogReach(repoPath, records, tracking, tip, head);
		if (cancellation?.aborted) throw new CancellationError();
		if (reach == null) return false;
		if (!reach.offHead && (tip === baseTip || tip === forkPoint)) return true;

		const pastForkPoint = await this.getAheadOfMovedBase(repoPath, records, forkPoint, head);
		if (cancellation?.aborted) throw new CancellationError();
		if (pastForkPoint == null) return false;

		if (reach.offHead) {
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'ignore' },
				'rev-list',
				`--max-count=${pastForkPoint + 1}`,
				head,
				'--not',
				tip,
				...reach.offHistory,
				'--',
			);
			if (cancellation?.aborted) throw new CancellationError();
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return false;

			// `forkPoint` is HEAD's, so it isn't among them only when the branch reaches it
			const past = result.stdout.split('\n').filter(sha => sha.length > 0);
			return past.length === pastForkPoint && !past.includes(forkPoint);
		}

		if (!reach.logged.has(forkPoint)) {
			// Two commits answer the same in every worktree, so the worktrees on one fork point share the check
			const checks = { priority: undefined, pinnable: true };
			const mergeBase = await this.readMergeBase(repoPath, forkPoint, tip, false, checks, cancellation);
			if (cancellation?.aborted) throw new CancellationError();
			if (!checks.pinnable || mergeBase !== forkPoint) return false;
		}

		const pastTip = await this.getAheadOfMovedBase(repoPath, records, tip, head);
		if (cancellation?.aborted) throw new CancellationError();
		return pastTip === pastForkPoint;
	}

	/**
	 * What `ref`'s reflog reaches at `tip` (see {@link trackingReflogReaches}), and whether any of it off the tip's
	 * history is in `head`'s, or that can't be told from the checked-out branches; `undefined` when its reflog is empty
	 * or doesn't end at `tip`, reaches too much off `tip`'s history to tell, or git couldn't say
	 */
	private async getTrackingReflogReach(
		repoPath: string,
		records: readonly RefRecord[],
		ref: string,
		tip: string,
		head: string,
	): Promise<(BaseMovedForward & { readonly offHead: boolean }) | undefined> {
		const commonPath = this.cache.getCommonPath(repoPath);
		const key = `${commonPath}\0${ref}`;
		const inputs = getBaseMoveReadInputs(records);
		const reflog = (await this.getReflogSource(repoPath, ref))?.stamp ?? inputs;
		const { checkedOut, checkedOutTips, replaced } = inputs;

		let slot = this.trackingReflogReaches.get(key);
		if (slot == null || slot.tip !== tip || slot.reflog !== reflog || slot.replaced !== replaced) {
			slot = {
				tip: tip,
				reflog: reflog,
				replaced: replaced,
				read: this.readTrackingReflogReach(repoPath, commonPath, ref, tip),
			};
			this.trackingReflogReaches.set(key, slot);
		} else {
			this.trackingReflogReaches.touch(key);
		}

		// `undefined`, when git couldn't say, isn't kept
		const { read } = slot;
		const reach = await read;
		if (reach === undefined && this.trackingReflogReaches.get(key)?.read === read) {
			this.trackingReflogReaches.delete(key);
		}
		if (!reach) return undefined;
		if (!reach.offHistory.length) return { ...reach, offHead: false };
		if (!checkedOut?.size || !checkedOutTips.has(head)) return { ...reach, offHead: true };

		let { heads } = slot;
		if (heads == null || !heads.tips.has(head)) {
			heads = { tips: checkedOutTips, read: this.readHeadsHolding(commonPath, checkedOut, reach.offHistory) };
			slot.heads = heads;
		}
		const holding = await heads.read;
		if (holding === undefined && slot.heads === heads) {
			slot.heads = undefined;
		}
		return { ...reach, offHead: holding?.has(head) ?? true };
	}

	/**
	 * Reads {@link getTrackingReflogReach}'s reach, in `commonPath`, without spawning when the reflog's file shows only
	 * moves forward. Not bound to one caller's cancellation, since every worktree the move reached rides this one read.
	 * `false` when the reflog is empty or doesn't end at `tip`, or reaches too much off its history to tell; `undefined`
	 * when git couldn't say.
	 */
	private async readTrackingReflogReach(
		repoPath: string,
		commonPath: string,
		ref: string,
		tip: string,
	): Promise<BaseMovedForward | false | undefined> {
		const lines = await this.readBaseReflog(repoPath, ref);
		if (lines?.length && lines.at(-1)!.to === tip && isReflogOnlyForward(lines)) {
			const logged = new Set(lines.map(l => l.to));
			if (!/^0+$/.test(lines[0].from)) {
				logged.add(lines[0].from);
			}
			logged.delete(tip);
			return { offHistory: [], logged: logged };
		}

		const reflog = await this.readReflogValues(repoPath, commonPath, ref);
		if (!reflog) return reflog;

		// Without a reflog `--fork-point` reads the tip alone, but then nothing shows what the branch held
		const { values, before } = reflog;
		if (!values.length || values[0] !== tip) return false;

		const logged = new Set(values);
		if (before != null) {
			logged.add(before);
		}
		logged.delete(tip);
		if (!logged.size) return { offHistory: [], logged: logged };

		try {
			// The commits the reflog reaches that `tip` doesn't; the reflog can be long, so on stdin
			const result = await this.git.run(
				{ cwd: commonPath, errors: 'ignore', stdin: `${[...logged, `^${tip}`].join('\n')}\n` },
				'rev-list',
				`--max-count=${maxOffHistoryCommits + 1}`,
				'--stdin',
			);
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;

			const off = result.stdout.split('\n').filter(sha => sha.length > 0);
			if (off.length > maxOffHistoryCommits) return false;

			return { offHistory: off, logged: logged };
		} catch {
			return undefined;
		}
	}

	/**
	 * The tips of the `checkedOut` branches holding any of `commits`, from one `for-each-ref` in `commonPath`, which holds
	 * every worktree's branches; `undefined` when git couldn't say
	 */
	private async readHeadsHolding(
		commonPath: string,
		checkedOut: ReadonlySet<string>,
		commits: readonly string[],
	): Promise<ReadonlySet<string> | undefined> {
		try {
			// A list too long for the command line is read whole and filtered
			const patterns = toRefPatterns(checkedOut) ?? ['refs/heads'];
			// Each `--contains` widens the match, so a branch is listed when it holds any of them
			const result = await this.git.run(
				{ cwd: commonPath, errors: 'ignore' },
				'for-each-ref',
				'--format=%(refname)%09%(objectname)',
				...commits.map(sha => `--contains=${sha}`),
				...patterns,
			);
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;

			const holding = new Set<string>();
			for (const line of result.stdout.split('\n')) {
				if (!line) continue;

				const [ref, sha] = line.split('\t');
				if (!ref || !sha) return undefined;

				if (checkedOut.has(ref)) {
					holding.add(sha);
				}
			}
			return holding;
		} catch {
			return undefined;
		}
	}

	/**
	 * Whether the repository is shallow, by its common git directory's `shallow` file, which spawns nothing; `undefined`
	 * when it can't be read
	 */
	private async isShallowRepository(repoPath: string): Promise<boolean | undefined> {
		try {
			const gitDir = await this.provider.config.getGitDir(repoPath);
			return (await this.context.fs.stat(joinUriPath(gitDir.commonUri ?? gitDir.uri, 'shallow'))) != null;
		} catch {
			return undefined;
		}
	}

	/**
	 * Whether the repository has a grafts file, which rewrites the parents every walk sees, by its common git directory's
	 * `info/grafts`, which spawns nothing; `undefined` when it can't be read
	 */
	private async hasGrafts(repoPath: string): Promise<boolean | undefined> {
		try {
			const gitDir = await this.provider.config.getGitDir(repoPath);
			return (await this.context.fs.stat(joinUriPath(gitDir.commonUri ?? gitDir.uri, 'info', 'grafts'))) != null;
		} catch {
			return undefined;
		}
	}

	/**
	 * Whether `records`, the cached ref list, now lists a ref a base read for `branch` that compared the created-from and
	 * default candidates would compare too, but which isn't among `dependsOn`, the refs that read depended on, as it
	 * leaves out one that was absent: the branch `createdFrom` names (as the branch's reflog gives it, see
	 * {@link getListedBaseName}), unless it is the branch itself or its copy on a remote, or the `upstream` remote's
	 * copy of a candidate `dependsOn` names (see {@link getUpstreamContender}), matched by its name's end alone
	 */
	private async hasAppearedCandidate(
		repoPath: string,
		branch: string,
		dependsOn: readonly string[],
		records: readonly RefRecord[],
		createdFrom: string | undefined,
	): Promise<boolean> {
		const depended = new Set(dependsOn);
		if (
			createdFrom &&
			createdFrom !== 'HEAD' &&
			!createdFrom.startsWith('-') &&
			!(await this.isSelfRef(repoPath, createdFrom, branch, undefined))
		) {
			const fullNames =
				createdFrom.startsWith('refs/heads/') || createdFrom.startsWith('refs/remotes/')
					? [createdFrom]
					: [`refs/heads/${createdFrom}`, `refs/remotes/${createdFrom}`];
			if (fullNames.some(n => findRefRecord(records, n) != null && !depended.has(n))) return true;
		}

		const own = `refs/heads/${branch}`;
		for (const { name } of records) {
			if (!name.startsWith('refs/remotes/upstream/') || name.endsWith('/HEAD') || depended.has(name)) continue;

			const suffix = name.slice('refs/remotes/upstream'.length);
			if (dependsOn.some(r => r !== own && r.endsWith(suffix))) return true;
		}
		return false;
	}

	/** Whether `ref` is a `refs/remotes/<remote>/HEAD` symref pointing at `target`, from the cached local symref */
	private async isRemoteHeadOf(
		repoPath: string,
		ref: string,
		target: string,
		cancellation: AbortSignal | undefined,
	): Promise<boolean> {
		if (!ref.startsWith('refs/remotes/') || !ref.endsWith('/HEAD')) return false;

		const remote = ref.slice('refs/remotes/'.length, -'/HEAD'.length);
		if (!remote) return false;

		const symref = await this.getDefaultBranchName(repoPath, remote, { local: true }, cancellation);
		return symref != null && `refs/remotes/${symref}` === target;
	}

	/**
	 * For `ref` (a full name in `records`, the cached ref list) moving from `oldTip` to `newTip`, the commits its reflog
	 * holds and those it reaches off `newTip`'s history, when it moved only forward: `oldTip` and every value its reflog
	 * took after it are in `newTip`'s history. `--fork-point` reads every reflog entry, so one in between that shares
	 * more of HEAD's history than `newTip` does (a branch's commit that landed and was force-pushed away) moves the fork
	 * point while the count stands; an older one off `newTip`'s history may hold such a commit too, which each
	 * worktree's count checks for. Without a reflog it reads only the tip. `undefined` when it didn't move only forward,
	 * or git can't say.
	 */
	private async getMovedForward(
		repoPath: string,
		records: readonly RefRecord[],
		ref: string,
		oldTip: string,
		newTip: string,
	): Promise<BaseMovedForward | undefined> {
		const commonPath = this.cache.getCommonPath(repoPath);
		const key = `${commonPath}\0${ref}`;
		const inputs = getBaseMoveReadInputs(records);
		const reflog = (await this.getReflogSource(repoPath, ref))?.stamp ?? inputs;
		const { replaced } = inputs;

		let slot = this.baseMovedForward.get(key);
		if (slot == null || slot.newTip !== newTip || slot.reflog !== reflog || slot.replaced !== replaced) {
			slot = { newTip: newTip, reflog: reflog, replaced: replaced, reads: new Map() };
			this.baseMovedForward.set(key, slot);
		} else {
			this.baseMovedForward.touch(key);
		}

		const { reads } = slot;
		let pending = reads.get(oldTip);
		if (pending == null) {
			pending = this.readMovedForward(repoPath, commonPath, ref, oldTip, newTip);
			reads.set(oldTip, pending);
		}

		// `undefined`, when git couldn't say, isn't kept
		const movedForward = await pending;
		if (movedForward === undefined && reads.get(oldTip) === pending) {
			reads.delete(oldTip);
		}
		return movedForward || undefined;
	}

	/**
	 * Where `ref`'s reflog is kept, with a stamp that changes whenever the reflog may have: its file in the common git
	 * directory, by its size and mtime, or in a reftable repository, which keeps every reflog in the same tables, read
	 * only from git, the table list's. `stamp` is `undefined` when there's no such file (a ref without a reflog); the
	 * whole answer when that can't be told.
	 */
	private async getReflogSource(
		repoPath: string,
		ref: string,
	): Promise<{ readonly stamp: string | undefined; readonly reftable: boolean; readonly uri: Uri } | undefined> {
		try {
			const gitDir = await this.provider.config.getGitDir(repoPath);
			const commonUri = gitDir.commonUri ?? gitDir.uri;
			const reftable = await this.isReftableRepository(this.cache.getCommonPath(repoPath), commonUri);
			// Git rewrites the table list with every ref update and reflog write, whichever process makes it
			const uri = reftable
				? joinUriPath(commonUri, 'reftable', 'tables.list')
				: joinUriPath(commonUri, 'logs', ref);
			const stat = await this.context.fs.stat(uri);
			return { stamp: stat != null ? `${stat.size}\0${stat.mtime}` : undefined, reftable: reftable, uri: uri };
		} catch {
			return undefined;
		}
	}

	/** Whether the repository keeps its refs in reftables, which it does for good once it has the table list */
	private isReftableRepository(commonPath: string, commonUri: Uri): Promise<boolean> {
		let detected = this.reftableRepositories.get(commonPath);
		if (detected == null) {
			detected = (async () => {
				try {
					return (await this.context.fs.stat(joinUriPath(commonUri, 'reftable', 'tables.list'))) != null;
				} catch {
					return false;
				}
			})();
			this.reftableRepositories.set(commonPath, detected);
		} else {
			this.reftableRepositories.touch(commonPath);
		}
		return detected;
	}

	/**
	 * A stamp of the common git directory's `shallow` file, by its size and mtime; `null` when the repository isn't
	 * shallow, `undefined` when that can't be read
	 */
	private async getShallowStamp(repoPath: string): Promise<string | null | undefined> {
		try {
			const gitDir = await this.provider.config.getGitDir(repoPath);
			const stat = await this.context.fs.stat(joinUriPath(gitDir.commonUri ?? gitDir.uri, 'shallow'));
			return stat != null ? `${stat.size}\0${stat.mtime}` : null;
		} catch {
			return undefined;
		}
	}

	/**
	 * The values `ref`'s reflog took, newest first, and the one it held before its oldest entry, which `--fork-point`
	 * reads too and no entry lists once the entries before it expired; `null` when that entry created the ref. Read from
	 * the reflog's file by {@link readBaseReflog} when that has it, else from git. `false` when git can't name the value
	 * before (before 2.31), `undefined` when it couldn't say.
	 */
	private async readReflogValues(
		repoPath: string,
		commonPath: string,
		ref: string,
	): Promise<{ readonly values: readonly string[]; readonly before: string | null } | false | undefined> {
		const lines = await this.readBaseReflog(repoPath, ref);
		if (lines != null) {
			const from = lines[0]?.from;
			return {
				values: lines.map(l => l.to).reverse(),
				before: from == null || /^0+$/.test(from) ? null : from,
			};
		}

		const read = await this.readReflogFromGit(commonPath, ref);
		if (!read) return read;

		return { values: read.entries.map(e => e.sha), before: read.before };
	}

	/**
	 * `ref`'s reflog entries, newest first, and the value it held before the oldest one (`null` when that entry created
	 * the ref), by asking git in `commonPath`. `false` when git can't name the value before (before 2.31), `undefined`
	 * when it couldn't say.
	 */
	private async readReflogFromGit(
		commonPath: string,
		ref: string,
	): Promise<{ readonly entries: readonly GitReflogEntry[]; readonly before: string | null } | false | undefined> {
		try {
			const entries = await this.provider.refs.getReflogEntries(commonPath, ref);
			if (!entries.length) return { entries: entries, before: null };

			// `<ref>@{<count>}` names the value before the oldest entry; git refuses it when that entry created the ref,
			// and before 2.31 refuses it either way, which leaves it unknown for good
			const before = await this.git.run(
				{ cwd: commonPath, errors: 'ignore' },
				'rev-parse',
				'--verify',
				`${ref}@{${entries.length}}`,
			);
			if (before.completion.status !== 'exited') return undefined;

			if (before.exitCode === 0) {
				const sha = before.stdout.trim();
				return sha ? { entries: entries, before: sha } : undefined;
			}
			if (!before.stderr?.includes(' only has ')) return undefined;
			if (!(await this.git.supports('git:rev-parse:reflog-oldest-old-value'))) return false;

			return { entries: entries, before: null };
		} catch {
			return undefined;
		}
	}

	/**
	 * Reads {@link getMovedForward}: the reflog by {@link readReflogValues}, then git, in `commonPath`, which holds the
	 * refs, their reflogs and the objects for every worktree. Not bound to one caller's cancellation, since every
	 * worktree the move reached rides this one read. `false` when the ref didn't move only forward, or reaches too much
	 * history off `newTip`'s to tell; `undefined` when git couldn't say.
	 */
	private async readMovedForward(
		repoPath: string,
		commonPath: string,
		ref: string,
		oldTip: string,
		newTip: string,
	): Promise<BaseMovedForward | false | undefined> {
		let since = new Set([oldTip]);
		let logged = new Set([oldTip]);
		const reflog = await this.readReflogValues(repoPath, commonPath, ref);
		if (!reflog) return reflog;

		// Newest first. The previous read may have been taken at any entry at the old tip, so everything since its oldest
		// is checked; a ref at the same commit twice was moved back, which a fast-forward never does
		const { values, before } = reflog;
		if (values.length) {
			// A reflog that moved on since the ref list was read describes another move
			if (values[0] !== newTip) return false;

			// No entry at the old tip can still mean the ref held it before its oldest entry, as after a clone, which logs
			// nothing for a remote-tracking ref; that is checked against the value before it
			const oldest = values.lastIndexOf(oldTip);
			since = new Set(values.slice(1, oldest < 0 ? undefined : oldest + 1));
			logged = new Set(values);
			if (oldest < 0) {
				if (before !== oldTip) return false;

				since.add(oldTip);
			}
			if (before != null) {
				logged.add(before);
			}
			logged.delete(newTip);
		}

		try {
			// The commits the reflog reaches that `newTip` doesn't; the reflog can be long, so on stdin
			const result = await this.git.run(
				{ cwd: commonPath, errors: 'ignore', stdin: `${[...logged, `^${newTip}`].join('\n')}\n` },
				'rev-list',
				`--max-count=${maxOffHistoryCommits + 1}`,
				'--stdin',
			);
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;

			const off = result.stdout.split('\n').filter(sha => sha.length > 0);
			if (off.length > maxOffHistoryCommits) return false;
			if (off.some(sha => since.has(sha))) return false;

			// Excluding these excludes everything the reflog reaches, with no more than these on a command line
			return { offHistory: off, logged: logged };
		} catch {
			return undefined;
		}
	}

	/**
	 * For a base moved to `newTip`, the count of the commits `newTip` lacks for `head`, from one count of each local
	 * branch a worktree has checked out in `records` (the cached ref list), by tip sha, so a detached HEAD at one of
	 * those tips finds its count too. Only those branches are counted: the one walk runs until every counted branch
	 * meets `newTip`, so an unrelated old or orphan branch would make it deeper than any worktree's own count. Which
	 * branches it counts only bounds that walk, since a commit's count past `newTip` doesn't depend on what else is
	 * counted, so a read that counted `head` answers it for a later list (one with a branch created at `newTip` since,
	 * say) while the replace refs match; a `head` it didn't count starts a read over the current list's checked-out
	 * branches. `undefined` when no checked-out branch is at `head` or `records` can't tell which are checked out, git
	 * can't count them in one pass (before 2.41), or git couldn't say.
	 */
	private async getAheadOfMovedBase(
		repoPath: string,
		records: readonly RefRecord[],
		newTip: string,
		head: string,
	): Promise<number | undefined> {
		const { checkedOut, checkedOutTips, replaced } = getBaseMoveReadInputs(records);
		if (!checkedOut?.size || !checkedOutTips.has(head)) return undefined;

		const commonPath = this.cache.getCommonPath(repoPath);
		const key = `${commonPath}\0${newTip}`;
		let slot = this.aheadOfMovedBase.get(key);
		if (slot == null || slot.replaced !== replaced || !slot.tips.has(head)) {
			slot = {
				replaced: replaced,
				tips: checkedOutTips,
				read: this.readAheadOfMovedBase(commonPath, checkedOut, newTip),
			};
			this.aheadOfMovedBase.set(key, slot);
		} else {
			this.aheadOfMovedBase.touch(key);
		}

		// `undefined`, when git couldn't say, isn't kept
		const { read } = slot;
		const aheadByTip = await read;
		if (aheadByTip === undefined && this.aheadOfMovedBase.get(key)?.read === read) {
			this.aheadOfMovedBase.delete(key);
		}
		return aheadByTip?.get(head);
	}

	/**
	 * Reads {@link getAheadOfMovedBase} for the `checkedOut` branches from git, in `commonPath`, which holds every
	 * worktree's branches. Not bound to one caller's cancellation, since every worktree the move reached rides this one
	 * read.
	 */
	private async readAheadOfMovedBase(
		commonPath: string,
		checkedOut: ReadonlySet<string>,
		newTip: string,
	): Promise<ReadonlyMap<string, number> | undefined> {
		try {
			if (!(await this.git.supports('git:for-each-ref:ahead-behind'))) return undefined;

			// A list too long for the command line is read whole and filtered
			const patterns = toRefPatterns(checkedOut) ?? ['refs/heads'];

			// `newTip` is a full sha, so no `)` can end the format atom early. for-each-ref also matches below a
			// pattern (`refs/heads/a` matches `refs/heads/a/b`), so only the exact names are kept.
			const result = await this.git.run(
				{ cwd: commonPath, errors: 'ignore' },
				'for-each-ref',
				`--format=%(refname)%09%(objectname)%09%(ahead-behind:${newTip})`,
				...patterns,
			);
			// One walk counts every checked-out branch, which a commit-graph speeds up most
			void this.provider.maintenance?.request(commonPath, 'commit-graph');
			if (result.completion.status !== 'exited' || result.exitCode !== 0) return undefined;

			const aheadByTip = new Map<string, number>();
			for (const line of result.stdout.split('\n')) {
				if (!line) continue;

				const [ref, sha, field] = line.split('\t');
				if (!ref || !sha) return undefined;
				if (!checkedOut.has(ref)) continue;

				// git leaves the field empty for a ref that isn't at a commit, which no HEAD can be at, so it's skipped
				// rather than costing every worktree the shared read
				const counted = parseAheadBehindField(field);
				if (counted == null) continue;

				aheadByTip.set(sha, counted.ahead);
			}
			return aheadByTip;
		} catch {
			return undefined;
		}
	}

	@debug({ quiet: true, exit: true })
	async getMergeTarget(
		repoPath: string,
		branch: string,
		options?: MergeTargetOptions,
		cancellation?: AbortSignal,
	): Promise<MergeTarget | undefined> {
		// A name that stands for a detached HEAD has no branch to be recorded against or to be its own target
		if (!branch || isDetachedHead(branch)) return undefined;

		const cacheKey = getMergeTargetCacheKey(branch, options);
		let resolved = false;
		const factory = async (
			_commonPath: string,
			cacheable: CacheController,
			signal?: AbortSignal,
		): Promise<CachedMergeTarget> => {
			resolved = true;

			const { entry, pinnable } = await this.resolveMergeTarget(
				repoPath,
				branch,
				options,
				signal ?? cancellation,
			);
			if (!pinnable) {
				cacheable.invalidate();
			}
			return entry;
		};

		let entry = await this.cache.getMergeTarget(repoPath, cacheKey, factory, cancellation);
		if (!resolved && !(await this.isMergeTargetCurrent(repoPath, branch, entry, options, cancellation))) {
			this.cache.deleteMergeTarget(repoPath, cacheKey, entry);
			entry = await this.cache.getMergeTarget(repoPath, cacheKey, factory, cancellation);
		}
		if (cancellation?.aborted) throw new CancellationError();

		return entry.selfAtTip && !options?.keepSelfAtTip ? undefined : entry.result;
	}

	/**
	 * Where {@link getMergeTarget} measures `branch` from: its local branch's ref, or — for a remote-tracking branch given
	 * by its short name (`origin/feature`) — that ref, with `selfName` its name on the remote
	 */
	private async getMergeTargetSource(
		repoPath: string,
		branch: string,
		records: readonly RefRecord[],
		cancellation: AbortSignal | undefined,
	): Promise<{ from: string; selfName: string; remoteBranch: boolean }> {
		if (
			findRefRecord(records, `refs/heads/${branch}`) != null ||
			findRefRecord(records, `refs/remotes/${branch}`) == null
		) {
			return { from: `refs/heads/${branch}`, selfName: branch, remoteBranch: false };
		}

		const split = splitRemoteBranchName(branch, await this.getRemoteNames(repoPath, cancellation));
		return { from: `refs/remotes/${branch}`, selfName: split?.[1] ?? branch, remoteBranch: true };
	}

	/** Resolves {@link getMergeTarget}'s answer with what it was read from; `pinnable` is false when it can't be confirmed later */
	private async resolveMergeTarget(
		repoPath: string,
		branch: string,
		options: MergeTargetOptions | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<{ entry: CachedMergeTarget; pinnable: boolean }> {
		// Stamped before any merge base is read, so a deepening fetch landing in between leaves the answer stale
		const [records, configKey, shallow] = await Promise.all([
			this.provider.refs.getRefs(repoPath, cancellation),
			tolerateRead(() => this.getAheadOfBaseConfigKey(repoPath, cancellation)),
			this.getShallowStamp(repoPath),
		]);
		const { replaced } = getBaseMoveReadInputs(records);
		const { from, selfName, remoteBranch } = await this.getMergeTargetSource(
			repoPath,
			branch,
			records,
			cancellation,
		);

		// A branch with no commit yet, or none by that name, has nothing to measure from until one of these appears
		if (records.length && getListedTip(records, from) == null) {
			return {
				entry: {
					result: undefined,
					selfAtTip: false,
					tips: [
						[from, undefined],
						[`refs/remotes/${branch}`, undefined],
					],
					replaced: replaced,
					shallow: shallow ?? null,
					configKey: configKey,
					stored: undefined,
					evictOnCheckout: false,
				},
				pinnable: configKey != null && shallow !== undefined,
			};
		}

		const reads = createBaseReads(from, [from], options?.priority);
		// An empty list is a failed enumeration (see `getRefTip`), with no tips to confirm the answer against later
		reads.pinnable = records.length !== 0 && configKey != null && shallow !== undefined;

		const resolved = await this.resolveBase(repoPath, branch, selfName, remoteBranch, options, reads, cancellation);

		let result: MergeTarget | undefined;
		let selfAtTip = false;
		if (resolved.kind === 'upstream') {
			const upstream = resolved.upstream;
			if (upstream != null) {
				selfAtTip = upstream.sha === (await this.getRefTip(repoPath, records, from, cancellation));
				let forkPoint: string | undefined = upstream.sha;
				if (!selfAtTip) {
					forkPoint = await this.getForkPoint(repoPath, upstream.ref, reads, cancellation);
					({ forkPoint } = await this.settleForkPoint(
						repoPath,
						records,
						upstream.ref,
						upstream.sha,
						forkPoint,
						reads,
						cancellation,
					));
				}
				result = { ref: upstream.ref, forkPoint: forkPoint, tier: 'upstream' };
			}
		} else if (resolved.kind === 'target') {
			result = { ref: resolved.target.ref, forkPoint: resolved.target.forkPoint, tier: resolved.tier };
			selfAtTip =
				resolved.tier !== 'preferred' &&
				(await this.isSelfAtTip(repoPath, result.ref, selfName, reads, cancellation));
		}

		// The tolerant reads above answer a cancelled run as "nothing there"; that is no answer, and must not be cached
		if (cancellation?.aborted) throw new CancellationError();

		const tips: [string, string | undefined][] = [];
		for (const ref of new Set([...reads.dependsOn, ...reads.tipRefs])) {
			tips.push([ref, getListedTip(records, ref)]);
		}

		return {
			entry: {
				result: result,
				selfAtTip: selfAtTip,
				tips: tips,
				replaced: replaced,
				shallow: shallow ?? null,
				configKey: configKey,
				stored: reads.stored,
				pullRequest: reads.pullRequest,
				localDefault: reads.localDefault,
				remoteDefault: reads.remoteDefault,
				fallbackDefault: reads.fallbackDefault,
				evictOnCheckout: reads.evictOnCheckout,
			},
			pinnable: reads.pinnable,
		};
	}

	/** Whether everything `entry` was read from still reads the same; while nothing changed, every read here is cached */
	private async isMergeTargetCurrent(
		repoPath: string,
		branch: string,
		entry: CachedMergeTarget,
		options: MergeTargetOptions | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<boolean> {
		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		if (!records.length) return false;

		for (const [ref, tip] of entry.tips) {
			if (getListedTip(records, ref) !== tip) return false;
		}

		if (getBaseMoveReadInputs(records).replaced !== entry.replaced) return false;
		if (entry.shallow != null && (await this.getShallowStamp(repoPath)) !== entry.shallow) return false;

		if ((await tolerateRead(() => this.getAheadOfBaseConfigKey(repoPath, cancellation))) !== entry.configKey) {
			return false;
		}

		// Compared here rather than left to the gk config reconcile, which reaches a watcher-reported change only
		// asynchronously; the gk config map itself is dropped at once
		if (entry.stored != null) {
			const stored = await this.readStoredMergeKeys(repoPath, branch, options?.inferBase, undefined);
			if (stored.some((value, i) => value !== entry.stored![i])) return false;
		}

		if (entry.localDefault !== undefined) {
			const name = await this.getLocalDefaultBranchName(repoPath, new Set(), cancellation);
			if ((name ?? null) !== entry.localDefault) return false;
		}

		if (entry.remoteDefault != null) {
			// Never asks the remote: once the cached answer is gone, the target is resolved again
			const cached = this.cache.peekDefaultBranchName(repoPath, entry.remoteDefault.remote);
			if (cached == null) return false;
			if (((await tolerateRead(() => cached)) ?? null) !== entry.remoteDefault.name) return false;
		}

		if (entry.fallbackDefault !== undefined) {
			const fallback = (await tolerateRead(options?.getFallbackDefaultBranch))?.trim() || undefined;
			if ((fallback ?? null) !== entry.fallbackDefault) return false;
		}

		if (entry.pullRequest !== undefined) {
			const getAssociatedPullRequest = options?.getAssociatedPullRequest;
			if (getAssociatedPullRequest == null) return false;

			const pr = await this.getPullRequestBaseCandidate(
				repoPath,
				branch,
				getAssociatedPullRequest,
				undefined,
				cancellation,
			);
			if ((pr?.ref ?? null) !== entry.pullRequest) return false;
		}

		return true;
	}

	/**
	 * The base `branch` is measured against from `reads.from`, in {@link getMergeTarget}'s order; `getAheadOfBase`'s
	 * options never reach the pull request, the reflog guess or the remote. `selfName` is the name a self check
	 * compares with: `branch`, or a remote-tracking branch's name on its remote, which has no stored targets, reflog or
	 * upstream of its own. A `'preferred'` target is already known not to be the branch itself at `from`'s commit; any
	 * other target isn't checked here.
	 */
	private async resolveBase(
		repoPath: string,
		branch: string | undefined,
		selfName: string | undefined,
		remoteBranch: boolean,
		options: MergeTargetOptions | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<ResolvedBase> {
		const preferredTarget = options?.preferredTarget?.trim() || undefined;
		if (preferredTarget != null) {
			let target = await this.getNearestForkTarget(repoPath, branch, preferredTarget, reads, cancellation);
			if (
				target != null &&
				selfName != null &&
				(await this.isSelfAtTip(repoPath, target.ref, selfName, reads, cancellation))
			) {
				target = undefined;
			}

			// The tolerant reads above answer a cancelled run as "nothing there"; that is no answer
			if (cancellation?.aborted) throw new CancellationError();
			if (target != null) return { kind: 'target', target: target, tier: 'preferred' };
		}

		let target: ForkTarget | undefined;
		let tier: MergeTargetTier = 'default';
		if (branch != null) {
			const stored = await this.getStoredBaseTarget(repoPath, branch, remoteBranch, options, reads, cancellation);
			if (stored != null) {
				({ target, tier } = stored);
			}
		}

		if (target == null) {
			const defaultBranch = await this.getDefaultBranchForBase(repoPath, options, reads, cancellation);
			if (branch != null && defaultBranch === branch) {
				// A remote-tracking default branch, with no local branch of its name, is its own base at its own commit
				if (remoteBranch) {
					addRefDependencies(reads.dependsOn, branch);
					const records = await this.provider.refs.getRefs(repoPath, cancellation);
					const tip = await this.getRefTip(repoPath, records, reads.from, cancellation);
					if (cancellation?.aborted) throw new CancellationError();

					return tip != null
						? { kind: 'target', target: { ref: branch, forkPoint: tip }, tier: 'default' }
						: { kind: 'none' };
				}

				// Before the reflog read: the default branch measures against its own upstream, even a gitflow
				// `develop` created from `main`
				return {
					kind: 'upstream',
					upstream: await this.getSelfUpstreamTarget(repoPath, branch, reads, cancellation),
				};
			}

			const createdFrom =
				branch != null && !remoteBranch
					? await this.getCreatedFromSource(repoPath, branch, options, reads, cancellation)
					: undefined;
			if (createdFrom != null) {
				const created = await this.getCreatedFromForkTarget(
					repoPath,
					branch,
					createdFrom,
					defaultBranch,
					reads,
					cancellation,
				);
				if (created != null) {
					({ target, tier } = created);
				}
			} else {
				target = await this.getUpstreamNearestForkTarget(repoPath, branch, defaultBranch, reads, cancellation);
			}
		}

		// The tolerant reads above answer a cancelled run as "nothing there"; that is no answer
		if (cancellation?.aborted) throw new CancellationError();

		return target != null ? { kind: 'target', target: target, tier: tier } : { kind: 'none' };
	}

	/**
	 * The first usable stored candidate, most trusted first: the user's merge target (unless `skipUserTarget`), the
	 * detected one, the pull request's base (`getAssociatedPullRequest`, read only when neither is usable), then the
	 * recorded base — only its stored value (and with `inferBase`, VS Code's), never `getBaseBranchName`'s reflog
	 * guess, which on a long-lived checkout names whatever branch was last checked out from. A remote-tracking branch
	 * has no stored keys of its own, so only its pull request's base is tried, and never recorded.
	 */
	private async getStoredBaseTarget(
		repoPath: string,
		branch: string,
		remoteBranch: boolean,
		options: MergeTargetOptions | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<{ target: ForkTarget; tier: MergeTargetTier } | undefined> {
		let stored: readonly (string | undefined)[] = [];
		if (!remoteBranch) {
			stored = await this.readStoredMergeKeys(repoPath, branch, options?.inferBase, reads);
			reads.stored = stored;
		}
		const [user, detected, legacyDetected, recorded, vscodeRecorded] = stored;

		const tried = new Set<string>();
		const measure = async (candidate: string | undefined): Promise<ForkTarget | undefined> => {
			candidate = candidate?.trim();
			if (!candidate || tried.has(candidate)) return undefined;

			tried.add(candidate);
			return this.getNearestForkTarget(repoPath, branch, candidate, reads, cancellation);
		};

		let target: ForkTarget | undefined;
		if (!options?.skipUserTarget) {
			target = await measure(user);
			if (target != null) return { target: target, tier: 'user' };
		}

		target = await measure(detected ?? legacyDetected);
		if (target != null) return { target: target, tier: 'detected' };

		if (options?.getAssociatedPullRequest != null) {
			const pr = await this.getPullRequestBaseCandidate(
				repoPath,
				branch,
				options.getAssociatedPullRequest,
				reads,
				cancellation,
			);
			target = await measure(pr?.ref);
			if (pr != null && target != null) {
				// A stacked pull request's base is the layer below it, deleted when the stack merges, and a stored
				// target outranks every later source for as long as its branch lingers (an unpruned remote-tracking
				// ref). Use it for this lookup, but don't record it — nor for a remote-tracking branch, which has no keys
				if (pr.stacked || remoteBranch) {
					reads.pullRequest = pr.ref;
				} else {
					// Skips the overview's invalidation: it is about to cache its body against this same target
					void this.storeMergeTargetBranchName(repoPath, branch, pr.ref, {
						skipInvalidation: ['branchOverviews'],
					});
					// The next read finds it stored, as the detected target
					reads.pinnable = false;
				}
				return { target: target, tier: 'pr' };
			}

			reads.pullRequest = pr?.ref ?? null;
		}

		target = await measure(recorded);
		if (target != null) return { target: target, tier: 'recorded' };

		if (!recorded?.trim() && vscodeRecorded?.trim()) {
			target = await measure(vscodeRecorded);
			if (target != null) {
				// Self-write: VS Code's recorded base, kept as GitLens's
				void this.storeBaseBranchName(repoPath, branch, vscodeRecorded.trim(), {
					skipInvalidation: ['branchOverviews', 'baseBranchName'],
				});
				// The next read finds it stored
				reads.pinnable = false;
				return { target: target, tier: 'recorded' };
			}
		}

		return undefined;
	}

	/**
	 * The branch's stored merge keys as read, in {@link storedMergeKeys} order, then VS Code's recorded base when
	 * `inferBase`. A failed read is absent, and leaves `reads`' answer unpinned.
	 */
	private readStoredMergeKeys(
		repoPath: string,
		branch: string,
		inferBase: boolean | undefined,
		reads: BaseReads | undefined,
	): Promise<(string | undefined)[]> {
		const read = async (get: () => Promise<string | undefined>): Promise<string | undefined> => {
			try {
				return await get();
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;

				if (reads != null) {
					reads.pinnable = false;
				}
				return undefined;
			}
		};

		return Promise.all([
			...storedMergeKeys.map(key =>
				read(() => this.provider.config.getGkConfig(repoPath, `branch.${branch}.${key}`)),
			),
			inferBase
				? read(() => this.provider.config.getConfig(repoPath, `branch.${branch}.vscode-merge-base`))
				: undefined,
		]);
	}

	/**
	 * The pull request's base as a candidate on the branch's remote; `undefined` when there is none, the branch has no
	 * remote, or either can't be read (which leaves `reads`' answer unpinned)
	 */
	private async getPullRequestBaseCandidate(
		repoPath: string,
		branch: string,
		getAssociatedPullRequest: NonNullable<MergeTargetOptions['getAssociatedPullRequest']>,
		reads: BaseReads | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<{ ref: string; stacked: boolean } | undefined> {
		try {
			const pr = await getAssociatedPullRequest();
			const base = pr?.refs?.base?.branch?.trim();
			if (!base) return undefined;

			const ref = await this.getBranch(repoPath, branch, undefined, cancellation);
			if (ref == null) return undefined;

			// A branch with no remote upstream has no remote to find the pull request's base on
			const { remote } = await resolveBranchRemote(this.provider, repoPath, ref, cancellation);
			if (remote == null) return undefined;

			return { ref: `${remote}/${base}`, stacked: pr?.stack != null };
		} catch (ex) {
			// The callback is the first caller's, so its cancellation is a failed read for a shared lookup still wanted
			if (isCancellationError(ex) && (cancellation?.aborted ?? true)) throw ex;

			if (reads != null) {
				reads.pinnable = false;
			}
			return undefined;
		}
	}

	/**
	 * The default branch for {@link resolveBase}: {@link getLocalDefaultBranchName}; when that names none, with
	 * `defaultBranch: 'remote'`, the default the first of those remotes reports; then `getFallbackDefaultBranch`. A
	 * remote-qualified answer is taken as its local branch when there is one
	 */
	private async getDefaultBranchForBase(
		repoPath: string,
		options: MergeTargetOptions | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		let name = await this.getLocalDefaultBranchName(repoPath, reads.dependsOn, cancellation);
		reads.localDefault = name ?? null;
		if (name != null) return name;

		if (options?.defaultBranch === 'remote') {
			const [remote] = await this.getPreferredRemotes(repoPath, cancellation);
			if (remote != null) {
				let symref: string | undefined;
				try {
					symref = await this.getDefaultBranchName(
						repoPath,
						remote,
						reads.priority != null ? { priority: reads.priority } : undefined,
						cancellation,
					);
				} catch (ex) {
					if (isCancellationError(ex)) throw ex;

					reads.pinnable = false;
				}
				reads.remoteDefault = { remote: remote, name: symref ?? null };

				// A remote name can hold a slash, so strip exactly the remote's own prefix
				const local = symref?.startsWith(`${remote}/`) ? symref.slice(remote.length + 1) : undefined;
				if (symref && local) {
					name = await this.preferListedLocalBranch(repoPath, symref, local, reads, cancellation);
				}
			}
		}

		if (name == null && options?.getFallbackDefaultBranch != null) {
			let fallback: string | undefined;
			try {
				fallback = (await options.getFallbackDefaultBranch())?.trim() || undefined;
			} catch (ex) {
				// As the pull request's callback (see `getPullRequestBaseCandidate`)
				if (isCancellationError(ex) && (cancellation?.aborted ?? true)) throw ex;

				reads.pinnable = false;
			}
			reads.fallbackDefault = fallback ?? null;
			name = fallback;

			// Named remote-qualified (`origin/main`) like the remote's own answer, so it too is its local branch when
			// there is one — else the default branch itself is never recognized as such
			const local =
				fallback != null
					? splitRemoteBranchName(fallback, await this.getRemoteNames(repoPath, cancellation))?.[1]
					: undefined;
			if (fallback != null && local) {
				name = await this.preferListedLocalBranch(repoPath, fallback, local, reads, cancellation);
			}
		}

		return name;
	}

	/** `local` when the cached ref list names that branch (depended on either way), else `remoteName` */
	private async preferListedLocalBranch(
		repoPath: string,
		remoteName: string,
		local: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<string> {
		addRefDependencies(reads.dependsOn, local);
		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		return (await this.getRefTip(repoPath, records, local, cancellation)) != null ? local : remoteName;
	}

	/**
	 * The branch `branch` was created from (tier `'created'`); with `inferBase`, for one created from `HEAD`, the
	 * branch HEAD was on when it was first checked out (tier `'inferred'`)
	 */
	private async getCreatedFromSource(
		repoPath: string,
		branch: string,
		options: MergeTargetOptions | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<{ name: string; tier: 'created' | 'inferred' } | undefined> {
		const createdFrom = await this.getCreatedFromTarget(repoPath, branch, reads, cancellation);
		if (createdFrom.name != null) return { name: createdFrom.name, tier: 'created' };
		if (!createdFrom.fromHead || !options?.inferBase) return undefined;

		const inferred = await this.getInferredCreatedFrom(repoPath, branch, reads, cancellation);
		return inferred != null ? { name: inferred, tier: 'inferred' } : undefined;
	}

	/**
	 * The base for a branch created from `createdFrom`: that branch, unless the default branch forked strictly nearer
	 * HEAD, as it does once `createdFrom` merged into it and the branch was rebased onto it. A stacked branch's
	 * unmerged parent forked nearer, and stays its base, also once the default was moved onto one of the branch's
	 * commits and back, since both fork points are settled. `undefined` when neither is usable.
	 */
	private async getCreatedFromForkTarget(
		repoPath: string,
		branch: string | undefined,
		createdFrom: { name: string; tier: 'created' | 'inferred' },
		defaultBranch: string | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<{ target: ForkTarget; tier: MergeTargetTier } | undefined> {
		const { name } = createdFrom;
		const skipDefault =
			defaultBranch == null ||
			name === defaultBranch ||
			name === `refs/heads/${defaultBranch}` ||
			name === `refs/remotes/${defaultBranch}`;
		const [created, fallback] = await Promise.all([
			this.getUpstreamNearestForkTarget(repoPath, branch, name, reads, cancellation),
			skipDefault
				? undefined
				: this.getUpstreamNearestForkTarget(repoPath, branch, defaultBranch, reads, cancellation),
		]);
		if (created == null) return fallback != null ? { target: fallback, tier: 'default' } : undefined;

		if (
			created.forkPoint != null &&
			fallback?.forkPoint != null &&
			created.forkPoint !== fallback.forkPoint &&
			(await this.provider.commits.isAncestorOf(repoPath, created.forkPoint, fallback.forkPoint, cancellation))
		) {
			return { target: fallback, tier: 'default' };
		}
		return { target: created, tier: createdFrom.tier };
	}

	/** Counts HEAD's commits past `target` for {@link getAheadOfBase} */
	private async measureAheadOfBase(
		repoPath: string,
		target: ForkTarget,
		tier: AheadOfBaseTier,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<AheadOfBase> {
		const { dependsOn } = reads;
		const [countsResult, refsResult] = await Promise.allSettled([
			this.countAgainstBase(repoPath, target.ref, reads.from, cancellation),
			// The same cached `for-each-ref` the branch list reads, so the tip usually costs nothing
			this.provider.refs.getRefs(repoPath, cancellation),
		]);
		if (cancellation?.aborted) throw new CancellationError();
		if (countsResult.status === 'rejected') throw countsResult.reason;

		const counts = countsResult.value;
		if (counts == null) return { base: undefined, reason: 'unborn', dependsOn: [...dependsOn] };

		const records = getSettledValue(refsResult, []);
		const sha = findRefTip(records, target.ref);
		// A base with nothing HEAD lacks is an ancestor of HEAD, so everything past its tip is only HEAD's, even a commit
		// `--fork-point` found in its reflog from before it was moved back
		const { forkPoint, ahead } =
			counts.left === 0 && sha != null
				? { forkPoint: sha, ahead: counts.right }
				: await this.countPastForkPoint(
						repoPath,
						target.ref,
						{ forkPoint: target.forkPoint, rewritten: target.rewritten ?? false },
						counts.right,
						reads,
						cancellation,
					);
		return {
			base: { ref: target.ref, ahead: ahead, sha: sha, forkPoint: forkPoint, tier: tier },
			dependsOn: [...dependsOn],
		};
	}

	/**
	 * HEAD's count past `settled`, a fork point of `ref`, from `ahead`, its count past their merge base: that count,
	 * unless `ref` was rewritten off the fork point, where it's counted past it, since that's what HEAD lists past it.
	 * When that count can't be read, the merge base is taken, with `ahead`, and `reads.pinnable` cleared; the fork point
	 * stays, with `ahead`, only when the merge base can't be read either.
	 */
	private async countPastForkPoint(
		repoPath: string,
		ref: string,
		settled: SettledFork,
		ahead: number,
		reads: Pick<BaseReads, 'from' | 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<SettledForkPoint> {
		const { forkPoint } = settled;
		if (!settled.rewritten || forkPoint == null) return { forkPoint: forkPoint, ahead: ahead, counted: false };

		try {
			const counts = await this.countAgainstBase(repoPath, forkPoint, reads.from, cancellation);
			if (counts != null) return { forkPoint: forkPoint, ahead: counts.right, counted: true };
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
		}

		reads.pinnable = false;
		const read = { priority: reads.priority, pinnable: true };
		const mergeBase = await this.readMergeBase(repoPath, reads.from, ref, false, read, cancellation);
		return { forkPoint: read.pinnable ? mergeBase : forkPoint, ahead: ahead, counted: false };
	}

	/** {@link settleForkPoint} from `reads.from`, then {@link countPastForkPoint} */
	private async settleForkPointAndCount(
		repoPath: string,
		records: readonly RefRecord[],
		ref: string,
		tip: string | undefined,
		forkPoint: string | undefined,
		ahead: number,
		reads: Pick<BaseReads, 'from' | 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<SettledForkPoint> {
		const fromHead = { from: reads.from, priority: reads.priority, pinnable: true };
		const settled = await this.settleForkPoint(repoPath, records, ref, tip, forkPoint, fromHead, cancellation);
		if (!fromHead.pinnable) {
			reads.pinnable = false;
		}
		return this.countPastForkPoint(repoPath, ref, settled, ahead, reads, cancellation);
	}

	/**
	 * Where `reads.from` forked from `ref` (a base at `tip`), from `forkPoint`, git's reading of `ref`'s reflog. A fork
	 * point the base left behind (rebased, moved back and on, reset and moved on in one fetch) is settled by patch: the
	 * commits it holds that the base lacks are compared with the base's, and `reads.from` forked below the first one the
	 * base has no copy of (`rewritten`), the merge base when that's the oldest. Only where that answer is known is the
	 * comparison skipped: when the reflog's file shows every move since the fork point forward, which spawns nothing, or
	 * one ancestry check finds the fork point in the tip's history (it stays), the tip in the fork point's (the tip,
	 * which `reads.from` holds), or no history shared (the merge base). A read that fails clears `reads.pinnable` and
	 * takes the merge base, which never hides a commit; `forkPoint` stays only when that read fails too.
	 */
	private async settleForkPoint(
		repoPath: string,
		records: readonly RefRecord[],
		ref: string,
		tip: string | undefined,
		forkPoint: string | undefined,
		reads: Pick<BaseReads, 'from' | 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<SettledFork> {
		const kept = { forkPoint: forkPoint, rewritten: false };
		if (forkPoint == null || forkPoint === tip) return kept;
		// `--fork-point` refuses a name more than one listed ref answers to, so git's reading is already the merge base
		if (isAmbiguousRefName(records, ref)) return kept;

		const mergeBaseOrKept = async (): Promise<SettledFork> => {
			const read = { priority: reads.priority, pinnable: true };
			const mergeBase = await this.readMergeBase(repoPath, reads.from, ref, false, read, cancellation);
			if (read.pinnable) return { forkPoint: mergeBase, rewritten: false };

			reads.pinnable = false;
			return kept;
		};
		// With no tip in the ref list to check git's reading against, it could be a commit the base dropped
		if (tip == null) return mergeBaseOrKept();

		// A remote's `HEAD` keeps a reflog of its own, while `--fork-point` reads the one of the branch it points at
		const record = resolveRefRecord(records, ref);
		const lines =
			record != null && !record.name.endsWith('/HEAD')
				? await this.readBaseReflog(repoPath, record.name)
				: undefined;
		if (cancellation?.aborted) throw new CancellationError();
		if (lines != null && isForkPointKeptByReflog(lines, forkPoint, tip)) return kept;

		// Two commits answer the same in every worktree, so the worktrees on one base share the check
		const checks = { priority: reads.priority, pinnable: true };
		const mergeBase = await this.readMergeBase(repoPath, forkPoint, tip, false, checks, cancellation);
		if (!checks.pinnable) {
			reads.pinnable = false;
			return mergeBaseOrKept();
		}
		if (mergeBase === forkPoint) return kept;
		if (mergeBase === tip) return { forkPoint: tip, rewritten: false };
		// A move to history sharing nothing with the fork point leaves no commit of the base's for `reads.from` to have
		// forked from below it, and comparing every commit the fork point holds would only run out of time
		if (mergeBase == null) return mergeBaseOrKept();

		// Only the patches tell the commits the base still holds, replayed by a rebase or a cherry-pick, from those it
		// dropped, which are HEAD's to show, however it moved off them. Anything unclear is HEAD's
		const settled = await this.readRewrittenForkPoint(repoPath, forkPoint, tip, checks, cancellation);
		if (!checks.pinnable) {
			reads.pinnable = false;
		}
		return settled != null ? { forkPoint: settled, rewritten: true } : mergeBaseOrKept();
	}

	/**
	 * Where HEAD forked from a base at `tip` rewritten off `forkPoint`, by comparing patches (see
	 * {@link getForkPointFromPatches}) with the base's newest commits only; `undefined`, for the merge base, when that
	 * leaves none, or when git can't say in time, which also clears `reads.pinnable`
	 */
	private async readRewrittenForkPoint(
		repoPath: string,
		forkPoint: string,
		tip: string,
		reads: Pick<BaseReads, 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const commonPath = this.cache.getCommonPath(repoPath);
		const unfinishedKey = `${commonPath}\0${forkPoint}\0${tip}`;
		const retryAt = this.unfinishedPatchChecks.get(unfinishedKey);
		if (retryAt != null) {
			if (patchCheckClock.now() < retryAt) {
				reads.pinnable = false;
				return undefined;
			}

			this.unfinishedPatchChecks.delete(unfinishedKey);
		}

		try {
			// `--ignore-missing` lets a base with a shorter history than the bound be read whole. Two commits answer the
			// same in every worktree, so the worktrees on one base share the read
			const result = await this.git.run(
				{
					cwd: repoPath,
					cancellation: cancellation,
					errors: 'ignore',
					timeout: patchCheckTimeout,
					caching: {
						cache: this.cache.gitResults,
						commonPath: commonPath,
						options: { accessTTL: 5 * 60 * 1000 },
					},
					...(reads.priority != null ? { priority: reads.priority } : undefined),
				},
				'rev-list',
				'--left-only',
				'--cherry-mark',
				'--parents',
				'--ignore-missing',
				`${forkPoint}...${tip}`,
				`^${tip}~${maxPatchCheckDepth}`,
				'--',
			);
			if (cancellation?.aborted) throw new CancellationError();
			if (result.completion.status === 'exited' && result.exitCode === 0) {
				return getForkPointFromPatches(result.stdout, forkPoint);
			}

			// Only a run out of time would likely end the same again soon; one that didn't start or failed may answer
			// next time
			if (result.completion.status === 'cancelled' && result.completion.reason === 'timeout') {
				this.unfinishedPatchChecks.set(unfinishedKey, patchCheckClock.now() + unfinishedPatchCheckTtl);
			}
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
		}

		reads.pinnable = false;
		return undefined;
	}

	/**
	 * `ref`'s reflog (a full ref name), oldest line first, parsed from its file in the common git directory, which
	 * spawns nothing; empty when there's no file, which leaves git no reflog to read either. `undefined` in a reftable
	 * repository, which keeps reflogs out of files, or when the file can't be read or parsed.
	 */
	private async readBaseReflog(repoPath: string, ref: string): Promise<readonly ReflogLine[] | undefined> {
		const source = await this.getReflogSource(repoPath, ref);
		if (source == null || source.reftable) return undefined;

		const { stamp, uri } = source;
		if (stamp == null) return [];

		const key = `${this.cache.getCommonPath(repoPath)}\0${ref}`;
		let slot = this.baseReflogs.get(key);
		if (slot?.stamp !== stamp) {
			const read = async (): Promise<readonly ReflogLine[] | undefined> => {
				try {
					return parseReflogLines(new TextDecoder().decode(await this.context.fs.readFile(uri)));
				} catch {
					return undefined;
				}
			};
			slot = { stamp: stamp, lines: read() };
			this.baseReflogs.set(key, slot);
		} else {
			this.baseReflogs.touch(key);
		}

		// `undefined`, when the reflog couldn't be read, isn't kept
		const { lines } = slot;
		const result = await lines;
		if (result === undefined && this.baseReflogs.get(key)?.lines === lines) {
			this.baseReflogs.delete(key);
		}
		return result;
	}

	/**
	 * {@link readBaseReflog} of `ref`, a local branch's full name, in place of git's reading of it; `undefined` when only
	 * git can say. Git rejects a ref that doesn't exist, even when a reflog file is left for it, so the file is taken
	 * only for a branch the cached ref list names.
	 */
	private async readListedBranchReflog(
		repoPath: string,
		ref: string,
		cancellation: AbortSignal | undefined,
	): Promise<readonly ReflogLine[] | undefined> {
		if (!ref.startsWith('refs/heads/')) return undefined;

		const lines = await this.readBaseReflog(repoPath, ref);
		if (lines == null) return undefined;

		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		return findRefRecord(records, ref) != null ? lines : undefined;
	}

	/** Counts the default branch's own commits past its upstream (see {@link getSelfUpstreamTarget}) for {@link getAheadOfBase} */
	private async measureAheadOfSelfUpstream(
		repoPath: string,
		upstream: { ref: string; sha: string } | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<AheadOfBase> {
		const { dependsOn } = reads;
		if (cancellation?.aborted) throw new CancellationError();
		if (upstream == null) return { base: undefined, reason: 'self', dependsOn: [...dependsOn] };

		const counts = await this.countAgainstBase(repoPath, upstream.ref, reads.from, cancellation);
		if (counts == null) return { base: undefined, reason: 'unborn', dependsOn: [...dependsOn] };
		// Only the same commit leaves neither side a commit the other lacks
		if (counts.left === 0 && counts.right === 0) {
			return { base: undefined, reason: 'self', dependsOn: [...dependsOn] };
		}

		// An upstream with nothing HEAD lacks is an ancestor of HEAD, so its tip is where HEAD forked from it
		let settled: SettledForkPoint = { forkPoint: upstream.sha, ahead: counts.right, counted: false };
		if (counts.left !== 0) {
			const [forkPoint, records] = await Promise.all([
				this.getForkPoint(repoPath, upstream.ref, reads, cancellation),
				tolerateRead(() => this.provider.refs.getRefs(repoPath, cancellation)),
			]);
			if (cancellation?.aborted) throw new CancellationError();

			settled = await this.settleForkPointAndCount(
				repoPath,
				records ?? [],
				upstream.ref,
				upstream.sha,
				forkPoint,
				counts.right,
				reads,
				cancellation,
			);
		}
		if (cancellation?.aborted) throw new CancellationError();

		return {
			base: {
				ref: upstream.ref,
				ahead: settled.ahead,
				sha: upstream.sha,
				forkPoint: settled.forkPoint,
				tier: 'upstream',
			},
			dependsOn: [...dependsOn],
		};
	}

	/**
	 * `from`'s count (HEAD, or a commit) against `ref` from their merge base: `left` only `ref` has, `right` only `from`
	 * has. `undefined` before HEAD's first commit, when there is nothing to count; any other failure rejects with git's
	 * error.
	 */
	private async countAgainstBase(
		repoPath: string,
		ref: string,
		from: string,
		cancellation: AbortSignal | undefined,
	): Promise<{ left: number; right: number } | undefined> {
		// `...` counts from the merge base, so only the branch's own commits count, not what the base moved on with
		const range = createRevisionRange(ref, from, '...');

		let counts: { left: number; right: number } | undefined;
		try {
			counts = await this.provider.commits.getLeftRightCommitCount(repoPath, range, undefined, cancellation);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
		}
		if (cancellation?.aborted) throw new CancellationError();
		if (counts != null) return counts;

		// The cached count keeps a failure, so re-run it uncached
		try {
			return await this.getLeftRightCountUncached(repoPath, range, cancellation);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
			if (from === 'HEAD' && (await this.isUnbornHead(repoPath, cancellation))) return undefined;

			throw ex;
		}
	}

	@debug({ quiet: true, exit: true })
	async getAheadBehindCounts(
		repoPath: string,
		base: string,
		options?: { remotes?: boolean; refs?: readonly string[] },
		cancellation?: AbortSignal,
	): Promise<Map<string, { ahead: number; behind: number }>> {
		const counts = new Map<string, { ahead: number; behind: number }>();

		const refs = options?.refs != null ? new Set(options.refs) : undefined;
		if (refs?.size === 0) return counts;

		// for-each-ref also matches below a pattern (`refs/heads/a` matches `refs/heads/a/b`), so named refs are kept
		// to the exact set; a list too long for the command line is read whole and filtered
		let patterns: string[];
		if (refs == null) {
			patterns = options?.remotes ? ['refs/heads', 'refs/remotes'] : ['refs/heads'];
		} else {
			patterns = toRefPatterns(refs) ?? ['refs/heads', 'refs/remotes'];
		}

		// The format atom ends at the first `)`, which a ref name may contain, so such a base is counted per branch
		if (!base.includes(')') && (await this.git.supports('git:for-each-ref:ahead-behind'))) {
			// Tab-separated: ref names can't contain control characters, so no field or line can hold one
			const result = await this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'for-each-ref',
				`--format=%(refname)%09%(symref)%09%(ahead-behind:${base})`,
				...patterns,
			);
			if (result.completion.status === 'cancelled' || cancellation?.aborted) throw new CancellationError();

			for (const line of result.stdout.split('\n')) {
				if (!line) continue;

				const [ref, symref, counted] = line.split('\t');
				if (symref || (refs != null && !refs.has(ref))) continue;

				const aheadBehind = parseAheadBehindField(counted);
				if (aheadBehind == null) {
					throw new Error(`Unexpected output counting the commits ahead of and behind '${base}': ${line}`);
				}

				counts.set(ref, aheadBehind);
			}

			return counts;
		}

		// A leading dash would be read as an option by the `rev-parse` and `rev-list` below
		if (base.startsWith('-')) throw new Error(`Invalid base '${base}'`);

		const [refsResult, baseResult] = await Promise.allSettled([
			this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'for-each-ref',
				'--format=%(refname)%09%(symref)%09%(objectname)',
				...patterns,
			),
			this.git.run(
				{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
				'rev-parse',
				'--is-shallow-repository',
				'--verify',
				`${base}^{commit}`,
			),
		]);
		if (refsResult.status === 'rejected') throw refsResult.reason;

		const result = refsResult.value;
		if (result.completion.status === 'cancelled' || cancellation?.aborted) throw new CancellationError();

		// Refs grouped by the commit they point at, so each tip is counted once
		const refsByTip = new Map<string, string[]>();
		for (const line of result.stdout.split('\n')) {
			const [ref, symref, sha] = line.split('\t');
			if (!ref || symref || !sha || (refs != null && !refs.has(ref))) continue;

			const tipRefs = refsByTip.get(sha);
			if (tipRefs == null) {
				refsByTip.set(sha, [ref]);
			} else {
				tipRefs.push(ref);
			}
		}
		if (!refsByTip.size) return counts;

		if (baseResult.status === 'rejected') throw baseResult.reason;
		if (baseResult.value.completion.status === 'cancelled' || cancellation?.aborted) {
			throw new CancellationError();
		}

		const [shallow, baseSha] = baseResult.value.stdout.trim().split('\n');
		// Deepening a shallow clone changes what a pair of commits counts; git before 2.15 echoes the unknown option
		const cacheable = shallow === 'false';
		const countsByTip = new Map<string, { ahead: number; behind: number }>();
		const uncounted: string[] = [];
		for (const sha of refsByTip.keys()) {
			if (sha === baseSha) {
				countsByTip.set(sha, { ahead: 0, behind: 0 });
				continue;
			}

			const range = createRevisionRange(baseSha, sha, '...');
			const cached = cacheable ? this.aheadBehindBySha.get(range) : undefined;
			if (cached != null) {
				this.aheadBehindBySha.touch(range);
				countsByTip.set(sha, cached);
			} else {
				uncounted.push(sha);
			}
		}

		const results = await mapBounded(uncounted, 8, async sha => {
			const range = createRevisionRange(baseSha, sha, '...');
			// The base is the left side of the range, so `left` is what the branch lacks and `right` what it adds
			const lr = await this.getLeftRightCountUncached(repoPath, range, cancellation, 'background');
			const tipCounts = { ahead: lr.right, behind: lr.left };
			// Remembered as each lands, so a tip that fails doesn't cost the next call the counts that didn't
			if (cacheable) {
				this.aheadBehindBySha.set(range, tipCounts);
			}
			return { sha: sha, counts: tipCounts };
		});
		for (const { sha, counts: tipCounts } of results) {
			countsByTip.set(sha, tipCounts);
		}

		for (const [sha, tipRefs] of refsByTip) {
			const tipCounts = countsByTip.get(sha)!;
			for (const ref of tipRefs) {
				counts.set(ref, { ...tipCounts });
			}
		}

		return counts;
	}

	@debug({ quiet: true, exit: true })
	async getMergedBranches(
		repoPath: string,
		into: string,
		options?: { remotes?: boolean },
		cancellation?: AbortSignal,
	): Promise<Set<string>> {
		const patterns = options?.remotes ? ['refs/heads', 'refs/remotes'] : ['refs/heads'];

		// Tab-separated: ref names can't contain control characters, so no field or line can hold one
		const result = await this.git.run(
			{ cwd: repoPath, cancellation: cancellation, errors: 'throw' },
			'for-each-ref',
			`--merged=${into}`,
			'--format=%(refname)%09%(symref)',
			...patterns,
		);
		if (result.completion.status === 'cancelled' || cancellation?.aborted) throw new CancellationError();

		const merged = new Set<string>();
		for (const line of result.stdout.split('\n')) {
			if (!line) continue;

			const [ref, symref] = line.split('\t');
			if (symref) continue;

			merged.add(ref);
		}

		return merged;
	}

	/** Counts `range` with a fresh `rev-list`, bypassing the cached count. Rejects on any failure, with git's error */
	private async getLeftRightCountUncached(
		repoPath: string,
		range: GitRevisionRange,
		cancellation: AbortSignal | undefined,
		priority?: GitCommandPriority,
	): Promise<{ left: number; right: number }> {
		const result = await this.git.run(
			{ cwd: repoPath, cancellation: cancellation, errors: 'throw', priority: priority },
			'rev-list',
			'--left-right',
			'--count',
			range,
			'--',
		);
		if (result.completion.status === 'cancelled' || cancellation?.aborted) throw new CancellationError();

		const parts = result.stdout.split('\t');
		const left = parseInt(parts[0], 10);
		const right = parseInt(parts[1], 10);
		if (parts.length !== 2 || isNaN(left) || isNaN(right)) {
			throw new Error(`Unexpected output counting the commits in '${range}': ${result.stdout}`);
		}

		return { left: left, right: right };
	}

	/** Whether HEAD names a branch with no commit yet. Rejects when that can't be read, so a failure isn't taken for an empty branch */
	private async isUnbornHead(repoPath: string, cancellation: AbortSignal | undefined): Promise<boolean> {
		const result = await this.git.run(
			{ cwd: repoPath, cancellation: cancellation, errors: 'throw', expectedExitCodes: [1] },
			'rev-parse',
			'--verify',
			'--quiet',
			'HEAD',
		);
		return result.exitCode === 1;
	}

	/**
	 * Whether `ref` names `branch` itself: the same name, or `<remote>/<branch>` for one of the repo's actual remotes,
	 * short or as a full ref. Splitting at the first slash instead would call a local `release/main` the same branch
	 * as `main`.
	 */
	private async isSelfRef(
		repoPath: string,
		ref: string,
		branch: string,
		cancellation: AbortSignal | undefined,
	): Promise<boolean> {
		// A full local ref is never a remote copy, even one named like `origin/<branch>`
		if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length) === branch;

		if (ref.startsWith('refs/remotes/')) {
			ref = ref.slice('refs/remotes/'.length);
		}

		if (ref === branch) return true;

		const suffix = `/${branch}`;
		if (!ref.endsWith(suffix)) return false;

		const remoteName = ref.slice(0, -suffix.length);
		if (!remoteName) return false;

		return (await this.getRemoteNames(repoPath, cancellation)).includes(remoteName);
	}

	/** The repo's remote names from the cached remote list; empty when it can't be read */
	private async getRemoteNames(repoPath: string, cancellation: AbortSignal | undefined): Promise<string[]> {
		try {
			const remotes = await this.provider.remotes.getRemotes(repoPath, undefined, cancellation);
			return remotes.map(r => r.name);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return [];
		}
	}

	/**
	 * Whether `ref` names `selfName` itself (see {@link isSelfRef}) and sits at `reads.from`'s commit; tips are read
	 * only after the name matched. HEAD's commit is asked of git, a branch's read from the cached ref list, and a commit
	 * is itself
	 */
	private async isSelfAtTip(
		repoPath: string,
		ref: string,
		selfName: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<boolean> {
		if (!(await this.isSelfRef(repoPath, ref, selfName, cancellation))) return false;

		if (reads.from === 'HEAD') {
			const [refSha, headSha] = await Promise.all([
				this.provider.refs.validateReference(repoPath, ref, undefined, cancellation),
				this.provider.refs.validateReference(repoPath, 'HEAD', undefined, cancellation),
			]);
			return refSha != null && refSha === headSha;
		}

		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		const [refSha, fromSha] = await Promise.all([
			this.getRefTip(repoPath, records, ref, cancellation),
			isSha(reads.from) ? reads.from : this.getRefTip(repoPath, records, reads.from, cancellation),
		]);
		return refSha != null && refSha === fromSha;
	}

	/** The remotes a default branch is read from, in order: `upstream`, `origin`, then the first remote */
	private async getPreferredRemotes(repoPath: string, cancellation: AbortSignal | undefined): Promise<string[]> {
		const remotes = await this.getRemoteNames(repoPath, cancellation);
		// Each in turn: a remote added after the clone (`upstream`, typically) has no `HEAD` symref until
		// `remote set-head` writes one, and must not hide `origin`'s
		return [
			...new Set(
				[remotes.find(r => r === 'upstream'), remotes.find(r => r === 'origin'), remotes.at(0)].filter(
					r => r != null,
				),
			),
		];
	}

	/**
	 * The repo's default branch from local refs only, never the network: the `HEAD` symref of the `upstream` remote,
	 * else of `origin`, else of the first remote, as its local branch or else as the remote ref; then, in the same
	 * remote order, `<remote>/main` or `<remote>/master`, again as the local branch of that name or else the remote
	 * ref; then `init.defaultBranch`, `main`, `master` — each only if it names a commit.
	 */
	private async getLocalDefaultBranchName(
		repoPath: string,
		dependsOn: Set<string>,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		// From the cached ref list the base reads anyway, so naming a branch spawns nothing
		let records: readonly RefRecord[] | undefined;
		const exists = async (ref: string): Promise<boolean> => {
			records ??= await this.provider.refs.getRefs(repoPath, cancellation);
			return (await this.getRefTip(repoPath, records, ref, cancellation)) != null;
		};

		const preferred = await this.getPreferredRemotes(repoPath, cancellation);
		for (const remote of preferred) {
			dependsOn.add(`refs/remotes/${remote}/HEAD`);

			const symref = await this.getDefaultBranchName(repoPath, remote, { local: true }, cancellation);
			// A remote name can hold a slash, so strip exactly the remote's own prefix
			const local = symref?.startsWith(`${remote}/`) ? symref.slice(remote.length + 1) : undefined;
			if (!symref || !local) continue;

			addRefDependencies(dependsOn, local);
			if (await exists(local)) return local;

			addRefDependencies(dependsOn, symref);
			if (await exists(symref)) return symref;
		}

		// A missing symref is common (git < 2.48 fetches don't create it, nor do fetches of explicit refspecs), so
		// guess from the remote's usual default names
		for (const remote of preferred) {
			for (const name of ['main', 'master']) {
				const remoteRef = `refs/remotes/${remote}/${name}`;
				dependsOn.add(remoteRef);
				if (!(await exists(remoteRef))) continue;

				addRefDependencies(dependsOn, name);
				return (await exists(name)) ? name : `${remote}/${name}`;
			}
		}

		let fromConfig: string | undefined;
		try {
			fromConfig = (await this.provider.config.getConfig(repoPath, 'init.defaultBranch'))?.trim() || undefined;
		} catch {}

		for (const candidate of [fromConfig, 'main', 'master']) {
			if (!candidate) continue;

			addRefDependencies(dependsOn, candidate);
			if (await exists(candidate)) return candidate;
		}

		return undefined;
	}

	/**
	 * `upstream/<name>` for a created-from or default base `<name>` (or `<remote>/<name>`), as another ref that base
	 * is measured against: in a fork whose `main` tracks `origin/main`, a branch taken off (or since rebased onto) a
	 * newer `upstream/main` would otherwise count the commits `origin` hasn't caught up on. Read from the cached
	 * remote and ref lists; `undefined` when there is no `upstream` remote, it lacks the branch, or the base is that
	 * ref itself.
	 */
	private async getUpstreamContender(
		repoPath: string,
		base: string | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		if (!base) return undefined;

		const remotes = await this.getRemoteNames(repoPath, cancellation);
		if (!remotes.includes('upstream')) return undefined;

		const records = await this.provider.refs.getRefs(repoPath, cancellation);

		// The reflog keeps a start point as typed, so a created-from base can be a full ref
		let name = base;
		if (name.startsWith('refs/heads/')) {
			name = name.slice('refs/heads/'.length);
		} else {
			const isRemoteRef = name.startsWith('refs/remotes/');
			if (isRemoteRef) {
				name = name.slice('refs/remotes/'.length);
			}

			if (isRemoteRef || findRefTip(records, `refs/heads/${name}`) == null) {
				// A remote name can hold a slash, so strip exactly a remote's own prefix
				const remote = remotes.find(r => name.startsWith(`${r}/`));
				if (remote != null) {
					name = name.slice(remote.length + 1);
				}
			}
		}

		const contender = `upstream/${name}`;
		const remoteRef = `refs/remotes/${contender}`;
		if (contender === base || remoteRef === base) return undefined;

		if (findRefTip(records, remoteRef) == null) {
			// A fetch that brings it would change the answer
			reads.tipRefs.add(remoteRef);
			return undefined;
		}

		reads.dependsOn.add(remoteRef);
		return contender;
	}

	/** {@link getNearestForkTarget} with the `upstream` remote's copy of `candidate` as its contender */
	private async getUpstreamNearestForkTarget(
		repoPath: string,
		branch: string | undefined,
		candidate: string | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<ForkTarget | undefined> {
		return this.getNearestForkTarget(repoPath, branch, candidate, reads, cancellation, {
			contender: await this.getUpstreamContender(repoPath, candidate, reads, cancellation),
		});
	}

	/**
	 * A candidate base as the ref `reads.from` is measured against, with its fork point settled (see
	 * {@link settleForkPoint}): the candidate or its tracking ref, whichever forked nearer, so a stale local base defers
	 * to its upstream while one carrying unpushed work wins over it. The candidate must fork past git's reading of its
	 * tracking ref, so commits the tracking ref held and moved off don't make it nearer. A `contender` other than the
	 * tracking ref is taken only when it forked strictly nearer than both, so a tie keeps the candidate's own pick. A
	 * candidate none forks from is used as-is unless git confirms it names no ref: one the cached ref list names is
	 * kept, and so is one whose check fails. `undefined` when the candidate is unusable.
	 */
	private async getNearestForkTarget(
		repoPath: string,
		branch: string | undefined,
		candidate: string | undefined,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
		options?: { contender?: string },
	): Promise<ForkTarget | undefined> {
		// A ref starting with `-` would be parsed as a git flag
		if (!candidate || candidate.startsWith('-')) return undefined;
		// A branch measured against itself says nothing
		if (candidate === branch || candidate === `refs/heads/${branch}`) return undefined;

		addRefDependencies(reads.dependsOn, candidate);

		const upstreamName = this.getUpstreamName(repoPath, candidate, undefined, cancellation);
		const getUpstreamFork = async (): Promise<{ ref: string; mergeBase: string | undefined } | undefined> => {
			const upstream = await upstreamName;
			if (!upstream || upstream.startsWith('-')) return undefined;

			addRefDependencies(reads.dependsOn, upstream);
			return { ref: upstream, mergeBase: await this.getForkPoint(repoPath, upstream, reads, cancellation) };
		};

		const contender = options?.contender;
		const getContenderMergeBase = async (): Promise<string | undefined> => {
			if (contender == null) return undefined;

			// At the candidate's or its tracking ref's tip it can only tie, and a tie isn't the contender's
			const records = await this.provider.refs.getRefs(repoPath, cancellation);
			const tip = findRefTip(records, contender);
			if (tip != null) {
				if (tip === findRefTip(records, candidate)) return undefined;

				const upstream = await upstreamName;
				if (upstream && tip === findRefTip(records, upstream)) return undefined;
			}
			return this.getForkPoint(repoPath, contender, reads, cancellation);
		};

		// A candidate that names no ref fails its merge-base read too, which only git's word that it's missing excuses
		const candidateReads = { from: reads.from, priority: reads.priority, pinnable: true };
		const [candidateMergeBase, upstreamFork, contenderMergeBase] = await Promise.all([
			this.getForkPoint(repoPath, candidate, candidateReads, cancellation),
			getUpstreamFork(),
			getContenderMergeBase(),
		]);

		const refs = await this.provider.refs.getRefs(repoPath, cancellation);
		// Each ref is compared by its settled fork point, which is never past git's reading, so a ref whose reading is
		// already outforked needs no settling
		const settle = (ref: string, forkPoint: string): Promise<SettledFork> =>
			this.settleForkPoint(repoPath, refs, ref, findRefTip(refs, ref), forkPoint, reads, cancellation);
		const isAtOrPast = async (forkPoint: string | undefined, other: string | undefined): Promise<boolean> => {
			if (forkPoint == null || other == null) return false;
			if (forkPoint === other) return true;

			return this.provider.commits.isAncestorOf(repoPath, forkPoint, other, cancellation);
		};

		let nearest: { ref: string; settled: SettledFork } | undefined;
		if (candidateMergeBase != null && upstreamFork?.mergeBase != null) {
			const upstreamMergeBase = upstreamFork.mergeBase;
			// The candidate wins only by forking past git's reading of its tracking ref, not just past where that reading
			// settles. A tracking ref settled below its reading held HEAD's commits up to it and moved off them, so a
			// candidate forking among them carries commits its upstream dropped rather than unpushed work, and is
			// compared as if it were where it last agreed with its upstream; a tie is the tracking ref's. Unpushed work
			// the upstream held and then dropped reads as dropped, and shows as HEAD's, as does a failed check.
			if (!(await isAtOrPast(candidateMergeBase, upstreamMergeBase))) {
				const candidateSettled = await settle(candidate, candidateMergeBase);
				const candidateForkPoint = candidateSettled.forkPoint;
				let behind = false;
				if (candidateForkPoint !== candidateMergeBase) {
					const mergeBase =
						candidateForkPoint == null || candidateForkPoint === upstreamMergeBase
							? candidateForkPoint
							: await this.readMergeBase(
									repoPath,
									candidateForkPoint,
									upstreamMergeBase,
									false,
									reads,
									cancellation,
								);
					behind = mergeBase == null || mergeBase === candidateForkPoint;
				}
				if (!behind) {
					nearest = { ref: candidate, settled: candidateSettled };
				}
			}
			nearest ??= { ref: upstreamFork.ref, settled: await settle(upstreamFork.ref, upstreamMergeBase) };
		} else if (candidateMergeBase != null) {
			nearest = { ref: candidate, settled: await settle(candidate, candidateMergeBase) };
		} else if (upstreamFork?.mergeBase != null) {
			nearest = { ref: upstreamFork.ref, settled: await settle(upstreamFork.ref, upstreamFork.mergeBase) };
		}

		if (
			contender != null &&
			contender !== upstreamFork?.ref &&
			contenderMergeBase != null &&
			nearest?.settled.forkPoint != null &&
			nearest.settled.forkPoint !== contenderMergeBase &&
			(await isAtOrPast(nearest.settled.forkPoint, contenderMergeBase))
		) {
			const contenderSettled = await settle(contender, contenderMergeBase);
			if (
				contenderSettled.forkPoint === contenderMergeBase ||
				(contenderSettled.forkPoint !== nearest.settled.forkPoint &&
					(await isAtOrPast(nearest.settled.forkPoint, contenderSettled.forkPoint)))
			) {
				nearest = { ref: contender, settled: contenderSettled };
			}
		}
		if (nearest != null) {
			if (!candidateReads.pinnable) {
				reads.pinnable = false;
			}
			return { ref: nearest.ref, forkPoint: nearest.settled.forkPoint, rewritten: nearest.settled.rewritten };
		}

		if (refs.length && findRefTip(refs, candidate) != null) {
			if (!candidateReads.pinnable) {
				reads.pinnable = false;
			}
			return { ref: candidate, forkPoint: undefined };
		}

		// Only `missing` is git's word that it names no ref; a check that failed or timed out says nothing either way
		const { missing } = await this.provider.refs.getSymbolicReferenceNameOrMissing(
			repoPath,
			candidate,
			reads.priority != null ? { priority: reads.priority } : undefined,
			cancellation,
		);
		if (missing) return undefined;

		reads.pinnable = false;
		return { ref: candidate, forkPoint: undefined };
	}

	/**
	 * `<name>@{u}`, without asking git when the cached ref list shows `name` can't have one, as a remote-tracking ref
	 * (`origin/main`, the usual default) can't. A local branch the list names is asked in the main checkout, so the
	 * repository's checkouts share one read, unless the config listing the base read took shows config that can differ
	 * by checkout. The list's own upstream isn't the same answer: it names an upstream that is gone, which this reports
	 * as none, and can differ for one outside `refs/remotes/` or a short name that is ambiguous.
	 */
	private async getUpstreamName(
		repoPath: string,
		name: string,
		options: { priority?: GitCommandPriority } | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const records = await this.provider.refs.getRefs(repoPath, cancellation);
		if (!mayHaveUpstream(records, name)) return undefined;

		const path =
			name !== 'HEAD' &&
			findRefRecord(records, `refs/heads/${name}`) != null &&
			(await this.isConfigSharedByCheckouts(repoPath))
				? this.cache.getCommonPath(repoPath)
				: repoPath;
		return this.provider.refs.getSymbolicReferenceName(path, `${name}@{u}`, options, cancellation);
	}

	/**
	 * Whether `repoPath`'s config is its repository's main checkout's, as the config listing already read for its base
	 * shows it (see `mayConfigDifferByCheckout`). Never reads the listing: `false` when there is none to go by.
	 */
	private async isConfigSharedByCheckouts(repoPath: string): Promise<boolean> {
		if (this.cache.getCommonPath(repoPath) === repoPath) return true;

		const listing = this.cache.aheadOfBaseConfigKey.get(repoPath);
		if (listing == null) return false;

		try {
			const value = await listing;
			return value != null && !mayConfigDifferByCheckout(value);
		} catch {
			return false;
		}
	}

	/**
	 * The base for a branch that is itself the default branch, with its tip: its own upstream, `upstream/<branch>`
	 * when an `upstream` remote has it, else `<branch>@{u}`. Read from the cached ref and branch lists; only a
	 * `<branch>` that isn't checked out spawns, for its `@{u}`. `undefined` when there is neither, or its ref is gone.
	 */
	private async getSelfUpstreamTarget(
		repoPath: string,
		branch: string,
		reads: BaseReads,
		cancellation: AbortSignal | undefined,
	): Promise<{ ref: string; sha: string } | undefined> {
		const { dependsOn } = reads;
		const records = await this.provider.refs.getRefs(repoPath, cancellation);

		let upstream: string | undefined;
		if ((await this.getRemoteNames(repoPath, cancellation)).includes('upstream')) {
			const remoteRef = `refs/remotes/upstream/${branch}`;
			dependsOn.add(remoteRef);
			if ((await this.getRefTip(repoPath, records, remoteRef, cancellation)) != null) {
				upstream = `upstream/${branch}`;
			}
		}

		if (upstream == null) {
			let tracking: string | undefined;
			const current = await this.getBranch(repoPath, undefined, undefined, cancellation);
			if (current?.name === branch && !current.detached && !current.remote) {
				tracking = current.upstream?.name;
				// A gone upstream is still depended on, so the fetch or push that recreates it brings the base back
				if (tracking && current.upstream?.missing) {
					addRefDependencies(dependsOn, tracking);
					return undefined;
				}
			} else {
				tracking = await this.provider.refs.getSymbolicReferenceName(
					repoPath,
					`${branch}@{u}`,
					undefined,
					cancellation,
				);
			}
			if (!tracking || tracking.startsWith('-')) return undefined;

			addRefDependencies(dependsOn, tracking);
			upstream = tracking;
		}

		const sha = await this.getRefTip(repoPath, records, upstream, cancellation);
		return sha != null ? { ref: upstream, sha: sha } : undefined;
	}

	/**
	 * {@link findRefTip} in `records`, the cached ref list. `getRefs` answers a failed enumeration with an empty list,
	 * so an empty one is asked of git instead, rather than read as every ref being absent.
	 */
	private async getRefTip(
		repoPath: string,
		records: readonly RefRecord[],
		name: string,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		if (records.length) return findRefTip(records, name);

		return this.provider.refs.validateReference(repoPath, name, undefined, cancellation);
	}

	/** Where `reads.from` forked from `ref`: git's fork-point reading of `ref`'s reflog when it has one, else their merge base */
	private async getForkPoint(
		repoPath: string,
		ref: string,
		reads: Pick<BaseReads, 'from' | 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		const forkPoint = await this.readMergeBase(repoPath, ref, reads.from, true, reads, cancellation);
		return forkPoint ?? this.readMergeBase(repoPath, reads.from, ref, false, reads, cancellation);
	}

	/**
	 * `getMergeBase`, sharing its cached and in-flight reads, but telling git's exit 1 (no common ancestor, or no fork
	 * point) from a read that failed. Both answer `undefined`; a failed one also clears `reads.pinnable`.
	 */
	private async readMergeBase(
		repoPath: string,
		ref1: string,
		ref2: string,
		forkPoint: boolean,
		reads: Pick<BaseReads, 'priority' | 'pinnable'>,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		try {
			const result = await this.git.run(
				{
					cwd: repoPath,
					cancellation: cancellation,
					errors: 'throw',
					expectedExitCodes: [1],
					caching: {
						cache: this.cache.gitResults,
						// Two commits answer the same in every worktree, so the worktrees on one base share the read
						...(!forkPoint && isSha(ref1) && isSha(ref2)
							? { commonPath: this.cache.getCommonPath(repoPath) }
							: undefined),
						options: { accessTTL: 5 * 60 * 1000 },
					},
					...(reads.priority != null ? { priority: reads.priority } : undefined),
				},
				'merge-base',
				forkPoint ? '--fork-point' : undefined,
				ref1,
				ref2,
			);
			// A run joined in flight comes back as its starter's `errors` handling made it: from `getMergeBase`, a
			// swallowed warning resolves (and git's exit 1 rejects), so only an exit here is git's answer
			if (result.completion.status === 'exited') {
				if (result.exitCode === 1) return undefined;

				const sha = result.stdout.split('\n')[0].trim();
				if (sha) return sha;
			}
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
		}

		reads.pinnable = false;
		return undefined;
	}

	/**
	 * The stored merge target — the user's pick, else the one detected from its PR — skipping any whose branch git
	 * confirms is gone so resolution falls through to the next source. A target that couldn't be checked is kept.
	 * The stored keys are never rewritten here: the user pick is the user's, and Kepler shares the file.
	 */
	@debug({ quiet: true, exit: true })
	async getStoredMergeTargetBranchName(
		repoPath: string,
		ref: string,
		options?: { detectedOnly?: boolean; priority?: GitCommandPriority },
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		const priority = options?.priority;

		let goneUserTarget: string | undefined;
		if (!options?.detectedOnly) {
			const userTarget = await this.getStoredUserMergeTargetBranchName(repoPath, ref);
			if (userTarget) {
				const resolved = await this.resolveStoredMergeTarget(repoPath, userTarget, priority, cancellation);
				if (resolved) return resolved;

				goneUserTarget = userTarget;
			}
		}

		const detectedTarget = await this.getStoredDetectedMergeTargetBranchName(repoPath, ref);
		if (!detectedTarget || detectedTarget === goneUserTarget) return undefined;

		return this.resolveStoredMergeTarget(repoPath, detectedTarget, priority, cancellation);
	}

	private async resolveStoredMergeTarget(
		repoPath: string,
		target: string,
		priority: GitCommandPriority | undefined,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		const { name, missing } = await this.provider.refs.getSymbolicReferenceNameOrMissing(
			repoPath,
			target,
			priority != null ? { priority: priority } : undefined,
			cancellation,
		);
		return missing ? undefined : name || target;
	}

	@trace({ quiet: true, exit: true })
	async getStoredDetectedMergeTargetBranchName(repoPath: string, ref: string): Promise<string | undefined> {
		const target =
			(await this.provider.config.getGkConfig(repoPath, `branch.${ref}.gk-merge-target`)) ??
			(await this.provider.config.getGkConfig(repoPath, `branch.${ref}.gk-target-base`)); // legacy key
		return target?.trim() || undefined;
	}

	@trace({ quiet: true })
	async getStoredUserMergeTargetBranchName(repoPath: string, ref: string): Promise<string | undefined> {
		const target = await this.provider.config.getGkConfig(repoPath, `branch.${ref}.gk-merge-target-user`);
		return target?.trim() || undefined;
	}

	@trace()
	onCurrentBranchAccessed(repoPath: string): Promise<void> {
		return this.recordBranchActivity(repoPath, ['gk-last-accessed']);
	}

	// Called on every working-tree change, and writes at most once per 5 minutes per stamp
	@trace()
	onCurrentBranchModified(repoPath: string): Promise<void> {
		return this.recordBranchActivity(repoPath, ['gk-last-accessed', 'gk-last-modified']);
	}

	@trace()
	onCurrentBranchAgentActivity(repoPath: string): Promise<void> {
		return this.recordBranchActivity(repoPath, ['gk-agent-last-activity']);
	}

	private getBranchActivityKey(repoPath: string, name: string): string {
		return `${this.cache.getCommonPath(repoPath)}\0${name}`;
	}

	private forgetBranchCreatedFrom(repoPath: string, name: string): void {
		const key = this.getBranchActivityKey(repoPath, name);
		this._branchCreatedFrom.delete(key);
		this._branchCheckedOutFrom.delete(key);
		this._branchCreatedFromGenerations.set(key, (this._branchCreatedFromGenerations.get(key) ?? 0) + 1);
	}

	/** Forgets this process's throttle marks for `name`, so its next activity re-reads the stored stamps */
	private clearBranchActivityStamps(repoPath: string, name: string): void {
		const branchKey = this.getBranchActivityKey(repoPath, name);
		for (const key of branchActivityKeys) {
			this._branchActivityStamps.delete(`${branchKey}\0${key}`);
		}
	}

	/** Never rejects — activity stamps are bookkeeping and callers fire them without a catch */
	private async recordBranchActivity(repoPath: string, keys: readonly BranchActivityKey[]): Promise<void> {
		const scope = getScopedLogger();

		try {
			const branch = await this.getBranch(repoPath);
			if (branch == null || branch.remote || branch.detached) return;

			const branchKey = this.getBranchActivityKey(repoPath, branch.name);
			await this._branchActivityCalls.run(branchKey, undefined, async () => {
				const now = Date.now();

				// Kept if the write fails, so a failing write is retried after 5 minutes rather than on every call
				const due: BranchActivityKey[] = [];
				for (const key of keys) {
					const stampKey = `${branchKey}\0${key}`;
					const last = this._branchActivityStamps.get(stampKey);
					if (last != null && now - last < dateMetadataStaleThresholdMs) continue;

					this._branchActivityStamps.set(stampKey, now);
					due.push(key);
				}
				if (!due.length) return;

				// Every due key is read before any is written: a write drops the cached gk config, so a read after it
				// would re-read the whole file
				const stored = await Promise.allSettled(
					due.map(key => this.provider.config.getGkConfig(repoPath, `branch.${branch.name}.${key}`)),
				);

				const value = new Date(now).toISOString();
				for (const [i, key] of due.entries()) {
					// Another process sharing the file stamped it under 5 minutes ago: hold off until that stamp goes
					// stale, not for 5 minutes from now
					const stamp = getSettledValue(stored[i]);
					const last = stamp != null ? new Date(stamp).getTime() : NaN;
					if (now - last < dateMetadataStaleThresholdMs) {
						this._branchActivityStamps.set(`${branchKey}\0${key}`, last);
						continue;
					}

					await this.provider.config.setGkConfig(repoPath, `branch.${branch.name}.${key}`, value);
				}
			});
		} catch (ex) {
			scope?.error(ex, `Failed to record branch activity (${keys.join(', ')})`);
		}
	}

	@debug()
	async renameBranch(repoPath: string, oldName: string, newName: string): Promise<void> {
		const args = ['branch', '-m', oldName, newName];
		try {
			await this.git.run({ cwd: repoPath }, ...args);
			// The branch keeps its identity across a rename, so move its stored gk metadata with it —
			// otherwise the new name re-derives a base it already had, and the old name is left holding
			// metadata for a branch that no longer exists under it.
			await this.provider.config.renameGkConfigBranchSection(repoPath, oldName, newName);
			// Old name's entry is now orphaned; the new name must not inherit a predecessor's base
			this.cache.deleteBaseBranchName(repoPath, oldName);
			this.cache.deleteBaseBranchName(repoPath, newName);
			this.clearBranchActivityStamps(repoPath, oldName);
			this.clearBranchActivityStamps(repoPath, newName);
			this.forgetBranchCreatedFrom(repoPath, oldName);
			this.forgetBranchCreatedFrom(repoPath, newName);
		} catch (ex) {
			throw getGitCommandError(
				'branch',
				ex,
				reason =>
					new BranchError(
						{
							reason: reason ?? 'other',
							action: 'rename',
							branch: oldName,
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		} finally {
			// `git branch -m` can rename the ref and still fail on its config, which it moves from the old name's section
			// to the new one's
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
			this.context.hooks?.repository?.onChanged?.(
				repoPath,
				['config', 'heads'],
				[`refs/heads/${oldName}`, `refs/heads/${newName}`],
				{ configConfinedToRefs: true },
			);
		}
	}

	@debug()
	async setUpstreamBranch(repoPath: string, name: string, upstream: string | undefined): Promise<void> {
		const args =
			upstream == null ? ['branch', '--unset-upstream', name] : ['branch', '--set-upstream-to', upstream, name];
		try {
			await this.git.run({ cwd: repoPath }, ...args);
		} catch (ex) {
			throw getGitCommandError(
				'branch',
				ex,
				reason =>
					new BranchError(
						{
							reason: reason ?? 'other',
							action: upstream == null ? 'unset upstream of' : `set upstream to '${upstream}' for`,
							branch: name,
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		} finally {
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
			// The upstream is the branch's own config section; the branch is named for its tracking, not a move
			this.context.hooks?.repository?.onChanged?.(repoPath, ['config', 'heads'], [`refs/heads/${name}`], {
				configConfinedToRefs: true,
			});
		}
	}

	@debug()
	async storeBaseBranchName(
		repoPath: string,
		ref: string,
		base: string,
		options?: { skipInvalidation?: readonly GkConfigInvalidationTarget[] },
	): Promise<void> {
		await this.provider.config.setGkConfig(repoPath, `branch.${ref}.gk-merge-base`, base, options);
	}

	@debug()
	async storeMergeTargetBranchName(
		repoPath: string,
		ref: string,
		target: string,
		options?: { skipInvalidation?: readonly GkConfigInvalidationTarget[] },
	): Promise<void> {
		// An unchanged value isn't rewritten: the write would churn the file Kepler shares and drop the cached gk config
		if ((await this.provider.config.getGkConfig(repoPath, `branch.${ref}.gk-merge-target`)) === target) return;

		await this.provider.config.setGkConfig(repoPath, `branch.${ref}.gk-merge-target`, target, options);
	}

	@debug()
	async storeUserMergeTargetBranchName(repoPath: string, ref: string, target: string | undefined): Promise<void> {
		await this.provider.config.setGkConfig(repoPath, `branch.${ref}.gk-merge-target-user`, target);
	}

	/**
	 * Gets all branch metadata (dates and disposition) from git config in a single batch operation.
	 * @returns A map of branch name to metadata.
	 */
	private getBranchMetadataMap(repoPath: string): Promise<Map<string, BranchMetadata>> {
		return this.cache.getBranchMetadataMap(repoPath, async commonPath => {
			const scope = getScopedLogger();
			const metadataMap = new Map<string, BranchMetadata>();

			try {
				// Use git config --get-regexp to load all gk-* branch metadata in one call
				const configMap = await this.provider.config.getGkConfigRegex(
					commonPath,
					'^branch\\..*\\.gk-(last-(accessed|modified)|disposition|agent-last-activity)$',
				);
				if (!configMap.size) return metadataMap;

				for (const [key, value] of configMap) {
					const parsed = parseBranchMetadataGkConfigKey(key);
					if (parsed == null) continue;

					let metadata = metadataMap.get(parsed.branch);
					if (metadata == null) {
						metadata = {};
						metadataMap.set(parsed.branch, metadata);
					}

					// Shared with `Cache.patchBranchMetadata`, so a patched object matches a freshly read one
					setBranchMetadataValue(metadata, parsed.key, value);
				}
			} catch (ex) {
				debugger;
				scope?.error(ex);
			}

			return metadataMap;
		});
	}

	async setBranchDisposition(
		repoPath: string,
		branchName: string,
		disposition: BranchDisposition | undefined,
	): Promise<void> {
		await this.provider.config.setGkConfig(repoPath, `branch.${branchName}.gk-disposition`, disposition);
		this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
		this.context.hooks?.repository?.onChanged?.(repoPath, ['starred']);
	}
}

/** Reads `rev-parse --symbolic-full-name @ @{u}` output: the current branch, then its upstream when it has one */
function parseSymbolicFullNames(stdout: string): { name: string; upstream?: string } {
	const [head, upstream] = stdout.trim().split('\n');

	return { name: parseRefName(head).name, upstream: upstream || undefined };
}

/** Each ref list {@link findRefTip} and {@link findRefRecord} searched, by full name: one base read looks up many names in the same cached list */
const refRecordsByName = new WeakMap<readonly RefRecord[], Map<string, RefRecord>>();

function getQualifiedBranchRef(branch: GitBranchReference): string {
	return branch.remote ? `refs/remotes/${branch.name}` : `refs/heads/${branch.name}`;
}

/**
 * The commit `name` resolves to among `records`, tried in git's own order for a short name (`refs/tags/` before
 * `refs/heads/` before `refs/remotes/`); annotated tags peel to their commit. `undefined` when no listed ref matches.
 */
function findRefTip(records: readonly RefRecord[], name: string): string | undefined {
	const record = resolveRefRecord(records, name);
	return record != null ? record.peeledObjectname || record.objectname : undefined;
}

/** The listed ref `name` resolves to, in {@link findRefTip}'s order */
function resolveRefRecord(records: readonly RefRecord[], name: string): RefRecord | undefined {
	const byName = getRefRecordsByName(records);
	for (const candidate of getRefNameCandidates(name)) {
		const record = byName.get(candidate);
		if (record != null) return record;
	}

	return undefined;
}

/** Whether more than one listed ref answers to `name`, which git calls ambiguous and resolves in {@link findRefTip}'s order */
function isAmbiguousRefName(records: readonly RefRecord[], name: string): boolean {
	const byName = getRefRecordsByName(records);
	let found = false;
	for (const candidate of getRefNameCandidates(name)) {
		if (!byName.has(candidate)) continue;
		if (found) return true;

		found = true;
	}

	return false;
}

/** The full ref names `name` may stand for, in git's own order for a short name */
function getRefNameCandidates(name: string): string[] {
	return [
		name,
		`refs/${name}`,
		`refs/tags/${name}`,
		`refs/heads/${name}`,
		`refs/remotes/${name}`,
		`refs/remotes/${name}/HEAD`,
	];
}

function getRefRecordsByName(records: readonly RefRecord[]): Map<string, RefRecord> {
	let byName = refRecordsByName.get(records);
	if (byName == null) {
		byName = new Map();
		for (const record of records) {
			if (!byName.has(record.name)) {
				byName.set(record.name, record);
			}
		}
		refRecordsByName.set(records, byName);
	}
	return byName;
}

/**
 * What the reads a base move shares across worktrees take from a ref list: the local branches worktrees have checked
 * out and their tips, and the replace refs as sorted `<name>\0<sha>` lines ('' when there are none), which change what
 * `rev-list` and `%(ahead-behind)` count. `checkedOut` is `undefined` (and `checkedOutTips` empty) when the list can't
 * say which branches are checked out, without git's `%(worktreepath)` (before 2.23): counting all of them is the walk
 * the shared count avoids, so each worktree counts its own
 */
type BaseMoveReadInputs = {
	readonly checkedOut: ReadonlySet<string> | undefined;
	readonly checkedOutTips: ReadonlySet<string>;
	readonly replaced: string;
};

/** Each ref list's {@link BaseMoveReadInputs}: every worktree a base move reached derives them from the same cached list */
const baseMoveReadInputs = new WeakMap<readonly RefRecord[], BaseMoveReadInputs>();

function getBaseMoveReadInputs(records: readonly RefRecord[]): BaseMoveReadInputs {
	let inputs = baseMoveReadInputs.get(records);
	if (inputs != null) return inputs;

	let checkedOut: Set<string> | undefined = new Set<string>();
	const checkedOutTips = new Set<string>();
	const replaced: string[] = [];
	for (const record of records) {
		if (record.name.startsWith('refs/replace/')) {
			replaced.push(`${record.name}\0${record.objectname}`);
			continue;
		}

		if (checkedOut == null || !record.name.startsWith('refs/heads/')) continue;

		if (record.worktreePath == null) {
			checkedOut = undefined;
			checkedOutTips.clear();
			continue;
		}

		if (record.worktreePath) {
			checkedOut.add(record.name);
			checkedOutTips.add(record.objectname);
		}
	}

	inputs = { checkedOut: checkedOut, checkedOutTips: checkedOutTips, replaced: replaced.sort().join('\n') };
	baseMoveReadInputs.set(records, inputs);
	return inputs;
}

/** The record for the full ref name `fullName` in `records`, the cached ref list; no short-name resolution */
function findRefRecord(records: readonly RefRecord[], fullName: string): RefRecord | undefined {
	return getRefRecordsByName(records).get(fullName);
}

function toPushTargetRef(records: readonly RefRecord[], ref: string): GitPushTargetRef {
	return { ref: ref, sha: getListedTip(records, ref) };
}

/**
 * Whether `<name>@{u}` can resolve, judged from `records`, the cached ref list. git follows `@{u}` only from the
 * upstream configured for a branch of that short name (`branch.<name>.merge`), so a remote-tracking ref, a tag or a
 * full ref name (`refs/heads/main@{u}` is "no such branch") has none. A name that names a local branch, or no ref at
 * all (a deleted branch's leftover config still answers), is asked. An empty list is a failed enumeration (see
 * `getRefTip`), which says nothing either way.
 */
function mayHaveUpstream(records: readonly RefRecord[], name: string): boolean {
	if (!records.length || name === 'HEAD') return true;
	if (findRefTip(records, `refs/heads/${name}`) != null) return true;

	return findRefTip(records, name) == null;
}

/** `answer` with the commit it was measured from, when it is known (see `AheadOfBase.measuredFrom`) */
function withMeasuredFrom(answer: AheadOfBase, measuredFrom: string | undefined): AheadOfBase {
	return measuredFrom !== undefined ? { ...answer, measuredFrom: measuredFrom } : answer;
}

/** `answer` with the default branch its read resolved, when it consulted one (see `AheadOfBase.defaultBranch`) */
function withDefaultBranch(answer: AheadOfBase, defaultBranch: string | null | undefined): AheadOfBase {
	return defaultBranch !== undefined ? { ...answer, defaultBranch: defaultBranch } : answer;
}

/**
 * `answer`, a full read's, with what `reads` adds to it: the default branch it resolved, and `provisional` when it rests
 * on a read that failed, the answers `getMergeTarget` doesn't cache
 */
function withBaseReads(answer: AheadOfBase, reads: BaseReads): AheadOfBase {
	const withDefault = withDefaultBranch(answer, reads.localDefault);
	return reads.pinnable ? withDefault : { ...withDefault, provisional: true };
}

/**
 * Adds the full ref names a `.git/refs` watcher would report for `name`. A short name can't be told tag from local
 * from remote without a spawn, so it adds every form, including the tag git resolves it to first; a spurious one
 * only costs a recompute.
 */
function addRefDependencies(dependsOn: Set<string>, name: string): void {
	if (name.startsWith('refs/')) {
		dependsOn.add(name);
		return;
	}

	dependsOn.add(`refs/tags/${name}`);
	dependsOn.add(`refs/heads/${name}`);
	dependsOn.add(`refs/remotes/${name}`);
}

/** A candidate base as the ref it is measured against, with where the branch forked from it */
interface ForkTarget {
	readonly ref: string;
	/** Settled (see `settleForkPoint`) */
	readonly forkPoint: string | undefined;
	/** As `SettledFork`'s */
	readonly rewritten?: boolean;
}

/**
 * What `resolveBase` answered: a target and the source that decided it; or, for the default branch itself, its own
 * upstream with that upstream's tip (`undefined` when it has none), not yet measured; or nothing
 */
type ResolvedBase =
	| { readonly kind: 'target'; readonly target: ForkTarget; readonly tier: MergeTargetTier }
	| { readonly kind: 'upstream'; readonly upstream: { readonly ref: string; readonly sha: string } | undefined }
	| { readonly kind: 'none' };

/** Where a base resolution measures from, and what it read, which `getMergeTarget` keeps to confirm its answer later */
interface BaseReads {
	/** The ref the base is measured from: `HEAD`, or the branch's own full ref */
	readonly from: string;
	readonly priority: GitCommandPriority | undefined;
	/** As `AheadOfBase.dependsOn` */
	readonly dependsOn: Set<string>;
	/** Further full ref names the answer depends on, which `dependsOn` leaves out because they were absent */
	readonly tipRefs: Set<string>;
	/** Cleared when the answer rests on a read that failed, or on rev-parse's word for a ref the ref list doesn't name */
	pinnable: boolean;
	/** The stored merge keys as read (see `readStoredMergeKeys`) */
	stored?: readonly (string | undefined)[];
	/** As `CachedMergeTarget.pullRequest` */
	pullRequest?: string | null;
	/** As `CachedMergeTarget.localDefault`; also `AheadOfBase.defaultBranch` */
	localDefault?: string | null;
	/** As `CachedMergeTarget.remoteDefault` */
	remoteDefault?: { remote: string; name: string | null };
	/** As `CachedMergeTarget.fallbackDefault` */
	fallbackDefault?: string | null;
	/** As `CachedMergeTarget.evictOnCheckout` */
	evictOnCheckout: boolean;
}

function createBaseReads(
	from: string,
	dependsOn: Iterable<string>,
	priority: GitCommandPriority | undefined,
): BaseReads {
	return {
		from: from,
		priority: priority,
		dependsOn: new Set(dependsOn),
		tipRefs: new Set(),
		pinnable: true,
		evictOnCheckout: false,
	};
}

/**
 * Keys a merge target by `branch` and every option that shapes the answer. `keepSelfAtTip` is applied to the cached
 * answer instead, and `priority` doesn't change it
 */
function getMergeTargetCacheKey(branch: string, options: MergeTargetOptions | undefined): string {
	const flags = [
		options?.skipUserTarget ? 'u' : '',
		options?.getAssociatedPullRequest != null ? 'p' : '',
		options?.inferBase ? 'i' : '',
		options?.defaultBranch === 'remote' ? 'r' : '',
		options?.getFallbackDefaultBranch != null ? 'f' : '',
	].join('');
	return `${branch}\0${flags}\0${options?.preferredTarget?.trim() ?? ''}`;
}

/** `read`'s answer, with a failure read as none; cancellation still rejects */
async function tolerateRead<T>(read: (() => Promise<T>) | undefined): Promise<T | undefined> {
	if (read == null) return undefined;

	try {
		return await read();
	} catch (ex) {
		if (isCancellationError(ex)) throw ex;

		return undefined;
	}
}

/** `value` as a literal in `getReflogEntries`' `grep`, a basic regular expression */
function toReflogGrepLiteral(value: string): string {
	return value.replace(/[\\.*[\]^$]/g, '\\$&');
}

/** The tip of the full ref name `fullName` in `records`, the cached ref list; `undefined` when it isn't listed */
function getListedTip(records: readonly RefRecord[], fullName: string): string | undefined {
	const record = findRefRecord(records, fullName);
	return record != null ? record.peeledObjectname || record.objectname : undefined;
}
