import * as l10n from '@vscode/l10n';
import type { CSSResultGroup, PropertyValues } from 'lit';
import { css, html, LitElement } from 'lit';
import { property, query, state } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { createRef, ref } from 'lit/directives/ref.js';
import { isRtl, parseDuration, waitForEvent } from '@gitlens/utils/dom.js';
import { customElementIfFree } from '../../customElementIfFree.js';
import { GlElement, observe } from '../element.js';
import { scrollableBase } from '../styles/lit/base.css.js';
import { elevatedSurface } from '../styles/lit/elevation.css.js';
import type { OverlayPlacement } from './overlays.utils.js';
import { resolvePlacement } from './overlays.utils.js';
import { popupStyles } from './popup.css.js';
import type { Placement, PopupAnchor, PopupVirtualAnchor } from './popup.js';
import { PopupController } from './popup.js';

declare const CloseWatcher: CloseWatcher;
interface CloseWatcher extends EventTarget {
	// oxlint-disable-next-line typescript/no-misused-new
	new (options?: CloseWatcherOptions): CloseWatcher;
	requestClose(): void;
	close(): void;
	destroy(): void;

	oncancel: (event: Event) => void | null;
	onclose: (event: Event) => void | null;
}
interface CloseWatcherOptions {
	signal: AbortSignal;
}

type TriggerType = 'hover' | 'focus' | 'focus-visible' | 'click' | 'manual';
type Combine<T extends string, U extends string = T> = T extends any ? T | `${T} ${Combine<Exclude<U, T>>}` : never;
type Triggers = Combine<TriggerType>;

declare global {
	interface HTMLElementTagNameMap {
		'gl-popover': GlPopover;
	}

	interface GlobalEventHandlersEventMap {
		'gl-popover-show': CustomEvent<void>;
		'gl-popover-after-show': CustomEvent<void>;
		'gl-popover-hide': CustomEvent<void>;
		'gl-popover-after-hide': CustomEvent<void>;
	}
}

type ResizeHandle = 'top' | 'right' | 'bottom' | 'left' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

const allResizeHandles: readonly ResizeHandle[] = [
	'top',
	'right',
	'bottom',
	'left',
	'top-left',
	'top-right',
	'bottom-left',
	'bottom-right',
] as const;

/**
 * Returns true if this handle sits on an edge anchored to the trigger — either by the placement's main axis (the side
 * opposite `placement`) or by its cross-axis alignment (`-start` pins the start edge, `-end` pins the end edge).
 * Dragging an anchored edge fights Floating UI and causes the opposite edge to move instead.
 */
function isHandleAnchored(handle: ResizeHandle, placement: string | undefined, rtl: boolean): boolean {
	if (!placement) return false;

	const [side, align] = placement.split('-');

	// Main axis: the edge opposite the placement side.
	let mainAnchored: 'top' | 'right' | 'bottom' | 'left' | undefined;
	switch (side) {
		case 'top':
			mainAnchored = 'bottom';
			break;
		case 'right':
			mainAnchored = 'left';
			break;
		case 'bottom':
			mainAnchored = 'top';
			break;
		case 'left':
			mainAnchored = 'right';
			break;
	}

	let crossAnchored: 'top' | 'right' | 'bottom' | 'left' | undefined;
	const horizontal = side === 'left' || side === 'right';
	if (align === 'start') {
		crossAnchored = horizontal ? 'top' : rtl ? 'right' : 'left';
	} else if (align === 'end') {
		crossAnchored = horizontal ? 'bottom' : rtl ? 'left' : 'right';
	}

	const matches = (anchored: 'top' | 'right' | 'bottom' | 'left' | undefined) =>
		anchored != null &&
		(handle === anchored || handle.startsWith(`${anchored}-`) || handle.endsWith(`-${anchored}`));

	return matches(mainAnchored) || matches(crossAnchored);
}

/**
 * Walks up `node`'s parent chain — jumping ShadowRoot → host at boundaries — to determine whether
 * `possibleAncestor` is a shadow-including ancestor. `Node.contains` and `compareDocumentPosition`
 * stop at shadow tree boundaries (returning `DOCUMENT_POSITION_DISCONNECTED` across them), which
 * breaks containment checks between popovers nested inside child components' shadow roots.
 */
