import { areEqual } from '@gitlens/utils/array.js';
import { CancellationError, isCancellationError, raceWithSignal } from '@gitlens/utils/cancellation.js';
import type { UnifiedDisposable } from '@gitlens/utils/disposable.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import { Logger } from '@gitlens/utils/logger.js';
import { LruMap } from '@gitlens/utils/lruMap.js';
import { joinPaths } from '@gitlens/utils/path.js';
import type { ResourceUsage } from '@gitlens/utils/resourceUsage.js';
import { getRepositoryKey } from '@gitlens/utils/uri.js';
import type { MergeTargetsChangeEvent } from '../cache.js';
import type { GitBranch, GitTrackingUpstream } from '../models/branch.js';
import type { GitRefTip } from '../models/reference.js';
import type { GitDir } from '../models/repository.js';
import type { AheadOfBase, AheadOfBaseTier } from '../providers/branches.js';
import type { RepositoryService } from '../repositoryService.js';
import type { WatcherRepoChangeEvent } from './changeEvent.js';
import { getRefChangeKind } from './changeEvent.js';
import type { RepositoryWatchService, WatchHandle } from './watchService.js';
import type { RepositoryWatchSession } from './watchSession.js';

export interface WorktreeSummaryUpstream {
	/** The upstream's short name (`origin/main`) */
	readonly name: string;
	/**
	 * The remote it tracks, as git reported it; on git too old to report it, the longest of the repository's remote
	 * names that {@link name} starts with, followed by `/` (a remote name can hold a slash). `undefined`, with
	 * {@link branch}, when it names no known remote (a branch tracking another local branch, or a remote since removed)
	 */
	readonly remote: string | undefined;
	/**
	 * The branch on {@link remote} — git's name for it there, which a custom fetch refspec can make differ from the end
	 * of {@link name}; `undefined` whenever {@link remote} is
	 */
	readonly branch: string | undefined;
	readonly missing: boolean;
}

export interface WorktreeSummaryBase {
	/** The ref the count was taken against (see `AheadOfBase.base`) */
	readonly ref: string;
	readonly ahead: number;
	/** The commit {@link ref} pointed at when the count was read; `undefined` when it couldn't be resolved */
	readonly sha: string | undefined;
	/** Where HEAD forked from {@link ref} (see `AheadOfBase.base`) */
	readonly forkPoint: string | undefined;
	/** The source the base came from (see `AheadOfBase.base`) */
	readonly tier: AheadOfBaseTier;
}

export interface WorktreeSummary {
	/** The repository path in {@link getRepositoryKey} form */
	readonly repoPath: string;
	/** The checked-out branch; `undefined` when detached (or unborn with no name) */
	readonly branch: string | undefined;
	readonly detached: boolean;
	/** HEAD's commit; `undefined` when HEAD has no commit yet */
	readonly sha: string | undefined;
	readonly upstream: WorktreeSummaryUpstream | undefined;
	/** Commits ahead of the upstream; 0 without one */
	readonly ahead: number;
	/** Commits behind the upstream; 0 without one */
	readonly behind: number;
	/** Whether there is any staged, unstaged or untracked (non-ignored) change */
	readonly dirty: boolean;
	/**
	 * How far the branch — or a detached HEAD, measured against the default branch — is past its base; `undefined` when
	 * unsupported or there is no base
	 */
	readonly base: WorktreeSummaryBase | undefined;
	/**
	 * Full ref names whose movement can change {@link base}, as `getAheadOfBase` reports them (see
	 * `AheadOfBase.dependsOn`) — given with or without a base, so a watcher also learns when one appears. Empty when
	 * the base isn't read (an unborn HEAD with no name, or a provider without `getAheadOfBase`), and when the base read
	 * failed with no earlier list for this HEAD (the first read, or the one after a checkout).
	 */
	readonly baseDependsOn: readonly string[];
	/**
	 * The latest recompute failed (worktree gone, lock contention, git past its time limit); the other fields hold the
	 * last values read. Also set while only the base read failed, until a read of the base succeeds: the other fields
	 * are fresh, and `base` and `baseDependsOn` are their last values, or `undefined` and empty if the branch changed.
	 * Such a base is read again at once when something it depends on changes, and otherwise with the next change only
	 * once a wait since the failure is over, which doubles with each failure in a row.
	 */
	readonly stale: boolean;
}

export interface WorktreeSummarySnapshot {
	readonly summary: WorktreeSummary;
	/**
	 * When {@link WorktreeSummary.dirty} was read (`Date.now()` as the read started), for a worktree without a
	 * subscription, whose working tree nothing watches, or a subscribed one still showing such a read's (see
	 * {@link WorktreeSummarySubscription.dirtyReadAt}); `undefined` for a subscribed worktree whose summary follows its
	 * working tree
	 */
	readonly dirtyReadAt: number | undefined;
}

export interface WorktreeSummarySubscribeOptions {
	/** Debounce for repo (`.git`) changes this subscriber asks of the watch session; the shortest across subscribers wins */
	readonly delayMs?: number;
	/** Cap on how long continuous repo activity can defer a recompute; `Infinity` means no cap */
	readonly maxWaitMs?: number;
	/** Debounce for working-tree changes this subscriber asks of the watch session */
	readonly workingTreeDelayMs?: number;
	/** Cap on how long continuous working-tree activity can defer a recompute; `Infinity` means no cap */
	readonly workingTreeMaxWaitMs?: number;
}

export interface WorktreeSummarySubscription extends UnifiedDisposable {
	/** The latest summary; `undefined` until the first read succeeds, or after disposal */
	readonly current: WorktreeSummary | undefined;
	/**
	 * When {@link current}'s dirty flag was read, while it's still the one a read without a subscription found: the
	 * working-tree watch reads it once live. `undefined` once the summary follows its working tree, or after disposal
	 */
	readonly dirtyReadAt: number | undefined;
	/**
	 * Fires when the summary's value changes, and with the same summary when a dirty flag kept from a read without a
	 * subscription is read again (see {@link dirtyReadAt})
	 */
	readonly onDidChange: Event<WorktreeSummary>;
}

export interface WorktreeSummaryServiceOptions {
	readonly watchService: RepositoryWatchService;
	readonly getRepository: (repoPath: string) => RepositoryService | undefined;
	/**
	 * Fires as core writes a branch's merge target or base, before the store's promise resolves; the summary re-reads
	 * that branch's stored values then, so a `getSummary` right after an awaited store sees the new base
	 */
	readonly onDidChangeMergeTargets?: Event<MergeTargetsChangeEvent>;
	/**
	 * Maps a worktree path to the repository common path that {@link onDidChangeMergeTargets} events carry; only that
	 * repository's summaries react. Without it, or when it returns `undefined`, every summary reacts.
	 */
	readonly getCommonPath?: (repoPath: string) => string | undefined;
	/**
	 * Reads a path's modification time (ms) and size; `undefined` when it doesn't exist, and a rejection means unknown.
	 * With it, a read of a worktree without a subscription re-reads the dirty flag only when the worktree's index file
	 * moved since the last one (or when asked to); without it, on every such read.
	 */
	readonly stat?: (path: string) => Promise<{ readonly mtime: number; readonly size: number } | undefined>;
	/**
	 * For tests only; production never passes it. Called whenever the base re-measure, or the base carried past a commit
	 * (`getAheadOfBaseAfterCommit`), answers in place of a full base read, with that answer and what a full
	 * `getAheadOfBase` of the same branch answers right after (`undefined` when that rejects or the provider has none),
	 * so a test can fail where the shortcut keeps an answer the full read would not. The summary keeps the shortcut's
	 * answer either way. The full read goes through the same provider and caches as the shortcut, so it checks the
	 * shortcut's reasoning, not whether those caches are current. The callback should record a mismatch for the test to
	 * fail on rather than throw: a throw is taken for a failed base read. Unset, it costs one check of the option.
	 */
	readonly verifyBaseRemeasure?: (remeasured: AheadOfBase, full: AheadOfBase | undefined) => void;
	/**
	 * Reads a subscribed worktree's dirty flag from `getStatus({ untracked: 'normal', reuseGeneration: true })` rather
	 * than `hasWorkingChanges`. Only for a host that reads that same status on every working-tree change, so the two
	 * share one `git status`; otherwise each change costs a full status where `git diff --quiet HEAD` exits early. It
	 * needs the provider's status clock advanced by {@link watchService}'s working-tree changes, as
	 * `createCliGitService` does. A worktree whose working tree isn't reliably watched
	 * (`RepositoryWatchService.isWorkingTreeWatched`) is read without a status, since none can be shared. Off by default.
	 * Reads without a status then count a submodule holding only untracked files as dirty, as the status does.
	 */
	readonly dirtyFromStatus?: boolean;
}

/** Read groups, as bit flags so a pending set is a number rather than an allocation per event */
const dirtyField = 1;
const branchField = 2;
const baseField = 4;
/** Re-reads only the stored values the base read consults, and the base itself only when they changed */
const baseKeysField = 8;
/** Re-reads the provider's Git config inputs before deciding whether the base needs a refresh */
const baseConfigField = 16;
/**
 * Refreshes the base after only refs it depends on moved, each named exactly (in {@link SummaryEntry.baseMoves}): when
 * the base's own ref just moved forward, it is re-measured rather than resolved again. {@link baseField} overrides it.
 */
const baseMoveField = 32;
/**
 * Checks the summary against what a probe finds now, for a change that may have moved one of its refs without naming it
 * (a packed-refs rewrite, a ref directory, an overflow or a poll): HEAD, the upstream and the counts against it as
 * `getBranch` answers them, and the refs the base depends on against the tips it was read from (see {@link ReadTips});
 * reads the groups that moved, as an unwatched read would — everything when HEAD's branch or commit did — and nothing
 * when none did
 */
const tipCheckField = 64;
/** Every group a full read covers — a base read refreshes the {@link BaseKeys} snapshot itself */
const allFields = dirtyField | branchField | baseField;

// Shared config and ref changes reach every checkout of a repository together; bound that repository's Git fan-out so
// input can keep moving. Per repository, so a burst in one, or reads hung in it, never holds up another's.
const maxConcurrentReadsPerRepository = 4;
// And across repositories, so a start (or an overflow rescan) over many of them never runs four reads for each at once.
// Each read runs a couple of git processes side by side, so eight leave most of the process queue to foreground
// commands and the CPU to the host; a hung read still frees its slot once git's command timeout ends it.
const maxConcurrentReads = 8;
// Worktrees without a subscription whose last read is kept to answer from: a host listing more than this re-reads the
// least recently asked in full
const maxUnwatchedReads = 256;
// How long a newly subscribed worktree serves its saved dirty flag waiting for its working-tree watch to go live; past
// it, the flag is read without the rescan, so a provider that promised a start that never comes can't leave it
// unconfirmed
const maxDeferredDirtyMs = 10_000;
// SEE: @parcel/watcher 2.6.0 `src/Event.hh` drops a path created and deleted in one batch; `src/Debounce.cc` closes a
// batch within 550 ms (`MAX_WAIT_TIME` 500 plus one `MIN_WAIT_TIME` 50 wait)
const untrackedDirtyRecheckMs = 1_000;
// How long after a base read fails the next change of any group reads it again, doubling with each failure in a row up
// to the cap, so a failure that lasts (a count past git's time limit) isn't rerun, holding a read slot, with every file
// save; a change to what the base depends on retries it at once. No timer retries it on its own
const minBaseRetryDelayMs = 5_000;
const maxBaseRetryDelayMs = 5 * 60_000;
// A shortcut keeping the base (the re-measure after a base move, the carry past a commit) is proven only from the answer
// before it, so one already wrong (a fallback past a failed read, a reflog expired under it) would be kept through
// every later commit and move. Past either bound below, the event that would take a shortcut reads the base in full.
// Minutes, so a burst of commits or fetches still takes the shortcuts while a wrong answer can't outlast a short pause
const maxCarriedBaseAgeMs = 5 * 60_000;
// One full read in this many still saves nearly every read for a worktree committing every few seconds
const maxCarriedBaseAnswers = 20;

/** The clock a failed base read's wait, and the age of a base kept by a shortcut, are read from; exported for testing */
export const baseRetryClock = { now: (): number => Date.now() };

const emptyRefs: readonly string[] = Object.freeze([]);
const noRemotes: ReadonlySet<string> = new Set();

/**
 * The current branch's stored merge targets (user, detected) and recorded base, as `getAheadOfBase` consults them.
 * A detached HEAD has no stored values, so it holds {@link noBaseKeys}.
 */
