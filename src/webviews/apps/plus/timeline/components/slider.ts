import * as l10n from '@vscode/l10n';
import { css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { GlElement } from '@gitlens/components/components/element.js';
import { cspStyleMap } from '@gitlens/components/cspStyleMap.directive.js';
import type { TimelineDatum } from '../../../../plus/timeline/protocol.js';
import '@gitlens/components/components/overlays/popover.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-chart-slider': GlChartSlider;
	}

	interface GlobalEventHandlersEventMap {
		'gl-slider-change': CustomEvent<SliderChangeEventDetail>;
	}
}

const thumbSize = 16;

@customElement('gl-chart-slider')
export class GlChartSlider extends GlElement {
	static readonly tagName = 'gl-chart-slider';

	static override styles = css`
		:host {
			--slider-track-size: 3px;
			--slider-thumb-size: 16px;
			--slider-track-color: color-mix(in srgb, var(--vscode-foreground) 20%, transparent);
			--slider-indicator-color: var(--gl-color-action-primary-bg-hover);

			display: block;
		}

		.slider-container {
			position: relative;
			width: 100%;
			padding-bottom: var(--gl-space-4);
		}

		.slider-container::before {
			position: absolute;
			inset-inline: 0;
			top: calc((var(--slider-thumb-size) - var(--slider-track-size)) / 2);
			box-sizing: border-box;
			height: var(--slider-track-size);
			content: '';
			background: var(--slider-track-color);
			border: var(--gl-border-width) solid var(--gl-color-border-contrast, transparent);
			border-radius: var(--slider-track-size);
		}

		:host([shift]) .slider-container::before {
			background:
				linear-gradient(
					to right,
					transparent var(--slider-from),
					var(--slider-indicator-color) var(--slider-from)
				),
				var(--slider-track-color);
		}

		gl-popover {
			display: block;
			width: 100%;
			--gl-popover-anchor-width: 100%;
			--gl-popover-anchor-overflow: visible;
		}

		/* KEEP: the input overhangs the visible track by half a thumb so the thumb centre reaches both track ends */
		input {
			position: relative;
			display: block;
			width: calc(100% + var(--slider-thumb-size));
			height: var(--slider-thumb-size);
			margin: 0;
			margin-inline: calc(var(--slider-thumb-size) / -2);
			appearance: none;
			cursor: pointer;
			background: transparent;
		}

		input:focus-visible {
			outline: none;
		}

		input::-webkit-slider-runnable-track {
			height: var(--slider-track-size);
			background: transparent;
		}

		input::-moz-range-track {
			height: var(--slider-track-size);
			background: transparent;
		}

		input::-webkit-slider-thumb {
			box-sizing: border-box;
			width: var(--slider-thumb-size);
			height: var(--slider-thumb-size);
			margin-block-start: calc((var(--slider-track-size) - var(--slider-thumb-size)) / 2);
			appearance: none;
			cursor: pointer;
			background-color: var(--vscode-foreground);
			border: 2px solid var(--vscode-editor-background);
			border-radius: 50%;
		}

		input::-moz-range-thumb {
			box-sizing: border-box;
			width: var(--slider-thumb-size);
			height: var(--slider-thumb-size);
			cursor: pointer;
			background-color: var(--vscode-foreground);
			border: 2px solid var(--vscode-editor-background);
			border-radius: 50%;
		}

		input:focus-visible::-webkit-slider-thumb {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 1px;
		}

		input:focus-visible::-moz-range-thumb {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 1px;
		}
	`;

	@state()
	private _value: number = 0;
	private _max: number = 0;
	private _min: number = 0;

	private _data: TimelineDatum[] | undefined;
	get data() {
		return this._data;
	}
	@property({ type: Array })
	set data(value: TimelineDatum[] | undefined) {
		if (this._data === value) return;

		this._data = value;

		this._min = 0;
		this._max = (value?.length ?? 1) - 1;
		// KEEP: snap to max (working tree) on data change; the chart auto-selects the latest commit
		this._value = this._max;
	}

	private _shift: boolean = false;
	get shift() {
		return this._shift;
	}
	@property({ type: Boolean })
	set shift(value: boolean) {
		this._shift = value;
	}

	get value() {
		return this.data?.[this._value];
	}

	@query('input')
	private _slider!: HTMLInputElement;

	@state()
	private _tooltipOpen = false;

	@state()
	private _anchor: { getBoundingClientRect: () => DOMRect } | undefined;

	override disconnectedCallback(): void {
		this.removeWindowDragListeners();
		super.disconnectedCallback?.();
	}

