import { normalizePath } from '@gitlens/utils/path.js';
import type { Git } from './git.js';
import { gitConfigsStatus } from './git.js';

export interface IndexRefresherOptions {
	/** Runs the refreshing `git status` */
	git: Pick<Git, 'run'>;
	/** The index file's modified time; `undefined` when it can't be read (no checkout, no index) */
	statIndexMtimeMs: (checkoutPath: string) => Promise<number | undefined>;
	/**
	 * Whether the checkout has a rebase, merge, cherry-pick or revert paused, read without running git; a refresh after
	 * a stale read skips such a checkout. Without it, none is taken to be paused.
	 */
	hasPausedOperation?: (checkoutPath: string) => Promise<boolean>;
	/**
	 * Whether {@link IndexRefresher.refreshAfter} refreshes after core's own writes, and
	 * {@link IndexRefresher.scheduleAfterStaleRead} after a status read that found entries git had to re-check; off by
	 * default, since each refresh is a status of the whole checkout, worth it only where that checkout will be read
	 * again. {@link IndexRefresher.schedule} runs either way.
	 */
	afterWrites?: boolean;
	now?: () => number;
	/** Calls `fn` after `ms` and returns a function that cancels it; the default timer doesn't keep the process alive */
	setTimer?: (fn: () => void, ms: number) => () => void;
}

interface Entry {
	/** The checkout's path as the first schedule gave it, which the provider's caches are keyed by */
	readonly path: string;
	task: Promise<void>;
	/** Whether the status has started: a write that lands after that may have missed it */
	running: boolean;
	/** Whether another write was scheduled while the status was running */
	again: boolean;
	/** Whether another write was scheduled while the refresh waited: it may have stamped the index in a later second */
	joined: boolean;
	/** Ends the wait for the clock early, while there is one */
	cancelWait: (() => void) | undefined;
}

/**
 * The refresh's own cap, far past git's default: a status that re-hashes a large checkout can run for minutes and must
 * be allowed to finish, while one stuck on a stalled file system would otherwise hold a git slot, and keep that
 * checkout from ever being refreshed again, for as long as the process lives
 */
export const indexRefreshTimeoutMs = 10 * 60 * 1000;

const staleReadQuietMs = 2_000;
const staleReadRefreshIntervalMs = 10_000;
const staleReadRepeatMinMs = 30_000;
const staleReadRepeatMaxMs = 30 * 60 * 1000;

interface StaleReadRefresh {
	stale: number;
	retryAt: number;
	backoffMs: number;
}

function setUnrefTimer(fn: () => void, ms: number): () => void {
	const timer = setTimeout(fn, ms);
	timer.unref();
	return () => clearTimeout(timer);
}

/**
 * Rewrites a checkout's index once, in the background, after git has written a batch of its files.
 *
 * A write that touches many files (a clone, a worktree add, a branch switch, a fast-forward) stamps them in the same
 * second as the index file, and git compares timestamps at whole-second precision: an entry whose second is not
 * earlier than the index file's is "racily clean", so git can't trust it, and every later status or diff re-hashes the
 * file for as long as nothing rewrites the index. Core's own status reads run with `GIT_OPTIONAL_LOCKS=0`, so they
 * never write the refreshed index back.
 *
 * The refresh waits until the clock is in a later second than the index file's: one that rewrote the index in the same
 * second as the last file written would leave the entries racy all the same. It is a `status`, not `update-index
 * --refresh`: the latter holds the index lock for the whole re-hash, so a writer in the checkout meanwhile (a reset, a
 * first `git add`) would fail with "index.lock exists". A status skips its write, still exiting 0, when someone else
 * holds the lock, but a writer starting while the status holds it still fails. Optional locks are forced on for it
 * because that write is the whole point, applied over the inherited environment so a user's own `GIT_OPTIONAL_LOCKS=0`
 * can't defeat it.
 * SEE: strace, git 2.56.1: status takes index.lock after its re-hash and holds it to the end (~20 ms on 11.7k files)
 *
 * One queue per checkout: a schedule while the refresh is waiting joins it, since the status hasn't read the tree yet,
 * and the wait is taken again from the index as that write left it; one while the status runs causes exactly one more
 * refresh after it, however many arrive, since the write may have landed after the status read the tree. Nothing here
 * throws, nor does a checkout removed meanwhile.
 */
export class IndexRefresher {
	private readonly _entries = new Map<string, Entry>();
	private readonly _staleReadWaits = new Map<string, () => void>();
	private readonly _staleReadRefreshedAt = new Map<string, number>();
	private readonly _staleReadRefreshedFor = new Map<string, StaleReadRefresh>();
	private _disposed = false;
	private readonly _now: () => number;
	private readonly _setTimer: (fn: () => void, ms: number) => () => void;

