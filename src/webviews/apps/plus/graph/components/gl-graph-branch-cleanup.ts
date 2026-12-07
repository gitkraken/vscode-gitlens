import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement } from 'lit/decorators.js';
import { srOnly } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { scrollableBase } from '@gitlens/components/components/styles/lit/base.css.js';
import type {
	BranchCleanupReason,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { Unsubscribe } from '../../../../rpc/services/types.js';
import { noop } from '../../../shared/actions/rpc.js';
import type { Resource } from '../../../shared/state/resource.js';
import { createResource } from '../../../shared/state/resource.js';
import { graphServicesContext, graphStateContext } from '../context.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import '../../../shared/components/button.js';
import '../../../shared/components/formatted-date.js';
import '@gitlens/components/components/codeIcon.js';

export function getBranchCleanupReasonLabel(reason: BranchCleanupReason, mergedInto: string | undefined): string {
	switch (reason) {
		case 'current':
			return l10n.t('Currently checked out');
		case 'default':
			return l10n.t('Default branch');
		case 'protected':
			return l10n.t('Protected branch');
		case 'worktreeOpened':
			return l10n.t('Worktree is open in this window');
		case 'worktreeDefault':
			return l10n.t('Checked out in the main worktree');
		case 'worktreeAgentActive':
			return l10n.t('An agent is active in its worktree');
		case 'worktreeHasChanges':
			return l10n.t('Worktree has uncommitted changes');
		case 'worktreeChangesUnknown':
			return l10n.t("Worktree changes couldn't be checked");
		case 'worktreeLocked':
			return l10n.t('Worktree is locked');
		case 'upstreamGoneWithOwnCommits':
			return l10n.t('Upstream is gone, but it has unmerged commits');
		case 'stale':
			return l10n.t('No recent commits');
		case 'merged':
			return mergedInto != null ? l10n.t('Merged into {0}', mergedInto) : l10n.t('Merged');
		case 'squashMerged':
			return mergedInto != null ? l10n.t('Squash merged into {0}', mergedInto) : l10n.t('Squash merged');
		case 'rebaseMerged':
			return mergedInto != null ? l10n.t('Rebase merged into {0}', mergedInto) : l10n.t('Rebase merged');
		case 'upstreamGoneNoOwnCommits':
			return l10n.t('Upstream is gone and it has no commits of its own');
		case 'worktreePrunable':
			return l10n.t('Worktree folder is missing');
	}
}

@customElement('gl-graph-branch-cleanup')
export class GlGraphBranchCleanup extends SignalWatcher(LitElement) {
	private static readonly componentStyles = css`
		:host {
			display: flex;
			flex-direction: column;
			min-height: 0;
		}

		.toolbar {
			display: flex;
			flex: none;
			gap: var(--gl-space-8);
			align-items: center;
			padding: var(--gl-space-8) var(--gl-space-16);
		}

		.toolbar__status {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			min-width: 0;
			margin: 0;
			color: var(--vscode-descriptionForeground);
		}

		.toolbar__refresh {
			margin-inline-start: auto;
		}

		.body {
			flex: 1 1 auto;
			min-height: 0;
			padding: 0 var(--gl-space-16) var(--gl-space-16);
			overflow: auto;
		}

		table {
			width: 100%;
			border-collapse: collapse;
		}

		th,
		td {
			padding: var(--gl-space-4) var(--gl-space-8);
			text-align: start;
			vertical-align: top;
			border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
		}

		th {
			font-weight: var(--gl-font-weight-semibold);
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}

		.name {
			display: flex;
			gap: var(--gl-space-4);
			align-items: center;
			overflow-wrap: anywhere;
		}

		.kind {
			white-space: nowrap;
		}

		.kind[data-kind='safe'] code-icon {
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		.kind[data-kind='review'] code-icon {
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.reasons {
			padding: 0;
			margin: 0;
			list-style: none;
		}

		.date {
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}
	`;
	static override styles = [scrollableBase, srOnly, GlGraphBranchCleanup.componentStyles];

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	@consume({ context: graphServicesContext, subscribe: true })
	private services?: typeof graphServicesContext.__context__;

	private readonly _scan: Resource<BranchCleanupScan | undefined, [string]> = createResource(
		async (signal, repoPath) => {
			const cleanup = await this.services?.branchCleanup;
			if (cleanup == null) return undefined;

			const scan = await cleanup.scan(repoPath, signal);
			if (!signal.aborted && scan != null) {
				this.graphState.branchCleanupSummary = { repoPath: repoPath, status: 'loaded', summary: scan.summary };
			}
			return scan;
		},
	);

	private _repoPath: string | undefined;
	private _subscribedServices: typeof graphServicesContext.__context__;
	private _unsubscribe: Unsubscribe | undefined;

	private get repoPath(): string | undefined {
		return getSelectedRepoPath(this.graphState);
	}

	override disconnectedCallback(): void {
		this.releaseSubscription();
		this._subscribedServices = undefined;
		this._repoPath = undefined;
		this._scan.reset();
		super.disconnectedCallback?.();
	}

	protected override willUpdate(): void {
		const services = this.services;
		if (services == null) return;

		if (services !== this._subscribedServices) {
			this._subscribedServices = services;
			void this.subscribe(services).catch(noop);
		}

		const repoPath = this.repoPath;
		if (repoPath != null && repoPath !== this._repoPath) {
			this._repoPath = repoPath;
			void this._scan.fetch(repoPath);
		}
	}

	private releaseSubscription(): void {
		const unsubscribe = this._unsubscribe;
		this._unsubscribe = undefined;
		void Promise.resolve(unsubscribe).then(fn => fn?.());
	}

	private async subscribe(services: NonNullable<typeof graphServicesContext.__context__>): Promise<void> {
		const cleanup = await services.branchCleanup;
		if (services !== this._subscribedServices || !this.isConnected) return;

		this.releaseSubscription();
		this._unsubscribe = cleanup.onChanged(e => {
			if (e.repoPath === this._repoPath) {
				void this._scan.fetch(e.repoPath);
			}
		});
	}

	private readonly onRefresh = (): void => {
		const repoPath = this.repoPath;
		if (repoPath == null) return;

		this._repoPath = repoPath;
		void this._scan.fetch(repoPath);
	};

	private renderStatus(scan: BranchCleanupScan | undefined) {
		if (this._scan.loading.get()) {
			return html`<code-icon icon="loading" modifier="spin"></code-icon
				>${l10n.t('Checking branches and worktrees…')}`;
		}

		if (this._scan.error.get() != null) {
			return html`<code-icon icon="warning"></code-icon>${l10n.t("Branches and worktrees couldn't be checked")}`;
		}

		if (scan == null) return nothing;

		if (!scan.items.length) {
			return html`<code-icon icon="check"></code-icon>${l10n.t('Nothing to clean up')}`;
		}

		return formatPlural(
			l10n.t(
				'{safe, plural, one{{safe} safe to delete} other{{safe} safe to delete}}, {review, plural, one{{review} needs review} other{{review} need review}}',
			),
			{ safe: scan.summary.safe, review: scan.summary.review },
		);
	}

	private renderKind(item: BranchCleanupScanItem) {
		return item.kind === 'safe'
			? html`<span class="kind" data-kind="safe"
					><code-icon icon="pass"></code-icon> ${l10n.t('Safe to delete')}</span
				>`
			: html`<span class="kind" data-kind="review"
					><code-icon icon="warning"></code-icon> ${l10n.t('Needs review')}</span
				>`;
	}

	private renderItem(item: BranchCleanupScanItem) {
		return html`<tr>
			<td>
				<span class="name">
					<code-icon icon=${item.type === 'worktree' ? 'gl-worktree' : 'git-branch'}></code-icon>${item.name}
				</span>
			</td>
			<td>${this.renderKind(item)}</td>
			<td>
				<ul class="reasons">
					${item.reasons.map(reason => html`<li>${getBranchCleanupReasonLabel(reason, item.mergedInto)}</li>`)}
				</ul>
			</td>
			<td class="date">
				${item.lastCommitDate != null ? html`<formatted-date .date=${new Date(item.lastCommitDate)}></formatted-date>` : nothing}
			</td>
		</tr>`;
	}

	override render(): unknown {
		const scan = this._scan.value.get();
		const loadedScan = scan?.repoPath === this.repoPath ? scan : undefined;

		return html`
			<div class="toolbar">
				<p class="toolbar__status" role="status" aria-live="polite">${this.renderStatus(loadedScan)}</p>
				<gl-button
					class="toolbar__refresh"
					appearance="toolbar"
					tooltip=${l10n.t('Refresh')}
					aria-label=${l10n.t('Refresh')}
					?disabled=${this._scan.loading.get()}
					@click=${this.onRefresh}
				>
					<code-icon icon="refresh"></code-icon>
				</gl-button>
			</div>
			${
				loadedScan?.items.length
					? html`<div class="body scrollable" aria-busy=${this._scan.loading.get() ? 'true' : 'false'}>
							<table>
								<caption class="sr-only">
									${l10n.t('Branches and worktrees to clean up')}
								</caption>
								<thead>
									<tr>
										<th scope="col">${l10n.t('Name')}</th>
										<th scope="col">${l10n.t('Status')}</th>
										<th scope="col">${l10n.t('Reasons')}</th>
										<th scope="col">${l10n.t('Last Commit')}</th>
									</tr>
								</thead>
								<tbody>
									${loadedScan.items.map(item => this.renderItem(item))}
								</tbody>
							</table>
						</div>`
					: nothing
			}
		`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-branch-cleanup': GlGraphBranchCleanup;
	}
}