function isShadowIncludingAncestor(possibleAncestor: Node, node: Node): boolean {
	let current: Node | null = node;
	while (current != null) {
		if (current === possibleAncestor) return true;

		current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : null);
	}
	return false;
}

function isFlatTreeAncestor(possibleAncestor: Node, node: Node): boolean {
	let current: Node | null = node;
	while (current != null) {
		if (current === possibleAncestor) return true;

		current =
			(current instanceof Element ? current.assignedSlot : null) ??
			current.parentNode ??
			(current instanceof ShadowRoot ? current.host : null);
	}
	return false;
}

function parseResizeHandles(value: string | undefined, rtl: boolean): ResizeHandle[] {
	if (!value) return [];

	const inlineEnd = rtl ? 'left' : 'right';
	const result = new Set<ResizeHandle>();
	for (const token of value.trim().split(/\s+/)) {
		switch (token) {
			case 'horizontal':
				result.add(inlineEnd);
				break;
			case 'vertical':
				result.add('bottom');
				break;
			case 'both':
				result.add(inlineEnd);
				result.add('bottom');
				result.add(`bottom-${inlineEnd}`);
				break;
			case 'all':
				for (const h of allResizeHandles) {
					result.add(h);
				}
				break;
			default:
				if ((allResizeHandles as readonly string[]).includes(token)) {
					result.add(token as ResizeHandle);
				}
		}
	}
	return [...result];
}

function parseFlipFallbackPlacements(value: string | undefined, rtl: () => boolean): Placement[] | undefined {
	const placements = value?.split(/\s+/).filter(p => p !== '');
	return placements?.length ? placements.map(p => resolvePlacement(p as OverlayPlacement, rtl)) : undefined;
}

function isVirtualAnchor(value: unknown): value is PopupVirtualAnchor {
	if (value == null || typeof value !== 'object') return false;

	const candidate = value as Partial<PopupVirtualAnchor>;
	return (
		typeof candidate.getBoundingClientRect === 'function' &&
		(candidate.contextElement == null || candidate.contextElement instanceof Element)
	);
}

/**
 * @tag gl-popover
 *
 * @slot anchor - The element that triggers the popover
 * @slot content - The content of the popover
 *
 * @csspart base - The popup's positioning wrapper (`display: contents`)
 * @csspart base__popup - The positioned popup container
 * @csspart base__arrow - The popup's arrow
 * @csspart base__hover-bridge - The hover bridge between the anchor and the popup
 * @csspart body - Styles the element that wraps the content slot
 *
 * @fires gl-popover-show - Fired when the popover is shown
 * @fires gl-popover-after-show - Fired after the popover is shown
 * @fires gl-popover-hide - Fired when the popover is hidden
 * @fires gl-popover-after-hide - Fired after the popover is hidden
 */

@customElementIfFree('gl-popover')
export class GlPopover extends GlElement {
	static override shadowRootOptions: ShadowRootInit = {
		...LitElement.shadowRootOptions,
		delegatesFocus: true,
	};

	/** static registry to track all open popovers */
	private static readonly openPopovers = new Set<GlPopover>();

	/** Whether any popover is open — lets auto-opening surfaces (coach marks) defer instead of
	 *  stomping one the user has open, since `show()` closes all others. */
	static hasOpenPopover(): boolean {
		return GlPopover.openPopovers.size > 0;
	}

	private static closeOthers(openingPopover: GlPopover): void {
		for (const popover of GlPopover.openPopovers) {
			if (popover === openingPopover || isShadowIncludingAncestor(popover, openingPopover)) {
				continue;
			}

			void popover.hide();
		}
	}

