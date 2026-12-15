import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing, svg } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { isMac } from '@env/platform.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import { isRtl } from '@gitlens/utils/dom.js';
import { formatChordParts, parseChord } from '@gitlens/utils/keys/chord.js';
import type { OverlayEntry } from '@gitlens/utils/keys/keybinding.js';
import type { KeymapDispatcher } from '@gitlens/utils/keys/keymapDispatcher.js';
import type { GlWebviewCommands } from '../../../../../constants.commands.js';
import { notifyService } from '../../../shared/actions/rpc.js';
import { graphServicesContext, graphStateContext } from '../context.js';
import type { MinimapShownReason } from '../utils/minimap.utils.js';
import { getMinimapShownState } from '../utils/minimap.utils.js';
import { chordSeparator, chordSymbols } from './gl-graph-keyboard-shortcuts.js';
import '../../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-layout-popover': GlGraphLayoutPopover;
	}
}

type DetailsLocation = 'auto' | 'right' | 'bottom';

@customElement('gl-graph-layout-popover')
export class GlGraphLayoutPopover extends SignalWatcher(LitElement) {
	static override shadowRootOptions: ShadowRootInit = {
		...LitElement.shadowRootOptions,
		delegatesFocus: true,
	};

	static override styles = css`
		:host {
			display: inline-flex;
			align-items: stretch;
		}

		/* KEEP: gl-popover caps at 70vw, which wraps the row labels in a ~300px side bar view */
		gl-popover {
			--max-width: 100vw;
		}

		.layout-menu {
			display: flex;
			flex-direction: column;
			width: 24.6rem;
			max-width: 100%;
		}

		.layout-heading {
			display: flex;
			gap: var(--gl-space-8);
			align-items: baseline;
			justify-content: space-between;
			padding: var(--gl-space-6) var(--gl-space-6) var(--gl-space-2);
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
			text-transform: uppercase;
			letter-spacing: 0.05em;
			user-select: none;
		}

		.layout-heading kbd {
			text-transform: none;
			letter-spacing: normal;
		}

		kbd {
			flex: none;
			font: inherit;
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}

		.layout-row,
		.layout-command {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			width: 100%;
			min-height: 2.6rem;
			padding: var(--gl-space-2) var(--gl-space-6);
			font: inherit;
			color: var(--vscode-menu-foreground);
			text-align: start;
			cursor: pointer;
			background: none;
			border: none;
			border-radius: var(--gl-radius-sm);
		}

		.layout-command {
			min-height: 2.4rem;
		}

		.layout-row:hover,
		.layout-command:hover,
		.layout-row:focus-visible,
		.layout-command:focus-visible {
			color: var(--vscode-menu-selectionForeground);
			background-color: color-mix(
				in oklch,
				var(--vscode-menu-selectionBackground) 50%,
				var(--vscode-menu-background)
			);
		}

		.layout-row:focus-visible,
		.layout-command:focus-visible {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: -1px;
		}

		.layout-row__icon {
			flex: none;
		}

		.layout-row__icon--flipped {
			transform: rotate(180deg);
		}

		.layout-row__label {
			display: flex;
			flex: 1 1 auto;
			flex-direction: column;
			min-width: 0;
		}

		.layout-row__reason {
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
		}

		.layout-row:hover .layout-row__reason,
		.layout-row:focus-visible .layout-row__reason,
		.layout-row:hover kbd,
		.layout-row:focus-visible kbd {
			color: inherit;
		}

		.layout-row__switch {
			position: relative;
			flex: none;
			width: 2.6rem;
			height: 1.4rem;
			background-color: color-mix(in srgb, var(--vscode-foreground) 25%, transparent);
			border: var(--gl-border-width) solid var(--gl-color-border-contrast, transparent);
			border-radius: 0.7rem;
		}

		.layout-row__switch::after {
			position: absolute;
			inset-block-start: 50%;
			inset-inline-start: 0.1rem;
			width: 1rem;
			height: 1rem;
			content: '';
			background-color: var(--vscode-button-foreground);
			border-radius: 50%;
			transform: translateY(-50%);
			transition: inset-inline-start var(--gl-duration-fast) var(--gl-ease-out);
		}

		.layout-row[aria-checked='true'] .layout-row__switch {
			background-color: var(--vscode-button-background);
			border-color: var(--gl-color-border-contrast, var(--vscode-button-background));
		}

		.layout-row[aria-checked='true'] .layout-row__switch::after {
			inset-inline-start: calc(100% - 1.1rem);
		}

		.details-placement {
			display: flex;
			gap: var(--gl-space-4);
			padding: var(--gl-space-2) var(--gl-space-4) var(--gl-space-4);
		}

		.details-placement__option {
			display: flex;
			flex: 1 1 0;
			flex-direction: column;
			gap: 0.4rem;
			align-items: center;
			min-width: 0;
			padding: 0.4rem;
			font-family: inherit;
			font-size: 1.05rem;
			color: inherit;
			cursor: pointer;
			background: none;
			border: 0.1rem solid transparent;
			border-radius: 0.5rem;
		}

		.details-placement__option:hover {
			background: var(--gl-color-action-quiet-bg-hover);
		}

		/* KEEP: the high-contrast hover cue yields to the focus ring */
		.details-placement__option:not(:disabled, :focus-visible, [aria-checked='true']):hover {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.details-placement__option:focus-visible {
			outline: 0.1rem solid var(--gl-color-border-focus);
			outline-offset: -0.1rem;
		}

		.details-placement__option[aria-checked='true'] {
			outline: 0.1rem solid var(--vscode-focusBorder);
			outline-offset: -0.1rem;
			border-color: var(--vscode-focusBorder);
		}

		.details-placement__option svg {
			display: block;
			width: 3.6rem;
			height: auto;
		}

		:host(:dir(rtl)) .details-placement__option svg {
			transform: scaleX(-1);
		}

		:host(:dir(rtl)) .details-placement__option text {
			transform: scaleX(-1);
			transform-origin: center;
			transform-box: fill-box;
		}

		.layout-divider {
			height: var(--gl-border-width);
			margin: var(--gl-space-6) 0;
			background-color: var(--vscode-menu-separatorBackground, var(--gl-color-divider-base));
		}

		.layout-note {
			padding: var(--gl-space-2) var(--gl-space-6);
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
		}

		@media (prefers-reduced-motion: reduce) {
			.layout-row__switch::after {
				transition: none;
			}
		}
	`;

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	@consume({ context: graphServicesContext, subscribe: true })
	private _services?: typeof graphServicesContext.__context__;

