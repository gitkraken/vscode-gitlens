import * as l10n from '@vscode/l10n';
import type { TemplateResult } from 'lit';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import { scrollableBase, subPanelEnterStyles } from '@gitlens/components/components/styles/lit/base.css.js';
import { cspStyleMap } from '@gitlens/components/cspStyleMap.directive.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { GitFileChangeShape } from '@gitlens/git/models/fileChange.js';
import type { GitFileConflictStatus } from '@gitlens/git/models/fileStatus.js';
import { uncommitted } from '@gitlens/git/models/revision.js';
import {
	canStageCurrent,
	canStageIncoming,
	classifyConflictAction,
} from '@gitlens/git/utils/conflictResolution.utils.js';
import type { ConflictKind } from '@gitlens/git/utils/conflictResolution.utils.js';
import { isConflictStatus } from '@gitlens/git/utils/fileStatus.utils.js';
import { getNumericFormat } from '@gitlens/utils/date.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { ViewFilesLayout } from '../../../../../config.js';
import type { Source } from '../../../../../constants.telemetry.js';
import { createCommandLink } from '../../../../../system/commands.js';
import { getWipFileWebviewItem, serializeWebviewItemContext } from '../../../../../system/webview.js';
import type { DetailsItemTypedContext } from '../../../../plus/graph/detailsProtocol.js';
import { buildFolderContext } from '../../../../plus/graph/detailsProtocol.js';
import type {
	AutoRebaseRunPhase,
	AutoRebaseRunUpdate,
	AutoRebaseSummaryStep,
	ConflictSide,
	ResolveAIUnavailable,
	ResolvedFileSummary,
	ResolveFileError,
	ResolveSkippedFile,
} from '../../../../plus/graph/graphService.js';
import type { AiModelInfo } from '../../../../rpc/services/types.js';
import type { GlAiInput } from '../../../shared/components/ai-input.js';
import type { TreeItemCheckedDetail } from '../../../shared/components/tree/base.js';
import type { FileChangeListItemDetail } from '../../../shared/components/tree/gl-file-tree-pane.js';
import { prunePathsToFiles } from './aiExclusion.js';
import {
	confidenceLevel,
	measureReasoningOverflow,
	renderConfidence,
	renderConsulted,
	renderReasoning,
	resolveDisplayStyles,
	strategyDisplay,
} from './resolveDisplay.js';
import { liveRefineDraft, liveRefineMode, syncRefinePosture } from './shared-panel-helpers.js';
import { renderErrorState, renderLoadingState } from './shared-panel-templates.js';
import {
	panelErrorStyles,
	panelHostStyles,
	panelLoadingStageStyles,
	panelLoadingStyles,
	panelStaleBannerStyles,
} from './shared-panel.css.js';
import '../../../shared/components/ai-input.js';
import '../../../shared/components/branch-name.js';
import '../../../shared/components/button.js';
import '../../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';
import '../../../shared/components/gl-ai-model-chip.js';
import '@gitlens/components/components/overlays/tooltip.js';
import '../../../shared/components/panes/pane-group.js';
import '../../../shared/components/tree/gl-file-tree-pane.js';
import './gl-converging-loading-animation.js';

export type ResolveModeStatus = 'idle' | 'loading' | 'ready' | 'error' | 'applying';

/** Phases where the automatic rebase owns the panel — it's mid-run, so its progress replaces the
 *  status-driven content (an idle tree would read "No conflicted files" before the first pause). */
const autoRebaseRunningPhases = new Set<AutoRebaseRunPhase>(['starting', 'resolving', 'applying', 'continuing']);

/** Short badge label + a distinct icon per conflict kind for the "needs your input" rows. The badge
 *  stays terse — the one-line explanation is carried by the row's message
 *  (`getConflictKindLabel(...).reason`, computed host-side). A per-kind icon replaces a uniform
 *  warning glyph so the list is scannable; the amber tone + section already signal "needs you". */
const conflictKindDisplay: Record<ConflictKind, { label: string; icon: string }> = {
	text: { label: l10n.t('Text'), icon: 'diff' },
	binary: { label: l10n.t('Binary'), icon: 'file-binary' },
	symlink: { label: l10n.t('Symlink'), icon: 'file-symlink-file' },
	submodule: { label: l10n.t('Submodule'), icon: 'repo' },
	'mode-only': { label: l10n.t('File mode'), icon: 'settings-gear' },
	'add-add': { label: l10n.t('Both added'), icon: 'diff-added' },
	'delete-modify': { label: l10n.t('Modified & deleted'), icon: 'diff-modified' },
	'both-deleted': { label: l10n.t('Both deleted'), icon: 'trash' },
	'rename-rename': { label: l10n.t('Both renamed'), icon: 'arrow-swap' },
	'rename-delete': { label: l10n.t('Renamed & deleted'), icon: 'diff-renamed' },
	'rename-modify': { label: l10n.t('Renamed & modified'), icon: 'diff-renamed' },
	unknown: { label: l10n.t('Conflict'), icon: 'warning' },
};

/** Badge display for a still-conflicted (skipped/errored) row; falls back to a generic warning when
 *  the kind couldn't be determined. add/add is refined by status: git splits a real add/add into two
 *  one-sided paths (AU/UA), so only a true AA is "Both added" — AU/UA are labelled by their side. */
function kindDisplay(kind: ConflictKind | undefined, status?: GitFileConflictStatus): { label: string; icon: string } {
	if (kind === 'add-add') {
		if (status === 'AU') return { label: l10n.t('Added (current)'), icon: 'diff-added' };
		if (status === 'UA') return { label: l10n.t('Added (incoming)'), icon: 'diff-added' };
		return { label: l10n.t('Both added'), icon: 'diff-added' };
	}
	return kind != null ? conflictKindDisplay[kind] : { label: l10n.t('Needs review'), icon: 'warning' };
}

/** Conflicted files across a run's recorded steps — the unit users count, where a step is one rebase
 *  pause that can carry several files. `aiOnly` drops `manual` steps (the user resolved those after an
 *  escalation, so they aren't AI's work); `empty-skipped` steps still count, since AI did resolve their
 *  files and the commit only turned out empty afterwards — {@link describeEmptySkipped} is what tells
 *  the user those commits are gone, so the file count alone never reads as a clean run. */
function countResolvedFiles(steps: readonly AutoRebaseSummaryStep[], options?: { aiOnly?: boolean }): number {
	return steps.reduce((count, s) => (options?.aiOnly && s.kind === 'manual' ? count : count + s.files.length), 0);
}

/** Names the commits git dropped for being empty, so a completed run can't report them as kept. A step
 *  legitimately empties whenever its changes are already upstream, so this states the fact without
 *  calling it a loss. */
function describeEmptySkipped(steps: readonly AutoRebaseSummaryStep[]): string | undefined {
	const count = steps.reduce((n, s) => (s.kind === 'empty-skipped' ? n + 1 : n), 0);
	if (count === 0) return undefined;

	return formatPlural(
		l10n.t(
			'{count, plural, one{{count} commit became empty and was skipped.} other{{count} commits became empty and were skipped.}}',
		),
		{ count: count },
	);
}

/**
 * AI conflict-resolution mode panel for the graph WIP details. A third AI mode alongside compose
 * and review — like compose, it curates a checkable file set (here the paused op's conflicted
 * files) rather than a commit scope, and has no Back/Resume (apply is terminal). States: `idle`
 * (a checkable tree of the conflicted files + a Resolve button), `loading` (streamed progress),
 * `ready` (per-file resolutions with an Apply / Refine posture gate), `applying` (uncancellable
 * overlay), and `error`.
 */