	static override styles: CSSResultGroup[] = [
		scrollableBase,
		popupStyles,
		css`
			:host {
				--hide-delay: 100ms;
				--show-delay: 500ms;

				display: contents;
			}

			.popover {
				--arrow-size: var(--gl-tooltip-arrow-size, 6px);
				--arrow-color: var(
					--gl-tooltip-background-color,
					var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background))
				);
				--popup-border-width: 1px;
			}

			.popover[placement^='top'] .popup {
				transform-origin: bottom;
			}

			.popover[placement^='bottom'] .popup {
				transform-origin: top;
			}

			.popover[placement^='left'] .popup {
				transform-origin: right;
			}

			.popover[placement^='right'] .popup {
				transform-origin: left;
			}

			.popover__body {
				--gl-elevation: var(--gl-shadow-popover);
				--gl-elevation-border-color: var(
					--gl-tooltip-border-color,
					var(--vscode-editorHoverWidget-border, var(--color-contrast-border))
				);

				display: block;
				width: fit-content;
				min-width: 0;
				max-width: min(var(--auto-size-available-width), var(--max-width, 70vw));
				padding: var(--gl-tooltip-padding, 0.4rem 0.8rem);
				overflow: hidden;
				font-family: var(--gl-tooltip-font-family, var(--vscode-font-family, system-ui, sans-serif));
				font-size: var(--gl-tooltip-font-size, 12px);
				font-weight: var(--gl-tooltip-font-weight, 400);
				line-height: var(--gl-tooltip-line-height, 1.4);
				color: var(--gl-tooltip-color, var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground)));
				text-align: start;
				white-space: normal;
				pointer-events: all;
				-webkit-user-select: none;
				user-select: none;
				background-color: var(
					--gl-tooltip-background-color,
					var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background))
				);
				border-radius: var(--gl-tooltip-border-radius, 0.3rem);

				${elevatedSurface}
			}

			/* Keep the body's visible border at the elevation color on hover/focus. The body carries the
	   .scrollable class (so it can scroll when content overflows), and scrollableBase's
	   :host(:hover) .scrollable rule would otherwise flip its border-color to the scrollbar-slider
	   color - the body's own scrollbar thumb is handled separately below. */
			:host(:hover) .popover__body,
			:host(:focus-within) .popover__body {
				border-color: var(--gl-elevation-border-color, var(--color-contrast-border));
			}

			/* border-box so the cap includes the body's padding and border, which would otherwise overflow the view */
			:host([auto-size-vertical]) .popover__body {
				box-sizing: border-box;
				display: flex;
				flex-direction: column;
				max-height: var(--auto-size-available-height);
				overflow: hidden;
			}

			:host([resize]) .popover__body {
				position: relative;
			}

			.popover__resizer {
				position: absolute;
				z-index: 1;
				touch-action: none;
				background-color: transparent;
				transition: background-color var(--gl-duration-x-fast) var(--gl-ease-out);
			}

			/* Edges - 4px thick bars */
			.popover__resizer--top {
				inset-inline: 0;
				top: 0;
				height: 4px;
				cursor: ns-resize;
			}

			.popover__resizer--right {
				top: 0;
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual right edge, not the inline-end one */
				right: 0;
				bottom: 0;
				width: 4px;
				cursor: ew-resize;
			}

			.popover__resizer--bottom {
				inset-inline: 0;
				bottom: 0;
				height: 4px;
				cursor: ns-resize;
			}

			.popover__resizer--left {
				top: 0;
				bottom: 0;
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual left edge, not the inline-start one */
				left: 0;
				width: 4px;
				cursor: ew-resize;
			}

			/* Corners - 12px squares, layered above edges */
			.popover__resizer--top-left,
			.popover__resizer--top-right,
			.popover__resizer--bottom-left,
			.popover__resizer--bottom-right {
				z-index: 2;
				width: 12px;
				height: 12px;
			}

			.popover__resizer--top-left {
				top: 0;
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual left edge, not the inline-start one */
				left: 0;
				cursor: nwse-resize;
			}

			.popover__resizer--top-right {
				top: 0;
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual right edge, not the inline-end one */
				right: 0;
				cursor: nesw-resize;
			}

			.popover__resizer--bottom-left {
				bottom: 0;
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual left edge, not the inline-start one */
				left: 0;
				cursor: nesw-resize;
			}

			.popover__resizer--bottom-right {
				/* stylelint-disable-next-line property-disallowed-list -- resize grip on the visual right edge, not the inline-end one */
				right: 0;
				bottom: 0;
				cursor: nwse-resize;
			}

			/* Extended hit area for easier grabbing on edges */
			.popover__resizer--top::after,
			.popover__resizer--right::after,
			.popover__resizer--bottom::after,
			.popover__resizer--left::after {
				position: absolute;
				content: '';
			}

			.popover__resizer--top::after {
				inset: -4px 0 -2px;
			}

			.popover__resizer--right::after {
				inset: 0 -4px 0 -2px;
			}

			.popover__resizer--bottom::after {
				inset: -2px 0 -4px;
			}

			.popover__resizer--left::after {
				inset: 0 -2px 0 -4px;
			}

			.popover__resizer:hover,
			:host([dragging]) .popover__resizer--active {
				background-color: var(--color-sash-hover-border, var(--color-focus-border, currentColor));
				transition-delay: 0.2s;
			}

			:host([dragging]) .popover__resizer--active {
				transition-delay: 0s;
			}

			/* Override scrollbar thumb to not inherit border-color from the popover
  body's visible border, which conflicts with the scrollableBase trick */
			.popover__body::-webkit-scrollbar-thumb {
				border-color: transparent;
			}

			:host(:hover) .popover__body::-webkit-scrollbar-thumb,
			:host(:focus-within) .popover__body::-webkit-scrollbar-thumb {
				border-color: var(--color-scrollbar-background, currentColor);
			}

			.popover[data-current-placement^='top'] .popover__body,
			.popover[data-current-placement^='bottom'] .popover__body {
				width: max-content;
			}

			/* Scope menu styling to the popover body + arrow so it doesn't leak via
	   custom-property inheritance into a tooltip slotted as the anchor (which
	   would wrongly paint that tooltip with the menu background). */
			:host([appearance='menu']) .popover__body {
				--gl-tooltip-padding: var(--gl-space-4);
				--gl-tooltip-font-size: var(--font-size, 12px);
				--gl-tooltip-background-color: var(--color-menu-background, var(--color-elevated-background));
			}

			:host([appearance='menu']) .popover {
				--arrow-color: var(--color-menu-background, var(--color-elevated-background));
			}

			.popover__anchor {
				width: var(--gl-popover-anchor-width, fit-content);
				max-width: 100%;
				/* KEEP: consumers with an overflowing anchor (graph ref pill) set --gl-popover-anchor-overflow: visible */
				overflow: var(--gl-popover-anchor-overflow, hidden);
			}
		`,
	];

