import { html, LitElement } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { cspStyleMap } from '@gitlens/components/cspStyleMap.directive.js';
import { sliderStyles } from './slider.css.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-slider']: GlSlider;
	}
}

/**
 * A single-value numeric slider built on a native `<input type="range">`, themed for VS Code.
 *
 * Shows the current value (with an optional `unit` suffix) beside the track —
 * the value text is presentational; the slider itself announces its value.
 *
 * Events: `gl-input-value` fires continuously while dragging (drive live previews
 * from it); `gl-change-value` fires once the value is committed (persist from it).
 */
@customElement('gl-slider')
export class GlSlider extends LitElement {
	static override shadowRootOptions: ShadowRootInit = {
		...LitElement.shadowRootOptions,
		delegatesFocus: true,
	};

	static override styles = sliderStyles;

	@query('input')
	private sliderElement!: HTMLInputElement;

	@property({ type: Number })
	value: number = 0;

	@property({ type: Number })
	min: number = 0;

	@property({ type: Number })
	max: number = 100;

	@property({ type: Number })
	step: number = 1;

	@property({ type: Boolean, reflect: true })
	disabled: boolean = false;

	/** Accessible name for the slider. */
	@property({ type: String })
	label?: string;

	/** Suffix appended to the displayed value (e.g. 'px', ' days'). */
	@property({ type: String })
	unit: string = '';

	private handleInput(e: Event) {
		e.stopPropagation();
		this.value = (e.target as HTMLInputElement).valueAsNumber;

		this.dispatchEvent(new CustomEvent('gl-input-value', { bubbles: true, composed: true }));
	}

	private handleChange(e: Event) {
		e.stopPropagation();
		this.value = (e.target as HTMLInputElement).valueAsNumber;

		this.dispatchEvent(new CustomEvent('gl-change-value', { bubbles: true, composed: true }));
		this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
	}

	override render(): unknown {
		const range = this.max - this.min;
		const fill = range > 0 ? Math.min(Math.max(((this.value - this.min) / range) * 100, 0), 100) : 0;

		return html`<input
				type="range"
				style=${cspStyleMap({ '--slider-fill': `${fill}%` })}
				.value=${String(this.value)}
				min=${this.min}
				max=${this.max}
				step=${this.step}
				?disabled=${this.disabled}
				aria-label=${ifDefined(this.label)}
				aria-valuetext=${`${this.value}${this.unit}`}
				@input=${this.handleInput}
				@change=${this.handleChange}
			/>
			<span class="value" aria-hidden="true">${this.value}${this.unit}</span>`;
	}

	override focus(options?: FocusOptions): void {
		this.sliderElement?.focus(options);
	}

	override blur(): void {
		this.sliderElement?.blur();
	}
}
