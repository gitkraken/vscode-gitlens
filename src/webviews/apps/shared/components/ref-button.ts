import * as l10n from '@vscode/l10n';
import { css, html, LitElement } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import type { GitReference } from '@gitlens/git/models/reference.js';
import { pickerIconStyles, refButtonBaseStyles } from './ref.css.js';
import './button.js';
import './ref-name.js';

@customElement('gl-ref-button')
export class GlRefButton extends LitElement {
	static override styles = [
		refButtonBaseStyles,
		css`
			:host {
				--font-weight: normal;

				/* Use grid to force the min-content contribution of this host to 0,
  then apply a configurable floor at icon + chevron + padding.
 Without grid minmax(0, 1fr), the host's min-content resolves to
 the full label width due to white-space: nowrap inside. */
				display: grid;
				grid-template-columns: minmax(0, 1fr);
				min-width: var(--gl-ref-button-min-width, 3.6rem);
			}

			gl-button {
				min-width: 0;
				max-width: 100%;
			}

			gl-ref-name:not([icon]) {
				padding-inline-start: var(--gl-space-2);
			}
		`,
		pickerIconStyles,
	];

	/** Forwarded onto the inner `gl-button`'s focusable control — see `GlButton.ariaLabel`. Overrides the
	 *  default accessible name (otherwise derived from the visible label / tooltip slot content). */
	@property({ type: String, attribute: 'aria-label' })
	override ariaLabel: string | null = null;

	@property({ type: Boolean, reflect: true })
	disabled = false;

	@property({ type: String, reflect: true })
	href?: string;

	@property({ type: Boolean, reflect: true })
	icon = false;

	@property({ type: Object })
	ref?: GitReference;

	@property({ type: Number })
	size: number = 16;

	@property({ type: Boolean })
	worktree = false;

	override render(): unknown {
		return html`<gl-button
			part="button"
			appearance="toolbar"
			href=${ifDefined(this.href)}
			?disabled=${this.disabled}
			aria-label=${ifDefined(this.ariaLabel ?? undefined)}
			truncate
			>${
				this.ref == null
					? html`<slot name="empty">${l10n.t('<missing>')}</slot>`
					: html`<gl-ref-name
							part="label"
							?icon=${this.icon}
							.ref=${this.ref}
							.size=${this.size}
							?worktree=${this.worktree}
						></gl-ref-name>`
			}<code-icon slot="suffix" class="picker-icon" icon="chevron-down" size="10"></code-icon
			><slot name="tooltip" slot="tooltip"></slot
		></gl-button>`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-ref-button': GlRefButton;
	}
}
