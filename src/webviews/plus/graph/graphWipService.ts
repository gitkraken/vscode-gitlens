import { createWipRowId, getWipRowWorktreePath } from '@gitkraken/commit-graph/wip/identity.js';
import type { CancellationToken } from 'vscode';
import { CancellationTokenSource, Disposable, l10n, Uri } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitFileChangeShape } from '@gitlens/git/models/fileChange.js';
import type { GitGraphRowKind } from '@gitlens/git/models/graph.js';
import type { GitGraphSession } from '@gitlens/git/models/graphSession.js';
import type { GitRevisionReference, GitStashReference } from '@gitlens/git/models/reference.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import { uncommitted } from '@gitlens/git/models/revision.js';
import type { GitStatus } from '@gitlens/git/models/status.js';
import { isConflictStatus } from '@gitlens/git/utils/fileStatus.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { CoalescedRun } from '@gitlens/utils/coalescedRun.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import { getBranchId } from '@gitlens/utils/gitRefs.js';
import { Logger } from '@gitlens/utils/logger.js';
import { areEqual, updateRecordValue } from '@gitlens/utils/object.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import type { StoredGraphWipDraft } from '../../../constants.storage.js';
import type { Container } from '../../../container.js';
import { isContinuingPausedOperation } from '../../../git/actions/pausedOperation.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { getBranchRemote } from '../../../git/utils/-webview/branch.utils.js';
import { formatCommitStats } from '../../../git/utils/-webview/commit.utils.js';
import { countConflictMarkers } from '../../../git/utils/-webview/mergeConflicts.utils.js';
import { getReferenceFromBranch } from '../../../git/utils/-webview/reference.utils.js';
import { getWorktreeHasWorkingChanges } from '../../../git/utils/-webview/worktree.utils.js';
import { toAbortSignal } from '../../../system/-webview/cancellation.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { serializeWebviewItemContext } from '../../../system/webview.js';
import { toOverviewBranch } from '../../shared/overviewBranches.js';
import type { WebviewHost } from '../../webviewProvider.js';
import type { GitBranchShape, Wip, WipStats } from './detailsProtocol.js';
import type { GraphWorkingTreeChange, GraphWorktreeEnrichment } from './graphService.js';
import { buildBranchContextSuffix } from './graphWebview.utils.js';
import type {
	GraphItemContext,
	GraphWipRowsById,
	GraphWipState,
	GraphWipStateById,
	SidebarWorktreeChange,
} from './protocol.js';

/**
 * Grace period before a secondary-WIP filesystem watcher is disposed after its row leaves the
 * viewport. Lets scroll-past-then-back reuse the live watcher instead of thrashing.
 */
const wipWatchGracePeriodMs = 30_000;

/**
 * Minimum spacing between secondary-WIP probe fan-outs for one repo. Every graph state build reaches the
 * probe — including a reuse build that walks no rows — and one logical change arrives as a burst of builds,
 * each a `GraphDataController.stateFreshnessMs` deferral behind the last. Sized to span that burst so it
 * costs one fan-out across every worktree instead of one per build.
 */
const wipProbeCooldownMs = 3000;

/** Collaborators the WIP/working-tree cluster reaches for on the host provider, assembled by
 *  `GraphWebviewProvider.createGraphWipContext()`. `getRepository`/`getSession` read live provider
 *  state; the rest forward to provider methods/state that stay there — revision refs, pinned-ref
 *  lookup, and the cluster's RPC events. */
export type GraphWipServiceContext = {
	container: Container;
	host: WebviewHost<'gitlens.views.graph' | 'gitlens.graph'>;
	getRepository: () => GlRepository | undefined;
	getSession: () => GitGraphSession | undefined;
	getRevisionReference: (
		repoPath: string | undefined,
		id: string | undefined,
		type: GitGraphRowKind | undefined,
	) => GitStashReference | GitRevisionReference | undefined;
	getPinnedRefId: (repoPath: string | undefined) => string | undefined;
	fireSidebarWorktreeChanges: (changes: Record<string, SidebarWorktreeChange | undefined>) => void;
	/** Fires the `wipDraftsChanged` RPC event with the complete per-panel slice — see
	 *  {@link GraphWipService.notifyDidChangeWipDrafts}. */
	fireDraftsChanged: (drafts: Record<string, StoredGraphWipDraft> | undefined) => void;
	/** Fires the `wipWatchesClosed` RPC event with the CUMULATIVE set of shas closed since the panel's
	 *  last `syncWatches` call — see {@link GraphWipService.syncWipWatches}. */
	fireWatchesClosed: (shas: string[]) => void;
	/** Fires the `workingTreeChanged` RPC event — the working-tree TICK's payload, see
	 *  {@link GraphWipService.runNotifyDidChangeWorkingTree}. */
	fireWorkingTreeChanged: (change: GraphWorkingTreeChange) => void;
	/** Fires the `worktreeEnrichment` RPC event — the background PROBE's payload, see
	 *  {@link GraphWipService.probeSecondaryWipInBackground}. Deliberately a separate event from the
	 *  tick's: one save-last slot shared between the two would let a probe swallow a tick's `wip`. */
	fireWorktreeEnrichment: (enrichment: GraphWorktreeEnrichment) => void;
	/** Fires the `wipRefetched` RPC event — fresh WIP for a repo the graph's own working-tree watcher
	 *  can't see, see {@link GraphWipService.runWipRefetch}. */
	fireWipRefetched: (refetch: { repoPath: string; wip?: Wip }) => void;
};

/** Host-side WIP/working-tree cluster for the graph, split out of `GraphWebviewProvider` (R3). Owns
 *  the secondary-worktree watchers, the working-tree change/badge push pipeline, the shared status
 *  cache, and the WIP draft storage. The provider owns state/IPC and injects the collaborators via
 *  {@link GraphWipServiceContext}. */
export class GraphWipService {
	constructor(private readonly context: GraphWipServiceContext) {}

	private get container(): Container {
		return this.context.container;
	}
	private get host(): WebviewHost<'gitlens.views.graph' | 'gitlens.graph'> {
		return this.context.host;
	}
	private get repository(): GlRepository | undefined {
		return this.context.getRepository();
	}
	private get _graphSession(): GitGraphSession | undefined {
		return this.context.getSession();
	}

	private _disposed = false;

	private _computeWorktreeChangesPromise?: Promise<void>;
	private _pendingWorktreeChanges?: Parameters<typeof getWorktreeHasWorkingChanges>[1][];
	/** Last DEFINITE clean/dirty verdict per worktree path, so a sidebar refetch can stamp the bit onto its
	 *  rows instead of blanking them until the next probe lands. */
	private readonly _lastWorktreeChanges = new Map<string, SidebarWorktreeChange>();

	/** Per-secondary-WIP filesystem watchers, keyed by the worktree's synthetic WIP row id. */
	private readonly _wipWatches = new Map<string, Disposable>();

	/** Rows this graph has watched at some point. A watcher OPENING for a row already in here is a RE-open,
	 *  which means coverage lapsed in between and the worktree must be re-read; a first-ever open can have
	 *  missed nothing, so it doesn't pay for one. Bounded by the repo's worktree count. */
	private readonly _wipEverWatched = new Set<string>();

	/** Pending watcher-disposal timers; entries here mean "watcher is lingering past viewport exit". */
	private readonly _wipWatchRemoveTimers = new Map<string, ReturnType<typeof setTimeout>>();

	/** Shas closed (grace-period watcher disposal) since the panel's last `syncWatches` call — the
	 *  CUMULATIVE payload fired on `onWatchesClosed` (see the interface doc). Reset at the top of
	 *  every `syncWipWatches`: a sync proves the panel's watch set is current, so anything it still
	 *  wants was excepted from disposal below and anything it dropped no longer needs reporting. */
	private readonly _pendingClosedWipShas = new Set<string>();

	/** Per-secondary-WIP refetch coordination (timer + in-flight Promise), keyed by secondary WIP sha. */
	private readonly _wipRefetches = new Map<
		string,
		{
			timer?: ReturnType<typeof setTimeout>;
			repo: GlRepository;
			inFlight?: Promise<void>;
			dirty: boolean;
			/**
			 * A watcher tick fired while the graph was hidden, so its refetch was held back rather than
			 * run (a hidden graph shouldn't run `git status`). Flushed by `recoverDeferredSecondaryWip`
			 * on the next visibility/focus regain — mirrors the primary's pending-notification replay so
			 * secondary worktrees don't go stale across a hidden→shown transition.
			 */
			deferred?: boolean;
		}
	>();

	/**
	 * Per-secondary-worktree cache of `getStatus()` results, keyed by worktree path. Consulted on
	 * cold load (`wip.getStats`) for newly-visible rows that don't yet have stats; the FS
	 * watcher hard-`delete`s entries on real changes — a soft `invalidate` would leave the pre-change
	 * read joinable here and re-serve the stale file list, which the generation fence one layer down
	 * can't undo. The live-update path pushes WIP+stats directly via the `wipRefetched` RPC event and
	 * bypasses this cache entirely.
	 */
	private readonly _wipStatusCache = new PromiseCache<string, GitStatus | undefined>({
		createTTL: 1000 * 10, // 10 seconds
	});

	/** Per-repo monotonic WIP freshness marker — see {@link Wip.revision}. Bumped when a `getWipForRepoAndStats`
	 *  read STARTS, so a consumer can discard a payload reflecting an older working tree than one already applied. */
	private readonly _wipRevisions = new Map<string, number>();

