import { css, html, LitElement } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/tooltip.js';

export interface GraphModeSwitcherItem {
	key: string;
	icon: string;
	label: string;
	disabled?: boolean;
	disabledLabel?: string;
}

export interface GraphModeSwitcherChangeDetail {
	key: string;
}

@customElement('gl-graph-mode-switcher')
export class GlGraphModeSwitcher extends LitElement {
	static override styles = css`
		:host {
			display: inline-flex;
			gap: var(--gl-space-2);
			align-items: center;
			padding: var(--gl-space-2);
			background: var(--vscode-editorWidget-background, transparent);
			border-radius: var(--gl-radius-sm);
		}

		.group {
			display: contents;
		}

		.item {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			padding: var(--gl-space-4) var(--gl-space-6);
			font: inherit;
			color: var(--vscode-descriptionForeground);
			appearance: none;
			cursor: pointer;
			background: none;
			border: var(--gl-border-width) solid transparent;
			border-radius: var(--gl-radius-sm);
			--code-icon-size: 1.6rem;
		}

		.item:hover:not(:disabled) {
			color: var(--vscode-foreground);
			background: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		.item:not(:disabled, :focus-visible):hover {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.item[aria-pressed='true'] {
			color: var(--vscode-button-foreground, var(--vscode-foreground));
			background: var(--vscode-button-background);
			/* KEEP: contrastActiveBorder is set only in high-contrast themes, where the button background matches the header */
			border-color: var(--vscode-contrastActiveBorder, var(--vscode-button-background));
		}

		:host-context(.vscode-high-contrast) .item[aria-pressed='true'] {
			border-style: dashed;
		}

		.item[aria-pressed='true']:hover {
			background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
		}

		.item:focus-visible {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 1px;
		}

		.item:disabled {
			cursor: not-allowed;
			opacity: 0.45;
		}
	`;

	@property({ attribute: false })
	items: readonly GraphModeSwitcherItem[] = [];

	@property()
	active: string | undefined;

	@property()
	label = '';

	focusItem(key: string): void {
		const index = this.items.findIndex(i => i.key === key);
		this.renderRoot.querySelectorAll('button')[index]?.focus();
	}

	private select(key: string): void {
		if (key === this.active) return;

		this.dispatchEvent(
			new CustomEvent<GraphModeSwitcherChangeDetail>('gl-graph-mode-switcher-change', { detail: { key: key } }),
		);
	}

	override render(): unknown {
		return html`<div role="group" aria-label=${this.label} class="group">
			${this.items.map(
				item =>
					html`<gl-tooltip
						placement="bottom"
						content=${item.disabled ? (item.disabledLabel ?? item.label) : item.label}
						.distance=${6}
					>
						<button
							class="item"
							aria-pressed=${item.key === this.active ? 'true' : 'false'}
							aria-label=${item.label}
							?disabled=${item.disabled === true}
							@click=${() => this.select(item.key)}
						>
							<code-icon aria-hidden="true" icon=${item.icon}></code-icon>
						</button>
					</gl-tooltip>`,
			)}
		</div>`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-mode-switcher': GlGraphModeSwitcher;
	}

	interface GlobalEventHandlersEventMap {
		'gl-graph-mode-switcher-change': CustomEvent<GraphModeSwitcherChangeDetail>;
	}
}
