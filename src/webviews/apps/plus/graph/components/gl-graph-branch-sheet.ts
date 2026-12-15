import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { remoteRefIcon } from '@gitlens/components/components/icons/providerIcons.js';
import { dispatchContextMenuAt } from '@gitlens/utils/dom.js';
import { getBranchId } from '@gitlens/utils/gitRefs.js';
import { serializeWebviewItemContext } from '../../../../../system/webview.js';
import type { GraphExcludedRef, GraphItemContext, GraphScopeBranch } from '../../../../plus/graph/protocol.js';
import type { AiModelInfo, OrgSettings } from '../../../../rpc/services/types.js';
import { notifyService } from '../../../shared/actions/rpc.js';
import { renderDetailsMaximizeChip } from '../../../shared/components/details-header/details-maximize-chip.js';
import type { WebviewContext } from '../../../shared/contexts/webview.js';
import { webviewContext } from '../../../shared/contexts/webview.js';
import { graphServicesContext, graphStateContext } from '../context.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import {
	branchSheetContextRef,
	findRemoteRefHostingProvider,
	findRowHead,
	findWildcardRemoteExclude,
	parseBranchSheetContext,
	resolveBranchSheetExcludeRef,
	resolveBranchSheetScope,
	resolveLiveBranchSheetContext,
	withPinnedFlag,
} from './branchSheet.utils.js';
import type { ResolvedServices } from './detailsActions.js';
import type { BranchSheetRef } from './gl-graph-branch-sheet-pane.js';
import { SheetWrapper } from './sheetWrapper.js';
import './gl-graph-branch-sheet-pane.js';
import '@gitlens/components/components/codeIcon.js';
import '../../../shared/components/chips/action-chip.js';
import '../../../shared/components/overlays/detail-sheet.js';
import '@gitlens/components/components/overlays/tooltip.js';

/**
 * Branch/tag sheet chrome — owns the `gl-detail-sheet` (title, kebab, Pin/Hide/Open-on-Remote/Focus/
 * Maximize chips) and wraps `gl-graph-branch-sheet-pane` as the body. Selection-decoupled: `repoPath`
 * is resolved once by the panel at open (see `GlGraphDetailsPanel.openBranchSheet`), not derived from
 * live selection.
 *
 * Emits (bubbles + composed):
 * - `gl-graph-scope-to-branch` {GraphScopeBranch} — the Focus chip
 * - `gl-detail-sheet-close` — re-emitted for both the inner sheet's own dismissal and the pane's own
 *   close request (see {@link SheetWrapper})
 */
@customElement('gl-graph-branch-sheet')
export class GlGraphBranchSheet extends SheetWrapper(SignalWatcher(LitElement)) {
	static override styles = [
		css`
			:host {
				display: block;
			}

			* {
				box-sizing: border-box;
			}

			/* Branch sheet header identity — icon + (remote-qualified) name + a ref-kind badge, slotted
  into gl-detail-sheet's title slot in place of the plain sheet-title string. */
			.branch-sheet-title {
				display: flex;
				gap: 0.6rem;
				align-items: center;
				min-width: 0;
			}

			/* Remote shares the local-branch color on purpose — the kind badge carries the distinction;
  the remote scroll-marker token is a rail fill, too dark to read as text. */
			.branch-sheet-title--head,
			.branch-sheet-title--remote {
				color: var(--gl-branch-color, var(--vscode-gitlens-graphScrollMarkerLocalBranchesColor, inherit));
			}

			/* Tags keep their gold kind hue, but the scroll-marker token is a dim rail fill that can't be
  lifted to a vivid text color by mixing — dark themes use the palette's vivid gold (the
  light-theme marker default) outright; light themes darken the token toward the foreground
  instead, since the vivid gold is unreadable on light backgrounds. Theme gate mirrors
  gl-graph-scope-popover: body theme class via :host-context, prefers-color-scheme fallback. */
			.branch-sheet-title--tag {
				color: #d2a379;
			}

			:host-context(.vscode-light) .branch-sheet-title--tag,
			:host-context(.vscode-high-contrast-light) .branch-sheet-title--tag {
				color: color-mix(
					in srgb,
					var(--vscode-gitlens-graphScrollMarkerTagsColor) 50%,
					var(--vscode-sideBar-foreground, var(--vscode-foreground))
				);
			}

			@media (prefers-color-scheme: light) {
				.branch-sheet-title--tag {
					color: color-mix(
						in srgb,
						var(--vscode-gitlens-graphScrollMarkerTagsColor) 50%,
						var(--vscode-sideBar-foreground, var(--vscode-foreground))
					);
				}
			}

			/* The tooltip host is display: contents, so the name span itself is the flex item —
  shrinkable but not growing, keeping the kebab directly after the name's end. */
			.branch-sheet-title__name-tooltip {
				min-width: 0;
			}

			.branch-sheet-title__name {
				flex: 0 1 auto;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}

			/* The ref-kind color belongs to the identity (icon + name) only — the chips are chrome, so
  they take the header's own foreground like the right-side actions do. */
			.branch-sheet-title__kebab,
			.branch-sheet-title__action {
				flex: none;
				color: var(--vscode-sideBar-foreground, var(--vscode-foreground));
			}
		`,
	];