	@property({ type: Boolean, attribute: 'details-visible' })
	detailsVisible = false;

	@property({ attribute: 'details-effective-location' })
	detailsEffectiveLocation: 'right' | 'bottom' = 'right';

	@property({ attribute: 'details-location' })
	detailsLocation: DetailsLocation = 'auto';

	@property({ attribute: 'details-auto-location' })
	detailsAutoLocation: 'right' | 'bottom' = 'right';

	@property({ type: Boolean, attribute: 'minimap-search-active' })
	minimapSearchActive = false;

	@property({ type: Boolean, attribute: 'minimap-search-dismissed' })
	minimapSearchDismissed = false;

	@property({ attribute: false })
	keymap?: KeymapDispatcher<string>;

	@property({ attribute: false })
	pushOverlay?: (entry: OverlayEntry) => Disposable;

	@query('gl-popover')
	private _popover?: GlPopover;

	@query('.layout-trigger')
	private _anchor?: HTMLElement;

	@query('.layout-menu')
	private _content?: HTMLElement;

	@state()
	private _open = false;

	private _overlay: Disposable | undefined;

	override disconnectedCallback(): void {
		this._overlay?.dispose();
		this._overlay = undefined;
		super.disconnectedCallback?.();
	}

	private get sidebarShown(): boolean {
		const { sidebar } = this.graphState;
		return (sidebar?.visible ?? false) && sidebar?.activePanel != null;
	}

	private get minimapState(): { shown: boolean; reason: MinimapShownReason | undefined } {
		return getMinimapShownState(
			this.graphState.config?.minimapDefaultVisibility ?? 'onSearch',
			this.graphState.minimap?.visible,
			this.minimapSearchActive,
			this.minimapSearchDismissed,
		);
	}