	private closeWatcher!: CloseWatcher | null;
	private hoverTimeout!: ReturnType<typeof setTimeout>;
	private hoverSuppressedUntilLeave = false;
	private resizeObserver?: ResizeObserver;

	@query('#popover')
	private body!: HTMLElement;

	private readonly anchorRef = createRef<HTMLElement>();
	private readonly popup = new PopupController(
		this,
		() => {
			let rtl: boolean | undefined;
			const dir = () => (rtl ??= isRtl(this));
			return {
				placement: resolvePlacement(this.placement, dir),
				distance: this.distance,
				skidding: this.skidding,
				arrow: this.arrow,
				flipFallbackPlacements: parseFlipFallbackPlacements(this.flipFallbackPlacements, dir),
				shiftPadding: 0,
				autoSize: this.autoSizeVertical ? 'both' : 'horizontal',
			};
		},
		placement => {
			if (placement !== this._resolvedPlacement) {
				this._resolvedPlacement = placement;
			}
		},
	);

	@property({ reflect: true })
	placement: OverlayPlacement = 'bottom';

	/**
	 * Space-separated placements to try when the preferred placement doesn't fit (e.g. 'bottom-start'),
	 * instead of the default flip to the opposite side.
	 */
	@property({ attribute: 'flip-fallback-placements' })
	flipFallbackPlacements?: string;

	@property({ type: Object })
	anchor?: string | HTMLElement | PopupVirtualAnchor;

	@property({ reflect: true, type: Boolean })
	disabled: boolean = false;

	@property({ type: Number })
	distance: number = 8;

	@property({ reflect: true, type: Boolean })
	open: boolean = false;

	@property({ reflect: true, type: Boolean })
	arrow: boolean = true;

