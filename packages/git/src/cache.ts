import { exhaustiveArray } from '@gitlens/utils/array.js';
import { CancellationError, raceWithSignal } from '@gitlens/utils/cancellation.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { invalidateMemoized } from '@gitlens/utils/decorators/memoize.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import { getBranchId } from '@gitlens/utils/gitRefs.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import { normalizePath } from '@gitlens/utils/path.js';
import type { PromiseOrValue } from '@gitlens/utils/promise.js';
import type { CacheController } from '@gitlens/utils/promiseCache.js';
import { PromiseCache, PromiseMap, RepoPromiseCacheMap } from '@gitlens/utils/promiseCache.js';
import type { ResourceUsage } from '@gitlens/utils/resourceUsage.js';
import type { Uri } from '@gitlens/utils/uri.js';
import type { ProgressiveGitBlame } from './models/blame.js';
import type { BranchMetadata, BranchMetadataGkConfigKey, GitBranch } from './models/branch.js';
import type { GitCommit, GitStashCommit } from './models/commit.js';
import type { GitContributor, GitContributorsStats } from './models/contributor.js';
import type { ParsedGitDiffHunks } from './models/diff.js';
import type { GitLog } from './models/log.js';
import type { ConflictDetectionResult } from './models/mergeConflicts.js';
import type { GitPausedOperationStatus } from './models/pausedOperationStatus.js';
import type { GitBranchReference, GitRefTip, RefRecord } from './models/reference.js';
import type { GitRemote } from './models/remote.js';
import type { RemoteProvider } from './models/remoteProvider.js';
import type { GitDir, RepositoryChange } from './models/repository.js';
import type { GitStash } from './models/stash.js';
import type { GitTag } from './models/tag.js';
import type { GitUser } from './models/user.js';
import type { GitWorktree } from './models/worktree.js';
import type { BranchContributionsOverview, GitBranchMergedStatus, MergeTarget } from './providers/branches.js';
import type { GitCommitReachability, LeftRightCommitCountResult } from './providers/commits.js';
import type { GitContributorsResult } from './providers/contributors.js';
import type { ResolvedRevision } from './providers/revision.js';
import type { GitResult } from './run.types.js';
import { parseBranchMetadataGkConfigKey, setBranchMetadataValue } from './utils/branch.utils.js';
import { createReference } from './utils/reference.utils.js';
import { getCommonRepositoryPath, getRepositoryOrWorktreePath, getWorktreeAdminId } from './utils/repository.utils.js';
import { nextChangeOrdinal } from './watching/changeOrdinal.js';
import type { GitIgnoreFilter } from './watching/gitIgnoreFilter.js';

type RepoPath = string;

/** Cache types that are keyed by file path within a repo — support per-file clearing */
export type UriScopedCachedGitTypes = 'blame' | 'diff' | 'fileLog';

const uriScopedCachedGitTypes: UriScopedCachedGitTypes[] = ['blame', 'diff', 'fileLog'];
export function areUriScopedCachedGitTypes(types: string[]): types is UriScopedCachedGitTypes[] {
	return types.every(t => uriScopedCachedGitTypes.includes(t as UriScopedCachedGitTypes));
}

export type CachedGitTypes =
	| UriScopedCachedGitTypes
	| 'branch'
	| 'branches'
	| 'config'
	| 'contributors'
	| 'gitignore'
	| 'gkConfig'
	| 'lastFetched'
	| 'providers'
	| 'remotes'
	| 'stashes'
	| 'status'
	| 'tags'
	| 'tracking'
	| 'worktrees'
	/** Only the worktree list: unlike `'worktrees'`, no worktree's git results or merge targets */
	| 'worktreeList';

/**
 * The cache types whose change leaves `gitResults` valid. Its runs read refs, objects and config, never the index or a
 * working tree, so an index or file change (`blame`, `diff`, `fileLog`, `tracking`) keeps them; it is shared by every
 * worktree of a repository, so clearing it on those would drop every worktree's results on each `git add`.
 * A fetch that moves a ref reports that ref's change; `lastFetched` alone means only `FETCH_HEAD` was written, and a
 * run that names `FETCH_HEAD` is never cached.
 */
const typesKeepingGitResults: ReadonlySet<CachedGitTypes> = new Set<CachedGitTypes>([
	'blame',
	'diff',
	'fileLog',
	'gitignore',
	'gkConfig',
	'lastFetched',
	'providers',
	'tracking',
	'worktreeList',
]);

/** Whether a reset of these types makes in-flight git runs stale (none or empty meaning every type) */
export function resetDropsPendingRuns(types: readonly CachedGitTypes[] | undefined): boolean {
	// A provider reset touches only remote-provider metadata, and the list's next read never joins a running
	// `worktree list`, as it runs under the cache's own signal: neither changes any git command's output
	return !types?.length || types.some(t => t !== 'worktreeList' && t !== 'providers');
}

/**
 * What a gk-config reconcile did, so `Cache` knows whether the coarse fallback is still owed.
 *
 * `'deferred'` is NOT a failure — a pass already in flight folds the change into its trailing pass — and
 * must not trigger the fallback, or a burst of gk writes would coarse-clear on every one, which is exactly
 * the churn the key-aware reconcile replaced.
 */
export type GkReconcileOutcome = 'reconciled' | 'deferred' | 'failed';

/** Fired by {@link Cache.onDidChangeMergeTargets} */
export interface MergeTargetsChangeEvent {
	/**
	 * The repository's common path (the main worktree's, once registered). Merge keys live in the shared
	 * `.git/gk/config`, so this fires once per change for the whole repository, not once per worktree.
	 */
	readonly repoPath: string;
	/**
	 * Branches whose merge-relevant keys (`gk-merge-base`, `gk-merge-target`, `gk-merge-target-user`,
	 * `gk-target-base`) changed. `undefined` when it can't be told, so any branch's may have: the coarse fallback
	 * (no reconciler, or a failed reconcile), or an external change with no earlier snapshot to diff against. Core's
	 * own write names its one branch.
	 */
	readonly refs: ReadonlySet<string> | undefined;
}

export type ConflictDetectionCacheKey =
	| `apply:${string}:${string}:${string}`
	| `merge:${string}:${string}`
	| `merge-no-lazy-fetch:${string}:${string}`
	| `reapply:${string}:${string}`;

/**
 * Ceiling on how long a derived branch base is trusted. Long enough that repeated reads during normal use
 * are served from cache, short enough that a base that changed by a route with no eviction signal (an
 * external delete-and-recreate of a branch that is never checked out) self-heals without a reload.
 */
const baseBranchNameTTL = 5 * 60 * 1000; // 5 minutes

/**
 * Completed blame graphs retain several objects and substrings per line. Keep normal files hot, but let large
 * documents be owned by their active tracked-document snapshot instead of retaining a second long-lived owner.
 */
const maxCachedBlameLines = 5000;

/** Per drop-stamped cache, paths whose last drop is tracked; the oldest beyond this folds into the all-paths floor */
const dropsTracked = 128;

/** Repositories whose shared evictions are tracked (see {@link sharedCacheSources}); the oldest beyond this are forgotten */
const sharedEvictionsTracked = 128;

/**
 * How long a read waits for the host to register its checkout (see {@link Cache.setRepoPathRegistrar}) before going
 * ahead unregistered, so a registrar that never settles delays each checkout's first reads once rather than holding
 * them for good
 */
const registrationWaitMs = 10 * 1000; // 10 seconds

/**
 * Caches whose drops are stamped, so a read can tell its entry was dropped mid-flight (see {@link Cache.isDroppedSince}).
 * A shared cache's drops are stamped by common path, whichever of its checkouts' paths is asked about
 */
export type DropStampedCacheKey = 'currentBranchReference' | 'currentUser' | 'defaultBranchName';
const dropStampedCacheKeys = exhaustiveArray<DropStampedCacheKey>()([
	'currentBranchReference',
	'currentUser',
	'defaultBranchName',
]);

export async function shouldEvictBlameCacheEntry(progressive: ProgressiveGitBlame | undefined): Promise<boolean> {
	if (progressive == null) return false;

	try {
		const blame = await progressive.completed;
		return blame.lines.length > maxCachedBlameLines;
	} catch {
		// The provider factory resolves as soon as streaming starts, so a later stream failure must also be retried.
		return true;
	}
}

/**
 * gkConfig keys that participate in the `branchOverviews` cache's mergeTarget/mergeBase lineage.
 * Capture group 1 is the ref name (which may itself contain `.`/`/`).
 */
const branchOverviewGkConfigKeysRegex = /^branch\.(.+)\.(?:gk-merge-(?:base|target(?:-user)?)|gk-target-base)$/;

/** The ref of a gkConfig key the reconcile baseline tracks, or `undefined` for any other key */
function getReconciledGkConfigRef(key: string): string | undefined {
	return branchOverviewGkConfigKeysRegex.exec(key)?.[1] ?? parseBranchMetadataGkConfigKey(key)?.branch;
}

/** The value `cache` holds for `key`, `'pending'` while it is still being read, or `undefined` when nothing is cached */
function getSettledOrPending<T>(
	cache: PromiseMap<string, T> | undefined,
	key: string,
): { value: T } | 'pending' | undefined {
	if (!cache?.has(key)) return undefined;

	return cache.getSettled(key) ?? 'pending';
}

/**
 * Downstream caches that `deleteGkConfig` may invalidate when a `branch.<ref>.gk-...` key changes.
 * Callers performing a "self-write" (where the value being written matches what they just resolved,
 * so the about-to-be-evicted entry is exactly the entry they want to preserve) can opt out by
 * naming the targets to skip via `skipInvalidation`.
 */
export type GkConfigInvalidationTarget = 'branchOverviews' | 'baseBranchName';

/**
 * A `getMergeTarget` answer with what it was read from, so a later call can confirm it from cached reads rather than
 * resolve it again (see {@link Cache.getMergeTarget})
 */
export interface CachedMergeTarget {
	/** The answer before `keepSelfAtTip` is applied */
	readonly result: MergeTarget | undefined;
	/** Whether `result` is the branch itself at the branch's own commit */
	readonly selfAtTip: boolean;
	/** Every full ref name whose presence or tip the answer depends on, with the commit it named then (`undefined` when absent) */
	readonly tips: ReadonlyArray<readonly [ref: string, tip: string | undefined]>;
	/**
	 * The replace refs as read, as sorted `<name>\0<sha>` lines ('' for none): replacing a commit moves merge bases
	 * while every tip stands
	 */
	readonly replaced: string;
	/**
	 * The common git directory's `shallow` file as `<size>\0<mtime>`, or `null` when the repo wasn't shallow: deepening
	 * a shallow clone moves merge bases while every tip stands
	 */
	readonly shallow: string | null;
	/** The `getAheadOfBaseConfigKey` snapshot the answer was read under */
	readonly configKey: string | undefined;
	/** The branch's stored merge keys as read, raw; `undefined` for a remote-tracking branch, which has none */
	readonly stored: readonly (string | undefined)[] | undefined;
	/** Set only when resolution reached the pull request and stored nothing: the base candidate it named, or `null` for none */
	readonly pullRequest?: string | null;
	/** Set only when the default branch was read: the name local refs gave, or `null` for none */
	readonly localDefault?: string | null;
	/** Set only when the remote was asked for its default branch: that remote, and its answer or `null` for none */
	readonly remoteDefault?: { readonly remote: string; readonly name: string | null };
	/** Set only when the caller's fallback default branch was asked: its answer, or `null` for none */
	readonly fallbackDefault?: string | null;
	/** The answer read HEAD's reflog for the branch it was created from and found none, which a later checkout can write */
	readonly evictOnCheckout: boolean;
}

/** A changed `branch.<branch>.<key>` gk config value for {@link Cache.patchBranchMetadata}; `undefined` is a removal */
export interface BranchMetadataChange {
	readonly branch: string;
	readonly key: BranchMetadataGkConfigKey;
	readonly value: string | undefined;
}

/** Per-worktree caches — cleared by repoPath directly */
interface Caches {
	aheadOfBaseConfigKey: PromiseMap<RepoPath, string | undefined> | undefined;
	bestRemotes: PromiseMap<RepoPath, GitRemote<RemoteProvider>[]> | undefined;
	blame: RepoPromiseCacheMap<string, ProgressiveGitBlame | undefined> | undefined;
	branch: PromiseMap<RepoPath, GitBranch | undefined> | undefined;
	commit: RepoPromiseCacheMap<string, GitCommit | undefined> | undefined;
	commitCount: RepoPromiseCacheMap<string, number | undefined> | undefined;
	conflictDetection: RepoPromiseCacheMap<ConflictDetectionCacheKey, ConflictDetectionResult> | undefined;
	currentBranchReference: PromiseCache<RepoPath, GitBranchReference | undefined> | undefined;
	currentUser: Map<RepoPath, GitUser | null> | undefined;
	diff: RepoPromiseCacheMap<string, ParsedGitDiffHunks | undefined> | undefined;
	fileExistence: RepoPromiseCacheMap<string, boolean> | undefined;
	fileLog: RepoPromiseCacheMap<string, GitLog | undefined> | undefined;
	gitDir: Map<RepoPath, GitDir> | undefined;
	gitIgnore: Map<RepoPath, GitIgnoreFilter> | undefined;
	ignoreRevsFile: PromiseCache<string, boolean> | undefined;
	leftRightCommitCount: RepoPromiseCacheMap<string, LeftRightCommitCountResult | undefined> | undefined;
	mergeBase: RepoPromiseCacheMap<string, string | undefined> | undefined;
	patchIds: RepoPromiseCacheMap<string, string | undefined> | undefined;
	pausedOperationStatus: PromiseMap<RepoPath, GitPausedOperationStatus | undefined> | undefined;
	reachability: RepoPromiseCacheMap<string, GitCommitReachability | undefined> | undefined;
	resolvedRevisions: RepoPromiseCacheMap<string, ResolvedRevision> | undefined;
	superprojects: PromiseCache<string, boolean> | undefined;
	trackedPaths: RepoPromiseCacheMap<string, [string, string] | false> | undefined;
}

/** Shared caches — cleared via commonPath + all worktree paths */
interface SharedCaches {
	/**
	 * The `git config` listing behind `aheadOfBaseConfigKey`, read once in the main checkout for every checkout of the
	 * repository; also the main checkout's own listing
	 */
	aheadOfBaseConfigListing: PromiseMap<RepoPath, string | undefined> | undefined;
	baseBranchName: RepoPromiseCacheMap<string, string | undefined> | undefined;
	branchMergedStatus: RepoPromiseCacheMap<string, GitBranchMergedStatus> | undefined;
	branchMetadataMap: PromiseMap<RepoPath, Map<string, BranchMetadata>> | undefined;
	branchOverviews: RepoPromiseCacheMap<string, BranchContributionsOverview | undefined> | undefined;
	branches: PromiseMap<RepoPath, PagedResult<GitBranch>> | undefined;
	configKeys: RepoPromiseCacheMap<string, string | undefined> | undefined;
	configPatterns: RepoPromiseCacheMap<string, Map<string, string>> | undefined;
	contributors: RepoPromiseCacheMap<string, GitContributorsResult> | undefined;
	contributorsLite: RepoPromiseCacheMap<string, GitContributor[]> | undefined;
	contributorsStats: RepoPromiseCacheMap<string, GitContributorsStats | undefined> | undefined;
	defaultBranchName: RepoPromiseCacheMap<string, string | undefined> | undefined;
	/** The empty tree's id — a property of the repository's object format, which never changes for its lifetime. */
	emptyTreeSha: PromiseMap<RepoPath, string> | undefined;
	gitResults: RepoPromiseCacheMap<string, GitResult> | undefined;
	gkConfigMap: PromiseMap<RepoPath, Map<string, string>> | undefined;
	/**
	 * The `git config` listing of the gitignore filter's inputs (`core.excludesFile`, `core.ignorecase`), read once in
	 * the main checkout for every checkout of the repository
	 */
	ignoreConfigListing: PromiseMap<RepoPath, string | undefined> | undefined;
	initialCommitSha: PromiseMap<RepoPath, string | undefined> | undefined;
	/** Keyed by commonPath — `FETCH_HEAD` lives in the common git dir, shared across worktrees. */
	lastFetched: PromiseCache<RepoPath, number | undefined> | undefined;
	logShas: RepoPromiseCacheMap<string, string[]> | undefined;
	mergeTargets: RepoPromiseCacheMap<string, CachedMergeTarget> | undefined;
	refs: PromiseMap<RepoPath, RefRecord[]> | undefined;
	refTips: PromiseMap<RepoPath, GitRefTip[]> | undefined;
	remotes: PromiseMap<RepoPath, GitRemote[]> | undefined;
	sharedBranches: PromiseMap<RepoPath, PagedResult<GitBranch>> | undefined;
	stashes: RepoPromiseCacheMap<string, GitStash> | undefined;
	tags: PromiseMap<RepoPath, PagedResult<GitTag>> | undefined;
	worktrees: PromiseMap<RepoPath, GitWorktree[]> | undefined;
}

type AllCaches = Caches & SharedCaches;

/** Compile-time enforced: adding a key to SharedCaches without listing it here is a type error */
const sharedCacheKeys: ReadonlySet<keyof AllCaches> = new Set(
	exhaustiveArray<keyof SharedCaches>()([
		'aheadOfBaseConfigListing',
		'baseBranchName',
		'branchMergedStatus',
		'branchMetadataMap',
		'branchOverviews',
		'branches',
		'configKeys',
		'configPatterns',
		'contributors',
		'contributorsLite',
		'contributorsStats',
		'defaultBranchName',
		'emptyTreeSha',
		'gitResults',
		'gkConfigMap',
		'ignoreConfigListing',
		'initialCommitSha',
		'lastFetched',
		'logShas',
		'mergeTargets',
		'refs',
		'refTips',
		'remotes',
		'sharedBranches',
		'stashes',
		'tags',
		'worktrees',
	]),
);

function isSharedCacheKey(key: keyof AllCaches): key is keyof SharedCaches {
	return sharedCacheKeys.has(key);
}

/**
 * What each shared cache's entries are read from, which decides whether a watcher's report of a change may skip evicting
 * it once an eviction after the change already did (see {@link Cache.applyRepositoryChanges}): `[]` for git alone, the
 * caches an entry is built from, or `undefined` where that isn't known. A cache built from a checkout's own cache (one
 * no shared eviction drops whole), from one not known, or from such a cache in turn, is evicted by every report.
 */