type BaseKeys = readonly [string | undefined, string | undefined, string | undefined];

const noBaseKeys: BaseKeys = [undefined, undefined, undefined];

/**
 * The provider's Git config inputs to the base as one read found them: its entries (see
 * `getAheadOfBaseConfigEntries`), or the opaque key of a provider without them
 */
type BaseConfig = readonly (readonly [key: string, value: string | undefined])[] | string;

interface ReadResult {
	readonly summary: WorktreeSummary;
	readonly baseKeys: BaseKeys | undefined;
	readonly baseConfigKey: string | undefined;
	/** The default branch the base read resolved (see `AheadOfBase.defaultBranch`); `undefined` when unknown */
	readonly baseDefaultBranch: string | null | undefined;
	/**
	 * The base's last full read as of this read; `undefined` when unknown, after a failed base read, or after one that
	 * fell back past a failed read inside it (see `AheadOfBase.provisional`), none of which a shortcut answers from
	 */
	readonly baseFullRead: BaseFullRead | undefined;
	/** Why the base read failed when the rest of the summary was read; the summary is then stale */
	readonly baseError: unknown;
	/** When the dirty read started; `undefined` when dirty wasn't read but kept from `previous` */
	readonly dirtyReadAt: number | undefined;
	readonly dirtyUntrackedOnly: boolean | undefined;
	/** The read groups it read, as widened along the way */
	readonly fields: number;
}

/**
 * Probes a subscribed read's inputs once its dirty read started, and before its branch and base reads, given the groups
 * due and the refs the base depends on that moved; returns them as the probe widened them, with HEAD as it read it
 * (absent when it didn't), which the branch read then takes, and the refs it found (absent when it failed)
 */
type ReadProbe = (
	fields: number,
	baseMoves: ReadonlySet<string> | undefined,
) => Promise<{
	readonly fields: number;
	readonly baseMoves: ReadonlySet<string> | undefined;
	readonly head?: { readonly branch: GitBranch | undefined };
	readonly refs?: ProbedRefs;
}>;

/**
 * The tips a subscribed worktree's summary was read from, taken by a probe just before its base was last read, so a
 * change landing during a read leaves them looking older than the disk and the next tip check reads what it moved. HEAD,
 * the upstream and the counts against it aren't kept: the summary itself, read from `getBranch`, has them for a tip
 * check to compare.
 */
interface ReadTips {
	/**
	 * What each ref the base depends on was as of the last base read, failed or not (see {@link getBaseInput});
	 * `undefined` when unknown (a base read no probe came before)
	 */
	readonly base: ReadonlyMap<string, string | null | undefined> | undefined;
}

/** When a base whose read failed is next read with a change of any group, and the wait that led there */
interface BaseRetry {
	readonly at: number;
	readonly delay: number;
}

/**
 * When the base was last read in full (by `getAheadOfBase`, not a shortcut), and how many shortcut answers were kept
 * since; a shortcut answers only while both are inside their bounds (see {@link getCarriableBaseRead})
 */
interface BaseFullRead {
	readonly at: number;
	readonly answers: number;
	/** The commit the kept answer was measured from (see `AheadOfBase.measuredFrom`), for the next shortcut */
	readonly measuredFrom: string | undefined;
}

/**
 * What an unwatched read was read from, taken just before it, so a change landing during the read leaves these looking
 * older than the disk and the next read re-reads what it moved. All of it comes from core's caches, which the `.git`
 * watch drops on a HEAD or ref change, or from one stat.
 */
interface UnwatchedInputs {
	/** HEAD as `getBranch` answered it: the branch (`undefined` when detached), detached, and HEAD's commit */
	readonly branch: string | undefined;
	readonly detached: boolean;
	readonly sha: string | undefined;
	/** The upstream's short name, which a `.git/config` write can change without moving any ref */
	readonly upstream: string | undefined;
	/**
	 * The upstream's tips as a remote-tracking and as a local branch, since its short name doesn't say which; `undefined`
	 * without an upstream
	 */
	readonly upstreamTips: string | undefined;
	/**
	 * The tip of each ref the base depends on, or for a remote's `HEAD` symref the ref it points at (see
	 * {@link getBaseInput}); `undefined` for one that doesn't exist, which counts as unchanged only while it stays out,
	 * and `null` for one that couldn't be read, which never does
	 */
	readonly baseTips: ReadonlyMap<string, string | null | undefined>;
	/** The size and modification time of the worktree's index file; `undefined` when unknown (no stat, or it failed) */
	readonly index: string | undefined;
}

/** The last read of a worktree without a subscription, answered from until its inputs move */
interface UnwatchedRead {
	readonly result: ReadResult;
	readonly dirtyReadAt: number;
	readonly inputs: UnwatchedInputs;
	/** Read groups due on the next read whatever the inputs say: core's own write of the branch's merge target or base */
	due: number;
	/** When its base, if stale, is read again whatever the inputs say (see {@link isBaseRetryDue}) */
	readonly baseRetry: BaseRetry | undefined;
}

/** What a probe finds of the refs (see {@link probeRefs}) */
interface ProbedRefs {
	/** The ref tips' commits by full name (see {@link getTipsByName}) */
	readonly tips: ReadonlyMap<string, string>;
	/** Where the `HEAD` symref of each remote it read points, by remote name (see {@link readRemoteHeads}) */
	readonly remoteHeads: Map<string, string | null | undefined>;
}

/** What an unwatched read finds of its inputs before it reads */
interface UnwatchedProbe extends ProbedRefs {
	/** HEAD as `getBranch` answered it */
	readonly current: GitBranch | undefined;
	readonly branch: string | undefined;
	readonly detached: boolean;
	readonly sha: string | undefined;
	readonly upstream: string | undefined;
	readonly index: string | undefined;
}

/** A read of a worktree without a subscription, which concurrent callers share */
class UnwatchedFlight {
	readonly abort = new AbortController();
	/** Callers waiting for it; the read is aborted once none is */
	callers = 0;
	/** Read groups made due while it ran, carried into what it stores */
	due = 0;
	readonly promise: Promise<UnwatchedRead>;

	constructor(
		readonly key: string,
		/** Whether it re-reads the dirty flag whatever its inputs say; a caller asking for that joins only such a read */
		readonly probeDirty: boolean,
		/** Set once no caller waits any longer (or the service is disposed), which aborts the read */
		public disposed: boolean,
		read: (flight: UnwatchedFlight) => Promise<UnwatchedRead>,
	) {
		// A turn later, once the caller registered it: a read failing before its first await must still find itself the
		// registered one, to drop the last read
		this.promise = Promise.resolve().then(() => read(this));
		// Callers race it against their own cancellation, so once every one gave up its rejection has no other handler
		this.promise.catch(noop);
	}
}

interface SummaryEntry {
	readonly key: string;
	/**
	 * The repository's common git directory, which keys its read slots; set once the watch starts, and kept after the
	 * last subscriber leaves, since a read still in flight then frees the slots it took under it
	 */
	slotsKey: string | undefined;
	/** Aborted when the last subscriber leaves, cancelling any in-flight read */
	readonly abort: AbortController;
	readonly subscribers: Set<SummarySubscription>;
	handle: WatchHandle | undefined;
	/** The timing-neutral listening subscriptions and their event listeners */
	listeners: UnifiedDisposable[] | undefined;
	value: WorktreeSummary | undefined;
	/**
	 * The last read without a subscription, which the first run starts from; never answered, since its dirty flag
	 * doesn't follow the working tree
	 */
	seed: WorktreeSummary | undefined;
	/**
	 * When the value's dirty flag was read, while it is still the saved read's (see `queueSeedStart`); `undefined` once
	 * the value follows the working tree
	 */
	dirtyReadAt: number | undefined;
	/** Reads the saved read's dirty flag should the working-tree watch not go live in {@link maxDeferredDirtyMs} */
	dirtyReadTimer: ReturnType<typeof setTimeout> | undefined;
	untrackedDirtyRecheckDue: boolean;
	untrackedDirtyRecheckTimer: ReturnType<typeof setTimeout> | undefined;
	/** The stored base values as of the last base read; a `gk` config change re-reads the base only when they differ */
	baseKeys: BaseKeys | undefined;
	/**
	 * The config inputs the last base read consulted, as of just before it (see {@link getBaseConfigKey}); a config
	 * change re-reads the base only when they differ
	 */
	baseConfigKey: string | undefined;
	/** The default branch the last base read resolved, for a re-measure to check; `undefined` when unknown */
	baseDefaultBranch: string | null | undefined;
	/** The base's last full read, as of the value (or the saved read), see {@link ReadResult.baseFullRead} */
	baseFullRead: BaseFullRead | undefined;
	/** The tips the value (or the saved read) was read from, for a tip check; `undefined` before any were taken */
	tips: ReadTips | undefined;
	/** Why the latest read failed while there was no value to keep */
	error: Error | undefined;
	/**
	 * The read groups of the value (or the saved read) that aren't fresh: every one after a failed read, which the next
	 * run reads in full, and only {@link baseField} after a failed base read, which the next run reads only when due
	 * (see {@link isBaseRetryDue})
	 */
	staleFields: number;
	/** When a stale base is read again whatever the run's groups; `undefined` when the last base read succeeded */
	baseRetry: BaseRetry | undefined;
	/** Read groups due on the next run */
	pending: number;
	/** The refs the base depends on that moved, by name, for a pending {@link baseMoveField} */
	baseMoves: Set<string> | undefined;
	/** The active run (or the start-up, which ends in one); cleared in the same turn the loop sees nothing pending */
	running: Promise<void> | undefined;
	disposed: boolean;
}

class SummarySubscription implements WorktreeSummarySubscription {
	private readonly emitter = new Emitter<WorktreeSummary>();
	/** Listener-less session subscriptions that carry this subscriber's timing into the session */
	private timing: UnifiedDisposable[] | undefined;
	private disposed = false;

	constructor(
		private readonly entry: SummaryEntry,
		private readonly options: WorktreeSummarySubscribeOptions | undefined,
		private readonly onDispose: (subscription: SummarySubscription) => void,
	) {}

	get current(): WorktreeSummary | undefined {
		return this.disposed ? undefined : this.entry.value;
	}

	get dirtyReadAt(): number | undefined {
		// Nothing to date before the first value
		return this.disposed || this.entry.value == null ? undefined : this.entry.dirtyReadAt;
	}

	get onDidChange(): Event<WorktreeSummary> {
		return this.emitter.event;
	}

	[Symbol.dispose](): void {
		this.dispose();
	}

	dispose(): void {
		if (this.disposed) return;

		this.disposed = true;
		if (this.timing != null) {
			for (const d of this.timing) {
				d.dispose();
			}
			this.timing = undefined;
		}
		this.emitter.dispose();
		this.onDispose(this);
	}

	attach(session: RepositoryWatchSession): void {
		if (this.disposed || this.timing != null) return;

		this.timing = [
			session.subscribe({ delayMs: this.options?.delayMs, maxWaitMs: this.options?.maxWaitMs }),
			session.subscribeToWorkingTree({
				delayMs: this.options?.workingTreeDelayMs,
				maxWaitMs: this.options?.workingTreeMaxWaitMs,
			}),
		];
	}

	fire(summary: WorktreeSummary): void {
		this.emitter.fire(summary);
	}
}