	private _wipProbeGeneration = 0;
	private _wipProbeCancellation: CancellationTokenSource | undefined;
	/** The latest probe fan-out: `running` until it settles, `startedAt` fencing the {@link wipProbeCooldownMs}
	 *  window, `repoPath` so a swap always re-probes. A per-run object rather than fields on the service, so a
	 *  superseded run's `finally` settles ITS entry and can't reopen a stale window over the current one. */
	private _wipProbeRun: { repoPath: string; startedAt: number; running: boolean } | undefined;

	/**
	 * Coalesces concurrent `notifyDidChangeWorkingTree` triggers into a single in-flight call, with a
	 * trailing-edge re-fire when more triggers arrive while one is running. Crucially does NOT cancel
	 * the in-flight call — cancelling a `git status` mid-flight would return undefined and we'd skip
	 * the notification, leaving the webview's WIP view one tick behind reality. The previous
	 * `createCancellation('workingTree')` pattern was the source of that storm.
	 */
	private readonly _wipNotify = new CoalescedRun<boolean>(
		() => this.runNotifyDidChangeWorkingTree(),
		() => void this.notifyDidChangeWorkingTree(),
	);
	/** Last-sent payload — used to skip identical pushes. Working-tree watchers fire on any FS
	 *  event in the repo (file saves, branch metadata writes, lock-file twiddles), so most ticks
	 *  produce an unchanged status. Without this gate the webview re-renders the WIP details
	 *  panel on every tick even though nothing visible changed. Same intent as `_lastSentBranchState`
	 *  / `_lastSentWipDrafts`. Stamped inline with the fire: an RPC event has no delivery ack to wait
	 *  on, and none is needed — the visibility buffer replays the newest fire on show, so a fire is
	 *  eventual delivery. Reset alongside `_lastSentWipDrafts` in `setGraph(undefined)`. */
	private _lastSentWipNotificationParams: GraphWorkingTreeChange | undefined;
	/** Highest {@link Wip.revision} handed to the client out-of-band (see `onWipServedOutOfBand`). A push carrying an
	 *  OLDER revision than this is one the client will drop on arrival, so it must not stamp
	 *  `_lastSentWipNotificationParams` — recording content the client never applied dedups away the later push that
	 *  carries it for real. Compared by revision rather than tracked by a captured counter precisely because the
	 *  hazard window opens when the push's `git status` STARTS, not when its notify does. */
	private _lastOutOfBandWipRevision: number | undefined;
	/** The last payload actually FIRED on the `workingTreeChanged` channel (full, revision included) — the replay
	 *  source for late (re)subscribers. An RPC event fired while no handler is registered (session re-validation,
	 *  webview remount) is lost outright, and the content dedup above then suppresses every later tick that
	 *  reproduces the same truth — one lost push becomes permanent staleness. Replaying the newest fire on
	 *  subscribe closes that window; the client's revision ordering drops it when it already holds newer.
	 *  Reset with the rest of the send state in `resetSendState`. */
	private _lastFiredWorkingTreeChange: GraphWorkingTreeChange | undefined;
	/** Replay source for the `workingTreeChanged` RPC event subscription — see {@link _lastFiredWorkingTreeChange}. */
	get lastWorkingTreeChange(): GraphWorkingTreeChange | undefined {
		return this._lastFiredWorkingTreeChange;
	}
	private _lastWorktreeEnrichment: GraphWorktreeEnrichment | undefined;
	get lastWorktreeEnrichment(): GraphWorktreeEnrichment | undefined {
		const latched = this._lastWorktreeEnrichment;
		return latched != null && latched.repoPath === this.repository?.path ? latched : undefined;
	}

	/** Whether the client has ever been given authoritative working-tree content for this graph, by push or by
	 *  out-of-band RPC. Distinct from `_lastSentWipNotificationParams`, which records CONTENT and therefore has to
	 *  be cleared on an out-of-band serve — that clear must not make the badges look stuck and buy a needless
	 *  recovery `git status` on the next focus transition (see `recoverWorkingTreeStatsIfStuck`). */
	private _wipEverServed = false;

	/** A working-tree tick reached the producer while the panel was hidden or not yet ready, so it was
	 *  dropped rather than run. Flushed by {@link flushDeferredWorkingTree} on the next
	 *  visibility/focus/ready regain, which RE-RUNS the producer against the live working tree.
	 *
	 *  Deliberately not the RPC event's `save-last` buffer: that would replay whatever the panel's last
	 *  pre-hide read produced, and a hide can outlive any number of edits. Re-producing costs one
	 *  `git status` at the moment the user is actually looking, and the content dedup below still
	 *  suppresses it when the tree came back unchanged. Mirrors the secondary worktrees' `deferred`
	 *  flag (see `runWipRefetch`), which has always worked this way. */
	private _workingTreeDeferred = false;

	/** Last working-tree count pushed to the view badge — skips redundant `host.badge` writes.
	 *  Reset to -1 (force re-set) on repo swap (`setGraph(undefined)`) and on setting toggle. */
	private _lastBadgeCount = -1;

	private _lastSentWipDrafts: Record<string, StoredGraphWipDraft> | undefined;
	private _lastSentWipDraftsInitialized = false;

	async syncWipWatches(shas: string[]): Promise<void> {
		const wanted = new Set(shas);

		// A sync proves the panel's watch set is current: anything it still wants gets its disposal
		// cancelled below (so it was never really closed), and anything it dropped no longer needs
		// reporting. Safe even against a timer racing this call — the timer's add and its
		// `fireWatchesClosed` run atomically (no `await` in between), so a firing that lost the race
		// against this clear already delivered its (smaller) accumulated payload before the clear ran.
		this._pendingClosedWipShas.clear();

		// Schedule lazy disposal for watchers whose row left the viewport, or cancel a pending
		// disposal if the row is back in view. Rapid scroll-past-then-back reuses the same watcher.
		for (const sha of this._wipWatches.keys()) {
			if (wanted.has(sha)) {
				const pending = this._wipWatchRemoveTimers.get(sha);
				if (pending != null) {
					clearTimeout(pending);
					this._wipWatchRemoveTimers.delete(sha);
				}
				// Belt-and-suspenders against the blanket clear above: a still-wanted row was never
				// actually closed, so a stale closure for it must never survive to the next firing.
				this._pendingClosedWipShas.delete(sha);
				continue;
			}

			if (this._wipWatchRemoveTimers.has(sha)) continue;

			const timer = setTimeout(() => {
				this._wipWatchRemoveTimers.delete(sha);
				const d = this._wipWatches.get(sha);
				if (d == null) return;

				this._wipWatches.delete(sha);
				d.dispose();

				// Drop any pending debounced refetch for this sha. In-flight fetches are not
				// cancelled (matches the `_wipNotify` coalescer precedent) — the late notification
				// is a no-op because the state-provider gates writes on `prevSecondary != null`.
				const refetch = this._wipRefetches.get(sha);
				if (refetch != null) {
					if (refetch.timer != null) {
						clearTimeout(refetch.timer);
					}
					if (refetch.inFlight == null) {
						this._wipRefetches.delete(sha);
					}
				}
				// Coverage for this worktree ends HERE, not when its row left the viewport — tell the panel
				// so it can mark what it holds unverified. Without this the client has to guess from scroll
				// position, which invalidates rows this grace period was keeping covered. Accumulate rather
				// than replace: `onWatchesClosed` is `save-last` buffered, so a per-sha payload would lose a
				// closure to a later one overwriting it before delivery — see the interface doc.
				this._pendingClosedWipShas.add(sha);
				this.context.fireWatchesClosed([...this._pendingClosedWipShas]);
			}, wipWatchGracePeriodMs);
			this._wipWatchRemoveTimers.set(sha, timer);
		}

		// Open watchers for newly visible shas.
		for (const sha of wanted) {
			// Bail out entirely if the provider has been disposed mid-loop — `_wipWatches` was
			// cleared in `dispose()`, so subsequent `.set` calls below would leak watchers that
			// nothing ever tears down.
			if (this._disposed) break;
			if (this._wipWatches.has(sha)) continue;

			// Peer worktrees only — the graph's own repo is already watched by the primary WIP channel.
			const path = getWipRowWorktreePath(sha);
			if (path == null || path === this.repository?.path) continue;

			const repo = await this.container.git.getOrAddRepository(Uri.file(path), {
				opened: false,
				detectNested: true,
			});
			if (this._disposed) break;
			if (repo == null) continue;
			// Double-check: another concurrent call may have claimed this sha while we awaited.
			if (this._wipWatches.has(sha) || !wanted.has(sha)) continue;

			// Use the service-level watch facility so events fire regardless of whether the
			// `GlRepository` is open or closed — secondary worktrees are typically added with
			// `opened: false` (hidden), which leaves `repo.onDidChange` dead (a not-open repo holds
			// no repo-change watch lease). Going through `repo.git.watch()` routes around that gating
			// without flipping the repo to "open" (which would inflate `openRepositoryCount` and
			// surface the worktree in multi-repo UI).
			const watcher = await repo.git.watch({ workingTreeDelayMs: 500 });
			if (watcher == null) continue;
			// Re-check after the await — provider may have been disposed, or another sync may have
			// claimed this sha.
			if (this._disposed || this._wipWatches.has(sha) || !wanted.has(sha)) {
				watcher.dispose();
				if (this._disposed) break;
				continue;
			}

			this._wipWatches.set(
				sha,
				Disposable.from(
					// Hard-evict (not soft-`invalidate`) the webview-level cache so the refetch doesn't read it warm.
					// The status generation is advanced once at the watch session, before any subscriber runs (see
					// `GitProviderService`'s global wiring), so a closed secondary worktree's changes still fence
					// in-flight status reads — this handler only refreshes the webview cache.
					watcher.onDidChangeWorkingTree(() => {
						this._wipStatusCache.delete(path);
						this.queueWipRefetch(sha, repo);
					}),
					// `onDidChangeWorkingTree` covers FS edits to tracked/untracked files. Index,
					// `.gitignore` edits, paused-op, and branch-tracking changes (staging from the
					// CLI, ignoring/un-ignoring files, rebase progress, fetch/publish) only surface
					// via the structural `onDidChange` event — mirror the WIP triggers the primary
					// fires from `onRepositoryChanged` (see `index`/`ignores` and
					// `head`/`heads`/`remotes`/`config` — a branch-only `.git/config` write, like setting an
					// upstream, comes as `config` alone) so the secondary panel stays reactive to those
					// same changes.
					watcher.onDidChange(e => {
						if (!e.changed('index', 'ignores', 'pausedOp', 'head', 'heads', 'remotes', 'config')) return;

						// (generation already advanced at the watch session; this handler just refreshes the webview cache)
						this._wipStatusCache.delete(path);
						this.queueWipRefetch(sha, repo);
					}),
					watcher,
				),
			);
			// A closure for this sha may already be sitting in the accumulated set (fired before this
			// re-open, delivery still outstanding) — drop it so a future firing doesn't replay a
			// closure against a watch that's live again.
			this._pendingClosedWipShas.delete(sha);

			// Read once on RE-open. A watcher only reports changes made while it exists, so everything that
			// happened to this worktree between the last watcher closing and this one opening reached
			// nobody — and for the details panel there is no other channel: it repaints from the wip the
			// host PUSHES, so with no tick it keeps rendering a pre-gap file list indefinitely.
			// A first-ever open is skipped: there's no prior coverage to have missed anything, the row's
			// stats ride the visible-range scan, and the panel block-fetches on first selection. Paying
			// there would cost a full wip payload — file list, conflict markers, and a FORCED paused-op read
			// that no cache absorbs — plus a push, for every row of a first scroll-through.
			if (this._wipEverWatched.has(sha)) {
				this.queueWipRefetch(sha, repo);
			}
			this._wipEverWatched.add(sha);
		}
	}

