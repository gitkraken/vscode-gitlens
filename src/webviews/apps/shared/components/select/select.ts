import type { PropertyValues } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { selectStyles } from './select.css.js';

export interface SelectOption {
	value: string;
	label: string;
	disabled?: boolean;
}

declare global {
	interface HTMLElementTagNameMap {
		['gl-select']: GlSelect;
	}
}

const supportsOpenPseudoClass = CSS.supports('selector(:open)');

@customElement('gl-select')
export class GlSelect extends LitElement {
	static override shadowRootOptions: ShadowRootInit = {
		...LitElement.shadowRootOptions,
		delegatesFocus: true,
	};

	static override styles = selectStyles;

	@query('select')
	private selectElement!: HTMLSelectElement;

	@property({ type: String })
	value: string = '';

	@property({ type: Boolean, reflect: true })
	disabled: boolean = false;

	@property({ type: String })
	label?: string;

	@property({ type: Array })
	options: SelectOption[] = [];

	protected override updated(changedProperties: PropertyValues<this>): void {
		super.updated(changedProperties);

		if (
			(changedProperties.has('value') || changedProperties.has('options')) &&
			this.selectElement.value !== this.value
		) {
			this.selectElement.value = this.value;
		}
	}

	private handleChange(e: Event) {
		this.value = (e.target as HTMLSelectElement).value;

		this.dispatchEvent(
			new CustomEvent('gl-change-value', {
				detail: { value: this.value },
				bubbles: true,
				composed: true,
			}),
		);
		this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
	}

	private handleKeydown(e: KeyboardEvent) {
		// KEEP: an open picker owns Escape; ancestors that treat Escape as "leave the control" must not see it
		if (e.key === 'Escape' && supportsOpenPseudoClass && this.selectElement.matches(':open')) {
			e.stopPropagation();
		}
	}

	override render(): unknown {
		return html`<select
				part="combobox"
				aria-label=${ifDefined(this.label || undefined)}
				?disabled=${this.disabled}
				@change=${this.handleChange}
				@keydown=${this.handleKeydown}
			>
				${this.options.map(
					o =>
						html`<option
							value=${o.value}
							?disabled=${o.disabled ?? false}
							?selected=${o.value === this.value}
						>
							${o.label}
						</option>`,
				)}</select
			><span part="expand-icon" aria-hidden="true"></span>`;
	}

	override focus(options?: FocusOptions): void {
		this.selectElement?.focus(options);
	}

	override blur(): void {
		this.selectElement?.blur();
	}
}