/**
 * A cached, change-notifying summary of each subscribed worktree — its branch, upstream and ahead/behind, whether it
 * has working changes, and how far it is past its base — kept current by the repository watch layer.
 *
 * **Lifecycle.** Entries are per repository key and ref-counted across {@link subscribe} calls. The first subscriber
 * starts watching the worktree and reads everything, or, for a worktree last read without a subscription, starts from
 * that read: it re-reads the groups whose inputs moved since, by the same rules as such a read, and always `dirty` —
 * unless its working-tree watch is still starting, when the rescan that watch owes reads it, and the summary keeps the
 * saved read's flag, with its `dirtyReadAt`, until then. The last one to leave aborts any in-flight read, releases the
 * watch and drops the value. Each subscriber's timing options join the watch session's cadence (the shortest wins);
 * the service's own listening subscriptions never constrain it.
 *
 * **Field-scoped recompute.** The summary is read in three groups — `dirty` (working changes), `branch` (branch,
 * HEAD's commit, upstream, ahead/behind) and `base` (ahead of base, the base's tip, and the refs it depends on) — and
 * an event recomputes only the groups it can affect: a working-tree edit, an index or ignore-rule change reads only
 * `dirty`; the upstream moving reads only `branch`; a ref the base depends on reads only `base`, and when the refs that
 * moved are named and include the base's own ref, as a fetch names them, the provider first tries re-measuring the
 * base from the previous one (one count per worktree when it only moved forward); a `gk` config change
 * (mostly bookkeeping writes to the shared `.git/gk/config`), or core's own write of the branch's merge target or
 * base, re-reads the branch's stored merge targets and recorded base, and reads `base` only when one of them changed;
 * a `.git/config` change reads `branch` and the provider's config inputs to the base (one cached read shared by the
 * repository's checkouts, or one per checkout where config can differ by checkout), and reads `base` only when the
 * inputs its last base read consulted (every branch's tracking but those of branches it didn't depend on), the stored
 * values, HEAD's commit or the upstream changed, unless it was confined to the
 * `branch.<name>` sections of branches the summary neither is on, tracks nor bases on (its `configBranches`), which
 * reads nothing; the checked-out branch moving, or a HEAD change, reads all of them. A change that may have moved one
 * of those refs without naming it (a packed-refs rewrite, as deleting a packed branch makes, a ref directory, an
 * overflow or a poll) first checks HEAD, the upstream and the counts against it as core's cached `getBranch` answers
 * them, and the tips the base was read from against core's cached ref list, both shared by the repository's
 * checkouts, and reads only the groups that moved, by the same rules — nothing when none did.
 * Stash, unrelated tags and branches, and the like read nothing. One run is in flight per worktree at a time, at most
 * four per repository (the worktrees sharing a common git directory), and at most eight across the service. Runs take turns first come, first
 * served, except that one whose repository is at its cap lets later runs of other repositories go first, so a burst in
 * one repository never delays another's reads: events while a run waits for its turn join it, and events during a run
 * are merged into a single follow-up run.
 *
 * **Value-change-only notification.** {@link WorktreeSummarySubscription.onDidChange} and {@link onDidChangeSummary}
 * fire only when some field's value differs from the previous summary — a recompute that reads the same answer is
 * silent, so a consumer can re-render on every event without diffing. A failed recompute keeps the last values and
 * sets `stale` (firing once); the next successful one clears it, reading every group. A failed read of only the base
 * keeps the rest and leaves the next events to read what they map to: the base again at once when what it depends on
 * changed (a ref, HEAD, its stored values or config inputs), and else only once a wait since the failure is over,
 * doubling with each failure in a row; until a base read succeeds, `stale` stays set. A summary still showing the
 * dirty flag of a read without a subscription fires again, unchanged, once that flag is read again (its `dirtyReadAt`
 * cleared).
 *
 * **Worktrees without a subscription.** {@link getSummary} and {@link getSummarySnapshot} answer one from its last read
 * (kept for the {@link maxUnwatchedReads} most recently asked), re-reading only the groups whose inputs moved since:
 * HEAD's branch or commit reads all of them; the upstream's tip, or its name, reads `branch`; a ref the base depends on
 * (where a remote's `HEAD` symref points, for one) reads `base`, re-measured from the previous one where that can
 * answer; the config inputs its base read consulted read `branch` and the base when they changed; and the worktree's
 * index file reads `dirty`. The inputs come from core's caches, so nothing moved means no git at all; only a `.git`
 * watch of the worktree (or core's own writes) keeps them current, so a host must watch the `.git` of a worktree it
 * asks about this way for others' changes to show. Its working tree is unwatched, so an edit that leaves the index
 * alone goes unseen until `dirty` is read again: the snapshot says when that was, and `probeDirty` reads it anyway.
 * Concurrent reads of a worktree share one, and take no read slot: each is a caller's foreground read, which never
 * waits behind subscribed worktrees' runs. A first subscriber takes over the last read.
 */
export class WorktreeSummaryService implements UnifiedDisposable {
	private readonly _onDidChangeSummary = new Emitter<WorktreeSummary>();
	/**
	 * Fires when the summary of any subscribed worktree changes value, and with the same summary when a dirty flag kept
	 * from a read without a subscription is read again (see {@link WorktreeSummarySubscription.dirtyReadAt})
	 */
	get onDidChangeSummary(): Event<WorktreeSummary> {
		return this._onDidChangeSummary.event;
	}

	private readonly entries = new Map<string, SummaryEntry>();
	/** Reads running for each repository, by its slots key; a repository with none has no entry */
	private readonly activeReadsByRepository = new Map<string, number>();
	private activeReads = 0;
	/** Entries waiting for a read slot, oldest first */
	private readonly readWaiters = new Map<SummaryEntry, (acquired: boolean) => void>();
	/** The last read of each worktree without a subscription, by repository key */
	private readonly unwatchedReads = new LruMap<string, UnwatchedRead>(maxUnwatchedReads);
	/** The read in flight for each worktree without a subscription, by repository key */
	private readonly unwatchedFlights = new Map<string, UnwatchedFlight>();
	private readonly watchService: RepositoryWatchService;
	private readonly getRepository: (repoPath: string) => RepositoryService | undefined;
	private readonly getCommonPath: ((repoPath: string) => string | undefined) | undefined;
	private readonly stat: WorktreeSummaryServiceOptions['stat'];
	private readonly verifyBaseRemeasure: WorktreeSummaryServiceOptions['verifyBaseRemeasure'];
	private readonly dirtyFromStatus: boolean;
	private readonly mergeTargetsListener: UnifiedDisposable | undefined;
	private _disposed = false;

	constructor(options: WorktreeSummaryServiceOptions) {
		this.watchService = options.watchService;
		this.getRepository = options.getRepository;
		this.getCommonPath = options.getCommonPath;
		this.stat = options.stat;
		this.verifyBaseRemeasure = options.verifyBaseRemeasure;
		this.dirtyFromStatus = options.dirtyFromStatus ?? false;
		this.mergeTargetsListener = options.onDidChangeMergeTargets?.(e => this.onMergeTargetsChanged(e));
	}

	[Symbol.dispose](): void {
		this.dispose();
	}

	dispose(): void {
		if (this._disposed) return;

		this._disposed = true;
		for (const resolve of this.readWaiters.values()) {
			resolve(false);
		}
		this.readWaiters.clear();
		for (const flight of this.unwatchedFlights.values()) {
			flight.disposed = true;
			flight.abort.abort();
		}
		this.unwatchedFlights.clear();
		this.unwatchedReads.clear();
		this.mergeTargetsListener?.dispose();
		for (const entry of [...this.entries.values()]) {
			for (const subscription of [...entry.subscribers]) {
				subscription.dispose();
			}
		}
		this.entries.clear();
		this._onDidChangeSummary.dispose();
	}

	/**
	 * Subscribes to a worktree's summary, starting to watch and read it if this is its first subscriber: from its last
	 * read without a subscription, if any, re-reading the groups whose inputs moved since and the dirty flag — at once,
	 * or, while its working-tree watch is still starting, as that watch goes live
	 */
	subscribe(repoPath: string, options?: WorktreeSummarySubscribeOptions): WorktreeSummarySubscription {
		const key = getRepositoryKey(repoPath);

		let entry = this._disposed ? undefined : this.entries.get(key);
		const isNew = entry == null;
		if (entry == null) {
			entry = createEntry(key);
			if (this._disposed) {
				entry.disposed = true;
			} else {
				this.entries.set(key, entry);
			}
		}

		const target = entry;
		const subscription = new SummarySubscription(target, options, s => this.release(target, s));
		target.subscribers.add(subscription);

		if (isNew) {
			if (!target.disposed) {
				// The start takes over the last unwatched read, and a read still in flight no longer stores one
				this.unwatchedFlights.delete(key);
				target.running = this.start(target);
			}
		} else if (target.handle != null) {
			subscription.attach(target.handle.session);
			// A first read cut short: no git event may come to read it again (see `getSubscribedSummary`)
			if (target.running == null && target.value == null && isCancellationError(target.error)) {
				this.queue(target, allFields);
			}
		} else if (target.running == null && !target.disposed) {
			// The start failed (no repository or git directory yet); a new subscriber retries it
			target.running = this.start(target);
		}

		return subscription;
	}

	/**
	 * Returns a worktree's summary. For a subscribed worktree, the cached value — after waiting for any run in flight
	 * or pending; it rejects with the read's error when there is still no value, after one more read when git ran out
	 * of time or the start failed. Otherwise the last read of it, re-reading what moved since (see {@link getSummarySnapshot}).
	 */
	async getSummary(repoPath: string, cancellation?: AbortSignal): Promise<WorktreeSummary> {
		const key = getRepositoryKey(repoPath);
		const entry = this.entries.get(key);
		if (entry == null) return (await this.getUnwatchedSnapshot(key, false, cancellation)).summary;

		return this.getSubscribedSummary(entry, cancellation);
	}

	/**
	 * Returns a worktree's summary, with when its dirty flag was read. A subscribed worktree answers as
	 * {@link getSummary} does, with `dirtyReadAt` `undefined` once its summary follows its working tree, and until then
	 * the saved read's (see {@link WorktreeSummarySubscription.dirtyReadAt}), which `probeDirty` reads again. Any other
	 * answers from its last read, re-reading only the groups whose inputs moved since (no git when none did), and in
	 * full the first time, or after a failed read; a base that failed to read is read again as a subscribed worktree's
	 * is (see {@link WorktreeSummary.stale}). Its working tree is unwatched, so the dirty flag is re-read
	 * only when the index file moved, or with `probeDirty`; a rejection drops the last read, unless the read was cut
	 * short, which says nothing against it. Its inputs are core's cached answers, which only a `.git` watch of the
	 * worktree (or core's own writes) keeps current.
	 */
	async getSummarySnapshot(
		repoPath: string,
		options?: { probeDirty?: boolean; cancellation?: AbortSignal },
	): Promise<WorktreeSummarySnapshot> {
		const key = getRepositoryKey(repoPath);
		const entry = this.entries.get(key);
		if (entry == null) return this.getUnwatchedSnapshot(key, options?.probeDirty ?? false, options?.cancellation);

		return this.getSubscribedSnapshot(entry, options?.probeDirty ?? false, options?.cancellation);
	}

	private async getSubscribedSnapshot(
		entry: SummaryEntry,
		probeDirty: boolean,
		cancellation: AbortSignal | undefined,
	): Promise<WorktreeSummarySnapshot> {
		let summary = await this.getSubscribedSummary(entry, cancellation);
		// Asked for, a dirty flag kept from the saved read is read now rather than once the watch goes live. Looked at
		// after the wait, since the start decides to keep it only once it probed
		if (probeDirty && entry.dirtyReadAt != null) {
			this.queue(entry, dirtyField);
			summary = await this.getSubscribedSummary(entry, cancellation);
		}
		return { summary: summary, dirtyReadAt: entry.dirtyReadAt };
	}

	/**
	 * A first read cut short (git ran past its time limit, or was killed) says nothing about the worktree, and no git
	 * event may come to read it again, so each reader reads once more, joining a read in flight, before getting its
	 * error, and so does each new subscriber. Only they cause this: reads of a worktree run one at a time, each bounded
	 * by the time limit and holding a read slot. A start that failed has no watch for an event to come from, however it
	 * failed, so it gets the same.
	 */
	private async getSubscribedSummary(
		entry: SummaryEntry,
		cancellation: AbortSignal | undefined,
	): Promise<WorktreeSummary> {
		let summary = await this.waitForValue(entry, cancellation);
		if (summary != null) return summary;

		if (isCancellationError(entry.error) || entry.handle == null) {
			if (cancellation?.aborted) throw new CancellationError();

			if (entry.running == null) {
				if (entry.handle == null) {
					entry.running = this.start(entry);
				} else {
					this.queue(entry, allFields);
				}
			}
			summary = await this.waitForValue(entry, cancellation);
			if (summary != null) return summary;
		}

		throw entry.error ?? new Error(`No summary available for '${entry.key}'`);
	}

	/** The value once any run in flight or pending is done, `undefined` when it has none */
	private async waitForValue(
		entry: SummaryEntry,
		cancellation: AbortSignal | undefined,
	): Promise<WorktreeSummary | undefined> {
		if (entry.running != null) {
			await (cancellation != null ? raceWithSignal(entry.running, cancellation) : entry.running);
		}
		if (entry.disposed) throw new CancellationError();

		return entry.value;
	}