	/** When true, constrains the popover's height to the available viewport space and enables vertical scrolling. */
	@property({ reflect: true, type: Boolean, attribute: 'auto-size-vertical' })
	autoSizeVertical: boolean = false;

	/**
	 * When set, exposes drag-resize grips on the popover body. Accepts a space-separated list of
	 * edges/corners, or one of the shortcut keywords.
	 *
	 * Tokens: `top`, `right`, `bottom`, `left`, `top-left`, `top-right`, `bottom-left`, `bottom-right`.
	 * Shortcuts: `horizontal` (inline-end), `vertical` (bottom), `both` (inline-end + bottom + their corner),
	 * `all` (all 4 edges + 4 corners).
	 */
	@property({ reflect: true })
	resize?: string;

	/** The distance in pixels from which to offset the popover along its target. */
	@property({ type: Number })
	skidding = 0;

	@property()
	trigger: Triggers = 'hover focus';

	@property({ reflect: true })
	appearance?: 'menu';

	/**
	 * Set when the content is a panel of controls the user is meant to Tab into (buttons, links, inputs): the
	 * body becomes a non-modal `role="dialog"` named by `label`, which is then required. Leave unset for
	 * informational hover/focus cards (the body announces politely while open instead) and for content that
	 * owns its own widget role (`menu`, `listbox`, `alertdialog`), which a dialog wrapper would only nest.
	 */
	@property({ type: Boolean })
	interactive: boolean = false;

	/**
	 * Accessible name for the popover's body; required with `interactive`. Rendered as `aria-label` because the
	 * content is slotted light DOM, which `aria-labelledby` on the shadow-DOM body can't reference.
	 */
	@property()
	label?: string;

	@state() private suppressed: boolean = false;

	@state() private _resolvedPlacement?: Placement;

	get currentPlacement(): Placement {
		return this.popup.currentPlacement ?? resolvePlacement(this.placement, () => isRtl(this));
	}

	reposition(): void {
		this.popup.reposition();
	}

	override connectedCallback(): void {
		super.connectedCallback?.();

		this.addEventListener('blur', this.handleTriggerBlur, true);
		this.addEventListener('focus', this.handleTriggerFocus, true);
		this.addEventListener('click', this.handleTriggerClick);
		this.addEventListener('mousedown', this.handleTriggerMouseDown);
		this.addEventListener('mouseover', this.handleMouseOver);
		this.addEventListener('mouseout', this.handleMouseOut);

		// Listen for drag events to hide popover before drag image is captured
		window.addEventListener('mouseup', this.handleMouseUp);
		window.addEventListener('dragstart', this.handleDragStart, { capture: true });
		window.addEventListener('dragend', this.handleDragEnd, { capture: true });
	}

	override disconnectedCallback(): void {
		this.removeEventListener('blur', this.handleTriggerBlur, true);
		this.removeEventListener('focus', this.handleTriggerFocus, true);
		this.removeEventListener('click', this.handleTriggerClick);
		this.removeEventListener('mousedown', this.handleTriggerMouseDown);
		this.removeEventListener('mouseover', this.handleMouseOver);
		this.removeEventListener('mouseout', this.handleMouseOut);

		// Cleanup this event in case the popover is removed while open
		this.closeWatcher?.destroy();
		document.removeEventListener('focusin', this.handlePopupBlur);
		window.removeEventListener('webview-blur', this.handleWebviewBlur, false);
		document.removeEventListener('keydown', this.handleDocumentKeyDown);
		document.removeEventListener('mousedown', this.handleDocumentMouseDown);
		window.removeEventListener('mouseup', this.handleMouseUp);
		window.removeEventListener('dragstart', this.handleDragStart, { capture: true });
		window.removeEventListener('dragend', this.handleDragEnd, { capture: true });

		this.resizeObserver?.disconnect();
		this.resizeObserver = undefined;

		// Remove this popover from the registry when it's disconnected
		GlPopover.openPopovers.delete(this);

		super.disconnectedCallback?.();
	}

	override firstUpdated(): void {
		this.body.hidden = !this.open;

		// If the popover is visible on init, update its position
		if (this.open) {
			this.popup.active = true;
			this.popup.reposition();
		}

		this.updateResizeObserver();
	}

