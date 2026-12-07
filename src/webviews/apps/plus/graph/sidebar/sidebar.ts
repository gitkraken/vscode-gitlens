import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import type { PropertyValues } from 'lit';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { classMap } from 'lit/directives/class-map.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { repeat } from 'lit/directives/repeat.js';
import { focusOutlineButton } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { RovingTabindexController } from '@gitlens/components/controllers/rovingTabindex.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { OnboardingKeys } from '../../../../../constants.onboarding.js';
import type { GraphDisplayMode, GraphSidebarPanel } from '../../../../plus/graph/protocol.js';
import { filterAgentSessionsForFamily } from '../../../shared/agentUtils.js';
import { emitTelemetrySentEvent } from '../../../shared/telemetry.js';
import { graphStateContext } from '../context.js';
import { getEffectiveDisplayMode, isRepositoryHealthAvailable } from '../utils/displayMode.utils.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import { sidebarActionsContext } from './sidebarContext.js';
import type { SidebarRailEntry } from './sidebarPanels.js';
import { visibleSidebarRailEntries } from './sidebarPanels.js';
import type { SidebarActions } from './sidebarState.js';
import '../../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import '../../../shared/components/indicators/new-indicator.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';

interface Icon {
	type: IconTypes;
	icon: string;
	tooltip: string;
	/** Shows a "new" dot on the rail icon until the panel is first opened. */
	onboardingKey?: OnboardingKeys;
}
/** Aliased rather than re-listed, so a new panel can't be added to the union without the rail seeing it. */
type IconTypes = GraphSidebarPanel;
const icons: Icon[] = [
	{ type: 'overview', icon: 'home', tooltip: l10n.t('Overview') },
	{ type: 'agents', icon: 'robot', tooltip: l10n.t('Agents'), onboardingKey: 'graph:sidebar:agents:callout' },
	{
		type: 'pullRequests',
		icon: 'git-pull-request',
		tooltip: l10n.t('Pull Requests'),
		onboardingKey: 'graph:sidebar:pullRequests:callout',
	},
	{ type: 'worktrees', icon: 'gl-worktrees-view', tooltip: l10n.t('Worktrees') },
	{ type: 'branches', icon: 'gl-branches-view', tooltip: l10n.t('Branches') },
	{ type: 'remotes', icon: 'gl-remotes-view', tooltip: l10n.t('Remotes') },
	{ type: 'stashes', icon: 'gl-stashes-view', tooltip: l10n.t('Stashes') },
	{ type: 'tags', icon: 'gl-tags-view', tooltip: l10n.t('Tags') },
];

// Bottom-rail display-mode toggles — each button stays on the same icon; the checked state on
// `<gl-button>` (driven by `aria-checked`) telegraphs "this mode is active" without the icon
// flipping. Tooltip flips per state so screen-reader users get the action verb.
interface DisplayModeToggle {
	mode: Exclude<GraphDisplayMode, 'graph'>;
	icon: string;
	activeTooltip: string;
	inactiveTooltip: string;
	/** When set, the toggle carries a "new" dot until the user first interacts with it. */
	onboardingKey?: OnboardingKeys;
}

const displayModeToggleByMode: Record<Exclude<GraphDisplayMode, 'graph'>, DisplayModeToggle> = {
	kanban: {
		mode: 'kanban',
		icon: 'gl-kanban-view',
		activeTooltip: l10n.t('Show Commit Graph'),
		inactiveTooltip: l10n.t('Show Agent Kanban'),
		onboardingKey: 'graph:kanban:buttonCallout',
	},
	visualizations: {
		mode: 'visualizations',
		icon: 'pulse',
		activeTooltip: l10n.t('Show Commit Graph'),
		inactiveTooltip: l10n.t('Show Visualizations'),
		onboardingKey: 'graph:visualizations:buttonCallout',
	},
	health: {
		mode: 'health',
		icon: 'heart',
		activeTooltip: l10n.t('Show Commit Graph'),
		inactiveTooltip: l10n.t('Show Repository Health'),
		onboardingKey: 'graph:visualizations:health:callout',
	},
};

export interface GraphSidebarToggleEventDetail {
	panel: GraphSidebarPanel;
}

export interface GraphSidebarDisplayModeChangeEventDetail {
	mode: GraphDisplayMode;
}

