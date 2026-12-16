import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import type { PropertyValues } from 'lit';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { scrollableBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { basename } from '@gitlens/utils/path.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { AgentSessionState } from '../../../../../agents/models/agentSessionState.js';
import type { WebviewTelemetryEvents } from '../../../../../constants.telemetry.js';
import { createCommandLink } from '../../../../../system/commands.js';
import type { AgentSessionCategory, StickyDetailResolver } from '../../../shared/agentUtils.js';
import {
	agentPhaseToCategory,
	canResolvePermission,
	createAgentSessionArchiveHref,
	createAgentSessionKeplerHref,
	createStickyDetailResolver,
	describeAgentSession,
	filterAgentSessionsForFamily,
	formatAgentElapsed,
	fpField,
	getAgentPhaseLabel,
	getAgentSessionOpenActions,
	isAgentSessionCurrentInFamily,
	permissionFingerprint,
	sortAgentSessions,
} from '../../../shared/agentUtils.js';
import { emitTelemetrySentEvent } from '../../../shared/telemetry.js';
import { graphStateContext } from '../context.js';
import './gl-graph-coachmark.js';
import '../../../shared/components/badges/badge.js';
import '../../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import '../../../shared/components/skeleton-loader.js';
import '../../../shared/components/agents-banner.js';
import '@gitlens/components/components/overlays/tooltip.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-kanban': GlGraphKanban;
	}

	interface GlobalEventHandlersEventMap {
		'gl-graph-kanban-close': CustomEvent<void>;
		/** Card click: target session's worktree WIP. `commonPath` is the session's owning-repo
		 *  common path — required by the host to encode the right primary/secondary WIP sha when the
		 *  session belongs to a different repo than the graph's currently-selected one. */
		'gl-graph-kanban-open-session': CustomEvent<{
			worktreePath: string | undefined;
			commonPath: string | undefined;
			sessionId: string;
		}>;
	}
}

/** Low-frequency refresh interval so the column buckets (idle → inactive) and the elapsed
 *  labels ('Working · 5m') stay live. Without this the kanban renders a frozen snapshot once
 *  agentSessions stops pushing — sessions never cross the 60-min inactiveThresholdMs without an
 *  unrelated signal change. 30s strikes a balance between liveness and re-render churn for a
 *  view that's often left open across long agent runs. */
const liveTickIntervalMs = 30 * 1000;

/** Buckets a session is placed in. `inactive` is a time-derived split of `idle` — the live
 *  AgentSessionPhase has no such state, so the kanban derives it from `lastActivity`. */
type KanbanColumnId = 'needs-input' | 'working' | 'idle' | 'inactive';

interface KanbanColumnDef {
	readonly id: KanbanColumnId;
	readonly label: string;
}

/** Sessions whose phase is idle AND haven't ticked an activity event in this many ms drop into
 *  the Inactive column. 60 minutes keeps short coffee breaks in Idle while genuinely abandoned
 *  sessions surface as Inactive without further user action. */
const inactiveThresholdMs = 60 * 60 * 1000;

const columns: readonly KanbanColumnDef[] = [
	{ id: 'needs-input', label: l10n.t('Needs Input') },
	{ id: 'working', label: l10n.t('Working') },
	{ id: 'idle', label: l10n.t('Idle') },
	{ id: 'inactive', label: l10n.t('Inactive') },
];

/** The cards' `data-telemetry-action` attributes that report `graph/kanban/sessionAction`, mapped to
 *  their telemetry names through the events map (same table style as the sidebar's
 *  `graphSidebarActionTelemetry`) so the DOM attributes and the metric can't drift. Permission actions
 *  are deliberately absent — their event carries a different payload. */
type SessionActionTelemetryAttribute = 'open-session' | 'resume-session' | 'open-plan' | 'open-in-kepler';

const sessionActionTelemetryNames: Record<
	SessionActionTelemetryAttribute,
	WebviewTelemetryEvents['graph/kanban/sessionAction']['action']
> = {
	'open-session': 'openSession',
	'resume-session': 'resumeSession',
	'open-plan': 'openPlanFile',
	'open-in-kepler': 'openInKepler',
};

function columnIdForSession(session: AgentSessionState): KanbanColumnId {
	// Terminal sessions are done — group them with the abandoned/idle-too-long Inactive column
	// rather than surfacing them as live Idle work.
	if (session.phase === 'ended') return 'inactive';

	if (session.phase === 'waiting' || session.pendingPermission != null) return 'needs-input';

	if (session.phase === 'working') return 'working';

	const last = session.lastActivity;
	if (Number.isFinite(last) && Date.now() - last > inactiveThresholdMs) return 'inactive';

	return 'idle';
}

function sessionSubtitle(session: AgentSessionState): string | undefined {
	const wt = session.worktree;
	if (wt == null) return undefined;

	return wt.branch?.name ?? wt.name ?? wt.path.split('/').pop();
}