	private queueWipRefetch(sha: string, repo: GlRepository) {
		let entry = this._wipRefetches.get(sha);
		if (entry == null) {
			entry = { repo: repo, dirty: false };
			this._wipRefetches.set(sha, entry);
		} else {
			entry.repo = repo;
		}

		// Concurrent fetch will absorb this change via the `dirty` flag and re-fire on
		// completion — don't run a second `git status` for the same worktree in parallel.
		if (entry.inFlight != null) {
			entry.dirty = true;
			return;
		}

		if (entry.timer != null) {
			clearTimeout(entry.timer);
		}
		entry.timer = setTimeout(() => {
			entry.timer = undefined;
			void this.runWipRefetch(sha);
		}, 250);
	}

	private async runWipRefetch(sha: string): Promise<void> {
		const entry = this._wipRefetches.get(sha);
		if (entry == null) return;
		// Watcher disposed during debounce — drop without a fetch.
		if (!this._wipWatches.has(sha)) {
			this._wipRefetches.delete(sha);
			return;
		}
		// Graph hidden or still coming up — defer rather than drop. Running `git status` for an unseen
		// panel is wasted work, but silently discarding the tick would leave the secondary's WIP/paused-op
		// stale with no recovery (the primary's tick defers for the same reason — see
		// `_workingTreeDeferred`). A tick landing inside a reveal/rebuild window is the same story:
		// `!host.ready` is a moment, not a verdict — the delivery side below already refuses to gate on
		// it. Keep the entry and mark it deferred; `recoverDeferredSecondaryWip` flushes it on the next
		// visibility/focus regain.
		if (!this.host.ready || !this.host.visible) {
			entry.deferred = true;
			return;
		}

		entry.deferred = false;

		const promise = (async () => {
			try {
				const result = await this.getWipForRepoAndStats(entry.repo);
				if (result == null) return;
				// Only bail if the whole provider is gone. Deliberately DON'T gate on
				// `!this._wipWatches.has(sha)`: the grace-period timer can dispose this row's watcher
				// while this fetch is in flight, but the worktree is still tracked in
				// `wipRowsById`, so delivering the fresh stats keeps the row correct when it
				// scrolls back into view (otherwise the update is silently dropped and the row stays
				// stale). The stateProvider ignores fires for rows it no longer tracks (its
				// `prevSecondary != null` gate). Don't gate on `host.ready` either — the event's
				// `save-last` buffer holds the newest fire until the panel can take it.
				if (this._disposed) return;

				// Another direct-to-client serve. No-ops for a secondary (the guard inside only tracks the primary),
				// but every serving channel calls it unconditionally — the dedup's correctness shouldn't rest on
				// re-deriving which repos can reach which path.
				this.onWipServedOutOfBand(entry.repo, result.wip.revision);

				this.context.fireWipRefetched({ repoPath: entry.repo.path, wip: result.wip });
			} finally {
				entry.inFlight = undefined;
				if (entry.dirty) {
					entry.dirty = false;
					// Re-arm immediately — the in-flight already absorbed the debounce window.
					void this.runWipRefetch(sha);
				} else {
					// `entry.timer` is always null here: queueWipRefetch short-circuits while
					// `inFlight` is set, so no new timer can have been armed during the fetch.
					this._wipRefetches.delete(sha);
				}
			}
		})();
		entry.inFlight = promise;
		await promise;
	}

	/**
	 * Flush secondary-WIP refetches that a watcher tick deferred while the graph was hidden (see
	 * `runWipRefetch`). Re-queues only entries flagged `deferred`, so a normal hide→show with no
	 * pending change does zero git work; the `queueWipRefetch`/`runWipRefetch` in-flight+dirty dedup
	 * collapses any overlap (visibility + focus both firing, or a flush racing a fresh tick) into a
	 * single status read. Restores the `getWipState().isLive` invariant — the cache becomes current
	 * again, so the in-graph paused-op badge updates and the details panel's select-time
	 * revalidation can keep trusting `isLive`.
	 */
	recoverDeferredSecondaryWip(): void {
		if (this._disposed || !this.host.ready || !this.host.visible) return;

		for (const [sha, entry] of this._wipRefetches) {
			if (!entry.deferred) continue;

			entry.deferred = false;
			this.queueWipRefetch(sha, entry.repo);
		}
	}

	/**
	 * Flush a working-tree tick the producer dropped while the panel was hidden or not yet ready (see
	 * {@link _workingTreeDeferred}). RE-RUNS the producer rather than replaying a payload: what the
	 * panel needs on show is the working tree as it is NOW, and a hide can span any number of edits.
	 * The content dedup makes a hide with no net change cost one `git status` and no push; the
	 * `_wipNotify` coalescer collapses this with any concurrent tick.
	 */
	flushDeferredWorkingTree(): void {
		if (this._disposed || !this._workingTreeDeferred) return;
		if (!this.host.ready || !this.host.visible) return;

		this._workingTreeDeferred = false;
		void this.notifyDidChangeWorkingTree();
	}

	/** Lazy escalation for the rare case where both the initial-state stats fetch AND the
	 *  500ms one-shot retry returned undefined (git busy / locked / antivirus during ready-up).
	 *  `!_wipEverServed` means no authoritative working-tree content has ever reached the client for this
	 *  graph — so the header/row badges are rendering nothing. Recover on the next visibility/focus
	 *  transition: cheap (a single `git status` only when actually needed) and aligned with when the user
	 *  is actually looking. No-op once anything has been served. */
	recoverWorkingTreeStatsIfStuck(): void {
		if (this._disposed || this.repository == null) return;
		if (this._wipEverServed) return;

		void this.notifyDidChangeWorkingTree();
	}

	/** The last verdict this service probed for `path`, or `undefined` when it has never had one. */
	getLastWorktreeChange(path: string): SidebarWorktreeChange | undefined {
		return this._lastWorktreeChanges.get(path);
	}

	computeWorktreeChanges(worktrees: Parameters<typeof getWorktreeHasWorkingChanges>[1][]): void {
		if (this._computeWorktreeChangesPromise != null) {
			this._pendingWorktreeChanges = worktrees;
			return;
		}

		this._computeWorktreeChangesPromise = this.doComputeWorktreeChanges(worktrees).finally(() => {
			this._computeWorktreeChangesPromise = undefined;
			const pending = this._pendingWorktreeChanges;
			this._pendingWorktreeChanges = undefined;
			if (pending != null) {
				this.computeWorktreeChanges(pending);
			}
		});
	}