@customElement('gl-graph-sidebar')
export class GlGraphSideBar extends SignalWatcher(LitElement) {
	static override styles = css`
		/* Keyboard focus ring matching the bottom-rail gl-buttons, which outline a 26px icon-cell host
   that carries a border-radius (an outline only rounds if its own element does). The raw .item
   buttons are full rail width with a count stacked below, so outlining the button box clips at
   the left edge, stays square, and would enclose the count. Instead outline the .icon wrapper:
   padding grows it into a 2.6rem rounded cell and an equal negative margin cancels the layout
   shift, so the icon doesn't move but the outline (offset 2px) rounds and sits exactly like the
   gl-button ring. pointer-events stay on the button, not this decorative cell. */
		.item .icon {
			display: inline-flex;
			padding: 0.5rem;
			margin: -0.5rem;
			pointer-events: none;
			border-radius: var(--gl-radius-sm);
		}

		.item:focus-visible {
			outline: none;
		}

		.item:focus-visible .icon {
			${focusOutlineButton}
			outline-offset: -1px;
		}

		/* Toolbar hover fill, like the rail's gl-button siblings: color alone is no cue where
   descriptionForeground equals foreground (e.g. Light Modern) */
		.item:hover .icon {
			background-color: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		.item:not(:focus-visible):hover .icon {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.sidebar {
			position: relative;

			/* Workspace-level pinned chrome — must stay below the feature gate's cover tier so the
   rail can't paint over (or take clicks through) the Pro gate's scrim */
			z-index: var(--gl-z-sticky);
			box-sizing: border-box;
			display: flex;
			flex-direction: column;
			gap: 1.4rem;
			align-items: center;
			width: 2.6rem;
			height: 100%;
			padding: 0.5rem 0;
			font-size: 9px;
			font-weight: var(--gl-font-weight-semibold);
			color: var(--vscode-descriptionForeground);
			background-color: var(--gl-color-surface-aside);
			border-color: var(--gl-color-border-aside, transparent);
			border-right: var(--gl-border-width) solid transparent;
		}

		gl-tooltip {
			width: 100%;
		}

		/* The gl-new-indicator wrapper is the rail's flex item — gl-tooltip's host is display: contents,
 so the button used to be. It therefore carries the full-width sizing the button expects, plus the
 group gap, which a margin on the button inside the wrapper's grid would no longer produce. */
		.item-indicator {
			width: 100%;
		}

		/* Doubles the gap after the last group-1 icon (Pull Requests) so the rail reads as two groups:
 Overview/Agents/Pull Requests, then the view icons. 1.4rem here + the parent's 1.4rem flex gap
 = 2.8rem. */
		.item-indicator.group-end {
			margin-bottom: 1.4rem;
		}

		.item {
			position: relative;
			display: flex;
			flex-direction: column;
			align-items: center;
			width: 100%;
			padding: 0;
			font: inherit;
			color: var(--vscode-descriptionForeground);
			text-decoration: none;
			cursor: pointer;
			background: none;
			border: none;
		}

		.item:hover {
			color: var(--vscode-foreground);
			text-decoration: none;
		}

		.item.active {
			color: var(--vscode-foreground);
		}

		.item.overview {
			padding: var(--gl-space-6) 0;
		}

		.indicator {
			position: absolute;
			top: 0;
			left: 0;
			width: 1px;
			height: var(--indicator-height, 0);
			pointer-events: none;
			background-color: var(--color-view-foreground);
			border-radius: 1px;
			transform: translateY(var(--indicator-top, 0));
			transition:
				transform var(--gl-duration-slow) var(--gl-ease-in-out),
				height var(--gl-duration-fast) var(--gl-ease-in-out);
		}

		.indicator.no-transition {
			transition: none;
		}

		@media (prefers-reduced-motion: reduce) {
			.indicator {
				transition: none;
			}
		}

		.count {
			margin-top: var(--gl-space-4);
			color: var(--vscode-descriptionForeground);
		}

		.count.error {
			color: var(--gl-color-feedback-danger-quiet-fg);
			opacity: 0.6;
		}

		.spacer {
			flex: 1 1 auto;
		}

		/* Visualization toggle — uses <gl-button> for the checked/unchecked styling. Sits at the
 bottom of the rail; the parent's 1.4rem flex gap is enough to read it as its own group. */
		.display-mode-toggle {
			margin: 0 auto;
		}

		/* Must target the button itself: gl-button's own :host([appearance='toolbar']) declaration of
 --button-foreground beats a value merely inherited from the gl-new-indicator wrapper. */
		.display-mode-toggle gl-button {
			position: relative;
			--button-foreground: var(--vscode-descriptionForeground);
		}

		.display-mode-toggle:hover gl-button {
			--button-foreground: var(--gl-color-action-quiet-fg);
		}

		.display-mode-toggle .health-count {
			position: absolute;
			top: -0.2rem;
			right: -0.4rem;
			min-width: 1.4rem;
			height: 1.4rem;
			padding: 0 0.3rem;
			font-size: var(--gl-font-micro);
			font-weight: var(--gl-font-weight-semibold);
			line-height: 1.4rem;
			color: var(--vscode-activityBarBadge-foreground);
			text-align: center;
			pointer-events: none;
			background: var(--vscode-activityBarBadge-background);
			border-radius: var(--gl-radius-circle);
		}

		.display-mode-toggle .health-dot {
			position: absolute;
			top: 0.1rem;
			right: 0.1rem;
			width: 0.6rem;
			height: 0.6rem;
			pointer-events: none;
			background: var(--vscode-activityBarBadge-background);
			border-radius: var(--gl-radius-circle);
		}

		/* Rich tooltip content for the evidence-dot path — the plain tooltip strings need no styling
   of their own, only the appended "suggested" hint line. */
		.toggle-tooltip__hint {
			display: flex;
			gap: var(--gl-space-4);
			align-items: center;
			margin-top: var(--gl-space-2);
			color: var(--vscode-descriptionForeground);
		}

		.toggle-tooltip__hint code-icon {
			color: var(--gl-color-feedback-info-quiet-fg);
		}

		/* Tighten the spacing between consecutive display-mode toggles so they read as one
 bottom-rail group (e.g., kanban + visualizations) rather than two unrelated buttons.
 Parent .sidebar has flex gap 1.4rem; -1rem margin-top brings the effective gap to 0.4rem.
 The first toggle keeps the parent's 1.4rem separation from the spacer above. */
		.display-mode-toggle + .display-mode-toggle {
			margin-top: -1rem;
		}

		/* Keyboard-shortcuts action — shares the rail affordance with the display-mode toggles but
 opens a dialog rather than switching modes, so it carries no checked/active state. It lives in
 the always-visible bottom group (not a foldable icon), so compaction reserves space for it via
 the measured bottom block and folds nav icons into the … menu instead. */
		.rail-action {
			margin: 0 auto;
			--button-foreground: var(--vscode-descriptionForeground);
		}

		.rail-action:hover {
			--button-foreground: var(--gl-color-action-quiet-fg);
		}

		/* Sit the action tight against the display-mode toggles above it (same -1rem pull the
 toggles use between themselves) so the bottom of the rail reads as one group. */
		.display-mode-toggle + .rail-action {
			margin-top: -1rem;
		}

		/* Responsive compaction (driven by recompute): hide counts and tighten spacing together. Scoped
 to rail items so the counts shown inside the … overflow menu (.overflow-menu-item) stay visible. */
		:host([compact]) .item .count {
			display: none;
		}

		:host([compact]) .sidebar {
			gap: var(--gl-space-8);
		}

		:host([compact]) .item-indicator.group-end {
			margin-bottom: var(--gl-space-6);
		}

		:host([compact]) .item.overview {
			padding: 0.3rem 0;
		}

		/* … overflow popover (last compaction step): trailing icons fold into a menu. */
		.overflow-popover {
			--gl-popover-anchor-width: 100%;
		}

		.overflow-menu {
			display: flex;
			flex-direction: column;
			min-width: 14rem;
			font-size: var(--vscode-font-size);
			font-weight: var(--gl-font-weight-regular);
		}

		/* A full-width menu row, so the default corner overhang would push the dot into the padding. */
		.overflow-menu-indicator {
			--gl-new-indicator-overhang: 0%;
		}

		.overflow-menu-item {
			display: flex;
			flex-direction: row;
			gap: var(--gl-space-8);
			align-items: center;
			padding: var(--gl-space-4) var(--gl-space-8);
			font: inherit;
			color: var(--vscode-foreground);
			text-align: start;
			white-space: nowrap;
			cursor: pointer;
			background: none;
			border: none;
			border-radius: var(--gl-radius-sm);
		}

		.overflow-menu-item:hover,
		.overflow-menu-item:focus-visible {
			outline: none;
			background: var(--vscode-list-hoverBackground);
		}

		.overflow-menu-item-label {
			flex: 1 1 auto;
		}

		.overflow-menu-item .count {
			margin: 0;
			color: var(--vscode-descriptionForeground);
		}
	`;