@customElement('gl-details-resolve-mode-panel')
export class GlDetailsResolveModePanel extends LitElement {
	static override styles = [
		panelHostStyles,
		panelLoadingStyles,
		panelLoadingStageStyles,
		panelErrorStyles,
		panelStaleBannerStyles,
		scrollableBase,
		subPanelEnterStyles,
		resolveDisplayStyles,
		css`
			/* Matches the fade+slide-up entrance used by compose/review so resolve mode animates in
  instead of popping. The @keyframes comes from subPanelEnterStyles; overflow is gated to
  the animation's lifetime there, reverting to the panelHostStyles :host overflow-y: auto. */
			:host {
				animation: sub-panel-enter var(--gl-duration-medium) var(--gl-ease-out);
			}

			@media (prefers-reduced-motion: reduce) {
				:host {
					animation: none;
				}
			}

			.resolve-panel {
				display: flex;
				flex: 1;
				flex-direction: column;
				min-height: 0;
			}

			.resolve-intro {
				margin: var(--gl-space-8) var(--gl-space-12) var(--gl-space-4);
				color: var(--vscode-descriptionForeground);
			}

			/* Scroll container for the whole ready-state result list (progress + both sections). */
			.resolve-results {
				display: flex;
				flex: 1;
				flex-direction: column;
				min-height: 0;
				overflow-y: auto;
			}

			.resolve-files {
				padding: 0;
				margin: 0;
				list-style: none;
			}

			/* Automatic rebase run — the panel's content while a rebase is automating itself, and after it
  ends when nothing else seeded the panel. Column layout so the step list scrolls between a
  fixed header/progress bar and the fixed stop actions. */
			.auto-rebase {
				display: flex;
				flex: 1;
				flex-direction: column;
				min-height: 0;
			}

			/* Stage for the run's backdrop animation — same relationship review mode uses via
  panel-loading-stage, but on the run's own column layout so the header, progress bar and step
  list keep their positions. Deliberately stops short of the actions row: the animation anchors
  its bucket to the bottom of its own box, so including the footer would tuck the bucket behind
  the button. Everything except the animation is lifted above it. */
			.auto-rebase__stage {
				position: relative;
				display: flex;
				flex: 1;
				flex-direction: column;
				min-height: 0;
				overflow: hidden;
			}

			.auto-rebase__stage > *:not(.panel-loading-stage__anim) {
				position: relative;
				z-index: 1;
			}

			.auto-rebase__header {
				display: flex;
				flex: none;
				gap: var(--gl-space-6);
				align-items: center;
				padding: var(--gl-space-10) var(--gl-space-12) var(--gl-space-6);
				overflow: hidden;
			}

			.auto-rebase__title {
				flex: none;
				font-weight: var(--gl-font-weight-semibold);
			}

			.auto-rebase__onto {
				flex: none;
				color: var(--vscode-descriptionForeground);
			}

			/* What the run is doing right now, pinned under the already-resolved steps. */
			.auto-rebase__activity {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				padding: var(--gl-space-10) var(--gl-space-12);
				color: var(--vscode-descriptionForeground);
			}

			/* Run context above an escalated step's review — a bounded, scrollable band so a long rebase's
  history can't push the actionable resolutions off-screen. */
			.auto-rebase__context {
				display: flex;
				flex: none;
				flex-direction: column;
				border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.auto-rebase__history {
				max-height: 12rem;
				overflow-y: auto;
			}

			.auto-rebase__actions {
				display: flex;
				flex: none;
				gap: var(--gl-space-8);
				justify-content: flex-end;
				padding: var(--gl-space-8) var(--gl-space-12);
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			/* Progress summary above the sections — orientation before detail. */
			.resolve-progress {
				display: flex;
				flex: none;
				flex-direction: column;
				gap: var(--gl-space-6);
				padding: var(--gl-space-10) var(--gl-space-12);
				border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.resolve-progress__text {
				display: flex;
				gap: var(--gl-space-6);
				align-items: baseline;
			}

			.resolve-progress__done {
				font-weight: var(--gl-font-weight-semibold);
			}

			.resolve-progress__sep {
				color: var(--vscode-descriptionForeground);
			}

			.resolve-progress__need {
				font-weight: var(--gl-font-weight-semibold);
				color: var(--gl-color-feedback-warning-quiet-fg);
			}

			.resolve-progress__bar {
				display: flex;
				height: 0.4rem;
				overflow: hidden;
				background: color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
				border-radius: var(--gl-radius-circle);
			}

			/* Two-tone fill: green = resolved fraction, amber = still-needs-input fraction, so the bar reads
  as a split rather than "complete". Segments size by flex-grow = their file count. */
			.resolve-progress__bar-seg {
				flex-basis: 0;
				height: 100%;
			}

			.resolve-progress__bar-seg--done {
				background: var(--gl-color-feedback-success-quiet-fg);
			}

			.resolve-progress__bar-seg--need {
				background: var(--gl-color-feedback-warning-quiet-fg);
			}

			/* Counted, collapsible result-group headers (Resolved / Needs your input). */
			.resolve-section {
				margin: 0;
				font: inherit;
			}

			/* Sticky so the group you're scrolled into stays labelled at the top of the list. */
			.resolve-section__head {
				position: sticky;
				top: 0;
				z-index: 1;
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				width: 100%;
				padding: var(--gl-space-8) var(--gl-space-12) var(--gl-space-6);
				font: inherit;
				color: var(--vscode-descriptionForeground);
				text-align: start;
				cursor: pointer;
				background: var(--gl-color-surface-aside);
				border: none;
			}

			.resolve-section__chevron {
				flex: none;
				transition: transform 0.15s ease;
			}

			.resolve-section__head[aria-expanded='false'] .resolve-section__chevron {
				transform: rotate(calc(var(--gl-dir) * -90deg));
			}

			.resolve-section__status {
				flex: none;
			}

			.resolve-section__head--resolved .resolve-section__status {
				color: var(--gl-color-feedback-success-quiet-fg);
			}

			.resolve-section__head--needs,
			.resolve-section__head--needs .resolve-section__status {
				color: var(--gl-color-feedback-warning-quiet-fg);
			}

			.resolve-section__label {
				font-size: var(--gl-font-sm);
				font-weight: 700;
				text-transform: uppercase;
				letter-spacing: 0.05em;
			}

			.resolve-section__count {
				padding: 0.05rem 0.5rem;
				font-size: var(--gl-font-sm);
				font-weight: 700;
				color: var(--vscode-badge-foreground);
				background: var(--vscode-badge-background);
				border-radius: var(--gl-radius-circle);
			}

			.resolve-section__head--needs .resolve-section__count {
				color: var(--gl-color-feedback-warning-quiet-fg);
				background: color-mix(in srgb, var(--gl-color-feedback-warning-quiet-fg) 22%, transparent);
				border: var(--gl-border-width) solid var(--gl-color-feedback-warning-quiet-border);
			}

			.resolve-file {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-2);
				padding: 0.5rem 1.2rem;
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.resolve-file__head {
				display: flex;
				gap: var(--gl-space-4);
				align-items: center;
			}

			.resolve-file__path {
				flex: 1;
				overflow: hidden;
				text-overflow: ellipsis;
				font-weight: var(--gl-font-weight-semibold);
				text-align: match-parent;
				text-align: -webkit-match-parent;
				white-space: nowrap;
			}

			/* Idle-state checkable conflict tree — fills the space between the intro and the run input. */
			.resolve-tree {
				display: flex;
				flex: 1;
				flex-direction: column;
				min-height: 0;
				overflow: hidden;
			}

			/* The pane group is a flex child with no intrinsic grow — without this it stays at content
  height and the inner gl-file-tree-pane (flex:1; min-height:0; overflow:hidden) collapses its
  tree to ~0 and clips every row. Mirrors the .scope-files__tree webview-pane-group rule in
  shared-panel.css.ts (compose's file curation). */
			.resolve-tree webview-pane-group {
				flex: 1;
				min-height: 0;
				overflow: hidden;
			}

			/* Badge + confidence-pip styles are shared with the auto-rebase summary sheet — see
  resolveDisplayStyles (resolveDisplay.ts) in the styles array above. */

			.resolve-file__reasoning {
				margin: 0;
				color: var(--vscode-descriptionForeground);
				white-space: pre-wrap;
			}

			.resolve-file__error {
				color: var(--gl-color-feedback-danger-quiet-fg);
			}

			/* Rename/rename decision: the two candidate names shown as indented side rows under the header. */
			.resolve-file__sides {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-4);
				padding-inline-start: var(--gl-space-8);
				margin-block: var(--gl-space-6) var(--gl-space-2);
				margin-inline: var(--gl-space-6) 0;
				border-inline-start: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.resolve-file__side {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
			}

			.resolve-file__side-tag {
				flex: none;
				min-width: 5rem;
				font-size: var(--gl-font-sm);
				font-variant: all-small-caps;
				color: var(--vscode-descriptionForeground);
				letter-spacing: 0.02em;
			}

			.resolve-file__side-path {
				flex: 1;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				font-weight: var(--gl-font-weight-semibold);
				text-align: match-parent;
				text-align: -webkit-match-parent;
				white-space: nowrap;
			}

			/* Prominent "View changes" — a labelled toolbar button rather than a bare diff icon. */
			.resolve-file__view {
				flex: none;
			}

			.resolve-file__view-label,
			.resolve-file__action-label {
				margin-inline-start: 0.3rem;
			}

			/* Ready-state action zone: the Refine gate on top, then either the Apply row (Apply posture)
  or the detached refine input (Refine posture) — mirrors compose-plan__actions. The container
  query below keeps the gate label and the right-anchored model tab from colliding when narrow. */
			.resolve-ready-actions {
				display: flex;
				flex: none;
				flex-direction: column;
				gap: var(--gl-space-8);
				padding: var(--gl-space-8) var(--gl-space-12) var(--gl-space-10);
				container: resolve-ready / inline-size;
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.resolve-gate {
				align-self: flex-start;
			}

			/* Once wide enough that the gate label and the model tab can't collide, drop the gate's bottom
  margin to pull the input up tight; narrower, keep it so the tab drops clear below the gate. */
			@container resolve-ready (min-width: 44rem) {
				.resolve-gate {
					margin-bottom: 0;
				}
			}

			/* Apply fills the row (primary, full-width treatment) with Discard inline on the right. */
			.resolve-apply-row {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
			}

			.resolve-apply {
				flex: 1;
				min-width: 0;
			}

			/* The detached refine input self-insets/-centres; inside the already-padded zone that doubles
  the inset, so pin it flush to the zone's content box (mirrors compose's override). Orange-tint
  the Refine submit with the SAME recompose accent compose uses (blue stays reserved for Apply);
  the custom props pierce gl-ai-input's shadow boundary. */
			.resolve-ready-actions > gl-ai-input.resolve-refine-input {
				width: 100%;
				max-width: none;
				margin: 0;
				--gl-resolve-refine-accent: oklch(60% 0.13 62deg);
				--gl-ai-submit-bg: var(--gl-resolve-refine-accent);
				--gl-ai-submit-hover-bg: color-mix(in srgb, #000 15%, var(--gl-resolve-refine-accent));
			}

			/* The per-row "Retry with feedback" button is a toggle — show the standard active-toggle
  background while its feedback input is open (keyed off the existing aria-expanded). */
			.resolve-file__head gl-button[aria-expanded='true'] {
				--button-background: var(--vscode-inputOption-activeBackground);
				--button-foreground: var(--vscode-inputOption-activeForeground);
				--button-border: var(--vscode-inputOption-activeBorder);
			}

			.resolve-actions {
				display: flex;
				flex: none;
				flex-direction: column;
				gap: var(--gl-space-4);
				padding: var(--gl-space-6) var(--gl-space-12);
			}

			/* Match compose/review loading spacing: breathing room above + below the Cancel button. */
			.resolve-cancel {
				align-self: center;
				margin-top: var(--gl-space-10);
				margin-bottom: var(--gl-space-12);
			}

			/* AI became unavailable mid-run — the one notice for every file it left unresolved. */
			.resolve-unavailable {
				flex: none;
				align-items: flex-start;
				margin: var(--gl-space-8) var(--gl-space-12) 0;
			}

			.resolve-unavailable > code-icon {
				margin-top: var(--gl-space-2);
			}

			.resolve-unavailable__content {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-4);
				min-width: 0;
				color: var(--vscode-foreground);
			}

			.resolve-unavailable__title {
				font-weight: var(--gl-font-weight-semibold);
			}

			.resolve-unavailable__action {
				align-self: flex-start;
			}

			/* Per-row feedback input, indented under its file. */
			.resolve-file__feedback {
				display: block;
				margin-top: var(--gl-space-4);
			}
		`,
	];

