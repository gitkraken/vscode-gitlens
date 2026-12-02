import { css } from 'lit';
import { elevatedSurface } from '@gitlens/components/components/styles/lit/elevation.css.js';

export const selectStyles = css`
	:host {
		--gl-select-padding-inline: var(--gl-space-4);

		display: inline-grid;
		width: 100%;
		vertical-align: middle;
	}

	select,
	[part~='expand-icon'] {
		grid-area: 1 / 1;
	}

	select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		min-height: auto;
		padding-block: 1px;
		padding-inline: var(--gl-select-padding-inline) calc(var(--gl-select-padding-inline) + 16px + var(--gl-space-4));
		margin: 0;
		text-overflow: ellipsis;
		font-family: var(--vscode-font-family);
		font-size: inherit;
		line-height: 1.35;
		color: var(--gl-select-foreground, var(--vscode-dropdown-foreground));
		appearance: none;
		cursor: pointer;
		background-color: var(--gl-select-background, var(--vscode-dropdown-background));
		border: var(--gl-border-width) solid var(--gl-select-border-color, var(--vscode-dropdown-border));
		border-radius: 3px;
	}

	select:focus {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -1px;
	}

	select:open {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -1px;
	}

	select:disabled {
		color: var(--vscode-disabledForeground);
		cursor: not-allowed;
		background-color: var(--vscode-input-background);
		opacity: 0.6;
	}

	[part~='expand-icon'] {
		place-self: center end;
		margin-inline-end: calc(var(--gl-select-padding-inline) + var(--gl-border-width));
		font: normal normal normal 16px / 1 codicon;
		color: var(--vscode-foreground);
		pointer-events: none;
		user-select: none;
		text-rendering: auto;
		-webkit-font-smoothing: antialiased;
		transition: rotate var(--gl-duration-fast) var(--gl-ease-out);
	}

	select:open + [part~='expand-icon'] {
		rotate: 180deg;
	}

	[part~='expand-icon']::before {
		content: '\\eab4';
	}

	select:disabled + [part~='expand-icon'] {
		opacity: 0.6;
	}

	@supports (appearance: base-select) {
		select,
		::picker(select) {
			appearance: base-select;
		}

		select {
			align-items: center;
		}

		select::picker-icon {
			display: none;
		}

		::picker(select) {
			--gl-elevation: var(--gl-shadow-popover);
			--gl-elevation-border-color: var(--vscode-dropdown-border);

			max-block-size: none;
			padding: var(--gl-space-4) 0;
			/* KEEP: opens below whenever the whole list fits; the UA's most-block-size flips at mid-view (#6451) */
			position-try-order: normal;
			position-try-fallbacks:
				flip-block,
				--gl-select-scroll,
				--gl-select-scroll flip-block;
			color: var(--vscode-dropdown-foreground);
			scrollbar-color: var(--vscode-scrollbarSlider-background) transparent;
			background-color: var(--vscode-dropdown-background);
			border-radius: var(--gl-radius-sm);

			${elevatedSurface}
		}

		@position-try --gl-select-scroll {
			/* KEEP: rejects the smaller side, so a list that fits neither side scrolls on the larger one */
			min-block-size: calc(50vh - anchor-size(self-block) / 2);
			max-block-size: 100%;
		}

		option {
			min-block-size: auto;
			padding: var(--gl-select-option-padding, 4px 8px);
			font: inherit;
			line-height: 1.35;
			color: var(--vscode-dropdown-foreground);
			cursor: pointer;
			outline: none;
			background-color: transparent;
		}

		option::checkmark {
			display: none;
		}

		option:hover {
			color: var(--gl-select-option-hover-color, var(--vscode-list-hoverForeground));
			background-color: var(--gl-select-option-hover-bg, var(--vscode-list-hoverBackground));
		}

		option:checked {
			color: var(--gl-select-option-selected-color, var(--vscode-list-activeSelectionForeground));
			background-color: var(--gl-select-option-selected-bg, var(--vscode-list-activeSelectionBackground));
		}

		option:focus {
			color: var(--gl-select-option-focus-color, var(--vscode-list-activeSelectionForeground));
			outline: var(--gl-border-width) dotted var(--vscode-contrastActiveBorder, transparent);
			outline-offset: -1px;
			background-color: var(--gl-select-option-focus-bg, var(--vscode-list-activeSelectionBackground));
		}

		option:disabled {
			color: var(--vscode-disabledForeground);
			cursor: not-allowed;
			opacity: 0.6;
		}
	}
`;
