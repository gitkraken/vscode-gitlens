import { css } from 'lit';

export const fileTreeStyles = css`
	:host {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		overflow: hidden;
	}

	webview-pane {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}

	webview-pane[flexible] {
		overflow: hidden;
	}

	/* Document flow (see the \`flow\` property): content height all the way down, no inner scrolling.
	   The pane's content box must not clip either — the virtualizer scrolls (and virtualizes against)
	   its nearest clipping ancestor, which must be the document's column, not this box */
	:host([flow]),
	:host([flow]) webview-pane,
	:host([flow]) webview-pane::part(content),
	:host([flow]) gl-tree-view {
		flex: none;
		overflow: visible;
	}

	/* In document flow a group reads like a section of the document: its summary, controls and files start
	   where the heading's text does, with the chevron hanging to the left — the pane header's chevron
	   (16px with --gl-space-2 either side) and the title's own --gl-space-2 inset */
	:host([flow]) webview-pane::part(content) {
		padding-inline-start: calc(var(--gl-space-2) + 16px + var(--gl-space-2) + var(--gl-space-2));
	}

	/* Checkbox mode: pull the title (and its select-all checkbox) back so the checkbox's left
	   edge sits at the content inset, aligned with the filter box and the commit box's checkbox
	   below — the default non-collapsable title indent lands it 4px to their right. */
	:host([checkable]) webview-pane {
		--gl-webview-pane-title-indent: var(--gl-space-4);
	}

	gl-tree-view {
		flex: 1;
		min-height: 0;
		margin-top: var(--gl-tree-view-margin-top, 0);
		overflow: hidden;
		--gl-decoration-before-font-size: 0.9em;
		--gl-decoration-before-opacity: 0.8;
		--gl-decoration-after-font-size: 0.9em;
		--gl-decoration-after-opacity: 0.8;
	}

	gl-tree-view[filterable] {
		margin-top: var(--gl-tree-view-filterable-margin-top, var(--gl-tree-view-margin-top, 0));
	}

	/* inline-flex matches the original so webview-pane's .label baseline stays centered.
	   width:100% lets inner children (.checkbox-header__title, badge) ellipse against
	   the .title slot's actual width instead of overflow-clipping at max-content.
	   vertical-align:middle pins the wrapper to the line's vertical middle so its taller
	   contents (checkbox + label + badge) center-align with the action buttons. */
	webview-pane [slot='title'] {
		display: inline-flex;
		gap: var(--gl-space-6);
		align-items: center;
		width: 100%;
		min-width: 0;
		vertical-align: middle;
	}

	/* The Stash button's min-height makes the header taller than .label's fixed
	   2.2rem, and webview-pane's header uses default align-items: stretch which falls
	   back to start (top) for children with an explicit height. That puts .label at
	   the top of the header while .header-actions fills it — visually 3px too high.
	   align-items: center re-centers .label so the title content lines up with the
	   action buttons. */

	/* !important is required: webview-pane's own .header rule (specificity 0,1,0) outranks this
	   ::part() selector (0,0,2), so without it webview-pane's default border-top bleeds through
	   wherever the --gl-file-tree-pane-header-border-top var isn't set (compose/review/etc.). */
	webview-pane::part(header) {
		align-items: center;
		margin-inline-end: 0.6rem;
		background-color: inherit;
		border-top: var(--gl-file-tree-pane-header-border-top, none) !important;
	}

	.header-actions {
		display: flex;

		/* Gap separating the consumer's file-set action cluster (leading-actions) from the pane's view toggles (action-nav). */
		gap: var(--gl-header-actions-gap, 0.4rem);
		align-items: center;
	}

	/* Make the slot a flex box (not the default display:contents) so multiple slotted chips form ONE
	   tight cluster riding their own padding — otherwise each becomes a separate header-actions flex
	   item and picks up the cluster↔toggles gap between them. */
	.leading-actions {
		display: flex;
		align-items: center;
	}

	gl-badge {
		flex: 0 1 auto;
		min-width: 0;
		max-width: 100%;

		/* The slot inside (.badge) has content-box sizing + 4px padding, so width:100%
		   makes it overflow the host by 8px. Clipping at the host pins everything to the
		   visible badge box. */
		overflow: hidden;
		font-size: var(--gl-font-micro);
	}

	/* Make the badge slot itself overflow-clip so ellipsis at the wrapper text can
	   actually trigger. box-sizing:border-box + width:100% pins the slot inside the
	   host (instead of overflowing 8px due to default content-box + padding). Display
	   stays as the slot's default inline-flex so vertical centering remains intact.
	   !important is needed because the internal .badge class selector (specificity
	   0,1,0) outranks ::part() (0,0,2). */
	gl-badge::part(base) {
		box-sizing: border-box !important;
		width: 100% !important;
		min-width: 0 !important;
		overflow: hidden !important;
	}

	.checkbox-header__badge-text {
		display: block;
		min-width: 0;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The "+N Mixed" sub-badge nested inside the primary staged badge: keep it intact (don't
	   shrink) so the staged text ellipses first under width pressure, and inset it from that text. */
	gl-badge.checkbox-header__badge-mixed {
		flex: 0 0 auto;
		margin-inline-start: var(--gl-space-4);
		overflow: visible;
	}

	.checkbox-header {
		display: inline-flex;
		flex: 1 1 auto;
		gap: var(--gl-space-6);
		align-items: center;
		min-width: 0;
		padding-block: 5px;
		padding-inline: 2px 0; /* prevent focus ring from clipping */
	}

	/* Document flow: the check-all box and the view toggles on one row between the heading's summary and the
	   files, and the files flush with it — a flat list has no chevrons to leave room for, so the rows lose
	   the tree's gutter and connector column and start on the same edge as the box above them */
	.pane-controls {
		display: flex;
		gap: var(--gl-space-6);
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--gl-space-2) var(--gl-space-4);
	}

	/* Half a checkbox in, so the rows read as the box's content rather than its continuation — list and
	   tree alike; the tree keeps only the indent its folders need */
	:host([flow]) gl-tree-view {
		--gitlens-gutter-width: 0.8rem;
	}

	:host([flow]:not([tree-layout])) gl-tree-view {
		--gitlens-tree-indent: 0;
	}

	.pane-controls__check {
		display: inline-flex;
		gap: var(--gl-space-6);
		align-items: center;
		min-width: 0;
		font-size: var(--gl-font-sm);
		color: var(--vscode-descriptionForeground);
	}

	.pane-controls__check gl-checkbox,
	.checkbox-header gl-checkbox {
		--checkbox-foreground: var(--vscode-sideBarSectionHeader-foreground);
		--checkbox-size: 1.6rem;
		--checkbox-spacing: 0;
		--code-icon-size: 14px;

		flex-shrink: 0;
		margin-block: 0;
	}

	.checkbox-header__label {
		display: inline-flex;
		flex: 1 1 auto;
		gap: var(--gl-space-6);
		align-items: center;
		min-width: 0;
		color: var(--vscode-sideBarSectionHeader-foreground);
	}

	/* Title yields width before the badge — title clips to ellipsis first, then badge clips.
	   The same shape applies to the non-checkbox header path (.file-tree-pane__title) so
	   multi-commit / commit-details file trees ellipse the title before their badge/stats.
	   display:block is required for text-overflow:ellipsis to actually trigger — when
	   the title sits inside a default <slot> (display:contents), some browsers don't
	   blockify its outer display, leaving it inline. */
	.checkbox-header__title,
	.file-tree-pane__title {
		display: block;
		flex: 0 1 auto;
		flex-shrink: 10;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Active state for the toggle chips (e.g. Show/Hide Search). Inherits the chip's own 0.5rem
	   radius so the active background matches the hover/idle box exactly. */
	gl-action-chip.active-toggle {
		color: var(--vscode-inputOption-activeForeground);
		background-color: var(--vscode-inputOption-activeBackground);
	}

	/* KEEP: on the inner part, so the chip's own hover and focus outlines don't replace the on state */
	gl-action-chip.active-toggle::part(base) {
		border-radius: var(--gl-radius-sm);
		outline: var(--gl-border-width) solid
			color-mix(in srgb, var(--vscode-contrastActiveBorder) 0%, var(--vscode-inputOption-activeBorder));
	}
`;