	private get railEntries(): readonly SidebarRailEntry[] {
		const repo = this._state.repositories?.find(item => item.id === this._state.selectedRepository);
		return visibleSidebarRailEntries(repo?.virtual ?? false, isRepositoryHealthAvailable(this._state.config));
	}

	/** The selected repo's family path (`commonPath ?? path`), for scoping the agents badge count
	 *  to the same repo family the sidebar panel shows. `undefined` when no repo is resolved. */
	private get family(): string | undefined {
		const repo = this._state.repositories?.find(item => item.id === this._state.selectedRepository);
		return repo?.commonPath ?? repo?.path;
	}

	/** Panels included for the current repo kind, in canonical rail order — see `sidebarPanels.ts`.
	 *  `pullRequests` is listed for virtual repos too — its data comes from the integration API, not
	 *  from local git, so it works wherever a remote's integration is connected. */
	get include(): readonly IconTypes[] {
		return this.railEntries
			.filter((e): e is Extract<SidebarRailEntry, { kind: 'panel' }> => e.kind === 'panel')
			.map(e => e.panel);
	}

	/** The icons actually rendered, in rail order, after applying `include`. */
	private get visibleIcons(): Icon[] {
		const included = new Set(this.include);
		return icons.filter(i => included.has(i.type));
	}