	private async doComputeWorktreeChanges(worktrees: Parameters<typeof getWorktreeHasWorkingChanges>[1][]) {
		try {
			// Bounded and CHEAP-ONLY — this answers "does the row get a pencil or a check", nothing more.
			// `git diff --quiet` (+ untracked probe) settles that and short-circuits; no `git status` runs
			// here. The `+N ~M -K` breakdown is fetched per worktree when its row tooltip opens
			// (`getWorktreeWipStats`), so a repo where `git status` is slow pays only for the rows the user
			// actually hovers.
			const targets = worktrees.filter(w => w.type !== 'bare');
			const entries: (readonly [string, SidebarWorktreeChange | undefined])[] = [];
			const probeConcurrency = 4;
			let nextTarget = 0;
			await Promise.allSettled(
				Array.from({ length: Math.min(probeConcurrency, targets.length) }, async () => {
					while (nextTarget < targets.length) {
						const w = targets[nextTarget++];
						// Must match the `uri` key `graphPanelsService` stamps on the worktree row (normalized
						// `w.path`), which is what the webview's `sidebarState` looks the change up by — NOT
						// `w.uri.fsPath`, which disagrees with `w.path` on Windows (`C:\...` vs `c:/...`).
						const path = w.path;

						// Per-iteration, so one worktree's failure can't kill this worker and silently strand
						// the rest of its share of `targets` (the outer allSettled only covers the workers).
						try {
							// The probe rejects when git fails. Reporting "No changes" because it FAILED is worse
							// than reporting nothing: an undefined entry leaves the row's previous state alone, a
							// definite `false` paints a clean pill over a worktree that may well be dirty.
							const hasChanges = await getWorktreeHasWorkingChanges(this.container, w);
							entries.push([path, hasChanges == null ? undefined : { hasChanges: hasChanges }] as const);
						} catch {
							// Leave this worktree's row untouched rather than asserting a verdict we don't have.
							entries.push([path, undefined] as const);
						}
					}
				}),
			);
			const changes: Record<string, SidebarWorktreeChange | undefined> = {};
			const probed = new Set<string>();
			for (const [path, entry] of entries) {
				changes[path] = entry;
				probed.add(path);
				// An `undefined` entry is "unknown", not "clean" — keep the last verdict rather than
				// downgrading the row to no pill at all.
				if (entry != null) {
					this._lastWorktreeChanges.set(path, entry);
				}
			}

			for (const path of this._lastWorktreeChanges.keys()) {
				if (!probed.has(path)) {
					this._lastWorktreeChanges.delete(path);
				}
			}

			this.context.fireSidebarWorktreeChanges(changes);
		} catch {
			// Ignore — non-critical async enhancement
		}
	}

	/** Mirrors the SCM view's change-count badge onto the Graph's panel-tab view. Only the panel
	 *  WebviewView can carry a badge (`host.is('view')`); the editor-tab variant no-ops. */
	updateWorkingTreeBadge(stats: { added: number; deleted: number; modified: number } | undefined): void {
		if (!this.host.is('view') || !configuration.get('graph.showWorkingTreeBadge')) return;

		const count = stats != null ? stats.added + stats.deleted + stats.modified : 0;
		if (count === this._lastBadgeCount) return;

		this._lastBadgeCount = count;
		// Panel-container views ignore `badge = undefined`, so a zeroed value renders as no badge.
		this.host.badge =
			count > 0
				? { value: count, tooltip: `${count} working tree change${count === 1 ? '' : 's'}` }
				: { value: 0, tooltip: '' };
	}

	notifyDidChangeWorkingTree(): Promise<boolean> {
		return this._wipNotify.run();
	}

	/** Recovery for transient initial-state cancellations. Fires once shortly after a `getState`
	 *  whose `getWorkingTreeStatsAndPausedOperations` returned undefined — without it, the
	 *  webview would sit on no status for the graph's own WIP row (and the header/row badges would render
	 *  nothing) until an unrelated FS event happened to trigger the watcher.
	 *
	 *  Resets the dedup cache before re-notifying so a prior stale-but-non-null
	 *  `_lastSentWipNotificationParams` (e.g. a partial push during ready-up) can't dedup-equal
	 *  the corrective payload and suppress it — the whole point of the retry is to force a
	 *  fresh push through. The repo-identity guard inside `runNotifyDidChangeWorkingTree` still
	 *  protects against pushing for a stale repo if the user swapped during the 500ms window. */
	scheduleInitialWorkingTreeStatsRetry(): void {
		setTimeout(() => {
			if (this._disposed || this.repository == null) return;

			this._lastSentWipNotificationParams = undefined;
			void this.notifyDidChangeWorkingTree();
		}, 500);
	}

	@trace()
	private async runNotifyDidChangeWorkingTree(): Promise<boolean> {
		if (!this.host.ready || !this.host.visible) {
			// Don't read a working tree nobody is looking at. Record that a tick was owed and RE-PRODUCE it
			// on the next visibility/focus/ready regain (`flushDeferredWorkingTree`) — never buffer the
			// event, which would replay a pre-hide read the user has since edited past.
			this._workingTreeDeferred = true;

			// The webview can't update while hidden, but the panel-tab badge should stay live (matches
			// SCM). Recompute the count off a lightweight status — only when a badge actually exists
			// (panel view + setting enabled), so the editor variant and disabled case stay zero-cost.
			// Fire-and-forget to keep the early return fast; guard the repo identity in the callback,
			// and skip undefined (cancelled/failed) so we never fabricate a zero and clear the badge.
			if (this.host.is('view') && configuration.get('graph.showWorkingTreeBadge') && this.repository != null) {
				const repo = this.repository;
				void this.getWorkingTreeStatsAndPausedOperations().then(state => {
					if (state != null && this.repository === repo) {
						this.updateWorkingTreeBadge(state.workDirStats);
					}
				});
			}
			return false;
		}

		const repo = this.repository;
		if (repo == null || !this.container.git.repositoryCount) return false;

		// Hard-`delete` (not soft-`invalidate`): a soft invalidate leaves the in-flight pre-change
		// `git status` joinable by `getOrCreate` below, which would re-serve the pre-change file list.
		// The status sub-provider's generation stamp stops the same join one layer down.
		this._wipStatusCache.delete(repo.path);

		// Single `git status` per working-tree tick. The details panel previously did a second
		// `getWip` RPC after the host sent stats — both runs returned the same status data, just
		// derived differently. Pushing the full WIP here eliminates the round-trip AND removes
		// the dedup gymnastics that used to mis-skip mixed↔fully-staged transitions: the panel
		// just applies whatever the host last sent.
		// Guarded: callers `void` this per-FS-event path, so a throw (e.g. `getWipRows`'s worktree
		// feature-support check on an old git) would surface as an unhandled rejection.
		// Skipping the push matches the failed-status handling below; the next tick re-tries (the
		// coalescer's trailing refire still runs — it refires on settle, resolve or reject alike).
		let wipAndStatsResult;
		let wipRows;
		try {
			[wipAndStatsResult, wipRows] = await Promise.all([this.getWipForRepoAndStats(repo), this.getWipRows()]);
		} catch (ex) {
			Logger.debug(`GraphWipService: working-tree push failed; skipping; ${String(ex)}`);
			return false;
		}

		// Failed status fetch (cancelled / hard error) — skip the notification rather than pushing
		// a fabricated zero state. The next tick re-tries.
		if (wipAndStatsResult === undefined) return false;

		// Drop the push if the active repo changed during the await — pushing RepoA's WIP after
		// the user switched to RepoB would corrupt the webview's view of "what repo's WIP this is"
		// and pin the wrong payload in `_lastSentWipNotificationParams`, blocking the legitimate
		// next push for the new repo. The new repo's own watcher tick will produce a fresh push.
		if (this.repository !== repo) return false;

		// Update the panel-tab badge from the same status we just fetched — no extra git cost.
		this.updateWorkingTreeBadge(wipAndStatsResult.wip.stats);

		// Overview entries for this repo's branch are updated inline by the webview's notification
		// handler from the same `wip` payload above (`mergeOverviewWipForRepo`). The previous bulk
		// fanout that re-probed every visible branch on every primary FS event is gone — non-live
		// entries (opened worktrees whose graph WIP row is off-screen) refresh lazily when the
		// overview panel becomes visible, served from `_wipStatusCache` when warm.
		const params: GraphWorkingTreeChange = {
			wipRowsById: wipRows.rows,
			// The graph's own worktree is an ordinary entry in the hot plane — its status group comes
			// from the `git status` we just ran, alongside the enumeration state for its peers.
			wipStateById: { ...wipRows.state, [createWipRowId(repo.path)]: toWipState(wipAndStatsResult.wip.stats) },
			wip: wipAndStatsResult.wip,
			repoPath: repo.path,
		};
		// Skip identical pushes. Working-tree events fire on any FS write in the repo (file saves,
		// `.git/index.lock` twiddles, branch-metadata writes), so most ticks reproduce the prior
		// status verbatim. `wipRowsById`/`wipStateById` and `wip` (with stats embedded as `wip.stats`) all
		// derive from the same `git status` — when `wip` is unchanged the others are too. Same dedup pattern as
		// `_lastSentBranchState`. Compared by CONTENT: `wip.revision` is a per-read freshness marker that
		// changes on EVERY producer run, so including it would make every payload unequal and push a
		// byte-identical WIP on every FS write. Suppressed payloads are never sent, so they can't arrive
		// late and disturb the consumer's revision ordering.
		const comparable = stripWipRevision(params);
		if (this._lastSentWipNotificationParams != null && areEqual(this._lastSentWipNotificationParams, comparable)) {
			Logger.debug(
				`GraphWipService: working-tree push suppressed as identical (revision=${params.wip?.revision})`,
			);
			return false;
		}

		// Fire and stamp in one synchronous step. The legacy channel had to defer the stamp to the send's
		// resolution because a `postMessage` to a hidden webview silently failed; an RPC event has no send
		// to fail — the fire lands in the visibility buffer, whose newest entry replays on show. Nothing
		// awaits between the repo-identity guard above and here, so the old post-await re-check is moot too.
		// (The legacy notification's `silent` flag evaporates with it: `silent` only suppressed the view's
		// postMessage progress indicator, and the RPC layer has no progress coupling at all.)
		//
		// Delivered still isn't APPLIED: the client orders by `Wip.revision` and drops anything older than an
		// out-of-band `getWip` already gave it. Stamping a dropped payload would record content the client
		// doesn't hold and suppress the later push that carries it for real. The read above is the slow part
		// (seconds on a cold repo), and an out-of-band serve most often lands DURING it — so compare
		// revisions, which covers the whole read window, rather than a counter captured at some point inside
		// it. An unstamped payload has no ordering to lose: the client always applies it.
		const revision = params.wip?.revision;
		this._lastFiredWorkingTreeChange = params;
		// KEEP: the enrichment replay lands after this one on subscribe, so it must not carry older topology.
		if (this._lastWorktreeEnrichment?.repoPath === params.repoPath) {
			this._lastWorktreeEnrichment = rebaseWorktreeEnrichment(this._lastWorktreeEnrichment, params);
		}
		this.context.fireWorkingTreeChanged(params);
		this._wipEverServed = true;
		const stamped =
			revision == null || this._lastOutOfBandWipRevision == null || revision > this._lastOutOfBandWipRevision;
		if (stamped) {
			this._lastSentWipNotificationParams = comparable;
		}
		Logger.debug(
			`GraphWipService: working-tree push fired (revision=${revision}, files=${
				params.wip?.changes?.files?.length ?? 0
			}, stamped=${stamped})`,
		);
		return true;
	}

