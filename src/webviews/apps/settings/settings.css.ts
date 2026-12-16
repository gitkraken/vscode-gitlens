import { css } from 'lit';
import { focusableBaseStyles, focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase } from '@gitlens/components/components/styles/lit/base.css.js';

export const settingsAppStyles = [
	boxSizingBase,
	focusableBaseStyles,
	css`
		:host {
			display: block;
			height: 100vh;
			font-family: var(--vscode-font-family);
			color: var(--color-foreground);
		}

		.app {
			display: flex;
			flex-direction: column;
			height: 100%;

			/* Lets the header respond to the panel width, not the viewport */
			container: settings-app / inline-size;
		}

		.header {
			display: flex;
			flex: none;
			gap: var(--gl-space-16);
			align-items: center;
			justify-content: space-between;
			padding: 1.2rem 1.8rem;
			border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
		}

		.header__brand {
			display: flex;
			gap: 0.9rem;
			align-items: center;

			gitlens-logo-circle {
				width: 2rem;
				height: 2rem;
				/* The logo renders a fixed 46px SVG; scale it from the top-left to fill the 2rem box. */
				transform: scale(calc(20 / 46));
				transform-origin: top left;

				&:dir(rtl) {
					transform-origin: top right;
				}
			}
		}

		.header__title {
			margin: 0;
			font-size: var(--gl-font-xl);
			font-weight: var(--gl-font-weight-semibold);
			line-height: 1;
			white-space: nowrap;
		}

		.header__version {
			font-size: 1.05rem;
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
			text-decoration: none;
		}

		.header__version:hover,
		.header__version:focus-visible {
			color: var(--gl-color-action-link-fg);
			text-decoration: underline;
		}

		.header__search {
			position: relative;
			flex: 1;
			max-width: 42rem;
		}

		.header__search > code-icon {
			position: absolute;
			inset-inline-start: 1rem;
			top: 50%;
			color: var(--vscode-descriptionForeground);
			pointer-events: none;
			transform: translateY(-50%);
		}

		.header__search input {
			width: 100%;
			padding: 0.7rem 3rem;
			font-family: var(--vscode-font-family);
			font-size: 1.25rem;
			color: var(--vscode-input-foreground);
			outline: none;
			background-color: var(--vscode-input-background);
			border: var(--gl-border-width) solid var(--vscode-input-border, transparent);
			border-radius: var(--gl-input-border-radius);
			unicode-bidi: plaintext;
		}

		.header__search input::placeholder {
			color: var(--vscode-input-placeholderForeground);
		}

		.header__search input:focus {
			${focusOutline}
		}

		/* Hide the UA-drawn "x" and render our own clear, matching gl-search-input's affordance */
		.header__search input::-webkit-search-cancel-button {
			display: none;
		}

		.header__search-clear {
			position: absolute;
			inset-block-start: 50%;
			inset-inline-end: 0.4rem;
			display: inline-flex;
			align-items: center;
			transform: translateY(-50%);
		}

		.header__scope {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			font-size: 1.2rem;
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}

		/* Narrow panel: drop the search onto its own full-width line below the title/scope row (ordered last so the title + scope share the first row) */
		@container settings-app (max-width: 768px) {
			.header {
				flex-wrap: wrap;
			}

			.header__search {
				flex-basis: 100%;
				order: 1;
				max-width: none;
			}
		}

		.body {
			flex: 1;
			min-height: 0;
		}

		/* Initial-load gate — mirrors the two-pane layout so the real UI doesn't shift in */
		.body--loading {
			display: flex;
			overflow: clip;
		}

		.body--loading__nav {
			flex: none;
			width: 24rem;
			padding: 1.6rem 1.4rem;
			background-color: var(--gl-color-surface-aside);
			border-inline-end: var(--gl-border-width) solid var(--gl-color-border-aside);
		}

		.body--loading__detail {
			flex: 1;
			max-width: 64rem;
			padding: 2rem 2.6rem;
		}

		/* Bootstrap failure — persists even if the error banner is dismissed */
		.body--error {
			display: flex;
			gap: var(--gl-space-8);
			align-items: flex-start;
			padding: 2.4rem 2.6rem;
			font-size: 1.3rem;
			line-height: 1.5;
		}

		.body--error code-icon {
			flex: none;
			margin-block-start: var(--gl-space-2);
			color: var(--gl-color-feedback-danger-quiet-fg);
		}

		.body--error a {
			color: var(--gl-color-action-link-fg);
		}

		.body__nav {
			background-color: var(--gl-color-surface-aside);
			border-inline-end: var(--gl-border-width) solid var(--gl-color-border-aside);
		}

		.body__detail {
			display: flex;
			flex-direction: column;
			min-width: 0;
		}

		.body__detail gl-settings-detail {
			flex: 1;
			min-height: 0;
		}
	`,
];