	/** Joins the read in flight for `key`, or starts one; the read is aborted only once no caller waits for it */
	private async getUnwatchedSnapshot(
		key: string,
		probeDirty: boolean,
		cancellation: AbortSignal | undefined,
	): Promise<WorktreeSummarySnapshot> {
		if (cancellation?.aborted) throw new CancellationError();

		let flight = this.getJoinableFlight(key);
		if (probeDirty) {
			// A read that won't re-read the dirty flag can't answer a caller that asked for it; wait it out, then read
			// again
			while (flight != null && !flight.probeDirty) {
				const waited = flight;
				try {
					await (cancellation != null ? raceWithSignal(waited.promise, cancellation) : waited.promise);
				} catch (ex) {
					if (cancellation?.aborted) throw ex;
				}
				flight = this.getJoinableFlight(key);
				// Settled, though its callers haven't all let go of it yet
				if (flight === waited) {
					flight = undefined;
				}
			}

			// A subscription that started meanwhile answers instead, its summary following the working tree
			const entry = this.entries.get(key);
			if (entry != null) return this.getSubscribedSnapshot(entry, true, cancellation);
		}

		if (flight == null) {
			flight = new UnwatchedFlight(key, probeDirty, this._disposed, f => this.readUnwatched(f));
			if (!this._disposed) {
				this.unwatchedFlights.set(key, flight);
			}
		}

		const current = flight;
		current.callers++;
		try {
			const read = await (cancellation != null ? raceWithSignal(current.promise, cancellation) : current.promise);
			return { summary: read.result.summary, dirtyReadAt: read.dirtyReadAt };
		} finally {
			current.callers--;
			// Settled, or every caller gave up; either way a later caller starts a read of its own. Aborted even once
			// another read or a subscription took its place, which no caller waits on any longer
			if (current.callers === 0) {
				if (this.unwatchedFlights.get(key) === current) {
					this.unwatchedFlights.delete(key);
				}
				current.disposed = true;
				current.abort.abort();
			}
		}
	}

	/**
	 * The read in flight for `key`, unless core wrote a merge target or base while it ran: it may have read the stored
	 * values before the write, and a caller after an awaited write sees them, as one of a subscribed worktree does
	 */
	private getJoinableFlight(key: string): UnwatchedFlight | undefined {
		const flight = this.unwatchedFlights.get(key);
		return flight?.due === 0 ? flight : undefined;
	}

	private async readUnwatched(flight: UnwatchedFlight): Promise<UnwatchedRead> {
		const { key } = flight;
		const signal = flight.abort.signal;
		if (flight.disposed) throw new CancellationError();

		// A failed read isn't kept, so a stale one is stale only for its base, which is read again by the same rule as a
		// subscribed worktree's (see `run`)
		const last = this.unwatchedReads.get(key);

		try {
			const repo = this.getRepository(key);
			if (repo == null) throw new Error(`No repository found for '${key}'`);

			// Core drops every remote's cached `HEAD` symref on any ref change, so after the first read only those the
			// base depends on are read, unless the base is read again
			const headRemotes = last != null ? getHeadRemotes(last.result.summary.baseDependsOn) : undefined;
			const probe = await this.probeUnwatched(repo, headRemotes, true, signal);
			if (flight.disposed) throw new CancellationError();

			let fields: number;
			let baseMoves: Set<string> | undefined;
			if (last == null) {
				// The config inputs too, so a later base move can be re-measured against the key they had
				fields = allFields | baseConfigField;
			} else {
				({ fields, baseMoves } = await getMovedFields(repo, last, probe, flight.probeDirty, signal));
				if (flight.disposed) throw new CancellationError();

				if (last.result.summary.stale && isBaseRetryDue(last.baseRetry)) {
					fields |= baseField;
				}
				if (fields === 0) {
					this.unwatchedReads.touch(key);
					return last;
				}
			}

			// A base read can come to depend on any remote's `HEAD`, so the rest are read too, before it like the other
			// inputs
			if (headRemotes != null && (fields & (baseField | baseKeysField | baseConfigField | baseMoveField)) !== 0) {
				await readRemoteHeads(repo, probe.remoteHeads, undefined, signal);
				if (flight.disposed) throw new CancellationError();
			}

			// No read slot: like the one-off read it replaces, this is a caller's foreground read, which never waits
			// behind subscribed worktrees' runs
			let result = await readSummary(
				repo,
				key,
				fields,
				last?.result.summary,
				last?.result.baseKeys,
				last?.result.baseConfigKey,
				last?.result.baseDefaultBranch,
				last?.result.baseFullRead,
				baseMoves,
				signal,
				this.verifyBaseRemeasure,
				last?.inputs.baseTips,
				probe,
				undefined,
				undefined,
				this.dirtyFromStatus,
			);

			// Keep the summary the caller already has when nothing in it changed
			const kept = last?.result.summary;
			if (kept != null && summariesEqual(kept, result.summary)) {
				result = { ...result, summary: kept };
			}
			const read: UnwatchedRead = {
				result: result,
				// Without a last read every group was read, dirty included
				dirtyReadAt: result.dirtyReadAt ?? last?.dirtyReadAt ?? Date.now(),
				inputs: toUnwatchedInputs(probe, result.summary),
				due: flight.due,
				baseRetry: getBaseRetry(last?.baseRetry, result),
			};
			if (this.unwatchedFlights.get(key) === flight && !this.entries.has(key)) {
				this.unwatchedReads.set(key, read);
			}
			return read;
		} catch (ex) {
			if (!isCancellationError(ex) && this.unwatchedFlights.get(key) === flight) {
				this.unwatchedReads.delete(key);
			}
			throw ex;
		}
	}

	/**
	 * Reads an unwatched read's inputs: cached answers but for the index file's stat (see {@link UnwatchedInputs}), with
	 * the `HEAD` symrefs of `remotes` (every remote's when `undefined`); without `statIndex`, the index is unknown
	 */
	private async probeUnwatched(
		repo: RepositoryService,
		remotes: ReadonlySet<string> | undefined,
		statIndex: boolean,
		signal: AbortSignal,
	): Promise<UnwatchedProbe> {
		const stat = statIndex ? this.stat : undefined;
		const [current, refs, gitDir] = await Promise.all([
			repo.branches.getBranch(undefined, undefined, signal),
			probeRefs(repo, remotes, signal),
			stat != null ? getGitDir(repo, signal) : undefined,
		]);

		let index: string | undefined;
		if (stat != null && gitDir != null) {
			try {
				const stats = await stat(joinPaths(gitDir.uri.fsPath, 'index'));
				index = stats != null ? `${stats.size}:${stats.mtime}` : '';
			} catch {
				index = undefined;
			}
		}

		const detached = current?.detached ?? false;
		return {
			current: current,
			branch: detached ? undefined : current?.name || undefined,
			detached: detached,
			sha: current?.sha,
			upstream: current?.upstream?.name,
			tips: refs.tips,
			remoteHeads: refs.remoteHeads,
			index: index,
		};
	}

	/**
	 * A subscribed run's {@link ReadProbe}, from cached answers: HEAD when the branch is due or a tip check is, the ref
	 * tips (kept in `probed`), and the `HEAD` symrefs of the remotes the base depends on when the base may be read or a
	 * tip check is due — every remote's for a first read, which can come to depend on any. A tip check widens `fields` as
	 * {@link getTipCheckFields} finds, and is read in full when the probe fails; any other probe that fails leaves
	 * the tips its groups read unknown.
	 */
	private async probeRead(
		repo: RepositoryService,
		previous: WorktreeSummary | undefined,
		tips: ReadTips | undefined,
		fields: number,
		baseMoves: ReadonlySet<string> | undefined,
		probed: { refs?: ProbedRefs },
		signal: AbortSignal,
	): Promise<Awaited<ReturnType<ReadProbe>>> {
		// Nothing to check against without a value, nor anything left to widen to with every group due
		const check = (fields & tipCheckField) !== 0 && previous != null && (fields & allFields) !== allFields;
		fields &= ~tipCheckField;

		const remotes =
			previous == null
				? undefined
				: check || (fields & (baseField | baseMoveField | baseKeysField | baseConfigField)) !== 0
					? getHeadRemotes(previous.baseDependsOn)
					: noRemotes;
		try {
			if (!check && (fields & branchField) === 0) {
				probed.refs = await probeRefs(repo, remotes, signal);
				return { fields: fields, baseMoves: baseMoves, refs: probed.refs };
			}

			const probe = await this.probeUnwatched(repo, remotes, false, signal);
			probed.refs = probe;
			const head = { branch: probe.current };
			if (!check) return { fields: fields, baseMoves: baseMoves, head: head, refs: probe };

			const moved = getTipCheckFields(probe, previous, tips);
			if (moved.baseMoves != null && baseMoves != null) {
				for (const ref of baseMoves) {
					moved.baseMoves.add(ref);
				}
			}
			return {
				fields: fields | moved.fields,
				baseMoves: moved.baseMoves ?? baseMoves,
				head: head,
				refs: probe,
			};
		} catch (ex) {
			// Cut short as well: a run reading the same things right after would only run past the limit again
			if (isCancellationError(ex)) throw ex;

			probed.refs = undefined;
			return { fields: check ? fields | allFields : fields, baseMoves: baseMoves };
		}
	}

	getResourceUsage(): ResourceUsage {
		return { 'worktreeSummary.entries.count': this.entries.size };
	}

	private async start(entry: SummaryEntry): Promise<void> {
		let gitDir: GitDir | undefined;
		try {
			gitDir = await this.getRepository(entry.key)?.config.getGitDir?.();
		} catch (ex) {
			if (entry.disposed) return;

			entry.running = undefined;
			this.fail(entry, ex);
			return;
		}
		if (entry.disposed) return;

		const handle = gitDir != null ? this.watchService.watch(entry.key, gitDir) : undefined;
		if (gitDir == null || handle == null) {
			entry.running = undefined;
			this.fail(entry, new Error(`Unable to watch '${entry.key}': no repository or git directory`));
			return;
		}

		// Taken only now: until the watch is placed, core's write of a merge target or base skips the entry but still
		// makes the stored values due on the saved read
		const last = this.unwatchedReads.get(entry.key);
		this.unwatchedReads.delete(entry.key);
		if (last != null) {
			entry.seed = last.result.summary;
			// A failed read isn't kept, so a stale one is stale only for its base
			if (entry.seed.stale) {
				entry.staleFields = baseField;
				entry.baseRetry = last.baseRetry;
			}
			// The values its base read consulted, or the first `gk` config or config change would read the base again
			entry.baseKeys = last.result.baseKeys;
			entry.baseConfigKey = last.result.baseConfigKey;
			entry.baseDefaultBranch = last.result.baseDefaultBranch;
			entry.baseFullRead = last.result.baseFullRead;
			// The tips the saved read was read from: the newer ones the probe below finds are of groups it queues unread
			entry.tips = { base: last.inputs.baseTips };
		} else {
			entry.pending |= allFields | baseConfigField;
		}

		entry.handle = handle;
		entry.slotsKey = getRepositoryKey(gitDir.commonUri ?? gitDir.uri);
		const session = handle.session;
		// Timing-neutral: the cadence comes from the subscribers' own session subscriptions (see `attach`)
		const repoSub = session.subscribe({ delayMs: Infinity, maxWaitMs: Infinity });
		const workingTreeSub = session.subscribeToWorkingTree({ delayMs: Infinity, maxWaitMs: Infinity });
		entry.listeners = [
			repoSub.onDidChange(e => this.onRepoChanged(entry, e)),
			workingTreeSub.onDidChangeWorkingTree(() => this.queue(entry, dirtyField)),
			repoSub,
			workingTreeSub,
		];
		for (const subscription of entry.subscribers) {
			subscription.attach(session);
		}

		// Probed once listening, so a change landing meanwhile is queued against the seed rather than missed. Whether
		// the working-tree watch the listeners placed is still starting is asked now: should it go live during the
		// probe, the rescan it queues reads the dirty flag the first run would otherwise read too
		if (last != null) {
			await this.queueSeedStart(entry, last, this.watchService.isWorkingTreeStarting(entry.key));
			if (entry.disposed) return;
		}

		await this.drain(entry);
	}