@customElement('gl-graph-kanban')
export class GlGraphKanban extends SignalWatcher(LitElement) {
	static override styles = [
		scrollableBase,
		css`
			:host {
				display: flex;
				flex-direction: column;
				width: 100%;
				height: 100%;
				min-height: 0;
				color: var(--vscode-foreground);
				background-color: var(--vscode-editor-background);
				--gl-kanban-card-bg: var(--vscode-sideBar-background, var(--vscode-editor-background));
				--gl-kanban-card-border: var(--gl-color-border-raised);
				--gl-kanban-column-gap: 1.2rem;
				--gl-kanban-card-radius: var(--gl-radius-sm);
			}

			/* Section is a flex column so the header stays auto-sized at the top and the body
gets the remaining height (via flex: 1 / min-height: 0). Without this, <section>'s
default block layout produces a content-sized body that never overflows — both the
horizontal column scroll and the per-column vertical scroll silently disappear. */
			section {
				display: flex;
				flex: 1 1 auto;
				flex-direction: column;
				width: 100%;
				min-height: 0;
			}

			.header {
				display: flex;
				flex: none;
				gap: var(--gl-space-8);
				align-items: center;
				min-height: 3.2rem;

				/* 0.6rem right so the close button sits at a tight inset matching the visualizations
 * toolbar; left stays at 1.2rem for the title's breathing room. min-height + tight
 * vertical padding matches the Treemap/Visual History toolbar height (3.2rem). */
				padding-block: var(--gl-space-4);
				padding-inline: var(--gl-space-12) var(--gl-space-6);
				border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.header__title {
				display: flex;
				gap: var(--gl-space-8);
				align-items: baseline;
				font-size: var(--gl-font-base);
				font-weight: var(--gl-font-weight-semibold);
			}

			.header__title h2 {
				padding: 0;
				margin: 0;
				font: inherit;
				font-size: var(--gl-font-sm);
				font-weight: var(--gl-font-weight-semibold);
				text-transform: uppercase;
				white-space: nowrap;
			}

			.header__count {
				font-size: var(--gl-font-sm);
				color: var(--vscode-descriptionForeground);
			}

			/* Experimental stamp uses the shared gl-badge with appearance=experimental. Sits inside
.header__title, between the title h2 and the session count, signalling that the whole
view (not just one control) is experimental. */
			.header__experimental gl-badge {
				--gl-badge-font-size: 0.95rem;
			}

			.header__close {
				margin-inline-start: auto;
			}

			.agents-banner {
				/* No bottom margin — .body below has its own 1.2rem padding-top, so an extra
 * margin-bottom here would double up to 2.4rem of visual gap. */
				display: block;
				margin: var(--gl-space-12) var(--gl-space-12) 0;
			}

			.body {
				display: grid;
				flex: 1 1 auto;
				grid-auto-columns: minmax(24rem, 1fr);
				grid-auto-flow: column;
				gap: var(--gl-kanban-column-gap);
				min-height: 0;
				padding: var(--gl-space-12);
				overflow: auto hidden;

				/* Hint to the browser to GPU-composite the scrolling layer. Without this, horizontal
 scroll of the kanban body forces a full document repaint per frame; with it the
 browser can scroll the existing layer's painted bitmap. */
				will-change: scroll-position;
			}

			.column {
				display: flex;
				flex-direction: column;
				min-height: 0;

				/* Paint isolation: confine column-internal repaints (card hover/scroll) so the
 browser doesn't re-layout the whole kanban body when one column scrolls or a
 card hover-state changes. contain:content enables layout, paint, and style
 containment but keeps the column's intrinsic size correct (no size). */
				contain: content;
				overflow: hidden;
				background-color: color-mix(in srgb, var(--vscode-editor-background) 92%, transparent);
				border: var(--gl-border-width) solid var(--gl-kanban-card-border);
				border-radius: var(--gl-kanban-card-radius);
			}

			.column__heading {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				padding: var(--gl-space-8) var(--gl-space-10);
				font-size: var(--gl-font-sm);
				font-weight: var(--gl-font-weight-semibold);
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.04em;
				border-bottom: var(--gl-border-width) solid var(--gl-kanban-card-border);
			}

			.column__heading[data-column='needs-input'] {
				color: var(--gl-agent-waiting-color);
			}

			.column__heading[data-column='working'] {
				color: var(--gl-agent-working-color);
			}

			.column__heading-label {
				padding: 0;
				margin: 0;
				font: inherit;
			}

			.column__count {
				margin-inline-start: auto;
				font-size: var(--gl-font-micro);
				font-weight: var(--gl-font-weight-regular);
				color: var(--vscode-descriptionForeground);
				text-transform: none;
				letter-spacing: 0;
			}

			.column__list {
				display: flex;
				flex: 1 1 auto;
				flex-direction: column;
				gap: var(--gl-space-8);
				min-height: 0;
				padding: var(--gl-space-8);
				overflow-y: auto;

				/* Same GPU-composite hint as the body. Each column scrolls independently when its
 card list overflows; promoting the layer keeps per-column vertical scroll smooth. */
				will-change: scroll-position;
			}

			.column__empty {
				padding: var(--gl-space-4) var(--gl-space-2);
				font-size: var(--gl-font-sm);
				font-style: italic;
				color: var(--vscode-descriptionForeground);
			}

			.card {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-6);
				contain-intrinsic-size: auto 10rem;
				padding: 0.9rem 1rem;

				/* Off-screen cards skip layout and paint entirely via content-visibility, keeping long
 columns (Inactive collects every ended session) cheap to lay out and scroll.
 contain-intrinsic-size reserves a placeholder box while skipped — its auto keyword
 keeps the last-rendered size once a card has been painted, so scrollbar jitter stays
 minimal as cards enter the viewport. */
				content-visibility: auto;
				font: inherit;
				color: inherit;
				text-align: start;
				appearance: none;
				cursor: pointer;
				background-color: var(--gl-kanban-card-bg);
				border: var(--gl-border-width) solid var(--gl-kanban-card-border);
				border-radius: var(--gl-kanban-card-radius);
				box-shadow: 0 1px 0 rgb(0 0 0 / 6%);
			}

			.card:hover {
				background-color: var(--vscode-list-hoverBackground, var(--gl-kanban-card-bg));
				border-color: var(--vscode-focusBorder, var(--gl-kanban-card-border));
			}

			.card:focus-visible {
				outline: var(--gl-border-width) solid var(--gl-color-border-focus);
				outline-offset: -1px;
			}

			/* A ghost (visited-but-not-current) card — same dim idiom as the details panel's
 .card--ghost (opacity 0.6), applied on top of whichever column accent the card
 otherwise carries. */
			.card--ghost {
				opacity: 0.6;
			}

			.card[data-column='needs-input'] {
				border-inline-start: 2px solid var(--gl-agent-waiting-color);
			}

			.card[data-column='working'] {
				border-inline-start: 2px solid var(--gl-agent-working-color);
			}

			.card[data-column='idle'] {
				border-inline-start: 2px solid var(--gl-agent-idle-color);
			}

			.card[data-column='inactive'] {
				border-inline-start: 2px solid color-mix(in srgb, var(--gl-agent-idle-color) 50%, transparent);
			}

			.card__head {
				display: flex;
				gap: var(--gl-space-6);
				align-items: baseline;
				justify-content: space-between;
			}

			.card__title {
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				font-size: var(--gl-font-md);
				font-weight: var(--gl-font-weight-semibold);
				white-space: nowrap;
			}

			.card__phase {
				font-size: var(--gl-font-micro);
				font-weight: 500;
				color: var(--vscode-descriptionForeground);
				white-space: nowrap;
			}

			.card[data-column='needs-input'] .card__phase {
				color: var(--gl-agent-waiting-color);
			}

			.card[data-column='working'] .card__phase {
				color: var(--gl-agent-working-color);
			}

			/* 2nd row: subtitle on the left, Open Session icon button on the right. Always laid out
even when the subtitle is missing so the Open Session stays visually anchored. */
			.card__sub-row {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				justify-content: space-between;
				min-height: 1.8rem;
			}

			.card__subtitle {
				flex: 1 1 auto;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				font-size: var(--gl-font-micro);
				color: var(--vscode-descriptionForeground);
				text-align: match-parent;
				text-align: -webkit-match-parent;
				white-space: nowrap;
			}

			.card__open,
			.card__kepler,
			.card__archive {
				flex: none;
			}

			.card__detail {
				display: -webkit-box;
				overflow: hidden;
				-webkit-line-clamp: 3;
				font-size: var(--gl-font-sm);
				line-height: 1.4;
				color: var(--vscode-foreground);
				-webkit-box-orient: vertical;
			}

			.card__actions {
				display: flex;
				gap: var(--gl-space-4);
				align-items: center;
				justify-content: flex-end;
				margin-top: var(--gl-space-2);
			}

			.card__permission-actions {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-4);
				align-items: center;
				margin-inline-end: auto;
			}

			.card__permission-actions-hint {
				/* Shares the action row to the left of the buttons and absorbs the available
 space, truncating before the actions wrap. */
				flex: 1 1 0;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				font-size: var(--gl-font-micro);
				color: var(--vscode-descriptionForeground);
				white-space: nowrap;
			}

			.card__actions gl-button {
				--button-padding: 0 0.8rem;
			}

			.empty-state {
				display: flex;
				flex: 1 1 auto;
				flex-direction: column;
				gap: var(--gl-space-6);
				align-items: center;
				justify-content: center;
				padding: var(--gl-space-20);
				color: var(--vscode-descriptionForeground);
				text-align: center;
			}

			.empty-state code-icon {
				--code-icon-size: 2.4rem;

				color: var(--vscode-descriptionForeground);
			}
		`,
	];