	/**
	 * Fires the `wipDraftsChanged` RPC event with the complete per-panel slice. The event's
	 * `save-last` buffer replaces the old hidden-webview pending-notification queue — a hidden
	 * webview just replays the newest fire on show, and the deep-equal dedup below still collapses
	 * the storage watcher's self-echo of this panel's own write.
	 */
	@trace()
	notifyDidChangeWipDrafts(): void {
		if (this.repository == null) return;

		// Slice the storage record to entries this panel's repo can display so an unrelated
		// repo's keystroke doesn't fan a full cross-repo map to every open graph instance.
		// Self-echo from this panel's own write short-circuits via the `areEqual` check below.
		// Use a separate `_initialized` flag rather than a `!== undefined` sentinel so the
		// short-circuit also covers the "storage is empty, slice is undefined" case after the
		// first send — otherwise every storage event would re-fire `undefined`.
		const slice = this.sliceWipDraftsForPanel();
		if (this._lastSentWipDraftsInitialized && areEqual(this._lastSentWipDrafts, slice)) {
			return;
		}

		this._lastSentWipDrafts = slice;
		this._lastSentWipDraftsInitialized = true;
		this.context.fireDraftsChanged(slice);
	}

	sliceWipDraftsForPanel(): Record<string, StoredGraphWipDraft> | undefined {
		const all = this.container.storage.getWorkspace('graph:wipDrafts');
		if (all == null) return undefined;

		const repoPath = this.repository?.path;
		const worktrees = this._graphSession?.current.worktrees;
		// Pre-graph load — fall back to the full map so initial state isn't blanked.
		if (repoPath == null || worktrees == null) return all;

		const paths = new Set<string>([repoPath]);
		for (const wt of worktrees) {
			paths.add(wt.path);
		}
		const slice: Record<string, StoredGraphWipDraft> = {};
		for (const path of paths) {
			const draft = all[path];
			if (draft != null) {
				slice[path] = draft;
			}
		}
		return slice;
	}

	// Deliberately minimal — the branch, the worktree path, and the change stats, nothing else. The commit is the
	// worktree's own `uncommitted` pseudo-commit, so its `repoPath` IS the worktree's path (peer WIP
	// rows route through their worktree's repository service).
	async getWipTooltip(commit: GitCommit, cancellation: CancellationToken): Promise<string> {
		const [detailsResult, branchResult] = await Promise.allSettled([
			GitCommit.ensureFullDetails(commit, { include: { stats: true } }),
			this.container.git.getRepositoryService(commit.repoPath).branches.getBranch(),
		]);

		if (cancellation.isCancellationRequested) throw new CancellationError();

		// A failed stats load must fail the hover — falling through would render 'No working changes'
		// for a worktree that may be dirty (the very state that put the WIP row on screen). The branch
		// line is garnish, so ITS failure stays tolerated.
		if (detailsResult.status === 'rejected') throw detailsResult.reason;

		const branch = getSettledValue(branchResult);
		const branchLine = branch != null ? `$(git-branch) \`${branch.name}\`` : undefined;
		const workingTreeLine = `$(folder) \`${commit.repoPath}\``;

		const statsShort = formatCommitStats(commit.stats, 'stats', { color: true });
		const statsExpanded = formatCommitStats(commit.stats, 'expanded', {
			addParenthesesToFileStats: true,
			color: true,
			separator: ', ',
		});
		const statsLine = statsShort
			? statsExpanded
				? `${statsShort} ${statsExpanded}`
				: statsShort
			: l10n.t('No working changes');

		return `${statsLine}\n\n${branchLine ? `${branchLine}\\\n` : ''}${workingTreeLine}`;
	}

	/** Runs the worktree clean/dirty probe OFF the load path and pushes the enriched metadata
	 *  through the guarded working-tree channel (the webview's `mergeWipState` folds the probe
	 *  fields into whatever anchors it already has). */
	probeSecondaryWipInBackground(): void {
		const repo = this.repository;
		if (repo == null) return;

		// The probed fields (`hasChanges`/`hasUnpushed`) have exactly one consumer — the overview bar — so
		// there's nothing to spend a per-worktree `git diff`/`ls-files` fan-out (plus the unpublished walk)
		// on while the bar is turned off. `dirtyWorktrees` needs them to decide which secondaries earn a
		// pill; `always`/`worktrees` need them for accurate pill indicators. `onConfigurationChanged`
		// re-runs this when the setting turns back on.
		if (configuration.get('graph.overviewBar.visibility') === 'never') return;

		// One fan-out per repo per window: join the run already in flight, and drop anything landing inside the
		// window it started in. The walk re-`git diff`s every worktree for an answer a state rebuild can't have
		// changed, and the burst's tail lands just after the run settles — which is why the in-flight check alone
		// doesn't cover it. Dropping is invisible: the payload is enrichment-only and `mergeWipState` keeps the
		// last probe's fields, so the bar holds the previous answer rather than blanking.
		const last = this._wipProbeRun;
		if (last?.repoPath === repo.path && (last.running || performance.now() - last.startedAt < wipProbeCooldownMs)) {
			return;
		}

		const generation = ++this._wipProbeGeneration;
		// Cancel a fan-out still running for a DIFFERENT repo (rapid reloads / repo swaps): its results are
		// discarded by the generation guard below anyway, so letting it keep spawning only stacks processes
		// against the repo the user is no longer looking at.
		this._wipProbeCancellation?.cancel();
		this._wipProbeCancellation?.dispose();
		const cancellable = new CancellationTokenSource();
		this._wipProbeCancellation = cancellable;
		const run = { repoPath: repo.path, startedAt: performance.now(), running: true };
		this._wipProbeRun = run;

		void (async () => {
			try {
				const wipRows = await this.getWipRows(cancellable.token, { probeChanges: true });
				if (this._disposed || generation !== this._wipProbeGeneration || this.repository !== repo) return;

				// Nothing to report without a PEER: the probe only fills peers' dirty/unpushed bits (the
				// graph's own worktree gets authoritative stats from the working-tree push), and the
				// topology this would carry is the same one `getState` already sent.
				const primaryWipRowId = createWipRowId(repo.path);
				if (!Object.keys(wipRows.rows).some(id => id !== primaryWipRowId)) {
					this._lastWorktreeEnrichment = undefined;
					return;
				}

				const enrichment: GraphWorktreeEnrichment = {
					repoPath: repo.path,
					wipRowsById: wipRows.rows,
					wipStateById: wipRows.state,
				};
				this._lastWorktreeEnrichment = enrichment;

				// Hidden panel — DROP, don't defer. Same reasoning the cooldown drop above already rests on:
				// the payload is enrichment-only and `mergeWipState` keeps the last probe's fields, so the bar
				// holds its previous answer rather than blanking. The next visible state build past the
				// cooldown re-probes, so there's nothing to recover. (The tick can't drop like this — it's the
				// only source of the primary's `wip`, hence its deferred flag.)
				if (!this.host.visible) return;

				this.context.fireWorktreeEnrichment(enrichment);
			} catch {
			} finally {
				run.running = false;
				if (this._wipProbeCancellation === cancellable) {
					this._wipProbeCancellation = undefined;
				}
				cancellable.dispose();
			}
		})();
	}