	@property({ attribute: 'status' }) status: ResolveModeStatus = 'idle';
	@property() errorMessage?: string;
	/** Call to action for the `error` state — set when the run failed because AI is unavailable. */
	@property() errorAction?: ResolveAIUnavailable['action'];
	/** AI became unavailable after some files were resolved — rendered once above the results. */
	@property({ type: Object }) aiUnavailable?: ResolveAIUnavailable;
	@property({ type: Array }) resolutions?: readonly ResolvedFileSummary[];
	@property({ type: Array }) errors?: readonly ResolveFileError[];
	@property({ type: Array }) skipped?: readonly ResolveSkippedFile[];
	@property({ type: Array }) conflictedFiles?: readonly GitFileChangeShape[];
	/** Drives the per-conflict DEFAULT checked state (per-file/multi-select entry defaults just these
	 *  on; undefined = all on). The live run scope is the user-editable {@link includedFiles}, NOT this. */
	@property({ type: Array }) focusedPaths?: readonly string[];
	@property() progressMessage?: string;
	@property({ type: Object }) aiModel?: AiModelInfo;
	/** Engaged anchor's repo path — part of the seed identity so following selection to another WIP
	 *  anchor reseeds (the panel element is reused across anchor switches, not re-mounted). */
	@property() repoPath?: string;
	/** Persisted file-tree layout preference, threaded to the idle `gl-file-tree-pane`. */
	@property() fileLayout: ViewFilesLayout = 'auto';
	/** Paths currently being re-resolved with feedback — drives the per-row busy state. */
	@property({ type: Object }) retryingFiles?: ReadonlySet<string>;
	/** Paths currently being manually resolved via a take-side fallback — drives the per-row busy state. */
	@property({ type: Object }) stagingFiles?: ReadonlySet<string>;
	/** The whole-run prompt, recalled into the "Refine" input (ArrowUp). */
	@property() lastPrompt?: string;
	/** Seed source for the ready-state "Refine Resolutions" posture. Pushed from the engaged resolve
	 *  entry's `refineMode` (captured on mode-leave), so toggling the resolve chip off/on or switching
	 *  rows restores the posture. Seeds {@link _refineMode} once per mount / anchor switch. */
	@property({ type: Boolean }) refineMode = false;
	/** Seed source for the ready-state Refine input's unsubmitted text. Pushed from the engaged resolve
	 *  entry's `refineDraft`. Seeds the refine `gl-ai-input`'s one-shot `.value`, remounted via
	 *  `keyed(repoPath)` so an anchor switch reseeds. */
	@property() refineDraft?: string;
	/** Set when this session was seeded from an automatic-rebase escalation (there are more steps to
	 *  run) — surfaces an "Apply & Resume with AI" action that hands the rest of the rebase back to AI. */
	@property({ type: Boolean }) canResumeAutoRebase = false;
	/** Live state of this repo's automatic rebase run, streamed from the host. While the run is in a
	 *  running phase it owns the panel (see {@link autoRebaseRunningPhases}); once it reaches a terminal
	 *  phase the panel goes back to its `status`, except when there's nothing else to show. */
	@property({ type: Object }) autoRebaseRun?: AutoRebaseRunUpdate;

	/** Rows whose per-file feedback input is expanded. Panel-local UI state. */
	@state() private _expandedRetry = new Set<string>();
	/** Rows whose reasoning is expanded past its clamp. Seeded with low-confidence rows on ready-entry
	 *  (they warrant scrutiny); user toggles override. */
	@state() private _openReasons = new Set<string>();
	/** Rows whose clamped reasoning is taller than the clamp, so a "see more" is worth offering.
	 *  Measured from the DOM after each render — see {@link measureReasoningOverflow}. */
	@state() private _overflowingReasons = new Set<string>();
	/** Session id of an automatic rebase this panel watched running. A finished session sticks around
	 *  host-side (nothing dismisses it until the next run), so the terminal outcome is only shown for a
	 *  run we actually saw execute — otherwise every later entry into Resolve mode would open on a stale
	 *  "Rebase completed" instead of the conflict picker. */
	@state() private _watchedRunId?: string;
	/** Run whose cancellation already asked to leave the mode — not reactive, it only de-dupes the
	 *  request across the renders between the phase landing and the mode actually exiting. */
	private _exitedRunId?: string;
	/** Collapsed result sections (`'resolved'` | `'needs'`) — both expanded by default. */
	@state() private _collapsedSections = new Set<string>();
	/** Ready-state posture: false = Apply (default), true = Refine. Toggled by the "Refine Resolutions"
	 *  gate checkbox — Apply and Refine are mutually-exclusive postures (compose's gate model), so the
	 *  refine input never shares the zone with Apply. Reset to Apply on each ready-entry (see willUpdate). */
	@state() private _refineMode = false;
	/** User check/uncheck DELTAS against the per-anchor default (resolve-all → all checked; focused
	 *  entry → just the focused paths). The effective checked set is DERIVED from the current conflicts
	 *  plus these deltas (see {@link includedFiles}/{@link isChecked}), so it always reflects the live
	 *  conflicts — a conflict resolved away drops out, a new one appears under the default — with no
	 *  stale stored set to reconcile. Reset when the anchor/focus identity changes. */
	@state() private _userChecked = new Set<string>();
	@state() private _userUnchecked = new Set<string>();
	/** Anchor+focus identity the deltas belong to. The panel element is REUSED when following selection
	 *  to another WIP anchor (hide→restore collapses to one render), so deltas must reset on identity
	 *  change here rather than relying on a fresh instance; `repoPath` is in the key so two resolve-all
	 *  anchors don't share key 'all' and leak deltas. */
	private _seedKey: string | undefined;

	/** The live checked set, read by the host's `resolve-run` handler to scope the run. Derived from
	 *  the CURRENT conflicts so it never includes a path that is no longer conflicted. */
	get includedFiles(): ReadonlySet<string> {
		const checked = new Set<string>();
		for (const f of this.conflictedFiles ?? []) {
			if (this.isChecked(f.path)) {
				checked.add(f.path);
			}
		}
		return checked;
	}

	/** Live Refine posture, read by the host on mode-leave to persist onto the engaged entry. Only
	 *  meaningful in the ready state (the gate/refine input only exist there); other states report the
	 *  default so a non-ready leave can't clobber a captured posture. */
	get refineModeLive(): boolean {
		return liveRefineMode(this.status, this._refineMode);
	}

	/** Live unsubmitted Refine text, read by the host on mode-leave. Empty unless the refine input is
	 *  actually mounted (ready + refine posture). */
	get refineDraftLive(): string {
		return liveRefineDraft(
			this.status,
			this._refineMode,
			() => this.renderRoot.querySelector<GlAiInput>('gl-ai-input.resolve-refine-input')?.currentValue,
		);
	}

	/** Default-checked state for a conflict: resolve-all entry checks everything; a focused entry
	 *  (single/multi-file) checks only its paths. */
	private isCheckedByDefault(path: string): boolean {
		return this.focusedPaths == null || this.focusedPaths.length === 0 || this.focusedPaths.includes(path);
	}

	/** Effective checked state = the default, overridden by the user's explicit check/uncheck delta. */
	private isChecked(path: string): boolean {
		if (this._userChecked.has(path)) return true;
		if (this._userUnchecked.has(path)) return false;
		return this.isCheckedByDefault(path);
	}