	/** Drives only the coach-mark auto-show trigger; mounting this view is itself the mode entry. */
	@property({ type: Boolean, attribute: 'graph-ready' }) graphReady = false;

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	/** Periodic re-render driver. Connected on `connectedCallback`, cleared on disconnect so we
	 *  don't leak intervals across hot-reloads or component re-mounts. Drives `columnIdForSession`
	 *  and `formatAgentElapsed` to re-evaluate against the wall clock — without this, sessions
	 *  never migrate idle → inactive and elapsed labels stay frozen across long quiet stretches. */
	private _liveTickHandle?: ReturnType<typeof setInterval>;

	/** Memoized derived view: sorted + bucketed sessions. The host pushes a fresh `agentSessions`
	 *  array reference on every per-session delta (status, prompt, phase) — even when no card
	 *  actually changes column. Re-running `sortAgentSessions` (O(n log n)) and the bucketing pass
	 *  (O(n) plus per-session `columnIdForSession` clock reads) on every render contributes
	 *  noticeably to hover/scroll jank when sessions push often. Cache by the array identity AND
	 *  a coarse 10-second wall-clock bucket so the bucketing stays live across the inactive
	 *  threshold without invalidating on every tick. */
	private _bucketsCache?: {
		sessionsRef: readonly AgentSessionState[];
		clockBucket: number;
		sorted: AgentSessionState[];
		buckets: Map<KanbanColumnId, AgentSessionState[]>;
	};

	/** Memoized family filter, keyed on raw-array identity AND `family`. `graphState.agentSessions`
	 *  gets a fresh array reference on every host push even when only a foreign-family session
	 *  changed — without this, `buildBuckets`'s own identity-keyed cache (`_bucketsCache`) would
	 *  miss on every such push despite the filtered content being unchanged. */
	private _familyFilterCache?: {
		sessionsRef: readonly AgentSessionState[];
		family: string | undefined;
		// `graphState.worktreePaths` arrives on a DIFFERENT notification channel than
		// `agentSessions` — comparing this reference too (not just `sessionsRef`/`family`) catches a
		// worktree add/remove that would otherwise serve a stale filtered list.
		worktreePathsRef: readonly string[] | undefined;
		filtered: AgentSessionState[];
	};

	/** Monotonically-increasing tick counter mixed into {@link computeFingerprint} so the periodic
	 *  live-tick deterministically invalidates the no-op-render guard once per interval — without
	 *  it, `shouldUpdate` would short-circuit the tick (session content is unchanged across the
	 *  tick) and elapsed labels / idle→inactive bucket flips would freeze. The host's
	 *  agentSessions pushes don't increment this; they change `agentSessions` content, which the
	 *  fingerprint already detects on its own. */
	private _tickGeneration = 0;

	/** Last rendered fingerprint — see {@link computeFingerprint}. Compared in `shouldUpdate` to
	 *  skip renders for no-op host pushes (same sessions, identical visible fields). Captured in
	 *  `update` so a `shouldUpdate=true` result always corresponds to a real render, even if
	 *  exceptions later abort the cycle. */
	private _lastFingerprint?: string;

	/** Progressive-reveal counter: how many columns (in {@link columns} priority order) render
	 *  real cards. Starts at 0 so the first paint draws only the board chrome — header plus
	 *  column shells with skeleton placeholders — and the rAF scheduler (`_revealFrameHandle`)
	 *  reveals one more column per animation frame. Mixed into {@link computeFingerprint} (the
	 *  `r` prefix) so each reveal step survives the no-op-render dedupe even when session data is
	 *  unchanged. */
	private _revealedColumns = 0;

	/** rAF handle for the progressive reveal above — one frame per column, kicked off in
	 *  `connectedCallback` and cancelled on disconnect alongside the live-tick interval so a fast
	 *  toggle away neither leaks frames nor mutates a detached element. */
	private _revealFrameHandle?: number;