	/** Display-mode toggles in rail order. */
	private get visibleDisplayModeToggles(): readonly DisplayModeToggle[] {
		return this.railEntries
			.filter((e): e is Extract<SidebarRailEntry, { kind: 'displayMode' }> => e.kind === 'displayMode')
			.map(e => displayModeToggleByMode[e.mode]);
	}

	@property({ type: String, attribute: 'active-panel' })
	activePanel: GraphSidebarPanel | undefined;

	@property({ type: Boolean, attribute: 'sidebar-visible' })
	sidebarVisible = false;

	@consume({ context: sidebarActionsContext, subscribe: true })
	private _actions!: SidebarActions;

	@consume({ context: graphStateContext, subscribe: false })
	private readonly _state!: typeof graphStateContext.__context__;

	private _suppressTransition = true;

	@query('.sidebar') private sidebarEl?: HTMLElement;

	/** The whole rail is ONE vertical roving toolbar: nav icons, the … overflow toggle, the
	 *  bottom display-mode toggles and the shortcuts button share a single Tab stop, with
	 *  ArrowUp/Down (+ Home/End) roving between them. Each focusable carries a stable
	 *  `data-roving-key` so the active stop is restored across the rail's frequent re-renders
	 *  (fold/compact recompute). */
	private readonly roving = new RovingTabindexController(this, {
		getItems: () => this.getRovingItems(),
		orientation: 'vertical',
		// Rest the tab stop on the ACTIVE panel's icon (Overview by default), not the last-focused control.
		getDefaultKey: () => (this.activePanel != null ? `icon:${this.activePanel}` : 'icon:overview'),
	});

	/** When set, icons from this index onward are folded into the … overflow popover. */
	@state() private overflowFromIndex: number | undefined;

	private readonly resizeObserver = new ResizeObserver(() => this.scheduleRecompute());
	private rafId: number | undefined;
	private recomputing = false;
	private pendingRecompute = false;
	private lastIconCount = -1;
	// Geometry of the compact layout, captured while all icons are shown and the rail overflows (so the
	// flex spacer is collapsed and the positions are intrinsic). The fold count is then a pure function
	// of the available height — the same height always yields the same fold, so a resize tracks smoothly
	// instead of probing-and-reverting (the source of the jitter / disappearing … button).
	private iconBottoms: number[] = [];
	private compactContentHeight = 0;
	private compactBottomBlock = 0;
	private toggleReserve = 0;

	override render(): unknown {
		const displayMode = getEffectiveDisplayMode(
			this._state.displayMode,
			isRepositoryHealthAvailable(this._state.config),
		);
		const isGraphMode = displayMode === 'graph';
		const visible = this.visibleIcons;
		const overflowAt = this.overflowFromIndex;
		return html`<section
			class="sidebar"
			role="toolbar"
			aria-orientation="vertical"
			aria-label=${l10n.t('Graph side bar')}
			@keydown=${this.roving.onKeydown}
			@focusin=${this.roving.onFocusin}
		>
			${
				isGraphMode && this.sidebarVisible && this.activePanel != null
					? html`<div
							class=${classMap({
								indicator: true,
								'no-transition': this._suppressTransition,
							})}
						></div>`
					: nothing
			}
			${repeat(
				overflowAt == null ? visible : visible.slice(0, overflowAt),
				i => i.type,
				i => this.renderIcon(i, isGraphMode),
			)}
			${overflowAt == null ? nothing : this.renderOverflow(visible.slice(overflowAt), isGraphMode)}
			<div class="spacer"></div>
			${repeat(
				this.visibleDisplayModeToggles,
				t => t.mode,
				t => this.renderDisplayModeToggle(t, displayMode),
			)}
			${this.renderShortcutsButton()}
		</section>`;
	}

	/** The rail's focusable controls in top-to-bottom (DOM) order, VISIBLE only (folded icons live
	 *  in the closed overflow popover and are excluded). The `data-roving-key` element is the focus
	 *  target: the raw `<button>` for nav icons / the … toggle, and the delegatesFocus `<gl-button>`
	 *  host for the display-mode toggles + shortcuts (its host tabindex drives roving). */
	private getRovingItems(): { key: string; element: HTMLElement }[] {
		const root = this.sidebarEl ?? this.renderRoot;
		return [...root.querySelectorAll<HTMLElement>('[data-roving-key]')]
			.filter(el => el.offsetParent != null)
			.map(el => ({ key: el.dataset.rovingKey!, element: el }));
	}

	/** Focus the rail's resting tab stop (the active panel's icon) — the app returns focus here after
	 *  Esc closes the overlay panel, which goes inert and would otherwise drop focus to the body. */
	override focus(): void {
		this.roving.focusActive();
	}