	@consume({ context: webviewContext })
	private _webview!: WebviewContext;

	@consume({ context: graphStateContext, subscribe: false })
	private _graphState?: typeof graphStateContext.__context__;

	@consume({ context: graphServicesContext, subscribe: true })
	private _services?: typeof graphServicesContext.__context__;

	/** The ref this sheet is scoped to (name/refType/remote/sha/context). */
	@property({ attribute: false })
	ref?: BranchSheetRef;

	/**
	 * Resolved by the panel at open, not here. The sheet describes a BRANCH, so its repo must not
	 * follow the selection — `effectiveRepoPath` does: focusing moves the selection to the branch's
	 * worktree WIP row, which flips it to that worktree's path. The pane keys its identity on
	 * `repoPath`, so that flip makes it abort and refetch — the body blanks and repopulates under
	 * the user. The panel fixes `repoPath` once, at open, and never lets it follow the selection.
	 */
	@property({ attribute: 'repo-path' })
	repoPath?: string;

	/** Monotonic stamp bumped by the details panel whenever the graph's row/branch data changes.
	 *  Pass-through to the pane, which refreshes its enrichment in place when it changes. */
	@property({ type: Number })
	changeStamp?: number;

	@property({ attribute: false })
	services?: ResolvedServices;

	@property()
	dateFormat?: string;

	@property()
	dateStyle?: string;

	@property({ type: Boolean, attribute: 'ai-enabled' })
	aiEnabled = false;

	@property({ attribute: false })
	aiModel?: AiModelInfo;

	@property({ attribute: false })
	orgSettings?: OrgSettings;

	@property({ type: Boolean, attribute: 'show-maximize' })
	showMaximize = false;

	/** Fed from the panel's SHEET maximize state (transient, derived) — not the panel's own. */
	@property({ type: Boolean, attribute: 'maximized' })
	maximized = false;

