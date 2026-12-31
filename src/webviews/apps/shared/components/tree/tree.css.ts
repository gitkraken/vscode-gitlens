import { css } from 'lit';
import { boxSizingBase } from '@gitlens/components/components/styles/lit/base.css.js';

export const treeStyles = [
	boxSizingBase,
	css`
		:host {
			display: block;
			height: 100%;
		}
	`,
];

export const treeItemStyles = [
	boxSizingBase,
	css`
		:host {
			--tree-connector-spacing: 0.6rem;
			--tree-connector-size: var(--gitlens-tree-indent, 1.6rem);

			box-sizing: border-box;
			display: flex;
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
			height: 2.2rem;
			padding-block: 0.1rem;
			padding-inline: var(--gitlens-gutter-width) 0.5rem;

			/* Reduced containment to allow tooltips to escape */
			contain: layout;
			font-size: var(--vscode-font-size);
			line-height: 2.2rem;
			color: var(--gitlens-tree-foreground, var(--vscode-foreground));
			cursor: pointer;
		}

		:host([aria-hidden='true']) {
			display: none;
		}

		/* Rich mode: host a multi-line / card component (e.g. gl-commit-row) in the default slot.
  Relaxes the single-line tree-row constraints so the consumer's content drives row height. */
		:host([rich]) {
			height: auto;
			min-height: var(--gl-tree-item-min-height, 2.2rem);
			padding-top: var(--gl-tree-item-padding-y, 0.4rem);
			padding-bottom: var(--gl-tree-item-padding-y, 0.4rem);
			line-height: normal;
		}

		:host([rich]) .item {
			align-items: stretch;
		}

		:host([rich]) .text {
			text-overflow: clip;
			line-height: normal;
			white-space: normal;
		}

		:host([rich]) .main,
		:host([rich]) .description {
			display: block;
		}

		:host(:hover) {
			/* Raise above sibling items so action tooltips aren't painted behind the next row */
			z-index: 1;
			color: var(--vscode-list-hoverForeground);
			background-color: var(--vscode-list-hoverBackground);
			--gl-tree-row-bg: var(--vscode-list-hoverBackground);
		}

		/* Disabled state — propagated from disable-check so AI-excluded files (or any other
  row that shouldn't be acted on) read as visually inactive AND inert (clicking the
  row will not open the file or trigger any action — same UX as a disabled menu item).
  The checkbox visual is already dimmed via .checkbox:has(:disabled) and the underlying
  <input> is :disabled, so it cannot be activated regardless. */
		:host([disable-check]) .item,
		:host([disable-check]) slot[name='decorations-before'],
		:host([disable-check]) slot[name='decorations-after'],
		:host([disable-check]) .actions {
			color: var(--vscode-disabledForeground);
			opacity: 0.7;
		}

		:host([disable-check]) .item {
			pointer-events: none;
			cursor: default;
		}

		:host([disable-check]) .actions {
			pointer-events: none;
		}

		:host([disable-check]:hover) {
			background-color: transparent;
		}

		/* Muted — de-emphasized but still fully interactive (e.g. an ended agent session shown as
  done history). Dims the label/icon/description only; actions stay at full strength so the
  row's affordances (Open, Archive) remain prominent on hover. */
		:host([muted]) .item,
		:host([muted]) slot[name='decorations-before'],
		:host([muted]) slot[name='decorations-after'] {
			opacity: 0.6;
		}

		/* Selection AND the focused-cursor highlight get identical treatment: both brighten from the
  inactive to the active selection colors via the --gl-tree-focus-within var (0/1), set by
  gl-tree-view's :host(:focus-within) and inherited across the shadow boundary. It must be a
  CSS-only signal because DOM focus routinely lands *inside* a row — clicking focuses the row's
  inner button and Tab focuses its checkbox — so the container's own focus/blur can't be trusted,
  but :focus-within still holds while focus is anywhere in the tree. Folders are never selection
  members, so a folder cursor only hits the second selector; giving it the same colors means a
  focused folder reads like a selected file — active while the tree (or a checkbox in it) has
  focus, and keeping the inactive highlight when the tree loses focus. */
		:host([aria-selected='true']),
		:host([focused]:not([aria-selected='true'])) {
			color: color-mix(
				in srgb,
				var(--vscode-list-activeSelectionForeground) calc(var(--gl-tree-focus-within, 0) * 100%),
				var(--vscode-list-inactiveSelectionForeground)
			);
			background-color: color-mix(
				in srgb,
				var(--vscode-list-activeSelectionBackground) calc(var(--gl-tree-focus-within, 0) * 100%),
				var(--vscode-list-inactiveSelectionBackground)
			);
			--gl-tree-row-bg: color-mix(
				in srgb,
				var(--vscode-list-activeSelectionBackground) calc(var(--gl-tree-focus-within, 0) * 100%),
				var(--vscode-list-inactiveSelectionBackground)
			);
		}

		/* KEEP: no fallback on contrastActiveBorder, which only high contrast sets; hover must follow selection */
		:host([aria-selected='true']) {
			outline: var(--gl-border-width) dotted var(--vscode-contrastActiveBorder);
			outline-offset: -0.1rem;
		}

		/* KEEP: :where() keeps this at :host([focused])'s specificity, so the cursor outline still wins */
		:host(:hover:where(:not([disable-check]))) {
			outline: var(--gl-border-width) dashed var(--vscode-contrastActiveBorder);
			outline-offset: -0.1rem;
		}

		:host([focused]) {
			z-index: 1;
			outline: var(--gl-border-width) var(--gl-tree-focus-outline-style, dotted)
				color-mix(
					in srgb,
					var(--vscode-list-focusOutline) calc(var(--gl-tree-focus-within, 0) * 100%),
					var(--vscode-contrastActiveBorder, transparent)
				);
			outline-offset: -0.1rem;
		}

		/* A row that physically contains DOM focus (its button or checkbox) is unambiguously in the
  focused tree — show a solid outline regardless of the var. */
		:host(:focus-within) {
			z-index: 1;
			outline: var(--gl-border-width) solid var(--vscode-list-focusOutline);
			outline-offset: -0.1rem;
		}

		/* Clips at the actions' left edge: .icon never shrinks, so without this it escapes the
  shrinking box on a narrow row and paints under the action chips, which have no background of
  their own. The label ellipsizes first, so the icon only clips at the extreme. */
		.item {
			display: flex;
			flex: 1;
			flex-direction: row;
			gap: var(--gl-space-6);
			align-items: center;
			justify-content: flex-start;
			/* The label keeps a readable minimum against a long trailing decoration (see decorations-after) */
			min-width: min(18rem, 50%);
			padding: 0;
			overflow: hidden;
			font-family: inherit;
			font-size: inherit;
			color: inherit;
			text-decoration: none;
			appearance: none;
			cursor: pointer;
			outline: none;
			background: none;
			border: none;
		}

		.icon {
			display: inline-flex;
			flex: none;
			align-items: center;
			justify-content: center;
			/* min-width, not width: wide icons (e.g. the 2.2rem split conflict icon) size the slot via
   the ::slotted width below — a fixed width would clip them to the default 1.6rem */
			min-width: var(--gl-icon-size, 1.6rem);
			height: 2.2rem;
			pointer-events: none;
		}

		slot[name='icon']::slotted(*) {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			width: var(--gl-icon-size, 1.6rem);
			height: 1.6rem;
			vertical-align: middle;
		}

		.node {
			display: inline-block;
			flex: none;
			width: var(--tree-connector-size);
			height: 2.2rem;
			line-height: 2.2rem;
			vertical-align: text-bottom;
			text-align: center;
			pointer-events: none;
		}

		.node:last-of-type {
			margin-inline-end: 0.3rem;
		}

		.node--connector {
			position: relative;
		}

		.node--connector::before {
			position: absolute;
			inset-inline-start: 0.8rem;
			top: 50%;
			width: 0.1rem;
			height: 2.2rem;
			content: '';
			border-inline-start: var(--gl-border-width) solid transparent;
			opacity: 0.4;
			transform: translate(calc(var(--gl-dir) * -1px), -50%);
			transition: border-color var(--gl-duration-x-fast) linear;
		}

		@media (prefers-reduced-motion: reduce) {
			.node--connector::before {
				transition: none;
			}
		}

		:host-context([guides='always']) .node--connector::before,
		:host-context([guides='onHover']:focus-within) .node--connector::before,
		:host-context([guides='onHover'][focused]) .node--connector::before,
		:host-context([guides='onHover']:hover) .node--connector::before {
			border-color: var(--vscode-tree-indentGuidesStroke);
		}

		.branch {
			display: inline-block;
			height: 2.2rem;
			margin-inline-end: var(--gl-space-6);
			line-height: 2.2rem;
			vertical-align: text-bottom;
		}

		.text {
			flex: 1;
			overflow: hidden;
			text-overflow: ellipsis;
			line-height: 1.8rem;
			text-align: start;
			white-space: nowrap;
		}

		.main {
			display: inline;
			unicode-bidi: isolate;
		}

		.description {
			display: inline;
			margin-inline-start: 0.3rem;
			font-size: 0.9em;
			pointer-events: none;
			opacity: 0.7;
			unicode-bidi: isolate;
		}

		.actions {
			flex: none;
			margin-inline-start: var(--gl-space-4);
			color: var(--vscode-icon-foreground);
			user-select: none;
		}

		:host(:focus-within) .actions,
		:host([focused]) .actions {
			color: var(--vscode-list-activeSelectionIconForeground);
		}

		:host(:not(:hover, :focus-within, [focused])) .actions {
			display: none;
		}

		/* Tooltip wrapper around the checkbox has display: block + line-height from the host,
  which adds inline leading and pushes the checkbox 1px above the row. Center-fit it. */
		gl-tooltip:has(> .checkbox) {
			display: inline-flex;
			align-items: center;
			line-height: 0;
		}

		.checkbox {
			position: relative;
			display: inline-flex;
			width: 1.8rem;
			aspect-ratio: 1 / 1;
			margin-inline-end: var(--gl-space-8);
			color: var(--vscode-checkbox-foreground);
			text-align: center;
			background: var(--vscode-checkbox-background);
			border: var(--gl-border-width) solid var(--vscode-checkbox-border);
			border-radius: var(--gl-radius-sm);
		}

		.checkbox:has(:checked),
		.checkbox:has(:indeterminate) {
			color: var(--vscode-checkbox-foreground);
			background-color: var(--vscode-checkbox-selectBackground);
			border-color: var(--vscode-checkbox-selectBorder);
		}

		.checkbox:has(:disabled) {
			opacity: 0.4;
		}

		/* Theme-aware keyboard focus ring — the appearance:none input would otherwise show the browser
  default outline. Drawn on the wrapper so it frames the whole 1.6rem box; the input's own outline
  stays off (see .checkbox__input). :focus-visible keeps it keyboard-only, matching VS Code. */
		.checkbox:has(.checkbox__input:focus-visible) {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 0.1rem;
		}

		.checkbox__input {
			position: absolute;
			inset-inline-start: 0;
			top: 0;
			width: 1.4rem;
			aspect-ratio: 1 / 1;
			margin: 0;
			appearance: none;
			cursor: pointer;
			outline: none;
			border-radius: var(--gl-radius-sm);
		}

		.checkbox__input:disabled {
			cursor: default;
		}

		.checkbox__check,
		.checkbox__dash {
			position: absolute;
			inset-inline-start: 0;
			top: 0;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			width: 1.6rem;
			aspect-ratio: 1 / 1;
			color: var(--vscode-checkbox-foreground);
			pointer-events: none;
			opacity: 0;
			transition: opacity var(--gl-duration-x-fast) linear;
		}

		.checkbox__input:checked + .checkbox__check {
			opacity: 1;
		}

		.checkbox__input:indeterminate ~ .checkbox__dash {
			opacity: 1;
		}

		slot[name='decorations-before'],
		slot[name='decorations-after'] {
			display: inline-flex;
			flex: none;
			gap: var(--gl-space-4);
			align-items: center;
			margin-inline-start: var(--gl-space-4);
			white-space: nowrap;
			--gl-pill-border: color-mix(in srgb, transparent 80%, var(--color-foreground));
		}

		/* A long trailing text decoration (a reading plan's note) gives way before the label does: the
  slot may shrink and ellipsize, and the label keeps a readable minimum, so a row never shows a note
  with no name in front of it */
		slot[name='decorations-after'] {
			flex: 0 1 auto;
			min-width: 0;
			overflow: hidden;
		}

		::slotted([slot='decorations-after'].decoration-text) {
			min-width: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			font-size: var(--gl-decoration-after-font-size, inherit);
			opacity: var(--gl-decoration-after-opacity, 1);
		}

		::slotted([slot='decorations-before'].decoration-text) {
			font-size: var(--gl-decoration-before-font-size, inherit);
			opacity: var(--gl-decoration-before-opacity, 1);
		}

		/* KEEP: a signed count (+3, −1) reads sign-first in every language, so these never mirror */
		::slotted([slot^='decorations-'].decoration-text--added),
		::slotted([slot^='decorations-'].decoration-text--deleted) {
			direction: ltr;
			unicode-bidi: isolate;
		}

		::slotted([slot^='decorations-'].decoration-text--added),
		::slotted([slot^='decorations-'].conflict-count--added) {
			color: var(--vscode-gitDecoration-addedResourceForeground);
		}

		::slotted([slot^='decorations-'].conflict-count--added) {
			border-color: color-mix(in srgb, transparent 60%, var(--vscode-gitDecoration-addedResourceForeground));
		}

		::slotted([slot^='decorations-'].decoration-text--deleted),
		::slotted([slot^='decorations-'].conflict-count--deleted) {
			color: var(--vscode-gitDecoration-deletedResourceForeground);
		}

		::slotted([slot^='decorations-'].conflict-count--deleted) {
			border-color: color-mix(in srgb, transparent 60%, var(--vscode-gitDecoration-deletedResourceForeground));
		}

		::slotted([slot^='decorations-'].decoration-text--modified),
		::slotted([slot^='decorations-'].conflict-count--modified) {
			color: var(--vscode-gitDecoration-modifiedResourceForeground);
		}

		::slotted([slot^='decorations-'].conflict-count--modified) {
			border-color: color-mix(in srgb, transparent 60%, var(--vscode-gitDecoration-modifiedResourceForeground));
		}

		::slotted([slot^='decorations-'].decoration-text--untracked) {
			color: var(--vscode-gitDecoration-untrackedResourceForeground);
		}

		::slotted([slot^='decorations-'].decoration-text--renamed) {
			color: var(--vscode-gitDecoration-renamedResourceForeground);
		}

		::slotted([slot^='decorations-'].decoration-text--conflict),
		::slotted([slot^='decorations-'].conflict-count--conflict) {
			color: var(--vscode-gitDecoration-conflictingResourceForeground);
		}

		::slotted([slot^='decorations-'].conflict-count--conflict) {
			border-color: color-mix(
				in srgb,
				transparent 60%,
				var(--vscode-gitDecoration-conflictingResourceForeground)
			);
		}

		/* Dimmed by opacity rather than a fixed color (same recipe as .description) so it tracks whatever
   foreground the row currently has. A fixed descriptionForeground stays grey through selection and
   focus, losing contrast against the active-selection background. */
		::slotted([slot^='decorations-'].decoration-text--muted),
		::slotted([slot^='decorations-'].decoration-icon--muted) {
			opacity: 0.7;
		}

		::slotted([slot^='decorations-'].decoration-icon--launchpad-mergeable) {
			color: var(--vscode-gitlens-launchpadIndicatorMergeableColor);
		}

		::slotted([slot^='decorations-'].decoration-icon--launchpad-blocked) {
			color: var(--vscode-gitlens-launchpadIndicatorBlockedColor);
		}

		::slotted([slot^='decorations-'].decoration-icon--launchpad-attention) {
			color: var(--vscode-gitlens-launchpadIndicatorAttentionColor);
		}

		/* The row the Commit Graph is scoped to — the pill's TEXT token, not its tint: the tint is a
		   background/border color and leaves this glyph under contrast. */
		::slotted([slot^='decorations-'].decoration-icon--scoped) {
			color: var(--gl-chip-scoped-text-color);
		}

		/* High Contrast Mode Support */
		@media (forced-colors: active) {
			:host {
				forced-color-adjust: none;
			}

			:host([focused]) {
				outline: 2px solid CanvasText;
				outline-offset: -2px;
			}

			:host([aria-selected='true']) {
				color: HighlightText;
				background-color: Highlight;
			}

			:host([aria-selected='true'][focused]) {
				outline: 2px solid CanvasText;
				outline-offset: -2px;
			}

			.checkbox {
				border: var(--gl-border-width) solid CanvasText;
			}

			.checkbox:has(:checked),
			.checkbox:has(:indeterminate) {
				background-color: Highlight;
				border-color: CanvasText;
			}

			.node--connector::before {
				border-color: CanvasText;
				opacity: 1;
			}

			slot[name='decorations-after'] span {
				color: CanvasText !important;
			}
		}
	`,
];