	override updated(changedProperties: PropertyValues): void {
		super.updated(changedProperties);
		this.popup.setAnchor(this.resolveAnchor());
	}

	private resolveAnchor(): PopupAnchor | undefined {
		const anchor = this.anchor;
		if (typeof anchor === 'string') {
			return (this.getRootNode() as Document | ShadowRoot).getElementById?.(anchor) ?? undefined;
		}
		if (anchor instanceof Element) return anchor;
		if (isVirtualAnchor(anchor)) return anchor;

		return this.anchorRef.value;
	}

	private updateResizeObserver(): void {
		if (this.resize != null) {
			if (this.resizeObserver == null && this.body != null) {
				this.resizeObserver = new ResizeObserver(() => {
					this.popup.reposition();
				});
				this.resizeObserver.observe(this.body);
			}
		} else if (this.resizeObserver != null) {
			this.resizeObserver.disconnect();
			this.resizeObserver = undefined;
		}
	}

	override render(): unknown {
		const rtl = this.resize != null && isRtl(this);
		const resolvedPlacement = this._resolvedPlacement ?? resolvePlacement(this.placement, () => rtl);
		const handles = parseResizeHandles(this.resize, rtl).filter(h => !isHandleAnchored(h, resolvedPlacement, rtl));
		return this.popup.render({
			class: 'popover',
			anchor: html`<div ${ref(this.anchorRef)} class="popover__anchor"><slot name="anchor"></slot></div>`,
			body: html`<div
				part="body"
				id="popover"
				class="popover__body scrollable ${this.appearance === 'menu' ? 'is-menu' : ''}"
				role=${ifDefined(this.interactive ? 'dialog' : undefined)}
				aria-label=${ifDefined(this.label)}
				aria-live=${ifDefined(this.interactive ? undefined : this.open ? 'polite' : 'off')}
			>
				<slot name="content"></slot>
				${handles.map(
					h =>
						html`<div
							class="popover__resizer popover__resizer--${h}"
							role="separator"
							aria-orientation=${h === 'top' || h === 'bottom' ? 'horizontal' : 'vertical'}
							aria-label=${l10n.t('Resize')}
							data-handle=${h}
							@pointerdown=${this.handleResizePointerDown}
						></div>`,
				)}
			</div>`,
		});
	}

	private handleResizePointerDown = (e: PointerEvent): void => {
		if (e.button !== 0) return;

		const handle = e.currentTarget as HTMLElement;
		const pos = handle.dataset.handle as ResizeHandle | undefined;
		if (pos == null) return;

		e.preventDefault();

		const growsRight = pos === 'right' || pos === 'top-right' || pos === 'bottom-right';
		const growsLeft = pos === 'left' || pos === 'top-left' || pos === 'bottom-left';
		const growsDown = pos === 'bottom' || pos === 'bottom-left' || pos === 'bottom-right';
		const growsUp = pos === 'top' || pos === 'top-left' || pos === 'top-right';

		const body = this.body;
		const startX = e.clientX;
		const startY = e.clientY;
		const startRect = body.getBoundingClientRect();
		const startWidth = startRect.width;
		const startHeight = startRect.height;

		handle.setPointerCapture(e.pointerId);
		handle.classList.add('popover__resizer--active');
		this.toggleAttribute('dragging', true);

		const onMove = (ev: PointerEvent) => {
			const dx = ev.clientX - startX;
			const dy = ev.clientY - startY;
			if (growsRight) {
				body.style.width = `${Math.max(0, startWidth + dx)}px`;
			} else if (growsLeft) {
				body.style.width = `${Math.max(0, startWidth - dx)}px`;
			}
			if (growsDown) {
				body.style.height = `${Math.max(0, startHeight + dy)}px`;
			} else if (growsUp) {
				body.style.height = `${Math.max(0, startHeight - dy)}px`;
			}
			this.popup.reposition();
		};

		const cleanup = () => {
			this.toggleAttribute('dragging', false);
			handle.classList.remove('popover__resizer--active');
			handle.removeEventListener('pointermove', onMove);
			handle.removeEventListener('lostpointercapture', cleanup);
			handle.removeEventListener('pointerup', cleanup);
		};

		handle.addEventListener('pointermove', onMove, { passive: true });
		handle.addEventListener('lostpointercapture', cleanup);
		handle.addEventListener('pointerup', cleanup);
	};