	constructor(private readonly options: IndexRefresherOptions) {
		this._now = options.now ?? Date.now;
		this._setTimer = options.setTimer ?? setUnrefTimer;
	}

	/** Cancels the waits and stops anything more from starting; a status already running is left to finish */
	dispose(): void {
		this._disposed = true;
		for (const entry of this._entries.values()) {
			entry.cancelWait?.();
		}
		for (const cancel of this._staleReadWaits.values()) {
			cancel();
		}
		this._staleReadWaits.clear();
	}

	get afterWrites(): boolean {
		return this.options.afterWrites === true;
	}

	/** The refresh waiting or running for a checkout, if any */
	pending(checkoutPath: string): Promise<void> | undefined {
		return this._entries.get(normalizePath(checkoutPath))?.task;
	}

	/** Starts a refresh of the checkout's index in the background, or joins the one in progress. Never throws. */
	schedule(checkoutPath: string): void {
		if (this._disposed) return;

		const key = normalizePath(checkoutPath);
		const entry = this._entries.get(key);
		if (entry == null) {
			const created: Entry = {
				path: checkoutPath,
				task: Promise.resolve(),
				running: false,
				again: false,
				joined: false,
				cancelWait: undefined,
			};
			this._entries.set(key, created);
			created.task = this.run(key, created);
			return;
		}

		if (entry.running) {
			entry.again = true;
		} else {
			entry.joined = true;
		}
	}

	/**
	 * Takes a status read's count of the checkout's index entries git had to re-check that a refresh could make trusted
	 * (`stale`), and schedules a refresh once 2 seconds pass without another such read, so the refresh's lock doesn't
	 * land between a writer's own chained commands. At most one per checkout per 10 seconds: a read whose wait ends
	 * sooner is put off to then, dropped only when another refresh of the checkout ends first. When the wait ends, it
	 * schedules nothing while the checkout has a paused rebase, merge, cherry-pick or revert (see
	 * {@link IndexRefresherOptions.hasPausedOperation}).
	 *
	 * A read of 0 cancels a waiting refresh. Once a refresh is scheduled after a stale read, a read of no more entries than
	 * the fewest counted since schedules nothing until a back-off ends: 30 seconds, doubling with each such refresh up to
	 * 30 minutes, and reset only by a read of 0. A read of more is new work and schedules as above. Entries a refresh
	 * can't make trusted, such as each clean submodule's, would otherwise refresh the checkout every 10 seconds,
	 * while a refresh that failed or found the index locked is still retried. A read while a refresh of the checkout
	 * waits or runs (see {@link IndexRefresher.pending}) is ignored, and a wait begun before that refresh ended schedules
	 * nothing, since that refresh may make the read's entries trusted. Without {@link IndexRefresherOptions.afterWrites},
	 * it schedules nothing. Never throws.
	 */
	scheduleAfterStaleRead(checkoutPath: string, stale: number): void {
		if (!this.options.afterWrites || this._disposed) return;

		const key = normalizePath(checkoutPath);
		if (this._entries.has(key)) return;

		if (stale <= 0) {
			this._staleReadRefreshedFor.delete(key);
			this._staleReadWaits.get(key)?.();
			this._staleReadWaits.delete(key);
			return;
		}

		const last = this._staleReadRefreshedFor.get(key);
		if (last != null && stale <= last.stale) {
			last.stale = stale;
			if (this._now() < last.retryAt) return;
		}

		this._staleReadWaits.get(key)?.();
		this._staleReadWaits.delete(key);

		this.waitForStaleReads(key, checkoutPath, stale, staleReadQuietMs);
	}

	/**
	 * Runs a write, then schedules a refresh when it rewrote the checkout's index, which is the sign that it rewrote
	 * files; a write that touched none (already up to date, a switch to the commit already checked out) leaves the index
	 * alone and schedules none. A write that fails is checked the same way before its error is rethrown untouched: a
	 * merge or rebase that stops on conflicts has rewritten the clean files and the index first, and those are read the
	 * most while the conflicts are resolved, whereas a checkout or merge refused outright leaves the index alone and
	 * schedules none (a stash apply or push rewrites it first, so schedules one even when refused or with nothing to
	 * save). Only the check is awaited, not the refresh it may schedule.
	 *
	 * `checkoutPath` is the checkout the write rewrote, which isn't always the one it ran in. Without
	 * {@link IndexRefresherOptions.afterWrites}, it only runs the write.
	 */
	async refreshAfter<T>(checkoutPath: string, write: () => Promise<T>): Promise<T> {
		if (!this.options.afterWrites) return write();

		const startedAt = this._now();
		try {
			return await write();
		} finally {
			await this.scheduleIfIndexRewritten(checkoutPath, startedAt);
		}
	}

