import { css } from 'lit';

export const detailsCommitPanelStyles = css`
	:host {
		--mode-header-bg: var(--gl-color-surface-aside);
	}

	/* Split panel layout */
	:host([variant='embedded']) .split {
		flex: 1;
		min-height: 200px;
		overflow: hidden;
		--gl-split-panel-divider-width: 12px;
	}

	:host([variant='embedded']) .split--auto-size:not([dragging]) {
		--gl-split-panel-start-size: fit-content(var(--_start-size, 25%));
	}

	:host([variant='embedded']) .msg-slot {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 4.4rem;
		overflow: hidden;
	}

	/* File list wrapper */
	:host([variant='embedded']) .files {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		padding-inline: var(--gl-space-6);
		margin-top: var(--gl-space-4);
		overflow: hidden;
	}

	/* Explain input override */
	:host([variant='embedded']) .explain-input {
		flex: 1;
		width: 0;
		min-width: 0;
		max-width: none;
		padding: 0.4rem 0.7rem;
		margin: 0;
		font-family: var(--vscode-font-family);
		font-size: var(--vscode-font-size);
		color: var(--vscode-input-foreground);
		outline: none;
		background: transparent;
		border: none !important;
	}

	:host([variant='embedded']) .explain-input::placeholder {
		color: var(--vscode-input-placeholderForeground);
	}

	/* Child Shadow DOM component overrides */
	:host([variant='embedded']) webview-pane::part(header) {
		padding-inline-end: calc(var(--gl-panel-padding-inline-end) - 0.4rem);
		background-color: inherit;
		border-top: var(--gl-border-width) solid var(--vscode-sideBarSectionHeader-border);
	}

	:host([variant='embedded']) webview-pane [slot='title'] {
		display: inline-flex;
		gap: var(--gl-space-6);
		align-items: center;
	}

	/* Add spacing between header and tree generator */
	:host([variant='embedded']) {
		--gl-tree-view-margin-top: -0.2rem;
		--gl-tree-view-filterable-margin-top: -0.4rem;
	}

	/* ── Zone 1: Author header (standalone fallback when panelActions=false) ── */
	:host([variant='embedded']) .author-header {
		position: sticky;
		top: 0;
		z-index: 10;
		display: flex;
		flex: none;
		gap: var(--gl-space-6);
		align-items: center;
		padding-block: 0.8rem 0.6rem;
		padding-inline: var(--gl-panel-padding-inline-start) var(--gl-panel-padding-inline-end);
		background-color: var(--gl-color-surface-aside);
	}

	:host([variant='embedded']) .author-header__author {
		--gl-avatar-size: 3.2rem;

		flex: 1;
		min-width: 0;
	}

	/* Mode-active title (replaces the author row in review mode). Verb on top, commit
	   message subtitle beneath. Keeps the same vertical rhythm as the author row so the
	   header doesn't jump height when entering/leaving the mode. */
	.mode-title {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: var(--gl-space-2);
		justify-content: center;
		min-width: 0;
	}

	.mode-title__verb {
		display: inline-flex;
		gap: 0.5rem;
		align-items: center;
		font-size: var(--gl-font-base);
		font-weight: var(--gl-font-weight-semibold);
		color: var(--vscode-foreground);
	}

	.mode-title__icon {
		flex: 0 0 auto;
		color: var(--vscode-foreground);
	}

	.mode-title__subtitle {
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: var(--gl-font-md);
		color: var(--vscode-descriptionForeground);
		white-space: nowrap;
	}

	.metadata-bar {
		color: var(--vscode-foreground);
	}

	/* Right-side mode-status snippet in the metadata bar (compose/review). Replaces the
	   commit-stats render when present so the bar's right side carries the mode's current
	   state rather than the static stats. */
	.metadata-bar .mode-status {
		font-size: var(--gl-font-md);
		color: var(--vscode-descriptionForeground);
		white-space: nowrap;
	}

	/* Resume affordance — the same snippet that the Graph's WIP / multi-commit panels render
	   when a back-snapshot exists. The Graph renders this panel for single-commit rows, so the
	   styles must live here too; without them the Resume button surfaces as a bare unstyled
	   button. Mirrors gl-details-wip-header.css.ts. */
	.metadata-bar .mode-status__group {
		display: inline-flex;
		gap: var(--gl-space-4);
		align-items: center;
	}

	.metadata-bar .mode-status__group code-icon {
		--code-icon-size: 1.2rem;
		--code-icon-v-align: text-bottom;

		opacity: 0.85;
	}

	.metadata-bar .mode-status__resume {
		display: inline-flex;
		gap: var(--gl-space-8);
		align-items: center;
		padding: var(--gl-space-2) var(--gl-space-6);
		font: inherit;
		color: inherit;
		cursor: pointer;
		background: transparent;
		border: none;
		border-radius: var(--gl-radius-sm);
	}

	.metadata-bar .mode-status__resume:hover {
		color: var(--gl-color-action-quiet-fg);
		background: var(--gl-color-action-quiet-bg-hover);
	}

	/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
	.metadata-bar .mode-status__resume:not(:disabled, :focus-visible):hover {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	.metadata-bar .mode-status__resume:focus-visible {
		color: var(--gl-color-action-quiet-fg);
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -0.1rem;
		background: var(--gl-color-action-quiet-bg-hover);
	}

	.metadata-bar .mode-status__resume-verb {
		font-weight: 500;
	}

	.metadata-bar .mode-status__resume-arrow {
		--code-icon-size: 1.2rem;
		--code-icon-v-align: text-bottom;

		opacity: 0.85;
	}

	/* ── Zone 2: Metadata bar ── */
	:host([variant='embedded']) .metadata-bar {
		display: flex;
		flex: none;
		gap: var(--gl-space-6);
		align-items: center;
		justify-content: space-between;
		min-width: 0;
		min-height: var(--gl-metadata-bar-min-height);
		padding-inline: var(--gl-panel-padding-inline-start) var(--gl-panel-padding-inline-end);
		/* Contain children's intrinsic overflow so an unwrapped SHA / branch name / date can't bleed into
		   the .commit-detail-panel's scrollWidth and trigger a phantom horizontal scrollbar at narrow
		   sidebar widths. */
		overflow: hidden;
		font-size: var(--gl-font-sm);
		background-color: var(--gl-metadata-bar-bg);
		border-top: var(--gl-border-width) solid var(--gl-metadata-bar-border);
		border-bottom: var(--gl-border-width) solid var(--gl-metadata-bar-border);
	}

	:host([variant='embedded']) .metadata-bar:has(+ .reachability) {
		border-bottom-color: transparent;
	}

	:host([variant='embedded']) .metadata-bar__left {
		display: flex;
		flex: 1;
		gap: 0.5rem;
		align-items: center;
		min-width: 0;
		overflow: hidden;
	}

	:host([variant='embedded']) .metadata-bar__left > gl-tooltip,
	:host([variant='embedded']) .metadata-bar__left > gl-popover {
		display: inline-flex;
		flex-shrink: 1;
		min-width: 0;
	}

	:host([variant='embedded']) .metadata-bar__sha {
		flex-shrink: 0;
		font-size: var(--gl-font-base);
	}

	:host([variant='embedded']) .metadata-bar__branch {
		flex: 0 1 auto;
		min-width: 0;
		font-size: var(--gl-font-base);
		color: var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, #4ec9b0);
		text-transform: lowercase;
	}

	:host([variant='embedded']) .metadata-bar__branch--tag {
		color: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 70%, var(--color-foreground) 30%);
	}

	:host([variant='embedded']) .metadata-bar__branch-unreachable {
		display: inline-flex;
		gap: 0.3rem;
		align-items: center;
		font-style: italic;
		color: var(--vscode-descriptionForeground);
	}

	:host([variant='embedded']) .metadata-bar__branch-unreachable code-icon {
		--code-icon-size: 12px;
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator {
		box-sizing: border-box;
		display: inline-flex;
		flex-shrink: 1;
		gap: 0.3rem;
		align-items: center;
		min-width: 0;
		min-height: 2rem;
		padding: 0 var(--gl-space-4);
		overflow: hidden;
		font-family: inherit;
		font-size: inherit;
		color: var(--vscode-descriptionForeground);
		cursor: pointer;
		background: transparent;
		border: none;
		border-radius: var(--gl-radius-sm);
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator:hover {
		color: var(--color-foreground);
		background: var(--gl-color-action-quiet-bg-hover);
	}

	/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
	:host([variant='embedded']) .metadata-bar__branch-indicator:not(:disabled, :focus-visible):hover {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator:disabled {
		cursor: default;
		opacity: 0.6;
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator:disabled:hover {
		background: transparent;
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator--idle {
		color: var(--vscode-descriptionForeground);
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator--warning {
		color: var(--gl-color-feedback-warning-quiet-fg);
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator--error {
		color: var(--gl-color-feedback-danger-quiet-fg);
	}

	:host([variant='embedded']) .metadata-bar__branch-indicator code-icon {
		--code-icon-size: 12px;
	}

	:host([variant='embedded']) .metadata-bar__branch-status {
		font-size: var(--gl-font-sm);
	}

	:host([variant='embedded']) .metadata-bar__ref-count {
		flex-shrink: 0;
		font-size: var(--gl-font-micro);
		font-weight: 500;
		color: var(--vscode-descriptionForeground);
	}

	:host([variant='embedded']) .metadata-bar__right {
		display: flex;
		flex-shrink: 0;
		gap: var(--gl-space-8);
		align-items: center;
		margin-inline-end: 0.5rem;
		font-size: var(--gl-font-sm);
		font-weight: var(--gl-font-weight-semibold);
	}

	/* Reachability (below metadata bar) */
	:host([variant='embedded']) .reachability {
		display: flex;
		flex: none;
		gap: var(--gl-space-6);
		align-items: flex-start;
		padding-block: 0.2rem 0.4rem;
		padding-inline: var(--gl-panel-padding-inline-start) var(--gl-panel-padding-inline-end);
		font-size: var(--gl-font-base);
		background-color: var(--gl-metadata-bar-bg);
		border-bottom: var(--gl-border-width) solid var(--gl-metadata-bar-border);
	}

	:host([variant='embedded']) .reachability__load-all {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		padding: var(--gl-space-4);
		margin-inline-start: auto;
		color: var(--color-foreground);
		cursor: pointer;
		background: transparent;
		border: none;
		border-radius: var(--gl-radius-sm);
	}

	:host([variant='embedded']) .reachability__load-all:hover {
		background: var(--gl-color-action-quiet-bg-hover);
	}

	/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
	:host([variant='embedded']) .reachability__load-all:not(:disabled, :focus-visible):hover {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	:host([variant='embedded']) .reachability__load-all code-icon {
		--code-icon-size: 16px;
	}

	/* ── Zone 3: Message ── */
	:host([variant='embedded']) .message {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		padding-block: 0.8rem 0;
		padding-inline: var(--gl-panel-padding-inline-start) var(--gitlens-scrollbar-gutter-width);
		overflow: hidden;
	}

	:host([variant='embedded']) .message .message-block {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		padding: 0;
		overflow: hidden;
		background: none;
		border: none;
		border-radius: 0;
	}

	:host([variant='embedded']) .message .message-block__text {
		--_fade-bg: var(--gl-color-surface-aside);

		flex: 1;
		min-height: 0;
		max-height: none;
		padding-bottom: var(--gl-space-6);
		overflow-y: auto;

		/* Scrollbar: fade in on hover/focus, hidden otherwise */
		border-color: transparent;
		transition: border-color 1s linear;
		scroll-timeline: --msg-scroll block;
	}

	:host([variant='embedded']) .message .message-block__text:hover,
	:host([variant='embedded']) .message .message-block__text:focus-within {
		border-color: var(--vscode-scrollbarSlider-background);
		transition: none;
	}

	:host([variant='embedded']) .message .message-block__text::-webkit-scrollbar-thumb {
		background-color: transparent;
		border-color: inherit;
		/* stylelint-disable-next-line property-disallowed-list -- scrollbar-thumb oversized-border fill hack, clips to the thumb box regardless of side */
		border-right-style: inset;
		/* stylelint-disable-next-line property-disallowed-list -- scrollbar-thumb oversized-border fill hack, same as border-right-style */
		border-right-width: calc(100vw + 100vh);
	}

	:host([variant='embedded']) .message .message-block__text::-webkit-scrollbar-thumb:hover {
		border-color: var(--vscode-scrollbarSlider-hoverBackground);
	}

	:host([variant='embedded']) .message .message-block__text::-webkit-scrollbar-thumb:active {
		border-color: var(--vscode-scrollbarSlider-activeBackground);
	}

	:host([variant='embedded']) .message .message-block__text::before,
	:host([variant='embedded']) .message .message-block__text::after {
		position: sticky;
		z-index: 1;
		display: block;
		pointer-events: none;
		content: '';
		opacity: 0;
		animation: linear both;
		animation-timeline: --msg-scroll;
	}

	:host([variant='embedded']) .message .message-block__text::before {
		top: 0;
		height: 2.4rem;
		margin-bottom: -2.4rem;
		background: linear-gradient(to bottom, var(--_fade-bg) 25%, transparent);
		animation-name: scroll-fade-in;
	}

	:host([variant='embedded']) .message .message-block__text::after {
		bottom: -0.6rem;
		height: 3.6rem;
		margin-top: -3.6rem;
		background: linear-gradient(to top, var(--_fade-bg) 25%, transparent);
		animation-name: scroll-fade-out;
	}

	:host([variant='embedded']) .message .message-block__text strong {
		display: block;
		margin-bottom: var(--gl-space-2);
		font-size: var(--gl-font-lg);
	}

	:host([variant='embedded']) .message .message-block__copy {
		position: sticky;
		top: 0;
		z-index: 2;
		display: block;
		width: fit-content;
		padding: var(--gl-space-2);
		margin-inline: auto -0.4rem;
		margin-bottom: -2.4rem;
		background: var(--gl-color-surface-aside);
		border-radius: var(--gl-radius-sm);
		opacity: 1;
		transition: color var(--gl-duration-fast) ease;
	}

	/* ── Zone 4: Autolinks footer ── */
	:host([variant='embedded']) .autolinks {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		margin-block: 0.2rem 0.4rem;
		margin-inline: var(--gl-panel-padding-inline-start) var(--gl-panel-padding-inline-end);
		font-size: var(--gl-font-sm);
	}

	:host([variant='embedded']) .autolinks gl-action-chip[data-action='autolink-settings'] {
		color: var(--vscode-descriptionForeground);
		--code-icon-size: 12px;
	}

	:host([variant='embedded']) .agent-chip {
		display: inline-flex;
		flex: none;
		gap: var(--gl-space-4);
		align-items: center;
		max-width: 24ch;
		height: 2rem;
		padding: var(--gl-space-2);
		color: var(--vscode-descriptionForeground);
		white-space: nowrap;
		cursor: default;
		border-radius: var(--gl-radius-sm);
	}

	:host([variant='embedded']) .agent-chip:focus-visible {
		outline: var(--gl-border-width) solid var(--color-focus-border);
		outline-offset: -1px;
	}

	:host([variant='embedded']) .agent-chip__name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	:host([variant='embedded']) .agent-chip__more {
		flex: none;
	}

	:host([variant='embedded']) .agent-icon {
		--code-icon-size: 12px;

		flex: none;
		color: var(--gl-ai-accent-1);
		background: linear-gradient(135deg, var(--gl-ai-accent-1), var(--gl-ai-accent-2) 60%, var(--gl-ai-accent-3));
		background-clip: text;
		-webkit-text-fill-color: transparent;
	}

	:host-context(.vscode-dark) .agent-icon,
	:host-context(.vscode-high-contrast:not(.vscode-high-contrast-light)) .agent-icon {
		--gl-ai-accent-1: #aa7ff3;
	}

	@media (forced-colors: active) {
		:host([variant='embedded']) .agent-chip,
		:host([variant='embedded']) .agent-icon {
			color: CanvasText;
			background: none;
			-webkit-text-fill-color: currentcolor;
		}
	}

	:host([variant='embedded']) .autolinks__label {
		display: flex;
		gap: var(--gl-space-4);
		align-items: center;
		font-size: var(--gl-font-sm);
		font-weight: var(--gl-font-weight-semibold);
		color: var(--vscode-descriptionForeground);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		white-space: nowrap;
	}

	:host([variant='embedded']) .autolinks__label code-icon {
		opacity: 0.5;
	}

	/* ── Zone 5: AI input ── */
	:host([variant='embedded']) gl-ai-input {
		width: calc(100% - var(--gl-panel-padding-inline-start) - var(--gl-panel-padding-inline-end));
		max-width: var(--gl-max-input);
		margin: 0.2rem auto;
	}

	/* ── Zone 6: Bottom section (split panel end slot) ── */
	:host([variant='embedded']) .bottom-section {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 120px;
		overflow: hidden;
	}

	/* Split panel divider */
	:host([variant='embedded']) .split::part(divider) {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--gl-space-4) 0;
		background-color: transparent !important;
	}

	/* ── Scroll fade keyframes ── */
	@keyframes scroll-fade-in {
		0% {
			opacity: 0;
		}

		1%,
		100% {
			opacity: 1;
		}
	}

	@keyframes scroll-fade-out {
		0%,
		95% {
			opacity: 1;
		}

		100% {
			opacity: 0;
		}
	}

	/* Groups nav (back/forward) with the contextual jump chip into one "move around" cluster,
	   slotted into the header's right-anchored actions next to Refresh. */
	.nav-jump {
		display: inline-flex;
		gap: var(--gl-space-2);
		align-items: center;
	}

	/* Pinned cue: warning-tinted pin chip. Scopes the old full-band gl-inspect-nav warning
	   (color = automatic following is suspended) down to the single relevant control. */
	gl-action-chip.pin-action.pinned::part(base) {
		color: var(--gl-color-feedback-warning-fg);
		background-color: var(--gl-color-feedback-warning-bg);
	}

	gl-action-chip.pin-action.pinned::part(icon) {
		color: var(--gl-color-feedback-warning-fg);
	}

	gl-action-chip.pin-action.pinned:hover::part(base) {
		background-color: var(--gl-color-feedback-warning-bg-hover);
	}
`;
