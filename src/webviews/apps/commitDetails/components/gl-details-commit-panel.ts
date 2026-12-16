import * as l10n from '@vscode/l10n';
import type { TemplateResult } from 'lit';
import { html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { when } from 'lit/directives/when.js';
import { ModifierKeysController } from '@gitlens/components/controllers/modifierKeys.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type { PullRequestShape } from '@gitlens/git/models/pullRequest.js';
import type { GitCommitReachability } from '@gitlens/git/providers/commits.js';
import { formatIdentityDisplayName } from '@gitlens/git/utils/commit.utils.js';
import { getPullRequestDisplayStatus, getPullRequestNumberFromUrl } from '@gitlens/git/utils/pullRequest.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { getNumericFormat } from '@gitlens/utils/date.js';
import { dispatchContextMenuAt } from '@gitlens/utils/dom.js';
import { getContentDirection } from '@gitlens/utils/locale.js';
import { getPluralLocale } from '@gitlens/utils/plural.js';
import type { Autolink } from '../../../../autolinks/models/autolinks.js';
import type { GlExtensionCommands } from '../../../../constants.commands.js';
import { getWipFileWebviewItem, serializeWebviewItemContext } from '../../../../system/webview.js';
import type { WireSerialized } from '../../../../system/wireSerialize.js';
import type {
	State as _State,
	CommitSignatureShape,
	DetailsItemContext,
	DetailsItemTypedContext,
} from '../../../commitDetails/protocol.js';
import { buildFolderContext, messageHeadlineSplitterToken } from '../../../commitDetails/protocol.js';
import type {
	GraphCommitContextValue,
	GraphItemRefContext,
	GraphStashContextValue,
} from '../../../plus/graph/protocol.js';
import type { AiModelInfo } from '../../../rpc/services/types.js';
import type { RunningOperationExecState } from '../../plus/graph/components/detailsState.js';
import { agentProviderIcon, getCommitAgentRoleText } from '../../shared/agentUtils.js';
import { renderLearnAboutAutolinks } from '../../shared/components/chips/learn-about-autolinks.js';
import { renderDetailsMaximizeChip } from '../../shared/components/details-header/details-maximize-chip.js';
import type { TreeItemAction, TreeItemBase } from '../../shared/components/tree/base.js';
import type { NavigationState } from '../../shared/controllers/navigationStack.js';
import { detailsBaseStyles } from './gl-details-base.css.js';
import type { File } from './gl-details-base.js';
import { GlDetailsBase } from './gl-details-base.js';
import { detailsCommitPanelStyles } from './gl-details-commit-panel.css.js';
import '../../shared/components/ai-input.js';
import '../../shared/components/gl-ai-model-chip.js';
import '../../shared/components/branch-name.js';
import '../../shared/components/button.js';
import '../../shared/components/chips/action-chip.js';
import '../../shared/components/chips/autolink-chip.js';
import '../../shared/components/chips/chip-overflow.js';
import '@gitlens/components/components/codeIcon.js';
import '../../shared/components/copy-container.js';
import '../../shared/components/commit/commit-author.js';
import '@gitlens/components/components/commitStats.js';
import '../../shared/components/commit-sha.js';
import '../../shared/components/details-header/gl-details-header.js';
import '../../shared/components/markdown/markdown.js';
import '../../shared/components/menu/menu-divider.js';
import '../../shared/components/menu/menu-item.js';
import '../../shared/components/menu/menu-label.js';
import '../../shared/components/nav-buttons.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';
import '../../shared/components/panes/pane-group.js';
import '../../shared/components/progress.js';
import '../../shared/components/rich/issue-pull-request.js';
import '../../shared/components/split-panel/split-panel.js';

type State = WireSerialized<_State>;

/** The only command links the host's autolinked commit message carries (`OpenIssueOnRemoteCommand.createMarkdownCommandLink`) */
const commitMessageCommands: readonly GlExtensionCommands[] = ['gitlens.action.openIssue'];

interface ExplainState {
	cancelled?: boolean;
	error?: { message: string };
	result?: { summary: string; body: string };
}

@customElement('gl-details-commit-panel')
export class GlDetailsCommitPanel extends GlDetailsBase {
	static override styles = [...detailsBaseStyles, detailsCommitPanelStyles];

	@property({ type: Object })
	commit?: State['commit'];

	@property({ type: Boolean })
	autolinksEnabled = false;

	@property({ type: Array })
	autolinkedIssues?: IssueOrPullRequest[];

	@property({ type: Object })
	pullRequest?: PullRequestShape;

	@property({ type: Boolean })
	hasRemotes = true;

	@state()
	get isStash(): boolean {
		return this.commit?.stashNumber != null;
	}

	@state()
	explainBusy = false;

	@property({ type: Object })
	explain?: ExplainState;

	@property({ type: Object })
	reachability?: GitCommitReachability;

	@property({ type: String })
	reachabilityState: 'idle' | 'loading' | 'loaded' | 'error' | 'unavailable' = 'idle';

	@property({ type: Array })
	autolinks?: Autolink[];

	@property({ type: String })
	formattedMessage?: string;

	@property({ type: Object })
	signature?: CommitSignatureShape;

	@property({ type: String, attribute: 'branch-name' })
	branchName?: string;

	// Sub-panel mode support (review/compose body swap)
	@property({ type: Boolean })
	aiEnabled = false;

	/** Currently selected AI model — shown in the Explain input's floating footer chip. */
	@property({ type: Object })
	aiModel?: AiModelInfo;

	/** Host advertises that it supports compare mode (graph orchestrator does, standalone doesn't). */
	@property({ type: Boolean, attribute: 'compare-enabled' })
	compareEnabled = false;

	/** Host opts in to showing the "Jump to Working Changes" action (graph host only). */
	@property({ type: Boolean, attribute: 'show-jump-to-nearest-wip' })
	showJumpToNearestWip = false;

	@property()
	activeMode?: 'review' | 'compose' | null;

	@property({ attribute: false })
	modeStatus?: Partial<Record<'review' | 'compose', { execState: RunningOperationExecState; hasResult: boolean }>>;

	@property({ attribute: false })
	subPanelContent?: ReturnType<typeof html> | typeof nothing;

	/** Pre-computed snippet shown in the metadata bar while in mode (see WIP header for the
	 *  same prop). Mirrors the graph's verb-led status snippet across panel types. Accepts a
	 *  `TemplateResult` because the back-then-forward state renders a clickable Resume button
	 *  in place of plain text. `attribute: false` prevents Lit from attempting to reflect a
	 *  non-string value through HTML attributes. */
	@property({ attribute: false }) modeStatusText?: string | TemplateResult;

	/** Forwarded to `gl-details-header` — when true, close becomes a back arrow. */
	@property({ type: Boolean }) inResultsView = false;

	/** Back/forward history state, forwarded to `gl-details-header` and rendered as nav-buttons in
	 *  the actions cluster. Set by both the graph host and the inspect app. */
	@property({ attribute: false }) navigation?: NavigationState;

	@property({ type: Boolean })
	loading = false;

	@property({ type: Boolean, attribute: 'panel-actions' })
	panelActions = true;

	/** Inspect-host-only: render the pin toggle in the header actions cluster (the graph host
	 *  doesn't pin). Folds in the old `gl-inspect-nav` pin. */
	@property({ type: Boolean, attribute: 'show-pin' })
	showPin = false;

	/** Inspect-host-only: current pin state — drives the pin chip icon and its warning tint
	 *  (the "automatic following is suspended" cue, previously the whole `gl-inspect-nav` band). */
	@property({ type: Boolean, reflect: true })
	pinned = false;

	/** Inspect-host-only: render the "Open in Commit Graph" toggle in the header actions cluster.
	 *  Folds in the old `gl-inspect-nav` graph toggle. */
	@property({ type: Boolean, attribute: 'show-graph-action' })
	showGraphAction = false;

	/** Graph-bottom-only: render the maximize/restore chip left of Refresh (and thread it into the
	 *  header's active-mode cluster). The Inspect host never sets this. */
	@property({ type: Boolean, attribute: 'show-maximize' })
	showMaximize = false;
	/** Drives the maximize chip's icon/label when `showMaximize` is true. */
	@property({ type: Boolean })
	maximized = false;

	/** Graph-only: the PR chip's body opens details on click instead of the card's eye (see
	 *  `gl-autolink-chip`'s `details-on-click`). The Inspect host never sets this. */
	@property({ type: Boolean, attribute: 'details-on-click' })
	detailsOnClick = false;

	@state()
	private _reachabilityExpanded = false;

	private readonly _modifiers = new ModifierKeysController(this);

	private get isPopMode(): boolean {
		return this._modifiers.altKey || this._modifiers.shiftKey;
	}

	private _messagePanelHeight?: number;
	private _scrollbarObserver?: ResizeObserver;

	@state()
	private _userAdjustedSplitter = false;

	/**
	 * True when the commit identity (sha) just changed and the new fetch hasn't returned yet.
	 * Distinct from `loading`, which fires for any refresh — this only fires when the *content*
	 * is genuinely going to change, so we can avoid flashing loaders on autolink/PR refresh.
	 */
	@state()
	private _commitChanging = false;

	private _messagePanelSnap = ({ pos }: { pos: number }) => {
		return Math.max(5, Math.min(pos, 60));
	};

	private _onMessagePanelChange = (e: CustomEvent<{ position: number }>) => {
		this._messagePanelHeight = e.detail.position;
	};

	private _onMessagePanelDragEnd = () => {
		this._userAdjustedSplitter = true;
	};

	private _onDividerDblClick = () => {
		// Reset to the same auto-size state as initial render:
		// position=25 with fit-content(25%) handles the sizing via CSS
		this._userAdjustedSplitter = false;
		this._messagePanelHeight = undefined;

		// Force the split panel to pick up the reset position immediately
		// (attribute binding alone may not re-trigger if Lit optimizes the update)
		const splitEl =
			this.renderRoot.querySelector<import('../../shared/components/split-panel/split-panel.js').GlSplitPanel>(
				'gl-split-panel',
			);
		if (splitEl) {
			splitEl.position = 25;
		}

		this.requestUpdate();
	};

	override disconnectedCallback(): void {
		super.disconnectedCallback?.();
		this._scrollbarObserver?.disconnect();
		this._scrollbarObserver = undefined;
		this._userAdjustedSplitter = false;
		this._messagePanelHeight = undefined;
	}

	protected override willUpdate(changedProperties: Map<string, any>): void {
		super.willUpdate?.(changedProperties);

		if (changedProperties.has('commit')) {
			const prev = changedProperties.get('commit') as State['commit'] | undefined;
			const prevSha = prev?.sha;
			const nextSha = this.commit?.sha;
			if (prevSha !== nextSha && this.loading) {
				this._commitChanging = true;
			}
		}
		if (changedProperties.has('loading') && !this.loading) {
			this._commitChanging = false;
		}
	}

	override updated(changedProperties: Map<string, any>): void {
		if (changedProperties.has('explain')) {
			this.explainBusy = false;
			this.renderRoot.querySelector('[data-region="commit-explanation"]')?.scrollIntoView();
		}
		if (changedProperties.has('commit')) {
			this.explainBusy = false;
			this._reachabilityExpanded = false;
			this.renderRoot.querySelector('[data-region="message"]')?.scrollTo?.(0, 0);
		}

		this.observeMessageScrollbar();
	}

	private observeMessageScrollbar(): void {
		const el = this.renderRoot.querySelector<HTMLElement>('[data-region="message"]');
		if (!el || this._scrollbarObserver) return;

		const update = () => {
			const hasScrollbar = el.scrollHeight > el.clientHeight;
			el.closest('.message-block')?.toggleAttribute('data-has-scrollbar', hasScrollbar);
		};

		this._scrollbarObserver = new ResizeObserver(update);
		this._scrollbarObserver.observe(el);
		update();
	}

	override render(): unknown {
		if (this.commit == null) {
			if (this.panelActions) return nothing;
			return this.renderEmptyContent();
		}

		return this.renderEmbedded();
	}

	private renderEmbedded() {
		const commit = this.commit;
		if (!commit) return nothing;

		// Use a single template so the header element persists across mode toggles,
		// allowing the CSS transition on .mode-header to animate.
		const hasSubPanel = this.subPanelContent != null && this.subPanelContent !== nothing;
		const hasMessage = !this.isUncommitted;
		const fileMode = this.isStash ? 'stash' : 'commit';
		const renderOpts = { multiDiff: this.getMultiDiffRefs(), loading: this.loading };

		return html`
			${hasSubPanel ? nothing : this.renderHiddenNotice()} ${this.renderEmbeddedAuthorHeader()}
			${
				hasSubPanel
					? html`${this.renderEmbeddedMetadataBar()}
							<div class="sub-panel-enter">${this.subPanelContent}</div>`
					: html`${this.renderEmbeddedMetadataBar()}
						${
							hasMessage
								? html`<gl-split-panel
										orientation="vertical"
										primary="start"
										class="split ${this._userAdjustedSplitter ? '' : 'split--auto-size'}"
										.position=${this._messagePanelHeight ?? 25}
										.snap=${this._messagePanelSnap}
										@gl-split-panel-change=${this._onMessagePanelChange}
										@gl-split-panel-drag-end=${this._onMessagePanelDragEnd}
										@gl-split-panel-dblclick=${this._onDividerDblClick}
									>
										<div slot="start" class="msg-slot">${this.renderEmbeddedMessage()}</div>
										<div slot="divider" class="split__handle"></div>
										<div slot="end" class="bottom-section">
											${this.renderEmbeddedAutolinks()} ${this.renderEmbeddedExplainInput()}
											<div class="files">
												<webview-pane-group flexible>
													${this.renderChangedFiles(fileMode, renderOpts)}
												</webview-pane-group>
											</div>
										</div>
									</gl-split-panel>`
								: html`<div class="files">
										<webview-pane-group flexible>
											${this.renderChangedFiles(fileMode, renderOpts)}
										</webview-pane-group>
									</div>`
						}`
			}
		`;
	}

	private getMultiDiffRefs():
		| { repoPath: string; lhs: string; rhs: string; wip?: boolean; title?: string }
		| undefined {
		const commit = this.commit;
		if (!commit) return undefined;

		// The uncommitted pseudo-commit isn't a real revision — open the working changes with per-file
		// HEAD↔index↔working semantics (the `wip` flag overrides lhs/rhs host-side). Mirrors the WIP panel.
		if (this.isUncommitted) {
			return { repoPath: commit.repoPath, lhs: 'HEAD', rhs: '', wip: true, title: l10n.t('Working Changes') };
		}

		return {
			repoPath: commit.repoPath,
			lhs: commit.parents[0] ?? '',
			rhs: commit.sha,
			title: l10n.t('Changes in {revision}', { revision: commit.shortSha }),
		};
	}

	private renderEmbeddedAuthorHeader() {
		const commit = this.commit;
		if (!commit) return nothing;

		const authorName = formatIdentityDisplayName(commit.author, this.preferences?.currentUserNameStyle ?? 'you');
		const authorTemplate = html`<gl-commit-author
			class="author-header__author"
			layout="stacked"
			.avatarUrl="${commit.author.avatar ?? ''}"
			.committerEmail="${commit.committer.email}"
			.committerAvatarUrl="${commit.committer.avatar}"
			.committerName="${commit.committer.name}"
			email="${commit.author.email}"
			name="${authorName}"
			author-name="${commit.author.name}"
			.authorDate="${commit.author.date}"
			.committerDate="${commit.committer.date}"
			.dateFormat="${this.preferences?.dateFormat}"
			.dateStyle="${this.preferences?.dateStyle ?? 'relative'}"
			.showAvatar="${this.preferences?.avatars ?? true}"
			.showSignature="${this.preferences?.showSignatureBadges ?? true}"
			.signature="${this.signature}"
			.agents="${commit.agents}"
			.repoPath="${commit.repoPath}"
		></gl-commit-author>`;

		if (!this.panelActions) {
			return html`<div class="author-header">${authorTemplate}</div>`;
		}

		const { isStash } = this;

		const headerContent =
			this.activeMode === 'review'
				? html`<div class="mode-title">
						<span class="mode-title__verb">
							<code-icon class="mode-title__icon" icon="checklist"></code-icon>
							${l10n.t('Reviewing Commit')}
						</span>
					</div>`
				: authorTemplate;

		return html`<gl-details-header
			.activeMode=${this.activeMode}
			.modeStatus=${this.modeStatus}
			.loading=${this.loading}
			.modes=${this.computeCommitModes()}
			.compareEnabled=${this.compareEnabled}
			?show-maximize=${this.showMaximize}
			?maximized=${this.maximized}
			?in-results-view=${this.inResultsView}
		>
			${headerContent}
			<!-- Host-side extras that ride the header (the Graph slots its details coach mark here so
				 the tip's lightbulb parks inline with the header content); empty everywhere else. -->
			<slot name="coachmark"></slot>
			${
				this.activeMode == null &&
				((this.navigation?.count ?? 0) > 1 || (this.showJumpToNearestWip && !isStash && !this.isUncommitted))
					? html`<span slot="actions" class="nav-jump">
							<gl-nav-buttons .navigation=${this.navigation}></gl-nav-buttons>
							${
								this.showJumpToNearestWip && !isStash && !this.isUncommitted
									? html`<gl-action-chip
											icon="download"
											iconFlip="block"
											label=${l10n.t('Jump to Working Changes')}
											overlay="tooltip"
											@click=${this.onJumpToNearestWipClick}
										></gl-action-chip>`
									: nothing
							}
						</span>`
					: nothing
			}
			${
				this.activeMode == null && this.showPin
					? html`<gl-action-chip
							slot="actions"
							class="pin-action${this.pinned ? ' pinned' : ''}"
							icon=${this.pinned ? 'gl-pinned-filled' : 'pin'}
							label=${
								this.pinned
									? l10n.t('Unpin this Commit\nRestores Automatic Following')
									: l10n.t('Pin this Commit\nSuspends Automatic Following')
							}
							overlay="tooltip"
							@click=${this.onTogglePin}
						></gl-action-chip>`
					: nothing
			}
			${
				this.activeMode == null && this.showGraphAction
					? html`<gl-action-chip
							slot="actions"
							icon="gl-graph"
							label=${l10n.t('Open in Commit Graph')}
							overlay="tooltip"
							@click=${this.onOpenInGraph}
						></gl-action-chip>`
					: nothing
			}
			${this.activeMode == null && this.showMaximize ? renderDetailsMaximizeChip(this.maximized) : nothing}
			${when(
				this.activeMode == null,
				() =>
					html`<gl-action-chip
						slot="actions"
						icon="refresh"
						label=${l10n.t('Refresh')}
						overlay="tooltip"
						@click=${() =>
							this.dispatchEvent(new CustomEvent('refresh-commit', { bubbles: true, composed: true }))}
					></gl-action-chip>`,
			)}
		</gl-details-header>`;
	}

	private computeCommitModes(): ('review' | 'compose')[] {
		// Working changes support both Compose and Review; a real commit supports Review only. Review is
		// a reading walk first, so it stays without AI — only Compose is AI through and through.
		return this.aiEnabled && this.isUncommitted ? ['compose', 'review'] : ['review'];
	}

	private renderEmbeddedMetadataBar() {
		const commit = this.commit;
		if (!commit) return nothing;

		const { isStash } = this;

		return html`<div class="metadata-bar">
				<div class="metadata-bar__left">
					<gl-commit-sha-copy
						class="metadata-bar__sha"
						appearance="toolbar"
						tooltip-placement="bottom"
						copy-label=${isStash ? l10n.t('Copy Stash Number') : l10n.t('Copy SHA')}
						copied-label=${l10n.t('Copied!')}
						.sha=${isStash ? `#${commit.stashNumber}` : commit.sha}
						.icon=${isStash ? 'gl-stashes-view' : 'git-commit'}
					></gl-commit-sha-copy>
					${isStash ? this.renderStashApplyButton() : nothing}
					${when(
						!isStash && !this.isUncommitted && this.hasRemotes && this.activeMode == null,
						() =>
							html`<gl-action-chip
								class="metadata-bar__action metadata-bar__action--remote"
								icon="globe"
								label=${l10n.t('Open Commit on Remote')}
								overlay="tooltip"
								@click=${() =>
									this.dispatchEvent(
										new CustomEvent('open-on-remote', {
											detail: { sha: commit.sha },
											bubbles: true,
											composed: true,
										}),
									)}
							></gl-action-chip>`,
					)}
					${this.isUncommitted ? nothing : this.renderMoreActionsButton()}
					${
						isStash
							? this.branchName
								? html`<gl-tooltip
										content=${l10n.t('Stashed on {branch}', { branch: this.branchName })}
									>
										<span class="metadata-bar__branch-indicator">
											<gl-branch-name
												class="metadata-bar__branch"
												.name=${this.branchName}
											></gl-branch-name>
										</span>
									</gl-tooltip>`
								: nothing
							: !this.isUncommitted
								? this.renderBranchIndicator()
								: nothing
					}
				</div>
				<div class="metadata-bar__right">
					${
						this.modeStatusText
							? html`<span class="mode-status">${this.modeStatusText}</span>`
							: this.renderCommitStats(commit.stats)
					}
				</div>
			</div>
			${this._reachabilityExpanded ? html`<div class="reachability">${this.renderReachability()}</div>` : nothing}`;
	}

	private renderMoreActionsButton() {
		const isStash = this.isStash;
		const context = this.getCommitOrStashContext();
		if (context == null) return nothing;

		return html`<gl-action-chip
			class="metadata-bar__action metadata-bar__action--more"
			icon="kebab-vertical"
			label=${isStash ? l10n.t('Show Stash Actions') : l10n.t('Show Commit Actions')}
			data-vscode-context=${context}
			@click=${this.onMoreActionsClick}
		></gl-action-chip>`;
	}

	private renderStashApplyButton() {
		if (this.commit?.stashNumber == null) return nothing;

		const isPop = this.isPopMode;
		return html`<gl-action-chip
			class="metadata-bar__action metadata-bar__action--apply"
			icon=${isPop ? 'git-stash-pop' : 'git-stash-apply'}
			label=${isPop ? l10n.t('Pop Stash') : l10n.t('Apply Stash')}
			alt-icon=${isPop ? nothing : 'git-stash-pop'}
			alt-label=${isPop ? nothing : l10n.t('Pop Stash')}
			@click=${this.onStashApplyClick}
		></gl-action-chip>`;
	}

	private onJumpToNearestWipClick = (): void => {
		const fromSha = this.commit?.sha;
		if (!fromSha) return;

		// The graph decides whether this moves the viewport — the WIP this resolves to usually sits on the
		// commit the panel is describing, but can be a peer worktree's and far away. Flashes regardless: the
		// user clicked, and without a scroll the wash is the only signal the selection went anywhere.
		this.dispatchEvent(
			new CustomEvent('gl-jump-to-nearest-wip', {
				detail: { fromSha: fromSha, flash: true },
				bubbles: true,
				composed: true,
			}),
		);
	};

	// Folded-in `gl-inspect-nav` actions (inspect host only). Composed/bubbling so they reach the
	// app's listener on the panel element, where `onCommitActions` / `togglePin` already handle them.
	private onOpenInGraph = (e: MouseEvent): void => {
		this.dispatchEvent(
			new CustomEvent('gl-commit-actions', {
				detail: { action: 'graph', alt: e.altKey },
				bubbles: true,
				composed: true,
			}),
		);
	};

	private onTogglePin = (): void => {
		this.dispatchEvent(new CustomEvent('gl-pin', { bubbles: true, composed: true }));
	};

	private onMoreActionsClick = (e: MouseEvent): void => {
		e.preventDefault();
		e.stopPropagation();

		const target = e.currentTarget as HTMLElement | null;
		if (target == null) return;

		dispatchContextMenuAt(target);
	};

	private onStashApplyClick = (e: MouseEvent): void => {
		const commit = this.commit;
		if (commit?.stashNumber == null) return;

		this.dispatchEvent(
			new CustomEvent('gl-stash-apply', {
				detail: {
					repoPath: commit.repoPath,
					stashItem: {
						refType: 'stash' as const,
						sha: commit.sha,
						ref: commit.sha,
						repoPath: commit.repoPath,
						name: `stash@{${commit.stashNumber}}`,
						stashNumber: commit.stashNumber,
						message: commit.message,
					},
					deleteAfter: e.altKey || e.shiftKey,
				},
				bubbles: true,
				composed: true,
			}),
		);
	};

	private getCommitOrStashContext(): string | undefined {
		const commit = this.commit;
		if (commit == null) return undefined;

		if (this.isStash) {
			const number = commit.stashNumber;
			if (number == null) return undefined;

			const ref = createReference(commit.sha, commit.repoPath, {
				refType: 'stash',
				name: `stash@{${number}}`,
				number: number,
				message: commit.message,
				stashOnRef: commit.stashOnRef,
			});
			return serializeWebviewItemContext<GraphItemRefContext<GraphStashContextValue>>({
				webviewItem: 'gitlens:stash',
				webviewItemValue: { type: 'stash', ref: ref },
			});
		}

		const ref = createReference(commit.sha, commit.repoPath, {
			refType: 'revision',
			message: commit.message,
		});
		return serializeWebviewItemContext<GraphItemRefContext<GraphCommitContextValue>>({
			webviewItem: 'gitlens:commit',
			webviewItemValue: { type: 'commit', ref: ref },
		});
	}

	private get primaryReachableRef(): GitCommitReachability['refs'][number] | undefined {
		const refs = this.reachability?.refs;
		if (!refs?.length) return undefined;

		// refs are pre-sorted (current → local → remote branches, then tags by version desc);
		// prefer the best branch, else fall back to the first (highest-version) tag.
		return refs.find(r => r.refType === 'branch') ?? refs[0];
	}

	private renderBranchIndicator() {
		const state = this.reachabilityState;
		const refs = this.reachability?.refs;
		if (state === 'unavailable') return nothing;

		const primaryRef = this.primaryReachableRef;
		const extraCount = refs?.length ? refs.length - (primaryRef ? 1 : 0) : 0;

		// Loading
		if (state === 'loading') {
			return html`<button
				class="metadata-bar__branch-indicator"
				disabled
				aria-label=${l10n.t('Loading branches and tags')}
			>
				<code-icon icon="git-branch"></code-icon>
				<code-icon icon="loading" modifier="spin" class="metadata-bar__branch-status"></code-icon>
			</button>`;
		}

		// Error
		if (state === 'error') {
			return html`<gl-tooltip content=${l10n.t('Unable to load branch reachability. Click to Retry')}>
				<button
					class="metadata-bar__branch-indicator metadata-bar__branch-indicator--error"
					@click=${() => this.dispatchEvent(new CustomEvent('refresh-reachability'))}
				>
					<code-icon icon="git-branch"></code-icon>
					<code-icon icon="error" class="metadata-bar__branch-status"></code-icon>
				</button>
			</gl-tooltip>`;
		}

		// Loaded, no refs — unreachable commit
		if (state === 'loaded' && refs?.length === 0) {
			return html`<gl-tooltip content=${l10n.t('This commit is not reachable from any branch or tag')}>
				<span class="metadata-bar__branch-unreachable">
					<code-icon icon="git-branch"></code-icon> ${l10n.t('Unreachable')}
				</span>
			</gl-tooltip>`;
		}

		// Loaded with refs — show the primary ref name + count
		if (primaryRef) {
			return html`<gl-tooltip
				content="${
					this._reachabilityExpanded
						? l10n.t('Hide All Branches & Tags Containing this Commit')
						: l10n.t('Show All Branches & Tags Containing this Commit')
				}"
			>
				<button
					class="metadata-bar__branch-indicator"
					aria-expanded="${this._reachabilityExpanded}"
					@click=${this.onToggleReachability}
				>
					<gl-branch-name
						class="metadata-bar__branch${primaryRef.refType === 'tag' ? ' metadata-bar__branch--tag' : ''}"
						.name=${primaryRef.name}
						.icon=${primaryRef.refType === 'tag' ? 'tag' : undefined}
					></gl-branch-name>
					${
						extraCount > 0
							? html`<span class="metadata-bar__ref-count">+${getNumericFormat()(extraCount)}</span>`
							: nothing
					}
				</button>
			</gl-tooltip>`;
		}

		// Idle / no data — click to load
		return html`<gl-tooltip content=${l10n.t('Show All Branches & Tags Containing this Commit')}>
			<button
				class="metadata-bar__branch-indicator metadata-bar__branch-indicator--idle"
				aria-label=${l10n.t('Show all branches and tags')}
				@click=${this.onBranchIndicatorClick}
			>
				<code-icon icon="git-branch"></code-icon>
				<code-icon icon="ellipsis" class="metadata-bar__branch-status"></code-icon>
			</button>
		</gl-tooltip>`;
	}

	private onBranchIndicatorClick() {
		if (this.reachabilityState === 'idle' && !this.reachability) {
			this.dispatchEvent(new CustomEvent('load-reachability'));
		} else {
			this.onToggleReachability();
		}
	}

	private renderEmbeddedMessage() {
		const commit = this.commit;
		if (!commit) return nothing;

		const message = this.formattedMessage ?? commit.message;
		// Only the host-linkified message carries GitLens-generated autolink commands; the raw message is the author's text
		const allowedCommands = this.formattedMessage != null ? commitMessageCommands : undefined;
		// The splitter token is only injected during autolink linkification; the raw commit.message
		// (graph commitLite / full fetch) carries a plain newline. Fall back to it so the
		// headline/body split — and its font sizing — is stable before autolinks land.
		let index = message.indexOf(messageHeadlineSplitterToken);
		let bodyOffset = messageHeadlineSplitterToken.length;
		if (index === -1) {
			index = message.indexOf('\n');
			bodyOffset = 1;
		}

		const direction = getContentDirection(commit.message.split('\n', 1)[0].replaceAll(/`[^`]*`/g, ''));

		return html`<div class="message">
			<div class="message-block">
				${when(
					index === -1,
					() =>
						html`<div class="message-block__text scrollable" data-region="message" dir=${direction}>
							<gl-copy-container
								class="message-block__copy"
								.content=${commit.message.replaceAll(messageHeadlineSplitterToken, '\n')}
								copyLabel=${l10n.t('Copy Message')}
								copiedLabel=${l10n.t('Copied!')}
								placement="bottom"
							>
								<code-icon icon="copy"></code-icon>
							</gl-copy-container>
							<strong
								><gl-markdown
									auto-direction
									.markdown=${message}
									.allowedCommands=${allowedCommands}
									density="compact"
								></gl-markdown
							></strong>
						</div>`,
					() =>
						html`<div class="message-block__text scrollable" data-region="message" dir=${direction}>
							<gl-copy-container
								class="message-block__copy"
								.content=${commit.message.replaceAll(messageHeadlineSplitterToken, '\n')}
								copyLabel=${l10n.t('Copy Message')}
								copiedLabel=${l10n.t('Copied!')}
								placement="bottom"
							>
								<code-icon icon="copy"></code-icon>
							</gl-copy-container>
							<strong
								><gl-markdown
									auto-direction
									.markdown=${message.substring(0, index)}
									.allowedCommands=${allowedCommands}
									density="compact"
								></gl-markdown
							></strong>
							<gl-markdown
								auto-direction
								.markdown=${message.substring(index + bodyOffset)}
								.allowedCommands=${allowedCommands}
								density="compact"
							></gl-markdown>
						</div>`,
				)}
			</div>
		</div>`;
	}

	private renderEmbeddedAutolinks() {
		const agentChip = this.renderAgentChip();

		// KEEP: with autolinks off, never fall through to the "Configure autolinks" promo for a feature the user disabled
		if (!this.autolinksEnabled) {
			return agentChip === nothing ? nothing : html`<div class="autolinks">${agentChip}</div>`;
		}

		return html`<div class="autolinks">${agentChip}${this.renderAutoLinksChips()}</div>`;
	}

	private renderAgentChip() {
		const agents = this.commit?.agents;
		if (!agents?.length) return nothing;

		const [first, ...rest] = agents;
		const roles = agents.map(getCommitAgentRoleText);
		const label = new Intl.ListFormat(getPluralLocale() || undefined, {
			style: 'long',
			type: 'conjunction',
		}).format(roles);

		return html`<gl-tooltip content=${roles.join('\n')}
			><span class="agent-chip" role="img" tabindex="0" aria-label=${label}
				><code-icon class="agent-icon" icon=${agentProviderIcon(first.id)}></code-icon
				><span class="agent-chip__name">${first.name}</span>${
					rest.length ? html`<span class="agent-chip__more">${l10n.t('+{0}', rest.length)}</span>` : nothing
				}</span
			></gl-tooltip
		>`;
	}

	private renderEmbeddedExplainInput() {
		if (!this.aiEnabled || this.orgSettings?.ai === false) return nothing;

		return html`<gl-ai-input
			multiline
			floating-footer
			.busy=${this.explainBusy}
			@gl-explain=${this.onExplainChanges}
		>
			<gl-ai-model-chip slot="footer" .model=${this.aiModel}></gl-ai-model-chip>
		</gl-ai-input>`;
	}

	private onToggleReachability() {
		// Only allow expansion when there are refs to show
		if (!this._reachabilityExpanded && !this.reachability?.refs?.length) return;

		this._reachabilityExpanded = !this._reachabilityExpanded;
	}

	private renderHiddenNotice() {
		if (!this.searchContext?.hiddenFromGraph) return nothing;

		return html`
			<div class="section">
				<div class="alert alert--warning">
					<code-icon icon="warning"></code-icon>
					<p class="alert__content">
						${
							this.isStash
								? l10n.t('This stash is not currently visible in the Commit Graph.')
								: l10n.t('This commit is not currently visible in the Commit Graph.')
						}
					</p>
				</div>
			</div>
		`;
	}

	private renderEmptyContent() {
		return html`
			<div class="section section--empty" id="empty">
				<p>${l10n.t('Rich details for commits and stashes are shown as you navigate:')}</p>

				<ul class="bulleted">
					<li>${l10n.t('lines in the text editor')}</li>
					<li>
						${localizedContent(l10n.t('commits in the {graph}, {timeline}, or {commitsView}'), {
							graph: html`<a href="command:gitlens.showGraph">${l10n.t('Commit Graph')}</a>`,
							timeline: html`<a href="command:gitlens.showTimelineView"
								>${l10n.t('Visual File History')}</a
							>`,
							commitsView: html`<a href="command:gitlens.showCommitsView">${l10n.t('Commits view')}</a>`,
						})}
					</li>
					<li>
						${localizedContent(l10n.t('stashes in the {stashesView}'), {
							stashesView: html`<a href="command:gitlens.showStashesView">${l10n.t('Stashes view')}</a>`,
						})}
					</li>
				</ul>

				<p>${l10n.t('Alternatively, search for or choose a commit')}</p>

				<p class="button-container">
					<span class="button-group button-group--single">
						<gl-button full @click=${() => this.dispatchEvent(new CustomEvent('gl-pick-commit'))}
							>${l10n.t('Choose Commit...')}</gl-button
						>
						<gl-button
							density="compact"
							tooltip=${l10n.t('Search for Commit')}
							@click=${() => this.dispatchEvent(new CustomEvent('gl-search-commit'))}
							><code-icon icon="search"></code-icon
						></gl-button>
					</span>
				</p>
			</div>
		`;
	}

	private _cachedAutolinkState?: {
		autolinksEnabled: boolean;
		isUncommitted: boolean;
		autolinksRef: Autolink[] | undefined;
		autolinkedIssuesRef: IssueOrPullRequest[] | undefined;
		pullRequestRef: PullRequestShape | undefined;
		out: { autolinks: Autolink[]; issues: IssueOrPullRequest[]; prs: PullRequestShape[]; size: number } | undefined;
	};

	private get autolinkState() {
		const autolinksEnabled = this.autolinksEnabled;
		const isUncommitted = this.isUncommitted;
		const autolinksRef = this.autolinks;
		const autolinkedIssuesRef = this.autolinkedIssues;
		const pullRequestRef = this.pullRequest;

		const cached = this._cachedAutolinkState;
		if (
			cached?.autolinksEnabled === autolinksEnabled &&
			cached.isUncommitted === isUncommitted &&
			cached.autolinksRef === autolinksRef &&
			cached.autolinkedIssuesRef === autolinkedIssuesRef &&
			cached.pullRequestRef === pullRequestRef
		) {
			return cached.out;
		}

		const out = this.computeAutolinkState();
		this._cachedAutolinkState = {
			autolinksEnabled: autolinksEnabled,
			isUncommitted: isUncommitted,
			autolinksRef: autolinksRef,
			autolinkedIssuesRef: autolinkedIssuesRef,
			pullRequestRef: pullRequestRef,
			out: out,
		};
		return out;
	}

	private computeAutolinkState() {
		if (!this.autolinksEnabled || this.isUncommitted) return undefined;

		const deduped = new Map<
			string,
			| { type: 'autolink'; value: Autolink }
			| { type: 'issue'; value: IssueOrPullRequest }
			| { type: 'pr'; value: PullRequestShape }
		>();

		const autolinkIdsByUrl = new Map<string, string>();

		if (this.autolinks != null) {
			for (const autolink of this.autolinks) {
				deduped.set(autolink.id, { type: 'autolink', value: autolink });
				autolinkIdsByUrl.set(autolink.url, autolink.id);
			}
		}

		// Enriched autolinks (resolved issues) override basic autolinks by URL
		const enrichedAutolinks = this.autolinkedIssues;
		if (enrichedAutolinks != null) {
			for (const issue of enrichedAutolinks) {
				if (issue.url != null) {
					const autoLinkId = autolinkIdsByUrl.get(issue.url);
					if (autoLinkId != null) {
						deduped.delete(autoLinkId);
					}
				}
				deduped.set(issue.id, { type: 'issue', value: issue });
			}
		}

		const pullRequest = this.pullRequest;
		if (pullRequest != null) {
			if (pullRequest.url != null) {
				const autoLinkId = autolinkIdsByUrl.get(pullRequest.url);
				if (autoLinkId != null) {
					deduped.delete(autoLinkId);
				}
			}
			deduped.set(pullRequest.id, { type: 'pr', value: pullRequest });
		}

		const autolinks: Autolink[] = [];
		const issues: IssueOrPullRequest[] = [];
		const prs: PullRequestShape[] = [];

		for (const item of deduped.values()) {
			switch (item.type) {
				case 'autolink':
					autolinks.push(item.value);
					break;
				case 'issue':
					issues.push(item.value);
					break;
				case 'pr':
					prs.push(item.value);
					break;
			}
		}
		return {
			autolinks: autolinks,
			issues: issues,
			prs: prs,
			size: deduped.size,
		};
	}

	private renderAutoLinksChips() {
		const autolinkState = this.autolinkState;
		if (autolinkState == null) {
			return this._commitChanging
				? this.renderAutolinksLoading()
				: renderLearnAboutAutolinks({
						hasIntegrationsConnected: this.hasIntegrationsConnected,
						hasAccount: this.hasAccount,
						showLabel: true,
					});
		}

		const { autolinks, issues, prs, size } = autolinkState;

		if (size === 0) {
			return this._commitChanging
				? this.renderAutolinksLoading()
				: renderLearnAboutAutolinks({
						hasIntegrationsConnected: this.hasIntegrationsConnected,
						hasAccount: this.hasAccount,
						showLabel: true,
					});
		}

		return html`<gl-chip-overflow max-rows="1">
			${when(autolinks.length, () =>
				autolinks.map(autolink => {
					let name = autolink.description ?? autolink.title;
					name ??= l10n.t('Custom Autolink {identifier}', {
						identifier: `${autolink.prefix}${autolink.id}`,
					});
					return html`<gl-autolink-chip
						type="autolink"
						name="${name}"
						url="${autolink.url}"
						identifier="${autolink.prefix}${autolink.id}"
						openOnRemote
					></gl-autolink-chip>`;
				}),
			)}
			${when(prs.length, () =>
				prs.map(pr => {
					const prNumber = getPullRequestNumberFromUrl(pr.url) ?? pr.id;
					const { status, queueStatus } = getPullRequestDisplayStatus(pr);
					return html`<gl-autolink-chip
						type="pr"
						name="${pr.title}"
						url="${pr.url}"
						identifier="#${prNumber}"
						status="${status}"
						.queueStatus=${queueStatus}
						.date=${pr.updatedDate}
						.dateFormat="${this.preferences?.dateFormat}"
						.dateStyle="${this.preferences?.dateStyle}"
						.author=${pr.author?.name}
						?isDraft=${pr.isDraft}
						.reviewDecision=${pr.reviewDecision}
						.itemId=${prNumber}
						.providerId=${pr.provider?.id}
						details
						?details-on-click=${this.detailsOnClick}
						openOnRemote
					></gl-autolink-chip>`;
				}),
			)}
			${when(issues.length, () =>
				issues.map(
					issue =>
						html`<gl-autolink-chip
							type="issue"
							name="${issue.title}"
							url="${issue.url}"
							identifier="#${issue.id}"
							.status=${issue.state}
							.date=${issue.closed ? issue.closedDate : issue.createdDate}
							.dateFormat="${this.preferences?.dateFormat}"
							.dateStyle="${this.preferences?.dateStyle}"
							openOnRemote
						></gl-autolink-chip>`,
				),
			)}
			${this.renderAutoLinksPopover(autolinks, prs, issues)}
			${renderLearnAboutAutolinks({
				hasIntegrationsConnected: this.hasIntegrationsConnected,
				hasAccount: this.hasAccount,
				slotName: 'suffix',
			})}
		</gl-chip-overflow>`;
	}

	private renderAutolinksLoading() {
		return html`<span class="autolinks-loading" aria-busy="true">
			<code-icon icon="loading" modifier="spin"></code-icon>
			<span>${l10n.t('Loading autolinks…')}</span>
		</span>`;
	}

	private renderAutoLinksPopover(autolinks: Autolink[], prs: PullRequestShape[], issues: IssueOrPullRequest[]) {
		if (autolinks.length === 0 && prs.length === 0 && issues.length === 0) return nothing;

		return html`<div slot="popover">
			${
				prs.length > 0
					? html`<menu-label>${l10n.t('Pull Requests')}</menu-label> ${prs.map(
								pr =>
									html`<menu-item href=${pr.url}>
										<code-icon icon="git-pull-request"></code-icon> #${pr.id}${
											pr.title ? html` — <span dir="auto">${pr.title}</span>` : ''
										}
									</menu-item>`,
							)}`
					: nothing
			}
			${
				issues.length > 0
					? html`${prs.length > 0 ? html`<menu-divider></menu-divider>` : nothing}
							<menu-label>${l10n.t('Issues')}</menu-label>
							${issues.map(
								issue =>
									html`<menu-item href=${issue.url}>
										<code-icon icon="issues"></code-icon> #${issue.id}${
											issue.title ? html` — <span dir="auto">${issue.title}</span>` : ''
										}
									</menu-item>`,
							)}`
					: nothing
			}
			${
				autolinks.length > 0
					? html`${prs.length > 0 || issues.length > 0 ? html`<menu-divider></menu-divider>` : nothing}
							<menu-label>${l10n.t('Autolinks')}</menu-label>
							${autolinks.map(
								a =>
									html`<menu-item href=${a.url}>
										<code-icon icon="link"></code-icon>
										<span dir="ltr">${a.prefix}${a.id}</span>${
											a.title ? html` — <span dir="auto">${a.title}</span>` : ''
										}
									</menu-item>`,
							)}`
					: nothing
			}
		</div>`;
	}

	private renderReachability() {
		if (!this.reachability?.refs?.length) return nothing;

		const { refs } = this.reachability;
		const branches = refs.filter(r => r.refType === 'branch');
		const tags = refs.filter(r => r.refType === 'tag');

		return html`<div class="reachability-summary">
				${this.renderReachabilityChip('branch', branches)} ${this.renderReachabilityChip('tag', tags)}
			</div>
			${
				this.reachability.partial
					? html`<gl-tooltip content=${l10n.t('Load All Branches & Tags')}>
							<button
								class="reachability__load-all"
								aria-label=${l10n.t('Load all branches and tags')}
								@click=${() => this.dispatchEvent(new CustomEvent('load-reachability'))}
							>
								<code-icon icon="sync"></code-icon></button
						></gl-tooltip>`
					: nothing
			}`;
	}

	private renderReachabilityChip(type: 'branch' | 'tag', refs: NonNullable<typeof this.reachability>['refs']) {
		if (!refs.length) return nothing;

		const icon = type === 'branch' ? 'git-branch' : 'tag';
		const count = refs.length;
		const [first] = refs;

		// Single ref - just show it
		if (count === 1) {
			const label =
				first.refType === 'branch'
					? first.remote
						? l10n.t('Commit on 1 remote branch: {name}', { name: first.name })
						: l10n.t('Commit on 1 branch: {name}', { name: first.name })
					: l10n.t('Commit on 1 tag: {name}', { name: first.name });
			return html`<gl-action-chip
				icon="${icon}"
				label=${label}
				overlay="tooltip"
				class="reachability-range-chip reachability-range-chip--${
					first.refType === 'branch' ? (first.remote ? 'remote-branch' : 'local-branch') : 'tag'
				}${first.current ? ' reachability-range-chip--current' : ''}"
				><span class="reachability-range-chip__label" dir="auto">${first.name}</span></gl-action-chip
			>`;
		}

		// Multiple refs - show range with popover
		const last = refs.at(-1)!;

		return html`<gl-popover placement="bottom" trigger="hover focus click" class="reachability-range-chip-wrapper">
			<gl-action-chip
				slot="anchor"
				class="reachability-range-chip reachability-range-chip--range reachability-range-chip--${
					type === 'branch' ? 'local-branch' : 'tag'
				}"
				><span class="reachability-range-chip__label" dir="auto">
					<code-icon icon="${icon}"></code-icon>${first.name}
					<span class="reachability-range-chip__ellipsis">...</span>
					<code-icon icon="${icon}"></code-icon>${last.name}
				</span>
				<span class="reachability-range-chip__count">+${getNumericFormat()(count)}</span></gl-action-chip
			>
			<div slot="content" class="reachability-popover">
				<div class="reachability-popover__header">
					${
						type === 'branch'
							? l10n.t('Commit is on {count} branches', { count: getNumericFormat()(count) })
							: l10n.t('Commit is on {count} tags', { count: getNumericFormat()(count) })
					}
				</div>
				<div class="reachability-popover__list scrollable">
					${refs.map(
						r =>
							html`<div
								class="reachability-list-item${r.current ? ' reachability-list-item--current' : ''}"
							>
								<code-icon
									icon="${type === 'branch' ? 'git-branch' : 'tag'}"
									class="reachability-list-item__icon"
								></code-icon>
								<span class="reachability-list-item__label" dir="auto">${r.name}</span>
							</div>`,
					)}
				</div>
			</div>
		</gl-popover>`;
	}

	private onExplainChanges(e: CustomEvent<{ prompt?: string }> | MouseEvent) {
		if (this.explainBusy) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}

		e.stopPropagation();
		this.explainBusy = true;

		const prompt = e instanceof CustomEvent ? e.detail?.prompt : undefined;

		this.dispatchEvent(
			new CustomEvent('explain-commit', { detail: { prompt: prompt }, bubbles: true, composed: true }),
		);
	}

	override getFileActions(file: File, _options?: Partial<TreeItemBase>): TreeItemAction[] {
		const actions = [
			{
				icon: 'go-to-file',
				label: l10n.t('Open File'),
				action: 'file-open',
			},
		];

		if (this.isUncommitted) {
			return actions;
		}

		actions.push({
			icon: 'git-compare',
			label: l10n.t('Open Changes with Working File'),
			action: 'file-compare-working',
		});

		if (!this.isStash && file.submodule == null) {
			actions.push({
				icon: 'globe',
				label: l10n.t('Open on Remote'),
				action: 'file-open-on-remote',
			});
		}
		return actions;
	}

	override getFolderContext(folder: { relativePath: string }): string | undefined {
		return buildFolderContext(this.commit?.repoPath, folder);
	}

	/** Worktree reachability is fetched off the critical path, so it can land after the files do — without
	 *  this the rows' baked contexts would keep the pre-enrichment answer and never offer "(Worktree)". */
	protected override get fileContextRevision(): unknown {
		return this.commit?.reachableFromOtherWorktrees === true;
	}

	override getFileContext(file: File): string | undefined {
		if (!this.commit) return undefined;

		// Build webviewItem with modifiers matching view context values
		// Pattern: gitlens:file+committed[+current][+HEAD][+unpublished][+submodule][+worktree]
		const commit = this.commit;
		const isStash = commit.stashNumber != null;
		const submodule = file.submodule != null ? '+submodule' : '';
		// Reachable from a sibling worktree → offer the "(Worktree)" file actions (committed files only)
		const worktree = !isStash && commit.reachableFromOtherWorktrees ? '+worktree' : '';

		// The uncommitted pseudo-commit isn't a real commit — give its files working-tree context so the
		// menu shows working-tree actions (stage/discard/open changes) instead of commit-only actions
		// (open at revision / on remote / restore previous). Mirrors the WIP panel's file context.
		if (this.isUncommitted) {
			const context: DetailsItemTypedContext = {
				webviewItem: `${getWipFileWebviewItem(file)}${submodule}`,
				webviewItemValue: {
					type: 'file',
					path: file.path,
					repoPath: commit.repoPath,
					sha: commit.sha,
					staged: file.staged,
					status: file.status,
				},
			};
			return serializeWebviewItemContext(context);
		}

		let webviewItem: DetailsItemContext['webviewItem'];
		if (isStash) {
			webviewItem = `gitlens:file+stashed${submodule}`;
		} else {
			webviewItem = `gitlens:file+committed${submodule}${worktree}`;
		}

		const context: DetailsItemTypedContext = {
			webviewItem: webviewItem,
			webviewItemValue: {
				type: 'file',
				path: file.path,
				repoPath: commit.repoPath,
				sha: commit.sha,
				stashNumber: commit.stashNumber,
				status: file.status,
			},
		};

		return serializeWebviewItemContext(context);
	}
}