	/**
	 * Enumerates EVERY worktree of the graph's repo — the graph's own ("primary") included — into the
	 * two uniform WIP planes: stable topology (`rows`) and hot state (`state`). The primary is an
	 * ordinary entry: its row anchors like any other, and its hot state is filled in by whichever
	 * caller has the `git status` (the working-tree push / `getState`), since this walk deliberately
	 * doesn't run one.
	 */
	@trace({ exit: r => `worktrees=${Object.keys(r.rows).length}` })
	async getWipRows(
		cancellation?: CancellationToken,
		options?: { probeChanges?: boolean },
	): Promise<{ rows: GraphWipRowsById; state: GraphWipStateById }> {
		const result: { rows: GraphWipRowsById; state: GraphWipStateById } = { rows: {}, state: {} };
		// Capture the active repo at entry so the post-await reads below see a stable target. If
		// the user switches repos while `getWorktrees` is in flight, `this.repository` may have
		// moved to a different repo by the time we filter and assemble — the captured `repo` keeps
		// the function's output internally consistent (matches the worktrees it just fetched).
		const repo = this.repository;
		if (repo == null) return result;

		const worktrees = await repo.git.worktrees?.getWorktrees(undefined, toAbortSignal(cancellation));
		if (!worktrees?.length) return result;

		// Cheap clean/dirty probe per secondary worktree — ONLY when `probeChanges` is set (the
		// graph-load build), never on the per-working-tree-tick push, so we don't re-stat every
		// worktree on each FS event (the bulk fanout the per-tick path deliberately dropped).
		// `getWorktreeHasWorkingChanges` (`git diff --quiet` + untracked probe) short-circuits and
		// is far cheaper than the full stats the WIP bar fetches lazily on hover. Lets the bar
		// surface a worktree that has changes before its `workDirStats` are ever requested; visible
		// rows derive clean/dirty from their fetched `workDirStats` instead and ignore this.
		let hasChangesByPath: Map<string, boolean | undefined> | undefined;
		// Per local-only secondary worktree (branch without an upstream): cheap `rev-list --not --remotes`
		// presence probe so the WIP bar can flag unpushed commits. Tracked branches get their ahead count
		// for free from `branch.upstream.state` (computed in the loop below), so they're NOT probed here.
		// Gated on `probeChanges` like the dirty probe, and skipped entirely when the repo has no remotes
		// (with none, every local branch would falsely read as unpushed). Preserved client-side by
		// `mergeWipState` between graph loads.
		let hasUnpushedByPath: Map<string, boolean | undefined> | undefined;
		if (options?.probeChanges) {
			const changesMap = new Map<string, boolean | undefined>();
			const unpushedMap = new Map<string, boolean | undefined>();
			const hasRemotes = (await repo.git.remotes.getRemotes(undefined, toAbortSignal(cancellation))).length > 0;
			const targets = worktrees.filter(wt => wt.type !== 'bare' && wt.path !== repo.path);

			// One walk answers every local-only worktree instead of a spawn each: they share the repo's
			// object store and `refs/remotes`, so a single `cwd` covers them all. Runs CONCURRENTLY with the
			// dirty fan-out below rather than inside it — interleaved, one slow walk stalled every dirty
			// probe queued behind it, and the dirty bit is what the bar renders first.
			const unpushedProbe = async (): Promise<void> => {
				if (!hasRemotes) return;

				const localOnly = targets.filter(wt => wt.branch?.upstream == null && wt.sha != null);
				if (!localOnly.length) return;

				try {
					const unpublished = await this.container.git
						.getRepositoryService(repo.path)
						.commits.filterUnpublishedShas?.(
							[...new Set(localOnly.map(wt => wt.sha!))],
							{ priority: 'background' },
							toAbortSignal(cancellation),
						);
					if (unpublished == null) return;

					for (const wt of localOnly) {
						unpushedMap.set(wt.path, unpublished.has(wt.sha!));
					}
				} catch {
					// Isolated on purpose: `filterUnpublishedShas` throws rather than report a wrong `false`
					// for the whole batch, and an escaping throw here would abort the dirty fan-out too.
					// Leaving the map unset degrades to "unknown", which omits the field.
				}
			};

			// Bounded concurrency ON PURPOSE: an all-at-once fan-out across many worktrees spawns a
			// git-process storm (`diff --quiet` + `ls-files` each) that starves whatever else is
			// touching the repo — most visibly the graph's own rows walk during a load. `background`
			// priority so the queue yields it to anything user-initiated.
			const probeConcurrency = 4;
			let nextTarget = 0;
			await Promise.allSettled([
				unpushedProbe(),
				...Array.from({ length: Math.min(probeConcurrency, targets.length) }, async () => {
					while (nextTarget < targets.length) {
						if (cancellation?.isCancellationRequested) return;

						const wt = targets[nextTarget++];
						// Per-iteration, so a failed probe leaves only its own worktree unknown (field omitted)
						// instead of ending this worker and stranding its share of `targets`
						try {
							changesMap.set(
								wt.path,
								await getWorktreeHasWorkingChanges(this.container, wt, { priority: 'background' }),
							);
						} catch {}
					}
				}),
			]);
			hasChangesByPath = changesMap;
			hasUnpushedByPath = unpushedMap;
		}

		// Branch-id → worktree for `toOverviewBranch` below (it looks the worktree up by `branch.id` to
		// fill the branch's `worktree` field). Built once for the whole loop rather than a throwaway
		// single-entry Map per iteration.
		const worktreesByBranch = new Map(worktrees.filter(wt => wt.branch != null).map(wt => [wt.branch!.id, wt]));

		// Every known worktree, the graph's own included. Emit row-anchor topology only; workDirStats
		// are fetched on-demand via wip.getStats when the GK component fires onWipShasMissingStats
		// for visible rows (peers), or ride the working-tree push (the graph's own).
		// Always return an object (empty when there are no worktrees) — undefined would be dropped by
		// JSON.stringify, and the webview's full-state push handler only refreshes
		// `wipRowsById` when the field is present, so removing the last peer worktree
		// would leave a phantom anchor in the webview state until another full push arrived.
		for (const wt of worktrees) {
			// Bare worktrees have no working tree at all, so they get no row. An UNBORN HEAD does have one —
			// a branch with no commits yet can still hold uncommitted work — so it gets a row with no
			// `parentSha`, which is exactly what the field documents. The graph's interleave drops a peer it
			// can't anchor, but the WIP bar and branch selection read `wipRowsById` directly and would
			// otherwise never see the worktree at all.
			if (wt.type === 'bare') continue;

			// Use the MAIN repo's path for branchRef so it matches the format scope uses (see
			// `setScope` in graph-app.ts) — `GitWorktree.repoPath` is the main repo's path anyway.
			// Detached worktrees have no `wt.branch`; leaving `branchRef` undefined defers them
			// to the graph component's SHA filter.
			const branchName = wt.branch?.name;
			// Unpushed state. Tracked branches: `ahead` (free, every build) drives both the hover count
			// and the `↑` (`ahead > 0`). Local-only branches (no upstream): no count — the `↑` comes from
			// the probe above (probe build only; preserved between loads by `mergeWipState`).
			const ahead = wt.branch?.upstream?.state.ahead;
			let hasUnpushed: boolean | undefined;
			if (wt.branch?.upstream != null) {
				hasUnpushed = (ahead ?? 0) > 0;
			} else if (hasUnpushedByPath != null) {
				hasUnpushed = hasUnpushedByPath.get(wt.path);
			}
			const branchRef = branchName != null ? getBranchId(repo.path, false, branchName) : undefined;
			// Overview projection of the worktree's branch, so the WIP bar's hover has full branch data even
			// when the branch missed the overview's active/recent cut. Pure sync — `wt.branch` is already
			// loaded. `id`/`repoPath` are re-stamped from the MAIN repo path so they match `branchRef` (and
			// therefore the ids `state.overview` and `overviewEnrichment` are keyed by).
			const branch =
				wt.branch != null && branchRef != null
					? {
							...toOverviewBranch(wt.branch, worktreesByBranch, wt.opened),
							id: branchRef,
							repoPath: repo.path,
						}
					: undefined;
			const id = createWipRowId(wt.path);
			result.rows[id] = {
				repoPath: wt.path,
				parentSha: wt.sha,
				// HEAD commit date (epoch ms) — `GitWorktree.date` is `branch.date`, no extra git
				// work. Sent on every build so the WIP bar's recency ordering stays current.
				parentDate: wt.date?.getTime(),
				label: wt.name,
				branchRef: branchRef,
				...(branch != null ? { branch: branch } : {}),
			};
			result.state[id] = {
				// Only attach when probed; omitted on per-tick pushes and preserved client-side by
				// `mergeWipState` so the bar doesn't lose a worktree's dirty bit between loads.
				...(hasChangesByPath?.has(wt.path) ? { hasChanges: hasChangesByPath.get(wt.path) } : {}),
				// Free, every build — attached even at 0 so a push (ahead → 0) clears the stale count.
				...(ahead != null ? { ahead: ahead } : {}),
				// Tracked: definite every build. Local-only: probe build only; omitted on per-tick and
				// preserved client-side by `mergeWipState`.
				...(hasUnpushed != null ? { hasUnpushed: hasUnpushed } : {}),
			};
		}

		return result;
	}

	/**
	 * The client received a WIP through a channel the push dedup doesn't track — an RPC or refetch notification hands
	 * the payload straight back — so our record of what it holds is stale. Drop it: otherwise, if the settled truth is
	 * byte-identical to the last push we sent, the corrective push is suppressed as "identical" and the client keeps
	 * the out-of-band payload indefinitely (e.g. a `git status` that spanned a modify-then-revert). Only the primary
	 * matters — it's the only repo `_lastSentWipNotificationParams` ever tracks (see the guard on its assignment).
	 * Costs at most one un-deduped push on the next tick; no extra `git status`.
	 *
	 * EVERY channel that serves the client a payload directly must call this, or the dedup keeps claiming the client
	 * holds something it replaced. `revision` additionally fences pushes already reading when this landed — they'll be
	 * dropped client-side as older, so they must not stamp.
	 */
	onWipServedOutOfBand(repo: GlRepository, revision: number | undefined): void {
		if (this.repository?.path === repo.path) {
			Logger.debug(`GraphWipService: WIP served out-of-band (revision=${revision}); push dedup reset`);
			this._lastSentWipNotificationParams = undefined;
			this._wipEverServed = true;
			if (
				revision != null &&
				(this._lastOutOfBandWipRevision == null || revision > this._lastOutOfBandWipRevision)
			) {
				this._lastOutOfBandWipRevision = revision;
			}
		}
	}