	override willUpdate(changedProperties: Map<string, unknown>): void {
		// Ready always opens in Apply posture — the shared Refine-posture lifecycle below resets the
		// gate on EVERY ready entry (deliberately unlike compose, which only resets on a successful
		// run). A refine (or per-row retry) re-run returns through loading→ready, so resetting here
		// means the refreshed resolutions show Apply — not a still-ticked gate hiding it. Placed
		// before the early-returning identity block so it can't be skipped.
		if (changedProperties.has('status') && this.status === 'ready') {
			// Auto-expand the reasoning of low-confidence resolutions so the risky ones get scrutiny.
			this._openReasons = new Set(
				(this.resolutions ?? [])
					.filter(r => r.reasoning && confidenceLevel(r.confidence) === 'low')
					.map(r => r.filePath),
			);
		}

		// Shared Refine-posture lifecycle (see `syncRefinePosture`): resets on every ready entry (see
		// above), then reseeds the live posture from the persisted `refineMode` on mount and on an
		// anchor switch (the element is reused across WIP-row switches). The seed is gated on the
		// property changing — the entry only writes it on mode-leave, so it's stable during a session
		// and never fights the local toggle. Placed BEFORE the early-returning identity block below.
		const refinePosture = syncRefinePosture(changedProperties, {
			status: this.status,
			refineMode: this._refineMode,
			persistedRefineMode: this.refineMode,
			resetOnEveryReadyEntry: true,
		});
		if (refinePosture != null) {
			this._refineMode = refinePosture;
		}

		// Automatic-rebase steps arrive collapsed: while the run is live the row worth watching is the
		// activity line below them, and a long rebase would otherwise push it off-screen. Seeding the
		// collapsed set (rather than inverting the default in `renderSection`) means a user who expands a
		// step keeps it expanded as later steps land.
		if (changedProperties.has('autoRebaseRun')) {
			const run = this.autoRebaseRun;
			if (run != null && autoRebaseRunningPhases.has(run.phase)) {
				this._watchedRunId = run.sessionId;
			}

			// A cancelled run restored the branch, and a conflict-free one never opens a summary sheet (the
			// host only opens one for a run that recorded steps) — either way nothing is left to review, so
			// ask to leave resolve mode rather than settle on an outcome panel. Fired from `willUpdate` (the
			// earliest hook after the phase lands) and once per run, so a re-render can't re-request the exit.
			const nothingToReview =
				run != null && (run.phase === 'aborted' || (run.phase === 'completed' && !run.steps.length));
			if (nothingToReview && run.sessionId === this._watchedRunId && this._exitedRunId !== run.sessionId) {
				this._exitedRunId = run.sessionId;
				this.emit('auto-rebase-exit');
			}

			const steps = run?.steps;
			if (steps?.length) {
				const previous = (changedProperties.get('autoRebaseRun') as AutoRebaseRunUpdate | undefined)?.steps;
				const seen = previous?.length ?? 0;
				if (steps.length > seen) {
					const next = new Set(this._collapsedSections);
					for (const step of steps.slice(seen)) {
						next.add(`auto-rebase-step-${step.step}`);
					}
					this._collapsedSections = next;
				}
			}
		}

		// Reset the user deltas when the anchor/focus identity changes (fresh entry, or following
		// selection to another WIP). Gated to the identity inputs so the sort+join isn't recomputed on
		// unrelated reactive updates (progressMessage, retryingFiles, …).
		if (changedProperties.has('focusedPaths') || changedProperties.has('repoPath')) {
			const focusKey = this.focusedPaths != null ? `focus:${this.focusedPaths.toSorted().join('\n')}` : 'all';
			const seedKey = `${this.repoPath ?? ''}|${focusKey}`;
			if (this._seedKey !== seedKey) {
				this._seedKey = seedKey;
				this._userChecked = new Set();
				this._userUnchecked = new Set();
				return;
			}
		}

		// Drop deltas for paths no longer conflicted so a stale uncheck can't resurrect to suppress a
		// path that drops then re-conflicts in the same session (and the sets don't grow unbounded).
		// `prunePathsToFiles` skips the transient empty/undefined `conflictedFiles` during refetch.
		if (changedProperties.has('conflictedFiles')) {
			const checked = prunePathsToFiles(this._userChecked, this.conflictedFiles);
			if (checked != null) {
				this._userChecked = checked;
			}
			const unchecked = prunePathsToFiles(this._userUnchecked, this.conflictedFiles);
			if (unchecked != null) {
				this._userUnchecked = unchecked;
			}
		}
	}

	override updated(): void {
		// Whether a reasoning block is actually clipped can only be known from the laid-out DOM, so the
		// "see more" affordance is decided here rather than from the text. Returns undefined when nothing
		// changed, which keeps this from looping (the assignment re-renders).
		const overflowing = measureReasoningOverflow(this.renderRoot, this._overflowingReasons);
		if (overflowing != null) {
			this._overflowingReasons = overflowing;
		}
	}

	override render(): unknown {
		return html`<div class="resolve-panel" role="region" aria-label=${l10n.t('Resolve conflicts')}>
			${this.renderContent()}
		</div>`;
	}

	private renderContent(): unknown {
		const run = this.autoRebaseRun;
		if (run != null) {
			// Mid-run the rebase owns the panel outright — there's no resolve session to show yet, and an
			// idle tree would claim "No conflicted files" between pauses.
			if (autoRebaseRunningPhases.has(run.phase)) return this.renderAutoRebaseRunning(run);
			// Terminal, and nothing seeded the panel (no escalation handoff) — report the outcome rather
			// than dropping back to an empty idle tree. A conflict escalation lands on `ready` instead and
			// takes the normal path below. Gated on having watched the run: a finished session lingers
			// host-side, and a later unrelated entry into Resolve mode must get the conflict picker.
			// Conflicted files left in the working tree (detached automation) take the idle picker instead —
			// the outcome view has nothing to act on and would strand the user; `renderIdle` keeps the run's
			// context above the tree.
			if (this.status === 'idle' && run.sessionId === this._watchedRunId && !this.conflictedFiles?.length) {
				return this.renderAutoRebaseFinished(run);
			}
		}

		switch (this.status) {
			case 'loading':
				return this.renderLoading();
			case 'applying':
				return renderLoadingState(l10n.t('Applying resolutions…'));
			case 'error':
				return renderErrorState(
					this.errorMessage,
					l10n.t('An error occurred while resolving conflicts.'),
					'resolve-error-retry',
					'resolve-error-back',
					this.renderAIUnavailableAction(this.errorAction),
				);
			case 'ready':
				return this.renderReady();
			default:
				return this.renderIdle();
		}
	}

	private renderLoading(): unknown {
		// Converging-streams animation sits behind the spinner + progress + cancel as decoration;
		// it self-disables under prefers-reduced-motion.
		return html`
			<div class="panel-loading-stage">
				<gl-converging-loading-animation class="panel-loading-stage__anim"></gl-converging-loading-animation>
				<div class="panel-loading-stage__foreground">
					${renderLoadingState(this.progressMessage ?? l10n.t('Resolving conflicts…'))}
					<gl-button
						class="resolve-cancel"
						appearance="secondary"
						@click=${() => this.emit('resolve-cancel')}
					>
						${l10n.t('Cancel')}
					</gl-button>
				</div>
			</div>
		`;
	}

	/** The automatic rebase mid-run: what it's rebasing, how far along, every step it has already
	 *  resolved, what it's doing right now, and how to stop it. */
	private renderAutoRebaseRunning(run: AutoRebaseRunUpdate): unknown {
		const done = run.step != null ? run.step.current - 1 : 0;
		const remaining = run.step != null ? Math.max(run.step.total - done, 0) : 0;
		const resolvedFiles = countResolvedFiles(run.steps);

		// The converging animation (the one resolve mode already uses for its own AI runs) backs the run the
		// way review mode stages its analysis. It spans the content only, NOT the actions row: the animation
		// places its bucket relative to its own height, so covering the footer would tuck the bucket behind
		// the button. Purely decoration — it self-disables under prefers-reduced-motion.
		return html`
			<div class="auto-rebase">
				<div class="auto-rebase__stage">
					<gl-converging-loading-animation
						class="panel-loading-stage__anim"
					></gl-converging-loading-animation>
					${this.renderAutoRebaseHeader(run)}
					${
						run.step != null
							? html`<div class="resolve-progress">
									<span class="resolve-progress__text">
										<span class="resolve-progress__done"
											>${l10n.t('Step {current} of {total}', {
												current: getNumericFormat()(run.step.current),
												total: getNumericFormat()(run.step.total),
											})}</span
										>
										${
											resolvedFiles > 0
												? html`<span class="resolve-progress__sep">·</span
														><span
															>${formatPlural(
																l10n.t(
																	'{count, plural, one{{count} conflicted file resolved} other{{count} conflicted files resolved}}',
																),
																{ count: resolvedFiles },
															)}</span
														>`
												: nothing
										}
									</span>
									<span class="resolve-progress__bar" aria-hidden="true">
										<span
											class="resolve-progress__bar-seg resolve-progress__bar-seg--done"
											style=${cspStyleMap({ 'flex-grow': String(done) })}
										></span>
										<span
											class="resolve-progress__bar-seg resolve-progress__bar-seg--need"
											style=${cspStyleMap({ 'flex-grow': String(remaining) })}
										></span>
									</span>
								</div>`
							: nothing
					}
					<div class="resolve-results scrollable">
						${this.renderAutoRebaseSteps(run)}
						<div class="auto-rebase__activity">
							<code-icon icon="loading" modifier="spin"></code-icon>
							<span>${run.message ?? l10n.t('Rebasing…')}</span>
						</div>
					</div>
				</div>
				<div class="auto-rebase__actions">
					<gl-tooltip content=${l10n.t('Abort the rebase and restore the branch to its pre-rebase state')}>
						<gl-button appearance="secondary" @click=${() => this.emit('auto-rebase-cancel')}
							>${l10n.t('Cancel Rebase')}</gl-button
						>
					</gl-tooltip>
				</div>
			</div>
		`;
	}

