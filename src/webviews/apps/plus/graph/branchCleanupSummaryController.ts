import type { Remote } from '@eamodio/supertalk';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { BranchCleanupSummary } from '@gitlens/git/utils/branchCleanup.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { GraphServices } from '../../../plus/graph/graphService.js';
import type { Unsubscribe } from '../../../rpc/services/types.js';
import { isAbortError, isConnectionClosedError, noop } from '../../shared/actions/rpc.js';
import type { AppState } from './context.js';
import { getSelectedRepoPath } from './utils/repository.utils.js';

export const branchCleanupSummaryRetryDelayMs = 1500;

export type BranchCleanupSummaryHostDeps = {
	graphState(): AppState;
	services(): Remote<GraphServices> | undefined;
};

export class BranchCleanupSummaryController implements ReactiveController {
	private _abort: AbortController | undefined;
	private _repoPath: string | undefined;
	private _retryTimer: ReturnType<typeof setTimeout> | undefined;
	private _services: Remote<GraphServices> | undefined;
	private _unsubscribes: Unsubscribe[] = [];

	private readonly deps: BranchCleanupSummaryHostDeps;

	constructor(controllerHost: ReactiveControllerHost, deps: BranchCleanupSummaryHostDeps) {
		this.deps = deps;
		controllerHost.addController(this);
	}

	hostUpdated(): void {
		const services = this.deps.services();
		if (services == null) return;

		if (services !== this._services) {
			this._services = services;
			this._repoPath = undefined;
			void this.subscribe(services).catch(noop);
		}

		const state = this.deps.graphState();
		const repoPath = state.config?.branchCleanupAvailable === true ? getSelectedRepoPath(state) : undefined;
		if (repoPath === this._repoPath) return;

		void this.refresh(services, repoPath);
	}

	hostDisconnected(): void {
		this.cancelRetry();
		this.releaseSubscription();
		this._abort?.abort();
		this._abort = undefined;
		this._services = undefined;
		this._repoPath = undefined;
	}

	private releaseSubscription(): void {
		const unsubscribes = this._unsubscribes;
		this._unsubscribes = [];
		for (const unsubscribe of unsubscribes) {
			void Promise.resolve(unsubscribe).then(fn => fn?.());
		}
	}

	private async subscribe(services: Remote<GraphServices>): Promise<void> {
		this.releaseSubscription();

		const cleanup = await services.branchCleanup;
		if (services !== this._services) return;

		this.releaseSubscription();
		const refreshIfCurrent = (repoPath: string): void => {
			if (repoPath === this._repoPath && this._services != null) {
				void this.refresh(this._services, repoPath);
			}
		};
		this._unsubscribes = [
			cleanup.onChanged(e => refreshIfCurrent(e.repoPath)),
			cleanup.onDeleteProgress(e => {
				if (e.completedAt != null) {
					refreshIfCurrent(e.repoPath);
				}
			}),
		];
	}

	private cancelRetry(): void {
		if (this._retryTimer == null) return;

		clearTimeout(this._retryTimer);
		this._retryTimer = undefined;
	}

	private refresh(services: Remote<GraphServices>, repoPath: string | undefined): Promise<void> {
		this.cancelRetry();
		return this.load(services, repoPath, true);
	}

	private retry(services: Remote<GraphServices>, repoPath: string): void {
		this.cancelRetry();
		this._retryTimer = setTimeout(() => {
			this._retryTimer = undefined;
			if (services !== this._services || repoPath !== this._repoPath) return;

			void this.load(services, repoPath, false);
		}, branchCleanupSummaryRetryDelayMs);
	}

	private async load(
		services: Remote<GraphServices>,
		repoPath: string | undefined,
		retryOnFailure: boolean,
	): Promise<void> {
		this._abort?.abort();
		this._repoPath = repoPath;

		const state = this.deps.graphState();
		if (repoPath == null) {
			this._abort = undefined;
			if (state.branchCleanupSummary != null) {
				state.branchCleanupSummary = undefined;
			}
			return;
		}

		const abort = new AbortController();
		this._abort = abort;

		const previous = state.branchCleanupSummary?.repoPath === repoPath ? state.branchCleanupSummary : undefined;
		state.branchCleanupSummary = { repoPath: repoPath, status: 'loading', summary: previous?.summary };

		let summary: BranchCleanupSummary | undefined;
		let retryable = retryOnFailure;
		try {
			const cleanup = await services.branchCleanup;
			summary = await cleanup.getSummary(repoPath, abort.signal);
			if (summary == null && !abort.signal.aborted) {
				Logger.warn(`BranchCleanupSummaryController: no summary for ${repoPath}`);
			}
		} catch (ex) {
			if (!abort.signal.aborted) {
				if (isCancellationError(ex) || isAbortError(ex) || isConnectionClosedError(ex)) {
					retryable = false;
				} else {
					Logger.error(ex, 'BranchCleanupSummaryController: failed to load the summary');
				}
			}
		} finally {
			if (this._abort === abort) {
				this._abort = undefined;
			}
		}

		if (abort.signal.aborted) return;

		if (summary != null) {
			state.branchCleanupSummary = { repoPath: repoPath, status: 'loaded', summary: summary };
			return;
		}

		if (retryable) {
			this.retry(services, repoPath);
			return;
		}

		state.branchCleanupSummary =
			previous?.summary != null
				? { repoPath: repoPath, status: 'loaded', summary: previous.summary }
				: { repoPath: repoPath, status: 'error', summary: undefined };
	}
}