const sharedCacheSources: Record<keyof SharedCaches, readonly (keyof AllCaches)[] | undefined> = {
	aheadOfBaseConfigListing: undefined,
	baseBranchName: undefined,
	branchMergedStatus: undefined,
	branchMetadataMap: ['gkConfigMap'],
	branchOverviews: undefined,
	// Each checkout's list marks the branch current there, from its own current branch
	branches: ['sharedBranches', 'currentBranchReference', 'branchMetadataMap'],
	configKeys: undefined,
	configPatterns: undefined,
	contributors: undefined,
	contributorsLite: undefined,
	contributorsStats: undefined,
	defaultBranchName: [],
	emptyTreeSha: undefined,
	gitResults: [],
	gkConfigMap: undefined,
	ignoreConfigListing: undefined,
	initialCommitSha: undefined,
	lastFetched: undefined,
	logShas: undefined,
	mergeTargets: undefined,
	refs: [],
	refTips: ['refs'],
	remotes: undefined,
	// The remotes split an upstream's name where git can't name its remote
	sharedBranches: ['refs', 'branchMetadataMap', 'remotes'],
	stashes: ['currentUser'],
	tags: ['refs'],
	worktrees: ['branches'],
};

/** The shared caches that say which branch is checked out in which worktree (see `Cache.evictBranchPlacement`) */
const placementCacheKeys = ['refs', 'sharedBranches', 'branches'] as const satisfies readonly (keyof SharedCaches)[];

function createEmptyCaches(): AllCaches {
	return {
		aheadOfBaseConfigKey: undefined,
		aheadOfBaseConfigListing: undefined,
		baseBranchName: undefined,
		bestRemotes: undefined,
		blame: undefined,
		branch: undefined,
		branchMergedStatus: undefined,
		branchMetadataMap: undefined,
		branchOverviews: undefined,
		branches: undefined,
		commit: undefined,
		commitCount: undefined,
		fileExistence: undefined,
		ignoreRevsFile: undefined,
		leftRightCommitCount: undefined,
		mergeBase: undefined,
		mergeTargets: undefined,
		patchIds: undefined,
		configKeys: undefined,
		configPatterns: undefined,
		conflictDetection: undefined,
		diff: undefined,
		fileLog: undefined,
		contributors: undefined,
		contributorsLite: undefined,
		contributorsStats: undefined,
		currentBranchReference: undefined,
		currentUser: undefined,
		defaultBranchName: undefined,
		emptyTreeSha: undefined,
		gitDir: undefined,
		gitIgnore: undefined,
		gitResults: undefined,
		gkConfigMap: undefined,
		ignoreConfigListing: undefined,
		initialCommitSha: undefined,
		lastFetched: undefined,
		logShas: undefined,
		pausedOperationStatus: undefined,
		resolvedRevisions: undefined,
		reachability: undefined,
		refs: undefined,
		refTips: undefined,
		remotes: undefined,
		sharedBranches: undefined,
		stashes: undefined,
		superprojects: undefined,
		tags: undefined,
		trackedPaths: undefined,
		worktrees: undefined,
	};
}

export class Cache implements Disposable {
	private _caches: AllCaches = createEmptyCaches();
	private _commonPathRegistry = new Map<RepoPath, string>();
	/** Reverse index: commonPath → set of worktree repoPaths that share it */
	private _worktreesByCommonPath = new Map<string, Set<RepoPath>>();
	/** Monotonic per-worktree "status clock" — see {@link getStatusGeneration}. */
	private _statusGenerations = new Map<RepoPath, number>();
	/** Monotonic per-path "close clock" — see {@link getCloseGeneration}. */
	private _closeGenerations = new Map<RepoPath, number>();
	/** Advanced by {@link reset}, which moves every path's close clock, those it never saw included */
	private _resetGeneration = 0;
	/** Per commonPath, the `mergeTargets` keys a checkout evicts (see {@link CachedMergeTarget.evictOnCheckout}) */
	private _mergeTargetsEvictedOnCheckout = new Map<string, Set<string>>();
	/** Bumped on each checkout eviction, so a merge target resolved across one isn't kept for the next */
	private _mergeTargetCheckoutGeneration = 0;
	/** Each merge target answer's entry as `mergeTargets` stored it, so dropping a stale answer can't drop its successor */
	private _mergeTargetStored = new WeakMap<CachedMergeTarget, Promise<CachedMergeTarget>>();
	/** Each worktree's mapped entry of a shared read, to the shared entry it was mapped from */
	private _mappedFrom = new WeakMap<Promise<unknown>, Promise<unknown>>();
	/** Advanced each time a drop-stamped cache's entries are dropped (see {@link getDropStamp}) */
	private _drops = 0;
	/**
	 * Per drop-stamped cache, the value of {@link _drops} when each path's entry was last dropped (`byPath`) and when
	 * every path's entry was (`all`)
	 */
	private readonly _droppedAt: Record<DropStampedCacheKey, { byPath: Map<RepoPath, number>; all: number }> = {
		currentBranchReference: { byPath: new Map(), all: 0 },
		currentUser: { byPath: new Map(), all: 0 },
		defaultBranchName: { byPath: new Map(), all: 0 },
	};
	/**
	 * Each ref listing's records checked out in a worktree, with the value of {@link _drops} when the listing started
	 * and the common path it listed
	 */
	private _refsRead = new WeakMap<RefRecord, { readonly at: number; readonly commonPath: string }>();
	/**
	 * Unregistered linked worktrees a ref listing reported, whether or not it seeded their current branch, with the
	 * common path of the listing (see {@link dropLinkedCurrentBranches})
	 */
	private _seededWorktrees = new Map<RepoPath, string>();
	/** {@link _seededWorktrees} by common path */
	private _seededWorktreesByCommonPath = new Map<RepoPath, Set<RepoPath>>();
	/**
	 * Registered linked worktrees' admin ids (the `<id>` of `.git/worktrees/<id>`), which name the worktree a
	 * `'worktreeHead'` report says moved (see {@link applyRepositoryChanges})
	 */
	private _worktreeAdminIds = new Map<RepoPath, string>();
	/**
	 * Per common path, oldest first, the change ordinal (see `nextChangeOrdinal`) taken when each shared cache was last
	 * evicted whole for the repository with nothing read before left to serve or join (see {@link sharedCacheSources}),
	 * and when the ref listing, the shared branch list and every checkout's branch list were last so evicted together
	 * (`'branchPlacement'`, see {@link evictBranchPlacement})
	 */
	private _sharedEvictions = new Map<string, Map<keyof SharedCaches | 'branchPlacement', number>>();
	/**
	 * Linked worktrees whose HEAD a report moved without clearing the repository's base branch names, with the branch
	 * the ref listing cached then placed there (`undefined` when none was). The next listing that places another branch
	 * there drops that branch's cached base, which its first checkout may have just given it (see
	 * {@link dropBasesOwedOnCheckout})
	 */
	private _basesOwedOnCheckout = new Map<RepoPath, string | undefined>();

	/**
	 * Per-commonPath snapshot of the subset of `.git/gk/config` that derived caches depend on — merge-relevant keys
	 * ({@link branchOverviewGkConfigKeysRegex}) and branch metadata keys ({@link parseBranchMetadataGkConfigKey}) —
	 * used by {@link reconcileGkConfigMap} to diff a watcher `'gkConfig'` event down to only the keys that actually
	 * changed, instead of coarsely re-deriving `baseBranchName`/`branchOverviews` and the branches on every gk write.
	 * Absent means "never observed".
	 */
	private _gkConfigSnapshots = new Map<string, Map<string, string>>();

	private readonly _onDidChangeMergeTargets = new Emitter<MergeTargetsChangeEvent>();
	private readonly _onDidUnregisterRepoPath = new Emitter<string>();
	private readonly _onDidReset = new Emitter<void>();
	/**
	 * Fires when a `.git/gk/config` write changed a branch's merge-relevant keys — never for a write that only touched
	 * other keys (activity timestamps). Core's own key store fires it once, as the write completes (see
	 * {@link recordGkConfigWrite}), and the watcher's later report of that write doesn't fire it again; core's own
	 * section remove and rename (a branch delete or rename) never fire it, nor do its internal saves while answering
	 * a read (nobody awaits those, and only another process's watcher reports them). Fires after the derived caches were
	 * cleared, so a listener's re-read sees the new values. A listener must not write merge keys back in response,
	 * or it loops.
	 */
	get onDidChangeMergeTargets(): Event<MergeTargetsChangeEvent> {
		return this._onDidChangeMergeTargets.event;
	}

	get onDidUnregisterRepoPath(): Event<string> {
		return this._onDidUnregisterRepoPath.event;
	}

	get onDidReset(): Event<void> {
		return this._onDidReset.event;
	}

	/**
	 * Reconciler registered by the CLI config sub-provider (see {@link setGkConfigReconciler}),
	 * invoked on a watcher-observed `'gkConfig'` change instead of the coarse `clearCaches(repoPath,
	 * 'gkConfig')` cascade. `undefined` (e.g. the GitHub provider, which has no `.git/gk/config`)
	 * falls back to the coarse clear.
	 */
	private _gkConfigReconciler:
		| ((
				repoPath: string,
				priorSnapshot: ReadonlyMap<string, string> | undefined,
		  ) => PromiseOrValue<GkReconcileOutcome>)
		| undefined;

	/** Run before each read of a cache with no expiry (see {@link setReadValidator}) */
	private _readValidator: ((repoPath: string) => Promise<void> | undefined) | undefined;
	/** What the read validator reports among {@link getResourceUsage}'s */
	private _readValidatorUsage: (() => ResourceUsage) | undefined;
	private _statusReuseGate: ((repoPath: string) => boolean) | undefined;

	/** Asked to register a checkout before its first read (see {@link setRepoPathRegistrar}) */
	private _repoPathRegistrar: ((repoPath: string) => Promise<void> | undefined) | undefined;
	/**
	 * Registrations still in flight, by checkout. `wait` is what a read waits on, `undefined` while the registrar runs
	 * synchronously (so its own reads go ahead) and once the wait timed out
	 */
	private _registrations = new Map<
		RepoPath,
		{ wait: Promise<void> | undefined; release: () => void; timer: ReturnType<typeof setTimeout> | undefined }
	>();

	[Symbol.dispose](): void {
		this.dispose();
	}

	dispose(): void {
		this.reset();
		this._readValidator = undefined;
		this._readValidatorUsage = undefined;
		this._statusReuseGate = undefined;
		this._repoPathRegistrar = undefined;
		this._onDidChangeMergeTargets.dispose();
		this._onDidUnregisterRepoPath.dispose();
		this._onDidReset.dispose();
	}

	/**
	 * Registers what runs before each read of the caches that only a change report, core's own writes or an explicit
	 * clear drop in time (the branches, current branch and its reference, refs and their tips, tags, remotes, worktrees,
	 * stashes, gk config, paused operation, and what is derived from them: default and base branch names, merge
	 * targets, branch metadata, the initial commit, resolved revisions, commit counts, reachability, branch overviews,
	 * contributors, the current user, the ahead-of-base and gitignore config listings, and the cached git runs). It
	 * answers `undefined` when the read can go ahead at once, or a promise that settles, never rejecting, once it
	 * applied whatever changed (as {@link onRepositoryChanged}), after which the read runs. A host that watches only
	 * some repositories registers one that checks the others' git dirs (see `UnwatchedCacheValidator`); `undefined`
	 * removes it. Kept across {@link reset}: it is host wiring, not cached state. `getResourceUsage` reports what it
	 * costs among {@link getResourceUsage}'s.
	 */
	setReadValidator(
		validator: ((repoPath: string) => Promise<void> | undefined) | undefined,
		getResourceUsage?: () => ResourceUsage,
	): void {
		this._readValidator = validator;
		this._readValidatorUsage = validator != null ? getResourceUsage : undefined;
	}

	/**
	 * Registers what answers whether a checkout's status clock advances on every change to it, so a `reuseGeneration`
	 * status read can be answered from an earlier one (see {@link canReuseStatus}). `undefined` removes it. Kept across
	 * {@link reset}: it is host wiring, not cached state.
	 */
	setStatusReuseGate(gate: ((repoPath: string) => boolean) | undefined): void {
		this._statusReuseGate = gate;
	}

	/** Whether a `reuseGeneration` status read of `repoPath` may reuse a settled one; `false` with no gate set */
	canReuseStatus(repoPath: string): boolean {
		return this._statusReuseGate?.(repoPath) ?? false;
	}

	/** Whether a read validator is set (see {@link setReadValidator}), so the host keeps the caches it covers current */
	get readsAreValidated(): boolean {
		return this._readValidator != null;
	}

	/**
	 * Registers what registers a checkout (see {@link registerRepoPath}) before its first read through the service's
	 * per-repository sub-providers, since a checkout read before it is registered keeps its own copy of what its
	 * repository's checkouts share, which its registration then throws away. Asked by {@link ensureRegistered}, one ask
	 * at a time per checkout, until the checkout is registered. It registers the checkout itself, then answers a
	 * promise that settles once it did; it answers `undefined`, cheaply and synchronously, for a path it declines (one
	 * it doesn't know or trust), and is asked again at that path's next read. Its own reads of the checkout's git dir
	 * (`config.getGitDir`, `getRepositoryInfo`) go ahead without waiting on it, as does every read it makes before its
	 * first `await`; any other read it makes of that checkout through the service waits on it. `undefined` removes it.
	 * Kept across {@link reset}: it is host wiring, not cached state.
	 */
	setRepoPathRegistrar(registrar: ((repoPath: string) => Promise<void> | undefined) | undefined): void {
		this._repoPathRegistrar = registrar;
	}

	/**
	 * Asks the registrar (see {@link setRepoPathRegistrar}) to register `repoPath` unless it is registered: `undefined`
	 * when there is nothing to wait for (no registrar, a path already registered or declined), or a promise, never
	 * rejecting, to read after. Concurrent calls for one path share one ask. A registrar that fails is logged and the
	 * read goes ahead unregistered; one that is slow is waited on for a while, after which reads go ahead and the path
	 * isn't asked again until it settles.
	 */
	ensureRegistered(repoPath: string): Promise<void> | undefined {
		const registrar = this._repoPathRegistrar;
		if (registrar == null || this._commonPathRegistry.has(repoPath)) return undefined;

		const inFlight = this._registrations.get(repoPath);
		if (inFlight != null) return inFlight.wait;

		const registration: {
			wait: Promise<void> | undefined;
			release: () => void;
			timer: ReturnType<typeof setTimeout> | undefined;
		} = {
			wait: undefined,
			release: () => {},
			timer: undefined,
		};
		// Before asking, so the registrar's own reads of the path find it in flight rather than asking again
		this._registrations.set(repoPath, registration);
		const forget = () => {
			if (this._registrations.get(repoPath) === registration) {
				this._registrations.delete(repoPath);
			}
		};

		let pending: Promise<void> | undefined;
		try {
			pending = registrar(repoPath);
		} catch (ex) {
			Logger.warn(`Cache: registering '${repoPath}' failed: ${String(ex)}`);
		}
		if (pending == null) {
			forget();
			return undefined;
		}

		registration.wait = new Promise<void>(resolve => {
			registration.release = resolve;
		});
		const timer = setTimeout(() => {
			registration.timer = undefined;
			registration.wait = undefined;
			registration.release();
		}, registrationWaitMs);
		// A slow registration alone must not keep a (Node) process alive; in the browser timers are numbers
		if (typeof timer !== 'number') {
			timer.unref();
		}
		registration.timer = timer;

		const settle = () => {
			if (registration.timer != null) {
				clearTimeout(registration.timer);
				registration.timer = undefined;
			}
			registration.release();
			forget();
		};
		Promise.resolve(pending).then(settle, (ex: unknown) => {
			Logger.warn(`Cache: registering '${repoPath}' failed: ${String(ex)}`);
			settle();
		});
		return registration.wait;
	}

	/**
	 * Runs the read validator (see {@link setReadValidator}) for a read of one of its caches made without the wrappers
	 * here: `undefined` when the read can go ahead at once, or a promise (that never rejects) to read after
	 */
	validateBeforeRead(repoPath: string): Promise<void> | undefined {
		return this._readValidator?.(repoPath);
	}

	/** Runs `read` once the read validator let `repoPath` be read, at once when it has nothing to wait for */
	private readValidated<T>(repoPath: string, read: () => Promise<T>): Promise<T> {
		const validation = this._readValidator?.(repoPath);
		return validation != null ? validation.then(read) : read();
	}

	/** A map read directly by the providers, whose every `getOrCreate` is validated as the cache's own reads are */
	private createValidatedRepoPromiseCacheMap<K, V>(
		options: ConstructorParameters<typeof RepoPromiseCacheMap>[0],
	): RepoPromiseCacheMap<K, V> {
		return new ValidatedRepoPromiseCacheMap<K, V>(repoPath => this._readValidator?.(repoPath), options);
	}

	/** Resource usage retained by instantiated sub-caches and their bookkeeping maps. */
	getResourceUsage(): ResourceUsage {
		const usage: ResourceUsage = {};
		for (const [name, cache] of Object.entries(this._caches)) {
			if (cache != null) {
				usage[`cache.${name}.entries.count`] =
					cache instanceof RepoPromiseCacheMap ? cache.entryCount : cache.size;
			}
		}
		usage['cache.commonPathRegistry.entries.count'] = this._commonPathRegistry.size;
		usage['cache.worktreesByCommonPath.entries.count'] = this._worktreesByCommonPath.size;
		usage['cache.statusGenerations.entries.count'] = this._statusGenerations.size;
		usage['cache.closeGenerations.entries.count'] = this._closeGenerations.size;
		usage['cache.gkConfigSnapshots.entries.count'] = this._gkConfigSnapshots.size;
		usage['cache.mergeTargetsEvictedOnCheckout.entries.count'] = this._mergeTargetsEvictedOnCheckout.size;
		usage['cache.currentBranchDroppedAt.entries.count'] = this._droppedAt.currentBranchReference.byPath.size;
		usage['cache.currentUserDroppedAt.entries.count'] = this._droppedAt.currentUser.byPath.size;
		usage['cache.defaultBranchNameDroppedAt.entries.count'] = this._droppedAt.defaultBranchName.byPath.size;
		usage['cache.seededWorktrees.entries.count'] = this._seededWorktrees.size;
		usage['cache.sharedEvictions.entries.count'] = this._sharedEvictions.size;
		usage['cache.basesOwedOnCheckout.entries.count'] = this._basesOwedOnCheckout.size;
		if (this._readValidatorUsage != null) {
			Object.assign(usage, this._readValidatorUsage());
		}
		return usage;
	}