	/** A finished run with nothing seeded into the panel — the outcome plus whatever steps it recorded, so
	 *  the panel doesn't fall back to an empty conflict tree the moment the rebase ends. */
	private renderAutoRebaseFinished(run: AutoRebaseRunUpdate): unknown {
		// Only AI's own resolutions earn the "with AI" credit — a run that escalated and was finished by
		// hand has `manual` steps, and claiming those would overstate what automation did.
		const resolvedByAi = countResolvedFiles(run.steps, { aiOnly: true });
		// Git drops a step whose resolution left nothing to commit — a completed run has to say so here,
		// where the eye lands, not only on the step row further down.
		const emptied = describeEmptySkipped(run.steps);
		// Like the cancelled message below, only reachable for a render or two before the mode exit
		// lands (see `auto-rebase-exit`).
		const noStepsMessage = run.unchanged
			? run.branch
				? l10n.t('Rebase completed — {branch} had nothing to rewrite.', { branch: run.branch })
				: l10n.t('Rebase completed — the branch had nothing to rewrite.')
			: l10n.t('Rebase completed — no conflicts.');
		const outcome =
			run.phase === 'completed'
				? [
						resolvedByAi > 0
							? formatPlural(
									l10n.t(
										'{count, plural, one{Rebase completed — {count} conflicted file resolved with AI.} other{Rebase completed — {count} conflicted files resolved with AI.}}',
									),
									{ count: resolvedByAi },
								)
							: run.steps.length > 0
								? l10n.t('Rebase completed — you resolved every conflict.')
								: noStepsMessage,
						emptied,
					]
						.filter(Boolean)
						.join(' ')
				: run.phase === 'aborted'
					? // A cancelled run leaves the mode (see `auto-rebase-exit`), so this is only reachable for
						// the render or two before that lands — kept accurate rather than removed so a missed
						// exit degrades to a correct message instead of an empty panel.
						run.branch
						? l10n.t('Rebase cancelled — {branch} is unchanged.', { branch: run.branch })
						: l10n.t('Rebase cancelled — the branch is unchanged.')
					: run.phase === 'undone'
						? run.branch
							? l10n.t('Rebase undone — {branch} was restored.', { branch: run.branch })
							: l10n.t('Rebase undone — the branch was restored.')
						: run.phase === 'failed'
							? l10n.t('Rebase failed.')
							: // An escalation's own message says why it stopped — notably that a `stopped` reason was
								// the user's own doing, not a problem the rebase ran into.
								(run.escalation?.message ?? l10n.t('Rebase paused — it needs your attention.'));

		return html`
			<div class="auto-rebase">
				${this.renderAutoRebaseHeader(run)}
				<p class="resolve-intro">${outcome}</p>
				${
					run.steps.length > 0
						? html`<div class="resolve-results scrollable">${this.renderAutoRebaseSteps(run)}</div>`
						: nothing
				}
				${
					// An escalated run left the rebase paused for the user — keep the toast's actions
					// available here durably, since the toast itself is transient and the palette command
					// (`Continue with Auto-Rebase`) isn't discoverable from the panel
					run.phase === 'escalated'
						? html`<div class="auto-rebase__actions">
								<gl-tooltip
									content=${l10n.t(
										'Let AI continue the rebase from here — resolving any remaining conflicts and finishing the remaining steps',
									)}
								>
									<gl-button @click=${() => this.emit('auto-rebase-resume')}
										>${l10n.t('Resume with AI')}</gl-button
									>
								</gl-tooltip>
								<gl-tooltip
									content=${l10n.t('Abort the rebase and restore the branch to its pre-rebase state')}
								>
									<gl-button appearance="secondary" @click=${() => this.emit('auto-rebase-cancel')}
										>${l10n.t('Abort Rebase')}</gl-button
									>
								</gl-tooltip>
							</div>`
						: nothing
				}
			</div>
		`;
	}

	/** Where in an automatic rebase this review sits — shown above the escalated step's resolutions, or above
	 *  the idle picker when the user resolves by hand, so the handoff keeps the run's context (which step, and
	 *  what the earlier steps decided) instead of looking like a standalone resolve. Only for a run this panel
	 *  watched; see {@link _watchedRunId}. */
	private renderAutoRebaseContext(): unknown {
		const run = this.autoRebaseRun;
		if (run == null || run.sessionId !== this._watchedRunId) return nothing;

		return html`<div class="auto-rebase__context">
			<div class="auto-rebase__header">
				<code-icon icon="gl-merge"></code-icon>
				<span class="auto-rebase__title">${l10n.t('Auto-Rebase')}</span>
				${
					run.step != null
						? html`<span class="auto-rebase__onto"
								>${l10n.t('paused at step {current} of {total}', {
									current: getNumericFormat()(run.step.current),
									total: getNumericFormat()(run.step.total),
								})}</span
							>`
						: nothing
				}
			</div>
			${
				run.steps.length > 0
					? html`<div class="auto-rebase__history">${this.renderAutoRebaseSteps(run)}</div>`
					: nothing
			}
		</div>`;
	}

	private renderAutoRebaseHeader(run: AutoRebaseRunUpdate): unknown {
		return html`<div class="auto-rebase__header">
			<code-icon icon="gl-merge"></code-icon>
			<span class="auto-rebase__title">${l10n.t('Auto-Rebase')}</span>
			${
				run.branch && run.upstream
					? localizedContent(l10n.t('{branch} onto {upstream}'), {
							branch: html`<gl-branch-name .name=${run.branch}></gl-branch-name>`,
							upstream: html`<gl-branch-name .name=${run.upstream}></gl-branch-name>`,
						})
					: run.branch
						? html`<gl-branch-name .name=${run.branch}></gl-branch-name>`
						: run.upstream
							? localizedContent(l10n.t('onto {upstream}'), {
									upstream: html`<gl-branch-name .name=${run.upstream}></gl-branch-name>`,
								})
							: nothing
			}
		</div>`;
	}

	/** Each already-resolved step as its own collapsed group. Collapsed by default: the interesting row is
	 *  the live activity below them, and a long rebase would otherwise push it off-screen. */
	private renderAutoRebaseSteps(run: AutoRebaseRunUpdate): unknown {
		return repeat(
			run.steps,
			step => step.step,
			step => this.renderAutoRebaseStep(step),
		);
	}

	private renderAutoRebaseStep(step: AutoRebaseSummaryStep): unknown {
		const key = `auto-rebase-step-${step.step}`;
		const label =
			step.kind === 'empty-skipped'
				? l10n.t('Step {current} of {total} — became empty, skipped', {
						current: getNumericFormat()(step.step),
						total: getNumericFormat()(step.totalSteps),
					})
				: step.kind === 'manual'
					? l10n.t('Step {current} of {total} — resolved by you', {
							current: getNumericFormat()(step.step),
							total: getNumericFormat()(step.totalSteps),
						})
					: l10n.t('Step {current} of {total}', {
							current: getNumericFormat()(step.step),
							total: getNumericFormat()(step.totalSteps),
						});

		return this.renderSection(
			key,
			label,
			step.files.length,
			step.kind === 'conflicts' ? 'pass' : 'circle-outline',
			repeat(
				step.files,
				f => f.filePath,
				f => this.renderResolution(f, { readonly: true, reasonKey: `${step.step}:${f.filePath}` }),
			),
			'step',
		);
	}

	/** Memoized `.filesLayout` payload for the inner pane — a fresh literal per render would trip
	 * the pane's tree-model rebuild via Lit's reference-equality dirty check. */
	private _paneFilesLayout?: { layout: ViewFilesLayout };
	private get paneFilesLayout(): { layout: ViewFilesLayout } {
		let cached = this._paneFilesLayout;
		if (cached?.layout !== this.fileLayout) {
			cached = { layout: this.fileLayout };
			this._paneFilesLayout = cached;
		}
		return cached;
	}

