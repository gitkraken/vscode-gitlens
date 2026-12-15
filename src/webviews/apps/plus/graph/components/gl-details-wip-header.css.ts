import { css } from 'lit';

export const detailsWipHeaderStyles = css`
	:host {
		display: contents;
		--mode-header-bg: var(--gl-color-surface-aside);
	}

	.graph-details-header__title-group {
		display: flex;
		flex: 1;
		gap: var(--gl-space-12);
		align-items: center;
		min-width: 0;
		--commit-stats-pill-line-height: 2rem;
	}

	.graph-details-header__wip-title {
		display: inline-flex;
		flex: 0 1 auto;
		gap: 0.5rem;
		align-items: center;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: var(--gl-font-base);
		font-weight: 500;
		white-space: nowrap;
	}

	/* The label text. text-overflow:ellipsis needs a non-flex block, so the text lives in this
	   inner span (the outer .graph-details-header__wip-title is inline-flex for the mode icon).
	   This lets the label ELLIPSIZE as the panel narrows rather than clip or vanish. */
	.graph-details-header__wip-title-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The stats pill is the informative part of the title row, so it never shrinks — the
	   "Working Changes" label ellipsizes (down to "…") first as the panel narrows, keeping the
	   pill intact while still signalling there's a label there. */
	.graph-details-header__title-group > gl-wip-stats {
		flex: none;
	}

	/* All the coach-mark hosts collapse into this single flex item: each closed mark still leaves
	   a zero-width popover element behind, and as direct children of the title group every one of
	   them would earn its own flex gap — stacking a wide blank run between the title text and the
	   one visible lightbulb. The negative start margin nets the group's 1.2rem gap down to 0.6rem
	   so the bulb hugs its neighbor like the compare sheet's does. Start side only: a negative end
	   margin on the group's last child narrows the group past the bulb's real edge, and the
	   details-header content box (overflow: hidden) chops the overhang off the bulb. */
	.graph-details-header__coachmarks {
		display: inline-flex;
		flex: none;
		align-items: center;
		margin-inline-start: calc(var(--gl-space-6) - var(--gl-space-12));
	}

	/* Mode icon prefixed to the title in compose/review — same icon as the active chip
	   so the visual link reinforces what mode you're in. */
	.graph-details-header__mode-icon {
		flex: 0 0 auto;
	}

	.graph-details-header__paused-op {
		display: flex;
		align-items: center;
		padding-block: 0.4rem;
		padding-inline: var(--gl-panel-padding-inline-start, 1.2rem) var(--gl-panel-padding-inline-end, 1rem);
		background-color: var(--gl-metadata-bar-bg);
		border-top: var(--gl-border-width) solid var(--gl-metadata-bar-border);
	}

	.graph-details-header__paused-op > gl-merge-rebase-status {
		flex: 1;
		min-width: 0;
	}

	/* The paused-op row leads the metadata strip directly under the header, carrying the strip's
	   top border; the branch row that follows drops its own top border so the chunk reads as one
	   tinted strip rather than two rules butting together. */
	.graph-details-header__paused-op + .graph-details-header__branch-row {
		border-top: 0;
	}

	/* Secondary row beneath the WIP title — branch name, tracking pill, and branch ops.
	   Visually matches the metadata bar in single/multi-commit details so the panel chrome
	   reads as one piece (background, top/bottom borders). The shared CSS variables come
	   from gl-details-base.css.ts. */
	.graph-details-header__branch-row {
		display: flex;
		gap: var(--gl-space-6);
		align-items: center;
		min-height: var(--gl-metadata-bar-min-height, 3.2rem);
		padding-block: 0.2rem;
		padding-inline: var(--gl-panel-padding-inline-start, 1.2rem) var(--gl-panel-padding-inline-end, 1rem);
		background-color: var(--gl-metadata-bar-bg);
		border-top: var(--gl-border-width) solid var(--gl-metadata-bar-border);
	}

	/* When the issues row follows, drop the branch row's bottom border so the two rows
	   read as a single tinted strip; the issues row carries the trailing border. */
	.graph-details-header__branch-row:has(+ .graph-details-header__issues) {
		padding-bottom: var(--gl-space-4);
	}

	.branch-identity,
	.branch-ops,
	.branch-actions {
		display: flex;
		gap: var(--gl-space-6);
		align-items: center;
		min-height: 2.4rem;
		--commit-stats-pill-line-height: 2rem;
		--gl-pill-line-height: 2rem;
		--gl-pill-min-height: 2rem;
		--gl-pill-padding: 0 0.6rem;
		--gl-pill-font-size: 1.1rem;
		--gl-pill-border-radius: var(--gl-radius-sm);
	}

	/* Groups the back/forward nav buttons with the contextual jump chip into one "move around"
	   cluster, slotted into the header's right-anchored actions next to Refresh. */
	.nav-jump {
		display: inline-flex;
		gap: var(--gl-space-2);
		align-items: center;
	}

	.branch-identity {
		flex: 1 1 auto;
		min-width: 0;
	}

	/* The branch-name is wrapped in a gl-tooltip that defaults to display:block,
	   preventing the chip from shrinking at narrow panel widths. */
	.branch-identity > gl-tooltip {
		display: flex;
		flex: 0 1 auto;
		align-items: center;
		min-width: 0;
	}

	/* Primary branch actions (publish/pull/push, fetch, create branch) sit inline right after the
	   branch name, left of the kebab. The .branch-ops cluster keeps the worktree-scoped actions
	   (cloud patch, terminal, open worktree) anchored to the row's right edge. */
	.branch-actions {
		flex: 0 0 auto;
	}

	.branch-ops {
		flex: 0 0 auto;
		margin-inline-start: auto;
	}

	/* Right-side mode-status snippet (only present when in compose/review). Replaces the
	   branch-ops cluster slot with text describing the mode's current state — scope file
	   count, "Generating…", commit/finding counts, or "Error". Pre-formatted by the host so
	   we just render whatever string lands here. */
	.mode-status {
		display: inline-flex;
		flex: 0 0 auto;
		gap: var(--gl-space-8);
		align-items: center;
		margin-inline-start: auto;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: var(--gl-font-md);
		color: var(--vscode-descriptionForeground);
		white-space: nowrap;
	}

	.mode-status__group {
		display: inline-flex;
		gap: 0.3rem;
		align-items: center;
	}

	/* Active AI model name in the generating snippet — the gl-tooltip carries the full "provider · model". */
	.mode-status__model {
		cursor: help;
	}

	.mode-status__group code-icon {
		--code-icon-size: 1.2rem;
		--code-icon-v-align: text-bottom;

		opacity: 0.85;
	}

	/* Clickable "Resume" affordance — replaces the in-panel resume bar. Active when a back-preview
	   snapshot is present (forward-available state). The whole pill is the click target. */
	.mode-status__resume {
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

	.mode-status__resume:hover {
		color: var(--gl-color-action-quiet-fg);
		background: var(--gl-color-action-quiet-bg-hover);
	}

	/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
	.mode-status__resume:not(:disabled, :focus-visible):hover {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	.mode-status__resume:focus-visible {
		color: var(--gl-color-action-quiet-fg);
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -0.1rem;
		background: var(--gl-color-action-quiet-bg-hover);
	}

	.mode-status__resume-verb {
		font-weight: 500;
	}

	.mode-status__resume-arrow {
		--code-icon-size: 1.2rem;
		--code-icon-v-align: text-bottom;

		opacity: 0.85;
	}

	.graph-details-header__branch-link {
		display: inline-flex;
		align-items: center;
		min-width: 0;
		color: inherit;
		text-decoration: none;
	}

	.graph-details-header__branch {
		flex: 0 1 auto;
		min-width: 0;
		max-width: 20rem;
	}

	/* In a mode the branch is a fully inert label: no appearance="button", so gl-branch-name adds
	   no role/tabindex/hover/focus/pointer. This mirrors that button's resting box (padding, font,
	   color, radius) so it looks identical while staying plain readable text — minus the chevron. */
	gl-branch-name.graph-details-header__branch--static {
		padding: var(--gl-space-2) var(--gl-space-4);
		font-size: var(--gl-font-base);
		color: var(--gl-branch-color, var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, inherit));
		cursor: default;
		border-radius: var(--gl-radius-sm);
	}

	.graph-details-header__merge-target {
		display: inline-flex;
		align-items: center;
	}

	.graph-details-header__merge-target-slot {
		display: inline-flex;
		align-items: center;
		min-width: 3.9rem;
		min-height: 2.4rem;
	}

	.graph-details-header__pull-request {
		flex: 0 1 auto;
		min-width: 0;
	}

	.graph-details-header__pull-request--loading {
		display: inline-flex;
		min-width: 3.9rem;
		min-height: 2.4rem;
	}

	.graph-details-header__issues {
		display: flex;
		gap: var(--gl-space-4);
		align-items: center;
		min-width: 0;
		padding-block: 0.2rem 0.4rem;
		padding-inline: var(--gl-panel-padding-inline-start, 1.2rem) var(--gl-panel-padding-inline-end, 1rem);
		font-size: var(--gl-font-sm);
		background-color: var(--gl-metadata-bar-bg);
		border-bottom: var(--gl-border-width) solid var(--gl-metadata-bar-border);
		--gl-chip-overflow-gap: 0.4rem;
	}

	/* When no issues row follows, the branch row owns the trailing border instead. (The paused-op
	   row now leads the strip, so it never follows the branch row.) */
	.graph-details-header__branch-row:not(:has(+ .graph-details-header__issues)) {
		border-bottom: var(--gl-border-width) solid var(--gl-metadata-bar-border);
	}

	.graph-details-header__issues-chips {
		flex: 1 1 auto;
		min-width: 0;
	}

	.issue-chip-group {
		display: inline-flex;
		align-items: center;
		min-width: 0;
		border-radius: var(--gl-radius-sm);
		transition: background-color var(--gl-duration-fast) var(--gl-ease-out);
	}

	.issue-chip-group:hover,
	.issue-chip-group:focus-within {
		background-color: var(--gl-color-action-quiet-bg-hover);
	}

	/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
	.issue-chip-group:not(:disabled, :focus-visible):hover {
		outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
		outline-offset: -1px;
	}

	.issue-chip-group gl-autolink-chip {
		min-width: 0;
	}

	.issue-chip-group__remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 2rem;
		padding: 0 var(--gl-space-4);
		margin-inline-start: -0.2rem;
		color: var(--vscode-descriptionForeground);
		cursor: pointer;
		background: none;
		border: none;
		border-start-start-radius: 0;
		border-start-end-radius: var(--gl-radius-sm);
		border-end-start-radius: 0;
		border-end-end-radius: var(--gl-radius-sm);
		opacity: 0;
		transition:
			opacity var(--gl-duration-fast) var(--gl-ease-out),
			color var(--gl-duration-fast) var(--gl-ease-out);
	}

	.issue-chip-group:hover .issue-chip-group__remove,
	.issue-chip-group:focus-within .issue-chip-group__remove {
		opacity: 1;
	}

	.issue-chip-group__remove:hover {
		color: var(--gl-color-feedback-danger-quiet-fg);
	}

	.issue-chip-group__remove:focus-visible {
		color: var(--gl-color-feedback-danger-quiet-fg);
		outline: var(--gl-border-width) solid var(--gl-color-border-focus);
		outline-offset: -0.1rem;
	}

	.associate-issue-action {
		flex-shrink: 0;
		color: var(--vscode-descriptionForeground);
	}

	.associate-issue-action--trailing {
		margin-inline-start: auto;
	}
`;