	override render(): unknown {
		if (this.ref == null) return nothing;

		const ref = this.ref;
		// Remote-qualify the title the same way the pane does ("origin/main", not "main") — `ref.name`
		// alone is the bare branch name shared with its local tracking counterpart.
		const title = ref.refType === 'remote' && ref.remote != null ? `${ref.remote}/${ref.name}` : ref.name;
		const kind =
			ref.refType === 'tag'
				? l10n.t('Tag')
				: ref.refType === 'remote'
					? l10n.t('Remote Branch')
					: l10n.t('Branch');
		// Remote refs lead with their hosting-provider glicon (`cloud` when unknown or the ref's row
		// hasn't paged in), matching the graph pill's own leading glyph vocabulary.
		const icon =
			ref.refType === 'tag'
				? 'tag'
				: ref.refType === 'remote'
					? remoteRefIcon(findRemoteRefHostingProvider(ref, this._graphState?.rows))
					: 'git-branch';
		// Live-resolved from the loaded row the same way the graph's own ref pills build theirs — carries every
		// flag (+tracking/+remote/+worktree/+current/+pinned/…), not just pin, so the kebab menu and the chips
		// below track publish/upstream/pin changes made while this sheet stays open. Falls back to the open-time
		// snapshot when the ref's row hasn't paged in.
		const liveContext = resolveLiveBranchSheetContext(
			ref,
			this._graphState?.rows,
			this.repoPath,
			this._graphState?.pinnedRef?.id,
			this._graphState?.branchState?.hasRemotes,
		);
		const context = liveContext ?? parseBranchSheetContext(ref.context);
		// Resolved from LIVE pin state, never the ref's open-time context — the pin can change from this sheet,
		// a graph row, the pinned pill, or the side bar, and a snapshot leaves the kebab's menu offering the
		// wrong action (and `unpinBranchFromEdge` ignores its item, so it would clear whatever IS pinned).
		// `pinnedRef` is `@signalState()` and this component is a `SignalWatcher`, so reading it here is also what
		// subscribes the sheet to those external changes.
		const sheetRefId = branchSheetContextRef(context)?.id;
		const isPinned = sheetRefId != null && this._graphState?.pinnedRef?.id === sheetRefId;
		// The live context already has the correct `+pinned` flag baked in (passed above); only the snapshot
		// fallback needs it re-stamped, since pin is the one thing guaranteed fresh for an unloaded ref.
		const kebabContext =
			liveContext != null ? serializeWebviewItemContext(liveContext) : withPinnedFlag(ref.context, isPinned);
		// "head" (local, incl. current/worktree) reuses the WIP header's static-branch color hook;
		// remote/tag have no such hook yet (single consumer so far) — go straight to their own
		// scroll-marker tokens.
		const titleModifier = ref.refType === 'tag' ? 'tag' : ref.refType === 'remote' ? 'remote' : 'head';

		// The ref pill acts as a toggle, so focus must stay on it.
		return html`<gl-detail-sheet
			preserve-trigger-focus
			esc-managed
			aria-label=${kind}
			sheet-title=${title}
			close-label=${l10n.t('Close')}
			@gl-detail-sheet-close=${this.handleInnerClose}
		>
			<span slot="title" class="branch-sheet-title branch-sheet-title--${titleModifier}">
				<code-icon class="branch-sheet-title__icon" icon=${icon}></code-icon>
				<gl-tooltip content=${title} class="branch-sheet-title__name-tooltip">
					<span class="branch-sheet-title__name" dir="auto">${title}</span>
				</gl-tooltip>
				${
					ref.context != null
						? html`<gl-action-chip
								class="branch-sheet-title__kebab"
								icon="kebab-vertical"
								label=${ref.refType === 'tag' ? l10n.t('Show Tag Actions') : l10n.t('Show Branch Actions')}
								overlay="tooltip"
								data-vscode-context=${kebabContext}
								@click=${this.handleKebabClick}
							></gl-action-chip>`
						: nothing
				}
				${this.renderOpenOnRemoteChip(ref, context)}
			</span>
			${this.renderFocusChip(ref)}
			${
				context != null && ref.refType !== 'tag'
					? html`<gl-action-chip
							slot="actions"
							icon=${isPinned ? 'pinned' : 'pin'}
							label=${isPinned ? l10n.t('Unpin Branch from Edge') : l10n.t('Pin Branch to Edge')}
							overlay="tooltip"
							href=${this._webview.createCommandLink<GraphItemContext>(
								isPinned ? 'gitlens.graph.unpinBranchFromEdge' : 'gitlens.graph.pinBranchToEdge',
								context,
							)}
						></gl-action-chip>`
					: nothing
			}
			${this.renderHideChip(ref, context)}
			${this.showMaximize ? renderDetailsMaximizeChip(this.maximized, true, true) : nothing}
			<gl-graph-branch-sheet-pane
				.ref=${ref}
				.services=${this.services}
				.repoPath=${this.repoPath}
				.dateFormat=${this.dateFormat}
				.dateStyle=${this.dateStyle}
				.aiEnabled=${this.aiEnabled}
				.aiModel=${this.aiModel}
				.orgSettings=${this.orgSettings}
				.changeStamp=${this.changeStamp}
				@gl-graph-branch-sheet-close-request=${this.handleInnerClose}
			></gl-graph-branch-sheet-pane>
		</gl-detail-sheet>`;
	}

	/** ⋮ in the sheet title → the same VS Code context menu as the graph row: synthesize a
	 *  `contextmenu` at the chip so the host resolves its `data-vscode-context`. */
	private handleKebabClick = (e: MouseEvent): void => {
		e.preventDefault();
		e.stopPropagation();

		const target = e.currentTarget as HTMLElement | null;
		if (target == null) return;

		dispatchContextMenuAt(target);
	};

	/** Focus is a chrome action that reuses the existing scope pipeline; the sheet's content
	 *  actions (switch/publish/sync/PR/merge-target) are self-contained in gl-graph-branch-sheet-pane. */
	private handleFocus(ref: BranchSheetRef): void {
		const scope = resolveBranchSheetScope(ref, this._graphState?.rows);
		if (scope == null) return;

		// Already focused here — clicking again unfocuses. `clearScope` doesn't navigate, so the
		// selection stays on the sheet's row and there's no auto-close to arm against; arming here
		// would leave the flag set to swallow the user's NEXT real navigation instead.
		const repoPath = getSelectedRepoPath(this._graphState ?? {});
		// The sheet's focus action is always a plain branch focus — a stack/PR-origin scope on the same
		// branch is a different scope, so it re-focuses instead of clearing.
		if (
			repoPath != null &&
			this._graphState?.scope?.origin == null &&
			this._graphState?.scope?.branchRef === getBranchId(repoPath, scope.remote ?? false, scope.branchName)
		) {
			this._graphState.clearScope();
			return;
		}

		this.dispatchEvent(
			new CustomEvent<GraphScopeBranch>('gl-graph-scope-to-branch', {
				detail: scope,
				bubbles: true,
				composed: true,
			}),
		);
	}