	private _triggeredBy: TriggerType | undefined;
	/** Shows the popover. */
	async show(triggeredBy?: TriggerType): Promise<void> {
		if (this.open || this.suppressed) {
			// Allow click to upgrade from hover to "pin" the popover open
			if (triggeredBy === 'click' && this._triggeredBy === 'hover') {
				this._triggeredBy = triggeredBy;
			}
			return undefined;
		}

		if (this._triggeredBy == null || triggeredBy !== 'hover') {
			this._triggeredBy = triggeredBy;
		}

		// Close other popovers before showing this one, unless this popover is a descendant of an open popover
		GlPopover.closeOthers(this);

		this.open = true;
		// Add this popover to the registry when it's opened
		GlPopover.openPopovers.add(this);

		return waitForEvent(this, 'gl-popover-after-show');
	}

	/** Hides the popover */
	async hide(): Promise<void> {
		clearTimeout(this.hoverTimeout);
		this._triggeredBy = undefined;
		if (!this.open) return undefined;

		this.open = false;
		// Remove this popover from the registry when it's closed
		GlPopover.openPopovers.delete(this);

		return waitForEvent(this, 'gl-popover-after-hide');
	}

	private readonly handleTriggerBlur = (e: FocusEvent) => {
		if (this.open && (this.hasTrigger('focus') || this.hasTrigger('focus-visible'))) {
			if (e.relatedTarget instanceof Node && isFlatTreeAncestor(this, e.relatedTarget)) return;

			void this.hide();
		}
	};

	private readonly handleTriggerClick = (e: MouseEvent) => {
		if (this.hasTrigger('click')) {
			if (this.open && this._triggeredBy !== 'hover') {
				if (this._skipHideOnClick) {
					this._skipHideOnClick = false;
					return;
				}

				const composedPath = e.composedPath();
				if (composedPath.includes(this.body)) return;

				void this.hide();
			} else {
				// Either opening fresh or upgrading from hover → click. Reset the flag so a
				// stale `true` from mousedown can't leak into a future close-click.
				this._skipHideOnClick = false;
				void this.show('click');
			}
		}
	};

	private _skipHideOnClick = false;
	private readonly handleTriggerMouseDown = (e: MouseEvent) => {
		const hasFocusTrigger = this.hasTrigger('focus') || this.hasTrigger('focus-visible');
		if (this.hasTrigger('click') && hasFocusTrigger && !this.matches(':focus-within')) {
			this._skipHideOnClick = true;
		} else {
			this._skipHideOnClick = false;
		}

		// Suppress and hide hover-triggered popovers on mousedown to prevent them from being included
		// in drag images — but not when the mousedown originates inside the popover body, so users can
		// interact with controls in a hover-opened popover. Skip the hide when `click` is also a
		// trigger: the click handler will upgrade `_triggeredBy` from 'hover' to 'click' via show(),
		// keeping the popover continuously visible instead of flashing hide → reshow.
		if (
			this.open &&
			this._triggeredBy === 'hover' &&
			!this.hasTrigger('click') &&
			!e.composedPath().includes(this.body)
		) {
			this.suppressed = true;
			void this.hide();
		}

		if (this.hasTrigger('hover') && !this.hasTrigger('click') && !e.composedPath().includes(this.body)) {
			this.hoverSuppressedUntilLeave = true;
			clearTimeout(this.hoverTimeout);
		}
	};

	private readonly handleMouseUp = () => {
		this.suppressed = false;
	};

	private readonly handleDragStart = () => {
		this.suppressed = true;
		void this.hide();
	};

	private readonly handleDragEnd = () => {
		this.suppressed = false;
	};

