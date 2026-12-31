import type { PropertyValueMap } from 'lit';
import { css, html, LitElement } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { boxSizingBase } from '@gitlens/components/components/styles/lit/base.css.js';

@customElement('menu-item')
export class MenuItem extends LitElement {
	static override styles = [
		boxSizingBase,
		css`
			:host {
				display: block;
				height: auto;
				padding: 0 var(--gl-space-6);
				font-family: inherit;
				line-height: 2.2rem;
				color: var(--vscode-menu-foreground);
				text-align: start;
				cursor: pointer;
				background-color: var(--vscode-menu-background);
				border: none;
				border-radius: var(--menu-item-radius, var(--gl-radius-sm));
				-webkit-font-smoothing: auto;
				--gl-menu-item-active-bg: color-mix(
					in oklch,
					var(--vscode-menu-selectionBackground) 50%,
					var(--vscode-menu-background)
				);

				/* KEEP: themes outside high contrast set menu.selectionBorder too; the 0% mix is what gates it */
				--_gl-menu-item-focus-outline: var(--gl-border-width) solid
					color-mix(in srgb, var(--vscode-contrastActiveBorder) 0%, var(--vscode-menu-selectionBorder));
			}

			:host([role='option']:hover:not([aria-selected='true'])),
			:host([role='option']:focus-visible:not([aria-selected='true'])) {
				color: var(--vscode-menu-selectionForeground);
				background-color: var(--gl-menu-item-active-bg, var(--vscode-list-hoverBackground));
			}

			/* KEEP: no fallback on contrastActiveBorder, which only high contrast sets */
			:host([aria-selected='true']:not(:focus-visible)) {
				outline: var(--gl-border-width) dotted var(--vscode-contrastActiveBorder);
				outline-offset: -0.1rem;
			}

			:host([role='option']:hover:not([aria-selected='true'])),
			:host([aria-selected='true']:hover:not(:focus-visible)) {
				outline: var(--gl-border-width) dashed var(--vscode-contrastActiveBorder);
				outline-offset: -0.1rem;
			}

			:host([role='option']:focus-visible:not([aria-selected='true'])) {
				outline: var(--_gl-menu-item-focus-outline, none);
				outline-offset: -0.1rem;
			}

			/* KEEP: revert leaves the browser's own focus ring outside high contrast */
			:host([aria-selected='true']:focus-visible) {
				outline: var(--_gl-menu-item-focus-outline, revert);
			}

			:host([disabled]) {
				pointer-events: none;
				cursor: default;
				opacity: 0.5;
			}

			:host([aria-selected='true']) {
				color: var(--vscode-menu-selectionForeground);
				background-color: var(--vscode-menu-selectionBackground);
				opacity: 1;
			}

			:host([href]) {
				padding-inline: 0;
			}

			a {
				display: block;
				padding: 0 var(--gl-space-6);
				color: inherit;
				text-decoration: none;
			}
		`,
	];

	@property({ type: Boolean, reflect: true })
	disabled = false;

	@property({ reflect: true })
	href?: string;

	@property({ reflect: true })
	// oxlint-disable-next-line lit/no-native-attributes
	override role = 'option';

	updateInteractiveState(): void {
		this.tabIndex = this.disabled ? -1 : this.role === 'option' ? 0 : -1;
	}

	protected override updated(changedProperties: PropertyValueMap<any> | Map<PropertyKey, unknown>): void {
		if (changedProperties.has('disabled') || changedProperties.has('role')) {
			this.updateInteractiveState();
		}
	}

	override connectedCallback(): void {
		super.connectedCallback?.();
		this.addEventListener('keydown', this.onKeydown);
	}

	override disconnectedCallback(): void {
		this.removeEventListener('keydown', this.onKeydown);
		super.disconnectedCallback?.();
	}

	private readonly onKeydown = (e: KeyboardEvent): void => {
		if (this.disabled) return;
		if (e.target !== this) return;
		if (e.key !== 'Enter' && e.key !== ' ') return;
		// KEEP: let the inner link activate natively; a synthetic anchor click inside shadow DOM navigates the webview frame
		if (this.href && e.composedPath()[0] instanceof HTMLAnchorElement) return;

		e.preventDefault();
		this.click();
	};

	override render(): unknown {
		if (this.href) {
			return html`<a href=${this.href}><slot></slot></a>`;
		}
		return html`<slot></slot>`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'menu-item': MenuItem;
	}
}