	private renderIdle(): unknown {
		const files = this.conflictedFiles ?? [];

		// Only checked files carry a state entry; the rest default to unchecked.
		let checkedCount = 0;
		const checkableStates = new Map<string, { state?: 'checked' }>();
		for (const f of files) {
			if (this.isChecked(f.path)) {
				checkableStates.set(f.path, { state: 'checked' });
				checkedCount++;
			}
		}

		return html`
			${this.renderAutoRebaseContext()}
			<p class="resolve-intro">
				${l10n.t('Choose the conflicts to resolve with AI, then review each resolution before applying.')}
			</p>
			<div class="resolve-tree">
				<webview-pane-group flexible>
					<gl-file-tree-pane
						.files=${files}
						?checkable=${true}
						?multi-selectable=${true}
						?show-file-icons=${true}
						.collapsable=${false}
						.filesLayout=${this.paneFilesLayout}
						.checkableStates=${checkableStates}
						.fileContext=${this.getFileContext}
						.folderContext=${(folder: { relativePath: string }) => buildFolderContext(this.repoPath, folder)}
						.contextRevision=${this.repoPath}
						selection-action="file-open"
						check-action="resolve"
						empty-text=${l10n.t('No conflicted files')}
						@file-checked=${this.onFileChecked}
						@gl-check-all=${this.onToggleCheckAll}
						@file-open=${(e: CustomEvent<FileChangeListItemDetail>) =>
							this.emit('resolve-open-file', { filePath: e.detail.path })}
					></gl-file-tree-pane>
				</webview-pane-group>
			</div>
			<div class="resolve-actions">
				<gl-ai-input
					multiline
					active
					rows="2"
					button-label=${l10n.t('Resolve')}
					busy-label=${l10n.t('Resolving conflicts…')}
					event-name="resolve-run"
					placeholder=${l10n.t('Optional guidance — e.g. "prefer incoming for generated files"')}
					?disabled=${checkedCount === 0}
					disabled-reason=${l10n.t('Select Conflicts to Resolve')}
					.value=${this.lastPrompt}
				>
					<gl-ai-model-chip slot="footer" .model=${this.aiModel}></gl-ai-model-chip>
				</gl-ai-input>
			</div>
		`;
	}

	/** Toggle a single conflicted file in/out of the resolve set. */
	private onFileChecked(e: CustomEvent<TreeItemCheckedDetail>): void {
		if (!e.detail.context) return;

		const [file] = e.detail.context as unknown as GitFileChangeShape[];
		if (!file) return;

		const checked = new Set(this._userChecked);
		const unchecked = new Set(this._userUnchecked);
		this.applyChecked(file.path, e.detail.checked, checked, unchecked);
		this._userChecked = checked;
		this._userUnchecked = unchecked;
	}

	/** Check/uncheck-all from the tree header — applies to all conflicted paths (the resolve tree has
	 *  no search box, so `gl-check-all` carries every conflict, not a filtered subset). */
	private onToggleCheckAll(e: CustomEvent<{ checked: boolean; paths: readonly string[] }>): void {
		const checked = new Set(this._userChecked);
		const unchecked = new Set(this._userUnchecked);
		for (const path of e.detail.paths) {
			this.applyChecked(path, e.detail.checked, checked, unchecked);
		}
		this._userChecked = checked;
		this._userUnchecked = unchecked;
	}

	/** Record `path`'s new checked state as a delta from its default — clearing the delta when the
	 *  state matches the default so the sets stay minimal and keep tracking future default changes. */
	private applyChecked(path: string, checked: boolean, userChecked: Set<string>, userUnchecked: Set<string>): void {
		userChecked.delete(path);
		userUnchecked.delete(path);
		if (checked !== this.isCheckedByDefault(path)) {
			(checked ? userChecked : userUnchecked).add(path);
		}
	}

	private getFileContext = (file: GitFileChangeShape): string | undefined => {
		if (!this.repoPath) return undefined;

		// Two-char `XY` conflict statuses (UU/AA/UD/DU/AU/UA/DD) carry the side semantics
		// the stage-current/incoming commands need; the generic single-char 'U' from
		// `isConflictStatus` doesn't, so we treat it as a regular unstaged file and skip
		// the conflict modifiers.
		let webviewItem: string;
		if (isConflictStatus(file.status) && file.status !== 'U') {
			const conflictStatus = file.status;
			const modifiers: string[] = ['+conflict'];
			if (canStageCurrent(conflictStatus)) {
				modifiers.push('+canStageCurrent');
			}
			if (canStageIncoming(conflictStatus)) {
				modifiers.push('+canStageIncoming');
			}
			webviewItem = `gitlens:file${modifiers.join('')}`;
		} else {
			webviewItem = getWipFileWebviewItem(file);
		}

		const context: DetailsItemTypedContext = {
			webviewItem: webviewItem,
			webviewItemValue: {
				type: 'file',
				path: file.path,
				repoPath: this.repoPath,
				sha: uncommitted,
				staged: file.staged,
				status: file.status,
			},
		};

		return serializeWebviewItemContext(context);
	};

	/** Toggle the ready-state Apply/Refine posture from the "Refine Resolutions" gate checkbox. */
	private handleToggleRefineMode(e: Event): void {
		this._refineMode = (e.target as { checked?: boolean }).checked ?? !this._refineMode;
	}

	private renderReady(): unknown {
		const resolutions = this.resolutions ?? [];
		const errors = this.errors ?? [];
		const skipped = this.skipped ?? [];
		const applicable = resolutions.filter(r => r.strategy !== 'skipped').length;
		// Always show the count when there's something to apply ("Apply 1 Resolution" / "Apply 3
		// Resolutions"); the disabled/none case reads the plain noun so it never says "0" or "all".
		const applyLabel =
			applicable === 0
				? l10n.t('Apply Resolutions')
				: formatPlural(
						l10n.t('{count, plural, one{Apply {count} Resolution} other{Apply {count} Resolutions}}'),
						{
							count: applicable,
						},
					);

		const resolvedCount = resolutions.length;
		const needCount = skipped.length + errors.length;
		const total = resolvedCount + needCount;

		// Resuming hands the rebase back to `git rebase --continue`, which can't proceed while any file
		// is still conflicted — so it requires the step *fully* resolved: at least one applied
		// resolution, nothing left needing input, and no `skipped`-strategy resolution (those apply
		// nothing and leave the file conflicted). "Apply Resolutions" has no such constraint — it can
		// apply a partial set and leave the rest for manual handling.
		const canResume = applicable > 0 && needCount === 0 && applicable === resolvedCount;

		return html`
			${this.renderAutoRebaseContext()}
			${
				total > 0
					? html`<div class="resolve-progress">
							<span class="resolve-progress__text">
								<span class="resolve-progress__done"
									>${l10n.t('{resolved} of {total} resolved', {
										resolved: getNumericFormat()(resolvedCount),
										total: getNumericFormat()(total),
									})}</span
								>
								${
									needCount > 0
										? html`<span class="resolve-progress__sep">·</span
												><span class="resolve-progress__need"
													>${l10n.t('{count} need your input', {
														count: getNumericFormat()(needCount),
													})}</span
												>`
										: nothing
								}
							</span>
							<span class="resolve-progress__bar" aria-hidden="true">
								<span
									class="resolve-progress__bar-seg resolve-progress__bar-seg--done"
									style=${cspStyleMap({ 'flex-grow': String(resolvedCount) })}
								></span>
								<span
									class="resolve-progress__bar-seg resolve-progress__bar-seg--need"
									style=${cspStyleMap({ 'flex-grow': String(needCount) })}
								></span>
							</span>
						</div>`
					: nothing
			}
			${this.renderAIUnavailable(errors)}
			<div class="resolve-results scrollable">
				${
					resolvedCount > 0
						? this.renderSection(
								'resolved',
								l10n.t('Resolved'),
								resolvedCount,
								'pass',
								repeat(
									resolutions,
									r => r.filePath,
									r => this.renderResolution(r),
								),
								'resolved',
							)
						: nothing
				}
				${
					needCount > 0
						? this.renderSection(
								'needs',
								l10n.t('Needs your input'),
								needCount,
								'warning',
								this.renderNeedsBody(skipped, errors),
								'needs',
							)
						: nothing
				}
			</div>
			<div class="resolve-ready-actions">
				<gl-checkbox
					class="resolve-gate"
					?checked=${this._refineMode}
					@gl-change-value=${this.handleToggleRefineMode}
				>
					<code-icon icon="wand"></code-icon> ${l10n.t('Refine Resolutions')}
				</gl-checkbox>
				${
					this._refineMode
						? keyed(
								this.repoPath,
								html`<gl-ai-input
									appearance="detached"
									class="resolve-refine-input"
									multiline
									rows="2"
									button-label=${l10n.t('Refine Resolutions')}
									busy-label=${l10n.t('Re-resolving…')}
									event-name="resolve-refine"
									placeholder=${l10n.t('Refine all — e.g. "prefer incoming for generated files"')}
									.recall=${this.lastPrompt}
									.value=${this.refineDraft}
								>
									<gl-ai-model-chip slot="footer" .model=${this.aiModel}></gl-ai-model-chip>
									<gl-button
										slot="actions"
										appearance="secondary"
										@click=${() => this.emit('resolve-discard')}
										>${l10n.t('Discard')}</gl-button
									>
								</gl-ai-input>`,
							)
						: html`<div class="resolve-apply-row">
								${
									this.canResumeAutoRebase
										? html`<gl-tooltip
												content=${
													canResume
														? l10n.t('Apply these resolutions and let AI finish the rebase')
														: l10n.t('Resolve the remaining conflicts before resuming')
												}
											>
												<gl-button
													class="resolve-apply"
													full
													?disabled=${!canResume}
													@click=${() => this.emit('resolve-apply-and-resume')}
													>${l10n.t('Apply & Resume with AI')}</gl-button
												>
											</gl-tooltip>`
										: nothing
								}
								${(() => {
									const applyButton = html`<gl-button
										class="resolve-apply"
										full
										appearance=${ifDefined(this.canResumeAutoRebase ? 'secondary' : undefined)}
										?disabled=${applicable === 0}
										@click=${() => this.emit('resolve-apply-all')}
										>${applyLabel}</gl-button
									>`;
									// Explain the disabled state via an external tooltip (real `?disabled` blocks the
									// button's own hover), mirroring the summary sheet's Undo button pattern.
									return applicable === 0
										? html`<gl-tooltip content=${l10n.t('No resolutions ready to apply')}
												>${applyButton}</gl-tooltip
											>`
										: applyButton;
								})()}
								<gl-button appearance="secondary" @click=${() => this.emit('resolve-discard')}
									>${l10n.t('Discard')}</gl-button
								>
							</div>`
				}
			</div>
		`;
	}