	private renderShortcutsButton(): unknown {
		return html`<gl-button
			class="rail-action"
			appearance="toolbar"
			data-roving-key="shortcuts"
			aria-label=${l10n.t('Keyboard Shortcuts')}
			tooltip=${l10n.t('Keyboard Shortcuts')}
			tooltipPlacement="right"
			@click=${this.handleShowShortcuts}
		>
			<code-icon icon="keyboard"></code-icon>
		</gl-button>`;
	}

	private handleShowShortcuts(): void {
		this.dispatchEvent(new CustomEvent('gl-graph-sidebar-show-shortcuts', { bubbles: true, composed: true }));
	}

	private renderDisplayModeToggle(toggle: DisplayModeToggle, current: GraphDisplayMode) {
		const isActive = current === toggle.mode;
		const tooltip = isActive ? toggle.activeTooltip : toggle.inactiveTooltip;

		const banner = toggle.mode === 'health' ? this._state.gitHealthBanner : undefined;
		const suggestedCount = banner?.suggestedCount ?? 0;
		const showHint = this._state.config?.gitHealthAvailable === true && suggestedCount > 0;
		const safeCount = toggle.mode === 'health' ? this.getCleanupSafeCount() : 0;
		const showEvidenceDot = safeCount === 0 && showHint && banner?.indicator === true;

		if (!showHint && safeCount === 0) {
			return html`<gl-new-indicator class="display-mode-toggle" key=${ifDefined(toggle.onboardingKey)}>
				${this.renderDisplayModeButton(toggle, isActive, tooltip, tooltip, undefined, false)}
			</gl-new-indicator>`;
		}

		const ariaLabel =
			safeCount > 0
				? formatPlural(
						l10n.t(
							'{count, plural, one{{label} — {count} branch or worktree safe to delete} other{{label} — {count} branches or worktrees safe to delete}}',
						),
						{ count: safeCount, label: tooltip },
					)
				: tooltip;

		return html`<gl-new-indicator
			class="display-mode-toggle"
			key=${ifDefined(showEvidenceDot || safeCount > 0 ? undefined : toggle.onboardingKey)}
		>
			<gl-tooltip placement="right">
				${this.renderDisplayModeButton(
					toggle,
					isActive,
					ariaLabel,
					undefined,
					safeCount > 0 ? safeCount : undefined,
					showEvidenceDot,
				)}
				<div slot="content" class="toggle-tooltip">
					${tooltip}
					${
						showHint
							? html`<span class="toggle-tooltip__hint">
									<code-icon icon="heart"></code-icon>
									${formatPlural(
										l10n.t(
											'{0, plural, one{{0} optimization suggested} other{{0} optimizations suggested}}',
										),
										[suggestedCount],
									)}
								</span>`
							: nothing
					}
					${
						safeCount > 0
							? html`<span class="toggle-tooltip__hint">
									<code-icon icon="git-branch"></code-icon>
									${formatPlural(
										l10n.t(
											'{count, plural, one{{count} branch or worktree safe to delete} other{{count} branches or worktrees safe to delete}}',
										),
										{ count: safeCount },
									)}
								</span>`
							: nothing
					}
				</div>
			</gl-tooltip>
		</gl-new-indicator>`;
	}

	private getCleanupSafeCount(): number {
		if (this._state.config?.branchCleanupAvailable !== true) return 0;

		const cleanup = this._state.branchCleanupSummary;
		if (cleanup == null || cleanup.repoPath !== getSelectedRepoPath(this._state)) return 0;

		return cleanup.summary?.safe ?? 0;
	}

	// KEEP: no `visibleTooltip` when the caller wraps this in a `<gl-tooltip>`, or gl-button renders a second one
	private renderDisplayModeButton(
		toggle: DisplayModeToggle,
		isActive: boolean,
		ariaLabel: string,
		visibleTooltip: string | undefined,
		count: number | undefined,
		showHealthDot: boolean,
	) {
		return html`<gl-button
			appearance="toolbar"
			role="switch"
			data-roving-key="displayMode:${toggle.mode}"
			aria-checked=${isActive ? 'true' : 'false'}
			aria-label=${ariaLabel}
			tooltip=${ifDefined(visibleTooltip)}
			tooltipPlacement=${ifDefined(visibleTooltip != null ? 'right' : undefined)}
			@click=${() => this.handleDisplayModeToggle(toggle)}
		>
			<code-icon icon=${toggle.icon}></code-icon>
			${
				count != null
					? html`<span class="health-count" aria-hidden="true">${count > 99 ? '99+' : String(count)}</span>`
					: showHealthDot
						? html`<span class="health-dot" aria-hidden="true"></span>`
						: nothing
			}
		</gl-button>`;
	}

	getDisplayModeToggle(mode: Exclude<GraphDisplayMode, 'graph'>): HTMLElement | undefined {
		return this.renderRoot.querySelector<HTMLElement>(`[data-roving-key="displayMode:${mode}"]`) ?? undefined;
	}

