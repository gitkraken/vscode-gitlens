import { arrow, autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import type { ReactiveController, ReactiveControllerHost, TemplateResult } from 'lit';
import { html, nothing } from 'lit';
import { createRef, ref } from 'lit/directives/ref.js';

export type Placement =
	| 'top'
	| 'top-start'
	| 'top-end'
	| 'right'
	| 'right-start'
	| 'right-end'
	| 'bottom'
	| 'bottom-start'
	| 'bottom-end'
	| 'left'
	| 'left-start'
	| 'left-end';

export type PopupVirtualAnchor = {
	getBoundingClientRect: () => Omit<DOMRect, 'toJSON'>;
	contextElement?: Element;
};
export type PopupAnchor = Element | PopupVirtualAnchor;

export type PopupOptions = {
	placement: Placement;
	distance: number;
	skidding: number;
	arrow: boolean;
	flipFallbackPlacements: Placement[] | undefined;
	shiftPadding: number;
	autoSize: 'horizontal' | 'both';
};

const flipPadding = 3;
const autoSizePadding = 3;
const arrowPadding = 10;

const staticSides = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' } as const;

function isPopoverOpen(el: HTMLElement): boolean {
	try {
		return el.matches(':popover-open');
	} catch {
		return false;
	}
}

export class PopupController implements ReactiveController {
	private readonly baseRef = createRef<HTMLElement>();
	private readonly bridgeRef = createRef<HTMLElement>();
	private readonly popupRef = createRef<HTMLElement>();
	private readonly arrowRef = createRef<HTMLElement>();

	private _active = false;
	private anchor: PopupAnchor | undefined;
	private cleanup: (() => void) | undefined;
	private generation = 0;
	private bridgeFrame: number | undefined;
	private optionsKey: string | undefined;
	private _currentPlacement: Placement | undefined;

	constructor(
		private readonly host: ReactiveControllerHost & HTMLElement,
		private readonly getOptions: () => PopupOptions,
		private readonly onReposition?: (placement: Placement) => void,
	) {
		host.addController(this);
	}

	get active(): boolean {
		return this._active;
	}
	set active(value: boolean) {
		if (value === this._active) return;

		this._active = value;
		if (value) {
			this.start();
		} else {
			this.stop();
		}
	}

	get currentPlacement(): Placement | undefined {
		return this._currentPlacement;
	}

	hostConnected(): void {
		if (this._active) {
			this.start();
		}
	}

	hostDisconnected(): void {
		this.stop();
	}

	hostUpdated(): void {
		const options = this.getOptions();
		const key = [
			options.placement,
			options.distance,
			options.skidding,
			options.arrow,
			options.flipFallbackPlacements?.join(' ') ?? '',
			options.shiftPadding,
			options.autoSize,
		].join('|');
		if (key === this.optionsKey) return;

		this.optionsKey = key;
		if (this._active) {
			this.reposition();
		}
	}

	setAnchor(anchor: PopupAnchor | undefined): void {
		if (anchor === this.anchor) return;

		this.anchor = anchor;
		if (!this._active) return;

		if (anchor == null) {
			this.stop();
			return;
		}

		const popupEl = this.popupRef.value;
		if (this.cleanup == null || popupEl == null) {
			this.start();
			return;
		}

		this.cleanup();
		this.generation++;
		this.cleanup = autoUpdate(anchor, popupEl, () => this.reposition());
	}

	reposition(): void {
		const anchor = this.anchor;
		const popupEl = this.popupRef.value;
		if (!this._active || anchor == null || popupEl == null) return;

		const options = this.getOptions();
		const arrowEl = options.arrow ? this.arrowRef.value : undefined;
		const generation = this.generation;

		const middleware = [
			offset({ mainAxis: options.distance, crossAxis: options.skidding }),
			flip({
				fallbackPlacements: options.flipFallbackPlacements?.length ? options.flipFallbackPlacements : undefined,
				fallbackStrategy: 'bestFit',
				padding: flipPadding,
			}),
			shift({ padding: options.shiftPadding }),
			size({
				padding: autoSizePadding,
				apply: ({ availableWidth, availableHeight }) => {
					const base = this.baseRef.value;
					if (base == null || generation !== this.generation) return;

					base.style.setProperty('--auto-size-available-width', `${availableWidth}px`);
					if (options.autoSize === 'both') {
						base.style.setProperty('--auto-size-available-height', `${availableHeight}px`);
					} else {
						base.style.removeProperty('--auto-size-available-height');
					}
				},
			}),
		];
		if (arrowEl != null) {
			middleware.push(arrow({ element: arrowEl, padding: arrowPadding }));
		}

		void computePosition(anchor, popupEl, {
			placement: options.placement,
			middleware: middleware,
			strategy: 'fixed',
		}).then(({ x, y, placement, middlewareData }) => {
			if (generation !== this.generation || !this._active) return;

			this._currentPlacement = placement;
			this.baseRef.value?.setAttribute('data-current-placement', placement);
			popupEl.style.left = `${x}px`;
			popupEl.style.top = `${y}px`;

			if (arrowEl != null) {
				const staticSide = staticSides[placement.split('-')[0] as keyof typeof staticSides];
				const arrowX = middlewareData.arrow?.x;
				const arrowY = middlewareData.arrow?.y;
				arrowEl.style.right = '';
				arrowEl.style.bottom = '';
				arrowEl.style.left = typeof arrowX === 'number' ? `${arrowX}px` : '';
				arrowEl.style.top = typeof arrowY === 'number' ? `${arrowY}px` : '';
				arrowEl.style[staticSide] = 'calc(var(--arrow-base-offset) - var(--arrow-size-diagonal))';
			}

			this.onReposition?.(placement);

			this.bridgeFrame ??= requestAnimationFrame(() => {
				this.bridgeFrame = undefined;
				this.updateHoverBridge();
			});
		});
	}

	render(options: { class: string; anchor: unknown; body: unknown }): TemplateResult {
		const { placement, arrow: hasArrow } = this.getOptions();
		return html`<div ${ref(this.baseRef)} part="base" class="popup-base ${options.class}" placement=${placement}>
			${options.anchor}
			<span ${ref(this.bridgeRef)} part="base__hover-bridge" class="popup__hover-bridge"></span>
			<div ${ref(this.popupRef)} popover="manual" part="base__popup" class="popup">
				${options.body}
				${
					hasArrow
						? html`<div
								${ref(this.arrowRef)}
								part="base__arrow"
								class="popup__arrow"
								role="presentation"
							></div>`
						: nothing
				}
			</div>
		</div>`;
	}

	private start(): void {
		const anchor = this.anchor;
		const popupEl = this.popupRef.value;
		if (!this._active || anchor == null || popupEl == null || !this.host.isConnected) return;

		if ('showPopover' in popupEl && !isPopoverOpen(popupEl)) {
			popupEl.showPopover();
		}

		popupEl.classList.add('popup--active');
		this.bridgeRef.value?.classList.add('popup__hover-bridge--visible');

		this.cleanup?.();
		this.cleanup = autoUpdate(anchor, popupEl, () => this.reposition());
	}

	private stop(): void {
		this.cleanup?.();
		this.cleanup = undefined;
		this.generation++;

		if (this.bridgeFrame != null) {
			cancelAnimationFrame(this.bridgeFrame);
			this.bridgeFrame = undefined;
		}

		const popupEl = this.popupRef.value;
		if (popupEl != null) {
			if ('hidePopover' in popupEl && isPopoverOpen(popupEl)) {
				popupEl.hidePopover();
			}
			popupEl.classList.remove('popup--active');
		}
		this.bridgeRef.value?.classList.remove('popup__hover-bridge--visible');

		const base = this.baseRef.value;
		if (base != null) {
			base.removeAttribute('data-current-placement');
			base.style.removeProperty('--auto-size-available-width');
			base.style.removeProperty('--auto-size-available-height');
		}

		this._currentPlacement = undefined;
	}

	private updateHoverBridge(): void {
		const anchor = this.anchor;
		const popupEl = this.popupRef.value;
		const base = this.baseRef.value;
		const placement = this._currentPlacement;
		if (this.cleanup == null || anchor == null || popupEl == null || base == null || placement == null) return;

		const anchorRect = anchor.getBoundingClientRect();
		const popupRect = popupEl.getBoundingClientRect();
		const isVertical = placement.startsWith('top') || placement.startsWith('bottom');

		let topLeftX: number;
		let topLeftY: number;
		let topRightX: number;
		let topRightY: number;
		let bottomLeftX: number;
		let bottomLeftY: number;
		let bottomRightX: number;
		let bottomRightY: number;

		if (isVertical) {
			if (anchorRect.top < popupRect.top) {
				topLeftX = anchorRect.left;
				topLeftY = anchorRect.bottom;
				topRightX = anchorRect.right;
				topRightY = anchorRect.bottom;
				bottomLeftX = popupRect.left;
				bottomLeftY = popupRect.top;
				bottomRightX = popupRect.right;
				bottomRightY = popupRect.top;
			} else {
				topLeftX = popupRect.left;
				topLeftY = popupRect.bottom;
				topRightX = popupRect.right;
				topRightY = popupRect.bottom;
				bottomLeftX = anchorRect.left;
				bottomLeftY = anchorRect.top;
				bottomRightX = anchorRect.right;
				bottomRightY = anchorRect.top;
			}
		} else if (anchorRect.left < popupRect.left) {
			topLeftX = anchorRect.right;
			topLeftY = anchorRect.top;
			topRightX = popupRect.left;
			topRightY = popupRect.top;
			bottomLeftX = anchorRect.right;
			bottomLeftY = anchorRect.bottom;
			bottomRightX = popupRect.left;
			bottomRightY = popupRect.bottom;
		} else {
			topLeftX = popupRect.right;
			topLeftY = popupRect.top;
			topRightX = anchorRect.left;
			topRightY = anchorRect.top;
			bottomLeftX = popupRect.right;
			bottomLeftY = popupRect.bottom;
			bottomRightX = anchorRect.left;
			bottomRightY = anchorRect.bottom;
		}

		base.style.setProperty('--hover-bridge-top-left-x', `${topLeftX}px`);
		base.style.setProperty('--hover-bridge-top-left-y', `${topLeftY}px`);
		base.style.setProperty('--hover-bridge-top-right-x', `${topRightX}px`);
		base.style.setProperty('--hover-bridge-top-right-y', `${topRightY}px`);
		base.style.setProperty('--hover-bridge-bottom-left-x', `${bottomLeftX}px`);
		base.style.setProperty('--hover-bridge-bottom-left-y', `${bottomLeftY}px`);
		base.style.setProperty('--hover-bridge-bottom-right-x', `${bottomRightX}px`);
		base.style.setProperty('--hover-bridge-bottom-right-y', `${bottomRightY}px`);
	}
}
