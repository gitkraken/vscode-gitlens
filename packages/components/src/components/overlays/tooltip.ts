import type { CSSResultGroup } from 'lit';
import { css, html, LitElement } from 'lit';
import { property, state } from 'lit/decorators.js';
import { isRtl } from '@gitlens/utils/dom.js';
import { customElementIfFree } from '../../customElementIfFree.js';
import { elevatedSurface } from '../styles/lit/elevation.css.js';
import type { OverlayPlacement } from './overlays.utils.js';
import { renderOverlayContent, resolvePlacement } from './overlays.utils.js';
import { popupStyles } from './popup.css.js';
import { PopupController } from './popup.js';

let _tooltipIdCounter = 0;

const dismissibleStack: GlTooltip[] = [];
function isTopDismissible(tooltip: GlTooltip): boolean {
	return dismissibleStack.at(-1) === tooltip;
}

@customElementIfFree('gl-tooltip')
export class GlTooltip extends LitElement {
	static override styles: CSSResultGroup = [
		popupStyles,
		css`
			:host {
				--max-width: var(--gl-tooltip-max-width, 320px);

				display: contents;
				max-width: inherit;
				overflow: inherit;
				text-transform: var(--gl-tooltip-text-transform, none);
			}

			.tooltip {
				--arrow-size: var(--gl-tooltip-arrow-size, 6px);
				--arrow-color: var(
					--gl-tooltip-background-color,
					var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background))
				);
				--popup-border-width: 1px;
			}

			.tooltip .popup {
				pointer-events: none;
			}

			.tooltip__body {
				--gl-elevation: var(--gl-shadow-tooltip);
				--gl-elevation-border-color: var(
					--gl-tooltip-border-color,
					var(--vscode-editorHoverWidget-border, var(--color-contrast-border))
				);

				max-width: min(var(--auto-size-available-width, 100vw), var(--max-width));
				padding: var(--gl-tooltip-padding, 0.4rem 0.8rem);
				font-family: var(--gl-tooltip-font-family, var(--vscode-font-family, system-ui, sans-serif));
				font-size: var(--gl-tooltip-font-size, 12px);
				font-weight: var(--gl-tooltip-font-weight, 400);
				line-height: var(--gl-tooltip-line-height, 1.4);
				color: var(--gl-tooltip-color, var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground)));
				text-align: start;
				text-transform: var(--gl-tooltip-text-transform, none);
				white-space: normal;
				-webkit-user-select: none;
				user-select: none;
				background-color: var(
					--gl-tooltip-background-color,
					var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background))
				);
				border-radius: var(--gl-tooltip-border-radius, 0.3rem);

				${elevatedSurface}
			}

			/* KEEP: reaches only renderOverlayContent's fallback hr; slotted consumer content needs its own rule */
			slot[name='content'] hr {
				margin: var(--gl-space-4) 0;
				border: none;
				border-top: var(--gl-border-width) solid var(--color-foreground--25);
			}
		`,
	];

	@property()
	content?: string;

	@property({ reflect: true })
	placement: OverlayPlacement = 'bottom';

	@property({ type: Boolean })
	disabled: boolean = false;

	@property({ type: Number })
	distance: number = 8;

	@property({ type: Number, attribute: 'show-delay' })
	showDelay: number = 500;

	@property({ type: Number, attribute: 'hide-delay' })
	hideDelay: number = 0;

	@property({ type: Boolean, attribute: 'hide-on-click' })
	hideOnClick?: boolean;

	private readonly popup = new PopupController(this, () => ({
		placement: resolvePlacement(this.placement, () => isRtl(this)),
		distance: this.distance,
		skidding: 0,
		arrow: true,
		flipFallbackPlacements: undefined,
		shiftPadding: 3,
		autoSize: 'horizontal',
	}));

	@state() private suppressed: boolean = false;
	@state() private open: boolean = false;

	private readonly bodyId = `gl-tooltip-${++_tooltipIdCounter}`;
	private hoverTimeout: ReturnType<typeof setTimeout> | undefined;
	private eventController: AbortController | undefined;
	private anchorEl: Element | undefined;

	override connectedCallback(): void {
		super.connectedCallback?.();
		this.eventController = new AbortController();
		const { signal } = this.eventController;

		// Listen on the host so events bubble from BOTH the slotted anchor (light DOM)
		// and the popup body (shadow DOM) — needed so mouseout from the popup body to
		// elsewhere correctly schedules a hide.
		this.addEventListener('mouseover', this.onMouseOver, { signal: signal });
		this.addEventListener('mouseout', this.onMouseOut, { signal: signal });
		this.addEventListener('focusin', this.onFocusIn, { signal: signal });
		this.addEventListener('focusout', this.onFocusOut, { signal: signal });
		this.addEventListener('mousedown', this.onMouseDown, { signal: signal });
		this.addEventListener('click', this.onClick, { signal: signal });
		window.addEventListener('mouseup', this.onMouseUp, { signal: signal });
		window.addEventListener('dragstart', this.onDragStart, { capture: true, signal: signal });
		window.addEventListener('dragend', this.onDragEnd, { capture: true, signal: signal });
	}

