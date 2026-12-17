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
import type { GraphModeSwitcherChangeDetail, GraphModeSwitcherItem } from './gl-graph-mode-switcher.js';
import type { GraphVisualizationKey } from './visualizations.utils.js';
import { getEffectiveVisualizationKey } from './visualizations.utils.js';
import './gl-graph-mode-switcher.js';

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

	private readonly onChange = (e: CustomEvent<GraphModeSwitcherChangeDetail>): void => {
		const key = visualizationOrder.find(k => k === e.detail.key);
		if (key == null) return;

		this.select(key);
	};

	override render(): unknown {
		const commitsUnavailable = this.commitsUnavailable;
		const items = visualizationOrder.map((key): GraphModeSwitcherItem => {
			const config = visualizationConfigs[key];
			const disabled = key === 'treemap-commits' && commitsUnavailable;
			return {
				key: key,
				icon: config.icon,
				label: config.label,
				disabled: disabled,
				disabledLabel: disabled ? l10n.t('Commit history is unavailable for virtual repositories') : undefined,
			};
		});

		return html`<gl-graph-mode-switcher
			label=${l10n.t('Visualization')}
			active=${this.activeKey}
			.items=${items}
			@gl-graph-mode-switcher-change=${this.onChange}
		></gl-graph-mode-switcher>`;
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