	/**
	 * Queues the groups of the saved read `last` whose inputs moved since, as an unwatched read finds them, and the
	 * dirty flag, which no input vouches for; everything when its inputs can't be read. With `deferDirty`, the dirty
	 * flag is left to the rescan of a working-tree watch still starting, and the value keeps `last`'s until then
	 */
	private async queueSeedStart(entry: SummaryEntry, last: UnwatchedRead, deferDirty: boolean): Promise<void> {
		const signal = entry.abort.signal;
		let moved: { fields: number; baseMoves: Set<string> | undefined } | undefined;
		try {
			const repo = this.getRepository(entry.key);
			if (repo != null) {
				// No stat of the index: the dirty flag is read whatever it says
				const probe = await this.probeUnwatched(
					repo,
					getHeadRemotes(last.result.summary.baseDependsOn),
					false,
					signal,
				);
				if (entry.disposed) return;

				moved = await getMovedFields(repo, last, probe, true, signal);
			}
		} catch {
			// Unknown inputs, read in full below
		}
		if (entry.disposed) return;

		if (moved == null) {
			dropSeed(entry);
			entry.pending |= allFields | baseConfigField;
			return;
		}

		// Queued here, not left to the run, so a saved read with nothing else to read isn't published as it is
		if ((entry.staleFields & baseField) !== 0 && isBaseRetryDue(entry.baseRetry)) {
			moved.fields |= baseField;
		}

		if (deferDirty) {
			// A working-tree change queued meanwhile still reads it
			entry.pending |= moved.fields & ~dirtyField;
			entry.dirtyReadAt = last.dirtyReadAt;
			// Cleared with `dirtyReadAt`, so it fires only while the saved flag is still shown
			entry.dirtyReadTimer = setTimeout(() => {
				entry.dirtyReadTimer = undefined;
				this.queue(entry, dirtyField);
			}, maxDeferredDirtyMs);
			// Nothing to read before the watch goes live: the saved read is the first value as it is
			if (entry.pending === 0 && entry.seed != null) {
				const seed = entry.seed;
				entry.error = undefined;
				entry.seed = undefined;
				entry.value = seed;
				this.fireChange(entry, seed);
			}
		} else {
			entry.pending |= moved.fields;
		}
		if (moved.baseMoves != null) {
			entry.baseMoves ??= new Set();
			for (const ref of moved.baseMoves) {
				entry.baseMoves.add(ref);
			}
		}
	}

	private onRepoChanged(entry: SummaryEntry, e: WatcherRepoChangeEvent): void {
		const value = entry.value ?? entry.seed;
		if (value == null || e.changed('unknown', 'head')) {
			this.queue(entry, allFields | (e.changed('config') ? baseConfigField : 0));
			return;
		}

		let fields = 0;
		if (e.changed('index', 'ignores')) {
			fields |= dirtyField;
		}
		if (e.changed('config') && e.mayHaveChangedConfig(getConfigRelevantRefs(value))) {
			fields |= branchField | baseKeysField | baseConfigField;
		}
		if (e.changed('gkConfig')) {
			fields |= baseKeysField;
		}
		// A ref that only may have moved — its kind changed without names (a packed-refs rewrite, an overflow, a poll), or
		// a directory above it changed — is checked against the tips it was read from, when the run starts
		if (value.branch != null) {
			const ref = `refs/heads/${value.branch}`;
			if (e.mayHaveChangedRef(ref)) {
				fields |= isNamedRef(e, ref) ? allFields : tipCheckField;
			}
		}
		// The upstream's short name doesn't say whether it's remote or local (`--track main`), so test both forms
		if (value.upstream != null) {
			const remoteRef = `refs/remotes/${value.upstream.name}`;
			if (e.mayHaveChangedRef(remoteRef)) {
				fields |= isNamedRef(e, remoteRef) ? branchField : tipCheckField;
			}
			const localRef = `refs/heads/${value.upstream.name}`;
			if (e.mayHaveChangedRef(localRef)) {
				fields |= isNamedRef(e, localRef) ? branchField : tipCheckField;
			}
		}
		let baseMoves: string[] | undefined;
		if ((fields & baseField) === 0) {
			for (const ref of value.baseDependsOn) {
				if (!e.mayHaveChangedRef(ref)) continue;

				if (!isNamedRef(e, ref)) {
					fields |= tipCheckField;
					continue;
				}

				baseMoves ??= [];
				baseMoves.push(ref);
			}
			if (baseMoves != null) {
				fields |= baseMoveField;
			}
		}

		this.queue(entry, fields, baseMoves);
	}

	/**
	 * Queued synchronously, so a store awaited before `getSummary` finds the run in flight. The watcher's later
	 * `gkConfig` event for the same write then finds the keys unchanged and leaves the base alone.
	 */
	private onMergeTargetsChanged(e: MergeTargetsChangeEvent): void {
		for (const entry of this.entries.values()) {
			// Before the watch starts there's nothing to refresh: the start's own read comes after the write
			if (entry.handle == null) continue;

			// With no value yet, the first read may have read the stored values before the write, so they're read again:
			// with everything when there's no saved read to start from, else compared with that read's
			const value = entry.value;
			if (value != null && (value.branch == null || (e.refs != null && !e.refs.has(value.branch)))) continue;

			if (!this.isInRepository(entry.key, e.repoPath)) continue;

			this.queue(entry, baseKeysField);
		}

		// No ref moves for such a write, so a worktree without a subscription re-reads the stored values on its next read
		for (const read of this.unwatchedReads.values()) {
			const value = read.result.summary;
			if (value.branch == null || (e.refs != null && !e.refs.has(value.branch))) continue;
			if (!this.isInRepository(value.repoPath, e.repoPath)) continue;

			read.due |= baseKeysField;
		}
		// One in flight may have read them before the write, so it takes no more callers; its branch isn't known yet,
		// so any of the repository's
		for (const flight of this.unwatchedFlights.values()) {
			if (!this.isInRepository(flight.key, e.repoPath)) continue;

			flight.due |= baseKeysField;
		}
	}

	private isInRepository(key: string, commonPath: string): boolean {
		const path = this.getCommonPath?.(key);
		return path == null || path === commonPath;
	}

	private queue(entry: SummaryEntry, fields: number, baseMoves?: readonly string[]): void {
		if (entry.disposed || fields === 0) return;

		// Without a value (or a saved read to start from) a partial read has nothing to merge into, and the fields of a
		// value whose read failed can't be trusted: a partial read would clear `stale` while vouching for groups it never
		// re-read. A stale base alone is the run's to add (see `run`)
		const value = entry.value ?? entry.seed;
		entry.pending |=
			value == null || (entry.staleFields & ~baseField) !== 0 ? fields | allFields | baseConfigField : fields;
		if (baseMoves != null) {
			entry.baseMoves ??= new Set();
			for (const ref of baseMoves) {
				entry.baseMoves.add(ref);
			}
		}
		entry.running ??= this.drain(entry);
	}

	/** Runs until nothing is pending. Never rejects — every failure becomes entry state. */
	private async drain(entry: SummaryEntry): Promise<void> {
		while (entry.pending !== 0 && !entry.disposed) {
			if (!(await this.acquireRead(entry))) break;

			try {
				if (entry.disposed) break;

				// Consume after acquiring: changes that arrived while queued belong to this same read.
				const fields = entry.pending;
				const baseMoves = entry.baseMoves;
				entry.pending = 0;
				entry.baseMoves = undefined;
				await this.run(entry, fields, baseMoves);
			} finally {
				this.releaseRead(entry);
			}
		}
		// Same turn as the loop's last check, so an event can't queue fields that no run will pick up
		entry.running = undefined;
	}

	/**
	 * A read takes one of its repository's slots and one of the service's. Each release hands what it frees to the
	 * waiters first, so a new read takes a slot only when no waiter can use it.
	 */
	private acquireRead(entry: SummaryEntry): Promise<boolean> {
		if (entry.disposed || this._disposed) return Promise.resolve(false);

		if (this.tryTakeReadSlots(entry)) return Promise.resolve(true);

		return new Promise(resolve => this.readWaiters.set(entry, resolve));
	}

	private releaseRead(entry: SummaryEntry): void {
		const key = entry.slotsKey ?? entry.key;
		const active = this.activeReadsByRepository.get(key);
		if (active == null) return;

		if (active > 1) {
			this.activeReadsByRepository.set(key, active - 1);
		} else {
			this.activeReadsByRepository.delete(key);
		}
		this.activeReads--;

		// The oldest waiter whose repository has a free slot goes next, so a repository at its own cap never holds up
		// another's waiters, and a busy checkout rejoins the tail for a follow-up rather than starving its siblings
		for (const [waiter, resolve] of this.readWaiters) {
			if (this.activeReads >= maxConcurrentReads) break;

			if (waiter.disposed || this._disposed) {
				this.readWaiters.delete(waiter);
				resolve(false);
				continue;
			}
			if (!this.tryTakeReadSlots(waiter)) continue;

			this.readWaiters.delete(waiter);
			resolve(true);
		}
	}

	private tryTakeReadSlots(entry: SummaryEntry): boolean {
		if (this.activeReads >= maxConcurrentReads) return false;

		const key = entry.slotsKey ?? entry.key;
		const active = this.activeReadsByRepository.get(key) ?? 0;
		if (active >= maxConcurrentReadsPerRepository) return false;

		this.activeReadsByRepository.set(key, active + 1);
		this.activeReads++;
		return true;
	}

	private async run(entry: SummaryEntry, fields: number, baseMoves: ReadonlySet<string> | undefined): Promise<void> {
		const { value, seed, tips } = entry;
		const previous = value ?? seed;
		// KEEP: a partial read of a stale value would clear `stale` while vouching for groups it never re-read
		if ((entry.staleFields & ~baseField) !== 0) {
			fields |= allFields | baseConfigField;
		} else if ((entry.staleFields & baseField) !== 0 && isBaseRetryDue(entry.baseRetry)) {
			fields |= baseField;
		}

		const probed: { refs?: ProbedRefs } = {};
		let result: ReadResult;
		try {
			const repo = this.getRepository(entry.key);
			if (repo == null) throw new Error(`No repository found for '${entry.key}'`);

			const signal = entry.abort.signal;
			const statusReuseGeneration =
				this.dirtyFromStatus && this.watchService.isWorkingTreeWatched(entry.key)
					? value != null && entry.dirtyReadAt == null && !entry.untrackedDirtyRecheckDue
					: undefined;
			result = await readSummary(
				repo,
				entry.key,
				fields,
				previous,
				entry.baseKeys,
				entry.baseConfigKey,
				entry.baseDefaultBranch,
				entry.baseFullRead,
				baseMoves,
				signal,
				this.verifyBaseRemeasure,
				tips?.base,
				undefined,
				(due, moves) => this.probeRead(repo, previous, tips, due, moves, probed, signal),
				statusReuseGeneration,
				this.dirtyFromStatus,
			);
		} catch (ex) {
			// KEEP: only a disposed entry may drop a cancellation; any other (a timeout, git killed) is a failed read
			if (entry.disposed) return;

			this.fail(entry, ex);
			return;
		}
		if (entry.disposed) return;

		if (result.summary.stale && (previous == null || !previous.stale)) {
			Logger.warn(
				`WorktreeSummaryService: reading the base of '${entry.key}' failed: ${String(result.baseError)}`,
			);
		}

		entry.error = undefined;
		entry.seed = undefined;
		entry.tips = getReadTips(tips, probed.refs, result);
		entry.baseKeys = result.baseKeys;
		entry.baseConfigKey = entry.pending & baseConfigField ? undefined : result.baseConfigKey;
		entry.baseDefaultBranch = result.baseDefaultBranch;
		entry.baseFullRead = result.baseFullRead;
		entry.staleFields = result.summary.stale ? baseField : 0;
		entry.baseRetry = getBaseRetry(entry.baseRetry, result);
		const dirtyConfirmed = result.dirtyReadAt != null && entry.dirtyReadAt != null;
		if (dirtyConfirmed) {
			clearDeferredDirty(entry);
		}
		if (result.dirtyUntrackedOnly != null) {
			this.recheckUntrackedDirty(entry, result.dirtyUntrackedOnly);
		}
		if (value != null && summariesEqual(value, result.summary)) {
			if (dirtyConfirmed) {
				this.fireChange(entry, value);
			}
			return;
		}

		const summary = value == null && seed != null && summariesEqual(seed, result.summary) ? seed : result.summary;
		entry.value = summary;
		this.fireChange(entry, summary);
	}

	private recheckUntrackedDirty(entry: SummaryEntry, untrackedOnly: boolean): void {
		const isRecheck = entry.untrackedDirtyRecheckDue;
		entry.untrackedDirtyRecheckDue = false;
		clearTimeout(entry.untrackedDirtyRecheckTimer);
		entry.untrackedDirtyRecheckTimer = undefined;
		if (!untrackedOnly || isRecheck) return;

		const timer = setTimeout(() => {
			entry.untrackedDirtyRecheckTimer = undefined;
			entry.untrackedDirtyRecheckDue = true;
			this.queue(entry, dirtyField);
		}, untrackedDirtyRecheckMs);
		if (typeof timer !== 'number') {
			timer.unref();
		}
		entry.untrackedDirtyRecheckTimer = timer;
	}

