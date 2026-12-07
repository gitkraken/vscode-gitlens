import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { scrollableBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { GraphHealthTab } from '../../../../plus/graph/protocol.js';
import { graphHealthTabs } from '../../../../plus/graph/protocol.js';
import { emitTelemetrySentEvent } from '../../../shared/telemetry.js';
import { graphStateContext } from '../context.js';
import type { GitHealthSummary } from './gl-graph-git-health.js';
import '../../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import './gl-graph-coachmark.js';
import './gl-graph-git-health.js';

const healthTabLabels: Record<GraphHealthTab, string> = {
	overview: l10n.t('Overview'),
	optimizations: l10n.t('Optimizations'),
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
			gap: var(--gl-space-12);
			align-items: center;
			min-width: 0;
			min-height: 3.2rem;
			padding: var(--gl-space-4) var(--gl-space-6) var(--gl-space-4) var(--gl-space-12);
			border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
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

		.tabs {
			display: flex;
			gap: var(--gl-space-2);
			align-items: center;
			min-width: 0;
		}

		.tab {
			padding: var(--gl-space-4) var(--gl-space-8);
			font: inherit;
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
			appearance: none;
			cursor: pointer;
			background: none;
			border: var(--gl-border-width) solid transparent;
			border-radius: var(--gl-radius-sm);
		}

		.tab:hover {
			color: var(--vscode-foreground);
			background: var(--gl-color-action-quiet-bg-hover);
		}

		.tab:not(:focus-visible):hover {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.tab[aria-selected='true'] {
			color: var(--vscode-button-foreground, var(--vscode-foreground));
			background: var(--vscode-button-background);
			border-color: var(--vscode-button-background);
		}

		.tab[aria-selected='true']:hover {
			background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
		}

		.tab:focus-visible {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 1px;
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

		.panel > gl-graph-git-health {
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

	private get tab(): GraphHealthTab {
		return this.graphState.healthTab ?? 'overview';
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
				this.renderRoot.querySelector<HTMLElement>(`#health-tab-${tab}`)?.focus(),
			);
		}
	}

	private readonly onTabKeydown = (e: KeyboardEvent): void => {
		const index = graphHealthTabs.indexOf(this.tab);
		let next: number;
		switch (e.key) {
			case 'ArrowRight':
				next = (index + 1) % graphHealthTabs.length;
				break;
			case 'ArrowLeft':
				next = (index - 1 + graphHealthTabs.length) % graphHealthTabs.length;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = graphHealthTabs.length - 1;
				break;
			default:
				return;
		}

		e.preventDefault();
		this.selectTab(graphHealthTabs[next], true);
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

		return this.renderRoot.querySelector<HTMLElement>('.tabs') ?? undefined;
	};

	private renderOptimizationsVerdict() {
		const summary = this._summary;
		if (summary == null || (!summary.checked && summary.loading)) {
			return html`<code-icon icon="loading" modifier="spin"></code-icon>${l10n.t('Checking repository health…')}`;
		}

		if (!summary.checked) {
			return html`<code-icon icon="warning"></code-icon>${l10n.t("Repository health couldn't be checked")}`;
		}

		if (summary.suggestedCount > 0) {
			return html`<code-icon icon="dashboard"></code-icon>${formatPlural(
					l10n.t(
						'{count, plural, one{{count} optimization suggested} other{{count} optimizations suggested}}',
					),
					{ count: summary.suggestedCount },
				)}`;
		}

		if (summary.incomplete) {
			return html`<code-icon icon="warning"></code-icon>${l10n.t('This repository looks in good shape')}`;
		}

		return html`<code-icon icon="check"></code-icon>${l10n.t('This repository is in good shape')}`;
	}

	private renderOverview() {
		const summary = this._summary;
		const tone =
			summary?.checked !== true
				? undefined
				: summary.suggestedCount > 0
					? 'attn'
					: summary.incomplete
						? 'incomplete'
						: 'ok';

		return html`<div class="cards scrollable">
			<section class="card" aria-labelledby="health-card-optimizations">
				<h3 id="health-card-optimizations" class="card__title">${l10n.t('Optimizations')}</h3>
				<p class="card__verdict" data-tone=${tone ?? nothing} aria-live="polite">
					${this.renderOptimizationsVerdict()}
				</p>
				<gl-button appearance="secondary" @click=${() => this.selectTab('optimizations', true)}
					>${l10n.t('View Optimizations')}</gl-button
				>
			</section>
		</div>`;
	}

	private renderPanel(tab: GraphHealthTab) {
		switch (tab) {
			case 'overview':
				return this.renderOverview();
			case 'optimizations':
				return html`<gl-graph-git-health
					@gl-graph-git-health-summary-change=${this.onSummaryChange}
				></gl-graph-git-health>`;
		}
	}

	override render(): unknown {
		const active = this.tab;

		return html`
			<div class="header">
				<h2 class="header__title">${l10n.t('Repository Health')}</h2>
				<gl-graph-coachmark
					mark="gitHealth"
					placement="right"
					.anchor=${this.queryCoachmarkAnchor}
					?auto-show=${this.graphReady}
				></gl-graph-coachmark>
				<div
					class="tabs"
					role="tablist"
					aria-label=${l10n.t('Repository Health')}
					@keydown=${this.onTabKeydown}
				>
					${graphHealthTabs.map(
						tab =>
							html`<button
								type="button"
								class="tab"
								role="tab"
								id="health-tab-${tab}"
								aria-selected=${tab === active ? 'true' : 'false'}
								aria-controls="health-panel-${tab}"
								tabindex=${tab === active ? 0 : -1}
								@click=${() => this.selectTab(tab, false)}
							>
								${healthTabLabels[tab]}
							</button>`,
					)}
				</div>
				<gl-button
					class="header__close"
					appearance="toolbar"
					tooltip=${l10n.t('Close Repository Health')}
					aria-label=${l10n.t('Close Repository Health')}
					@click=${this.onClose}
				>
					<code-icon icon="close"></code-icon>
				</gl-button>
			</div>
			${graphHealthTabs.map(
				tab =>
					html`<div
						class="panel"
						role="tabpanel"
						id="health-panel-${tab}"
						aria-labelledby="health-tab-${tab}"
						?hidden=${tab !== active}
					>
						${this.renderPanel(tab)}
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