	/** Sticky "current tool call" resolver shared with the details panel — see
	 *  {@link createStickyDetailResolver}. Hides the brief inter-tool-call flicker where
	 *  `session.statusDetail` empties before the next tool latches, by holding the last live tool
	 *  detail for the resolver's default 3s window. Permission detail lines are not stickified —
	 *  they reflect a steady state rather than a stream of events. */
	private readonly _stickyResolver: StickyDetailResolver = createStickyDetailResolver();

	/** Filters `sessions` down to the selected repo's family, returning a STABLE reference across
	 *  renders when the raw array reference and `family` haven't changed — required so
	 *  `buildBuckets`'s own identity-keyed cache (see {@link _bucketsCache}) doesn't miss on every
	 *  host push. */
	private familyFilteredSessions(sessions: readonly AgentSessionState[]): AgentSessionState[] {
		const family = this.family;
		const worktreePaths = this.graphState.worktreePaths;
		const cache = this._familyFilterCache;
		if (cache?.sessionsRef === sessions && cache?.family === family && cache?.worktreePathsRef === worktreePaths) {
			return cache.filtered;
		}

		const filtered = filterAgentSessionsForFamily(sessions, family, this.familyWorktreePaths);
		this._familyFilterCache = {
			sessionsRef: sessions,
			family: family,
			worktreePathsRef: worktreePaths,
			filtered: filtered,
		};
		return filtered;
	}

	private buildBuckets(sessions: readonly AgentSessionState[]): {
		sorted: AgentSessionState[];
		buckets: Map<KanbanColumnId, AgentSessionState[]>;
	} {
		// 10s coarse clock bucket — re-runs the bucketing at most once per 10s independent of the
		// 30s tick, which is enough granularity for idle → inactive transitions (60-min threshold)
		// without rebucketing on every signal push.
		const clockBucket = Math.floor(Date.now() / 10_000);
		const cache = this._bucketsCache;
		if (cache?.sessionsRef === sessions && cache?.clockBucket === clockBucket) {
			return { sorted: cache.sorted, buckets: cache.buckets };
		}

		const sorted = sortAgentSessions(sessions);
		const buckets = new Map<KanbanColumnId, AgentSessionState[]>();
		for (const session of sorted) {
			const column = columnIdForSession(session);
			const list = buckets.get(column);
			if (list != null) {
				list.push(session);
			} else {
				buckets.set(column, [session]);
			}
		}
		this._bucketsCache = { sessionsRef: sessions, clockBucket: clockBucket, sorted: sorted, buckets: buckets };

		// Drop sticky-detail entries for sessions no longer in the live set. Cheap to do here
		// because we already have `sorted` in hand; only runs on cache-miss (i.e., once per push
		// where the array reference changes), so the prune frequency stays bounded.
		if (this._stickyResolver.size > 0) {
			this._stickyResolver.prune(sorted);
		}

		return { sorted: sorted, buckets: buckets };
	}

	/** Build a stable string capturing every field the kanban actually renders, plus the
	 *  progressive-reveal and live-tick generations (`r`/`t` prefixes). Identical fingerprint
	 *  between two reactive pushes → no visible change → skip
	 *  the render entirely via {@link shouldUpdate}. The host's `AgentsService.onSessionsChanged` fires
	 *  on every Claude Code event (multiple per second during active work) with a fresh array
	 *  reference; many of those carry no meaningful diff for the kanban — same phase, same tool
	 *  call, same prompt — and we'd otherwise pay a full Lit render-and-diff for each one.
	 *
	 *  Fields included reflect what `renderCard` consumes — this is the canonical declaration of
	 *  "every per-session input the kanban paints from":
	 *  - `id`, `phase`, `displayName` — identity and column-assignment inputs
	 *  - `status`, `statusDetail` — current-tool-call surface used by sticky detail
	 *  - `lastPrompt` — fallback detail line
	 *  - `worktree.{branch.name|name|path}` — subtitle source (resolved in `sessionSubtitle`)
	 *  - `phaseSince` (ms) — elapsed-label source; transitions also bust the sticky cache
	 *  - `lastActivity` bucketed to 60s — only matters for the 60-min idle→inactive flip;
	 *    finer-grained changes don't affect the rendered output, so coarsening saves churn.
	 *  - `pendingPermission` — encoded by {@link permissionFingerprint} so every needs-input
	 *    variant's renderable fields (plan summary/file, question text/count, tool name/desc, …)
	 *    contribute, not just the kind/toolName pair the early version captured.
	 *  - `worktreePath`/`commonPath` — drive the ghost (visited-but-not-current) dimming, "now in X"
	 *    detail-line override, and the header/column count exclusion; a session moving repos must
	 *    repaint even when nothing else about it changed.
	 *
	 *  Adding a new rendered field requires extending this fingerprint (or {@link permissionFingerprint}
	 *  for permission-typed fields) or the kanban will silently fail to update when only that
	 *  field changes. */
	private computeFingerprint(sessions: readonly AgentSessionState[]): string {
		const parts: string[] = [`r${this._revealedColumns}t${this._tickGeneration}`];
		for (const s of sessions) {
			const subtitle = s.worktree?.branch?.name ?? s.worktree?.name ?? s.worktree?.path ?? '';
			parts.push(
				`${s.id}|${s.phase}|${fpField(s.status)}|${fpField(s.statusDetail)}|${fpField(s.displayName)}|${fpField(s.lastPrompt)}|${fpField(subtitle)}|${s.phaseSince}|${Math.floor(s.lastActivity / 60000)}|${permissionFingerprint(s.pendingPermission)}|${fpField(s.worktreePath)}|${fpField(s.commonPath)}`,
			);
		}
		return parts.join('\n');
	}

	override shouldUpdate(_changedProps: PropertyValues): boolean {
		const fingerprint = this.computeFingerprint(this.familyFilteredSessions(this.graphState.agentSessions ?? []));
		if (this._lastFingerprint === fingerprint) {
			return false;
		}

		return true;
	}

	override update(changedProps: PropertyValues): void {
		// Capture the fingerprint AFTER `super.update()` (which runs `render()`). If a render
		// throws — bad session shape, template-binding error, getter exception — we want the next
		// push with the same inputs to retry rather than be silently de-duped against the failed
		// fingerprint. Storing before `super.update()` would advance `_lastFingerprint` to the
		// just-failed inputs and lock the kanban on whatever paint survived.
		super.update(changedProps);
		this._lastFingerprint = this.computeFingerprint(
			this.familyFilteredSessions(this.graphState.agentSessions ?? []),
		);
	}

