import * as l10n from '@vscode/l10n';
import { css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { GlElement, observe } from '@gitlens/components/components/element.js';
import type { GitGraphRow } from '@gitlens/git/models/graph.js';
import type {
	GraphDownstreams,
	GraphMinimapMarkerTypes,
	GraphRefsMetadata,
	GraphRowStats,
	GraphSearchResults,
	GraphSearchResultsError,
	GraphWipRowsById,
} from '../../../../plus/graph/protocol.js';
import '@gitlens/components/components/codeIcon.js';
import '../../../shared/components/checkbox/checkbox.js';
import '../../../shared/components/menu/menu-divider.js';
import '../../../shared/components/menu/menu-item.js';
import '../../../shared/components/menu/menu-label.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';
import '../../../shared/components/radio/radio.js';
import '../../../shared/components/radio/radio-group.js';
import type {
	GlGraphMinimap,
	GraphMinimapMarker,
	GraphMinimapSearchResultMarker,
	GraphMinimapStats,
	GraphMinimapZoomChangeEvent,
} from './minimap.js';
import './minimap.js';
import { aggregate, aggregateSearchResults } from './minimapData.js';
import { padScopeRange } from './minimapRenderer.js';

export interface GraphMinimapConfigChangeEventDetail {
	minimapDataType?: 'commits' | 'lines';
	minimapReversed?: boolean;
	markerType?: GraphMinimapMarkerTypes;
	checked?: boolean;
}

@customElement('gl-graph-minimap-container')
export class GlGraphMinimapContainer extends GlElement {
	static override styles = css`
		:host {
			position: relative;
			display: block;
			container-type: size;
		}

		.minimap-settings-wrapper {
			position: absolute;
			inset-inline-end: 0.125rem;
			top: 0.5rem;
			z-index: 2;
			display: flex;
			flex-direction: column;
			gap: 0.125rem;
			align-items: flex-end;
		}

		@container (max-height: 4rem) {
			.minimap-settings-wrapper {
				flex-direction: row-reverse;
				align-items: center;
			}
		}

		:host([collapsed]) .minimap-settings-wrapper {
			display: none;
		}

		.minimap-settings__trigger {
			padding: 0.125rem;
			line-height: 1;
			color: var(--vscode-icon-foreground);
			appearance: none;
			cursor: pointer;
			background: transparent;
			border: none;
			border-radius: 0.1875rem;
		}

		.minimap-settings__trigger:hover {
			color: var(--color-foreground);
			background-color: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		.minimap-settings__trigger:not(:focus-visible):hover {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		[slot='content'] gl-radio,
		[slot='content'] gl-checkbox {
			--checkbox-foreground: currentcolor;
		}

		.minimap-datatype__label {
			display: inline-flex;
			gap: var(--gl-space-6);
			align-items: center;
		}

		.minimap-datatype__info {
			font-size: var(--gl-font-base);
			color: var(--vscode-descriptionForeground);
		}

		.minimap-datatype__info:hover {
			color: var(--color-foreground);
		}

		.minimap-marker-swatch {
			display: inline-block;
			width: 1rem;
			height: 1rem;
			margin-inline: 0.3rem var(--gl-space-10);
			border-radius: 0.125rem;
			transform: scale(1.6);
		}

		.minimap-marker-swatch[data-marker='localBranches'] {
			background-color: var(--color-graph-minimap-marker-local-branches);
		}

		.minimap-marker-swatch[data-marker='remoteBranches'] {
			background-color: var(--color-graph-minimap-marker-remote-branches);
		}

		.minimap-marker-swatch[data-marker='pullRequests'] {
			background-color: var(--color-graph-minimap-marker-pull-requests);
		}

		.minimap-marker-swatch[data-marker='stashes'] {
			background-color: var(--color-graph-minimap-marker-stashes);
		}

		.minimap-marker-swatch[data-marker='tags'] {
			background-color: var(--color-graph-minimap-marker-tags);
		}

		.minimap-marker-swatch[data-marker='worktree'] {
			background-color: var(--color-graph-minimap-marker-worktree);
		}
	`;

	@property({ type: Number })
	activeDay: number | undefined;

	@property({ type: Boolean })
	disabled = false;

	@property({ type: Boolean, reflect: true })
	collapsed = false;

	@observe('disabled')
	private onDisabledChanged() {
		this.flushPendingWork();
	}

	@observe('collapsed')
	private onCollapsedChanged() {
		this.flushPendingWork();
		this.syncScopeZoom();
	}

	private _lastZoomApplied?: { start: number; end: number };

	@observe('scopeWindow', { afterFirstUpdate: true })
	private onScopeWindowChanged() {
		this.syncScopeZoom();
	}

	private syncScopeZoom() {
		const minimap = this.minimap;
		if (minimap == null || this.collapsed) return;

		const window = this.scopeWindow;
		if (window == null) {
			if (this._lastZoomApplied != null) {
				minimap.resetZoom();
				this._lastZoomApplied = undefined;
			}
			return;
		}

		if (this._lastZoomApplied?.start === window.start && this._lastZoomApplied?.end === window.end) {
			return;
		}

		// Pad the scope window with a thin per-side breathing room so the edge triangles + highlight
		// band aren't pinned to the canvas edge. Two opt-outs from the brush-zoom defaults:
		//   - `minRange: 0` so the 7-day brush floor doesn't blow a 1-day scope out to 7 days.
		//   - `extendOnClamp: false` so when scope.end sits at the data-domain edge (e.g. today),
		//     clamping doesn't extend the older side by the overshoot — "1 day on either side" stays
		//     "1 day on either side" rather than "1 day older + 2 days even older."
		// The data-domain clamp inside applyZoom still keeps the canvas inside the data range, so
		// padding past the boundary just disappears. _lastZoomApplied stays keyed on the original
		// scope so an unchanged scope doesn't re-trigger zoom on every render.
		const padded = padScopeRange(window);
		minimap.applyZoom(padded.oldest, padded.newest, { minRange: 0, extendOnClamp: false });
		this._lastZoomApplied = { start: window.start, end: window.end };
	}

	private flushPendingWork() {
		if (this.disabled || this.collapsed) return;

		if (this.pendingDataChange) {
			this.processRows();
		}

		if (this.pendingSearchResultsChange) {
			this.processSearchResults();
		}
	}

	@property({ type: String })
	dataType: 'commits' | 'lines' = 'commits';

	@property({ type: Object })
	downstreams?: GraphDownstreams;

	@property({ type: Array })
	markerTypes: GraphMinimapMarkerTypes[] = [];

	@property({ type: Boolean })
	reversed = false;

	@property({ type: Object })
	refMetadata?: GraphRefsMetadata | null;

	@property({ type: Array })
	rows: GitGraphRow[] = [];

	@property({ type: Object })
	rowsStats?: Record<string, GraphRowStats>;

	@property({ type: Boolean })
	rowsStatsLoading?: boolean;

	@property({ type: Object })
	searchResults?: GraphSearchResults | GraphSearchResultsError;

	@property({ type: Object })
	visibleDays: { top: number; bottom: number } | undefined;

	@property({ type: Object })
	scopeWindow?: { start: number; end: number };

	@property({ type: Object })
	wipRowsById?: GraphWipRowsById;

	@property({ type: String })
	primaryWipRowId?: string;

	@state()
	private markersByDay = new Map<number, GraphMinimapMarker[]>();

	@state()
	private searchResultsByDay = new Map<number, GraphMinimapSearchResultMarker>();

	@state()
	private statsByDay = new Map<number, GraphMinimapStats>();

	@state()
	private zoomed = false;

	private pendingDataChange = false;

	@observe([
		'dataType',
		'downstreams',
		'markerTypes',
		'refMetadata',
		'rows',
		'rowsStats',
		'rowsStatsLoading',
		'wipRowsById',
		'primaryWipRowId',
	])
	private handleDataChanged(changedKeys: PropertyKey[]) {
		// If only rowsStats changed and we're not in lines mode, stats output is unchanged
		if (changedKeys.length === 1 && changedKeys[0] === 'rowsStats' && this.dataType !== 'lines') {
			return;
		}

		// rowsStatsLoading only affects the commits/lines aggregate path in lines mode
		if (changedKeys.length === 1 && changedKeys[0] === 'rowsStatsLoading' && this.dataType !== 'lines') {
			return;
		}

		// If only refMetadata changed and the PR marker type is not enabled, markers are unchanged
		if (
			changedKeys.length === 1 &&
			changedKeys[0] === 'refMetadata' &&
			!this.markerTypes.includes('pullRequests')
		) {
			return;
		}

		// If only downstreams changed and we don't render local-branch markers, markers are unchanged
		if (
			changedKeys.length === 1 &&
			changedKeys[0] === 'downstreams' &&
			!this.markerTypes.includes('localBranches')
		) {
			return;
		}

		// If only the WIP planes changed and the worktree marker type is not enabled, markers are unchanged
		if (
			changedKeys.length === 1 &&
			(changedKeys[0] === 'wipRowsById' || changedKeys[0] === 'primaryWipRowId') &&
			!this.markerTypes.includes('worktree')
		) {
			return;
		}

		this.pendingDataChange = true;
		if (this.disabled || this.collapsed) return;

		this.processRows();
	}

	private pendingSearchResultsChange = false;

	@observe(['markerTypes', 'searchResults'])
	private handleSearchResultsChanged() {
		this.pendingSearchResultsChange = true;
		if (this.disabled || this.collapsed) return;

		this.processSearchResults();
	}

	@query('#minimap')
	private minimap: GlGraphMinimap | undefined;

	private get isLoading(): boolean {
		// In line mode an empty or partial rowsStats renders as a (nearly) flat line — the host flags
		// this via rowsStatsLoading until the deferred stats query completes.
		if (this.dataType === 'lines') return this.rowsStatsLoading === true || this.rowsStats == null;
		return this.rows == null;
	}

	override render(): unknown {
		if (this.disabled) return nothing;

		return html`<gl-graph-minimap
				id="minimap"
				.activeDay=${this.activeDay}
				.data=${this.statsByDay}
				.dataType=${this.dataType}
				.loading=${this.isLoading}
				.markers=${this.markersByDay}
				.reversed=${this.reversed}
				.scopeEdges=${this.scopeWindow}
				.searchResults=${this.searchResultsByDay}
				.visibleDays=${this.visibleDays}
				@gl-graph-minimap-zoom-change=${this.handleZoomChanged}
			></gl-graph-minimap>
			<div class="minimap-settings-wrapper">
				<gl-popover
					placement="bottom-end"
					trigger="hover focus click"
					interactive
					label=${l10n.t('Minimap Options')}
					?arrow=${false}
					.distance=${0}
				>
					<button
						type="button"
						class="minimap-settings__trigger"
						aria-label=${l10n.t('Minimap Options')}
						slot="anchor"
					>
						<code-icon
							icon=${this.dataType === 'lines' ? 'request-changes' : 'git-commit'}
							size="16"
						></code-icon>
					</button>
					<div slot="content">
						<menu-label>${l10n.t('Minimap')}</menu-label>
						<menu-item role="none">
							<gl-radio-group value=${this.dataType} @gl-change-value=${this.handleDataTypeChanged}>
								<gl-radio name="minimap-datatype" value="commits">${l10n.t('Commits')}</gl-radio>
								<gl-radio name="minimap-datatype" value="lines">
									<span class="minimap-datatype__label">
										${l10n.t('Lines Changed')}
										<gl-tooltip
											placement="inline-end"
											content=${l10n.t("Visualizes the volume of additions and deletions per day. Computing this requires reading each commit's diff stats and can take a while on large repos.")}
										>
											<code-icon class="minimap-datatype__info" icon="info"></code-icon>
										</gl-tooltip>
									</span>
								</gl-radio>
							</gl-radio-group>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="reversed"
								@gl-change-value=${this.handleReversedChanged}
								?checked=${this.reversed}
							>
								${l10n.t('Reverse Direction')}
							</gl-checkbox>
						</menu-item>
						<menu-divider></menu-divider>
						<menu-label>${l10n.t('Markers')}</menu-label>
						<menu-item role="none">
							<gl-checkbox
								value="localBranches"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('localBranches')}
							>
								<span class="minimap-marker-swatch" data-marker="localBranches"></span>
								${l10n.t('Local Branches')}
							</gl-checkbox>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="remoteBranches"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('remoteBranches')}
							>
								<span class="minimap-marker-swatch" data-marker="remoteBranches"></span>
								${l10n.t('Remote Branches')}
							</gl-checkbox>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="pullRequests"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('pullRequests')}
							>
								<span class="minimap-marker-swatch" data-marker="pullRequests"></span>
								${l10n.t('Pull Requests')}
							</gl-checkbox>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="stashes"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('stashes')}
							>
								<span class="minimap-marker-swatch" data-marker="stashes"></span>
								${l10n.t('Stashes')}
							</gl-checkbox>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="tags"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('tags')}
							>
								<span class="minimap-marker-swatch" data-marker="tags"></span>
								${l10n.t('Tags')}
							</gl-checkbox>
						</menu-item>
						<menu-item role="none">
							<gl-checkbox
								value="worktree"
								@gl-change-value=${this.handleMarkerTypeChanged}
								?checked=${this.markerTypes.includes('worktree')}
							>
								<span class="minimap-marker-swatch" data-marker="worktree"></span>
								${l10n.t('Worktrees')}
							</gl-checkbox>
						</menu-item>
					</div>
				</gl-popover>
				${
					this.zoomed
						? html`<gl-tooltip placement="inline-start" content=${l10n.t('Exit Zoom')}>
								<button
									type="button"
									class="minimap-settings__trigger"
									aria-label=${l10n.t('Exit Zoom')}
									@click=${this.handleExitZoom}
								>
									<code-icon icon="zoom-out" size="16"></code-icon>
								</button>
							</gl-tooltip>`
						: this.scopeWindow != null
							? html`<gl-tooltip placement="inline-start" content=${l10n.t('Zoom to Focus')}>
									<button
										type="button"
										class="minimap-settings__trigger"
										aria-label=${l10n.t('Zoom to Focus')}
										@click=${this.handleEnterZoom}
									>
										<code-icon icon="zoom-in" size="16"></code-icon>
									</button>
								</gl-tooltip>`
							: nothing
				}
			</div>`;
	}

	private handleDataTypeChanged(e: Event) {
		const el = e.target as HTMLElement & { value: string };
		const minimapDataType = el.value === 'lines' ? 'lines' : 'commits';
		if (this.dataType === minimapDataType) return;

		this.dispatchEvent(
			new CustomEvent<GraphMinimapConfigChangeEventDetail>('gl-graph-minimap-config-change', {
				detail: { minimapDataType: minimapDataType },
				bubbles: true,
				composed: true,
			}),
		);
	}

	private handleMarkerTypeChanged(e: Event) {
		const el = e.target as HTMLInputElement;
		const markerType = el.value as GraphMinimapMarkerTypes;

		this.dispatchEvent(
			new CustomEvent<GraphMinimapConfigChangeEventDetail>('gl-graph-minimap-config-change', {
				detail: { markerType: markerType, checked: el.checked },
				bubbles: true,
				composed: true,
			}),
		);
	}

	private handleReversedChanged(e: Event) {
		const el = e.target as HTMLInputElement;
		if (el.checked === this.reversed) return;

		this.dispatchEvent(
			new CustomEvent<GraphMinimapConfigChangeEventDetail>('gl-graph-minimap-config-change', {
				detail: { minimapReversed: el.checked },
				bubbles: true,
				composed: true,
			}),
		);
	}

	private handleZoomChanged(e: GraphMinimapZoomChangeEvent) {
		this.zoomed = e.detail.zoomed;
	}

	private handleExitZoom() {
		this.resetZoom();
	}

	/** Exits the minimap's brush/scope zoom. Public so `graph-app` can drive it from the Esc overlay stack. */
	resetZoom(): void {
		this.minimap?.resetZoom();
	}

	private handleEnterZoom() {
		const window = this.scopeWindow;
		if (window == null) return;

		this.minimap?.applyZoom(window.start, window.end);
	}

	select(date: number | Date | undefined, trackOnly: boolean = false): void {
		if (this.disabled || this.collapsed) return;

		this.minimap?.select(date, trackOnly);
	}

	unselect(date?: number | Date, focus: boolean = false): void {
		if (this.disabled) return;

		this.minimap?.unselect(date, focus);
	}

	private processRows() {
		this.pendingDataChange = false;

		// While stats are still loading, aggregate in commits mode so the timeline spans the full
		// row range (for correct marker placement) — the spline itself is suppressed downstream via
		// the minimap's `loading` prop, so a partial stats sprinkle never renders as a flat line.
		const effectiveDataType = this.isLoading ? 'commits' : this.dataType;

		const { statsByDay, markersByDay } = aggregate({
			rows: this.rows ?? [],
			rowsStats: this.rowsStats,
			refMetadata: this.refMetadata,
			downstreams: this.downstreams,
			markerTypes: this.markerTypes,
			dataType: effectiveDataType,
			wipRowsById: this.wipRowsById,
			primaryWipRowId: this.primaryWipRowId,
		});

		this.statsByDay = statsByDay;
		this.markersByDay = markersByDay;
	}

	private processSearchResults() {
		this.pendingSearchResultsChange = false;
		this.searchResultsByDay = aggregateSearchResults(this.searchResults);
	}
}