	private handleDisplayModeToggle(toggle: DisplayModeToggle): void {
		const current = this._state.displayMode ?? 'graph';
		// Toggling the active mode returns to the graph; otherwise switch to this toggle's mode.
		// Each bottom-rail button is independent — clicking kanban while console is active swaps
		// modes directly without going through 'graph' first.
		const next: GraphDisplayMode = current === toggle.mode ? 'graph' : toggle.mode;

		this.dispatchEvent(
			new CustomEvent<GraphSidebarDisplayModeChangeEventDetail>('gl-graph-sidebar-display-mode-change', {
				detail: { mode: next },
				bubbles: true,
				composed: true,
			}),
		);

		emitTelemetrySentEvent(this, {
			name: 'graph/action/sidebar',
			data: { action: `displayMode:${next}` },
		});
	}

	override connectedCallback(): void {
		super.connectedCallback?.();
		// Observe the host (not the inner .sidebar) so the observer survives DOM moves: connectedCallback
		// re-runs on every reconnect, whereas firstUpdated runs only once. The host's height tracks the
		// rail's available height, which is all we need to trigger a re-measure.
		this.resizeObserver.observe(this);
	}

	override disconnectedCallback(): void {
		this.resizeObserver.disconnect();
		if (this.rafId != null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = undefined;
		}
		super.disconnectedCallback?.();
	}

	override firstUpdated(changedProperties: PropertyValues): void {
		super.firstUpdated(changedProperties);
		this._updateIndicator();
		requestAnimationFrame(() => {
			this._suppressTransition = false;
		});
		this.scheduleRecompute();
		// Codicon/glicon glyph metrics can shift when the icon fonts finish loading after first
		// paint, growing the rail's content height without a resize notification — re-measure then.
		void document.fonts?.ready.then(() => this.scheduleRecompute());
	}

	override updated(changedProperties: PropertyValues): void {
		super.updated(changedProperties);

		// Re-measure when inputs that can affect height change. Skip when our own overflow output
		// is the sole change (would loop); signal-driven count updates arrive with an empty set.
		if (!(changedProperties.size === 1 && changedProperties.has('overflowFromIndex'))) {
			this.scheduleRecompute();
		}

		if (changedProperties.has('activePanel') || changedProperties.has('sidebarVisible')) {
			const prevActive = changedProperties.has('activePanel')
				? (changedProperties.get('activePanel') as GraphSidebarPanel | undefined)
				: this.activePanel;
			const prevVisible = changedProperties.has('sidebarVisible')
				? ((changedProperties.get('sidebarVisible') as boolean | undefined) ?? false)
				: this.sidebarVisible;
			const wasShowing = prevVisible && prevActive != null;
			const isShowing = this.sidebarVisible && this.activePanel != null;
			if (!wasShowing && isShowing) {
				// Indicator was just created — suppress transition for one frame
				const indicator = this.renderRoot.querySelector<HTMLElement>('.indicator');
				if (indicator != null) {
					indicator.classList.add('no-transition');
					this._updateIndicator();
					requestAnimationFrame(() => indicator.classList.remove('no-transition'));
					return;
				}
			}
		}

		this._updateIndicator();
	}

	private _updateIndicator(): void {
		const indicator = this.renderRoot.querySelector<HTMLElement>('.indicator');
		if (indicator == null) return;

		const activeButton = this.renderRoot.querySelector<HTMLElement>('.item.active');
		if (activeButton == null) return;

		const sidebar = this.renderRoot.querySelector<HTMLElement>('.sidebar');
		if (sidebar == null) return;

		const sidebarRect = sidebar.getBoundingClientRect();
		const targetRect = activeButton.getBoundingClientRect();

		indicator.style.setProperty('--indicator-top', `${targetRect.top - sidebarRect.top}px`);
		indicator.style.setProperty('--indicator-height', `${targetRect.height}px`);
	}

	private scheduleRecompute(): void {
		if (this.rafId != null) return;

		this.rafId = requestAnimationFrame(() => {
			this.rafId = undefined;
			void this.recompute();
		});
	}

	private async recompute(): Promise<void> {
		if (!this.isConnected) return;

		const el = this.sidebarEl;
		if (el == null) return;
		if (this.recomputing) {
			this.pendingRecompute = true;
			return;
		}

		this.recomputing = true;
		try {
			const count = this.visibleIcons.length;
			// Icon set changed (virtual vs. normal repo): cached heights are stale, and any current
			// fold was computed for the old set — reset to re-derive cleanly (rare; repo switch only).
			if (count !== this.lastIconCount) {
				this.lastIconCount = count;
				this.iconBottoms = [];
				this.compactContentHeight = 0;
				if (this.overflowFromIndex !== undefined) {
					this.overflowFromIndex = undefined;
					await this.updateComplete;
				}
			}
			await this.adjust(el, count);
		} finally {
			this.recomputing = false;
			if (this.pendingRecompute) {
				this.pendingRecompute = false;
				this.scheduleRecompute();
			}
		}

		// Self-heal: if we read the available height mid-layout and wrongly concluded everything fits
		// (still showing all icons while overflowing), re-run next frame. Folded states are computed
		// deterministically from cached geometry, so this can't loop once the layout settles.
		if (this.overflowFromIndex == null && el.scrollHeight > el.clientHeight + 1) {
			this.scheduleRecompute();
		}
	}