	private fail(entry: SummaryEntry, ex: unknown): void {
		entry.untrackedDirtyRecheckDue = false;
		const previous = entry.value;
		if (previous == null) {
			if (entry.seed != null) {
				dropSeed(entry);
				if (entry.pending !== 0) {
					entry.pending |= allFields | baseConfigField;
				}
			}
			if (entry.error == null) {
				Logger.warn(`WorktreeSummaryService: reading '${entry.key}' failed: ${String(ex)}`);
			}
			entry.error = ex instanceof Error ? ex : new Error(String(ex));
			return;
		}

		// Even for a value already stale for its base alone: the groups this read failed on can't be trusted either
		entry.staleFields = allFields;
		if (previous.stale) return;

		Logger.warn(`WorktreeSummaryService: refreshing '${entry.key}' failed: ${String(ex)}`);
		const summary: WorktreeSummary = { ...previous, stale: true };
		entry.value = summary;
		this.fireChange(entry, summary);
	}

	private fireChange(entry: SummaryEntry, summary: WorktreeSummary): void {
		for (const subscription of entry.subscribers) {
			subscription.fire(summary);
		}
		this._onDidChangeSummary.fire(summary);
	}

	private release(entry: SummaryEntry, subscription: SummarySubscription): void {
		entry.subscribers.delete(subscription);
		if (entry.subscribers.size !== 0) return;

		entry.disposed = true;
		const cancelRead = this.readWaiters.get(entry);
		if (cancelRead != null) {
			this.readWaiters.delete(entry);
			cancelRead(false);
		}
		entry.abort.abort();
		if (entry.listeners != null) {
			for (const d of entry.listeners) {
				d.dispose();
			}
			entry.listeners = undefined;
		}
		entry.handle?.dispose();
		entry.handle = undefined;
		entry.value = undefined;
		entry.seed = undefined;
		clearDeferredDirty(entry);
		clearTimeout(entry.untrackedDirtyRecheckTimer);
		entry.untrackedDirtyRecheckTimer = undefined;
		entry.untrackedDirtyRecheckDue = false;
		entry.baseKeys = undefined;
		entry.baseConfigKey = undefined;
		entry.baseDefaultBranch = undefined;
		entry.baseFullRead = undefined;
		entry.tips = undefined;
		entry.staleFields = 0;
		entry.baseRetry = undefined;
		entry.pending = 0;
		entry.baseMoves = undefined;
		entry.running = undefined;

		if (this.entries.get(entry.key) === entry) {
			this.entries.delete(entry.key);
		}
	}
}

/**
 * The local branches whose config sections a summary reads: its branch's (upstream and base keys), and those of the
 * branches it tracks or bases on. The upstream's short name doesn't say whether it's local, so it counts as local too.
 */
function* getConfigRelevantRefs(value: WorktreeSummary): Iterable<string> {
	if (value.branch != null) {
		yield `refs/heads/${value.branch}`;
	}
	if (value.upstream != null) {
		yield `refs/heads/${value.upstream.name}`;
	}
	yield* value.baseDependsOn;
}

/** Drops the saved read a first run was to start from, with the values its base read consulted and its dirty flag */
function dropSeed(entry: SummaryEntry): void {
	entry.seed = undefined;
	clearDeferredDirty(entry);
	entry.baseKeys = undefined;
	entry.baseConfigKey = undefined;
	entry.baseDefaultBranch = undefined;
	entry.baseFullRead = undefined;
	entry.tips = undefined;
	entry.staleFields = 0;
	entry.baseRetry = undefined;
}

function clearDeferredDirty(entry: SummaryEntry): void {
	entry.dirtyReadAt = undefined;
	clearTimeout(entry.dirtyReadTimer);
	entry.dirtyReadTimer = undefined;
}

function createEntry(key: string): SummaryEntry {
	return {
		key: key,
		slotsKey: undefined,
		abort: new AbortController(),
		subscribers: new Set(),
		handle: undefined,
		listeners: undefined,
		value: undefined,
		seed: undefined,
		dirtyReadAt: undefined,
		dirtyReadTimer: undefined,
		untrackedDirtyRecheckDue: false,
		untrackedDirtyRecheckTimer: undefined,
		baseKeys: undefined,
		baseConfigKey: undefined,
		baseDefaultBranch: undefined,
		baseFullRead: undefined,
		tips: undefined,
		error: undefined,
		staleFields: 0,
		baseRetry: undefined,
		pending: 0,
		baseMoves: undefined,
		running: undefined,
		disposed: false,
	};
}

/**
 * Reads the due groups and fills the rest from `previous` (every group when there is none). The branch read comes
 * before the base read, which needs its name; the dirty read runs alongside both. A branch read that finds a
 * different branch (or detached state) also reads the base and dirty groups, and stored base values that differ
 * from `previousBaseKeys` read the base group. A base due only because `baseMoves` moved, with HEAD, the stored
 * values and the config inputs as before, is first re-measured from `previous` and the default branch its read
 * resolved, `previousBaseDefaultBranch` (see `getAheadOfBaseAfterBaseMove`), and read in full only when that can't
 * answer. A base due because HEAD moved on the same branch, with the upstream, the stored values and the config inputs
 * as before, and every ref the base depends on but the branch's own where `previousBaseTips` has it (as the probe's
 * refs, or `probedRefs` without a probe, find them), is first carried past the commit (see `getAheadOfBaseAfterCommit`)
 * the same way. Neither shortcut is tried once `previousBaseFullRead`, the base's last full read, is past its bounds
 * (see {@link getCarriableBaseRead}). A failed base read doesn't fail the rest: the summary comes back stale, keeping
 * the previous base and `baseDependsOn` only while the branch is the same. A stale `previous` stays stale unless the
 * base is read, and its base is read in full, never re-measured.
 */
async function readSummary(
	repo: RepositoryService,
	key: string,
	fields: number,
	previous: WorktreeSummary | undefined,
	previousBaseKeys: BaseKeys | undefined,
	previousBaseConfigKey: string | undefined,
	previousBaseDefaultBranch: string | null | undefined,
	previousBaseFullRead: BaseFullRead | undefined,
	baseMoves: ReadonlySet<string> | undefined,
	signal: AbortSignal | undefined,
	verifyBaseRemeasure: WorktreeSummaryServiceOptions['verifyBaseRemeasure'],
	previousBaseTips: ReadonlyMap<string, string | null | undefined> | undefined,
	probedRefs: ProbedRefs | undefined,
	probe?: ReadProbe,
	statusReuseGeneration?: boolean,
	untrackedInSubmodules?: boolean,
): Promise<ReadResult> {
	if (previous == null) {
		fields |= allFields;
	}

	let dirtyReadAt: number | undefined;
	const startDirtyRead = (): Promise<boolean | 'untracked'> => {
		dirtyReadAt = Date.now();
		return readDirty(repo, statusReuseGeneration, untrackedInSubmodules, signal);
	};
	let dirtyRead = fields & dirtyField ? startDirtyRead() : undefined;

	let head: { readonly branch: GitBranch | undefined } | undefined;
	let refs = probedRefs;
	if (probe != null && fields & (branchField | baseField | baseMoveField | tipCheckField)) {
		const probed = await probe(fields, baseMoves);
		({ fields, baseMoves, head, refs } = probed);
		if (fields & dirtyField) {
			dirtyRead ??= startDirtyRead();
		}
	}

	let branch = previous?.branch;
	let detached = previous?.detached ?? false;
	let sha = previous?.sha;
	let upstream = previous?.upstream;
	let ahead = previous?.ahead ?? 0;
	let behind = previous?.behind ?? 0;
	if (fields & branchField) {
		const current = head != null ? head.branch : await repo.branches.getBranch(undefined, undefined, signal);
		detached = current?.detached ?? false;
		branch = detached ? undefined : current?.name || undefined;
		sha = current?.sha;
		upstream = current?.upstream != null ? await toSummaryUpstream(repo, current.upstream, signal) : undefined;
		ahead = current?.upstream?.state.ahead ?? 0;
		behind = current?.upstream?.state.behind ?? 0;

		if (previous != null && (branch !== previous.branch || detached !== previous.detached)) {
			fields |= baseField;
			dirtyRead ??= startDirtyRead();
		}
	}

	let base = previous?.base;
	let dependsOn = previous?.baseDependsOn ?? emptyRefs;
	let baseKeys = previousBaseKeys;
	let baseKeysRead = false;
	let baseConfigKey = previousBaseConfigKey;
	let baseConfig: BaseConfig | undefined;
	let baseConfigRead = false;
	let baseDefaultBranch = previousBaseDefaultBranch;
	let baseFullRead = previousBaseFullRead;
	let baseFailed = false;
	let baseError: unknown;
	// A detached HEAD is measured as `undefined`; an unborn HEAD with no name has nothing to measure
	const baseReadable = repo.branches.getAheadOfBase != null && (detached || branch != null);
	if (fields & baseConfigField && !(fields & baseField) && baseReadable) {
		baseConfig = await readBaseConfig(repo, signal);
		baseConfigRead = true;
		// Without a base read due, the branch and upstream are as before, so the inputs to compare are the ones the last
		// base read consulted
		const key = previous != null ? getBaseConfigKey(baseConfig, previous) : undefined;
		if (
			key == null ||
			key !== previousBaseConfigKey ||
			sha !== previous?.sha ||
			!upstreamsEqual(upstream, previous?.upstream)
		) {
			fields |= baseField;
		}
	}
	if (fields & baseKeysField && !(fields & baseField) && baseReadable) {
		baseKeys = await readBaseKeys(repo, branch, signal);
		baseKeysRead = true;
		if (baseKeys == null || previousBaseKeys == null || !baseKeysEqual(baseKeys, previousBaseKeys)) {
			fields |= baseField;
		}
	}
	if (fields & (baseField | baseMoveField)) {
		if (!baseReadable) {
			base = undefined;
			dependsOn = emptyRefs;
			baseKeys = undefined;
			baseConfigKey = undefined;
			baseDefaultBranch = undefined;
			baseFullRead = undefined;
		} else {
			// Snapshot before the base read, so a write it misses is one the next `gk` config event sees as a change
			if (!baseKeysRead) {
				baseKeys = await readBaseKeys(repo, branch, signal);
			}
			if (!baseConfigRead && (previous != null || (fields & baseConfigField) !== 0)) {
				baseConfig = await readBaseConfig(repo, signal);
				baseConfigRead = true;
			}
			try {
				let aheadOfBase: AheadOfBase | undefined;
				const verify = async (shortcut: AheadOfBase): Promise<void> => {
					if (verifyBaseRemeasure == null) return;

					let full: AheadOfBase | undefined;
					try {
						full = await repo.branches.getAheadOfBase?.(branch, undefined, signal);
					} catch (ex) {
						if (isReadAborted(ex, signal)) throw ex;
					}
					verifyBaseRemeasure(shortcut, full);
				};
				const carriable = getCarriableBaseRead(previousBaseFullRead);
				// The config inputs too, though no config change is due: a write can land between the last read and its
				// event (core evicts its own write's caches before the event fires), and the re-measure reads no config,
				// so the key kept with it would vouch for config the base never saw. A stale base kept from before its
				// failed read may answer for other stored values or config than the ones kept with it
				if (
					carriable != null &&
					!(fields & baseField) &&
					baseMoves != null &&
					baseMoves.size !== 0 &&
					previous?.base != null &&
					!previous.stale &&
					sha != null &&
					sha === previous.sha &&
					baseKeys != null &&
					previousBaseKeys != null &&
					baseKeysEqual(baseKeys, previousBaseKeys) &&
					getBaseConfigKey(baseConfig, previous) === previousBaseConfigKey
				) {
					aheadOfBase = await repo.branches.getAheadOfBaseAfterBaseMove?.(
						branch,
						{
							head: sha,
							base: previous.base,
							dependsOn: previous.baseDependsOn,
							...(previousBaseDefaultBranch !== undefined
								? { defaultBranch: previousBaseDefaultBranch }
								: undefined),
							...(carriable.measuredFrom !== undefined
								? { measuredFrom: carriable.measuredFrom }
								: undefined),
						},
						[...baseMoves],
						signal,
					);
					if (aheadOfBase != null) {
						await verify(aheadOfBase);
					}
				} else if (
					// Only HEAD moved, on the same branch: named moves of the base's refs aren't enough to tell, since a
					// commit's read never names them, so every ref it depends on is compared with the tips it was read from
					carriable != null &&
					repo.branches.getAheadOfBaseAfterCommit != null &&
					(baseMoves == null || baseMoves.size === 0) &&
					previous?.base != null &&
					!previous.stale &&
					sha != null &&
					previous.sha != null &&
					sha !== previous.sha &&
					branch != null &&
					branch === previous.branch &&
					!detached &&
					!previous.detached &&
					upstreamsEqual(upstream, previous.upstream) &&
					baseKeys != null &&
					previousBaseKeys != null &&
					baseKeysEqual(baseKeys, previousBaseKeys) &&
					previousBaseConfigKey != null &&
					getBaseConfigKey(baseConfig, previous) === previousBaseConfigKey &&
					isOnlyBranchMoved(refs, previousBaseTips, previous.baseDependsOn, branch, sha)
				) {
					try {
						aheadOfBase = await repo.branches.getAheadOfBaseAfterCommit(
							branch,
							{
								head: previous.sha,
								base: previous.base,
								dependsOn: previous.baseDependsOn,
								...(previousBaseDefaultBranch !== undefined
									? { defaultBranch: previousBaseDefaultBranch }
									: undefined),
								...(carriable.measuredFrom !== undefined
									? { measuredFrom: carriable.measuredFrom }
									: undefined),
							},
							sha,
							signal,
						);
					} catch (ex) {
						// A shortcut that failed is no answer; the full read below gives one
						if (isReadAborted(ex, signal)) throw ex;
					}
					if (aheadOfBase != null) {
						await verify(aheadOfBase);
					}
				}
				if (aheadOfBase != null && carriable != null) {
					baseFullRead = {
						at: carriable.at,
						answers: carriable.answers + 1,
						measuredFrom: aheadOfBase.measuredFrom,
					};
				} else {
					const readAt = baseRetryClock.now();
					aheadOfBase = await repo.branches.getAheadOfBase?.(branch, undefined, signal);
					// Kept as the best answer there is, but never carried
					baseFullRead = aheadOfBase?.provisional
						? undefined
						: { at: readAt, answers: 0, measuredFrom: aheadOfBase?.measuredFrom };
				}
				base = aheadOfBase?.base;
				dependsOn = aheadOfBase?.dependsOn ?? emptyRefs;
				baseDefaultBranch = aheadOfBase?.defaultBranch;
			} catch (ex) {
				if (isReadAborted(ex, signal)) throw ex;

				baseFailed = true;
				baseError = ex;
				// Keep `baseDependsOn` for the same branch, so a move of one of its refs retries the base at once, and
				// the stored values and config inputs read for this attempt, so only a change to them since does: else
				// the next `gk` config bookkeeping write would retry it, its wait or not (see `isBaseRetryDue`)
				const sameBranch = previous != null && branch === previous.branch && detached === previous.detached;
				base = sameBranch ? previous.base : undefined;
				dependsOn = sameBranch ? previous.baseDependsOn : emptyRefs;
				baseDefaultBranch = undefined;
				baseFullRead = undefined;
			}
		}
	}

	const dirtyAnswer = dirtyRead != null ? await dirtyRead : undefined;
	const dirty = dirtyAnswer != null ? dirtyAnswer !== false : (previous?.dirty ?? false);

	const summary: WorktreeSummary = {
		repoPath: key,
		branch: branch,
		detached: detached,
		sha: sha,
		upstream: upstream,
		ahead: ahead,
		behind: behind,
		dirty: dirty,
		base: base,
		baseDependsOn: dependsOn,
		stale: baseFailed || (previous?.stale === true && (fields & (baseField | baseMoveField)) === 0),
	};
	// Keyed on what this run's base read (or the one it kept) consulted, from the inputs read before it
	if (baseConfigRead) {
		baseConfigKey = getBaseConfigKey(baseConfig, summary);
	}

	return {
		summary: summary,
		baseKeys: baseKeys,
		baseConfigKey: baseConfigKey,
		baseDefaultBranch: baseDefaultBranch,
		baseFullRead: baseFullRead,
		baseError: baseError,
		dirtyReadAt: dirtyReadAt,
		dirtyUntrackedOnly: dirtyAnswer != null ? dirtyAnswer === 'untracked' : undefined,
		fields: fields,
	};
}