	override disconnectedCallback(): void {
		this.eventController?.abort();
		this.eventController = undefined;
		this.detachAnchor();
		this.unregisterDismissible();
		clearTimeout(this.hoverTimeout);
		super.disconnectedCallback?.();
	}

	override updated(changedProperties: Map<string, unknown>): void {
		if (changedProperties.has('open')) {
			if (this.open) {
				this.registerDismissible();
			} else {
				this.unregisterDismissible();
			}
		}
		if (changedProperties.has('disabled') && this.disabled && this.open) {
			this.open = false;
		}
		this.popup.active = this.open && !this.disabled && !this.suppressed;
	}

	private readonly onAnchorSlotChange = (e: Event): void => {
		const slot = e.target as HTMLSlotElement;
		const next = slot.assignedElements({ flatten: true })[0];
		this.popup.setAnchor(next);
		if (next === this.anchorEl) return;

		this.detachAnchor();
		this.attachAnchor(next);
	};

	private attachAnchor(el: Element | undefined): void {
		if (el == null) return;

		this.anchorEl = el;
		this.addAriaDescribedBy(el, this.bodyId);
	}

	private detachAnchor(): void {
		if (this.anchorEl == null) return;

		this.removeAriaDescribedBy(this.anchorEl, this.bodyId);
		// Listeners are scoped to the eventController signal; nothing else to remove.
		this.anchorEl = undefined;
	}

	private addAriaDescribedBy(element: Element, id: string): void {
		const current = element.getAttribute('aria-describedby') ?? '';
		const ids = current.split(/\s+/).filter(Boolean);
		if (ids.includes(id)) return;

		ids.push(id);
		element.setAttribute('aria-describedby', ids.join(' '));
	}

	private removeAriaDescribedBy(element: Element, id: string): void {
		const current = element.getAttribute('aria-describedby') ?? '';
		const ids = current.split(/\s+/).filter(Boolean);
		const remaining = ids.filter(x => x !== id);
		if (remaining.length === 0) {
			element.removeAttribute('aria-describedby');
		} else {
			element.setAttribute('aria-describedby', remaining.join(' '));
		}
	}

	private registerDismissible(): void {
		if (dismissibleStack.includes(this)) return;

		dismissibleStack.push(this);
		document.addEventListener('keydown', this.onDocumentKeyDown, {
			signal: this.eventController?.signal,
		});
	}

	private unregisterDismissible(): void {
		const i = dismissibleStack.indexOf(this);
		if (i !== -1) {
			dismissibleStack.splice(i, 1);
		}
		document.removeEventListener('keydown', this.onDocumentKeyDown);
	}

	private readonly onDocumentKeyDown = (e: KeyboardEvent): void => {
		if (e.key !== 'Escape' || !this.open || !isTopDismissible(this)) return;

		e.preventDefault();
		e.stopPropagation();
		this.open = false;
	};

	private readonly onMouseOver = (): void => {
		if (this.disabled || this.suppressed) return;

		clearTimeout(this.hoverTimeout);
		this.hoverTimeout = setTimeout(() => {
			this.open = true;
		}, this.showDelay);
	};

	private readonly onMouseOut = (): void => {
		// Don't dismiss if the pointer is still over the anchor or moved onto the tooltip itself.
		if (this.anchorEl?.matches(':hover') || this.matches(':hover')) return;

		clearTimeout(this.hoverTimeout);
		this.hoverTimeout = setTimeout(() => {
			this.open = false;
		}, this.hideDelay);
	};

	private readonly onFocusIn = (): void => {
		if (this.disabled || this.suppressed) return;

		clearTimeout(this.hoverTimeout);
		this.open = true;
	};

	private readonly onFocusOut = (): void => {
		clearTimeout(this.hoverTimeout);
		this.open = false;
	};

	private readonly onMouseDown = (_e: MouseEvent): void => {
		this.suppressed = true;
		this.open = false;
	};

	private readonly onMouseUp = (_e: MouseEvent): void => {
		this.suppressed = false;
	};

	private readonly onDragStart = (_e: DragEvent): void => {
		this.suppressed = true;
		this.open = false;
	};

	private readonly onDragEnd = (_e: DragEvent): void => {
		this.suppressed = false;
	};

	private readonly onClick = (_e: MouseEvent): void => {
		if (this.hideOnClick) {
			this.open = false;
		}
	};

	async hide(): Promise<void> {
		this.open = false;
		await this.updateComplete;
	}

	async show(): Promise<void> {
		if (this.disabled || this.suppressed) return;

		this.open = true;
		await this.updateComplete;
	}

	override render(): unknown {
		return this.popup.render({
			class: 'tooltip',
			anchor: html`<slot @slotchange=${this.onAnchorSlotChange}></slot>`,
			body: html`<div
				part="body"
				id=${this.bodyId}
				class="tooltip__body"
				role="tooltip"
				aria-live=${this.open ? 'polite' : 'off'}
			>
				<slot name="content">${renderOverlayContent(this.content)}</slot>
			</div>`,
		});
	}
}