	private waitForStaleReads(key: string, checkoutPath: string, stale: number, ms: number): void {
		this._staleReadWaits.set(
			key,
			this._setTimer(() => {
				this._staleReadWaits.delete(key);
				void this.refreshAfterStaleReads(key, checkoutPath, stale);
			}, ms),
		);
	}

	private async refreshAfterStaleReads(key: string, checkoutPath: string, stale: number): Promise<void> {
		if (this._entries.has(key)) return;

		const refreshedAt = this._staleReadRefreshedAt.get(key);
		const wait = refreshedAt != null ? refreshedAt + staleReadRefreshIntervalMs - this._now() : 0;
		if (wait > 0) {
			this.waitForStaleReads(key, checkoutPath, stale, wait);
			return;
		}

		try {
			if (await this.options.hasPausedOperation?.(checkoutPath)) return;
			if (this._disposed || this._staleReadWaits.has(key) || this._entries.has(key)) return;

			const now = this._now();
			const last = this._staleReadRefreshedFor.get(key);
			const backoffMs = last != null ? Math.min(last.backoffMs * 2, staleReadRepeatMaxMs) : staleReadRepeatMinMs;
			this._staleReadRefreshedAt.set(key, now);
			this._staleReadRefreshedFor.set(key, { stale: stale, retryAt: now + backoffMs, backoffMs: backoffMs });
			this.schedule(checkoutPath);
		} catch {}
	}

	private async scheduleIfIndexRewritten(checkoutPath: string, writeStartedAt: number): Promise<void> {
		try {
			const mtimeMs = await this.options.statIndexMtimeMs(checkoutPath);
			if (mtimeMs != null && mtimeMs >= Math.floor(writeStartedAt / 1000) * 1000) {
				this.schedule(checkoutPath);
			}
		} catch {}
	}

	private async run(key: string, entry: Entry): Promise<void> {
		try {
			do {
				entry.again = false;
				entry.running = false;
				await this.refreshOnce(entry);
			} while (entry.again && !this._disposed);
		} catch {
		} finally {
			this._entries.delete(key);
			this._staleReadWaits.get(key)?.();
			this._staleReadWaits.delete(key);
		}
	}

	private async refreshOnce(entry: Entry): Promise<void> {
		const checkoutPath = entry.path;
		// A write that joined while this waited may have stamped the index in a later second than the one waited out
		do {
			entry.joined = false;
			const mtimeMs = await this.options.statIndexMtimeMs(checkoutPath);
			if (mtimeMs == null) return;

			// The file system can stamp the index ahead of this clock (a network or VM-shared folder, a clock set back),
			// and waiting for this clock to reach that second could take any time. The file system's own clock was at
			// least at the stamp when the stat read it, so it has passed that second once the rest of the second has gone
			// by since
			const laterSecondMs = (Math.floor(mtimeMs / 1000) + 1) * 1000;
			const deadlineMs = Math.min(laterSecondMs, this._now() + laterSecondMs - mtimeMs);
			for (let wait = deadlineMs - this._now(); wait > 0; wait = deadlineMs - this._now()) {
				if (this._disposed) return;

				await new Promise<void>(resolve => {
					const cancel = this._setTimer(resolve, wait);
					entry.cancelWait = () => {
						cancel();
						resolve();
					};
				});
				entry.cancelWait = undefined;
			}
			if (this._disposed) return;
		} while (entry.joined);

		entry.running = true;
		await this.options.git.run(
			{
				cwd: checkoutPath,
				// Skips the rename detection between HEAD and the index, which the refresh doesn't need; older git ignores it
				configs: [...gitConfigsStatus, '-c', 'status.renames=false'],
				env: { GIT_OPTIONAL_LOCKS: '1' },
				errors: 'ignore',
				priority: 'background',
				selfMaintenance: true,
				timeout: indexRefreshTimeoutMs,
			},
			'status',
			'--porcelain',
			'-uno',
			// The index refreshes all the same; this only skips the status git runs inside each submodule
			'--ignore-submodules=all',
		);
	}
}

/** {@link IndexRefresher.refreshAfter}, or only the write when there is no refresher */
export function refreshIndexAfter<T>(
	refresher: IndexRefresher | undefined,
	checkoutPath: string,
	write: () => Promise<T>,
): Promise<T> {
	return refresher != null ? refresher.refreshAfter(checkoutPath, write) : write();
}