	// Brings the rail to fit its available height. The fold count is computed deterministically from
	// cached geometry rather than discovered by probing, so a given height always resolves to the same
	// state — a resize tracks smoothly with no jitter. The compact level (counts hidden + tight gaps)
	// is a host attribute → CSS only, no Lit render → toggled synchronously to measure each level
	// without ever flashing. Only the fold count drives a render, and only when it actually changes.
	private async adjust(el: HTMLElement, count: number): Promise<void> {
		const avail = el.clientHeight;

		// If currently folded, recompute the fold deterministically from cached geometry. If it no
		// longer needs to fold, unfold to all icons and fall through to re-pick the compact/full level.
		if (this.overflowFromIndex != null) {
			if (!this.hasAttribute('compact')) {
				this.setAttribute('compact', '');
			}

			const folded = this.computeFold(avail, count);
			if (folded != null) {
				if (this.overflowFromIndex !== folded) {
					this.overflowFromIndex = folded;
					await this.updateComplete;
				}
				return;
			}

			this.overflowFromIndex = undefined;
			await this.updateComplete;
		}

		// Every icon is shown — pick the level with CSS-only toggles (no render, so no flash): full if
		// it fits, else compact; if compact still overflows, capture its geometry and fold.
		this.removeAttribute('compact');
		void el.offsetHeight;
		if (el.scrollHeight <= avail + 1) return; // full layout fits

		this.setAttribute('compact', '');
		void el.offsetHeight;
		if (el.scrollHeight <= avail + 1) return; // compact fits every icon

		const items = [...this.renderRoot.querySelectorAll<HTMLElement>('button.item:not(.overflow-toggle)')];
		if (items.length >= count) {
			// Positions are intrinsic (spacer collapsed while overflowing): icon bottoms, the block below
			// the icons (… button gap + bottom toggles + padding), and the … button's own slot (≈ the
			// trailing icon pitch, same icon size + tight gap).
			this.iconBottoms = items.map(b => b.offsetTop + b.offsetHeight);
			this.compactContentHeight = el.scrollHeight;
			this.compactBottomBlock = el.scrollHeight - this.iconBottoms[count - 1];
			this.toggleReserve =
				count >= 2 ? this.iconBottoms[count - 1] - this.iconBottoms[count - 2] : items[count - 1].offsetHeight;
		}

		const target = this.computeFold(avail, count);
		if (target != null && this.overflowFromIndex !== target) {
			this.overflowFromIndex = target;
			await this.updateComplete;
		}
	}

	// Deterministic fold count for the given available height, from the cached compact geometry.
	// `undefined` = every icon fits (no overflow). Pure function of `avail` → no oscillation.
	private computeFold(avail: number, count: number): number | undefined {
		if (this.iconBottoms.length < count) return this.overflowFromIndex; // no geometry yet — hold
		if (avail >= this.compactContentHeight) return undefined; // every icon fits at compact

		// Largest K where K icons + the … button + the block below them all fit.
		let k = 0;
		for (let i = 0; i < count; i++) {
			if (this.iconBottoms[i] + this.toggleReserve + this.compactBottomBlock > avail) break;

			k = i + 1;
		}
		// Fold ≥2 (the … button replaces what it folds) and keep ≥1 icon on the rail.
		return Math.min(Math.max(k, 1), count - 2);
	}

	private renderIcon(icon: Icon, isGraphMode: boolean) {
		// Gate only the active/pressed indicator on graph mode — no side panel is visibly open in
		// visualization/kanban modes (and `sidebarVisible` is preserved across them). The icon itself
		// stays clickable in every mode: from a visualization a click returns to the graph with this
		// panel open (handled in graph-app's `handleSidebarToggle`).
		const isActive = isGraphMode && this.sidebarVisible && this.activePanel === icon.type;

		// The new-indicator wraps the tooltip rather than the button: the button is the roving-tabindex
		// target and the indicator's positioning context, and putting a wrapper between them would
		// break the rail's measured active-bar geometry.
		return html`<gl-new-indicator
			class=${classMap({ 'item-indicator': true, 'group-end': icon.type === 'pullRequests' })}
			key=${ifDefined(icon.onboardingKey)}
		>
			<gl-tooltip placement="right" content="${icon.tooltip}">
				<button
					class=${classMap({
						item: true,
						active: isActive,
						overview: icon.type === 'overview',
					})}
					data-roving-key="icon:${icon.type}"
					@click=${() => this.handleIconClick(icon)}
					aria-pressed=${isActive}
				>
					<span class="icon"><code-icon icon="${icon.icon}"></code-icon></span>
					${this.renderIconCount(icon)}
				</button>
			</gl-tooltip>
		</gl-new-indicator>`;
	}