	/**
	 * Builds the full WIP payload and derived stats from a single `git status` call. Used by
	 * both `runNotifyDidChangeWorkingTree` (pushed to the webview every working-tree tick) and
	 * the inspect `getWip` (cold-load path on first WIP selection). Consolidating into one
	 * helper avoids a second `git status` per event — the panel used to fetch `getWip` after
	 * receiving the stats notification, running the same query twice.
	 */
	async getWipForRepoAndStats(
		repo: GlRepository,
		signal?: AbortSignal,
		options?: { force?: boolean },
	): Promise<{ wip: Wip } | undefined> {
		signal?.throwIfAborted();

		// Stamp this read's freshness marker BEFORE it starts (see {@link Wip.revision}). Taking it at read-start —
		// not at assembly — is what makes it correct: a slow read that began against older state gets a LOWER
		// revision than a later read of newer state, even if it finishes (or is delivered) afterwards.
		const revision = (this._wipRevisions.get(repo.path) ?? 0) + 1;
		this._wipRevisions.set(repo.path, revision);

		// `force` (user-initiated refresh): evict the warm cache and read with `{ force }` so the fetch below is a
		// guaranteed-fresh `git status` (it can't join one already in flight from before the click).
		if (options?.force) {
			this._wipStatusCache.delete(repo.path);
		}

		const svc = this.container.git.getRepositoryService(repo.path);
		// Route `getStatus` through `_wipStatusCache` so every WIP/overview/worktrees code path
		// shares the same status data within the cache's TTL — FS-watcher evictions keep it
		// honest, and the lazy overview-panel-visibility refresh + worktrees-panel fetch get
		// served from cache when warm (often right after we just populated it here).
		const statusFetch = this._wipStatusCache.getOrCreate(
			repo.path,
			(_cacheable, factorySignal) => svc.status.getStatus({ force: options?.force }, factorySignal),
			{ cancellation: signal },
		);
		const [statusResult, pausedOpStatusResult, signingConfigResult] = await Promise.allSettled([
			statusFetch,
			// `force` so a missed `'pausedOp'` FS-watcher tick (common on secondary worktrees
			// whose `GlRepository` is closed) can't leave the WIP row stuck on a stale indicator.
			svc.pausedOps?.getPausedOperationStatus?.({ force: true }, signal),
			// Cached config read — drives the "will be signed" indicator in the commit box.
			svc.config.getSigningConfig?.(),
		]);
		const status = getSettledValue(statusResult);
		if (status == null) return undefined;

		signal?.throwIfAborted();

		const pausedOpStatus = getSettledValue(pausedOpStatusResult);
		const signingConfig = getSettledValue(signingConfigResult);

		const conflictMarkerCounts = new Map<string, number>();
		if (status.hasConflicts) {
			const conflictedPaths = status.files.filter(f => isConflictStatus(f.status)).map(f => f.path);
			if (conflictedPaths.length > 0) {
				const counts = await Promise.allSettled(
					conflictedPaths.map(p => countConflictMarkers(Uri.joinPath(repo.uri, p))),
				);
				conflictedPaths.forEach((p, i) => {
					const c = getSettledValue(counts[i]);
					if (c != null) {
						conflictMarkerCounts.set(p, c);
					}
				});
			}
		}
		signal?.throwIfAborted();

		const files: GitFileChangeShape[] = [];
		for (const file of status.files) {
			const conflictMarkers = conflictMarkerCounts.get(file.path);
			const change = {
				repoPath: file.repoPath,
				path: file.path,
				status: file.status,
				originalPath: file.originalPath,
				staged: file.staged,
				conflictMarkers: conflictMarkers,
			};
			files.push(change);
			if (file.staged && file.wip) {
				// Mixed file: the unstaged twin must carry the WORKING-tree status, not the index
				// status `file.status` resolves to. Otherwise, after committing only the staged side,
				// the optimistic clear keeps this twin still showing the staged letter (e.g. `A`) until
				// the host's status push corrects it to the real working letter (e.g. `M`) — a visible
				// flicker. `file.wip` guarantees `workingTreeStatus` is set here.
				files.push({ ...change, staged: false, status: file.workingTreeStatus ?? file.status });
			}
		}

		// Callers on the fire-and-forget path (e.g. `runWipRefetch`) don't pass a signal and never
		// await rejections, so a worktree-removed/ref-read failure here would become an unhandled
		// rejection — degrade to `undefined` instead of throwing.
		let branch: GitBranch | undefined;
		try {
			branch = await repo.git.branches.getBranch(status.branch, undefined, signal);
		} catch (ex) {
			signal?.throwIfAborted();
			Logger.error(ex, 'graph: failed to get branch for WIP');
		}
		signal?.throwIfAborted();

		let branchShape: GitBranchShape | undefined;
		if (branch != null) {
			branchShape = {
				name: branch.name,
				repoPath: branch.repoPath,
				upstream: branch.upstream,
				tracking: {
					ahead: branch.upstream?.state.ahead ?? 0,
					behind: branch.upstream?.state.behind ?? 0,
				},
				reference: getReferenceFromBranch(branch),
			};
		}

		let branchRemote: GitRemote | undefined;
		if (branch != null) {
			try {
				branchRemote = await getBranchRemote(this.container, branch);
			} catch (ex) {
				signal?.throwIfAborted();
				Logger.error(ex, 'graph: failed to get branch remote for WIP');
			}
		}
		signal?.throwIfAborted();

		const diff = status.diffStatus;

		// Flag secondary worktrees so the details-header kebab (which renders from `wip.stats.context`)
		// surfaces the worktree-management actions (Open/Delete/Reveal Worktree) gated on
		// `gitlens:wip+worktree`. Mirrors `buildWipContext(path, secondary)` for graph rows and the
		// header's own `isSecondaryWorktree` check (`wip.repo.path !== currentRepoPath`).
		const isSecondaryWorktree = this.repository != null && repo.path !== this.repository.path;

		// Serialize the current branch's context so the WIP header's left kebab opens the same branch
		// actions menu as a graph branch row. Undefined on detached HEAD (no branch) so the header hides
		// that kebab. Same host-side suffix builder as the sidebar branches panel
		// (`buildBranchContextSuffix`), so the menus can't drift — including `+worktree`, which follows
		// the branch's actual worktree (non-default ones only) rather than this row's secondary status.
		const pinnedRefId = this.context.getPinnedRefId(repo.path);
		// Per repo (cached by the provider) so the Publish Branch / Publish Repository pick is right in a
		// multi-repo workspace. Degrades like the branch read above rather than rejecting.
		let hasRemotes = false;
		if (branch != null) {
			try {
				hasRemotes = (await repo.git.remotes.getRemotes(undefined, signal)).length > 0;
			} catch (ex) {
				signal?.throwIfAborted();
				Logger.error(ex, 'graph: failed to get remotes for WIP');
			}
		}
		signal?.throwIfAborted();
		const branchContext =
			branch != null
				? serializeWebviewItemContext<GraphItemContext>({
						webviewItem: buildBranchContextSuffix(branch, {
							isCheckedOut: isSecondaryWorktree,
							pinnedRefId: pinnedRefId,
							hasRemotes: hasRemotes,
						}),
						webviewItemValue: {
							type: 'branch',
							ref: createReference(branch.name, repo.path, {
								id: branch.id,
								refType: 'branch',
								name: branch.name,
								remote: false,
								upstream: branch.upstream,
							}),
						},
					})
				: undefined;

		// Build the stats once and embed it as `wip.stats`. This worktree's hot-plane status group is
		// projected from `wip.stats`, so the file list and its counts can never drift — they're one object.
		const stats: WipStats = {
			added: diff.added,
			deleted: diff.deleted,
			modified: diff.changed,
			hasConflicts: status.hasConflicts,
			conflictsCount: status.hasConflicts ? status.conflicts.length : undefined,
			pausedOpStatus: pausedOpStatus,
			context: serializeWebviewItemContext<GraphItemContext>({
				// `+branch` mirrors the graph rows' `buildWipContext`: gates the Scope to Worktree / Focus on
				// Branch kebab items off for a detached-HEAD worktree. The `detached` half is load-bearing: a
				// detached HEAD's `getBranch()` still resolves (`status.branch` is normalized to the same
				// synthetic `(sha…)` name the branch model carries), so a null check alone passes.
				webviewItem: `gitlens:wip${isSecondaryWorktree ? '+worktree' : ''}${status.hasConflicts ? '+hasConflicts' : ''}${branch != null && !branch.detached ? '+branch' : ''}`,
				webviewItemValue: {
					type: 'commit',
					ref: this.context.getRevisionReference(repo.path, uncommitted, 'workdir')!,
					worktreePath: repo.path,
				},
			}),
			branchContext: branchContext,
		};

		return {
			wip: {
				changes: {
					repository: { name: repo.name, path: repo.path, uri: repo.uri.toString() },
					branchName: status.branch,
					files: files,
					hasConflicts: status.hasConflicts,
					pausedOpStatus: pausedOpStatus,
					aiRebaseActive:
						pausedOpStatus?.type === 'rebase' && this.container.autoRebase.getSession(repo.path) != null
							? true
							: undefined,
					// Flipping this is also what gets the settle past the notification's content dedup: a
					// continue that failed without moving the repo produces an otherwise identical payload.
					pausedOpContinuing:
						pausedOpStatus != null && isContinuingPausedOperation(repo.path) ? true : undefined,
				},
				repositoryCount: this.container.git.openRepositoryCount,
				revision: revision,
				branch: branchShape,
				repo: {
					uri: repo.uri.toString(),
					name: repo.name,
					path: repo.path,
					isWorktree: repo.isWorktree,
					provider:
						branchRemote?.provider != null
							? {
									supportedFeatures: {
										createPullRequestWithDetails:
											branchRemote.provider.supportedFeatures?.createPullRequestWithDetails,
									},
								}
							: undefined,
				},
				stats: stats,
				signing:
					signingConfig != null
						? { enabled: signingConfig.enabled, format: signingConfig.format }
						: undefined,
			},
		};
	}