	/** A collapsible, counted result group (Resolved / Needs your input, or one automatic-rebase step).
	 *  Uses an `h3` with the toggle as its button so assistive tech gets real section headings.
	 *  `variant` drives the accent styling; `key` is the collapse identity, which for rebase steps is
	 *  per-step and so can't double as the class. */
	private renderSection(
		key: string,
		label: string,
		count: number,
		icon: string,
		body: unknown,
		variant: 'resolved' | 'needs' | 'step' = 'step',
	): unknown {
		const expanded = !this._collapsedSections.has(key);
		// Header + rows share one group so the sticky header has room to stick while its rows scroll —
		// a header sticky inside a header-height wrapper has nowhere to travel.
		return html`<div class="resolve-section" role="group" aria-label=${label}>
			<button
				class="resolve-section__head resolve-section__head--${variant}"
				aria-expanded=${expanded}
				@click=${() => this.toggleSection(key)}
			>
				<code-icon class="resolve-section__chevron" icon="chevron-down"></code-icon>
				<code-icon class="resolve-section__status" icon=${icon}></code-icon>
				<span class="resolve-section__label">${label}</span>
				<span class="resolve-section__count">${getNumericFormat()(count)}</span>
			</button>
			${
				expanded
					? html`<ul class="resolve-files">
							${body}
						</ul>`
					: nothing
			}
		</div>`;
	}

	private toggleSection(key: string): void {
		const next = new Set(this._collapsedSections);
		if (next.has(key)) {
			next.delete(key);
		} else {
			next.add(key);
		}
		this._collapsedSections = next;
	}

	private toggleReason(filePath: string): void {
		const next = new Set(this._openReasons);
		if (next.has(filePath)) {
			next.delete(filePath);
		} else {
			next.add(filePath);
		}
		this._openReasons = next;
	}

	/** One resolved file. `options.reasonKey` scopes the reasoning expand/collapse state — automatic-rebase
	 *  steps pass a step-qualified key so the same path resolved at two steps toggles independently.
	 *  `options.readonly` drops the retry and View Changes affordances: a step already applied and
	 *  committed can't be re-resolved, and its before/after diffs live in the summary sheet. */
	private renderResolution(r: ResolvedFileSummary, options?: { readonly?: boolean; reasonKey?: string }): unknown {
		const readonly = options?.readonly ?? false;
		const reasonKey = options?.reasonKey ?? r.filePath;
		const display = strategyDisplay[r.strategy];
		const canViewDiff = r.virtualRef != null && !readonly;
		const retrying = this.retryingFiles?.has(r.filePath) ?? false;
		const expanded = this._expandedRetry.has(r.filePath);
		const reasonOpen = this._openReasons.has(reasonKey);
		return html`<li class="resolve-file">
			<div class="resolve-file__head">
				<span
					class="resolve-file__badge ${display.warn ? 'resolve-file__badge--warn' : ''}"
					title=${l10n.t('Resolution strategy')}
				>
					<code-icon icon=${display.icon} size="11"></code-icon
					><span class="resolve-file__badge-text">${display.label}</span>
				</span>
				<span class="resolve-file__path" dir="auto">${r.filePath}</span>
				${renderConfidence(confidenceLevel(r.confidence))}
				${
					canViewDiff
						? html`<gl-button
								appearance="toolbar"
								class="resolve-file__view"
								aria-label=${l10n.t('View resolved changes for {file}', { file: r.filePath })}
								@click=${() => this.emit('resolve-view-diff', { filePath: r.filePath })}
							>
								<code-icon icon="diff"></code-icon
								><span class="resolve-file__view-label">${l10n.t('View Changes')}</span>
							</gl-button>`
						: nothing
				}
				${
					readonly
						? nothing
						: html`<gl-tooltip
								content=${retrying ? l10n.t('Re-resolving…') : l10n.t('Retry with feedback')}
							>
								<gl-button
									appearance="toolbar"
									aria-label=${
										retrying
											? l10n.t('Re-resolving {file}…', { file: r.filePath })
											: l10n.t('Retry {file} with feedback', { file: r.filePath })
									}
									aria-expanded=${expanded}
									?disabled=${retrying}
									@click=${() => this.toggleRetry(r.filePath)}
								>
									<code-icon
										icon=${retrying ? 'loading' : 'feedback'}
										modifier=${retrying ? 'spin' : ''}
									></code-icon>
								</gl-button>
							</gl-tooltip>`
				}
			</div>
			${renderReasoning(reasonKey, r.reasoning, {
				expanded: reasonOpen,
				overflowing: this._overflowingReasons.has(reasonKey),
				filePath: r.filePath,
				onToggle: () => this.toggleReason(reasonKey),
			})}
			${renderConsulted(r.consulted, r.filePath)}
			${
				!readonly && expanded
					? html`<gl-ai-input
							class="resolve-file__feedback"
							multiline
							active
							floating-footer
							rows="1"
							button-label=${l10n.t('Retry')}
							busy-label=${l10n.t('Re-resolving…')}
							event-name="resolve-row-retry"
							placeholder=${l10n.t('What was wrong? e.g. "keep the new import, drop the old one"')}
							.busy=${retrying}
							@resolve-row-retry=${(e: CustomEvent<{ prompt?: string }>) => this.onRowRetry(r.filePath, e)}
						>
							<gl-ai-model-chip slot="footer" .model=${this.aiModel}></gl-ai-model-chip>
						</gl-ai-input>`
					: nothing
			}
		</li>`;
	}

	private toggleRetry(filePath: string): void {
		const next = new Set(this._expandedRetry);
		if (next.has(filePath)) {
			next.delete(filePath);
		} else {
			next.add(filePath);
		}
		this._expandedRetry = next;
	}

	/** Re-emit the row's `gl-ai-input` submit as `resolve-retry-file` carrying the file path (the
	 *  input only knows the prompt). Stop the inner event so it doesn't reach the host directly. */
	private onRowRetry(filePath: string, e: CustomEvent<{ prompt?: string }>): void {
		e.stopPropagation();
		const prompt = e.detail?.prompt;
		if (!prompt) return;

		// Collapse the feedback input on submit — while the retry is in flight, the row's feedback
		// toggle shows a spinner instead.
		const next = new Set(this._expandedRetry);
		next.delete(filePath);
		this._expandedRetry = next;

		this.emit('resolve-retry-file', { filePath: filePath, prompt: prompt });
	}

	/** The run-level notice for files left unresolved because AI became unavailable — those rows carry no
	 *  message of their own. Counted from the rows still listed, so it shrinks as the user takes sides and
	 *  goes away once none are left. */
	private renderAIUnavailable(errors: readonly ResolveFileError[]): unknown {
		const notice = this.aiUnavailable;
		if (notice == null) return nothing;

		const count = errors.reduce((n, e) => (e.message == null ? n + 1 : n), 0);
		if (count === 0) return nothing;

		return html`<div class="stale-banner resolve-unavailable" role="status">
			<code-icon icon="warning" aria-hidden="true"></code-icon>
			<div class="resolve-unavailable__content">
				<span class="resolve-unavailable__title"
					>${formatPlural(
						l10n.t(
							'{count, plural, one{AI is unavailable, so {count} file wasn’t resolved} other{AI is unavailable, so {count} files weren’t resolved}}',
						),
						{ count: count },
					)}</span
				>
				<span>${notice.message}</span>
				${this.renderAIUnavailableAction(notice.action)}
			</div>
		</div>`;
	}

	private renderAIUnavailableAction(action: ResolveAIUnavailable['action']): TemplateResult | undefined {
		if (action !== 'purchase-credits') return undefined;

		return html`<gl-button
			class="resolve-unavailable__action"
			appearance="secondary"
			href=${createCommandLink<Source>('gitlens.ai.purchaseCredits', {
				source: 'graph',
				detail: { location: 'graph-details:resolve' },
			})}
			>${l10n.t('Get More Credits')}
			<code-icon icon="link-external" slot="suffix" aria-hidden="true"></code-icon>
		</gl-button>`;
	}