	override render() {
		const range = this._max - this._min;
		const ratio = range > 0 ? Math.min(Math.max((this._value - this._min) / range, 0), 1) : 0;
		const datum = this.data?.[this._value];

		return html`<div class="slider-container" style=${cspStyleMap({ '--slider-from': `${ratio * 100}%` })}>
			<gl-popover
				trigger="manual"
				placement="top"
				.anchor=${this._anchor}
				?open=${this._tooltipOpen}
				@gl-popover-hide=${this.handlePopoverHide}
			>
				<input
					slot="anchor"
					id="slider"
					type="range"
					dir="ltr"
					min=${this._min}
					max=${this._max}
					step="1"
					.value=${String(this._value)}
					aria-valuetext=${datum != null ? new Date(datum.date).toLocaleString() : ''}
					@change=${this.handleSliderInput}
					@input=${this.handleSliderInput}
					@pointerdown=${this.handleDragStart}
					@pointerup=${this.handleDragEnd}
					@pointercancel=${this.handleDragEnd}
					@pointerenter=${this.handleShowTooltip}
					@pointermove=${this.handleShowTooltip}
					@pointerleave=${this.handleHideTooltip}
					@focus=${this.handleFocus}
					@blur=${this.handleHideTooltip}
				/>
				<span slot="content">${l10n.t('Hold Shift to Compare with Working Tree')}</span>
			</gl-popover>
		</div>`;
	}

	private _dragging = false;

	// SEE: isVirtualElement in @awesome.me/webawesome 3.12 chunk.64OG2H45.js ignores a virtual anchor that has a contextElement
	private createAnchor(): NonNullable<typeof this._anchor> {
		const slider = this._slider;
		return {
			getBoundingClientRect: () => {
				const rect = slider.getBoundingClientRect();
				const range = slider.max !== slider.min ? Number(slider.max) - Number(slider.min) : 1;
				const ratio = Math.min(Math.max((slider.valueAsNumber - Number(slider.min)) / range, 0), 1);
				const x = rect.left + ratio * Math.max(rect.width - thumbSize, 0);
				return new DOMRect(x, rect.top, thumbSize, rect.height);
			},
		};
	}

	private handleShowTooltip = () => {
		if (this._slider == null) return;

		this._anchor = this.createAnchor();
		this._tooltipOpen = true;
	};

	private handleHideTooltip = () => {
		if (this._dragging) return;

		this._tooltipOpen = false;
	};

	private handleFocus = () => {
		if (this._slider?.matches(':focus-visible')) {
			this.handleShowTooltip();
		}
	};

	private handlePopoverHide = () => {
		this._tooltipOpen = false;
	};

	private handleDragStart = () => {
		this._dragging = true;
		window.addEventListener('pointerup', this.handleDragEnd);
		window.addEventListener('pointercancel', this.handleDragEnd);
		this.handleShowTooltip();
	};

	private removeWindowDragListeners() {
		window.removeEventListener('pointerup', this.handleDragEnd);
		window.removeEventListener('pointercancel', this.handleDragEnd);
	}

	private handleDragEnd = () => {
		this.removeWindowDragListeners();
		if (!this._dragging) return;

		this._dragging = false;
		// KEEP: always emit interim:false on release; a drag back to the same value fires no native change and the chart would stay in scrub mode
		if (!this.data?.length || this._slider == null) return;

		const index = this._slider.valueAsNumber;
		const datum = this.data[index];
		if (datum == null) return;

		this.emit('gl-slider-change', { date: new Date(datum.date), shift: this.shift, interim: false });
		if (!this._slider.matches(':hover')) {
			this._tooltipOpen = false;
		}
	};

	select(id: string): void;
	select(date: Date): void;
	select(idOrDate: string | Date) {
		let index;
		if (typeof idOrDate === 'string') {
			index = this.data?.findIndex(d => d.sha === idOrDate);
		} else {
			const isoDate = idOrDate.toISOString();
			index = this.data?.findIndex(d => d.date === isoDate);
		}
		if (index == null || index === -1) return;

		this._value = index;
	}

	private handleSliderInput(e: Event) {
		if (!this.data?.length) return;

		const index = (e.target as HTMLInputElement).valueAsNumber;
		const datum = this.data[index];
		if (datum == null) return;

		this._value = index;
		if (e.type === 'input' && this._tooltipOpen) {
			this._anchor = this.createAnchor();
		}

		const date = new Date(datum.date);
		this.emit('gl-slider-change', { date: date, shift: this.shift, interim: e.type === 'input' });
	}
}

export interface SliderChangeEventDetail {
	date: Date;
	shift: boolean;
	/** True for `input` events fired while dragging; false for the final `change`/`click`. */
	interim: boolean;
}