	/** Impression telemetry — point-in-time snapshot, fired once per mount (the component mounts
	 *  only while Kanban is the active display mode and remounts per activation, so first-render is
	 *  one impression). `agentSessions` is a signal initialized to `[]` and populated asynchronously,
	 *  so on a fast toggle before the first push the counts below may all read 0 and later arrivals
	 *  do NOT re-fire — treat them as "what was visible at open", not a settled total. Mirrors the
	 *  agents sidebar's `emitAgentsShownTelemetry` semantics (the same signal makes "not loaded" and
	 *  "loaded but empty" indistinguishable, so deferring — as the treemap does on `data.root` — isn't
	 *  possible here). */
	protected override firstUpdated(): void {
		const sessions = this.familyFilteredSessions(this.graphState.agentSessions ?? []);
		const { buckets } = this.buildBuckets(sessions);
		emitTelemetrySentEvent(this, {
			name: 'graph/kanban/shown',
			data: {
				'sessions.count': sessions.length,
				'sessions.working.count': buckets.get('working')?.length ?? 0,
				'sessions.needsInput.count': buckets.get('needs-input')?.length ?? 0,
				'sessions.idle.count': buckets.get('idle')?.length ?? 0,
				'sessions.inactive.count': buckets.get('inactive')?.length ?? 0,
			},
		});
	}

	override connectedCallback(): void {
		super.connectedCallback?.();
		this._liveTickHandle = setInterval(() => {
			// Increment the generation BEFORE requesting the update — `shouldUpdate` reads it via
			// `computeFingerprint`, so the new value must already be set when the lifecycle picks
			// up. Without the increment, the fingerprint would be identical to the previous render
			// and the tick would no-op, leaving elapsed labels stale.
			this._tickGeneration++;
			this.requestUpdate();
		}, liveTickIntervalMs);

		// Start revealing columns one per frame — see `scheduleReveal`. A rAF callback runs before
		// the next frame's paint, so render 0 (board chrome) paints in the mount frame and column 1
		// lands in the following one; no double-rAF hop needed.
		this.scheduleReveal();
	}

	override disconnectedCallback(): void {
		super.disconnectedCallback?.();
		if (this._liveTickHandle != null) {
			clearInterval(this._liveTickHandle);
			this._liveTickHandle = undefined;
		}
		if (this._revealFrameHandle != null) {
			cancelAnimationFrame(this._revealFrameHandle);
			this._revealFrameHandle = undefined;
		}
	}

	/** Progressive-reveal driver: one animation frame per column until all of {@link columns} are
	 *  shown — the two-phase mount that keeps card-tree construction (the expensive part of
	 *  switching into Kanban) off the first paint. Idempotent: a pending frame or an already-full
	 *  `_revealedColumns` (e.g. reconnect of a long-lived instance) makes this a no-op. */
	private scheduleReveal(): void {
		if (this._revealFrameHandle != null || this._revealedColumns >= columns.length) return;

		this._revealFrameHandle = requestAnimationFrame(() => {
			this._revealFrameHandle = undefined;
			if (this._revealedColumns >= columns.length) return;

			this._revealedColumns++;
			this.requestUpdate();
			this.scheduleReveal();
		});
	}

	private onClose = (): void => {
		this.dispatchEvent(new CustomEvent('gl-graph-kanban-close', { bubbles: true, composed: true }));
	};

	/** Card click handler bound ONCE per component, identified via `data-session-id` on the card.
	 *  Per-card inline arrows (`@click=${(e) => this.onCardClick(session, e)}`) would recreate ~N
	 *  closures every render; Lit's event-binding diff then removes+rebinds them all, which
	 *  noticeably contributes to scroll/hover jank when SignalWatcher drives frequent re-renders
	 *  on agentSessions deltas. Stable references mean Lit reuses the same listener across renders. */
	private onCardClick = (event: Event): void => {
		const card = (event.currentTarget as HTMLElement | null) ?? null;
		const sessionId = card?.dataset.sessionId;
		if (sessionId == null) return;

		// Skip clicks that originated on ANY action button inside the card — they have their own
		// command links and should not also trigger the card-level WIP-open. `closest('gl-button')`
		// catches Open Session (in `.card__sub-row`) AND the permission actions (`.card__actions`),
		// regardless of which subtree they live in — so layout changes can't silently regress the
		// guard the way `closest('.card__actions')` did when Open Session moved to the sub-row.
		// The buttons handle their own activation (command links); this delegated listener only
		// observes the composed click for telemetry — one listener instead of per-render closures.
		const target = event.target as HTMLElement | null;
		const actionButton = target?.closest<HTMLElement>('gl-button');
		if (actionButton != null) {
			this.emitCardActionTelemetry(actionButton, sessionId);
			return;
		}

		const session = (this.graphState.agentSessions ?? []).find(s => s.id === sessionId);
		if (session == null) return;

		const family = this.family;
		emitTelemetrySentEvent(this, {
			name: 'graph/kanban/sessionSelected',
			data: {
				'session.phase': session.phase,
				'session.category': agentPhaseToCategory[session.phase],
				'session.hasPendingPermission': session.pendingPermission != null,
				// Same repo-family comparison the open-session gate in graph-app applies — a
				// cross-repo card click is a no-op there, so this flag explains "dead" clicks.
				'session.sameRepo': family != null && session.commonPath === family,
				// Prefer the rendered card's column — recomputing via `columnIdForSession` could
				// disagree with what the user actually saw (idle → inactive is a time threshold).
				column: (card?.dataset.column as KanbanColumnId | undefined) ?? columnIdForSession(session),
			},
		});

		this.dispatchEvent(
			new CustomEvent('gl-graph-kanban-open-session', {
				detail: {
					worktreePath: session.worktreePath,
					commonPath: session.commonPath,
					sessionId: session.id,
				},
				bubbles: true,
				composed: true,
			}),
		);
	};