	/** The sheet's Focus chip — branches and remote branches only. The label stays "Focus on Branch"
	 *  for both: a remote ref usually resolves to its local counterpart, so naming the remote would
	 *  misdescribe what gets focused. */
	private renderFocusChip(ref: BranchSheetRef): unknown {
		if (ref.refType !== 'head' && ref.refType !== 'remote') return nothing;

		return html`<gl-action-chip
			slot="actions"
			icon="target"
			label=${l10n.t('Focus on Branch')}
			overlay="tooltip"
			@click=${() => this.handleFocus(ref)}
		></gl-action-chip>`;
	}

	/** The sheet's Hide/Show chip. Unlike Focus, this one DOES carry its state — whether a ref is
	 *  hidden is durable filter state that outlives the sheet, so the button names which way it will
	 *  go. `excludeRefs` is `@signalState()` and this component is a `SignalWatcher`, so the host's
	 *  visibility push re-renders the chip; no optimistic local copy — same rule as Pin.
	 *
	 *  A remote ref can be hidden two ways: by its own id, or by a whole-remote "Hide Remote" wildcard
	 *  covering its owner (see `findWildcardRemoteExclude`) that doesn't exempt it. Either way the click
	 *  always sends just `excluded` — the host turns a Show click on a wildcard-covered branch into a
	 *  per-branch exception rather than un-hiding the whole remote (see `updateExcludedRefs`). */
	private renderHideChip(ref: BranchSheetRef, context: GraphItemContext | undefined): unknown {
		const excluded = resolveBranchSheetExcludeRef(ref, context);
		if (excluded == null) return nothing;

		const wildcard =
			ref.refType === 'remote'
				? findWildcardRemoteExclude(this._graphState?.excludeRefs, excluded.owner)
				: undefined;
		const directHidden = this._graphState?.excludeRefs?.[excluded.id] != null;
		const wildcardHidden = wildcard != null && !wildcard.except?.includes(excluded.id);
		const hidden = directHidden || wildcardHidden;
		const label = hidden
			? ref.refType === 'tag'
				? l10n.t('Show Tag')
				: l10n.t('Show Branch')
			: ref.refType === 'tag'
				? l10n.t('Hide Tag')
				: l10n.t('Hide Branch');

		return html`<gl-action-chip
			slot="actions"
			icon=${hidden ? 'eye' : 'eye-closed'}
			label=${label}
			overlay="tooltip"
			@click=${() => this.toggleRefVisibility(excluded, hidden)}
		></gl-action-chip>`;
	}

	private toggleRefVisibility(ref: GraphExcludedRef, visible: boolean): void {
		const services = this._services;
		if (services == null) return;

		notifyService(services.filters, 'filters/refs', svc => svc.setRefsVisibility([ref], visible));
	}

	/** The sheet's Open on Remote chip — only for a ref that actually exists on a remote. A remote ref
	 *  always qualifies; a local head is resolved LIVE off `this._graphState.rows` (same pattern as the
	 *  Pin chip's `isPinned`), since `context` is a snapshot from open time and publishing the branch or
	 *  changing its upstream while the sheet is open wouldn't otherwise move the gate. Falls back to the
	 *  snapshot's `+tracking`/`+remote` flags when the branch's tip row hasn't paged in yet. */
	private renderOpenOnRemoteChip(ref: BranchSheetRef, context: GraphItemContext | undefined): unknown {
		if (context == null || (ref.refType !== 'head' && ref.refType !== 'remote')) return nothing;

		if (ref.refType === 'head') {
			const head = findRowHead(this._graphState?.rows, h => h.name === ref.name);
			const hasRemote =
				head != null
					? head.upstream != null && !head.upstream.missing
					: context.webviewItem.includes('+tracking') || /\+remote\b/.test(context.webviewItem);

			if (!hasRemote) return nothing;
		}

		return html`<gl-action-chip
			class="branch-sheet-title__action"
			icon="globe"
			label=${l10n.t('Open Branch on Remote')}
			alt-icon="copy"
			alt-label=${l10n.t('Copy Remote Branch URL')}
			overlay="tooltip"
			href=${this._webview.createCommandLink<GraphItemContext>('gitlens.graph.openBranchOnRemote', context)}
			alt-href=${this._webview.createCommandLink<GraphItemContext>('gitlens.graph.copyRemoteBranchUrl', context)}
		></gl-action-chip>`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-branch-sheet': GlGraphBranchSheet;
	}
}
