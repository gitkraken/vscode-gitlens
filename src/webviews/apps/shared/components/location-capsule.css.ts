import { css } from 'lit';

export const locationCapsuleStyles = css`
	:host {
		--gl-capsule-outline: color-mix(in srgb, var(--vscode-foreground) 30%, transparent);
		--gl-capsule-fill: color-mix(in srgb, var(--vscode-foreground) 3%, transparent);
		--gl-capsule-fill-open: color-mix(in srgb, var(--vscode-foreground) 5%, transparent);
		--gl-capsule-segment-height: 2.4rem;
		--gl-capsule-inner-radius: calc(var(--gl-radius-sm) - var(--gl-border-width));

		display: inline-flex;
		max-width: 100%;
		font-size: var(--gl-font-md);
		line-height: normal;
	}

	*,
	*::before,
	*::after {
		box-sizing: border-box;
	}

	.capsule {
		position: relative;
		display: flex;
		flex: 1 1 auto;
		align-items: stretch;
		min-width: 0;
		height: 2.6rem;
		border: var(--gl-border-width) solid transparent;
		border-radius: var(--gl-radius-sm);
		transition:
			border-color var(--gl-duration-x-fast) var(--gl-ease-out),
			background-color var(--gl-duration-x-fast) var(--gl-ease-out);
	}

	:host(:hover) .capsule,
	:host(:focus-within) .capsule {
		background-color: var(--gl-capsule-fill);
		border-color: var(--gl-capsule-outline);
	}

	:host([popover-open]) .capsule {
		background-color: var(--gl-capsule-fill-open);
		border-color: var(--gl-capsule-outline);
	}

	:host([scoped]) .capsule {
		background-color: var(--gl-chip-scoped-bg);
	}

	:host([scoped]:hover) .capsule,
	:host([scoped]:focus-within) .capsule,
	:host([scoped][popover-open]) .capsule {
		background-color: var(--gl-chip-scoped-bg);
		border-color: var(--gl-chip-scoped-border);
	}

	gl-popover {
		--gl-popover-anchor-overflow: visible;
	}

	gl-popover.branch-popover {
		--show-delay: 500ms;
		--hide-delay: 180ms;
		--max-width: calc(100vw - 1.6rem);
	}

	:host([multi-repo]) gl-popover.repo-popover {
		--hide-delay: 180ms;
	}

	.provider,
	.branch,
	.unscope,
	.changes {
		display: inline-flex;
		flex: none;
		align-items: center;
		height: var(--gl-capsule-segment-height);
		padding: 0;
		margin: 0;
		font: inherit;
		color: inherit;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
		background: none;
		border: none;
		border-radius: var(--gl-capsule-inner-radius);
	}

	:is(.provider, .branch, .unscope, .changes):hover {
		background-color: var(--gl-color-action-quiet-bg-hover);
	}

	:is(.provider, .branch, .unscope, .changes):hover:not(:focus-visible) {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	:is(.provider, .branch, .unscope, .changes):focus-visible {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -1px;
	}

	.provider.is-pressed {
		background-color: var(--gl-color-action-quiet-bg-active);
		box-shadow: inset 0 0 0 var(--gl-border-width) var(--gl-color-border-focus);
	}

	.provider {
		position: relative;
		justify-content: center;
		width: 2.2rem;
		color: var(--gl-color-action-quiet-fg);
	}

	.provider--static {
		pointer-events: none;
	}

	.provider--folded {
		justify-content: flex-start;
		width: auto;
		padding-inline-start: 0.3rem;
	}

	.provider--folded::after {
		position: absolute;
		inset: calc(-1 * var(--gl-border-width)) 0;
		z-index: 1;
		content: '';
	}

	.provider--named {
		gap: 1.1rem;
		justify-content: flex-start;
		width: auto;
		padding-block: 0;
		padding-inline: 0.3rem 0.6rem;
	}

	.provider__glyph {
		position: relative;
		display: inline-grid;
		flex: none;
		width: 1.6rem;
		height: 1.6rem;
	}

	.provider__icon {
		grid-area: 1 / 1;
		line-height: 1;
	}

	.provider__icon--connected,
	.provider__icon--warning {
		-webkit-mask-image: radial-gradient(circle at 1.4rem 1.4rem, transparent 0.5rem, #000 0.55rem);
		mask-image: radial-gradient(circle at 1.4rem 1.4rem, transparent 0.5rem, #000 0.55rem);
	}

	.provider__icon--disconnected {
		-webkit-mask-image: radial-gradient(circle at 1.4rem 1.4rem, transparent 0.75rem, #000 0.8rem);
		mask-image: radial-gradient(circle at 1.4rem 1.4rem, transparent 0.75rem, #000 0.8rem);
	}

	.provider__dot,
	.provider__warn {
		position: absolute;
		/* stylelint-disable-next-line property-disallowed-list -- sits in the icon mask's physical bottom-right cutout */
		right: -0.15rem;
		bottom: -0.15rem;
		width: 0.7rem;
		height: 0.7rem;
		pointer-events: none;
		background-color: var(--gl-indicator-color, green);
		border-radius: 50%;
	}

	.provider__warn {
		background-color: var(--gl-color-feedback-warning-quiet-fg);
	}

	.provider__badge {
		position: absolute;
		/* stylelint-disable-next-line property-disallowed-list -- sits in the icon mask's physical bottom-right cutout */
		right: -0.4rem;
		bottom: -0.4rem;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.2rem;
		height: 1.2rem;
		color: var(--vscode-badge-foreground);
		pointer-events: none;
		background-color: var(--vscode-badge-background);
		border-radius: 50%;
	}

	.provider__chevron {
		flex: none;
		width: 1rem;
	}

	.repo__name {
		min-width: 0;
		max-width: var(--gl-capsule-repo-max-width, none);
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.branch {
		flex: 0 1 auto;
		min-width: 0;
		padding-block: 0;
		padding-inline: 0.4rem 0.5rem;
		font-weight: var(--gl-font-weight-semibold);
		color: var(--gl-color-action-quiet-fg);
	}

	.branch--focused {
		height: 2rem;
		margin-block: 0.2rem;
		background-color: var(--gl-color-action-quiet-bg-active);
		box-shadow: inset 0 0 0 var(--gl-border-width) var(--gl-capsule-outline);
	}

	.branch__node {
		flex: none;
		margin-inline-end: 0.5rem;
		--gl-branch-icon-offset-y: 0;
	}

	.branch__name {
		display: inline-grid;
		flex: 0 1 auto;
		grid-template-columns: minmax(0, max-content);
		min-width: 0;
		max-width: var(--gl-capsule-name-max-width, none);
	}

	.branch__name > * {
		grid-area: 1 / 1;
		overflow: hidden;
		text-overflow: clip;
	}

	.branch__sizer {
		visibility: hidden;
	}

	:host([branch-compact]) .branch__node {
		margin-inline-end: 0;
	}

	::slotted([slot='pull-request']) {
		flex: none;
		align-self: center;
	}

	.unscope {
		justify-content: center;
		width: 2.2rem;
		color: var(--gl-chip-scoped-text-color);
	}

	.unscope:hover {
		background-color: var(--gl-chip-scoped-hover);
	}

	.changes {
		padding: 0 0.7rem;
	}

	.measure {
		position: absolute;
		inset-inline-start: 0;
		top: 0;
		visibility: hidden;
		font-weight: var(--gl-font-weight-semibold);
		white-space: pre;
		pointer-events: none;
	}

	.measure--repo {
		font-weight: var(--gl-font-weight-regular);
	}

	hr {
		margin: 0.6rem 0;
		border: none;
		border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
	}

	.card-muted {
		display: block;
		font-size: var(--gl-font-sm);
		color: var(--vscode-descriptionForeground);
		overflow-wrap: anywhere;
	}

	.repo-card {
		display: flex;
		flex-direction: column;
		width: 23.2rem;
		padding: 0.2rem 0;
		font-size: var(--gl-font-md);
		line-height: 1.4;
		white-space: normal;
	}

	.repo-card__title,
	.repo-card__status {
		display: flex;
		gap: 0.7rem;
		align-items: flex-start;
		padding: 0.2rem 0.8rem;
	}

	.repo-card__title code-icon,
	.repo-card__status code-icon {
		flex: none;
		margin-top: 0.1rem;
		color: var(--vscode-icon-foreground);
	}

	.repo-card__title strong {
		display: block;
		font-size: var(--gl-font-base);
		font-weight: var(--gl-font-weight-semibold);
		overflow-wrap: anywhere;
	}

	.repo-card__link {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		padding-block: 0.6rem 0.2rem;
		padding-inline: 3.1rem 0.8rem;
		color: var(--vscode-textLink-foreground);
		text-decoration: none;
	}

	.repo-card__link:hover {
		color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground));
	}

	.repo-card__link:hover .repo-card__link-label {
		text-decoration: underline;
	}

	.repo-card__link:focus-visible {
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -1px;
	}

	.repo-card__none {
		padding-block: 0.2rem;
		padding-inline: 3.1rem 0.8rem;
		margin: 0;
	}

	.repo-card__status > div {
		min-width: 0;
	}

	.repo-card__status p {
		margin: 0;
	}

	.repo-card__status .repo-card__warning {
		color: var(--gl-color-feedback-warning-quiet-fg);
	}

	.repo-card__connect {
		margin-block: 0.6rem;
	}

	.repo-card__setup {
		display: flex;
		flex-wrap: wrap;
		gap: var(--gl-space-6);
		margin-block: var(--gl-space-6);
	}

	.repo-card__setup gl-button {
		max-width: 100%;
	}

	.card-row {
		display: flex;
		gap: 0.8rem;
		align-items: center;
		width: 100%;
		height: 2.4rem;
		padding: 0 0.8rem;
		font: inherit;
		color: inherit;
		text-align: start;
		cursor: pointer;
		background: none;
		border: none;
		border-radius: var(--gl-radius-sm);
	}

	.card-row:hover,
	.card-row:focus-visible {
		color: var(--vscode-menu-selectionForeground);
		outline: none;
		background-color: color-mix(
			in oklch,
			var(--vscode-menu-selectionBackground) 50%,
			var(--vscode-menu-background)
		);
	}

	.card-row code-icon {
		flex: none;
		color: inherit;
	}

	.card-row__hint {
		flex: none;
		padding-inline-start: var(--gl-space-16);
		margin-inline-start: auto;
		font-size: var(--gl-font-sm);
		color: var(--vscode-descriptionForeground);
		white-space: nowrap;
	}

	.card-row__hint--keyboard,
	:host([keyboard-hints]) .card-row__hint--pointer {
		display: none;
	}

	:host([keyboard-hints]) .card-row__hint--keyboard {
		display: inline;
	}

	.branch-card {
		width: min(25.6rem, calc(100vw - 1.6rem));
		max-width: 100%;
		font-size: var(--gl-font-md);
		line-height: 1.35;
		white-space: normal;
	}

	.branch-card__header {
		display: flex;
		gap: 0.7rem;
		align-items: flex-start;
		padding: 0.2rem 0.4rem 0.4rem;
	}

	.branch-card__node {
		flex: none;
		margin-top: 0.1rem;
	}

	.branch-card__text {
		min-width: 0;
	}

	.branch-card__text strong {
		display: block;
		font-weight: var(--gl-font-weight-semibold);
		overflow-wrap: anywhere;
	}

	.branch-card__menu {
		display: flex;
		flex-direction: column;
	}

	::slotted(menu-item:hover),
	::slotted(menu-item:focus-visible) {
		color: var(--vscode-menu-selectionForeground);
		background-color: var(--gl-menu-item-active-bg, var(--vscode-list-hoverBackground));
	}

	/* KEEP: no fallback on contrastActiveBorder, which only high contrast sets */
	::slotted(menu-item:hover) {
		outline: var(--gl-border-width) dashed var(--vscode-contrastActiveBorder);
		outline-offset: -0.1rem;
	}

	/* KEEP: themes outside high contrast set menu.selectionBorder too; the 0% mix is what gates it */
	::slotted(menu-item:focus-visible) {
		outline: var(--gl-border-width) solid
			color-mix(in srgb, var(--vscode-contrastActiveBorder) 0%, var(--vscode-menu-selectionBorder));
		outline-offset: -0.1rem;
	}

	@media (prefers-reduced-motion: reduce) {
		.capsule {
			transition: none;
		}
	}
`;