	/** Builds the "Needs your input" list. Each rename/rename pair (both target paths share the same
	 *  original `renameOf`) is collapsed into a single decision row so the user sees both candidate names
	 *  and their side together — instead of two disconnected half-rows each with one take-side button. */
	private renderNeedsBody(skipped: readonly ResolveSkippedFile[], errors: readonly ResolveFileError[]): unknown {
		const renameGroups = new Map<string, ResolveSkippedFile[]>();
		const singles: ResolveSkippedFile[] = [];
		for (const s of skipped) {
			if (s.kind === 'rename-rename' && s.renameOf != null) {
				const group = renameGroups.get(s.renameOf);
				if (group != null) {
					group.push(s);
				} else {
					renameGroups.set(s.renameOf, [s]);
				}
			} else {
				singles.push(s);
			}
		}

		return html`${repeat(
			singles,
			s => s.filePath,
			s => this.renderSkipped(s),
		)}${repeat(
			[...renameGroups],
			([renameOf]) => renameOf,
			([renameOf, group]) => this.renderRenameGroup(renameOf, group),
		)}${repeat(
			errors,
			e => e.filePath,
			e => this.renderError(e),
		)}`;
	}

	/** A rename/rename decision: the original file was renamed to a different name on each side. Shows
	 *  both candidate names with their side + a take-side button, so the user can pick which name to
	 *  keep — taking a side keeps that name and deletes the other (the host resolves the pair). */
	private renderRenameGroup(renameOf: string, group: readonly ResolveSkippedFile[]): unknown {
		// Current side first, then incoming, so the order is stable regardless of how git listed them.
		const ordered = group.toSorted((a, b) => (a.canStageCurrent ? 0 : 1) - (b.canStageCurrent ? 0 : 1));
		return html`<li class="resolve-file">
			<div class="resolve-file__head">
				<span class="resolve-file__badge resolve-file__badge--warn" title=${l10n.t('Needs manual resolution')}>
					<code-icon icon="arrow-swap" size="11"></code-icon
					><span class="resolve-file__badge-text">${l10n.t('Both renamed')}</span>
				</span>
				<span class="resolve-file__path" dir="auto">${renameOf}</span>
			</div>
			<p class="resolve-file__reasoning">
				${l10n.t('“{file}” was renamed differently on each side', { file: renameOf })}
			</p>
			<div class="resolve-file__sides">${ordered.map(entry => this.renderRenameSide(entry))}</div>
		</li>`;
	}

	/** One side of a rename/rename decision: the candidate name + which side it came from + its take-side
	 *  and open actions. */
	private renderRenameSide(entry: ResolveSkippedFile): unknown {
		const status = entry.conflictStatus;
		const staging = this.stagingFiles?.has(entry.filePath) ?? false;
		const side: ConflictSide = entry.canStageCurrent ? 'current' : 'incoming';
		return html`<div class="resolve-file__side">
			<span class="resolve-file__side-tag">${side === 'current' ? l10n.t('Current') : l10n.t('Incoming')}</span>
			<span class="resolve-file__side-path" dir="auto">${entry.filePath}</span>
			${status != null ? this.renderTakeSideButton(entry.filePath, side, status, staging) : nothing}
			<gl-tooltip content=${l10n.t('Open in the merge editor')}>
				<gl-button
					appearance="toolbar"
					aria-label=${l10n.t('Open {file} in the merge editor', { file: entry.filePath })}
					@click=${() => this.emit('resolve-open-file', { filePath: entry.filePath })}
				>
					<code-icon icon="go-to-file"></code-icon>
				</gl-button>
			</gl-tooltip>
		</div>`;
	}

	/** A still-conflicted file the resolver couldn't auto-resolve (no parseable markers — binary,
	 *  symlink, mode, rename, …). Not retryable with AI, but the user can take a side manually. */
	private renderSkipped(s: ResolveSkippedFile): unknown {
		const badge = kindDisplay(s.kind, s.conflictStatus);
		// Keep the message interpolation flush inside the <p> — `.resolve-file__reasoning` is `pre-wrap`,
		// so any newline/indent around it would render as literal blank space before the text.
		const message = s.conflictStatus == null ? l10n.t('This file is no longer conflicted.') : s.message;
		return html`<li class="resolve-file">
			<div class="resolve-file__head">
				<span class="resolve-file__badge resolve-file__badge--warn" title=${l10n.t('Needs manual resolution')}>
					<code-icon icon=${badge.icon} size="11"></code-icon
					><span class="resolve-file__badge-text">${badge.label}</span>
				</span>
				<span class="resolve-file__path" dir="auto">${s.filePath}</span>
				${this.renderFallbackActions(s)}
			</div>
			<p class="resolve-file__reasoning">${message}</p>
		</li>`;
	}

	/** A file the AI resolver errored on. Offer the same manual take-side fallback so the user isn't
	 *  dead-ended — taking a side doesn't depend on the AI succeeding. When the conflict type is known
	 *  (binary/symlink/rename/…), label it so a non-text conflict doesn't read as a generic failure. */
	private renderError(e: ResolveFileError): unknown {
		const badge = e.kind != null ? kindDisplay(e.kind, e.conflictStatus) : undefined;
		return html`<li class="resolve-file">
			<div class="resolve-file__head">
				<code-icon class="resolve-file__error" icon="error"></code-icon>
				${
					badge != null
						? html`<span
								class="resolve-file__badge resolve-file__badge--warn"
								title=${l10n.t('Conflict type')}
								><code-icon icon=${badge.icon} size="11"></code-icon
								><span class="resolve-file__badge-text">${badge.label}</span></span
							>`
						: nothing
				}
				<span class="resolve-file__path" dir="auto">${e.filePath}</span>
				${this.renderFallbackActions(e)}
			</div>
			${e.message != null ? html`<p class="resolve-file__reasoning resolve-file__error">${e.message}</p>` : nothing}
		</li>`;
	}

	/** Manual take-side actions for a skipped/errored row, rendered as right-aligned toolbar icons in the
	 *  row head (mirroring the resolved rows). Gated by which sides have content to take; renders nothing
	 *  when the file is no longer conflicted. */
	private renderFallbackActions(file: ResolveSkippedFile | ResolveFileError): unknown {
		const status = file.conflictStatus;
		if (status == null) return nothing;

		const staging = this.stagingFiles?.has(file.filePath) ?? false;

		const buttons: unknown[] = [];
		if (file.canStageCurrent) {
			buttons.push(this.renderTakeSideButton(file.filePath, 'current', status, staging));
		}
		if (file.canStageIncoming) {
			buttons.push(this.renderTakeSideButton(file.filePath, 'incoming', status, staging));
		}
		// both-deleted (DD): neither side has content — the only resolution is to confirm the deletion.
		if (!file.canStageCurrent && !file.canStageIncoming && file.kind === 'both-deleted') {
			buttons.push(this.renderTakeSideButton(file.filePath, 'delete', status, staging));
		}

		// Open the conflicted file in the 3-way merge editor to inspect both sides before choosing. A
		// both-deleted file has no working-tree content to open, so skip it there.
		if (file.kind !== 'both-deleted') {
			buttons.push(html`<gl-tooltip content=${l10n.t('Open in the merge editor')}>
				<gl-button
					appearance="toolbar"
					aria-label=${l10n.t('Open {file} in the merge editor', { file: file.filePath })}
					@click=${() => this.emit('resolve-open-file', { filePath: file.filePath })}
				>
					<code-icon icon="go-to-file"></code-icon>
				</gl-button>
			</gl-tooltip>`);
		}

		return buttons.length > 0 ? buttons : nothing;
	}

	/** A take-side action as a right-aligned toolbar button (icon + label), mirroring the resolved rows.
	 *  Uses GitLens' accept-side glyphs — gl-accept-left = current/ours, gl-accept-right = incoming/theirs
	 *  (the same icons the WIP conflict tree uses) — or trash when the side resolves to a deletion. */
	private renderTakeSideButton(
		filePath: string,
		side: ConflictSide,
		status: GitFileConflictStatus,
		staging: boolean,
	): unknown {
		const isDelete = side === 'delete' ? true : classifyConflictAction(status, side) === 'delete';
		const icon = isDelete ? 'trash' : side === 'current' ? 'gl-accept-left' : 'gl-accept-right';
		const label = isDelete
			? l10n.t('Delete File')
			: side === 'current'
				? l10n.t('Take Current')
				: l10n.t('Take Incoming');
		return html`<gl-button
			appearance="toolbar"
			aria-label=${
				isDelete
					? l10n.t('Delete File for {file}', { file: filePath })
					: side === 'current'
						? l10n.t('Take Current for {file}', { file: filePath })
						: l10n.t('Take Incoming for {file}', { file: filePath })
			}
			?disabled=${staging}
			@click=${() => this.emit('resolve-take-side', { filePath: filePath, side: side })}
		>
			<code-icon icon=${staging ? 'loading' : icon} modifier=${staging ? 'spin' : ''}></code-icon
			><span class="resolve-file__action-label">${label}</span>
		</gl-button>`;
	}

	private emit(name: string, detail?: unknown): void {
		this.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true, composed: true }));
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-details-resolve-mode-panel': GlDetailsResolveModePanel;
	}
}