	get aheadOfBaseConfigKey(): PromiseMap<RepoPath, string | undefined> {
		return (this._caches.aheadOfBaseConfigKey ??= new PromiseMap<RepoPath, string | undefined>());
	}

	get aheadOfBaseConfigListing(): PromiseMap<RepoPath, string | undefined> {
		return (this._caches.aheadOfBaseConfigListing ??= new PromiseMap<RepoPath, string | undefined>());
	}

	get bestRemotes(): PromiseMap<RepoPath, GitRemote<RemoteProvider>[]> {
		return (this._caches.bestRemotes ??= new PromiseMap<RepoPath, GitRemote<RemoteProvider>[]>());
	}

	get blame(): RepoPromiseCacheMap<string, ProgressiveGitBlame | undefined> {
		return (this._caches.blame ??= new RepoPromiseCacheMap<string, ProgressiveGitBlame | undefined>({
			createTTL: 1000 * 60 * 10, // 10 minutes
			capacity: 50,
		}));
	}

	get diff(): RepoPromiseCacheMap<string, ParsedGitDiffHunks | undefined> {
		return (this._caches.diff ??= new RepoPromiseCacheMap<string, ParsedGitDiffHunks | undefined>({
			createTTL: 1000 * 60 * 10, // 10 minutes
			capacity: 50,
		}));
	}

	get fileLog(): RepoPromiseCacheMap<string, GitLog | undefined> {
		return (this._caches.fileLog ??= new RepoPromiseCacheMap<string, GitLog | undefined>({
			createTTL: 1000 * 60 * 10, // 10 minutes
			capacity: 50,
		}));
	}

	private get mergeTargets(): RepoPromiseCacheMap<string, CachedMergeTarget> {
		return (this._caches.mergeTargets ??= new RepoPromiseCacheMap<string, CachedMergeTarget>());
	}

	private get baseBranchName(): RepoPromiseCacheMap<string, string | undefined> {
		return (this._caches.baseBranchName ??= new RepoPromiseCacheMap<string, string | undefined>());
	}

	get branch(): PromiseMap<RepoPath, GitBranch | undefined> {
		return (this._caches.branch ??= new PromiseMap<RepoPath, GitBranch | undefined>());
	}

	get branchMergedStatus(): RepoPromiseCacheMap<string, GitBranchMergedStatus> {
		return (this._caches.branchMergedStatus ??= new RepoPromiseCacheMap<string, GitBranchMergedStatus>({
			createTTL: 1000 * 60 * 30, // 30 minutes — content-keyed on tip shas, so this is just a backstop
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 100, // Limit to 100 branch-pairs per repo
		}));
	}

	private get branchMetadataMap(): PromiseMap<RepoPath, Map<string, BranchMetadata>> {
		return (this._caches.branchMetadataMap ??= new PromiseMap<RepoPath, Map<string, BranchMetadata>>());
	}

	private get branchOverviews(): RepoPromiseCacheMap<string, BranchContributionsOverview | undefined> {
		return (this._caches.branchOverviews ??= new RepoPromiseCacheMap<
			string,
			BranchContributionsOverview | undefined
		>(
			{ accessTTL: 1000 * 60 * 60 }, // 60 minutes
		));
	}

	get branches(): PromiseMap<RepoPath, PagedResult<GitBranch>> {
		return (this._caches.branches ??= new PromiseMap<RepoPath, PagedResult<GitBranch>>());
	}

	/**
	 * Internal cache for raw shared branch data (keyed by commonPath)
	 * Separate from branches cache because branches need to be mapped for each worktree
	 */
	private get sharedBranches(): PromiseMap<RepoPath, PagedResult<GitBranch>> {
		return (this._caches.sharedBranches ??= new PromiseMap<RepoPath, PagedResult<GitBranch>>());
	}

	private get configKeys(): RepoPromiseCacheMap<string, string | undefined> {
		return (this._caches.configKeys ??= new RepoPromiseCacheMap<string, string | undefined>({
			createTTL: 1000 * 30, // 30 seconds - ensures global config changes are picked up
		}));
	}

	private get configPatterns(): RepoPromiseCacheMap<string, Map<string, string>> {
		return (this._caches.configPatterns ??= new RepoPromiseCacheMap<string, Map<string, string>>({
			createTTL: 1000 * 30, // 30 seconds - ensures global config changes are picked up
		}));
	}

	private get gkConfigMap(): PromiseMap<RepoPath, Map<string, string>> {
		return (this._caches.gkConfigMap ??= new PromiseMap<RepoPath, Map<string, string>>());
	}

	get currentBranchReference(): PromiseCache<RepoPath, GitBranchReference | undefined> {
		return (this._caches.currentBranchReference ??= new PromiseCache<RepoPath, GitBranchReference | undefined>());
	}

	/**
	 * Seeds `worktreePath`'s current branch reference from a ref listing's `%(worktreepath)`, unless the reference was
	 * dropped after the listing started: the listing may predate the checkout that dropped it, so the seed would bring
	 * the old branch back until the next HEAD change. `record` must be the record of a listing {@link getRefs} returned
	 * that `reference` was read from; any other seeds nothing
	 */
	setCurrentBranchReferenceIfAbsent(
		worktreePath: string,
		reference: GitBranchReference | undefined,
		record: RefRecord,
	): void {
		const read = this._refsRead.get(record);
		if (read == null || this.isDroppedSince('currentBranchReference', worktreePath, read.at)) return;

		// Tracked even when the seed isn't taken: a reference a direct read cached goes as stale with a checkout there
		if (worktreePath !== read.commonPath && !this._commonPathRegistry.has(worktreePath)) {
			this.trackSeededWorktree(worktreePath, read.commonPath);
		}
		if (this.currentBranchReference.get(worktreePath) != null) return;

		this.currentBranchReference.set(worktreePath, Promise.resolve(reference));
	}

	private trackSeededWorktree(worktreePath: string, commonPath: string): void {
		const previous = this._seededWorktrees.get(worktreePath);
		if (previous === commonPath) return;

		if (previous != null) {
			this.untrackSeededWorktree(worktreePath);
		}

		this._seededWorktrees.set(worktreePath, commonPath);
		let paths = this._seededWorktreesByCommonPath.get(commonPath);
		if (paths == null) {
			paths = new Set();
			this._seededWorktreesByCommonPath.set(commonPath, paths);
		}
		paths.add(worktreePath);
	}

	private untrackSeededWorktree(worktreePath: string): void {
		const commonPath = this._seededWorktrees.get(worktreePath);
		if (commonPath == null) return;

		this._seededWorktrees.delete(worktreePath);
		const paths = this._seededWorktreesByCommonPath.get(commonPath);
		paths?.delete(worktreePath);
		if (paths?.size === 0) {
			this._seededWorktreesByCommonPath.delete(commonPath);
		}
	}

	/**
	 * Tracks exactly `reported` for `commonPath`. A path the listing no longer reports isn't tracked any more, so a
	 * HEAD change could no longer find it to drop its current branch: it goes with it
	 */
	private replaceSeededWorktrees(commonPath: string, reported: ReadonlySet<string>): void {
		for (const path of [...(this._seededWorktreesByCommonPath.get(commonPath) ?? [])]) {
			if (reported.has(path)) continue;

			this.untrackSeededWorktree(path);
			this.dropCurrentBranch(path);
			this._basesOwedOnCheckout.delete(path);
		}
		for (const path of reported) {
			this.trackSeededWorktree(path, commonPath);
		}
	}

	/**
	 * A `'worktreeHead'` report that doesn't say which linked worktree's HEAD moved, so each one but `repoPath` loses its
	 * current branch: those registered, and those its repository's ref listings seeded. Never the main checkout: its
	 * HEAD is the common `HEAD`, which is reported as `'head'`. With `unidentifiedOnly`, the report named a worktree that
	 * isn't registered, so a registered one with an admin id of its own keeps its current branch
	 */
	private dropLinkedCurrentBranches(repoPath: string, unidentifiedOnly: boolean = false): void {
		const commonPath = this.getCommonPath(repoPath);
		const paths = new Set(
			unidentifiedOnly
				? this.getWorktreePaths(commonPath).filter(p => !this._worktreeAdminIds.has(p))
				: this.getWorktreePaths(commonPath),
		);
		for (const path of this._seededWorktreesByCommonPath.get(commonPath) ?? []) {
			paths.add(path);
		}
		paths.delete(repoPath);
		paths.delete(commonPath);

		for (const path of paths) {
			this.oweBaseOnCheckout(path, commonPath);
			this.dropCurrentBranch(path);
		}
	}

	/**
	 * A `'worktreeHead'` report naming, by admin id, the linked worktrees whose HEAD moved: each registered one but
	 * `repoPath` is cleared as for its own `'head'` change, and an id no registered worktree has is an unregistered
	 * worktree's (see {@link dropLinkedCurrentBranches})
	 */
	private applyLinkedHeadsMoved(repoPath: string, ids: ReadonlySet<string>, inFlight: 'share' | 'evict'): void {
		const found = new Set<string>();
		for (const path of this.getWorktreePaths(this.getCommonPath(repoPath))) {
			const id = this._worktreeAdminIds.get(path);
			if (id == null || !ids.has(id)) continue;

			found.add(id);
			if (path === repoPath) continue;

			// The shared entries are for `repoPath`'s `'worktreeHead'` to clear
			this.applyLinkedWorktreeChanges(path, ['head'], inFlight);
		}

		if (found.size < ids.size) {
			this.dropLinkedCurrentBranches(repoPath, true);
		}
	}

	/**
	 * Clears what `changes` can have made stale in the linked worktree at `repoPath`'s own entries and status clock,
	 * leaving the shared (commonPath-keyed) ones alone, for a change that can't have moved what they hold. `inFlight` is
	 * as {@link applyRepositoryChanges}
	 */
	applyLinkedWorktreeChanges(
		repoPath: string,
		changes: Iterable<RepositoryChange>,
		inFlight: 'share' | 'evict',
	): void {
		const changesSet = new Set(changes);
		if (changesSet.has('head')) {
			// `worktreeOnly` leaves the repository's base branch names
			this.oweBaseOnCheckout(repoPath, this.getCommonPath(repoPath));
		}
		this.applyRepositoryChanges(repoPath, changesSet, inFlight, { worktreeOnly: true });
		if (!changesSet.has('head')) return;

		// Its entries in shared caches, which `worktreeOnly` leaves: its mapped list marks the branch it left current, and
		// its git results may have read the HEAD it left
		this._caches.branches?.delete(repoPath);
		this._caches.gitResults?.delete(repoPath);
	}

	/**
	 * Notes that `worktreePath`'s HEAD moved, with the branch the cached ref listing of `commonPath` placed there, unless
	 * a move not yet seen by a listing was noted already (see {@link _basesOwedOnCheckout})
	 */
	private oweBaseOnCheckout(worktreePath: string, commonPath: string): void {
		if (this._basesOwedOnCheckout.has(worktreePath)) return;

		let branch: string | undefined;
		for (const record of this._caches.refs?.getSettled(commonPath)?.value ?? []) {
			if (record.worktreePath && record.name.startsWith('refs/heads/')) {
				if (normalizePath(record.worktreePath) === worktreePath) {
					branch = record.name.substring(11);
					break;
				}
			}
		}
		this._basesOwedOnCheckout.set(worktreePath, branch);
	}

	/**
	 * Drops the cached base of each branch that `records`, a listing of `commonPath` started at drop stamp `at` (see
	 * {@link getDropStamp}), places in a worktree owing one, when it isn't the branch placed there before its HEAD moved.
	 * Only one branch per moved worktree is read again, where clearing every base would read one per worktree
	 */
	private dropBasesOwedOnCheckout(commonPath: string, records: readonly RefRecord[], at: number): void {
		if (!this._basesOwedOnCheckout.size) return;

		for (const record of records) {
			if (!record.worktreePath || !record.name.startsWith('refs/heads/')) continue;

			const path = normalizePath(record.worktreePath);
			if (!this._basesOwedOnCheckout.has(path)) continue;
			// A listing started before the move was seen may place the branch it left
			if (this.isDroppedSince('currentBranchReference', path, at)) continue;

			const branch = record.name.substring(11);
			if (this._basesOwedOnCheckout.get(path) !== branch) {
				this.deleteBaseBranchName(commonPath, branch);
			}
			this._basesOwedOnCheckout.delete(path);
		}
	}

	/**
	 * Whether `movedWorktrees` names no linked worktree but `repoPath`, whose own `'head'` reports its HEAD moving. An
	 * empty set names none known, which may be any
	 */
	private movedOnlyItself(repoPath: string, movedWorktrees: ReadonlySet<string> | undefined): boolean {
		if (!movedWorktrees?.size) return false;

		const id = this._worktreeAdminIds.get(repoPath);
		return [...movedWorktrees].every(m => m === id);
	}

	/**
	 * Drops what says which branch is checked out in which worktree, for every worktree of `repoPath`'s repository: the
	 * ref listing, the shared branch list built from it, and each worktree's list mapped from that. Hard-deleted even
	 * when reads in flight would otherwise be shared, as one that listed the refs before the HEAD moved must not answer
	 * a read issued after it.
	 *
	 * A report stamped `observedAt` (see {@link applyRepositoryChanges}) skips it once all three were dropped together
	 * after that, with nothing read before left to serve or join: each holder rebuilt since was built from a ref listing
	 * started after the change was observed, so it already places the branches as the change left them.
	 */
	private evictBranchPlacement(repoPath: string, observedAt: number | undefined): void {
		if (observedAt != null) {
			const evictedAt = this._sharedEvictions.get(this.getCommonPath(repoPath))?.get('branchPlacement');
			if (evictedAt != null && evictedAt > observedAt) return;
		}

		const cleared = new Set<keyof SharedCaches>();
		for (const key of placementCacheKeys) {
			if (this._caches[key] == null) {
				cleared.add(key);
			} else {
				this.evictShared(key, repoPath, 'evict', cleared);
			}
		}
		this.recordSharedEvictions(repoPath, cleared);
	}

	/** Drops what a `'branch'` eviction of `worktreePath` drops of its current branch, and nothing shared */
	private dropCurrentBranch(worktreePath: string): void {
		this.onDropped(worktreePath, ['currentBranchReference']);
		this._caches.currentBranchReference?.delete(worktreePath);
		this._caches.branch?.delete(worktreePath);
		this._caches.branches?.delete(worktreePath);
		this._caches.pausedOperationStatus?.delete(worktreePath);
	}

	/**
	 * A stamp to take before a read, to later ask {@link isDroppedSince} whether the read's entry was dropped mid-flight.
	 * With `key` and `repoPath`, the stamp of that entry's last drop, which only a drop of it advances, so it can key a
	 * read that calls with no drop between them share
	 */
	getDropStamp(key?: DropStampedCacheKey, repoPath?: string): number {
		if (key == null || repoPath == null) return this._drops;

		const droppedAt = this._droppedAt[key];
		return Math.max(droppedAt.all, droppedAt.byPath.get(this.getDropStampedPath(key, repoPath)) ?? 0);
	}

	/** Whether `key`'s entry for `repoPath` was dropped after `stamp` was taken by {@link getDropStamp} */
	isDroppedSince(key: DropStampedCacheKey, repoPath: string, stamp: number): boolean {
		const droppedAt = this._droppedAt[key];
		return stamp < droppedAt.all || stamp < (droppedAt.byPath.get(this.getDropStampedPath(key, repoPath)) ?? 0);
	}

	/** The path `key`'s drops for `repoPath` are stamped by: its common path for a shared cache */
	private getDropStampedPath(key: DropStampedCacheKey, repoPath: string): string {
		return isSharedCacheKey(key) ? this.getCommonPath(repoPath) : repoPath;
	}

	/** Stamps a drop of `keys`' entries for `repoPath`, or for every path when `undefined` */
	private onDropped(repoPath: string | undefined, keys: readonly DropStampedCacheKey[] = dropStampedCacheKeys): void {
		if (!keys.length) return;

		this._drops++;
		for (const key of keys) {
			const droppedAt = this._droppedAt[key];
			if (repoPath == null) {
				droppedAt.all = this._drops;
				droppedAt.byPath.clear();
				continue;
			}

			// Re-inserted so the map stays ordered oldest drop first
			const path = this.getDropStampedPath(key, repoPath);
			droppedAt.byPath.delete(path);
			droppedAt.byPath.set(path, this._drops);
			if (droppedAt.byPath.size > dropsTracked) {
				const [oldestPath, oldestAt] = droppedAt.byPath.entries().next().value!;
				droppedAt.byPath.delete(oldestPath);
				droppedAt.all = Math.max(droppedAt.all, oldestAt);
			}
		}
	}

	get conflictDetection(): RepoPromiseCacheMap<ConflictDetectionCacheKey, ConflictDetectionResult> {
		return (this._caches.conflictDetection ??= new RepoPromiseCacheMap<
			ConflictDetectionCacheKey,
			ConflictDetectionResult
		>({
			createTTL: 1000 * 30, // 30 seconds
		}));
	}

