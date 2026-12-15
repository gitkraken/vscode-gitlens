import { css } from 'lit';

export const buttonStyles = css`
	.button-container {
		max-width: 30rem;
		margin: 1rem auto 0;
		text-align: start;
		transition: max-width var(--gl-duration-medium) var(--gl-ease-out);
	}

	@media (width >= 640px) {
		.button-container {
			max-width: 100%;
		}
	}

	.button-group {
		display: inline-flex;
		gap: 0.1rem;
	}

	.button-group--single {
		width: 100%;
		max-width: 30rem;
	}

	.button-group > *:not(:first-child),
	.button-group > *:not(:first-child) gl-button {
		border-start-start-radius: 0;
		border-end-start-radius: 0;
	}

	.button-group > *:not(:last-child),
	.button-group > *:not(:last-child) gl-button {
		border-start-end-radius: 0;
		border-end-end-radius: 0;
	}
`;