	/** Telemetry for the card's inner action buttons, identified by `data-telemetry-action` —
	 *  static attributes instead of per-button click closures (see `onCardClick`'s perf note). */
	private emitCardActionTelemetry(button: HTMLElement, sessionId: string): void {
		const action = button.dataset.telemetryAction;
		switch (action) {
			case 'permission-allow':
			case 'permission-deny': {
				const session = (this.graphState.agentSessions ?? []).find(s => s.id === sessionId);
				emitTelemetrySentEvent(this, {
					name: 'graph/kanban/permissionResolved',
					data: {
						decision: action === 'permission-allow' ? 'allow' : 'deny',
						'permission.kind': session?.pendingPermission?.kind ?? 'unknown',
					},
				});
				return;
			}
		}

		const sessionAction = sessionActionTelemetryNames[action as SessionActionTelemetryAttribute];
		if (sessionAction == null) return;

		emitTelemetrySentEvent(this, {
			name: 'graph/kanban/sessionAction',
			data: { action: sessionAction },
		});
	}

	/** Resolves the graph's selected repo exactly as the open-session gate does
	 *  (`GraphApp.fallbackRepoFamily`): a stale/unmatched `selectedRepository` resolves to
	 *  `undefined` (NO `?? repos[0]` fallback), so `session.sameRepo` can't report `true` for a
	 *  click the gate would reject — the flag exists to explain those dead clicks. */
	private get effectiveRepo() {
		const repoId = this.graphState.selectedRepository;
		const repos = this.graphState.repositories;
		return repoId != null ? repos?.find(r => r.id === repoId) : repos?.[0];
	}

	/** The effective repo's family path (`commonPath ?? path`), for scoping which agent sessions
	 *  the kanban shows and for the `session.sameRepo` telemetry comparison. */
	private get family(): string | undefined {
		const repo = this.effectiveRepo;
		return repo == null ? undefined : (repo.commonPath ?? repo.path);
	}

	/** Repo-family worktree paths as a Set, for `isAgentSessionCurrentInFamily`/`filterAgentSessionsForFamily`
	 *  lookups. Constructed fresh each read — the arrays involved are small and this mirrors what
	 *  `familyFilteredSessions` already does; not worth a separate memo on top of that method's own
	 *  reference-keyed cache. */
	private get familyWorktreePaths(): Set<string> | undefined {
		const worktreePaths = this.graphState.worktreePaths;
		return worktreePaths != null ? new Set(worktreePaths) : undefined;
	}

	/** Whether `session` is a ghost for the active family — admitted into `familyFilteredSessions`
	 *  only via its visited history, while its CURRENT identity (commonPath/worktreePath) is a
	 *  foreign repo. Ghost cards dim and show a "now in <dir>" hint instead of rendering as
	 *  ordinary active work — see `renderCard`. Hoisted here alongside `family` since both the
	 *  card renderer and the column/header counts need it. */
	private isGhost(session: AgentSessionState): boolean {
		return !isAgentSessionCurrentInFamily(session, this.family, this.familyWorktreePaths);
	}

	/** Label for a ghost card's actual current location — mirrors `gl-details-agent-status`'s
	 *  `ghostLocationLabel`: the worktree path's directory basename, falling back to the provider
	 *  name when the session has no resolved worktree at all. Copy stays exactly `now in <dir>` so
	 *  every surface (details panel, branch sheet, kanban) reads the same. */
	private ghostLocationHint(session: AgentSessionState): string {
		return l10n.t('now in {location}', {
			location: session.worktreePath ? basename(session.worktreePath) : session.providerName,
		});
	}

	private onCardKeydown = (event: KeyboardEvent): void => {
		// Enter and Space activate the card as an "open WIP details" affordance, matching the
		// implicit semantics that `<button>` would provide — we use `<div role="button">` to avoid
		// nesting interactive descendants (gl-button) inside a real <button>, which is invalid HTML5.
		if (event.key !== 'Enter' && event.key !== ' ') return;

		// Don't swallow keystrokes targeting inner action buttons — those manage their own
		// activation. `closest('gl-button')` catches the gl-button host even when the event
		// originated inside its shadow DOM and was retargeted to the host.
		const target = event.target as HTMLElement | null;
		if (target?.closest('gl-button') != null) return;

		event.preventDefault();
		this.onCardClick(event);
	};

	override render(): unknown {
		const rawSessions = this.familyFilteredSessions(this.graphState.agentSessions ?? []);
		const { sorted: sessions, buckets: sessionsByColumn } = this.buildBuckets(rawSessions);
		// Ghosts are still rendered (dimmed, in their column) but must not inflate the header count
		// — it answers "how many sessions are actually running in this family right now".
		const currentCount = sessions.filter(s => !this.isGhost(s)).length;

		return html`
			<section aria-label=${l10n.t('Agent Kanban')}>
				<div class="header">
					<div class="header__title">
						<h2>${l10n.t('Agent Kanban')}</h2>
						<gl-tooltip
							class="header__experimental"
							placement="bottom"
							content=${l10n.t('This is an experimental feature')}
							.distance=${6}
						>
							<gl-badge appearance="experimental" aria-label=${l10n.t('Experimental feature')}
								>EXP</gl-badge
							>
						</gl-tooltip>
						<gl-graph-coachmark
							mark="kanban"
							placement="bottom"
							.anchor=${() => this.renderRoot.querySelector<HTMLElement>('.header__title') ?? undefined}
							?auto-show=${this.graphReady}
						></gl-graph-coachmark>
						<span class="header__count" aria-live="polite"
							>${formatPlural(l10n.t('{count, plural, one{{count} session} other{{count} sessions}}'), {
								count: currentCount,
							})}</span
						>
					</div>
					<gl-button
						class="header__close"
						appearance="toolbar"
						tooltip=${l10n.t('Show Commit Graph')}
						aria-label=${l10n.t('Show Commit Graph')}
						@click=${this.onClose}
					>
						<code-icon icon="close"></code-icon>
					</gl-button>
				</div>
				${
					(this.graphState.canInstallHooks ?? false) && !(this.graphState.agentsBannerCollapsed ?? true)
						? html`<gl-agents-banner
								class="agents-banner"
								source="graph-kanban"
								layout="responsive"
								.mcpCanAutoRegister=${this.graphState.mcpCanAutoRegister ?? false}
								.hooksAvailable=${(this.graphState.hooksAgents?.length ?? 0) > 0}
							></gl-agents-banner>`
						: nothing
				}
				${sessions.length === 0 ? this.renderEmpty() : this.renderColumns(sessionsByColumn)}
			</section>
		`;
	}

