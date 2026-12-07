import type { Remote } from '@eamodio/supertalk';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { GraphServices } from '../../../plus/graph/graphService.js';
import type { Unsubscribe } from '../../../rpc/services/types.js';
import { noop } from '../../shared/actions/rpc.js';
import type { AppState } from './context.js';
import { getSelectedRepoPath } from './utils/repository.utils.js';

export type BranchCleanupSummaryHostDeps = {
	graphState(): AppState;
	services(): Remote<GraphServices> | undefined;
};

export class BranchCleanupSummaryController implements ReactiveController {
	private _abort: AbortController | undefined;
	private _repoPath: string | undefined;
	private _services: Remote<GraphServices> | undefined;
	private _unsubscribe: Unsubscribe | undefined;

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
		this.releaseSubscription();
		this._abort?.abort();
		this._abort = undefined;
		this._services = undefined;
		this._repoPath = undefined;
	}

	private releaseSubscription(): void {
		const unsubscribe = this._unsubscribe;
		this._unsubscribe = undefined;
		void Promise.resolve(unsubscribe).then(fn => fn?.());
	}

	private async subscribe(services: Remote<GraphServices>): Promise<void> {
		this.releaseSubscription();

		const cleanup = await services.branchCleanup;
		if (services !== this._services) return;

		this.releaseSubscription();
		this._unsubscribe = cleanup.onChanged(e => {
			if (e.repoPath === this._repoPath && this._services != null) {
				void this.refresh(this._services, e.repoPath);
			}
		});
	}

	private async refresh(services: Remote<GraphServices>, repoPath: string | undefined): Promise<void> {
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

		try {
			const cleanup = await services.branchCleanup;
			const summary = await cleanup.getSummary(repoPath, abort.signal);
			if (abort.signal.aborted) return;

			state.branchCleanupSummary = { repoPath: repoPath, status: 'loaded', summary: summary };
		} catch {
			if (abort.signal.aborted) return;

			state.branchCleanupSummary = { repoPath: repoPath, status: 'error', summary: undefined };
		} finally {
			if (this._abort === abort) {
				this._abort = undefined;
			}
		}
	}
}