/**
 * Whether `ex` is the read giving up on `signal`, rather than failing: one cut short (git ran past its time limit, or
 * was killed) rejects as a cancellation too, with `signal` not aborted
 */
function isReadAborted(ex: unknown, signal: AbortSignal | undefined): boolean {
	return isCancellationError(ex) && (signal?.aborted ?? true);
}

async function getGitDir(repo: RepositoryService, signal: AbortSignal): Promise<GitDir | undefined> {
	try {
		return await repo.config.getGitDir?.();
	} catch (ex) {
		if (isReadAborted(ex, signal)) throw ex;

		return undefined;
	}
}

/**
 * Reads the ref tips and the `HEAD` symrefs of `remotes` (every remote's when `undefined`), as core's caches answer
 * them: one ref list shared by the repository's worktrees
 */
async function probeRefs(
	repo: RepositoryService,
	remotes: ReadonlySet<string> | undefined,
	signal: AbortSignal,
): Promise<ProbedRefs> {
	const remoteHeads = new Map<string, string | null | undefined>();
	const [tips] = await Promise.all([
		repo.refs.getRefTips(undefined, signal),
		readRemoteHeads(repo, remoteHeads, remotes, signal),
	]);
	return { tips: getTipsByName(tips), remoteHeads: remoteHeads };
}

/** Each ref list's tips by full name, built once per list, which core's cache shares across a repository's worktrees */
const tipsByNameCache = new WeakMap<readonly GitRefTip[], ReadonlyMap<string, string>>();

function getTipsByName(tips: readonly GitRefTip[]): ReadonlyMap<string, string> {
	let byName = tipsByNameCache.get(tips);
	if (byName == null) {
		const map = new Map<string, string>();
		for (const tip of tips) {
			map.set(tip.fullName, tip.sha);
		}
		byName = map;
		tipsByNameCache.set(tips, byName);
	}
	return byName;
}

/**
 * The read groups due on a read from `last`, given what `probe` found of its inputs since (with the refs the base
 * depends on that moved): those `last` made due, and those whose inputs moved
 */
async function getMovedFields(
	repo: RepositoryService,
	last: UnwatchedRead,
	probe: UnwatchedProbe,
	probeDirty: boolean,
	signal: AbortSignal,
): Promise<{ fields: number; baseMoves: Set<string> | undefined }> {
	let fields = last.due;
	let baseMoves: Set<string> | undefined;
	const { inputs } = last;
	const previous = last.result.summary;
	if (probe.branch !== inputs.branch || probe.detached !== inputs.detached || probe.sha !== inputs.sha) {
		// The branch read only widens to the rest for a different branch, but a commit moves the base count and can
		// leave the working tree clean
		fields |= allFields;
	} else {
		fields |= getUpstreamFields(probe.current, previous);
		if (probe.upstream !== inputs.upstream) {
			fields |= branchField | baseConfigField;
		} else if (getUpstreamTips(probe.tips, probe.upstream) !== inputs.upstreamTips) {
			fields |= branchField;
		}
		baseMoves = getMovedBaseRefs(probe, previous.baseDependsOn, inputs.baseTips, previous.stale);
		if (baseMoves != null) {
			fields |= baseMoveField;
		}
		// A config write the base read consulted (another branch's tracking, a remote, the default branch) moves no
		// ref; one cached read, as a subscribed worktree's config change reads
		if (
			(fields & baseConfigField) === 0 &&
			last.result.baseConfigKey != null &&
			repo.branches.getAheadOfBase != null &&
			(probe.detached || probe.branch != null)
		) {
			const configKey = getBaseConfigKey(await readBaseConfig(repo, signal), previous);
			// An unreadable config is unknown, not changed
			if (configKey != null && configKey !== last.result.baseConfigKey) {
				fields |= branchField | baseConfigField;
			}
		}
	}
	if (probeDirty || probe.index == null || probe.index !== inputs.index) {
		fields |= dirtyField;
	}
	return { fields: fields, baseMoves: baseMoves };
}

/**
 * The read groups a tip check (see {@link tipCheckField}) finds moved since `previous` was read, with the refs the base
 * depends on as `tips` has them: everything when HEAD's branch or commit isn't the one `previous` has, else those
 * {@link getUpstreamFields} finds, and the base's refs that moved
 */
function getTipCheckFields(
	probe: UnwatchedProbe,
	previous: WorktreeSummary,
	tips: ReadTips | undefined,
): { fields: number; baseMoves: Set<string> | undefined } {
	if (probe.branch !== previous.branch || probe.detached !== previous.detached || probe.sha !== previous.sha) {
		return { fields: allFields, baseMoves: undefined };
	}

	let fields = getUpstreamFields(probe.current, previous);
	const baseMoves = getMovedBaseRefs(probe, previous.baseDependsOn, tips?.base, previous.stale);
	if (baseMoves != null) {
		fields |= baseMoveField;
	}
	return { fields: fields, baseMoves: baseMoves };
}

/**
 * The read groups `current`, HEAD as `getBranch` answers it, finds moved in what `previous` has of the upstream: another
 * upstream reads the branch and the config inputs, which read the base again when the upstream's identity changed;
 * one gone or back, or other counts against it, the branch. Core drops its cached branches, counts and all, with its
 * ref list on any change to branches or remote-tracking refs, the changes a tip check follows, so a probe after one
 * answers them as of that change.
 */
function getUpstreamFields(current: GitBranch | undefined, previous: WorktreeSummary): number {
	const upstream = current?.upstream;
	if (upstream?.name !== previous.upstream?.name) return branchField | baseConfigField;

	if (
		upstream?.missing !== previous.upstream?.missing ||
		(upstream?.state.ahead ?? 0) !== previous.ahead ||
		(upstream?.state.behind ?? 0) !== previous.behind
	) {
		return branchField;
	}
	return 0;
}

/**
 * The refs of `baseDependsOn` that `probe` finds moved since `baseTips`; `undefined` when none did. A tip that's unknown
 * (`null`, or not kept) moved, except for a `stale` base: it would then be retried by every check, its wait or not
 * (see {@link isBaseRetryDue}), while a move named exactly still retries it at once.
 */
function getMovedBaseRefs(
	probe: ProbedRefs,
	baseDependsOn: readonly string[],
	baseTips: ReadonlyMap<string, string | null | undefined> | undefined,
	stale: boolean,
): Set<string> | undefined {
	let baseMoves: Set<string> | undefined;
	for (const ref of baseDependsOn) {
		const value = getBaseInput(probe, ref);
		const kept = baseTips?.get(ref);
		const known = value !== null && kept !== null && baseTips?.has(ref) === true;
		if (known ? value === kept : stale) continue;

		baseMoves ??= new Set();
		baseMoves.add(ref);
	}
	return baseMoves;
}

/**
 * Whether, of the refs in `baseDependsOn`, only `branch`'s own moved since `baseTips`, to `sha`, as `refs` finds them. A
 * tip that's unknown (`null`, or not kept) counts as moved, and so does a ref that appeared or went.
 */
function isOnlyBranchMoved(
	refs: ProbedRefs | undefined,
	baseTips: ReadonlyMap<string, string | null | undefined> | undefined,
	baseDependsOn: readonly string[],
	branch: string,
	sha: string,
): boolean {
	if (refs == null || baseTips == null) return false;

	const own = `refs/heads/${branch}`;
	for (const ref of baseDependsOn) {
		const value = getBaseInput(refs, ref);
		if (ref === own) {
			if (value !== sha) return false;

			continue;
		}

		const kept = baseTips.get(ref);
		if (value === null || kept === null || !baseTips.has(ref) || value !== kept) return false;
	}
	return true;
}

/**
 * The tips a subscribed run leaves its summary read from: from the refs its probe found (`refs`) when it read the base,
 * unknown when it read it without a probe, and else `last`'s
 */
function getReadTips(last: ReadTips | undefined, refs: ProbedRefs | undefined, result: ReadResult): ReadTips {
	const { summary, fields } = result;

	let base = last?.base;
	// Taken for a base that failed to read too, so a tip check retries it at once only for a ref that moved since
	if (fields & (baseField | baseMoveField)) {
		base = refs != null ? getBaseTips(refs, summary.baseDependsOn) : undefined;
	}
	return { base: base };
}