	private renderEmpty() {
		return html`<div class="empty-state">
			<code-icon icon="robot"></code-icon>
			<p>${l10n.t('No active agent sessions.')}</p>
			<p>${l10n.t('Start an agent on a worktree to see it appear here.')}</p>
		</div>`;
	}

	private renderColumns(sessionsByColumn: ReadonlyMap<KanbanColumnId, readonly AgentSessionState[]>) {
		// `aria-live="polite"` on the columns container so screen-reader users hear an announcement
		// when sessions migrate buckets (Working → Needs Input on a permission prompt, Idle →
		// Inactive past the 60-min threshold). `polite` defers to natural pauses so the announcement
		// doesn't interrupt the user mid-action.
		return html`<div class="body scrollable" aria-live="polite" aria-atomic="false">
			${repeat(
				columns,
				c => c.id,
				(c, index) => this.renderColumn(c, sessionsByColumn.get(c.id) ?? [], index),
			)}
		</div>`;
	}

	private renderColumn(column: KanbanColumnDef, sessions: readonly AgentSessionState[], index: number) {
		const headingId = `kanban-column-heading-${column.id}`;
		// Same rationale as the header count — ghosts still render as cards below but don't count
		// toward the column's own badge.
		const currentCount = sessions.filter(s => !this.isGhost(s)).length;
		// Progressive reveal (see `_revealedColumns`): columns at or beyond the reveal count show
		// skeleton placeholders instead of cards, so mounting paints the board chrome first and
		// card trees land one column per frame in priority order. Emptiness is known now — buckets
		// are computed synchronously — so an unrevealed empty column renders its real "Nothing
		// here" state immediately rather than skeletons.
		const revealed = index < this._revealedColumns;
		return html`<section class="column" aria-labelledby=${headingId}>
			<header class="column__heading" data-column=${column.id} id=${headingId}>
				<h3 class="column__heading-label">${column.label}</h3>
				<span
					class="column__count"
					aria-label=${formatPlural(l10n.t('{count, plural, one{{count} session} other{{count} sessions}}'), {
						count: currentCount,
					})}
					>${currentCount}</span
				>
			</header>
			<div class="column__list scrollable">
				${
					sessions.length === 0
						? html`<p class="column__empty">${l10n.t('Nothing here')}</p>`
						: revealed
							? repeat(
									sessions,
									s => s.id,
									s => this.renderCard(s, column.id),
								)
							: this.renderColumnSkeletons()
				}
			</div>
		</section>`;
	}

	/** Placeholder stack for a not-yet-revealed column — three loaders sized like a card's detail
	 *  block, spaced by the `.column__list` gap. Replaced by real cards when the reveal scheduler
	 *  reaches this column. */
	private renderColumnSkeletons() {
		return html`
			<skeleton-loader lines="3"></skeleton-loader>
			<skeleton-loader lines="3"></skeleton-loader>
			<skeleton-loader lines="3"></skeleton-loader>
		`;
	}

	private renderCard(session: AgentSessionState, columnId: KanbanColumnId) {
		const category: AgentSessionCategory = agentPhaseToCategory[session.phase];
		const elapsed = formatAgentElapsed(session.phaseSince);
		const phaseLabel = getAgentPhaseLabel(category, session.pendingPermission);
		const subtitle = sessionSubtitle(session);
		// A ghost (visited-but-not-current) session still gets a card in whichever column its phase
		// maps to — this family is part of its history — but its detail line is replaced with where
		// it actually is now, and the card dims (`.card--ghost`) so it doesn't read as ordinary
		// active work. Session-id-based actions (open, resolve permission, archive) stay fully
		// functional: they address the session wherever it actually is.
		const ghost = this.isGhost(session);
		const detail = ghost ? this.ghostLocationHint(session) : this.resolveStickyDetail(session, category);
		const openActions = getAgentSessionOpenActions(session);
		const archiveHref = session.phase === 'ended' ? createAgentSessionArchiveHref(session) : undefined;
		const keplerHref = createAgentSessionKeplerHref(session);

		// Use a `<div role="button" tabindex="0">` rather than a native `<button>` so we can host
		// interactive descendants (gl-button for Open Session / Allow / Deny / View Plan) without
		// nesting <button> inside <button> — which is invalid HTML and produces inconsistent
		// activation, focus, and screen-reader behavior across browsers. `aria-label` carries the
		// accessible name (display name + phase) so AT users get a single coherent announcement
		// before tabbing into the inner actions.
		const ariaLabel =
			elapsed != null
				? l10n.t('{name} — {phase} ({elapsed})', {
						name: session.displayName,
						phase: phaseLabel,
						elapsed: elapsed,
					})
				: l10n.t('{name} — {phase}', { name: session.displayName, phase: phaseLabel });
		const phaseText =
			elapsed != null ? l10n.t('{phase} · {elapsed}', { phase: phaseLabel, elapsed: elapsed }) : phaseLabel;
		return html`<div
			class="card${ghost ? ' card--ghost' : ''}"
			role="button"
			tabindex="0"
			data-column=${columnId}
			data-session-id=${session.id}
			aria-label=${ariaLabel}
			@click=${this.onCardClick}
			@keydown=${this.onCardKeydown}
		>
			<div class="card__head">
				<gl-tooltip content=${session.displayName}
					><span class="card__title" dir="auto">${session.displayName}</span></gl-tooltip
				>
				<span class="card__phase">${phaseText}</span>
			</div>
			<div class="card__sub-row">
				${
					subtitle != null
						? html`<span class="card__subtitle" dir="auto">${subtitle}</span>`
						: html`<span class="card__subtitle"></span>`
				}
				${
					keplerHref != null
						? html`<gl-button
								class="card__kepler"
								appearance="toolbar"
								tooltip=${l10n.t('Open Session in Kepler')}
								aria-label=${l10n.t('Open Session in Kepler')}
								data-telemetry-action="open-in-kepler"
								href=${keplerHref}
							>
								<code-icon icon="gl-kepler"></code-icon>
							</gl-button>`
						: nothing
				}
				${
					archiveHref != null
						? html`<gl-button
								class="card__archive"
								appearance="toolbar"
								tooltip=${l10n.t('Archive Session')}
								aria-label=${l10n.t('Archive Session')}
								href=${archiveHref}
							>
								<code-icon icon="archive"></code-icon>
							</gl-button>`
						: nothing
				}
				${openActions.map(
					action => html`<gl-button
						class="card__open"
						appearance="toolbar"
						tooltip=${action.label}
						aria-label=${action.label}
						data-telemetry-action=${
							action.command === 'gitlens.agents.resumeSession' ? 'resume-session' : 'open-session'
						}
						href=${createCommandLink(action.command, action.args[0])}
					>
						<code-icon icon=${action.icon}></code-icon>
					</gl-button>`,
				)}
			</div>
			<p class="card__detail" dir="auto">${detail}</p>
			${this.renderPermissionActions(session, category)}
		</div>`;
	}

