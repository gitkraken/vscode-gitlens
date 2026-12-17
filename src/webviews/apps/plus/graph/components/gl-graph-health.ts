import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { scrollableBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { GraphHealthTab } from '../../../../plus/graph/protocol.js';
import { emitTelemetrySentEvent } from '../../../shared/telemetry.js';
import { graphStateContext } from '../context.js';
import {
	getAvailableHealthTabs,
	getEffectiveHealthTab,
	getHealthOverviewPrimaryTab,
} from '../utils/displayMode.utils.js';
import { getSelectedRepo, getSelectedRepoPath } from '../utils/repository.utils.js';
import type { GitHealthSummary } from './gl-graph-git-health.js';
import type { GraphModeSwitcherChangeDetail, GraphModeSwitcherItem } from './gl-graph-mode-switcher.js';
import '../../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import './gl-graph-branch-cleanup.js';
import './gl-graph-coachmark.js';
import './gl-graph-git-health.js';
import './gl-graph-mode-switcher.js';

const healthTabItems: Record<GraphHealthTab, GraphModeSwitcherItem> = {
	overview: { key: 'overview', icon: 'heart', label: l10n.t('Overview') },
	branches: { key: 'branches', icon: 'git-branch', label: l10n.t('Branches & Worktrees') },
	optimizations: { key: 'optimizations', icon: 'dashboard', label: l10n.t('Optimizations') },
};

export interface GraphHealthTabChangeDetail {
	tab: GraphHealthTab;
}

@customElement('gl-graph-health')
export class GlGraphHealth extends SignalWatcher(LitElement) {
	private static readonly componentStyles = css`
		:host {
			display: flex;
			flex-direction: column;
			width: 100%;
			height: 100%;
			min-height: 0;
			container-type: inline-size;
			overflow: hidden;
			font-size: var(--gl-font-base);
		}

		.header {
			display: flex;
			flex: none;
			gap: var(--gl-space-6);
			align-items: center;
			min-width: 0;
			min-height: 3.2rem;
			padding: var(--gl-space-4) var(--gl-space-6);
			border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
		}

		.header gl-graph-mode-switcher {
			flex: none;
		}

		.header__title {
			flex: none;
			padding: 0;
			margin: 0;
			font: inherit;
			font-size: var(--gl-font-sm);
			font-weight: var(--gl-font-weight-semibold);
			text-transform: uppercase;
			white-space: nowrap;
		}

		.header__close {
			margin-inline-start: auto;
		}

		.panel {
			display: flex;
			flex: 1 1 auto;
			flex-direction: column;
			min-height: 0;
		}

		.panel[hidden] {
			display: none;
		}

		.panel > gl-graph-git-health,
		.panel > gl-graph-branch-cleanup {
			flex: 1 1 auto;
			min-height: 0;
		}

		.cards {
			display: flex;
			flex-direction: column;
			gap: var(--gl-space-10);
			padding: var(--gl-space-16) var(--gl-space-16) var(--gl-space-20);
			overflow: hidden auto;
		}

		.card {
			display: flex;
			flex-direction: column;
			gap: var(--gl-space-8);
			align-items: flex-start;
			min-width: 0;
			max-width: 64rem;
			padding: var(--gl-space-12) var(--gl-space-16);
			background: var(--vscode-editorWidget-background);
			border: var(--gl-border-width) solid var(--gl-color-border-raised);
			border-radius: var(--gl-radius-sm);
		}

		.card__title {
			padding: 0;
			margin: 0;
			font: inherit;
			font-size: var(--gl-font-lg);
			font-weight: var(--gl-font-weight-semibold);
		}

		.card__verdict {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			margin: 0;
			color: var(--vscode-descriptionForeground);
		}

		.card__verdict[data-tone='attn'] code-icon {
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.card__verdict[data-tone='ok'] code-icon {
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		@container (max-width: 40rem) {
			.header__title {
				display: none;
			}
		}
	`;
	static override styles = [scrollableBase, GlGraphHealth.componentStyles];

	@property({ type: Boolean, attribute: 'graph-ready' })
	graphReady = false;

	@property({ attribute: false })
	coachmarkAnchor?: () => HTMLElement | undefined;

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	@state()
	private _summary: GitHealthSummary | undefined;

	private get tabs(): GraphHealthTab[] {
		return getAvailableHealthTabs(this.graphState.config);
	}

	private get tab(): GraphHealthTab {
		return getEffectiveHealthTab(this.graphState.healthTab, this.graphState.config);
	}

	protected override firstUpdated(): void {
		emitTelemetrySentEvent(this, { name: 'graph/gitHealth/shown', data: { tab: this.tab } });
	}

	private selectTab(tab: GraphHealthTab, focus: boolean): void {
		const previous = this.tab;
		if (tab !== previous) {
			this.dispatchEvent(
				new CustomEvent<GraphHealthTabChangeDetail>('gl-graph-health-tab-change', {
					detail: { tab: tab },
					bubbles: true,
					composed: true,
				}),
			);
			emitTelemetrySentEvent(this, {
				name: 'graph/gitHealth/tabChanged',
				data: { 'tab.old': previous, 'tab.new': tab },
			});
		}

		if (focus) {
			void this.updateComplete.then(() =>
				this.renderRoot.querySelector('gl-graph-mode-switcher')?.focusItem(tab),
			);
		}
	}

	private readonly onTabChange = (e: CustomEvent<GraphModeSwitcherChangeDetail>): void => {
		const tab = this.tabs.find(t => t === e.detail.key);
		if (tab == null) return;

		this.selectTab(tab, false);
	};

	private readonly onClose = (): void => {
		this.dispatchEvent(new CustomEvent('gl-graph-health-close', { bubbles: true, composed: true }));
	};

	private readonly onSummaryChange = (e: CustomEvent<GitHealthSummary>): void => {
		this._summary = e.detail;
	};

	private readonly queryCoachmarkAnchor = (): HTMLElement | undefined => {
		const railToggle = this.coachmarkAnchor?.();
		if (railToggle != null && railToggle.offsetWidth > 0) return railToggle;

		const title = this.renderRoot.querySelector<HTMLElement>('.header__title');
		if (title != null && title.offsetWidth > 0) return title;

		return this.renderRoot.querySelector<HTMLElement>('gl-graph-mode-switcher') ?? undefined;
	};

	private renderOptimizationsVerdict(setupShown: boolean) {
		const summary = this._summary;
		if (summary == null || (!summary.checked && summary.loading)) {
			return html`<code-icon aria-hidden="true" icon="loading" modifier="spin"></code-icon
				>${l10n.t('Checking repository health…')}`;
		}

		if (!summary.checked) {
			return html`<code-icon aria-hidden="true" icon="warning"></code-icon
				>${l10n.t("Repository health couldn't be checked")}`;
		}

		if (summary.suggestedCount > 0) {
			return html`<code-icon aria-hidden="true" icon="dashboard"></code-icon>${formatPlural(
					l10n.t(
						'{count, plural, one{{count} optimization suggested} other{{count} optimizations suggested}}',
					),
					{ count: summary.suggestedCount },
				)}`;
		}

		if (summary.incomplete) {
			return html`<code-icon aria-hidden="true" icon="warning"></code-icon>${
					setupShown
						? l10n.t('Git performance looks in good shape')
						: l10n.t('This repository looks in good shape')
				}`;
		}

		return html`<code-icon aria-hidden="true" icon="check"></code-icon>${
				setupShown ? l10n.t('Git performance is in good shape') : l10n.t('This repository is in good shape')
			}`;
	}

	private renderCleanupVerdict() {
		const cleanup = this.graphState.branchCleanupSummary;
		const state = cleanup?.repoPath === getSelectedRepoPath(this.graphState) ? cleanup : undefined;
		if (state == null || (state.status === 'loading' && state.summary == null)) {
			return html`<code-icon aria-hidden="true" icon="loading" modifier="spin"></code-icon
				>${l10n.t('Checking branches and worktrees...')}`;
		}

		const summary = state.summary;
		if (state.status === 'error' || summary == null) {
			return html`<code-icon aria-hidden="true" icon="warning"></code-icon
				>${l10n.t("Branches and worktrees couldn't be checked")}`;
		}

		if (summary.safe === 0 && summary.review === 0) {
			return html`<code-icon aria-hidden="true" icon="check"></code-icon>${l10n.t('Nothing to clean up')}`;
		}

		return html`<code-icon aria-hidden="true" icon="git-branch"></code-icon>${formatPlural(
				l10n.t(
					'{safe, plural, one{{safe} safe to delete} other{{safe} safe to delete}}, {review, plural, one{{review} needs review} other{{review} need review}}',
				),
				{ safe: summary.safe, review: summary.review },
			)}`;
	}

	private getCleanupCount(): number | undefined {
		const cleanup = this.graphState.branchCleanupSummary;
		if (cleanup == null || cleanup.repoPath !== getSelectedRepoPath(this.graphState)) return undefined;
		if (cleanup.status === 'error' || cleanup.summary == null) return undefined;

		return cleanup.summary.safe + cleanup.summary.review;
	}

	private getCleanupTone(): 'attn' | 'ok' | undefined {
		const cleanup = this.graphState.branchCleanupSummary;
		if (cleanup == null || cleanup.repoPath !== getSelectedRepoPath(this.graphState)) return undefined;

		const summary = cleanup.status === 'loaded' ? cleanup.summary : undefined;
		if (summary == null) return undefined;

		return summary.safe > 0 || summary.review > 0 ? 'attn' : 'ok';
	}

	private renderOverview(tabs: readonly GraphHealthTab[]) {
		const summary = this._summary;
		const tone =
			summary?.checked !== true
				? undefined
				: summary.suggestedCount > 0
					? 'attn'
					: summary.incomplete
						? 'incomplete'
						: 'ok';
		const cleanupTone = this.getCleanupTone();
		const setupShown = Boolean(getSelectedRepo(this.graphState)?.unrecognizedRemotes?.length);
		const primary = getHealthOverviewPrimaryTab(
			this.getCleanupCount(),
			summary?.checked === true ? summary.suggestedCount : undefined,
		);

		return html`<div class="cards scrollable">
			${
				tabs.includes('branches')
					? html`<div class="card">
							<h3 class="card__title">${l10n.t('Branches & Worktrees')}</h3>
							<p class="card__verdict" data-tone=${cleanupTone ?? nothing} aria-live="polite">
								${this.renderCleanupVerdict()}
							</p>
							<gl-button
								appearance=${primary === 'branches' ? nothing : 'secondary'}
								@click=${() => this.selectTab('branches', true)}
								>${l10n.t('Review...')}</gl-button
							>
						</div>`
					: nothing
			}
			${
				tabs.includes('optimizations')
					? html`<div class="card">
							<h3 class="card__title">${l10n.t('Optimizations')}</h3>
							<p class="card__verdict" data-tone=${tone ?? nothing} aria-live="polite">
								${this.renderOptimizationsVerdict(setupShown)}
							</p>
							${
								setupShown
									? html`<p class="card__verdict" data-tone="attn">
											<code-icon aria-hidden="true" icon="warning"></code-icon>${l10n.t(
												'Commit and file links, avatars, and pull requests are off until a remote is set up.',
											)}
										</p>`
									: nothing
							}
							<gl-button
								appearance=${primary === 'optimizations' ? nothing : 'secondary'}
								@click=${() => this.selectTab('optimizations', true)}
								>${l10n.t('View Optimizations')}</gl-button
							>
						</div>`
					: nothing
			}
		</div>`;
	}

	private renderPanel(tab: GraphHealthTab, tabs: readonly GraphHealthTab[], active: GraphHealthTab) {
		switch (tab) {
			case 'overview':
				return this.renderOverview(tabs);
			case 'branches':
				return tab === active ? html`<gl-graph-branch-cleanup></gl-graph-branch-cleanup>` : nothing;
			case 'optimizations':
				return html`<gl-graph-git-health
					@gl-graph-git-health-summary-change=${this.onSummaryChange}
				></gl-graph-git-health>`;
		}
	}

	override render(): unknown {
		const tabs = this.tabs;
		const active = this.tab;

		return html`
			<div class="header">
				<gl-graph-mode-switcher
					label=${l10n.t('Repository Health')}
					active=${active}
					.items=${tabs.map(tab => healthTabItems[tab])}
					@gl-graph-mode-switcher-change=${this.onTabChange}
				></gl-graph-mode-switcher>
				<h2 class="header__title">${healthTabItems[active].label}</h2>
				${
					tabs.includes('optimizations')
						? html`<gl-graph-coachmark
								mark="gitHealth"
								placement="inline-end"
								.anchor=${this.queryCoachmarkAnchor}
								?auto-show=${this.graphReady}
							></gl-graph-coachmark>`
						: nothing
				}
				<gl-button
					class="header__close"
					appearance="toolbar"
					tooltip=${l10n.t('Close Repository Health')}
					aria-label=${l10n.t('Close Repository Health')}
					@click=${this.onClose}
				>
					<code-icon aria-hidden="true" icon="close"></code-icon>
				</gl-button>
			</div>
			${tabs.map(
				tab =>
					html`<div
						class="panel"
						role="region"
						aria-label=${healthTabItems[tab].label}
						?hidden=${tab !== active}
					>
						${this.renderPanel(tab, tabs, active)}
					</div>`,
			)}
		`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-health': GlGraphHealth;
	}

	interface GlobalEventHandlersEventMap {
		'gl-graph-health-tab-change': CustomEvent<GraphHealthTabChangeDetail>;
		'gl-graph-health-close': CustomEvent<void>;
	}
}