	/** The graph's own worktree's hot WIP state (the {@link GraphWipState} status group), for the
	 *  cold-load build — the per-tick path derives the same shape from `wip.stats` via `toWipState`. */
	async getWorkingTreeStatsAndPausedOperations(
		hasWorkingChanges?: boolean,
		cancellation?: CancellationToken,
	): Promise<GraphWipState | undefined> {
		if (this.repository == null || !this.container.git.repositoryCount) return undefined;

		const svc = this.container.git.getRepositoryService(this.repository.path);

		try {
			hasWorkingChanges ??= await svc.status.hasWorkingChanges(
				{ staged: true, unstaged: true, untracked: true },
				toAbortSignal(cancellation),
			);
		} catch {
			// Cancellation or hard failure — surface as undefined so callers don't poison their
			// dedup cache with all-zero fallback values, which would silently swallow future updates.
			return undefined;
		}

		if (cancellation?.isCancellationRequested) return undefined;

		const [statusResult, pausedOpStatusResult] = await Promise.allSettled([
			hasWorkingChanges ? svc.status.getStatus(undefined, toAbortSignal(cancellation)) : undefined,
			// `force` so a missed `'pausedOp'` FS-watcher tick can't leave the primary's working-tree
			// badges stuck on a stale in-progress indicator after a CLI-driven completion.
			svc.pausedOps?.getPausedOperationStatus?.({ force: true }, toAbortSignal(cancellation)),
		]);

		if (cancellation?.isCancellationRequested) return undefined;

		// If we expected status data (working changes detected) but the fetch failed/was cancelled,
		// return undefined for the same dedup-poisoning reason. Resolved "no working changes"
		// still produces a real zero-stats payload — that case is correct.
		if (hasWorkingChanges && statusResult.status === 'rejected') return undefined;

		const status = getSettledValue(statusResult);
		const workingTreeStatus = status?.diffStatus;
		const pausedOpStatus = getSettledValue(pausedOpStatusResult);

		return {
			workDirStats: {
				added: workingTreeStatus?.added ?? 0,
				deleted: workingTreeStatus?.deleted ?? 0,
				modified: workingTreeStatus?.changed ?? 0,
			},
			hasConflicts: status?.hasConflicts,
			conflictsCount: status?.hasConflicts ? status.conflicts.length : undefined,
			pausedOpStatus: pausedOpStatus,
		};
	}

	/** Read-merge-write of `graph:wipDrafts` for one worktree's slot. Pass `draft: null` to
	 *  delete the slot. Used by the RPC `updateDraft` service method AND by host-initiated writes
	 *  (Undo Commit, fixup/co-author draft seeding) that need to persist a draft without waiting
	 *  for the webview to round-trip a flush. Key is the worktree's own fsPath — invariant across
	 *  whether the user opens the main repo or the worktree directly. Resolves AFTER the storage
	 *  write lands so RPC callers can treat resolution as a happens-after edge. */
	async writeWipDraftToStorage(worktreePath: string, draft: StoredGraphWipDraft | null): Promise<void> {
		const current = this.container.storage.getWorkspace('graph:wipDrafts');
		const next = updateRecordValue(current, worktreePath, draft ?? undefined);
		try {
			await this.container.storage.storeWorkspace('graph:wipDrafts', next);
		} catch (ex) {
			Logger.error(ex, 'graph: failed to persist WIP draft');
		}
	}

	pruneWipDraftsForRemovedRepos(removedPaths: string[]): void {
		const current = this.container.storage.getWorkspace('graph:wipDrafts');
		if (current == null) return;

		let next = current;
		let changed = false;
		for (const path of removedPaths) {
			if (next[path] == null) continue;

			next = updateRecordValue(next, path, undefined);
			changed = true;
		}
		if (!changed) return;

		void this.container.storage
			.storeWorkspace('graph:wipDrafts', next)
			.catch((ex: unknown) => Logger.error(ex, 'graph: failed to prune WIP drafts'));
	}

	/** Cache-backed `git status` read shared by the overview-WIP + wip-stats handlers that stay on
	 *  the provider — keeps `_wipStatusCache` private to the service while those handlers read it. */
	getStatusFromCache(path: string, signal?: AbortSignal): Promise<GitStatus | undefined> {
		return this._wipStatusCache.getOrCreate(
			path,
			(_cacheable, factorySignal) =>
				this.container.git.getRepositoryService(path).status.getStatus(undefined, factorySignal),
			{ cancellation: signal },
		);
	}

	/** Hard-evict the whole status cache (git:cache:reset with no repoPath, repo swap/clear). */
	clearStatusCache(): void {
		this._wipStatusCache.clear();
	}

	/** Hard-evict one repo's cached status (git:cache:reset for a specific repoPath). */
	deleteStatusCache(repoPath: string): void {
		this._wipStatusCache.delete(repoPath);
	}

	/** Reset the working-tree/draft send-dedup state on graph identity change (`setGraph(undefined)`). */
	resetSendState(): void {
		this._lastSentWipDrafts = undefined;
		this._lastSentWipDraftsInitialized = false;
		this._lastSentWipNotificationParams = undefined;
		this._lastFiredWorkingTreeChange = undefined;
		this._lastWorktreeEnrichment = undefined;
		this._lastWorktreeChanges.clear();
		this._wipEverServed = false;
		// Revisions are per-repo, so the outgoing repo's out-of-band high-water can't fence the incoming one's pushes.
		this._lastOutOfBandWipRevision = undefined;
		// Force the badge to re-evaluate on the next push so a repo swap to one with the same
		// change count as the prior repo still re-stamps (and the tooltip stays correct).
		this._lastBadgeCount = -1;
		// A forced refresh re-probes instead of riding the outgoing graph's cooldown window.
		this._wipProbeRun = undefined;
	}

	/** Force the panel-tab badge to re-evaluate on the next push (setting toggle). */
	resetBadgeCount(): void {
		this._lastBadgeCount = -1;
	}

	/** Clear the panel-tab badge (setting toggled off). Panel-container views ignore `badge = undefined`. */
	clearWorkingTreeBadge(): void {
		if (!this.host.is('view')) return;

		this._lastBadgeCount = 0;
		this.host.badge = { value: 0, tooltip: '' };
	}

	dispose(): void {
		this._disposed = true;
		this._wipProbeCancellation?.cancel();
		this._wipProbeCancellation?.dispose();
		this._wipProbeCancellation = undefined;
		for (const t of this._wipWatchRemoveTimers.values()) {
			clearTimeout(t);
		}
		this._wipWatchRemoveTimers.clear();
		for (const d of this._wipWatches.values()) {
			d.dispose();
		}
		this._wipWatches.clear();
		this._wipEverWatched.clear();
		this._pendingClosedWipShas.clear();
		for (const entry of this._wipRefetches.values()) {
			if (entry.timer != null) {
				clearTimeout(entry.timer);
			}
		}
		this._wipRefetches.clear();
		this._wipStatusCache.clear();
	}
}

/**
 * `params` minus `wip.revision` — the marker identifies which read produced the payload (see {@link Wip.revision})
 * and changes on every producer run, so it must not participate in an identical-CONTENT comparison.
 */
function stripWipRevision(params: GraphWorkingTreeChange): GraphWorkingTreeChange {
	return params.wip?.revision == null ? params : { ...params, wip: { ...params.wip, revision: undefined } };
}

export function rebaseWorktreeEnrichment(
	probe: GraphWorktreeEnrichment,
	tick: GraphWorkingTreeChange,
): GraphWorktreeEnrichment {
	const wipStateById: GraphWipStateById = {};
	for (const id of Object.keys(tick.wipRowsById)) {
		const {
			workDirStats: _s,
			workDirStatsStale: _ss,
			hasConflicts: _c,
			conflictsCount: _cc,
			pausedOpStatus: _p,
			...enumeration
		} = tick.wipStateById[id] ?? {};
		const probed = probe.wipStateById[id];
		wipStateById[id] = {
			...enumeration,
			...(probed?.hasChanges != null ? { hasChanges: probed.hasChanges } : {}),
			...(enumeration.hasUnpushed == null && probed?.hasUnpushed != null
				? { hasUnpushed: probed.hasUnpushed }
				: {}),
		};
	}
	return { repoPath: tick.repoPath, wipRowsById: tick.wipRowsById, wipStateById: wipStateById };
}

/** Projects a {@link Wip}'s embedded git-authoritative counts onto the hot WIP plane's status group.
 *  One `git status` produces both, so a row's file list and its badge can never drift. */
export function toWipState(stats: WipStats | undefined): GraphWipState {
	if (stats == null) return {};

	return {
		workDirStats: {
			added: stats.added,
			deleted: stats.deleted,
			modified: stats.modified,
			renamed: stats.renamed,
		},
		hasConflicts: stats.hasConflicts,
		conflictsCount: stats.conflictsCount,
		pausedOpStatus: stats.pausedOpStatus,
	};
}