	/** Card detail line resolver. The flickery surface (current tool call while
	 *  `working + tool_use`) goes through {@link _stickyResolver}; everything else flows through
	 *  the same fallback chain the kanban shipped with — `describeAgentSession` for needs-input
	 *  and idle, with `lastPrompt` ahead of the elapsed clock so idle cards keep showing the
	 *  most informative content. */
	private resolveStickyDetail(session: AgentSessionState, category: AgentSessionCategory): string {
		if (category === 'needs-input' && session.pendingPermission != null) {
			// Evict any prior working-phase entry. The needs-input branch bypasses
			// `resolveLiveTool` (the only call site that evicts on phase change), so without this
			// explicit eviction a session that goes working+tool_use → needs-input → working
			// (permission resolved) would briefly re-render the PRE-permission tool detail from
			// the still-fresh sticky cache, even though the agent has moved on.
			this._stickyResolver.evict(session);
			return (
				describeAgentSession(session, category, {
					awaitingPrefix: 'short',
					idleFallback: 'lastPrompt',
				}) ??
				session.lastPrompt ??
				l10n.t('No recent activity')
			);
		}

		const stickyTool = this._stickyResolver.resolveLiveTool(session);
		if (stickyTool != null) return stickyTool;

		const live = describeAgentSession(session, category, {
			awaitingPrefix: 'short',
			idleFallback: 'none',
		});
		const lastActive = formatAgentElapsed(session.lastActivity);
		return (
			live ??
			session.lastPrompt ??
			(lastActive != null ? l10n.t('Last active {duration} ago', { duration: lastActive }) : undefined) ??
			l10n.t('No recent activity')
		);
	}

	private renderPermissionActions(session: AgentSessionState, category: AgentSessionCategory) {
		const permission = session.pendingPermission;
		// Permission actions exist only for needs-input. A card with no payload still gets one — the
		// unresolvable Open Session block below, via `canResolvePermission`'s false branch (which
		// already treats a null ask the same as an unresolvable one).
		if (category !== 'needs-input') return nothing;

		// Read before the guard below: `canResolvePermission` is a type predicate, so its false
		// branch narrows `permission` away entirely.
		const planHref =
			permission?.kind === 'plan' && permission.planFilePath != null
				? createCommandLink('gitlens.agents.openPlanFile', JSON.stringify(permission.planFilePath))
				: undefined;

		// An unresolvable ask (no blocking hook entry to route it through) loses Allow/Deny and gets
		// Open Session instead. View Plan stays: opening the file is local and needs no routing
		// entry, so it is the one thing still worth offering.
		if (!canResolvePermission(category, permission)) {
			// A `needs-input` session is never `ended`, so this is always the single `Open Session` action.
			const openAction = getAgentSessionOpenActions(session)[0];
			return html`<div class="card__actions">
				<div class="card__permission-actions">
					<span class="card__permission-actions-hint">${l10n.t("Answer in the agent's session")}</span>
					<gl-button
						appearance="secondary"
						density="compact"
						tooltip=${openAction.label}
						data-telemetry-action="open-session"
						href=${createCommandLink(openAction.command, openAction.args[0])}
					>
						<code-icon icon=${openAction.icon}></code-icon>
						${openAction.label}
					</gl-button>
					${
						planHref != null
							? html`<gl-button
									appearance="secondary"
									density="compact"
									tooltip=${l10n.t('View Plan')}
									data-telemetry-action="open-plan"
									href=${planHref}
								>
									<code-icon icon="tasklist"></code-icon>
									${l10n.t('View Plan')}
								</gl-button>`
							: nothing
					}
				</div>
			</div>`;
		}

		const isPlan = permission.kind === 'plan';
		return html`<div class="card__actions">
			<div class="card__permission-actions">
				<gl-button
					appearance="secondary"
					density="compact"
					tooltip=${isPlan ? l10n.t('Approve Plan') : l10n.t('Allow')}
					data-telemetry-action="permission-allow"
					href=${createCommandLink('gitlens.agents.resolvePermission', {
						sessionId: session.id,
						providerId: session.providerId,
						decision: 'allow' as const,
					})}
				>
					<code-icon icon="check"></code-icon>
					${isPlan ? l10n.t('Approve') : l10n.t('Allow')}
				</gl-button>
				<gl-button
					appearance="secondary"
					density="compact"
					tooltip=${isPlan ? l10n.t('Reject Plan') : l10n.t('Deny')}
					data-telemetry-action="permission-deny"
					href=${createCommandLink('gitlens.agents.resolvePermission', {
						sessionId: session.id,
						providerId: session.providerId,
						decision: 'deny' as const,
					})}
				>
					<code-icon icon="x"></code-icon>
					${isPlan ? l10n.t('Reject') : l10n.t('Deny')}
				</gl-button>
				${
					isPlan && permission.planFilePath != null
						? html`<gl-button
								appearance="toolbar"
								tooltip=${l10n.t('View Plan')}
								data-telemetry-action="open-plan"
								href=${createCommandLink(
									'gitlens.agents.openPlanFile',
									JSON.stringify(permission.planFilePath),
								)}
							>
								<code-icon icon="tasklist"></code-icon>
							</gl-button>`
						: nothing
				}
			</div>
		</div>`;
	}
}
