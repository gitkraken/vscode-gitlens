import { css } from 'lit';

export const sliderStyles = css`
	:host {
		--slider-track-size: 0.4rem;
		--slider-thumb-size: 1.4rem;
		--slider-track-color: color-mix(in srgb, var(--color-foreground) 20%, transparent);
		--slider-fill-color: var(--vscode-button-background);
		--slider-thumb-border: var(--gl-border-width) solid
			var(--gl-color-border-contrast, var(--vscode-button-background));

		display: inline-flex;
		gap: var(--gl-space-12);
		align-items: center;
	}

	input {
		flex: 1;
		min-width: 12rem;
		height: var(--slider-thumb-size);
		margin: 0;
		appearance: none;
		cursor: pointer;
		background: transparent;
	}

	input:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	input:focus-visible {
		outline: none;
	}

	input::-webkit-slider-runnable-track {
		box-sizing: border-box;
		height: var(--slider-track-size);
		background:
			linear-gradient(var(--slider-fill-color), var(--slider-fill-color)) no-repeat 0 0 / var(--slider-fill, 0%)
				100%,
			var(--slider-track-color);
		border: var(--gl-border-width) solid var(--gl-color-border-contrast, transparent);
		border-radius: var(--slider-track-size);
	}

	:host(:dir(rtl)) input::-webkit-slider-runnable-track {
		background-position:
			100% 0,
			0 0;
	}

	input::-moz-range-track {
		box-sizing: border-box;
		height: var(--slider-track-size);
		background: var(--slider-track-color);
		border: var(--gl-border-width) solid var(--gl-color-border-contrast, transparent);
		border-radius: var(--slider-track-size);
	}

	input::-moz-range-progress {
		height: var(--slider-track-size);
		background: var(--slider-fill-color);
		border-radius: var(--slider-track-size);
	}

	input::-webkit-slider-thumb {
		box-sizing: border-box;
		width: var(--slider-thumb-size);
		height: var(--slider-thumb-size);
		margin-block-start: calc((var(--slider-track-size) - var(--slider-thumb-size)) / 2);
		appearance: none;
		background-color: var(--vscode-button-background);
		border: var(--slider-thumb-border);
		border-radius: 50%;
		box-shadow: 0 1px 2px var(--vscode-widget-shadow);
	}

	input::-moz-range-thumb {
		box-sizing: border-box;
		width: var(--slider-thumb-size);
		height: var(--slider-thumb-size);
		background-color: var(--vscode-button-background);
		border: var(--slider-thumb-border);
		border-radius: 50%;
		box-shadow: 0 1px 2px var(--vscode-widget-shadow);
	}

	input:focus-visible::-webkit-slider-thumb {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: 2px;
	}

	input:focus-visible::-moz-range-thumb {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: 2px;
	}

	.value {
		flex: none;
		min-width: 4.4rem;
		font-family: var(--vscode-editor-font-family);
		font-size: 1.2rem;
		color: var(--vscode-foreground);
	}
`;
