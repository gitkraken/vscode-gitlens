import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement } from 'lit';
import { customElement } from 'lit/decorators.js';
import type { VisualizationMode } from '../../../../plus/graph/protocol.js';
import type { TreemapMode } from '../../../../plus/treemap/protocol.js';
import { emitTelemetrySentEvent } from '../../../shared/telemetry.js';
import { graphStateContext } from '../context.js';
import { getSelectedRepo } from '../utils/repository.utils.js';
import type { GraphVisualizationKey } from './visualizations.utils.js';
import { getEffectiveVisualizationKey } from './visualizations.utils.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/tooltip.js';

/** Flat enumeration of the visualizations the switcher offers. Each entry collapses the two-axis
 *  (mode × treemapMode) state into a single key, so the UI is one button group instead of two nested
 *  toggles. Add a new visualization by extending this map; the rest of the component derives icon,
 *  tooltip, and dispatch from the entry. Aliased to the shared {@link GraphVisualizationKey} so the
 *  switcher, the wrapper's routing, and the `closed` telemetry all name visualizations identically. */
type VisualizationKey = GraphVisualizationKey;

interface VisualizationConfig {
	mode: VisualizationMode;
	treemapMode?: TreemapMode;
	icon: string;
	label: string;
}

const visualizationConfigs: Record<VisualizationKey, VisualizationConfig> = {
	timeline: { mode: 'timeline', icon: 'graph-scatter', label: l10n.t('Visual History') },
	'treemap-files': { mode: 'treemap', treemapMode: 'files', icon: 'folder', label: l10n.t('Files Treemap') },
	'treemap-commits': {
		mode: 'treemap',
		treemapMode: 'commits',
		icon: 'git-commit',
		label: l10n.t('Commits Treemap'),
	},
	'treemap-activity': {
		mode: 'treemap',
		treemapMode: 'activity',
		icon: 'robot',
		label: l10n.t('Agent Activity Treemap'),
	},
};

const visualizationOrder: readonly VisualizationKey[] = [
	'timeline',
	'treemap-files',
	'treemap-commits',
	'treemap-activity',
];

export interface GraphVisualizationModeChangeDetail {
	mode: VisualizationMode;
}

export interface GraphTreemapModeChangeDetail {
	mode: TreemapMode;
}

@customElement('gl-graph-visualizations-switcher')
export class GlGraphVisualizationsSwitcher extends SignalWatcher(LitElement) {
	static override styles = css`
		:host {
			display: inline-flex;
			gap: var(--gl-space-2);
			align-items: center;
			padding: var(--gl-space-2);
			background: var(--vscode-editorWidget-background, transparent);
			border-radius: var(--gl-radius-sm);
		}

		.visualization-tablist {
			display: contents;
		}

		.visualization-button {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			padding: var(--gl-space-4) var(--gl-space-6);
			font: inherit;
			color: var(--vscode-descriptionForeground);
			appearance: none;
			cursor: pointer;
			background: none;
			border: var(--gl-border-width) solid transparent;
			border-radius: var(--gl-radius-sm);
			--code-icon-size: 1.6rem;
		}

		.visualization-button:hover:not(:disabled) {
			color: var(--vscode-foreground);
			background: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		.visualization-button:not(:disabled, :focus-visible):hover {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.visualization-button[aria-pressed='true'] {
			color: var(--vscode-button-foreground, var(--vscode-foreground));
			background: var(--vscode-button-background);
			border-color: var(--vscode-button-background);
		}

		.visualization-button[aria-pressed='true']:hover {
			background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
		}

		.visualization-button:focus-visible {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 1px;
		}

		.visualization-button:disabled {
			cursor: not-allowed;
			opacity: 0.45;
		}
	`;

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	private get mode(): VisualizationMode {
		return this.graphState.visualizationMode ?? 'timeline';
	}

	private get treemapMode(): TreemapMode {
		return this.graphState.treemapMode ?? 'files';
	}

	private get commitsUnavailable(): boolean {
		return getSelectedRepo(this.graphState)?.virtual === true;
	}

	/** Map current `(mode, treemapMode)` state to the active switcher key via the shared resolver, so
	 *  the pressed button, the wrapper's routing, and the `closed` telemetry can't drift. */
	private get activeKey(): VisualizationKey {
		return getEffectiveVisualizationKey(this.mode, this.treemapMode);
	}

	private select(key: VisualizationKey): void {
		// Clicking the already-active tab dispatches nothing today (both per-axis conditions below
		// are false) — keep that contract explicit so the telemetry can't count no-op clicks.
		const previous = this.activeKey;
		if (key === previous) return;

		const config = visualizationConfigs[key];
		if (this.mode !== config.mode) {
			this.dispatchEvent(
				new CustomEvent<GraphVisualizationModeChangeDetail>('gl-graph-visualization-mode-change', {
					detail: { mode: config.mode },
					bubbles: true,
					composed: true,
				}),
			);
		}
		if (config.treemapMode != null && this.treemapMode !== config.treemapMode) {
			this.dispatchEvent(
				new CustomEvent<GraphTreemapModeChangeDetail>('gl-graph-treemap-mode-change', {
					detail: { mode: config.treemapMode },
					bubbles: true,
					composed: true,
				}),
			);
		}

		// Emitted here (per click) rather than in graph-app's per-axis handlers — a single switch
		// like timeline → Commits Treemap can dispatch BOTH events above, which would double-count
		// the one user action.
		emitTelemetrySentEvent(this, {
			name: 'graph/visualizations/modeChanged',
			data: { 'mode.old': previous, 'mode.new': key, reason: 'user' },
		});
	}

	private renderButton(
		key: VisualizationKey,
		active: VisualizationKey,
		disabled: boolean,
		disabledMessage: string | undefined,
	) {
		const config = visualizationConfigs[key];
		const selected = key === active;
		const tooltipContent = disabled ? (disabledMessage ?? config.label) : config.label;
		return html`<gl-tooltip placement="bottom" content=${tooltipContent} .distance=${6}>
			<button
				class="visualization-button"
				aria-pressed=${selected ? 'true' : 'false'}
				aria-label=${config.label}
				?disabled=${disabled}
				@click=${() => this.select(key)}
			>
				<code-icon icon=${config.icon}></code-icon>
			</button>
		</gl-tooltip>`;
	}

	override render(): unknown {
		const active = this.activeKey;
		const commitsUnavailable = this.commitsUnavailable;

		return html`<div role="group" aria-label=${l10n.t('Visualization')} class="visualization-tablist">
			${visualizationOrder.map(key => {
				const disabled = key === 'treemap-commits' && commitsUnavailable;
				const disabledMessage = disabled ? 'Commit history is unavailable for virtual repositories' : undefined;
				return this.renderButton(key, active, disabled, disabledMessage);
			})}
		</div>`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-visualizations-switcher': GlGraphVisualizationsSwitcher;
	}

	interface GlobalEventHandlersEventMap {
		'gl-graph-visualization-mode-change': CustomEvent<GraphVisualizationModeChangeDetail>;
		'gl-graph-treemap-mode-change': CustomEvent<GraphTreemapModeChangeDetail>;
	}
}
