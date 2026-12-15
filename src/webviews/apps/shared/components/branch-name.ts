import type { TemplateResult } from 'lit';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import '@gitlens/components/components/codeIcon.js';

@customElement('gl-branch-name')
export class GlBranchName extends LitElement {
	static override styles = css`
		:host {
			display: inline-flex;
			align-items: baseline;
			min-width: 0;
			max-width: 100%;
			margin-inline: var(--gl-space-2);
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		:host([appearance='pill']) {
			padding: 0.1rem 0.6rem;
			color: var(--gl-branch-color, var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, #4ec9b0));
			background-color: color-mix(
				in srgb,
				var(--gl-branch-color, var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, #4ec9b0)) 15%,
				transparent
			);
			border-radius: var(--gl-radius-sm);
		}

		:host([appearance='button']) {
			padding: var(--gl-space-2) var(--gl-space-4);
			font-size: var(--gl-font-base);
			color: var(--gl-branch-color, var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, inherit));
			cursor: pointer;
			border-radius: var(--gl-radius-sm);
		}

		:host([appearance='button']:hover) {
			background: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		:host([appearance='button']:hover:not(:focus-visible)) {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		:host([appearance='button']:focus-visible) {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 2px;
		}

		:host(:focus:not([appearance='button'])) {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 2px;
		}

		.icon {
			align-self: center;
			margin-inline-end: 0.3rem;
		}

		.label {
			/* Block-level box (default span is inline → text-overflow is ignored). flex 1 1 auto
   lets the label both grow into available space and shrink when the parent narrows;
   min-width: 0 unlocks shrinking past intrinsic content size. */
			display: block;
			flex: 1 1 auto;
			min-width: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			font-weight: var(--gl-font-weight-semibold);
			white-space: nowrap;
		}

		.chevron {
			flex-shrink: 0;
			align-self: center;
			margin-inline-start: var(--gl-space-2);
		}
	`;

	@property({ reflect: true })
	appearance?: 'pill' | 'button';

	@property({ type: String })
	name?: string;

	@property({ type: Number })
	size: number = 12;

	@property({ type: Boolean })
	worktree = false;

	@property({ type: Boolean })
	chevron = false;

	@property()
	icon?: string;

	override connectedCallback(): void {
		super.connectedCallback?.();
		this.addEventListener('keydown', this.onKeydown);
	}

	override disconnectedCallback(): void {
		this.removeEventListener('keydown', this.onKeydown);
		super.disconnectedCallback?.();
	}

	override updated(changedProperties: Map<string, unknown>): void {
		if (changedProperties.has('appearance')) {
			if (this.appearance === 'button') {
				this.setAttribute('role', 'button');
				if (!this.hasAttribute('tabindex')) {
					this.setAttribute('tabindex', '0');
				}
			} else {
				if (this.getAttribute('role') === 'button') {
					this.removeAttribute('role');
				}
				if (this.getAttribute('tabindex') === '0') {
					this.removeAttribute('tabindex');
				}
			}
		}
	}

	private readonly onKeydown = (e: KeyboardEvent): void => {
		if (this.appearance !== 'button') return;

		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			this.click();
		}
	};

	override render(): unknown {
		const icon = this.icon ?? (this.worktree ? 'gl-worktree' : 'git-branch');
		return html`<code-icon class="icon" icon="${icon}" size="${this.size}"></code-icon
			><span class="label" dir="auto">${this.name ?? '<missing>'}</span>${
				this.chevron ? html`<code-icon class="chevron" icon="chevron-down" size="12"></code-icon>` : nothing
			}`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-branch-name': GlBranchName;
	}
}

export function renderBranchName(name: string | undefined, worktree?: boolean): TemplateResult {
	return html`<gl-branch-name .name=${name} .size=${12} ?worktree=${worktree ?? false}></gl-branch-name>`;
}