	private readonly handleTriggerFocus = (e: FocusEvent) => {
		const hasFocus = this.hasTrigger('focus');
		const hasFocusVisible = this.hasTrigger('focus-visible');
		if (!hasFocus && !hasFocusVisible) return;

		// When only focus-visible is configured, gate on :focus-visible matching so the popover
		// only opens for keyboard (or otherwise focus-visible) focus, not mouse-induced focus.
		// When `focus` is also configured, the broader trigger wins (back-compat).
		if (!hasFocus && hasFocusVisible) {
			const target = e.target as Element | null;
			if (target == null || typeof target.matches !== 'function' || !target.matches(':focus-visible')) {
				return;
			}
		}

		if (this.open && this._triggeredBy !== 'hover' && !this.hasPopupFocus()) {
			void this.hide();
		} else {
			void this.show('focus');
		}
	};

	private readonly handleDocumentKeyDown = (e: KeyboardEvent) => {
		// Pressing escape when a popover is open should dismiss it
		if (e.key === 'Escape') {
			e.stopPropagation();
			void this.hide();
		}
	};

	private readonly handlePopupBlur = (e: FocusEvent) => {
		const composedPath = e.composedPath();
		if (!composedPath.includes(this) && !composedPath.includes(this.body)) {
			void this.hide();
		}
	};

	private readonly handleWebviewBlur = () => {
		void this.hide();
	};

	private readonly handleDocumentMouseDown = (e: MouseEvent) => {
		const composedPath = e.composedPath();
		if (!composedPath.includes(this) && !composedPath.includes(this.body)) {
			void this.hide();
		}
	};

	private readonly handleMouseOver = () => {
		if (this.hasTrigger('hover') && !this.hoverSuppressedUntilLeave) {
			clearTimeout(this.hoverTimeout);

			const delay = parseDuration(getComputedStyle(this).getPropertyValue('--show-delay'));
			this.hoverTimeout = setTimeout(() => this.show('hover'), delay);
		}
	};

	private readonly handleMouseOut = (e: MouseEvent) => {
		if (!(e.relatedTarget instanceof Node) || !isFlatTreeAncestor(this, e.relatedTarget)) {
			this.hoverSuppressedUntilLeave = false;
		}

		if (this.hasTrigger('hover')) {
			clearTimeout(this.hoverTimeout);

			if (this.hasPopupFocus() || this._triggeredBy !== 'hover') return;

			const delay = parseDuration(getComputedStyle(this).getPropertyValue('--hide-delay'));
			this.hoverTimeout = setTimeout(() => this.hide(), delay);
		}
	};

	private hasPopupFocus() {
		return this.matches(':has([slot="content"]:focus-within)');
	}

	private hasTrigger(triggerType: string) {
		const triggers = this.trigger.split(' ');
		return triggers.includes(triggerType);
	}

	@observe('open', { afterFirstUpdate: true })
	handleOpenChange(): void {
		if (this.open) {
			if (this.disabled) return;

			// Show

			this.emit('gl-popover-show');
			if ('CloseWatcher' in window) {
				this.closeWatcher?.destroy();
				this.closeWatcher = new CloseWatcher();
				this.closeWatcher.onclose = () => void this.hide();
			} else {
				document.addEventListener('keydown', this.handleDocumentKeyDown);
			}
			document.addEventListener('focusin', this.handlePopupBlur);
			window.addEventListener('webview-blur', this.handleWebviewBlur, false);

			if (this.hasTrigger('click') || this.hasTrigger('focus') || this.hasTrigger('focus-visible')) {
				document.addEventListener('mousedown', this.handleDocumentMouseDown);
			}

			this.body.hidden = false;
			this.popup.active = true;
			this.popup.reposition();

			this.emit('gl-popover-after-show');
		} else {
			document.removeEventListener('focusin', this.handlePopupBlur);
			window.removeEventListener('webview-blur', this.handleWebviewBlur, false);
			document.removeEventListener('mousedown', this.handleDocumentMouseDown);

			// Hide

			this.emit('gl-popover-hide');
			this.closeWatcher?.destroy();
			document.removeEventListener('keydown', this.handleDocumentKeyDown);

			this.popup.active = false;
			this.body.hidden = true;

			this.emit('gl-popover-after-hide');
		}
	}

	@observe('resize', { afterFirstUpdate: true })
	handleResizeChange(): void {
		this.updateResizeObserver();
	}

	@observe('disabled')
	handleDisabledChange(): void {
		if (this.disabled && this.open) {
			void this.hide();
		}
	}
}