	private renderIconCount(icon: Icon) {
		if (icon.type === 'overview') return nothing;
		// Agents flow through reactive state, not the host counts IPC — read directly so the
		// badge updates without paying the round-trip and skips the loading/error states. Follows the
		// same past-sessions filter as the panel so the badge matches what's shown.
		if (icon.type === 'agents') {
			const familyWorktreePaths =
				this._state.worktreePaths != null ? new Set(this._state.worktreePaths) : undefined;
			const sessions = filterAgentSessionsForFamily(this._state.agentSessions, this.family, familyWorktreePaths);
			const showPast = this._state.sidebar?.showPastAgentSessions ?? false;
			const count = showPast ? sessions.length : sessions.filter(s => s.phase !== 'ended').length;
			return renderCount(count || undefined);
		}
		// Pull requests are network-backed, so they're deliberately absent from the counts IPC — badging
		// them there would put an API round-trip on every graph open. Read the panel's own resource
		// instead: no badge until it's been opened once, then an accurate count (including a real 0).
		if (icon.type === 'pullRequests') {
			const data = this._actions?.state.panels.pullRequests.value.get();
			// A panel that never got to ask (nothing connected) has no count — a `0` badge would assert the
			// repo has no open pull requests, which is the same thing the panel's empty state exists to avoid.
			return renderCount(
				data?.panel === 'pullRequests' && data.emptyState == null ? data.items.length : undefined,
			);
		}

		if (this._actions?.state.countsLoading.get()) {
			return html`<span class="count"><code-icon icon="loading" modifier="spin" size="9"></code-icon> </span>`;
		}
		if (this._actions?.state.countsError.get()) {
			return html`<span class="count error"><code-icon icon="warning" size="9"></code-icon></span>`;
		}
		return renderCount(this._actions?.state.counts.get()?.[icon.type]);
	}

	private renderOverflow(overflowIcons: Icon[], isGraphMode: boolean) {
		if (overflowIcons.length === 0) return nothing;

		// Surface the active state on the … toggle when the active panel is folded away, so the
		// rail indicator (which targets `.item.active`) lands on the toggle instead of going stale.
		const containsActive =
			isGraphMode && this.sidebarVisible && overflowIcons.some(i => i.type === this.activePanel);
		return html`<gl-popover
			class="overflow-popover"
			appearance="menu"
			trigger="click focus"
			placement="right-start"
			interactive
			label=${l10n.t('More')}
			.distance=${4}
			.arrow=${false}
		>
			<button
				slot="anchor"
				class=${classMap({ item: true, 'overflow-toggle': true, active: containsActive })}
				data-roving-key="overflow"
				aria-label=${l10n.t('More')}
			>
				<span class="icon"><code-icon icon="ellipsis"></code-icon></span>
			</button>
			<div slot="content" class="overflow-menu">
				${repeat(
					overflowIcons,
					i => i.type,
					i => this.renderOverflowItem(i, isGraphMode),
				)}
			</div>
		</gl-popover>`;
	}

	private renderOverflowItem(icon: Icon, isGraphMode: boolean) {
		const isActive = isGraphMode && this.sidebarVisible && this.activePanel === icon.type;
		// Propagation is stopped on the wrapper, not the button, so the indicator's own click-to-dismiss
		// listener still runs.
		return html`<gl-new-indicator
			class="overflow-menu-indicator"
			key=${ifDefined(icon.onboardingKey)}
			@click=${(e: Event) => e.stopPropagation()}
		>
			<button
				class=${classMap({ 'overflow-menu-item': true, active: isActive })}
				aria-pressed=${isActive}
				@click=${() => this.handleOverflowItemClick(icon)}
			>
				<code-icon icon="${icon.icon}"></code-icon>
				<span class="overflow-menu-item-label">${icon.tooltip}</span>
				${this.renderIconCount(icon)}
			</button>
		</gl-new-indicator>`;
	}

	private handleOverflowItemClick(icon: Icon) {
		this.handleIconClick(icon);
		void this.renderRoot.querySelector('gl-popover')?.hide();
	}

	private handleIconClick(icon: Icon) {
		this.dispatchEvent(
			new CustomEvent<GraphSidebarToggleEventDetail>('gl-graph-sidebar-toggle', {
				detail: { panel: icon.type },
				bubbles: true,
				composed: true,
			}),
		);

		emitTelemetrySentEvent(this, {
			name: 'graph/action/sidebar',
			data: { action: icon.type },
		});
	}
}

function renderCount(count: number | undefined) {
	if (count == null) return nothing;

	return html`<span class="count">${count > 999 ? '1K+' : String(count)}</span>`;
}