/**
 * Whether a stale base whose read failed is due to be read again with any change: once the wait `retry` set since its
 * last failure is over, or with no wait set
 */
function isBaseRetryDue(retry: BaseRetry | undefined): boolean {
	if (retry == null) return true;

	// More left to wait than the wait itself is a clock that went back, which would otherwise stretch it without bound
	const remaining = retry.at - baseRetryClock.now();
	return remaining <= 0 || remaining > retry.delay;
}

/**
 * The wait a read leaves its base with: `last` when it didn't read the base, none when the base read succeeded, and,
 * when it failed, double `last`'s, from {@link minBaseRetryDelayMs} up to {@link maxBaseRetryDelayMs}
 */
function getBaseRetry(last: BaseRetry | undefined, result: ReadResult): BaseRetry | undefined {
	if ((result.fields & (baseField | baseMoveField)) === 0) return last;
	if (!result.summary.stale) return undefined;

	const delay = last != null ? Math.min(last.delay * 2, maxBaseRetryDelayMs) : minBaseRetryDelayMs;
	return { at: baseRetryClock.now() + delay, delay: delay };
}

/**
 * `read` while a shortcut may still answer from it: less than {@link maxCarriedBaseAgeMs} old, by a clock that hasn't
 * gone back since, and followed by fewer than {@link maxCarriedBaseAnswers} shortcut answers; else `undefined`, as for
 * an unknown one
 */
function getCarriableBaseRead(read: BaseFullRead | undefined): BaseFullRead | undefined {
	if (read == null || read.answers >= maxCarriedBaseAnswers) return undefined;

	const age = baseRetryClock.now() - read.at;
	return age >= 0 && age < maxCarriedBaseAgeMs ? read : undefined;
}

/** The upstream's tips as a remote-tracking and as a local branch, since its short name doesn't say which */
function getUpstreamTips(tips: ReadonlyMap<string, string>, upstream: string | undefined): string | undefined {
	if (upstream == null) return undefined;

	return `${tips.get(`refs/remotes/${upstream}`) ?? ''}\0${tips.get(`refs/heads/${upstream}`) ?? ''}`;
}

/**
 * Reads where the `HEAD` symref of each of `remotes` (every remote's when `undefined`) points (`origin/main`) into
 * `heads`, as core's cached local reads answer it, skipping those already there: `undefined` when it has none (a
 * remote since removed included), `null` when the read failed
 */
async function readRemoteHeads(
	repo: RepositoryService,
	heads: Map<string, string | null | undefined>,
	remotes: ReadonlySet<string> | undefined,
	signal: AbortSignal,
): Promise<void> {
	if (remotes?.size === 0) return;

	const names = remotes ?? (await repo.remotes.getRemotes(undefined, signal)).map(r => r.name);
	await Promise.all(
		Array.from(names, async name => {
			if (heads.has(name)) return;

			let target: string | null | undefined;
			try {
				target = await repo.branches.getDefaultBranchName(name, { local: true }, signal);
			} catch (ex) {
				if (isReadAborted(ex, signal)) throw ex;

				target = null;
			}
			heads.set(name, target);
		}),
	);
}

/** The remote whose `HEAD` symref `ref` is; `undefined` for any other ref */
function getHeadRemote(ref: string): string | undefined {
	if (!ref.startsWith('refs/remotes/') || !ref.endsWith('/HEAD')) return undefined;

	// A remote name can hold a slash, so the remote is everything between
	return ref.slice('refs/remotes/'.length, -'/HEAD'.length);
}

/** The remotes whose `HEAD` symref is among `refs` */
function getHeadRemotes(refs: readonly string[]): Set<string> {
	const remotes = new Set<string>();
	for (const ref of refs) {
		const remote = getHeadRemote(ref);
		if (remote != null) {
			remotes.add(remote);
		}
	}
	return remotes;
}

/**
 * What `probe` found of `ref`, a ref the base depends on: for a remote's `HEAD` symref, which the ref tips leave out,
 * the ref it points at, since its tip follows that ref's, itself a dependency; else its tip. `null` for a symref of a
 * remote it didn't read: only when the read found HEAD elsewhere than the probe did and read the base for that, which
 * the next probe sees as HEAD moving anyway
 */
function getBaseInput(probe: ProbedRefs, ref: string): string | null | undefined {
	const remote = getHeadRemote(ref);
	if (remote == null) return probe.tips.get(ref);

	return probe.remoteHeads.has(remote) ? probe.remoteHeads.get(remote) : null;
}

/** The inputs `summary` was read from, as the probe before its read found them */
function toUnwatchedInputs(probe: UnwatchedProbe, summary: WorktreeSummary): UnwatchedInputs {
	return {
		branch: probe.branch,
		detached: probe.detached,
		sha: probe.sha,
		upstream: probe.upstream,
		upstreamTips: getUpstreamTips(probe.tips, probe.upstream),
		baseTips: getBaseTips(probe, summary.baseDependsOn),
		index: probe.index,
	};
}

/** What `refs` found of each of `baseDependsOn` (see {@link getBaseInput}) */
function getBaseTips(
	refs: ProbedRefs,
	baseDependsOn: readonly string[],
): ReadonlyMap<string, string | null | undefined> {
	const baseTips = new Map<string, string | null | undefined>();
	for (const ref of baseDependsOn) {
		baseTips.set(ref, getBaseInput(refs, ref));
	}
	return baseTips;
}

async function readBaseConfig(
	repo: RepositoryService,
	signal: AbortSignal | undefined,
): Promise<BaseConfig | undefined> {
	try {
		if (repo.branches.getAheadOfBaseConfigEntries != null) {
			return await repo.branches.getAheadOfBaseConfigEntries(signal);
		}
		return await repo.branches.getAheadOfBaseConfigKey?.(signal);
	} catch (ex) {
		if (isReadAborted(ex, signal)) throw ex;

		return undefined;
	}
}

/**
 * The key of the config inputs a base read for `value` consulted: every entry except the `branch.<name>` ones of local
 * branches outside its {@link getConfigRelevantRefs}, which the read never resolved. So a write to another branch's
 * section, confined (which wakes no summary but changes the inputs) or not, leaves the base alone. An opaque key is
 * taken whole.
 */
function getBaseConfigKey(config: BaseConfig | undefined, value: WorktreeSummary): string | undefined {
	if (config == null || typeof config === 'string') return config;

	const branches = new Set<string>();
	for (const ref of getConfigRelevantRefs(value)) {
		if (ref.startsWith('refs/heads/')) {
			branches.add(ref.substring('refs/heads/'.length));
		}
	}

	let key = '';
	for (const [name, entry] of config) {
		// The subsection is everything between the first and last dot, so a branch name can hold dots
		const last = name.lastIndexOf('.');
		if (
			name.startsWith('branch.') &&
			last > 'branch.'.length &&
			!branches.has(name.substring('branch.'.length, last))
		) {
			continue;
		}

		key += entry != null ? `${name}\n${entry}\0` : `${name}\0`;
	}
	return key;
}

/**
 * Reads {@link BaseKeys} for `branch`, normalized the way `getAheadOfBase` reads them. `undefined` when any read
 * failed — an unknown snapshot, so the next `gk` config change reads the base rather than trusting it. A detached
 * HEAD (`branch` undefined) has no stored values to read.
 */
async function readBaseKeys(
	repo: RepositoryService,
	branch: string | undefined,
	signal: AbortSignal | undefined,
): Promise<BaseKeys | undefined> {
	if (branch == null) return noBaseKeys;

	try {
		const [user, detected, recorded] = await Promise.all([
			repo.branches.getStoredUserMergeTargetBranchName?.(branch),
			repo.branches.getStoredDetectedMergeTargetBranchName?.(branch),
			repo.config.getGkConfig?.(`branch.${branch}.gk-merge-base`),
		]);
		return [user?.trim() || undefined, detected?.trim() || undefined, recorded?.trim() || undefined];
	} catch (ex) {
		if (isReadAborted(ex, signal)) throw ex;

		return undefined;
	}
}

function baseKeysEqual(a: BaseKeys, b: BaseKeys): boolean {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function readDirty(
	repo: RepositoryService,
	statusReuseGeneration: boolean | undefined,
	untrackedInSubmodules: boolean | undefined,
	signal: AbortSignal | undefined,
): Promise<boolean | 'untracked'> {
	const read =
		statusReuseGeneration != null
			? readStatusDirty(repo, statusReuseGeneration, untrackedInSubmodules, signal)
			: readWorkingChanges(repo, untrackedInSubmodules, signal);
	// KEEP: awaited only after the branch and base reads, so one of those throwing first leaves this unhandled
	read.catch(noop);
	return read;
}

async function readStatusDirty(
	repo: RepositoryService,
	reuseGeneration: boolean,
	untrackedInSubmodules: boolean | undefined,
	signal: AbortSignal | undefined,
): Promise<boolean | 'untracked'> {
	const status = await repo.status.getStatus({ untracked: 'normal', reuseGeneration: reuseGeneration }, signal);
	if (status == null) return readWorkingChanges(repo, untrackedInSubmodules, signal);
	if (!status.hasChanges) return false;

	return status.untrackedChanges.length === status.files.length ? 'untracked' : true;
}

async function readWorkingChanges(
	repo: RepositoryService,
	untrackedInSubmodules: boolean | undefined,
	signal: AbortSignal | undefined,
): Promise<boolean | 'untracked'> {
	if (
		await repo.status.hasWorkingChanges(
			{ untracked: false, ...(untrackedInSubmodules ? { untrackedInSubmodules: true } : undefined) },
			signal,
		)
	) {
		return true;
	}

	return (await repo.status.hasWorkingChanges({ staged: false, unstaged: false, untracked: true }, signal))
		? 'untracked'
		: false;
}

function noop(): void {}

/**
 * Uses the remote and branch git reported for the upstream; only when it reported neither does this split the name
 * at the longest remote name it starts with (no split when none matches or nothing follows it)
 */
async function toSummaryUpstream(
	repo: RepositoryService,
	upstream: GitTrackingUpstream,
	signal: AbortSignal | undefined,
): Promise<WorktreeSummaryUpstream> {
	const { name, missing } = upstream;

	if (upstream.local) return { name: name, remote: undefined, branch: undefined, missing: missing };

	if (upstream.remote) {
		const { remote } = upstream;
		const branch =
			upstream.remoteBranch || (name.startsWith(`${remote}/`) ? name.substring(remote.length + 1) : undefined);
		return { name: name, remote: branch ? remote : undefined, branch: branch || undefined, missing: missing };
	}

	let remote: string | undefined;
	for (const r of await repo.remotes.getRemotes(undefined, signal)) {
		if (r.name && name.startsWith(`${r.name}/`) && (remote == null || r.name.length > remote.length)) {
			remote = r.name;
		}
	}

	const branch = remote != null ? name.substring(remote.length + 1) : undefined;
	return {
		name: name,
		remote: branch ? remote : undefined,
		branch: branch || undefined,
		missing: missing,
	};
}

/** Whether `e` names `ref` exactly, so it's known to be a ref that moved rather than one that may have */
function isNamedRef(e: WatcherRepoChangeEvent, ref: string): boolean {
	const kind = getRefChangeKind(ref);
	return kind != null && e.refs.has(ref) && !e.unnamedRefKinds.has(kind);
}

function upstreamsEqual(a: WorktreeSummaryUpstream | undefined, b: WorktreeSummaryUpstream | undefined): boolean {
	return (
		a === b ||
		(a != null &&
			b != null &&
			a.name === b.name &&
			a.remote === b.remote &&
			a.branch === b.branch &&
			a.missing === b.missing)
	);
}

function summariesEqual(a: WorktreeSummary, b: WorktreeSummary): boolean {
	return (
		a.repoPath === b.repoPath &&
		a.branch === b.branch &&
		a.detached === b.detached &&
		a.sha === b.sha &&
		a.ahead === b.ahead &&
		a.behind === b.behind &&
		a.dirty === b.dirty &&
		a.stale === b.stale &&
		areEqual(a.baseDependsOn, b.baseDependsOn) &&
		upstreamsEqual(a.upstream, b.upstream) &&
		(a.base === b.base ||
			(a.base != null &&
				b.base != null &&
				a.base.ref === b.base.ref &&
				a.base.ahead === b.base.ahead &&
				a.base.sha === b.base.sha &&
				a.base.forkPoint === b.base.forkPoint &&
				a.base.tier === b.base.tier))
	);
}
