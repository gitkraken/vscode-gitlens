import { css } from 'lit';
import { srOnlyStyles } from '@gitlens/components/components/styles/lit/a11y.css.js';

export const switchStyles = css`
	:host {
		--switch-width: 3.2rem;
		--switch-height: 1.8rem;
		--switch-thumb-size: 1.4rem;
		--switch-inset: calc((var(--switch-height) - var(--switch-thumb-size)) / 2);

		display: inline-flex;
		flex-direction: column;
		gap: var(--gl-space-4);
		vertical-align: middle;
	}

	:host([size='large']) {
		--switch-width: 4rem;
		--switch-height: 2.2rem;
		--switch-thumb-size: 1.8rem;
	}

	label {
		display: inline-flex;
		gap: 0.5em;
		align-items: center;
		padding-inline-end: 0.5em;
		font-family: var(--vscode-font-family);
		font-size: inherit;
		color: var(--color-foreground);
		cursor: pointer;
	}

	:host([disabled]) label {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.sr-only {
		${srOnlyStyles}
	}

	input {
		position: relative;
		box-sizing: border-box;
		flex: none;
		width: var(--switch-width);
		height: var(--switch-height);
		margin: 0;
		appearance: none;
		cursor: inherit;
		background-color: color-mix(in srgb, var(--color-foreground) 25%, transparent);
		border: var(--gl-border-width) solid var(--gl-color-border-contrast, transparent);
		border-radius: var(--switch-height);
		transition:
			background-color var(--gl-duration-fast) var(--gl-ease-out),
			border-color var(--gl-duration-fast) var(--gl-ease-out);
	}

	input::before {
		position: absolute;
		inset-block-start: 50%;
		inset-inline-start: calc(var(--switch-inset) - var(--gl-border-width));
		width: var(--switch-thumb-size);
		height: var(--switch-thumb-size);
		content: '';
		background-color: var(--vscode-button-foreground);
		border-radius: 50%;
		box-shadow: 0 1px 2px var(--vscode-widget-shadow);
		transform: translateY(-50%);
		transition: inset-inline-start var(--gl-duration-fast) var(--gl-ease-out);
	}

	input:checked {
		background-color: var(--vscode-button-background);
		border-color: var(--gl-color-border-contrast, var(--vscode-button-background));
	}

	input:checked::before {
		inset-inline-start: calc(
			var(--switch-width) - var(--switch-thumb-size) - var(--switch-inset) - var(--gl-border-width)
		);
	}

	input:focus-visible {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: 2px;
	}

	input:disabled {
		cursor: not-allowed;
	}

	.hint {
		font-size: 1.2rem;
		color: var(--vscode-descriptionForeground);
	}

	@media (prefers-reduced-motion: reduce) {
		input,
		input::before {
			transition: none;
		}
	}
`;