	private readonly onPopoverShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._open = true;
		this._overlay ??= this.pushOverlay?.({
			id: 'graph-layout-popover',
			onClose: () => {
				if (!this._popover?.open) return false;

				void this._popover.hide();
				return true;
			},
		});
	};

	private readonly onPopoverHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._open = false;
		this._overlay?.dispose();
		this._overlay = undefined;
		if (this._content?.matches(':focus-within')) {
			this._anchor?.focus();
		}
	};

	private readonly onAnchorClick = (e: MouseEvent): void => {
		if (e.detail !== 0) return;

		requestAnimationFrame(() => {
			if (this._popover?.open) {
				this.getRows([])[0]?.focus();
			}
		});
	};

	private readonly onAnchorKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'ArrowDown' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

		e.preventDefault();
		e.stopPropagation();
		void this._popover?.show('click').then(() => requestAnimationFrame(() => this.getRows([])[0]?.focus()));
	};

	private readonly onContentKeydown = (e: KeyboardEvent): void => {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

		const path = e.composedPath();
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			e.preventDefault();
			e.stopPropagation();

			const thumbnails = this.getThumbnails();
			const current = thumbnails.findIndex(el => path.includes(el));
			if (current < 0) return;

			const count = thumbnails.length;
			const step = (e.key === 'ArrowRight' ? 1 : -1) * (isRtl(this) ? -1 : 1);
			thumbnails[(current + step + count) % count].focus();
			return;
		}

		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;

		const rows = this.getRows(path);
		if (rows.length === 0) return;

		const current = rows.findIndex(el => path.includes(el));
		let next: number;
		if (e.key === 'Home') {
			next = 0;
		} else if (e.key === 'End') {
			next = rows.length - 1;
		} else if (e.key === 'ArrowDown') {
			next = current < 0 ? 0 : (current + 1) % rows.length;
		} else {
			next = current <= 0 ? rows.length - 1 : current - 1;
		}

		e.preventDefault();
		e.stopPropagation();
		rows[next].focus();
	};

	private getThumbnails(): HTMLElement[] {
		return [...(this._content?.querySelectorAll<HTMLElement>('.details-placement__option') ?? [])];
	}

	private getRows(path: readonly EventTarget[]): HTMLElement[] {
		const content = this._content;
		if (content == null) return [];

		const rows: HTMLElement[] = [];
		let thumbnailsAdded = false;
		for (const el of content.querySelectorAll<HTMLElement>(
			'.layout-row, .details-placement__option, .layout-command',
		)) {
			if (!el.classList.contains('details-placement__option')) {
				rows.push(el);
				continue;
			}
			if (thumbnailsAdded) continue;

			thumbnailsAdded = true;
			const thumbnails = this.getThumbnails();
			rows.push(
				thumbnails.find(t => path.includes(t)) ??
					thumbnails.find(t => t.getAttribute('aria-checked') === 'true') ??
					thumbnails[0],
			);
		}
		return rows;
	}

	private emit(name: string, detail?: unknown): void {
		this.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true, composed: true }));
	}

	private onToggleSidebar(): void {
		this.emit('toggle-sidebar');
		this.hideAfterClick();
	}

	private onToggleMinimap(): void {
		this.emit('toggle-minimap');
	}

	private onToggleDetails(): void {
		this.emit('toggle-details', { altKey: false });
	}

	private onSelectDetailsLocation(location: DetailsLocation): void {
		this.emit('select-details-location', { location: location });
	}

	// KEEP: gl-popover pins itself on the same click; hiding synchronously is undone when the click reaches it
	private hideAfterClick(): void {
		setTimeout(() => void this._popover?.hide(), 0);
	}

	private runCommand(command: GlWebviewCommands): void {
		this.hideAfterClick();

		const services = this._services;
		if (services == null) return;

		notifyService(services.commands, `commands/${command}`, svc => svc.executeScoped(command));
	}

	private getShortcut(id: string): string | undefined {
		if ((this.graphState.displayMode ?? 'graph') !== 'graph') return undefined;

		const row = this.keymap?.sheetEntries().find(r => r.ids?.[0] === id);
		const entry = row?.keys.find(key => !/^(raw|mod|text|sep):/.test(key));
		if (entry == null) return undefined;

		try {
			return formatChordParts(parseChord(entry, isMac), chordSymbols)
				.map(part => part.text)
				.join(chordSeparator);
		} catch {
			return undefined;
		}
	}

	private get stateDescription(): string {
		const { config } = this.graphState;
		const phrases: string[] = [];
		if (config?.sidebar) {
			phrases.push(this.sidebarShown ? l10n.t('Side Bar shown') : l10n.t('Side Bar hidden'));
		}
		if (config?.minimap ?? true) {
			const { shown, reason } = this.minimapState;
			phrases.push(
				shown
					? l10n.t('Minimap shown')
					: reason === 'showsWhileSearching'
						? l10n.t('Minimap on search')
						: l10n.t('Minimap hidden'),
			);
		}
		phrases.push(
			!this.detailsVisible
				? l10n.t('Details hidden')
				: this.detailsEffectiveLocation === 'bottom'
					? l10n.t('Details at the bottom')
					: isRtl(this)
						? l10n.t('Details on the left')
						: l10n.t('Details on the right'),
		);

		return new Intl.ListFormat(document.documentElement.lang || undefined, {
			style: 'short',
			type: 'unit',
		}).format(phrases);
	}

	override render(): unknown {
		return html`<gl-popover
			appearance="menu"
			placement="bottom-end"
			trigger="hover click"
			auto-size-vertical
			?arrow=${false}
			.distance=${0}
			@gl-popover-show=${this.onPopoverShow}
			@gl-popover-hide=${this.onPopoverHide}
		>
			<gl-button
				slot="anchor"
				class="layout-trigger"
				appearance="toolbar"
				aria-label=${l10n.t('Layout')}
				aria-haspopup="menu"
				aria-expanded=${this._open ? 'true' : 'false'}
				aria-description=${this.stateDescription}
				@click=${this.onAnchorClick}
				@keydown=${this.onAnchorKeydown}
			>
				<code-icon icon="layout"></code-icon>
			</gl-button>
			<div
				slot="content"
				class="layout-menu"
				role="menu"
				aria-label=${l10n.t('Layout')}
				@keydown=${this.onContentKeydown}
			>
				${this.renderMenu()}
			</div>
		</gl-popover>`;
	}

	private renderMenu(): unknown {
		const { config } = this.graphState;
		const minimap = this.minimapState;
		const detailsBottom = this.detailsEffectiveLocation === 'bottom';
		const dockShortcut = this.getShortcut('panels.dockDetails');

		return html`<div class="layout-heading" aria-hidden="true">${l10n.t('Show')}</div>
			<div role="group" aria-label=${l10n.t('Show')}>
				${
					config?.sidebar
						? this.renderToggleRow({
								id: 'sidebar',
								icon: this.sidebarShown ? 'layout-sidebar-left' : 'layout-sidebar-left-off',
								label: l10n.t('Side Bar'),
								checked: this.sidebarShown,
								shortcut: this.getShortcut('panels.toggleSidebar'),
								onActivate: () => this.onToggleSidebar(),
							})
						: nothing
				}
				${
					(config?.minimap ?? true)
						? this.renderToggleRow({
								id: 'minimap',
								icon: minimap.shown ? 'layout-panel' : 'layout-panel-off',
								flipped: true,
								label: l10n.t('Minimap'),
								checked: minimap.shown,
								reason: this.getMinimapReasonText(minimap.reason),
								shortcut: this.getShortcut('panels.toggleMinimap'),
								onActivate: () => this.onToggleMinimap(),
							})
						: nothing
				}
				${this.renderToggleRow({
					id: 'details',
					icon: detailsBottom
						? this.detailsVisible
							? 'layout-panel'
							: 'layout-panel-off'
						: this.detailsVisible
							? 'layout-sidebar-right'
							: 'layout-sidebar-right-off',
					label: l10n.t('Details Panel'),
					checked: this.detailsVisible,
					shortcut: this.getShortcut('panels.toggleDetails'),
					onActivate: () => this.onToggleDetails(),
				})}
			</div>
			<div class="layout-heading" aria-hidden="true">
				<span>${l10n.t('Details placement')}</span>
				${
					dockShortcut != null
						? html`<kbd
								>${localizedContent(
									l10n.t({
										message: '{0} flips',
										comment: [
											'{0} is a keyboard shortcut that moves the Details panel to the other side',
										],
									}),
									{ 0: html`<span dir="ltr">${dockShortcut}</span>` },
								)}</kbd
							>`
						: nothing
				}
			</div>
			<div class="details-placement" role="group" aria-label=${l10n.t('Details placement')}>
				${this.renderDetailsPlacementOption('auto')} ${this.renderDetailsPlacementOption('right')}
				${this.renderDetailsPlacementOption('bottom')}
			</div>
			<div class="layout-divider" role="separator"></div>
			<div role="group">
				${this.renderCommand(l10n.t('Save as Default Layout'), 'gitlens.graph.saveAsDefaultLayout')}
				${
					this.graphState.hasSavedDefaultLayout
						? this.renderCommand(l10n.t('Apply Saved Layout'), 'gitlens.graph.applySavedLayout')
						: nothing
				}
				${this.renderCommand(l10n.t('Reset Layout'), 'gitlens.graph.resetLayout')}
			</div>
			<div id="layout-note" class="layout-note" aria-hidden="true">
				${l10n.t('Covers these panels and the grid columns.')}
			</div>`;
	}

	private renderToggleRow(row: {
		id: string;
		icon: string;
		flipped?: boolean;
		label: string;
		checked: boolean;
		reason?: string;
		shortcut: string | undefined;
		onActivate: () => void;
	}): unknown {
		const reasonId = `layout-${row.id}-reason`;
		return html`<button
			type="button"
			class="layout-row"
			role="menuitemcheckbox"
			tabindex="-1"
			aria-checked=${row.checked ? 'true' : 'false'}
			aria-label=${row.label}
			aria-describedby=${row.reason != null ? reasonId : nothing}
			@click=${row.onActivate}
		>
			<code-icon
				class="layout-row__icon${row.flipped ? ' layout-row__icon--flipped' : ''}"
				icon=${row.icon}
				aria-hidden="true"
			></code-icon>
			<span class="layout-row__label"
				>${row.label}${
					row.reason != null
						? html`<small id=${reasonId} class="layout-row__reason">${row.reason}</small>`
						: nothing
				}</span
			>
			${row.shortcut != null ? html`<kbd aria-hidden="true" dir="ltr">${row.shortcut}</kbd>` : nothing}
			<span class="layout-row__switch" aria-hidden="true"></span>
		</button>`;
	}

	private renderCommand(label: string, command: GlWebviewCommands): unknown {
		return html`<button
			type="button"
			class="layout-command"
			role="menuitem"
			tabindex="-1"
			aria-describedby="layout-note"
			@click=${() => this.runCommand(command)}
		>
			${label}
		</button>`;
	}

	private getMinimapReasonText(reason: MinimapShownReason | undefined): string | undefined {
		switch (reason) {
			case 'showsWhileSearching':
				return l10n.t('Shows while searching');
			case 'shownForSearch':
				return l10n.t('Shown for this search');
			case 'hiddenForSearch':
				return l10n.t('Hidden for this search');
			case 'alwaysShown':
				return l10n.t('Always shown in this workspace');
			case 'hiddenInWorkspace':
				return l10n.t('Hidden in this workspace');
			default:
				return undefined;
		}
	}

	private renderDetailsPlacementOption(location: DetailsLocation) {
		const checked = this.detailsLocation === location;
		// KEEP: the 'right' location docks at the inline end, which is the left under RTL
		const rtl = isRtl(this);
		const label =
			location === 'auto'
				? l10n.t('Auto')
				: location === 'right'
					? rtl
						? l10n.t('Left')
						: l10n.t('Right')
					: l10n.t('Bottom');
		const description =
			location === 'auto'
				? this.detailsAutoLocation === 'right'
					? rtl
						? l10n.t("Picks a side to fit the window's shape — currently left")
						: l10n.t("Picks a side to fit the window's shape — currently right")
					: l10n.t("Picks a side to fit the window's shape — currently bottom")
				: location === 'right'
					? rtl
						? l10n.t('Always docked to the left')
						: l10n.t('Always docked to the right')
					: l10n.t('Always docked at the bottom');

		return html`<gl-tooltip placement="bottom">
			<button
				type="button"
				class="details-placement__option"
				role="menuitemradio"
				tabindex="-1"
				aria-checked=${checked ? 'true' : 'false'}
				aria-label=${label}
				@click=${() => this.onSelectDetailsLocation(location)}
			>
				${this.renderDetailsPlacementThumbnail(location)}
				<span>${label}</span>
			</button>
			<span slot="content">${description}</span>
		</gl-tooltip>`;
	}

	private renderDetailsPlacementThumbnail(location: DetailsLocation) {
		const panelSide = location === 'auto' ? this.detailsAutoLocation : location;
		const panelOpacity = location === 'auto' ? 0.45 : 1;
		const panelD =
			panelSide === 'right'
				? 'M33 2 h16 a2 2 0 0 1 2 2 v28 a2 2 0 0 1 -2 2 h-16 z'
				: 'M2 21 h48 v11 a2 2 0 0 1 -2 2 h-44 a2 2 0 0 1 -2 -2 z';

		return svg`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 36" aria-hidden="true">
			<rect
				x="1"
				y="1"
				width="50"
				height="34"
				rx="3"
				stroke="var(--vscode-descriptionForeground)"
				stroke-width="1.4"
				fill="none"
			></rect>
			<path d=${panelD} fill="color-mix(in srgb, var(--vscode-focusBorder) 55%, transparent)" opacity=${panelOpacity}></path>
			${
				location === 'auto'
					? svg`<text
						x=${panelSide === 'right' ? 20 : 26}
						y=${panelSide === 'right' ? 22 : 15}
						text-anchor="middle"
						font-size="13"
						fill="currentColor"
					>A</text>`
					: nothing
			}
		</svg>`;
	}
}