	get contributors(): RepoPromiseCacheMap<string, GitContributorsResult> {
		return (this._caches.contributors ??= new RepoPromiseCacheMap<string, GitContributorsResult>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
		}));
	}

	get contributorsLite(): RepoPromiseCacheMap<string, GitContributor[]> {
		return (this._caches.contributorsLite ??= new RepoPromiseCacheMap<string, GitContributor[]>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
		}));
	}

	get contributorsStats(): RepoPromiseCacheMap<string, GitContributorsStats | undefined> {
		return (this._caches.contributorsStats ??= new RepoPromiseCacheMap<string, GitContributorsStats | undefined>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
		}));
	}

	get currentUser(): Map<RepoPath, GitUser | null> {
		return (this._caches.currentUser ??= new Map<RepoPath, GitUser | null>());
	}

	get defaultBranchName(): RepoPromiseCacheMap<string, string | undefined> {
		return (this._caches.defaultBranchName ??= new RepoPromiseCacheMap<string, string | undefined>());
	}

	get emptyTreeSha(): PromiseMap<RepoPath, string> {
		return (this._caches.emptyTreeSha ??= new PromiseMap<RepoPath, string>());
	}

	get gitDir(): Map<RepoPath, GitDir> {
		return (this._caches.gitDir ??= new Map<RepoPath, GitDir>());
	}

	get gitIgnore(): Map<RepoPath, GitIgnoreFilter> {
		return (this._caches.gitIgnore ??= new Map<RepoPath, GitIgnoreFilter>());
	}

	get gitResults(): RepoPromiseCacheMap<RepoPath, GitResult> {
		// Many of its runs are keyed by ref names (a merge base of two branches, `rev-parse --verify <ref>`)
		return (this._caches.gitResults ??= this.createValidatedRepoPromiseCacheMap<RepoPath, GitResult>({
			capacity: 200,
		}));
	}

	get ignoreConfigListing(): PromiseMap<RepoPath, string | undefined> {
		return (this._caches.ignoreConfigListing ??= new PromiseMap<RepoPath, string | undefined>());
	}

	get initialCommitSha(): PromiseMap<RepoPath, string | undefined> {
		return (this._caches.initialCommitSha ??= new PromiseMap<RepoPath, string | undefined>());
	}

	get lastFetched(): PromiseCache<RepoPath, number | undefined> {
		return (this._caches.lastFetched ??= new PromiseCache<RepoPath, number | undefined>({
			createTTL: 1000 * 30, // 30 seconds
		}));
	}

	get leftRightCommitCount(): RepoPromiseCacheMap<string, LeftRightCommitCountResult | undefined> {
		return (this._caches.leftRightCommitCount ??= new RepoPromiseCacheMap<
			string,
			LeftRightCommitCountResult | undefined
		>({
			createTTL: 1000 * 60 * 5, // 5 minutes max age — invalidated sooner on branch/remote changes
			capacity: 50, // Limit to 50 ref-pairs per repo
		}));
	}

	get commit(): RepoPromiseCacheMap<string, GitCommit | undefined> {
		return (this._caches.commit ??= new RepoPromiseCacheMap<string, GitCommit | undefined>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 100, // Limit to 100 commits per repo
		}));
	}

	get commitCount(): RepoPromiseCacheMap<string, number | undefined> {
		return (this._caches.commitCount ??= this.createValidatedRepoPromiseCacheMap<string, number | undefined>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 50,
		}));
	}

	get mergeBase(): RepoPromiseCacheMap<string, string | undefined> {
		return (this._caches.mergeBase ??= new RepoPromiseCacheMap<string, string | undefined>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 50,
		}));
	}

	/**
	 * Patch IDs keyed by full commit sha (plus `paths` and `verbatim`). A commit's content is immutable, so no
	 * ref or worktree event can make an entry stale and nothing clears it short of a full cache reset. A cached
	 * `undefined` is a real answer (a merge commit, or a change that is empty after `paths`). Kept per worktree,
	 * not per repository, since an ID depends on the attributes of the checkout it was read from. Sized above a range
	 * read of a couple thousand commits, so one read doesn't evict its own ids before the next.
	 */
	get patchIds(): RepoPromiseCacheMap<string, string | undefined> {
		return (this._caches.patchIds ??= new RepoPromiseCacheMap<string, string | undefined>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 5000,
		}));
	}

	get logShas(): RepoPromiseCacheMap<string, string[]> {
		return (this._caches.logShas ??= new RepoPromiseCacheMap<string, string[]>({
			createTTL: 1000 * 60 * 5, // 5 minutes max age
			accessTTL: 1000 * 30, // 30 seconds if not accessed
			capacity: 5, // Limit to 5 different ranges per repo
		}));
	}

	get pausedOperationStatus(): PromiseMap<RepoPath, GitPausedOperationStatus | undefined> {
		return (this._caches.pausedOperationStatus ??= new PromiseMap<
			RepoPath,
			GitPausedOperationStatus | undefined
		>());
	}

	get resolvedRevisions(): RepoPromiseCacheMap<string, ResolvedRevision> {
		return (this._caches.resolvedRevisions ??= new RepoPromiseCacheMap<string, ResolvedRevision>({
			capacity: 100,
		}));
	}

	get refs(): PromiseMap<RepoPath, RefRecord[]> {
		return (this._caches.refs ??= new PromiseMap<RepoPath, RefRecord[]>());
	}

	get refTips(): PromiseMap<RepoPath, GitRefTip[]> {
		return (this._caches.refTips ??= new PromiseMap<RepoPath, GitRefTip[]>());
	}

	get reachability(): RepoPromiseCacheMap<string, GitCommitReachability | undefined> {
		return (this._caches.reachability ??= this.createValidatedRepoPromiseCacheMap<
			string,
			GitCommitReachability | undefined
		>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
			capacity: 25, // Limit to 25 commits per repo
		}));
	}

	get remotes(): PromiseMap<RepoPath, GitRemote[]> {
		return (this._caches.remotes ??= new PromiseMap<RepoPath, GitRemote[]>());
	}

	get stashes(): RepoPromiseCacheMap<string, GitStash> {
		return (this._caches.stashes ??= new RepoPromiseCacheMap<string, GitStash>({
			accessTTL: 1000 * 60 * 60, // 60 minutes
		}));
	}

	get tags(): PromiseMap<RepoPath, PagedResult<GitTag>> {
		return (this._caches.tags ??= new PromiseMap<RepoPath, PagedResult<GitTag>>());
	}

	get fileExistence(): RepoPromiseCacheMap<string, boolean> {
		return (this._caches.fileExistence ??= new RepoPromiseCacheMap<string, boolean>({
			createTTL: 1000 * 10, // 10 seconds
			capacity: 100,
			expireOnError: true,
		}));
	}

	// Key: repoPath (not the ignoreRevsFile path) so that per-repo cache resets (clearCaches with repoPath)
	// correctly evict the entry. The actual file path is used inside the factory closure in blame.ts.
	get ignoreRevsFile(): PromiseCache<string, boolean> {
		return (this._caches.ignoreRevsFile ??= new PromiseCache<string, boolean>({
			accessTTL: 1000 * 60 * 60 * 2, // 2 hours
			expireOnError: true,
		}));
	}

	/**
	 * Keyed by a checkout's parent folder, not a repository path: whether a repository above it could track checkouts
	 * there as submodules. Short-lived, so a checkout resolved within a few seconds of a sibling reuses its walk, and one
	 * resolved later walks again. It only bounds how old a reused answer can be: `gitDir` keeps each checkout's answer
	 * until it is unregistered. Cleared whole wherever `gitDir` is, since a per-path clear can't find its keys.
	 */
	get superprojects(): PromiseCache<string, boolean> {
		return (this._caches.superprojects ??= new PromiseCache<string, boolean>({
			createTTL: 1000 * 5, // 5 seconds
			capacity: 64,
		}));
	}

	get trackedPaths(): RepoPromiseCacheMap<string, [string, string] | false> {
		return (this._caches.trackedPaths ??= new RepoPromiseCacheMap<string, [string, string] | false>({
			createTTL: 1000 * 60, // 60 seconds
			accessTTL: 1000 * 30, // 30 seconds idle
			capacity: 200,
		}));
	}

	get worktrees(): PromiseMap<RepoPath, GitWorktree[]> {
		return (this._caches.worktrees ??= new PromiseMap<RepoPath, GitWorktree[]>());
	}

	@debug({ onlyExit: true })
	clearCaches(repoPath: string | undefined, ...types: CachedGitTypes[]): void {
		this.clearCachesCore('share', repoPath, types);
	}

	/**
	 * Hard-evicts the same cache keys {@link clearCaches} would clear for `repoPath`, but a shared
	 * (commonPath-keyed) entry that is still in flight is deleted outright instead of soft-invalidated —
	 * a caller after this call never joins a read that started before it. Use for a forced read/write
	 * that must not be answered from pre-change work; `clearCaches` remains the right call whenever
	 * letting an in-flight read complete and share its answer with new callers is fine.
	 */
	evictCaches(repoPath: string, ...types: CachedGitTypes[]): void {
		this.clearCachesCore('evict', repoPath, types);
	}

	/**
	 * `worktreeOnly` leaves the shared (commonPath-keyed) entries alone, and `observedAt` skips those an eviction after
	 * it already dropped (see {@link applyRepositoryChanges})
	 */
	private clearCachesCore(
		inFlight: 'share' | 'evict',
		repoPath: string | undefined,
		types: readonly CachedGitTypes[],
		worktreeOnly: boolean = false,
		observedAt?: number,
	): void {
		const keysToClear = new Set<keyof AllCaches>();

		if (!types.length) {
			for (const key of Object.keys(this._caches)) {
				keysToClear.add(key as keyof AllCaches);
			}

			invalidateMemoized('providers');
			this.incrementStatusGenerations(repoPath);
			if (!worktreeOnly) {
				this.evictMergeTargetsOnCheckout(repoPath);
			}
		} else {
			if (types.includes('blame')) {
				keysToClear.add('blame');
			}
			if (types.includes('diff')) {
				keysToClear.add('diff');
			}
			if (types.includes('fileLog')) {
				keysToClear.add('fileLog');
			}

			// Branch caches affected by HEAD/heads changes. `branchMergedStatus` is deliberately NOT
			// cleared here — it's content-keyed on the involved tip shas, so tip movement already
			// self-invalidates (a new key); evicting it here would only discard still-valid answers.
			if (types.includes('branch') || types.includes('branches')) {
				keysToClear.add('branch');
				keysToClear.add('branchOverviews');
				// `commit`/`commitCount` are keyed by symbolic ref or SHA — symbolic-ref entries
				// can drift when branches move; cascade-clear conservatively.
				keysToClear.add('commit');
				keysToClear.add('commitCount');
				keysToClear.add('conflictDetection');
				keysToClear.add('currentBranchReference');
				keysToClear.add('leftRightCommitCount');
				// `mergeBase` keyed by ref-pairs — symbolic refs can move; cascade-clear.
				keysToClear.add('mergeBase');
				keysToClear.add('pausedOperationStatus');
				keysToClear.add('reachability');
				keysToClear.add('resolvedRevisions');
			}

			// Shared branch caches (branch list, metadata). `baseBranchName` is deliberately NOT cleared
			// here — a branch's base is set at creation and only changes when its stored key changes
			// (`gkConfig`/`config` below) or the branch itself is created/renamed/deleted. Every op that
			// does one of those calls `deleteBaseBranchName` and moves or drops the branch's persisted
			// `branch.<ref>.gk-*` keys: `createBranch`/`deleteLocalBranch`/`renameBranch`, plus the two
			// paths that create a branch as a side effect (`checkout -b`, `worktree add -b`). Tip movement
			// can't change a base, so clearing on every commit only forced a `git reflog` re-derivation.
			if (types.includes('branch')) {
				// A checkout can change includeIf.onbranch without writing any config file.
				keysToClear.add('aheadOfBaseConfigKey');
				keysToClear.add('aheadOfBaseConfigListing');
				keysToClear.add('ignoreConfigListing');
				// `'branch'` comes from a HEAD change — a checkout — which appends `checkout: moving from X
				// to Y` to the reflog, exactly the entry `getBaseBranchName` greps for when nothing is
				// stored. A base derived as "none" BEFORE that entry existed is cached with no TTL, so
				// without this it stays "none" for the session even though the answer now exists.
				//
				// Deliberately not under `'branches'`: a tip move can't change a branch's base, so re-deriving
				// on every commit would be pure cost. Checkouts are user-driven and rare by comparison.
				keysToClear.add('baseBranchName');
			}

			// Only the merge targets that found no checkout entry in HEAD's reflog: every other one is confirmed against
			// what it read when next asked. A checkout in a worktree this one doesn't watch arrives as `'worktreeHead'`,
			// which maps to the `'worktrees'` cache type
			if (!worktreeOnly && (types.includes('branch') || types.includes('worktrees'))) {
				this.evictMergeTargetsOnCheckout(repoPath);
			}

			if (types.includes('branches')) {
				keysToClear.add('branchMetadataMap');
				keysToClear.add('branches');
				keysToClear.add('sharedBranches');
				keysToClear.add('defaultBranchName');
				keysToClear.add('initialCommitSha');
				keysToClear.add('logShas');
				keysToClear.add('refs');
				keysToClear.add('refTips');
				// No change type clears `emptyTreeSha`: a repository's object format never changes. A full reset
				// (no types) still clears it, along with everything else
			}

			if (types.includes('config')) {
				keysToClear.add('aheadOfBaseConfigKey');
				keysToClear.add('aheadOfBaseConfigListing');
				keysToClear.add('ignoreConfigListing');
				// `getBaseBranchName` falls back to `branch.<ref>.vscode-merge-base` (written by VS Code's
				// built-in Git), which lives in `.git/config` — so a config change is the only signal that
				// source changed. Cheap: config events are rare.
				keysToClear.add('baseBranchName');
				keysToClear.add('configKeys');
				keysToClear.add('configPatterns');
				keysToClear.add('currentBranchReference');
				keysToClear.add('currentUser');
				// `gitDir` is immutable repo topology (toplevel/git-dir/common-dir/superproject) — a
				// `.git/config` content change never relocates it, and it's owned by the repo lifecycle
				// (registerRepoPath/unregisterRepoPath). Clearing it here forced a redundant `git rev-parse`
				// re-spawn (gitDir is read by getGkConfigPath→getGitDir on every gk op), so leave it warm.
			}

			if (types.includes('contributors')) {
				keysToClear.add('branchOverviews');
				keysToClear.add('contributors');
				keysToClear.add('contributorsLite');
				keysToClear.add('contributorsStats');
			}

			if (types.includes('gitignore')) {
				keysToClear.add('gitIgnore');
			}

			if (types.includes('gkConfig')) {
				keysToClear.add('gkConfigMap');
				// Derived from `branch.<ref>.gk-merge-base`/`vscode-merge-base`; clear so external
				// gkConfig mutations don't leave stale base-branch resolutions cached.
				keysToClear.add('baseBranchName');
				// Cached overviews are keyed by `${ref}|${mergeTarget}`; bulk gkConfig changes can
				// affect any of the merge-target sources (stored, base, default), so clear all.
				keysToClear.add('branchOverviews');
			}

			if (types.includes('lastFetched')) {
				keysToClear.add('lastFetched');
			}

			if (types.includes('providers')) {
				keysToClear.add('remotes');
				keysToClear.add('bestRemotes');
				invalidateMemoized('providers');
			}

			if (types.includes('remotes')) {
				keysToClear.add('remotes');
				keysToClear.add('bestRemotes');
				keysToClear.add('defaultBranchName');
			}

			if (types.includes('stashes')) {
				keysToClear.add('stashes');
			}
			if (types.includes('status')) {
				keysToClear.add('pausedOperationStatus');
				// A caller asserting "status changed" (the post-op hooks in `operations.ts`, a user-initiated
				// refresh) has to advance the clock too — otherwise a `git status` still in flight from before
				// the operation can satisfy the read that follows it.
				this.incrementStatusGenerations(repoPath);
			}
			if (types.includes('tags')) {
				keysToClear.add('tags');
				keysToClear.add('refs');
				keysToClear.add('refTips');
				// `commit`/`commitCount` can be keyed by a tag name (e.g. the tag node's load-more count),
				// which re-points on a force-moved or deleted-and-recreated tag — same drift the
				// `branch`/`branches` cascade above clears for.
				keysToClear.add('commit');
				keysToClear.add('commitCount');
				// Same drift for a tag-named rev, and a `getLogShas` excluding tags lists different commits once a tag moves
				keysToClear.add('logShas');
				// Keyed by the revision as given, so a tag name resolves to wherever the tag pointed when first read
				keysToClear.add('resolvedRevisions');
				// Keyed by ref names too, so a count or fork point taken against a tag-named base would outlive its move
				keysToClear.add('leftRightCommitCount');
				keysToClear.add('mergeBase');
				keysToClear.add('pausedOperationStatus');
				// Lists the tags a commit is reachable from, which a tag created or deleted changes
				keysToClear.add('reachability');
			}

			if (types.includes('tracking')) {
				keysToClear.add('fileExistence');
				keysToClear.add('trackedPaths');
			}

			if (types.includes('worktrees') || types.includes('worktreeList')) {
				keysToClear.add('worktrees');
			}

			if (types.some(t => !typesKeepingGitResults.has(t))) {
				keysToClear.add('gitResults');
			}
		}

		this.onDropped(
			repoPath,
			// `worktreeOnly` leaves the shared entries in place
			dropStampedCacheKeys.filter(k => keysToClear.has(k) && !(worktreeOnly && isSharedCacheKey(k))),
		);

		if (repoPath == null) {
			this._sharedEvictions.clear();
		}

		const cleared = new Set<keyof SharedCaches>();
		for (const key of keysToClear) {
			const cache = this._caches[key];
			if (cache == null) {
				// Nothing read to serve or join
				if (repoPath != null && !worktreeOnly && isSharedCacheKey(key)) {
					cleared.add(key);
				}
				continue;
			}

			if (repoPath == null || key === 'superprojects') {
				cache.clear();
			} else if (key === 'aheadOfBaseConfigKey' && !worktreeOnly && (!types.length || types.includes('config'))) {
				// Config reports don't distinguish a common config write from a checkout-specific one.
				this.evictShared(key, repoPath, 'evict');
			} else if (isSharedCacheKey(key)) {
				if (!worktreeOnly && (observedAt == null || !this.isSharedEvictedSince(key, repoPath, observedAt))) {
					// A fresh config fingerprint must never be paired with a pre-change base command, nor taken from a
					// listing read before the change
					const hardEvict =
						key === 'aheadOfBaseConfigListing' ||
						key === 'ignoreConfigListing' ||
						(key === 'gitResults' && (types.includes('config') || types.includes('branch')));
					this.evictShared(key, repoPath, hardEvict ? 'evict' : inFlight, cleared);
				}
			} else {
				cache.delete(repoPath);
			}
		}
		if (repoPath != null && cleared.size) {
			this.recordSharedEvictions(repoPath, cleared);
		}

		// The checkout's own mapped list marks its old branch current. Not through `keysToClear`: `branches` is shared,
		// so the loop would drop every sibling's list and the shared one too. Deleted even when sharing reads in flight:
		// a read issued after this must not join a mapper that read the old current branch, and `delete` leaves that
		// mapper's existing waiters alone
		if (types.includes('branch') && !types.includes('branches')) {
			if (repoPath == null) {
				this._caches.branches?.clear();
			} else {
				this._caches.branches?.delete(repoPath);
			}
		}
	}

	/**
	 * Evicts a single shared (commonPath-keyed) cache entry for `repoPath` and its sibling worktrees.
	 * When `inFlight` is `'share'` (the default), prefers `invalidate` where supported so in-flight work
	 * is shared across new callers and self-evicts on settle rather than spawning a duplicate factory.
	 * `invalidate` does the right thing per-entry: entries with a `CacheController` (created via
	 * `getOrCreate`) are marked invalidated; entries without one (created via plain `.set()`, e.g.
	 * per-worktree mapper results) are hard-deleted. Caches that don't support `invalidate` fall back to
	 * `delete`.
	 *
	 * When `inFlight` is `'evict'`, always hard-deletes regardless of `invalidate` support — a new caller
	 * must never join a read that started before this eviction (see {@link evictCaches}).
	 *
	 * A shared `key` left with nothing read before to serve or join is added to `cleared`, for the caller to record
	 * with the rest of its eviction; without `cleared`, it is recorded alone (see {@link recordSharedEvictions}).
	 */
	private evictShared(
		key: keyof AllCaches,
		repoPath: string,
		inFlight: 'share' | 'evict' = 'share',
		cleared?: Set<keyof SharedCaches>,
	): void {
		const cache = this._caches[key];
		if (cache == null) return;

		const commonPath = this.getCommonPath(repoPath);
		const paths = [commonPath, ...this.getWorktreePaths(commonPath).filter(p => p !== commonPath)];
		const invalidate =
			inFlight === 'share' ? (cache as { invalidate?: (k: string) => void }).invalidate : undefined;
		if (typeof invalidate === 'function') {
			for (const path of paths) {
				invalidate.call(cache, path);
			}
		} else {
			for (const path of paths) {
				cache.delete(path);
			}
		}

		if (!isSharedCacheKey(key)) return;

		// A soft invalidate leaves only a read in flight, which a new caller still joins
		if (typeof invalidate === 'function') {
			const has = (cache as { has?: (k: string) => boolean }).has;
			if (typeof has !== 'function' || paths.some(p => has.call(cache, p))) return;
		}

		if (cleared != null) {
			cleared.add(key);
		} else {
			this.recordSharedEvictions(repoPath, new Set([key]));
		}
	}

	/**
	 * Records that the shared caches in `cleared` were just evicted whole for `repoPath`'s repository, leaving nothing
	 * read before to serve or join: each read from git alone, and each built from others only when all of them are
	 * recorded here too (see {@link sharedCacheSources}). With every one of {@link placementCacheKeys} among them, also
	 * records where each branch is checked out as evicted (see {@link evictBranchPlacement})
	 */
	private recordSharedEvictions(repoPath: string, cleared: ReadonlySet<keyof SharedCaches>): void {
		const recorded = new Set<keyof AllCaches>();
		let added = true;
		while (added) {
			added = false;
			for (const key of cleared) {
				if (recorded.has(key)) continue;

				const sources = sharedCacheSources[key];
				if (sources == null || !sources.every(s => recorded.has(s))) continue;

				recorded.add(key);
				added = true;
			}
		}
		const placement = placementCacheKeys.every(k => cleared.has(k));
		if (!recorded.size && !placement) return;

		const commonPath = this.getCommonPath(repoPath);
		const evictions =
			this._sharedEvictions.get(commonPath) ?? new Map<keyof SharedCaches | 'branchPlacement', number>();
		// Re-inserted so the map stays ordered oldest first
		this._sharedEvictions.delete(commonPath);
		this._sharedEvictions.set(commonPath, evictions);
		if (this._sharedEvictions.size > sharedEvictionsTracked) {
			this._sharedEvictions.delete(this._sharedEvictions.keys().next().value!);
		}

		const at = nextChangeOrdinal();
		for (const key of recorded) {
			if (isSharedCacheKey(key)) {
				evictions.set(key, at);
			}
		}
		if (placement) {
			evictions.set('branchPlacement', at);
		}
	}

	/**
	 * Whether `key`, and every cache it is built from, was evicted whole for `repoPath`'s repository after `observedAt`,
	 * with nothing read before left to serve or join: all they hold since was read after a change observed then
	 */
	private isSharedEvictedSince(key: keyof AllCaches, repoPath: string, observedAt: number): boolean {
		const evictions = this._sharedEvictions.get(this.getCommonPath(repoPath));
		if (evictions == null) return false;

		const isEvictedSince = (k: keyof AllCaches): boolean => {
			if (!isSharedCacheKey(k)) return false;

			const sources = sharedCacheSources[k];
			const at = evictions.get(k);
			return sources != null && at != null && at > observedAt && sources.every(isEvictedSince);
		};
		return isEvictedSince(key);
	}

	/**
	 * Monotonic per-worktree counter, advanced whenever anything that can change `git status` output is
	 * observed. `git status` and its siblings are point-in-time reads of mutable state, so deduplicating them
	 * on repoPath alone is unsound — a run that started before a commit would satisfy a caller that arrived
	 * after it. Callers stamp their in-flight run with the generation it started in and refuse older joins.
	 * Kept per exact worktree path (never spread to the common path) and advanced on `unregisterRepoPath` so a
	 * read in flight from a prior registration can't be joined after a reopen.
	 *
	 * Note: a run that never settles wedges only its own generation's callers (a newer generation gets a fresh
	 * key). `git.run` recovers via its per-command timeout (default 60s); a hung `git.stream` is caught by the
	 * status provider's `raceWithTimeout` backstop (scaled to `advanced.git.timeout`; see
	 * `dedupeByStatusGeneration`), which rejects a wedged read so waiters unblock and a later caller retries.
	 */
	getStatusGeneration(repoPath: string): number {
		return this._statusGenerations.get(repoPath) ?? 0;
	}

	/** Advances the status clock — see {@link getStatusGeneration}. */
	incrementStatusGeneration(repoPath: string): void {
		this._statusGenerations.set(repoPath, this.getStatusGeneration(repoPath) + 1);
	}

	/**
	 * Working-tree changes ride their own channel (`Repository.onDidChangeWorkingTree`), not
	 * `onRepositoryChanged` — an external `git restore <file>` may touch no `.git` path we classify — so
	 * they have to advance the status clock separately or a discard would never invalidate an in-flight read.
	 */
	onWorkingTreeChanged(repoPath: string): void {
		this.incrementStatusGeneration(repoPath);
	}

	/** Advances the status clock for one worktree, or for every known worktree when `repoPath` is undefined. */
	private incrementStatusGenerations(repoPath: string | undefined): void {
		if (repoPath != null) {
			this.incrementStatusGeneration(repoPath);
			return;
		}

		// Union of registered repos and any path that already carries a generation — a secondary-worktree
		// path incremented via its own watcher may never have been registered, but still has in-flight reads to fence.
		const paths = new Set([...this._commonPathRegistry.keys(), ...this._statusGenerations.keys()]);
		for (const path of paths) {
			this.incrementStatusGeneration(path);
		}
	}

	getCommonPath(repoPath: string): string {
		return this._commonPathRegistry.get(repoPath) ?? repoPath;
	}

	getWorktreePaths(commonPath: string): string[] {
		const worktrees = this._worktreesByCommonPath.get(commonPath);
		return worktrees != null ? [...worktrees] : [];
	}

	isWorktree(repoPath: string): boolean {
		const commonPath = this._commonPathRegistry.get(repoPath);
		return commonPath != null && commonPath !== repoPath;
	}

	/** Whether `repoPath` is currently registered (via {@link registerRepoPath}, not yet unregistered). */
	isRegistered(repoPath: string): boolean {
		return this._commonPathRegistry.has(repoPath);
	}

	/**
	 * The admin id (the `<id>` of `.git/worktrees/<id>`) of the registered linked worktree at `repoPath`; `undefined`
	 * for the main checkout, or a path not registered
	 */
	getLinkedWorktreeId(repoPath: string): string | undefined {
		return this._worktreeAdminIds.get(repoPath);
	}

	/**
	 * Monotonic per-path counter advanced whenever `repoPath` is unregistered (repo closed, worktree
	 * removed) or the cache is {@link reset}. Lets an async post-read step — e.g. the gk-config reconcile —
	 * detect that its target was closed (and possibly reopened) mid-flight and bail. Unlike an `isRegistered`
	 * check it doesn't require the caller to have registered in the first place, so it stays correct for
	 * consumers of this package that don't wire up the host's repo lifecycle.
	 */
	getCloseGeneration(repoPath: string): number {
		return (this._closeGenerations.get(repoPath) ?? 0) + this._resetGeneration;
	}

	/** Clears file-scoped caches (blame, diff, fileLog) for a specific path within a repo */
	clearForPath(repoPath: string, path: string, ...types: UriScopedCachedGitTypes[]): void {
		const prefix = `${normalizePath(path)}:`;
		if (!types.length || types.includes('blame')) {
			this._caches.blame?.deleteByKeyPrefix(repoPath, prefix);
		}
		if (!types.length || types.includes('diff')) {
			this._caches.diff?.deleteByKeyPrefix(repoPath, prefix);
		}
		if (!types.length || types.includes('fileLog')) {
			this._caches.fileLog?.deleteByKeyPrefix(repoPath, prefix);
		}
	}

	registerRepoPath(repoPath: Uri, gitDir: GitDir): void {
		const normalizedPath = getRepositoryOrWorktreePath(repoPath);
		const commonPath = gitDir.commonUri != null ? getCommonRepositoryPath(gitDir.commonUri) : normalizedPath;
		const previousCommonPath = this._commonPathRegistry.get(normalizedPath);
		if (previousCommonPath != null && previousCommonPath !== commonPath) {
			this.unregisterRepoPath(normalizedPath);
		}
		if (previousCommonPath !== commonPath) {
			// What was evicted whole didn't include this checkout's own entries
			this._sharedEvictions.delete(commonPath);
			this._sharedEvictions.delete(normalizedPath);
			this._caches.aheadOfBaseConfigKey?.delete(normalizedPath);
			if (normalizedPath === commonPath) {
				this._caches.aheadOfBaseConfigListing?.delete(commonPath);
				this._caches.ignoreConfigListing?.delete(commonPath);
			}
			this._caches.gitResults?.delete(normalizedPath);
		}
		if (previousCommonPath == null && normalizedPath !== commonPath) {
			this.evictReadsBeforeRegistration(normalizedPath);
		}
		this._commonPathRegistry.set(normalizedPath, commonPath);
		// Found as registered from here on
		this.untrackSeededWorktree(normalizedPath);
		const adminId =
			gitDir.commonUri != null && normalizedPath !== commonPath
				? getWorktreeAdminId(gitDir.uri.path, gitDir.commonUri.path)
				: undefined;
		if (adminId != null) {
			this._worktreeAdminIds.set(normalizedPath, adminId);
		} else {
			this._worktreeAdminIds.delete(normalizedPath);
		}

		let worktrees = this._worktreesByCommonPath.get(commonPath);
		if (worktrees == null) {
			worktrees = new Set();
			this._worktreesByCommonPath.set(commonPath, worktrees);
		}
		worktrees.add(normalizedPath);
	}

	/**
	 * A checkout read before it was registered was its own common path, so it holds its own copy of what its
	 * repository's checkouts share, and reads from here on go by the common path. Config stays: it is kept by checkout.
	 * Its gk config baseline and merge target tracking go too, or a read after it is unregistered would reconcile
	 * against a baseline from before it was registered.
	 */
	private evictReadsBeforeRegistration(repoPath: string): void {
		this._gkConfigSnapshots.delete(repoPath);
		this._mergeTargetsEvictedOnCheckout.delete(repoPath);

		for (const key of sharedCacheKeys) {
			if (key === 'configKeys' || key === 'configPatterns') continue;

			const cache = this._caches[key];
			if (cache == null) continue;

			const invalidate = (cache as { invalidate?: (k: string) => void }).invalidate;
			if (typeof invalidate === 'function') {
				invalidate.call(cache, repoPath);
			} else {
				cache.delete(repoPath);
			}
		}
	}

	/**
	 * Symmetric companion to `registerRepoPath`. Clears cache entries specific to `repoPath`
	 * and removes the path from the registry.
	 *
	 * Call this when a worktree is deleted or a repo is closed so stale registry entries
	 * and derived cache entries don't persist.
	 *
	 * Targeted — does NOT cascade to sibling worktrees sharing the same commonPath. Shared caches
	 * stay warm until the last worktree closes, except raw git results co-located with a closing main
	 * checkout: those must retire with its config fingerprint so reopening cannot attest an old command
	 * with new config. Detached promises keep their existing callers and abort wiring. Other entries
	 * use soft-invalidate where supported so any in-flight factory/mapper keeps its abort
	 * wiring intact — a caller whose signal aborts after unregister can still propagate
	 * cancellation into the underlying work rather than leaving it orphaned. Controller-backed
	 * entries self-evict on settle; plain `.set()`-based entries hard-delete immediately.
	 *
	 * The status clock advances even for an unregistered path so a fresh registration cannot join a
	 * status read that started before it.
	 */
	@debug({ onlyExit: true })
	unregisterRepoPath(repoPath: string): void {
		// Advance the status clock on close so a status read still in flight from this registration can't be
		// joined by a read issued after the path is reopened (which would otherwise reuse the same generation).
		this.incrementStatusGeneration(repoPath);
		// Advance the close clock so an async step that captured it before its read (see `getCloseGeneration`)
		// can tell its target went away mid-flight.
		this._closeGenerations.set(repoPath, (this._closeGenerations.get(repoPath) ?? 0) + 1);

		const commonPath = this._commonPathRegistry.get(repoPath) ?? repoPath;
		this._sharedEvictions.delete(commonPath);
		this._sharedEvictions.delete(repoPath);
		const worktrees = this._worktreesByCommonPath.get(commonPath);
		// After removing repoPath, would the commonPath have any worktrees left?
		const isLastWorktree = worktrees == null || worktrees.size <= 1;
		// A shared entry is dropped below only with the last worktree
		this.onDropped(
			repoPath,
			dropStampedCacheKeys.filter(k => isLastWorktree || !isSharedCacheKey(k)),
		);

		// Targeted per-repoPath cleanup: for per-worktree caches, clear this repoPath's
		// entries. For shared caches, clear this repoPath's mapper entry (if it's a worktree
		// distinct from commonPath); only evict the shared commonPath entry when this was the
		// last worktree — otherwise siblings still rely on the shared data.
		for (const key of Object.keys(this._caches) as (keyof AllCaches)[]) {
			const cache = this._caches[key];
			if (cache == null) continue;

			if (key === 'superprojects') {
				cache.clear();
				continue;
			}
			if (key === 'aheadOfBaseConfigKey' || key === 'gitResults') {
				cache.delete(repoPath);
				if (key === 'gitResults' && isLastWorktree && repoPath !== commonPath) {
					cache.delete(commonPath);
				}
				continue;
			}
			// The main checkout's own listing, so it retires with that checkout as its config key does
			if (key === 'aheadOfBaseConfigListing' || key === 'ignoreConfigListing') {
				if (repoPath === commonPath || isLastWorktree) {
					cache.delete(commonPath);
				}
				continue;
			}

			// Prefer `invalidate` so in-flight abort wiring survives until the factory settles;
			// fall back to `delete` for plain `Map`-typed caches that don't track promises.
			const invalidate = (cache as { invalidate?: (k: string) => void }).invalidate;
			const evict =
				typeof invalidate === 'function'
					? (k: string) => invalidate.call(cache, k)
					: (k: string) => cache.delete(k);

			if (sharedCacheKeys.has(key)) {
				if (repoPath !== commonPath) {
					evict(repoPath);
				}
				if (isLastWorktree) {
					evict(commonPath);
				}
			} else {
				evict(repoPath);
			}
		}

		// Shared, commonPath-keyed like `gkConfigMap` — only evict once no worktree still depends on it.
		if (isLastWorktree) {
			this._gkConfigSnapshots.delete(commonPath);
			this._mergeTargetsEvictedOnCheckout.delete(commonPath);
			// Dropped as well as forgotten: once kept untracked, a reopen's listing wouldn't seed it, so it couldn't be found
			for (const path of [...(this._seededWorktreesByCommonPath.get(commonPath) ?? [])]) {
				this.untrackSeededWorktree(path);
				this.dropCurrentBranch(path);
				this._basesOwedOnCheckout.delete(path);
			}
		}
		this.untrackSeededWorktree(repoPath);
		this._worktreeAdminIds.delete(repoPath);
		this._basesOwedOnCheckout.delete(repoPath);

		this._commonPathRegistry.delete(repoPath);

		if (worktrees != null) {
			worktrees.delete(repoPath);
			if (worktrees.size === 0) {
				this._worktreesByCommonPath.delete(commonPath);
			}
		}

		this._onDidUnregisterRepoPath.fire(repoPath);
	}

	@debug({ onlyExit: true })
	reset(): void {
		// Advancing rather than clearing is the point: an async step that captured a generation must see a mismatch
		// and bail, where a cleared map would hand it a fresh `0` that matches and let it repopulate what was just torn
		// down. Every path's clock, since a step may have captured one for a path never registered
		this._resetGeneration++;

		this._commonPathRegistry.clear();
		this._worktreesByCommonPath.clear();
		this._statusGenerations.clear();
		this._gkConfigSnapshots.clear();
		this._mergeTargetsEvictedOnCheckout.clear();
		this._seededWorktrees.clear();
		this._seededWorktreesByCommonPath.clear();
		this._worktreeAdminIds.clear();
		this._sharedEvictions.clear();
		this._basesOwedOnCheckout.clear();
		this._gkConfigReconciler = undefined;
		// Reads waiting on a registration go ahead; one settling after this finds nothing of its own to drop
		for (const registration of this._registrations.values()) {
			if (registration.timer != null) {
				clearTimeout(registration.timer);
				registration.timer = undefined;
			}
			registration.wait = undefined;
			registration.release();
		}
		this._registrations.clear();
		this._caches = createEmptyCaches();
		this.onDropped(undefined);

		this._onDidReset.fire(undefined);
	}

	/**
	 * Applies a watcher-observed change, sharing reads still in flight (see {@link applyRepositoryChanges}).
	 * `options.movedWorktrees` and `options.observedAt` are the event's `movedWorktrees` and `observedAt`.
	 */
	@debug({ onlyExit: true })
	onRepositoryChanged(
		repoPath: string,
		changes: Iterable<RepositoryChange>,
		options?: { movedWorktrees?: ReadonlySet<string>; observedAt?: number },
	): void {
		const changesSet = new Set(changes);
		if (changesSet.has('unknown') || changesSet.has('closed')) {
			this.unregisterRepoPath(repoPath);
			return;
		}

		this.applyRepositoryChanges(repoPath, changesSet, 'share', {
			movedWorktrees: options?.movedWorktrees,
			observedAt: options?.observedAt,
		});
	}

	/**
	 * Clears what `changes` can have made stale for `repoPath`, advances its status clock, and reconciles a
	 * `'gkConfig'` change, returning the cache types it cleared. `inFlight` is as {@link clearCaches}
	 * (`'share'`) vs {@link evictCaches} (`'evict'`). `'unknown'` and `'closed'` map to nothing here: the
	 * watcher unregisters the path on them, and an announced write resets everything instead.
	 *
	 * `options.worktreeOnly` clears only `repoPath`'s own entries and status clock, leaving the shared
	 * (commonPath-keyed) ones alone — for a sibling worktree once the change was applied to the worktree it ran in,
	 * which already cleared them for every worktree of the repository.
	 *
	 * `options.announced` says `changes` are core's announcement of its own write for `repoPath`, whose `'worktreeHead'`
	 * is that write's own: its rewrite of `repoPath`'s HEAD, which its `'head'` clears, or a worktree it added or
	 * removed. Other worktrees' watchers report it, so no other worktree loses its current branch for it.
	 *
	 * `options.movedWorktrees` names, by admin id (the `<id>` of `.git/worktrees/<id>`), the linked worktrees whose HEAD
	 * moved, which are all that a `'worktreeHead'` among `changes` reports: each registered one is cleared as for its
	 * own `'head'` change, and no other registered worktree with an admin id of its own is touched. Without it, or empty
	 * (no worktree known), any linked worktree's HEAD may have moved, so each one but `repoPath` loses its current branch.
	 *
	 * Unless `options.worktreeOnly`, a `'worktreeHead'`, announced or not, also drops which branch is checked out in which
	 * worktree for every worktree of the repository, unless `options.movedWorktrees` names no worktree but `repoPath`, or
	 * `options.observedAt` finds it already dropped since (see {@link evictBranchPlacement}).
	 *
	 * `options.observedAt` is the change ordinal (see `nextChangeOrdinal`) taken when the watcher observed the newest of
	 * `changes`. Each checkout of a repository reports a change to what they share, so the shared entries that an eviction
	 * after it already dropped whole, leaving nothing read before to serve or join, are kept: what they hold since was
	 * read after the change. Only those shared entries are kept; everything else is cleared as without it.
	 */
	@debug({ onlyExit: true })
	applyRepositoryChanges(
		repoPath: string,
		changes: Iterable<RepositoryChange>,
		inFlight: 'share' | 'evict',
		options?: {
			announced?: boolean;
			worktreeOnly?: boolean;
			movedWorktrees?: ReadonlySet<string>;
			observedAt?: number;
		},
	): CachedGitTypes[] {
		const worktreeOnly = options?.worktreeOnly ?? false;
		const changesSet = new Set(changes);

		const hasAny = (...c: RepositoryChange[]) => c.some(ch => changesSet.has(ch));

		// Advance the status clock (see {@link getStatusGeneration}) for changes that alter `git status` output but
		// aren't mapped to the `'status'` cache type below: files (index/head/heads), untracked set (ignores/config),
		// ahead/behind (remotes). Paused-op changes advance it too, but via `clearCaches('status')` (see below) —
		// listing them here as well would double-increment the clock for a single change.
		if (hasAny('index', 'head', 'heads', 'remotes', 'ignores', 'config')) {
			this.incrementStatusGeneration(repoPath);
		}

		const types = new Set<CachedGitTypes>();

		if (hasAny('head')) {
			types.add('branch');
		}

		// A detached HEAD that moved (a commit or reset without a branch) comes as `head` without `heads`, and changes
		// what this tree compares against and the HEAD the branch and worktree lists show
		if (hasAny('index', 'head', 'heads', 'pausedOp')) {
			types.add('blame');
			types.add('diff');
			types.add('fileLog');
		}

		if (hasAny('index')) {
			types.add('tracking');
		}

		if (hasAny('config')) {
			types.add('config');
			// A branch's upstream lives in its `.git/config` section, and the branch list (and each worktree's branch)
			// carries it; a config change confined to branches' sections comes without the `remotes` that clears them
			types.add('branches');
			types.add('worktrees');
		}

		if (hasAny('head', 'heads')) {
			types.add('branches');
			types.add('contributors');
			types.add('worktrees');
		}

		if (hasAny('remotes')) {
			types.add('branches');
			types.add('contributors');
			types.add('remotes');
			types.add('worktrees');
		}

		if (hasAny('ignores')) {
			types.add('gitignore');
		}

		if (hasAny('gkConfig') && !worktreeOnly) {
			// Handled separately (not folded into `types`/`clearCaches` below) — a gk write is usually a
			// bookkeeping timestamp that can't affect `baseBranchName`/`branchOverviews`, so this reconciles
			// down to only the keys that actually changed instead of coarsely clearing both on every write.
			this.handleGkConfigChanged(repoPath);
		}

		if (hasAny('lastFetched')) {
			types.add('lastFetched');
		}

		if (hasAny('remoteProviders')) {
			types.add('providers');
		}

		if (hasAny('cherryPick', 'merge', 'rebase', 'revert', 'pausedOp')) {
			types.add('branch');
			types.add('status');
		}

		if (hasAny('stash')) {
			types.add('stashes');
		}

		if (hasAny('tags')) {
			types.add('tags');
		}

		// A worktree's HEAD moving changes what git answers there, which any worktree's reads can ask about; an entry
		// added, removed, locked, unlocked or moved changes only the list
		if (hasAny('worktreeHead')) {
			types.add('worktrees');
			if (!worktreeOnly) {
				if (!options?.announced) {
					if (options?.movedWorktrees?.size) {
						this.applyLinkedHeadsMoved(repoPath, options.movedWorktrees, inFlight);
					} else {
						this.dropLinkedCurrentBranches(repoPath);
					}
				}
				if (!this.movedOnlyItself(repoPath, options?.movedWorktrees)) {
					this.evictBranchPlacement(repoPath, options?.observedAt);
				}
			}
		} else if (hasAny('worktrees')) {
			types.add('worktreeList');
		}

		if (types.size) {
			this.clearCachesCore(inFlight, repoPath, [...types], worktreeOnly, options?.observedAt);
		}
		return [...types];
	}

	/**
	 * Handles a watcher-observed `'gkConfig'` change. If a reconciler is registered (see {@link setGkConfigReconciler}),
	 * defers to it instead of coarsely clearing `baseBranchName`/`branchOverviews` — it evicts the cached bulk map
	 * unless the file is unchanged since the map was read, reads it, and diffs it against the snapshot captured here
	 * (i.e. as it stood right before this change), cascading only the refs whose merge-relevant keys actually
	 * changed. Falls back to evicting the map and the coarse clear when no reconciler is registered (e.g. the GitHub
	 * provider) so nothing can go stale.
	 */
	private handleGkConfigChanged(repoPath: string): void {
		const commonPath = this.getCommonPath(repoPath);

		if (this._gkConfigReconciler == null) {
			// Hard-delete rather than `evictShared`'s soft-invalidate: a soft-invalidated entry stays joinable, so a
			// read after this change could ride a bulk read that started before it.
			// Same reasoning as `refs.ts`'s `force: true` path and `deleteGkConfig`'s own hard delete.
			this._caches.gkConfigMap?.delete(commonPath);
			this.clearGkConfigCoarsely(repoPath);
			return;
		}

		const priorSnapshot = this._gkConfigSnapshots.get(commonPath);
		// Fire-and-forget, but the outcome still decides whether the coarse clear is owed: a reconcile that
		// FAILED leaves every derived cache holding pre-change values with nothing else to correct them, so
		// it falls back to the blunt behavior that registering a reconciler replaced. Kept here rather than
		// in the reconciler so a bail path added later can't silently skip it — the return type makes each
		// one say what it did.
		let outcome: PromiseOrValue<GkReconcileOutcome>;
		try {
			outcome = this._gkConfigReconciler(repoPath, priorSnapshot);
		} catch {
			// Thrown before it could decide about the map, which it owns from the call on (see
			// `setGkConfigReconciler`), so drop it as the coarse path does
			this._caches.gkConfigMap?.delete(commonPath);
			this.clearGkConfigCoarsely(repoPath);
			return;
		}

		void Promise.resolve(outcome).then(
			outcome => {
				if (outcome === 'failed') {
					this.clearGkConfigCoarsely(repoPath);
				}
			},
			// An exception escaping the reconciler is a failure by definition — and one its own `catch`
			// never saw, so nothing else will have cascaded.
			() => this.clearGkConfigCoarsely(repoPath),
		);
	}

	/**
	 * The coarse fallback: every derived merge cache and the branches are cleared, so any branch's merge targets or
	 * metadata may have changed. Evicting the branches even when only merge keys changed is the price of not knowing.
	 */
	private clearGkConfigCoarsely(repoPath: string): void {
		this.clearCaches(repoPath, 'gkConfig');
		this.deleteBranchMetadata(repoPath);
		this._onDidChangeMergeTargets.fire({ repoPath: this.getCommonPath(repoPath), refs: undefined });
	}

	/** Hard-evicts the cached bulk `.git/gk/config` map so the next read hits disk. */
	deleteGkConfigMap(repoPath: string): void {
		this._caches.gkConfigMap?.delete(this.getCommonPath(repoPath));
	}

	/**
	 * Whether a write of `key` must first read the gk config to seed the reconcile snapshot: without one,
	 * {@link recordGkConfigWrite} can't tell whether the write changed anything, and the watcher's reconcile of it
	 * would report every branch as changed.
	 */
	needsGkConfigSnapshot(repoPath: string, key: string): boolean {
		return getReconciledGkConfigRef(key) != null && !this._gkConfigSnapshots.has(this.getCommonPath(repoPath));
	}

	/** The gk config snapshot currently serving as the reconcile baseline. */
	getGkConfigSnapshot(repoPath: string): ReadonlyMap<string, string> | undefined {
		return this._gkConfigSnapshots.get(this.getCommonPath(repoPath));
	}

	/**
	 * The raw branch list shared by `repoPath`'s worktrees. It holds entries for the common path, so a caller maps what
	 * it needs for `repoPath`; {@link getBranches} keeps a mapped copy per worktree.
	 */
	getSharedBranches(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		return this.readValidated(repoPath, () => this.getSharedBranchesCore(repoPath, factory, cancellation));
	}

	private getSharedBranchesCore(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		const commonPath = this.getCommonPath(repoPath);

		return this.sharedBranches.getOrCreate(
			commonPath,
			(cacheable, signal) => {
				const p = Promise.resolve(factory(commonPath, cacheable, signal));
				// On factory invalidation, propagate to the derived per-worktree mapper entries via soft-invalidate —
				// existing waiters complete, and each entry self-evicts on settle so the next callers build fresh
				// derived entries. A `getBranch` answer decides for itself, through `isSharedBranchesKept`
				void p
					.finally(() => {
						if (cacheable.invalidated) {
							this.branches.invalidate(commonPath);
							for (const worktreePath of this.getWorktreePaths(commonPath)) {
								this.branches.invalidate(worktreePath);
							}
						}
					})
					// Swallow the cleanup chain's rejection so a rejected factory (e.g. cancellation)
					// doesn't surface as an unhandled rejection; the caller-facing promise handles it.
					.catch(() => {});
				return p;
			},
			cancellation,
		);
	}

	/** Whether `result`, from {@link getSharedBranches}, is still the list kept for `repoPath`: not refused, replaced or evicted */
	isSharedBranchesKept(repoPath: string, result: PagedResult<GitBranch>): boolean {
		return this._caches.sharedBranches?.getSettled(this.getCommonPath(repoPath))?.value === result;
	}

	getBranches(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		mapper: (
			branches: PagedResult<GitBranch>,
			targetRepoPath: string,
			commonPath: string,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		return this.readValidated(repoPath, () => this.getBranchesCore(repoPath, factory, mapper, cancellation));
	}

	private getBranchesCore(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		mapper: (
			branches: PagedResult<GitBranch>,
			targetRepoPath: string,
			commonPath: string,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitBranch>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitBranch>> {
		const commonPath = this.getCommonPath(repoPath);

		// Register this caller with the shared factory's aggregate so that invariant 3
		// (factory aborts iff every waiter has aborted) holds for same-`repoPath` cache hits too.
		// The returned wrapped promise is deliberately discarded — we use the raw cached inner
		// below to build the mapped entry. Swallow any rejection on this dangling reference so
		// it doesn't surface as an unhandled rejection; the real caller-facing promise (via
		// `branches.getOrCreate` below) is where caller cancellation flows to.
		const registration = this.getSharedBranchesCore(repoPath, factory, cancellation);
		void registration.catch(() => {});

		// Build the per-`repoPath` mapped entry through `getOrCreate` so mapper internal git
		// work (e.g. `getCurrentBranchReferenceCore`) runs under a mapper-level aggregate signal
		// separate from the factory's. Subsequent same-`repoPath` cache hits register with this
		// aggregate too — invariant 2/3 hold at the mapper level.
		return this.branches.getOrCreate(
			repoPath,
			(_cacheable, mapperSignal) => {
				// After `getOrCreate` above, `sharedBranches[commonPath]` holds the raw inner
				// factory promise. Fall back to `registration` in the paranoid case where a
				// synchronously-rejected factory got auto-evicted before we retrieve it.
				const rawShared = this.sharedBranches.get(commonPath) ?? registration;
				return Promise.resolve(rawShared).then(shared => mapper(shared, repoPath, commonPath, mapperSignal));
			},
			cancellation,
		);
	}

	private static readonly globalConfigKey = '';

	/**
	 * Keyed by `repoPath` itself, not its common path: git reads a worktree's own `config.worktree` too, so worktrees
	 * of one repository can see different values. A read that is the same for all of them runs from, and passes, the
	 * common path. The same holds for {@link getConfigRegex}.
	 */
	getConfig(
		repoPath: string | undefined,
		key: string,
		factory: () => PromiseOrValue<string | undefined>,
	): Promise<string | undefined> {
		const cacheKey = repoPath ?? Cache.globalConfigKey;

		const result = this.configKeys.get(cacheKey, key);
		if (result != null) return result;

		const factoryPromise = Promise.resolve(factory());
		this.configKeys.set(cacheKey, key, factoryPromise);
		return factoryPromise;
	}

	/** Keyed by `repoPath` itself, as {@link getConfig} is */
	getConfigRegex(
		repoPath: string | undefined,
		pattern: string,
		factory: () => PromiseOrValue<Map<string, string>>,
	): Promise<Map<string, string>> {
		const cacheKey = repoPath ?? Cache.globalConfigKey;

		const result = this.configPatterns.get(cacheKey, pattern);
		if (result != null) return result;

		const factoryPromise = Promise.resolve(factory());
		this.configPatterns.set(cacheKey, pattern, factoryPromise);
		return factoryPromise;
	}

	deleteIgnoreConfig(repoPath?: string): void {
		if (repoPath == null) {
			this._caches.ignoreConfigListing?.clear();
			this._caches.configKeys?.clear();
			this._caches.configPatterns?.clear();
			return;
		}

		this._caches.ignoreConfigListing?.delete(this.getCommonPath(repoPath));
		this.deleteConfig(repoPath, 'core.excludesFile');
		this.deleteConfig(repoPath, 'core.ignorecase');
	}

	deleteConfig(repoPath: string | undefined, key: string): void {
		if (repoPath == null) {
			this._caches.configKeys?.delete(Cache.globalConfigKey, key);
			this._caches.configPatterns?.delete(Cache.globalConfigKey);
			return;
		}

		const commonPath = this.getCommonPath(repoPath);
		for (const path of new Set([commonPath, repoPath, ...this.getWorktreePaths(commonPath)])) {
			this._caches.configKeys?.delete(path, key);
			this._caches.configPatterns?.delete(path);
		}
	}

	/**
	 * The whole `.git/gk/config` is read once and cached as a single map per commonPath; per-key and
	 * per-namespace gk lookups are served from it in-memory (see `getGkConfigMap` in the CLI config
	 * sub-provider). Invalidated by `deleteGkConfig` (write) and, on a watcher `'gkConfig'` event, by the
	 * reconciler when the file changed since the map was read (see {@link setGkConfigReconciler}), or by
	 * `handleGkConfigChanged`'s coarse clear when none is registered. The first fresh read seeds the snapshot used by
	 * `reconcileGkConfigMap`; later refreshes of that snapshot are owned by the reconcile itself.
	 */
	getGkConfigMap(
		repoPath: string,
		factory: (cacheable: CacheController) => PromiseOrValue<Map<string, string>>,
	): Promise<Map<string, string>> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimple(this.gkConfigMap, repoPath, async (commonPath, cacheable) => {
				const closeGeneration = this.getCloseGeneration(commonPath);
				const map = await factory(cacheable);
				// Seed the reconcile baseline on first observation only. Refreshes belong to
				// `reconcileGkConfigMap` (after it has cascaded) and `recordGkConfigWrite` (our own writes):
				// an incidental read that happens to land between an external write and the watcher event
				// would otherwise advance the baseline to the post-change value, so the reconcile would diff
				// that value against itself and silently drop the change.
				if (!this._gkConfigSnapshots.has(commonPath) && this.isReadPathCurrent(commonPath, closeGeneration)) {
					this._gkConfigSnapshots.set(commonPath, this.extractReconciledGkConfig(map));
				}
				return map;
			}),
		);
	}

	/** Whether a read that started under the common path `path` may still seed state for it: not registered or closed since */
	private isReadPathCurrent(path: string, closeGeneration: number): boolean {
		return this.getCommonPath(path) === path && this.getCloseGeneration(path) === closeGeneration;
	}

	/** Extracts the subset of a gk config map that the reconcile baseline tracks (see {@link _gkConfigSnapshots}). */
	private extractReconciledGkConfig(map: ReadonlyMap<string, string>): Map<string, string> {
		const subset = new Map<string, string>();
		for (const [key, value] of map) {
			if (getReconciledGkConfigRef(key) != null) {
				subset.set(key, value);
			}
		}
		return subset;
	}

	/**
	 * Clears the cached `.git/gk/config` map and invalidates the derived caches
	 * (`baseBranchName`/`branchOverviews`) for the written key's ref.
	 *
	 * @param options.skipInvalidation Downstream caches the caller wants preserved despite this
	 * write. Use when the value being written is exactly what was just resolved — e.g. the pull request's
	 * `storeMergeTargetBranchName` self-write inside `getMergeTarget` (skip `'branchOverviews'`) or the
	 * `vscode-merge-base` migration's `storeBaseBranchName` self-write (skip both `'baseBranchName'` and
	 * `'branchOverviews'`). The bulk `gkConfigMap` map always
	 * invalidates so subsequent reads see the new value.
	 */
	deleteGkConfig(
		repoPath: string,
		key: string,
		options?: { skipInvalidation?: readonly GkConfigInvalidationTarget[] },
	): void {
		const commonPath = this.getCommonPath(repoPath);
		this._caches.gkConfigMap?.delete(commonPath);
		this.cascadeGkConfigKeyChange(commonPath, key, options?.skipInvalidation);
	}

	/**
	 * Keeps the gk config snapshot in sync with OUR OWN writes, so the next watcher-triggered
	 * `reconcileGkConfigMap` diffs a self-write as unchanged rather than as an external change (which would
	 * otherwise defeat `skipInvalidation`, or evict the branches a second time after a branch-activity stamp),
	 * and fires {@link onDidChangeMergeTargets} naming the key's branch when a merge-relevant value differs from
	 * the snapshot's, unless `announce` is `false` (an internal save while answering a read, which nobody awaits;
	 * only another process's watcher reports it). No-ops for keys the snapshot doesn't track, and if no snapshot exists yet for this repo
	 * (the writer seeds one first; see {@link needsGkConfigSnapshot}).
	 */
	recordGkConfigWrite(
		repoPath: string,
		key: string,
		value: string | undefined,
		options?: { announce?: boolean },
	): void {
		const ref = getReconciledGkConfigRef(key);
		if (ref == null) return;

		const commonPath = this.getCommonPath(repoPath);
		const snapshot = this._gkConfigSnapshots.get(commonPath);
		if (snapshot == null || snapshot.get(key) === value) return;

		// Copy-on-write: a reconcile in flight is holding this map as its `priorSnapshot` baseline, so
		// mutating it in place would silently move that baseline mid-diff.
		const next = new Map(snapshot);
		if (value == null) {
			next.delete(key);
		} else {
			next.set(key, value);
		}
		this._gkConfigSnapshots.set(commonPath, next);

		if (options?.announce === false || !branchOverviewGkConfigKeysRegex.test(key)) return;

		this._onDidChangeMergeTargets.fire({ repoPath: commonPath, refs: new Set([ref]) });
	}

	/**
	 * {@link recordGkConfigWrite} for a whole `branch.<ref>` section: our own `--remove-section` (a branch delete) or
	 * `--rename-section` (a branch rename, to `renamedTo`), so the reconcile that follows doesn't report it as an
	 * external merge-target or metadata change — the branch op's own ref change already evicts the branches.
	 */
	recordGkConfigSectionWrite(repoPath: string, ref: string, renamedTo?: string): void {
		const commonPath = this.getCommonPath(repoPath);
		const snapshot = this._gkConfigSnapshots.get(commonPath);
		if (snapshot == null) return;

		const prefixLength = `branch.${ref}.`.length;
		// Copy-on-write, as in `recordGkConfigWrite`
		const next = new Map<string, string>();
		for (const [key, value] of snapshot) {
			// Matched on the captured ref, not a `branch.<ref>.` prefix, which would also take a dotted sibling
			// (`branch.feature.x.*` for `feature`) that `--remove-section`/`--rename-section` leaves in place
			if (getReconciledGkConfigRef(key) !== ref) {
				next.set(key, value);
			} else if (renamedTo != null) {
				next.set(`branch.${renamedTo}.${key.substring(prefixLength)}`, value);
			}
		}
		this._gkConfigSnapshots.set(commonPath, next);
	}

	/**
	 * Registers the reconciler invoked by {@link handleGkConfigChanged} on a watcher-observed
	 * `'gkConfig'` change. Only one reconciler is kept — later registrations replace earlier ones,
	 * which is harmless since every CLI config sub-provider sharing this `Cache` reconciles the same
	 * underlying `.git/gk/config` file identically.
	 *
	 * The reconciler owns the cached bulk map: it is called synchronously as the change is reported, and must
	 * hard-delete the map ({@link deleteGkConfigMap}) before it returns unless it knows the map still reflects the
	 * file — a read after the change must see it, and the reconcile's own read must not ride a bulk read that
	 * started before it. Only the reconciler can inspect the file, and keeping the map spares a re-read for every
	 * report of an unchanged file (one per worktree sharing it, and one for each of core's own writes).
	 */
	setGkConfigReconciler(
		reconciler: (
			repoPath: string,
			priorSnapshot: ReadonlyMap<string, string> | undefined,
		) => PromiseOrValue<GkReconcileOutcome>,
	): void {
		this._gkConfigReconciler = reconciler;
	}

	/**
	 * Diffs the tracked subset of a gk config map (read after the change, or kept as still reflecting the file)
	 * against `priorSnapshot` (captured by `handleGkConfigChanged` before the reconcile started, so it reflects the
	 * pre-change state), cascading
	 * `baseBranchName`/`branchOverviews` for every ref whose merge-relevant key actually changed, then firing
	 * {@link onDidChangeMergeTargets} naming those refs. Changed branch metadata keys (another process's
	 * activity stamps or disposition) are patched into the cached branches in one call, and never fire the event.
	 * A key core itself wrote since `priorSnapshot` was captured (recorded in the live snapshot) is neither diffed nor
	 * overwritten by this read, which may predate the write: its writer already cascaded and announced it.
	 * `priorSnapshot` of `undefined` (never observed before this reconcile) is treated as "everything
	 * may have changed" — a full coarse clear, same as the pre-existing watcher behavior. Returns
	 * whether anything changed (i.e. whether a follow-up repository-changed event is warranted).
	 */
	reconcileGkConfigMap(
		repoPath: string,
		priorSnapshot: ReadonlyMap<string, string> | undefined,
		freshMap: ReadonlyMap<string, string>,
	): boolean {
		const commonPath = this.getCommonPath(repoPath);
		const newSubset = this.extractReconciledGkConfig(freshMap);

		if (priorSnapshot == null) {
			this._gkConfigSnapshots.set(commonPath, newSubset);
			this.evictShared('baseBranchName', repoPath);
			this.evictShared('branchOverviews', repoPath);
			this.deleteBranchMetadata(repoPath);
			this._onDidChangeMergeTargets.fire({ repoPath: commonPath, refs: undefined });
			return true;
		}

		// Only core's own writes move the live snapshot off `priorSnapshot` before this point
		const ownWrites = new Set<string>();
		const live = this._gkConfigSnapshots.get(commonPath);
		if (live != null && live !== priorSnapshot) {
			for (const key of new Set([...priorSnapshot.keys(), ...live.keys()])) {
				const value = live.get(key);
				if (priorSnapshot.get(key) === value) continue;

				ownWrites.add(key);
				if (value == null) {
					newSubset.delete(key);
				} else {
					newSubset.set(key, value);
				}
			}
		}

		this._gkConfigSnapshots.set(commonPath, newSubset);

		let refs: Set<string> | undefined;
		const metadataChanges: BranchMetadataChange[] = [];
		for (const key of new Set([...priorSnapshot.keys(), ...newSubset.keys()])) {
			if (ownWrites.has(key)) continue;

			const value = newSubset.get(key);
			if (priorSnapshot.get(key) === value) continue;

			const ref = branchOverviewGkConfigKeysRegex.exec(key)?.[1];
			if (ref != null) {
				this.cascadeGkConfigKeyChange(commonPath, key);
				(refs ??= new Set()).add(ref);
				continue;
			}

			const metadataKey = parseBranchMetadataGkConfigKey(key);
			if (metadataKey != null) {
				metadataChanges.push({ branch: metadataKey.branch, key: metadataKey.key, value: value });
			}
		}

		const metadataChanged = metadataChanges.length > 0;
		if (metadataChanged) {
			this.patchBranchMetadata(repoPath, metadataChanges);
		}

		if (refs == null) return metadataChanged;

		this._onDidChangeMergeTargets.fire({ repoPath: commonPath, refs: refs });
		return true;
	}

	/**
	 * Shared per-ref cascade for a changed `branch.<ref>.gk-...` key: invalidates `baseBranchName` (for
	 * `gk-merge-base`) and `branchOverviews` (for any merge-relevant key), honoring `skipInvalidation`.
	 * Used by both a direct write (`deleteGkConfig`) and a reconciled external change
	 * (`reconcileGkConfigMap`). No-ops for keys outside the merge-relevant subset.
	 */
	private cascadeGkConfigKeyChange(
		commonPath: string,
		key: string,
		skip?: readonly GkConfigInvalidationTarget[],
	): void {
		const refMatch = key.match(branchOverviewGkConfigKeysRegex);
		if (refMatch == null) return;

		const ref = refMatch[1];

		// `getBaseBranchName` reads `branch.<ref>.gk-merge-base` and caches the resolved value
		// per-ref. A change to that key must invalidate the cached base or it keeps answering the pre-change value.
		if (key.endsWith('.gk-merge-base') && !skip?.includes('baseBranchName')) {
			this._caches.baseBranchName?.delete(commonPath, ref);
		}

		if (skip?.includes('branchOverviews')) return;

		// When the change affects a branch's merge-target/base lineage, invalidate that branch's
		// cached overviews so subsequent reads pick up the new stored value rather than stale data.
		// `getBranchContributionsOverview` keys `branchOverviews` by `${ref}|${mergeTarget}`, so
		// invalidate every entry for the affected ref regardless of which target it resolved to.
		// Uses `invalidateByKeyPrefix` (not `deleteByKeyPrefix`) so an in-flight factory is still
		// shared with new callers instead of triggering a duplicate fetch.
		//
		// Sibling worktrees get their own bucket, not just the shared one: `getSharedOrCreateWithKey`
		// stores a per-worktree *mapped* entry under that worktree's own path, and prefix-invalidation
		// only reaches one bucket. The in-flight case self-propagates on settle, but an already-settled
		// overview would otherwise survive here — which the coarse `evictShared` path this replaced did
		// clear, since it iterated the worktrees.
		this._caches.branchOverviews?.invalidateByKeyPrefix(commonPath, `${ref}|`);
		for (const worktreePath of this.getWorktreePaths(commonPath)) {
			if (worktreePath === commonPath) continue;

			this._caches.branchOverviews?.invalidateByKeyPrefix(worktreePath, `${ref}|`);
		}
	}

	async getBranchOverview(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<BranchContributionsOverview | undefined>,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<BranchContributionsOverview | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreateWithKey(
				this.branchOverviews,
				repoPath,
				cacheKey,
				factory,
				(data, newRepoPath) =>
					data == null
						? data
						: {
								...data,
								repoPath: newRepoPath,
								contributors: data.contributors.map(c => c.withRepoPath(newRepoPath)),
							},
				options,
			),
		);
	}

	async getContributors(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitContributorsResult>,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<GitContributorsResult> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreateWithKey(
				this.contributors,
				repoPath,
				cacheKey,
				factory,
				(data, newRepoPath) => ({
					...data,
					contributors: data.contributors.map(c => c.withRepoPath(newRepoPath)),
				}),
				options,
			),
		);
	}

	async getContributorsLite(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitContributor[]>,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<GitContributor[]> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreateWithKey(
				this.contributorsLite,
				repoPath,
				cacheKey,
				factory,
				(data, newRepoPath) => data.map(c => c.withRepoPath(newRepoPath)),
				options,
			),
		);
	}

	getContributorsStats(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitContributorsStats | undefined>,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<GitContributorsStats | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimpleWithKey(this.contributorsStats, repoPath, cacheKey, factory, options),
		);
	}

	getBaseBranchName(
		repoPath: string,
		ref: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () => this.getBaseBranchNameCore(repoPath, ref, factory, cancellation));
	}

	private getBaseBranchNameCore(
		repoPath: string,
		ref: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.getSharedSimpleWithKey(this.baseBranchName, repoPath, ref, factory, {
			// A bounded ceiling, because the eviction signals can't cover every way a base changes. The
			// `'branches'` cascade deliberately doesn't clear this — a tip move can't change a base, and
			// re-deriving per commit is the cost this exists to avoid — but that leaves a hole: a branch
			// deleted and recreated OUTSIDE GitLens, and never checked out, emits only `heads`. A base
			// derived as "none" before that would otherwise stay "none" for the session.
			//
			// `createTTL`, NOT `accessTTL`: the sliding variant resets on every read, so a branch card
			// polling this entry would hold it alive forever and never re-derive — the exact case the
			// ceiling exists for. Absolute from creation bounds staleness regardless of read frequency.
			createTTL: baseBranchNameTTL,
			cancellation: cancellation,
		});
	}

	/**
	 * Clears the cached base branch for `ref`. Call from ops that create/rename/delete a branch — the
	 * `'branches'` cascade no longer clears these, since tip movement can't change a branch's base.
	 *
	 * Only clears the cache. A branch's base is *persisted* as `branch.<ref>.gk-merge-base` and read back
	 * before the reflog fallback, so an op that ends a branch's identity under a name must drop or move
	 * that key too (`removeGkConfigBranchSection`/`renameGkConfigBranchSection`) — otherwise the
	 * re-derivation this triggers just reads the stale value straight back.
	 */
	deleteBaseBranchName(repoPath: string, ref: string): void {
		this._caches.baseBranchName?.delete(this.getCommonPath(repoPath), ref);
	}

	/**
	 * Applies changed branch metadata keys (written here or reconciled from another process) to the cached branches
	 * without re-reading them, by updating {@link BranchMetadata} objects in place — the one exception to cached values
	 * never changing, since rebuilding every branch list, current branch and worktree list on every activity stamp
	 * costs far more. Patches every object a cached branch of the repository's worktrees holds for a changed branch:
	 * the cached map's, and any older map's that a cached branch list, current branch or worktree list still holds.
	 *
	 * Falls back to {@link deleteBranchMetadata} when one of them is still being read (it may have read the file
	 * before the change), or the cached map or a cached branch of a changed name has no object to patch.
	 */
	patchBranchMetadata(repoPath: string, changes: readonly BranchMetadataChange[]): void {
		const targets = new Map<string, Set<BranchMetadata>>();
		for (const change of changes) {
			targets.set(change.branch, new Set());
		}

		if (!this.collectBranchMetadata(this.getCommonPath(repoPath), targets)) {
			this.deleteBranchMetadata(repoPath);
			return;
		}

		for (const change of changes) {
			for (const metadata of targets.get(change.branch)!) {
				setBranchMetadataValue(metadata, change.key, change.value);
			}
		}
	}

	/**
	 * Adds to `targets` every metadata object a cached holder has for each named branch (see
	 * {@link patchBranchMetadata}); `false` when the holders must be evicted instead.
	 */
	private collectBranchMetadata(commonPath: string, targets: Map<string, Set<BranchMetadata>>): boolean {
		const metadataMap = getSettledOrPending(this._caches.branchMetadataMap, commonPath);
		if (metadataMap === 'pending') return false;

		if (metadataMap != null) {
			for (const [name, objects] of targets) {
				const metadata = metadataMap.value.get(name);
				// The branch's first metadata: the cached branches built from this map hold none
				if (metadata == null) return false;

				objects.add(metadata);
			}
		}

		const add = (branch: GitBranch | undefined): boolean => {
			if (branch == null || branch.remote || branch.detached) return true;

			const objects = targets.get(branch.name);
			if (objects == null) return true;
			if (branch.metadata == null) return false;

			objects.add(branch.metadata);
			return true;
		};

		for (const path of new Set([commonPath, ...this.getWorktreePaths(commonPath)])) {
			for (const cache of [this._caches.sharedBranches, this._caches.branches]) {
				const branches = getSettledOrPending(cache, path);
				if (branches === 'pending' || (branches != null && !branches.value.values.every(add))) return false;
			}

			const current = getSettledOrPending(this._caches.branch, path);
			if (current === 'pending' || (current != null && !add(current.value))) return false;

			const worktrees = getSettledOrPending(this._caches.worktrees, path);
			if (worktrees === 'pending' || (worktrees != null && !worktrees.value.every(w => add(w.branch)))) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Drops the cached branches and worktrees for `repoPath` and its sibling worktrees when their metadata changed in
	 * a way {@link patchBranchMetadata} can't apply in place. Hard-evicts, so a read that started before the change
	 * isn't joined.
	 */
	deleteBranchMetadata(repoPath: string): void {
		for (const key of ['branchMetadataMap', 'sharedBranches', 'branches', 'branch', 'worktrees'] as const) {
			this.evictShared(key, repoPath, 'evict');
		}
	}

	getBranchMergedStatus(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitBranchMergedStatus>,
		cancellation?: AbortSignal,
	): Promise<GitBranchMergedStatus> {
		return this.getSharedOrCreateWithKey(
			this.branchMergedStatus,
			repoPath,
			cacheKey,
			factory,
			(data, newRepoPath) => {
				if (!data.merged) return data;
				if (data.localBranchOnly == null) return data;

				const lbo = data.localBranchOnly;
				return {
					...data,
					localBranchOnly: createReference(lbo.ref, newRepoPath, {
						id: getBranchId(newRepoPath, lbo.remote, lbo.name),
						refType: 'branch',
						name: lbo.name,
						remote: lbo.remote,
						upstream: lbo.upstream,
						sha: lbo.sha,
					}),
				};
			},
			{ cancellation: cancellation },
		);
	}

	/** Config can differ by checkout through config.worktree and conditional includes. */
	getAheadOfBaseConfigKey(
		repoPath: string,
		factory: (
			repoPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () =>
			this.aheadOfBaseConfigKey.getOrCreate(
				repoPath,
				(cacheable, signal) => Promise.resolve(factory(repoPath, cacheable, signal)),
				cancellation,
			),
		);
	}

	/**
	 * One listing for every checkout of a repository, which serves a checkout's {@link getAheadOfBaseConfigKey} while
	 * nothing makes config differ by checkout. Evicted with it, hard, so a read after a change never joins one from
	 * before it.
	 */
	getAheadOfBaseConfigListing(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimple(this.aheadOfBaseConfigListing, repoPath, factory, cancellation),
		);
	}

	/**
	 * One listing of the gitignore filter's config inputs for every checkout of a repository, which serves a checkout's
	 * filter while nothing makes config differ by checkout. Evicted hard, so a read after a change never joins one
	 * from before it.
	 */
	getIgnoreConfigListing(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimple(this.ignoreConfigListing, repoPath, factory, cancellation),
		);
	}

	getBranchMetadataMap(
		repoPath: string,
		factory: (commonPath: string) => PromiseOrValue<Map<string, BranchMetadata>>,
	): Promise<Map<string, BranchMetadata>> {
		return this.readValidated(repoPath, () => this.getSharedSimple(this.branchMetadataMap, repoPath, factory));
	}

	getDefaultBranchName(
		repoPath: string,
		remote: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimpleWithKey(this.defaultBranchName, repoPath, remote, factory, {
				cancellation: cancellation,
			}),
		);
	}

	/** The cached default branch for one `remote` key, without reading it; `undefined` when none is cached */
	peekDefaultBranchName(repoPath: string, remote: string): Promise<string | undefined> | undefined {
		return this._caches.defaultBranchName?.get(this.getCommonPath(repoPath), remote);
	}

	/**
	 * No TTL and not cleared by a ref or config change: the caller confirms a hit against what the answer was read from
	 * (see {@link CachedMergeTarget}). A checkout evicts only the entries marked `evictOnCheckout`
	 */
	getMergeTarget(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<CachedMergeTarget>,
		cancellation?: AbortSignal,
	): Promise<CachedMergeTarget> {
		return this.readValidated(repoPath, () => this.getMergeTargetCore(repoPath, cacheKey, factory, cancellation));
	}

	private getMergeTargetCore(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<CachedMergeTarget>,
		cancellation?: AbortSignal,
	): Promise<CachedMergeTarget> {
		const pending = this.getSharedSimpleWithKey(
			this.mergeTargets,
			repoPath,
			cacheKey,
			async (commonPath, cacheable, signal) => {
				const generation = this._mergeTargetCheckoutGeneration;
				const closeGeneration = this.getCloseGeneration(commonPath);
				const entry = await factory(commonPath, cacheable, signal);
				if (entry.evictOnCheckout) {
					// A checkout while the reflog was read may have written the entry it found missing
					if (
						this._mergeTargetCheckoutGeneration !== generation ||
						!this.isReadPathCurrent(commonPath, closeGeneration)
					) {
						cacheable.invalidate();
						return entry;
					}

					let keys = this._mergeTargetsEvictedOnCheckout.get(commonPath);
					if (keys == null) {
						keys = new Set();
						this._mergeTargetsEvictedOnCheckout.set(commonPath, keys);
					}
					keys.add(cacheKey);
				}
				return entry;
			},
			{ cancellation: cancellation },
		);

		// Stored before the factory runs, so this is the entry the answer will come from
		const stored = this.mergeTargets.get(this.getCommonPath(repoPath), cacheKey);
		if (stored == null) return pending;

		return pending.then(entry => {
			this._mergeTargetStored.set(entry, stored);
			return entry;
		});
	}

	/**
	 * Drops `stale`, an answer {@link getMergeTarget} gave for `cacheKey`, unless it was already replaced: callers that
	 * found the same answer stale then share the one that replaced it rather than each resolving their own
	 */
	deleteMergeTarget(repoPath: string, cacheKey: string, stale: CachedMergeTarget): void {
		const commonPath = this.getCommonPath(repoPath);
		const stored = this._mergeTargetStored.get(stale);
		if (stored != null && this._caches.mergeTargets?.get(commonPath, cacheKey) !== stored) return;

		this._caches.mergeTargets?.delete(commonPath, cacheKey);
	}

	private evictMergeTargetsOnCheckout(repoPath: string | undefined): void {
		this._mergeTargetCheckoutGeneration++;

		const commonPaths =
			repoPath != null ? [this.getCommonPath(repoPath)] : [...this._mergeTargetsEvictedOnCheckout.keys()];
		for (const commonPath of commonPaths) {
			const keys = this._mergeTargetsEvictedOnCheckout.get(commonPath);
			if (keys == null) continue;

			this._mergeTargetsEvictedOnCheckout.delete(commonPath);
			for (const key of keys) {
				this._caches.mergeTargets?.delete(commonPath, key);
			}
		}
	}

	/** Clears the cached default branch for one `remote` key (the networked lookup or its `:local` variant). */
	deleteDefaultBranchName(repoPath: string, remote: string): void {
		this._caches.defaultBranchName?.delete(this.getCommonPath(repoPath), remote);
		this.onDropped(repoPath, ['defaultBranchName']);
	}

	getInitialCommitSha(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<string | undefined>,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		return this.readValidated(repoPath, () =>
			this.getSharedSimple(this.initialCommitSha, repoPath, factory, cancellation),
		);
	}

	/** A rejected factory is never cached (`PromiseMap` evicts on rejection) — a failed read retries next time. */
	getEmptyTreeSha(repoPath: string, factory: (commonPath: string) => PromiseOrValue<string>): Promise<string> {
		return this.getSharedSimple(this.emptyTreeSha, repoPath, factory);
	}

	getLastFetchedTimestamp(
		repoPath: string,
		factory: (commonPath: string) => PromiseOrValue<number | undefined>,
	): Promise<number | undefined> {
		return this.getSharedSimple(this.lastFetched, repoPath, factory);
	}

	getRefs(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<RefRecord[]>,
		cancellation?: AbortSignal,
	): Promise<RefRecord[]> {
		return this.readValidated(repoPath, () => this.getRefsCore(repoPath, factory, cancellation));
	}

	private getRefsCore(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<RefRecord[]>,
		cancellation?: AbortSignal,
	): Promise<RefRecord[]> {
		// Raw ref records are repoPath-agnostic (no per-worktree binding to remap), so we key only
		// by commonPath and skip the per-worktree mapper that `getBranches`/`getTags` need.
		const commonPath = this.getCommonPath(repoPath);
		return this.refs.getOrCreate(
			commonPath,
			async (cacheable, signal) => {
				const read = { at: this.getDropStamp(), commonPath: commonPath };
				const closeGeneration = this.getCloseGeneration(commonPath);
				const records = await factory(commonPath, cacheable, signal);

				const unregistered = new Set<string>();
				for (const record of records) {
					if (!record.worktreePath) continue;

					this._refsRead.set(record, read);
					// Spelled as the seeds and the registry spell it
					const worktreePath = normalizePath(record.worktreePath);
					if (worktreePath !== commonPath && !this._commonPathRegistry.has(worktreePath)) {
						unregistered.add(worktreePath);
					}
				}
				// A failed or cancelled listing answers empty, which says nothing about the worktrees; a close or reset
				// since it started tore down what it would track
				if (
					!cacheable.invalidated &&
					!signal?.aborted &&
					this.getCloseGeneration(commonPath) === closeGeneration
				) {
					this.replaceSeededWorktrees(commonPath, unregistered);
					this.dropBasesOwedOnCheckout(commonPath, records, read.at);
				}
				return records;
			},
			cancellation,
		);
	}

	getRefTips(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitRefTip[]>,
		cancellation?: AbortSignal,
	): Promise<GitRefTip[]> {
		return this.readValidated(repoPath, () => {
			const commonPath = this.getCommonPath(repoPath);
			return this.refTips.getOrCreate(
				commonPath,
				(cacheable, signal) => Promise.resolve(factory(commonPath, cacheable, signal)),
				cancellation,
			);
		});
	}

	async getRemotes(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitRemote[]>,
		cancellation?: AbortSignal,
	): Promise<GitRemote[]> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreate(
				this.remotes,
				repoPath,
				factory,
				(data, newRepoPath) => data.map(r => r.withRepoPath(newRepoPath)),
				cancellation,
			),
		);
	}

	async getStash(
		repoPath: string,
		cacheKey: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitStash>,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<GitStash> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreateWithKey(
				this.stashes,
				repoPath,
				cacheKey,
				factory,
				(data, newRepoPath) => ({
					repoPath: newRepoPath,
					stashes: new Map(
						Array.from(data.stashes.entries(), ([sha, s]) => [
							sha,
							s.withRepoPath<GitStashCommit>(newRepoPath),
						]),
					),
				}),
				options,
			),
		);
	}

	async getTags(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitTag>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitTag>> {
		return this.readValidated(repoPath, () =>
			this.getSharedOrCreate(
				this.tags,
				repoPath,
				factory,
				(data, newRepoPath) => ({ ...data, values: data.values.map(t => t.withRepoPath(newRepoPath)) }),
				cancellation,
			),
		);
	}

	/**
	 * The tag list shared by `repoPath`'s worktrees, as the common path holds it, without keeping a copy for
	 * `repoPath`. A caller maps the tags it needs with {@link GitTag.withRepoPath}; {@link getTags} keeps a mapped copy
	 * per worktree.
	 */
	getSharedTags(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<PagedResult<GitTag>>,
		cancellation?: AbortSignal,
	): Promise<PagedResult<GitTag>> {
		return this.readValidated(repoPath, () => this.getSharedEntry(this.tags, repoPath, factory, cancellation));
	}

	async getWorktrees(
		repoPath: string,
		factory: (
			commonPath: string,
			cacheable: CacheController,
			cancellation?: AbortSignal,
		) => PromiseOrValue<GitWorktree[]>,
		options?: { force?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitWorktree[]> {
		// Evicts right before the read, after the validation, so the forced read starts after both
		return this.readValidated(repoPath, () => {
			if (options?.force) {
				// An aborted call must not cost every other caller the shared list
				if (cancellation?.aborted) throw new CancellationError();

				this.evictCaches(repoPath, 'worktreeList');
			}

			return this.getSharedOrCreate(
				this.worktrees,
				repoPath,
				factory,
				(data, newRepoPath) => data.map(w => w.withRepoPath(newRepoPath)),
				cancellation,
			);
		});
	}

	/**
	 * The entry shared by `repoPath`'s worktrees, as the common path holds it. A caller maps what it needs for
	 * `repoPath`; {@link getSharedOrCreate} keeps a mapped copy per worktree.
	 */
	private getSharedEntry<T>(
		cache: PromiseMap<string, T>,
		repoPath: string,
		factory: (commonPath: string, cacheable: CacheController, cancellation?: AbortSignal) => PromiseOrValue<T>,
		cancellation?: AbortSignal,
	): Promise<T> {
		const commonPath = this.getCommonPath(repoPath);

		// Always register this caller with the shared factory's aggregate so same-`repoPath` and
		// worktree-distinct concurrent callers both contribute — invariant 3 (factory aborts iff
		// every waiter aborts) holds uniformly.
		return cache.getOrCreate(
			commonPath,
			(cacheable, signal) => {
				const p = Promise.resolve(factory(commonPath, cacheable, signal));
				// On factory invalidation (without rejection), propagate to the derived per-worktree
				// mapper entries so they don't persist past the shared factory's settle. Mapper
				// entries cached via `cache.set()` have no controller, so `invalidate` hard-deletes.
				void p
					.finally(() => {
						if (cacheable.invalidated) {
							for (const worktreePath of this.getWorktreePaths(commonPath)) {
								if (worktreePath === commonPath) continue;

								cache.invalidate(worktreePath);
							}
						}
					})
					// Swallow the cleanup chain's rejection so a rejected factory (e.g. cancellation)
					// doesn't surface as an unhandled rejection; the caller-facing promise handles it.
					.catch(() => {});
				return p;
			},
			cancellation,
		);
	}

	private async getSharedOrCreate<T>(
		cache: PromiseMap<string, T>,
		repoPath: string,
		factory: (commonPath: string, cacheable: CacheController, cancellation?: AbortSignal) => PromiseOrValue<T>,
		mapper: (data: T, repoPath: string) => T,
		cancellation?: AbortSignal,
	): Promise<T> {
		const commonPath = this.getCommonPath(repoPath);

		// The wrapped return is our caller-facing promise for the commonPath-keyed branch; the
		// per-worktree branch uses `raceWithSignal` below.
		const sharedPromise = this.getSharedEntry(cache, repoPath, factory, cancellation);
		// Swallow any rejection on the registration wrapper so it isn't surfaced as an unhandled
		// rejection when we discard it below (existing-mapper path). The real caller-facing
		// promise is the returned value.
		void sharedPromise.catch(() => {});

		if (commonPath !== repoPath) {
			// Already rejected without a read, so it must not replace this worktree's entry
			if (cancellation?.aborted) return sharedPromise;

			// Reuse this worktree's mapped entry only while it maps the shared entry current now: once every caller
			// of a shared read has cancelled, `getSharedEntry` above starts another, and a copy mapped from the
			// abandoned one would reject too. A new copy maps the raw inner shared promise so later cache hits
			// don't inherit this caller's signal wrap.
			const rawShared = cache.get(commonPath) ?? sharedPromise;
			const existing = cache.get(repoPath);
			if (existing != null && this._mappedFrom.get(existing) === rawShared) {
				return cancellation != null ? raceWithSignal(existing, cancellation) : existing;
			}

			const mappedPromise = Promise.resolve(rawShared).then(data => mapper(data, repoPath));
			this._mappedFrom.set(mappedPromise, rawShared);
			cache.set(repoPath, mappedPromise);
			return cancellation != null ? raceWithSignal(mappedPromise, cancellation) : mappedPromise;
		}

		return sharedPromise;
	}

	private async getSharedOrCreateWithKey<T>(
		cache: RepoPromiseCacheMap<string, T>,
		repoPath: string,
		cacheKey: string,
		factory: (commonPath: string, cacheable: CacheController, cancellation?: AbortSignal) => PromiseOrValue<T>,
		mapper: (data: T, repoPath: string) => T,
		options?: { accessTTL?: number; cancellation?: AbortSignal },
	): Promise<T> {
		const commonPath = this.getCommonPath(repoPath);
		const cancellation = options?.cancellation;

		// Always register with the shared factory's aggregate (see `getSharedOrCreate` comment).
		const sharedPromise = cache.getOrCreate(
			commonPath,
			cacheKey,
			(cacheable, signal) => {
				const p = Promise.resolve(factory(commonPath, cacheable, signal));
				// On factory invalidation (without rejection), propagate to the derived per-worktree
				// mapper entries for this `cacheKey` so they don't persist past the shared factory's
				// settle. Mapper entries cached via `cache.set()` have no controller, so `invalidate`
				// hard-deletes.
				void p
					.finally(() => {
						if (cacheable.invalidated) {
							for (const worktreePath of this.getWorktreePaths(commonPath)) {
								if (worktreePath === commonPath) continue;

								cache.invalidate(worktreePath, cacheKey);
							}
						}
					})
					// Swallow the cleanup chain's rejection so a rejected factory (e.g. cancellation)
					// doesn't surface as an unhandled rejection; the caller-facing promise handles it.
					.catch(() => {});
				return p;
			},
			options,
		);
		// Swallow any rejection on the registration wrapper so it isn't surfaced as an unhandled
		// rejection when we discard it below (existing-mapper path).
		void sharedPromise.catch(() => {});

		if (commonPath !== repoPath) {
			// The early return and the reuse rule are those of `getSharedOrCreate`
			if (cancellation?.aborted) return sharedPromise;

			const rawShared = cache.get(commonPath, cacheKey) ?? sharedPromise;
			const existing = cache.get(repoPath, cacheKey);
			if (existing != null && this._mappedFrom.get(existing) === rawShared) {
				return cancellation != null ? raceWithSignal(existing, cancellation) : existing;
			}

			const mappedPromise = Promise.resolve(rawShared).then(data => mapper(data, repoPath));
			this._mappedFrom.set(mappedPromise, rawShared);
			cache.set(repoPath, cacheKey, mappedPromise, options);
			return cancellation != null ? raceWithSignal(mappedPromise, cancellation) : mappedPromise;
		}

		return sharedPromise;
	}

	private async getSharedSimple<T>(
		cache: PromiseMap<string, T> | PromiseCache<string, T>,
		repoPath: string,
		// `cacheable` is forwarded so a factory can refuse the entry when the read FAILED rather than
		// genuinely produced nothing — see `getSharedSimpleWithKey` for why that distinction matters.
		factory: (commonPath: string, cacheable: CacheController, cancellation?: AbortSignal) => PromiseOrValue<T>,
		// Only a `PromiseMap` takes one; its factory's signal aborts once every waiter has aborted
		cancellation?: AbortSignal,
	): Promise<T> {
		const commonPath = this.getCommonPath(repoPath);

		// `PromiseMap.getOrCreate(key, factory, cancellation?)` and
		// `PromiseCache.getOrCreate(key, factory, options?)` have different 3rd-argument shapes,
		// so we dispatch on cache type. Both register a `CacheController` so `invalidate` works.
		if (cache instanceof PromiseCache) {
			return cache.getOrCreate(commonPath, cacheable => Promise.resolve(factory(commonPath, cacheable)));
		}
		return cache.getOrCreate(
			commonPath,
			(cacheable, signal) => Promise.resolve(factory(commonPath, cacheable, signal)),
			cancellation,
		);
	}

	private async getSharedSimpleWithKey<T>(
		cache: RepoPromiseCacheMap<string, T>,
		repoPath: string,
		cacheKey: string,
		// `cacheable` is forwarded so a factory can distinguish "the answer is genuinely nothing" from "the
		// read failed": callers here set no TTL by default, so a failure resolved as `undefined` would
		// otherwise be served as a real answer until something explicitly evicts it.
		factory: (commonPath: string, cacheable: CacheController, cancellation?: AbortSignal) => PromiseOrValue<T>,
		options?: { accessTTL?: number; createTTL?: number; cancellation?: AbortSignal },
	): Promise<T> {
		const commonPath = this.getCommonPath(repoPath);

		return cache.getOrCreate(
			commonPath,
			cacheKey,
			(cacheable, signal) => Promise.resolve(factory(commonPath, cacheable, signal)),
			options,
		);
	}
}

/** A {@link RepoPromiseCacheMap} whose `getOrCreate` waits for `validate` first (see {@link Cache.setReadValidator}) */
class ValidatedRepoPromiseCacheMap<K, V> extends RepoPromiseCacheMap<K, V> {
	constructor(
		private readonly validate: (repoPath: string) => Promise<void> | undefined,
		options: ConstructorParameters<typeof RepoPromiseCacheMap>[0],
	) {
		super(options);
	}

	override getOrCreate(...args: Parameters<RepoPromiseCacheMap<K, V>['getOrCreate']>): Promise<V> {
		const validation = this.validate(args[0]);
		return validation != null ? validation.then(() => super.getOrCreate(...args)) : super.getOrCreate(...args);
	}
}
