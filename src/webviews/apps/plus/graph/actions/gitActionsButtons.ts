import type { Remote } from '@eamodio/supertalk';
import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import { focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { inlineCode } from '@gitlens/components/components/styles/lit/base.css.js';
import { fromNow } from '@gitlens/utils/date.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import { getBranchNameWithoutRemote, getRemoteNameFromBranchName } from '@gitlens/utils/gitRefs.js';
import type { OverlayEntry } from '@gitlens/utils/keys/keybinding.js';
import { pausedOperationVariantIcons } from '@gitlens/utils/pausedOperation.js';
import type { GraphServices } from '../../../../plus/graph/graphService.js';
import type { BranchState, GraphWipState } from '../../../../plus/graph/protocol.js';
import type { WebviewContext } from '../../../shared/contexts/webview.js';
import { webviewContext } from '../../../shared/contexts/webview.js';
import { getPausedOperationBarActionLabel } from '../../shared/components/merge-rebase-status.utils.js';
import { ruleStyles } from '../../shared/components/vscode.css.js';
import type { AppState } from '../context.js';
import { graphServicesContext } from '../context.js';
import { isUnpublishedRow } from '../utils/rowContext.utils.js';
import { autoFetchRowStyles, renderAutoFetchRow, sendAutoFetchEnabled } from './autoFetchRow.js';
import type { GitActions, GitActionsInput, GitActionsJump, GitActionsPrimary } from './gitActions.utils.js';
import {
	fillMessage,
	getFetchMessage,
	getGitActions,
	getGitActionsJumps,
	getGitActionsLayoutKey,
	getGitActionsStatusMessage,
	getResolveConflictsLabel,
	getTransferMessage,
	hasGitActionsMenuItems,
	jumpToCommit,
	resolveOldestRowSha,
} from './gitActions.utils.js';
import type { GlGitActionsMenu } from './gitActionsMenu.js';
import {
	pullConflictBannerStyles,
	PullConflictPredictionController,
	renderPullConflictBanner,
} from './pullConflictPrediction.js';
import './gitActionsMenu.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';
import '../../../shared/components/menu/menu-divider.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-git-actions-buttons': GitActionsButtons;
	}
}

@customElement('gl-git-actions-buttons')
export class GitActionsButtons extends SignalWatcher(LitElement) {
	static override styles = [
		inlineCode,
		ruleStyles,
		autoFetchRowStyles,
		pullConflictBannerStyles,
		css`
			:host {
				--gl-git-actions-border: var(
					--vscode-contrastBorder,
					color-mix(in srgb, var(--vscode-foreground) 22%, transparent)
				);

				display: inline-flex;
				flex: none;
				gap: var(--gl-space-4);
				align-items: center;
			}

			.split {
				--split-fg: var(--gl-color-action-quiet-fg);
				--split-bg: transparent;
				--split-bg-hover: var(--gl-color-action-quiet-bg-hover);
				--split-border: var(--gl-git-actions-border);
				--split-divider: var(--gl-git-actions-border);

				box-sizing: border-box;
				display: inline-flex;
				align-items: stretch;
				height: 2.6rem;
				font-size: var(--gl-font-md);
				color: var(--split-fg);
				white-space: nowrap;
				background-color: var(--split-bg);
				border: var(--gl-border-width) solid var(--split-border);
				border-radius: var(--gl-radius-sm);
			}

			.split--behind {
				--split-bg: var(--branch-status-behind-background);
				--split-bg-hover: var(--branch-status-behind-hover-background);
				--split-pill: var(--branch-status-behind-pill-background);
			}

			.split--ahead {
				--split-bg: var(--branch-status-ahead-background);
				--split-bg-hover: var(--branch-status-ahead-hover-background);
				--split-pill: var(--branch-status-ahead-pill-background);
			}

			.split--diverged {
				--split-bg: var(--branch-status-both-background);
				--split-bg-hover: var(--branch-status-both-hover-background);
				--split-pill: var(--branch-status-both-pill-background);
			}

			.split:is(.split--behind, .split--ahead, .split--diverged) {
				--split-border: transparent;
				--split-divider: color-mix(in srgb, var(--split-fg) 28%, transparent);
			}

			.split--filled {
				--split-fg: var(--gl-color-action-primary-fg);
				--split-bg: var(--gl-color-action-primary-bg);
				--split-bg-hover: var(--gl-color-action-primary-bg-hover);
				--split-border: var(--gl-color-action-primary-border, transparent);
				--split-divider: color-mix(in srgb, var(--split-fg) 28%, transparent);
			}

			.split--conflict {
				--split-bg: var(--wip-stats-operation-conflict-background);
			}

			.split--ready {
				--split-bg: var(--wip-stats-operation-ready-background);
			}

			.split--operation {
				--split-bg: var(--wip-stats-operation-background);
			}

			.split:is(.split--conflict, .split--ready, .split--operation) {
				--split-fg: oklab(from var(--split-bg) clamp(0, (0.57 - l) * 1000, 1) 0 0);
				--split-bg-hover: color-mix(in srgb, var(--split-bg) 85%, var(--split-fg));
				--split-border: transparent;
				--split-divider: color-mix(in srgb, var(--split-fg) 30%, transparent);
			}

			.split__primary,
			.split__more {
				box-sizing: border-box;
				display: inline-flex;
				align-items: center;
				padding: 0;
				margin: 0;
				font: inherit;
				color: inherit;
				text-decoration: none;
				cursor: pointer;
				background: none;
				border: none;
			}

			.split__primary {
				gap: var(--gl-space-4);
				min-width: 0;
				height: 100%;
				line-height: normal;
				padding: 0 var(--gl-space-6);
				border-start-start-radius: calc(var(--gl-radius-sm) - 1px);
				border-start-end-radius: 0;
				border-end-start-radius: calc(var(--gl-radius-sm) - 1px);
				border-end-end-radius: 0;
			}

			.split > .split__menu-popover {
				--gl-popover-anchor-overflow: visible;
				--max-width: calc(100vw - 2.4rem);
			}

			.split__more {
				position: relative;
				justify-content: center;
				width: 2rem;
				height: 100%;
				border-inline-start: var(--gl-border-width) solid var(--split-divider);
				border-start-start-radius: 0;
				border-start-end-radius: calc(var(--gl-radius-sm) - 1px);
				border-end-start-radius: 0;
				border-end-end-radius: calc(var(--gl-radius-sm) - 1px);
			}

			.split__more::after {
				position: absolute;
				inset-block: -1px;
				inset-inline: 0 -1px;
				content: '';
			}

			.split__more code-icon {
				--code-icon-size: 1.2rem;
			}

			.split--menu-only .split__more {
				width: 2.4rem;
				border-inline-start: none;
				border-radius: calc(var(--gl-radius-sm) - 1px);
			}

			.split__primary:hover,
			.split__more:hover,
			.split__more[aria-expanded='true'] {
				background-color: var(--split-bg-hover);
			}

			.split__primary:focus-visible,
			.split__more:focus-visible,
			.icon-action:focus-visible {
				${focusOutline}
			}

			.split__primary:not(:focus-visible):hover,
			.split__more:not(:focus-visible):hover,
			.icon-action:not(:focus-visible):hover {
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
			}

			.split__label {
				overflow: hidden;
				text-overflow: ellipsis;
			}

			.split__age {
				opacity: 0.75;
			}

			.split__age::before {
				margin-inline-end: var(--gl-space-4);
				content: '·';
			}

			.split__counts {
				display: inline-flex;
				gap: var(--gl-space-4);
				align-items: center;
				padding: 0.2rem 0.5rem;
				font-size: var(--gl-font-micro);
				font-weight: 500;
				line-height: 1.2;
				background-color: var(--split-pill, color-mix(in srgb, currentcolor 18%, transparent));
				border-radius: var(--gl-radius-sm);
			}

			.split__counts > span {
				display: inline-flex;
				align-items: center;
			}

			.split__counts code-icon {
				font-size: inherit !important;
				line-height: inherit !important;
			}

			.icon-action {
				box-sizing: border-box;
				display: inline-flex;
				flex: none;
				align-items: center;
				justify-content: center;
				width: 2.6rem;
				height: 2.6rem;
				color: var(--gl-color-action-quiet-fg);
				text-decoration: none;
				border: var(--gl-border-width) solid var(--gl-git-actions-border);
				border-radius: var(--gl-radius-sm);
			}

			.icon-action:hover {
				background-color: var(--gl-color-action-quiet-bg-hover);
			}

			gl-popover.action-card {
				--show-delay: 500ms;
				--hide-delay: 180ms;
				--max-width: min(34rem, calc(100vw - 1.6rem));
				--gl-tooltip-padding: 0;
			}

			.action-card__body {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-4);
				padding: var(--gl-space-8) var(--gl-space-10);
			}

			.action-card__status {
				color: var(--vscode-descriptionForeground);
			}

			.action-card__content {
				display: flex;
				flex-direction: column;
			}

			.action-card__content .banner {
				padding: var(--gl-space-8) var(--gl-space-10);
			}

			.action-card__footer {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				padding: var(--gl-space-8) var(--gl-space-10) var(--gl-space-10);
				container-type: inline-size;
				overflow: hidden;
				background-color: color-mix(in srgb, var(--vscode-foreground) 6%, transparent);
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.action-card__fetched {
				flex: 0 1 auto;
				min-width: 0;
				margin-inline-start: auto;
				overflow: hidden;
				text-overflow: ellipsis;
				color: var(--vscode-descriptionForeground);
				white-space: nowrap;
			}

			@container (max-width: 30rem) {
				.action-card__fetched {
					display: none;
				}
			}

			.action-card__jump {
				display: flex;
				flex: 0 0 auto;
				gap: var(--gl-space-4);
				align-items: center;
				padding: var(--gl-space-2) var(--gl-space-8);
				font: inherit;
				color: inherit;
				white-space: nowrap;
				cursor: pointer;
				background-color: var(--gl-color-action-secondary-bg);
				border: var(--gl-border-width) solid var(--gl-color-action-secondary-border);
				border-radius: var(--gl-radius-sm);
			}

			.action-card__jump:hover {
				background-color: var(--gl-color-action-secondary-bg-hover);
			}

			.action-card__jump:focus-visible {
				${focusOutline}
			}

			.action-card__jump:not(:focus-visible):hover {
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
			}

			.fetch-card::part(body) {
				min-width: 24rem;
				max-width: min(36rem, calc(100vw - 1.6rem));
			}

			.fetch-card__menu {
				display: flex;
				flex-direction: column;
				min-width: 0;
				padding: var(--gl-space-2) 0;
			}

			.fetch-card__info {
				padding: var(--gl-space-4) var(--gl-space-8);
				font-size: var(--gl-font-md);
				line-height: 1.4;
			}

			.fetch-card__info-secondary {
				margin-top: var(--gl-space-2);
				font-size: var(--gl-font-sm);
				opacity: 0.7;
			}

			.fetch-card__divider {
				margin: var(--gl-space-2) 0;
			}

			.split__label--short,
			.split__counts--unlabeled {
				display: none;
			}

			:host([hide-fetch]) .fetch-action,
			:host([hide-force-push]) .force-push-action,
			:host([short-label]) .split__label--long,
			:host([short-label]) .split__age {
				display: none;
			}

			:host([short-label]) .split__label--short {
				display: inline;
			}

			:host([no-label]) .split__label,
			:host([no-label]) .split__age,
			:host([no-counts]) .split__counts {
				display: none;
			}

			:host([no-label]:not([no-counts])) .split__counts--unlabeled {
				display: inline-flex;
			}

			:host([no-label]) .split__primary {
				padding: 0 var(--gl-space-4);
			}
		`,
	];

	@consume({ context: webviewContext })
	private _webview!: WebviewContext;

	@consume({ context: graphServicesContext, subscribe: true })
	private _services?: Remote<GraphServices> | undefined;

	@property({ type: Object })
	branchState?: BranchState;

	@property({ type: String })
	branchName?: string;

	@property({ type: Number })
	lastFetched?: number;

	@property({ type: Object })
	wipState?: GraphWipState;

	@property({ type: Object })
	state!: AppState;

	@property({ type: Boolean, reflect: true, attribute: 'hide-fetch' })
	hideFetch = false;

	@property({ type: Boolean, reflect: true, attribute: 'hide-force-push' })
	hideForcePush = false;

	@property({ type: Boolean, reflect: true, attribute: 'short-label' })
	shortLabel = false;

	@property({ type: Boolean, reflect: true, attribute: 'no-label' })
	noLabel = false;

	@property({ type: Boolean, reflect: true, attribute: 'no-counts' })
	noCounts = false;

	@property({ attribute: false })
	pushOverlay?: (entry: OverlayEntry) => Disposable;

	@query('.split__menu-popover')
	private _popover?: GlPopover;

	@query('.split__more')
	private _more?: HTMLButtonElement;

	@query('gl-git-actions-menu')
	private _menu?: GlGitActionsMenu;

	@query('.action-card--transfer')
	private _transferCard?: GlPopover;

	@state()
	private _menuOpen = false;

	private _menuOverlay?: Disposable;

	private readonly _pullConflicts = new PullConflictPredictionController(this, () => ({
		services: this._services,
		state: this.state,
		input: this.input,
		branchName: this.branchName,
		pull: getGitActions(this.input).primary?.action === 'pull',
		open: this._transferCard?.open === true || this._popover?.open === true,
	}));

	override disconnectedCallback(): void {
		this._menuOverlay?.dispose();
		this._menuOverlay = undefined;
		super.disconnectedCallback?.();
	}

	get layoutKey(): string {
		return getGitActionsLayoutKey(getGitActions(this.input));
	}

	private get input(): GitActionsInput {
		return {
			branchState: this.branchState,
			branch: this.state?.branch,
			mergeTarget: this.state?.currentBranchMergeTarget?.verdict,
			wipState: this.wipState,
			lastFetched: this.lastFetched,
		};
	}

	private get fetchedText(): string | undefined {
		return this.lastFetched ? fromNow(this.lastFetched) : undefined;
	}

	private get fetchedTextShort(): string | undefined {
		if (!this.lastFetched) return undefined;
		if (Date.now() - this.lastFetched < 1000) return l10n.t('now');

		return l10n.t('{time} ago', { time: fromNow(this.lastFetched, true) });
	}

	private get upstreamJumpLabel(): string | undefined {
		const upstream = this.branchState?.upstream;
		if (upstream == null) return undefined;

		const remote = getRemoteNameFromBranchName(upstream);
		return remote.length > 0 && getBranchNameWithoutRemote(upstream) === this.branchName ? remote : upstream;
	}

	private get richValues(): Record<string, unknown> {
		return {
			branch: html`<span class="inline-code" dir="auto">${this.branchName}</span>`,
			upstream: html`<span class="inline-code" dir="auto">${this.branchState?.upstream}</span>`,
			provider: this.branchState?.provider?.name,
		};
	}

	private toPlainText(message: string): string {
		return fillMessage(message, {
			branch: this.branchName,
			upstream: this.branchState?.upstream,
			provider: this.branchState?.provider?.name,
		}).join('');
	}

	private readonly onAutoFetchToggle = (e: CustomEvent): void => {
		const $el = e.target as HTMLInputElement | null;
		if ($el == null) return;

		sendAutoFetchEnabled(this._services, $el.checked);
	};

	private readonly onPopoverShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._menuOpen = true;
		this._menuOverlay ??= this.pushOverlay?.({
			id: 'git-actions-menu',
			onClose: () => {
				if (!this._popover?.open) return false;

				void this._popover.hide();
				return true;
			},
		});
	};

	private readonly onPopoverHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._menuOpen = false;
		this._menuOverlay?.dispose();
		this._menuOverlay = undefined;
		if (this._menu?.matches(':focus-within')) {
			this._more?.focus();
		}
	};

	private readonly onMoreClick = (e: MouseEvent): void => {
		const keyboardActivated = e.detail === 0;
		if (!keyboardActivated) return;

		requestAnimationFrame(() => {
			if (this._popover?.open) {
				this._menu?.focusFirstItem();
			}
		});
	};

	private readonly onMoreKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'ArrowDown') return;

		e.preventDefault();
		void this._popover?.show('click').then(() => requestAnimationFrame(() => this._menu?.focusFirstItem()));
	};

	private readonly onMenuClose = (): void => {
		void this._popover?.hide();
	};

	private readonly onTransferCardToggle = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this.requestUpdate();
	};

	private onTransferJumpClick(resolve: () => string | undefined): void {
		const sha = resolve();
		if (sha == null) return;

		void this._transferCard?.hide();
		jumpToCommit(sha);
	}

	private readonly onResolveClick = (): void => {
		this.dispatchEvent(new CustomEvent('jump-to-wip', { bubbles: true, composed: true }));
		this.dispatchEvent(new CustomEvent('show-details', { bubbles: true, composed: true }));
	};

	private readonly onPullClick = (e: MouseEvent): void => {
		const sha = this.branchState?.upstreamSha;
		if (!e.altKey || sha == null) return;

		e.preventDefault();
		e.stopPropagation();
		jumpToCommit(sha);
	};

	private readonly onPushClick = (e: MouseEvent): void => {
		if (!e.altKey) return;

		const sha = resolveOldestRowSha(this.state?.rows, isUnpublishedRow, this.branchState?.ahead ?? 0);
		if (sha == null) return;

		e.preventDefault();
		e.stopPropagation();
		jumpToCommit(sha);
	};

	override render(): unknown {
		const input = this.input;
		const actions = getGitActions(input);
		const primary = actions.primary;
		if (primary == null) {
			if (!hasGitActionsMenuItems(actions, input)) return nothing;

			return html`<div class="split split--quiet split--menu-only">${this.renderMenu(actions, input)}</div>`;
		}

		return html`<div class="split split--${primary.tint}" data-action=${primary.action}>
				${this.renderPrimary(primary, input)}${this.renderMenu(actions, input)}
			</div>
			${actions.fetch && primary.action !== 'fetch' ? this.renderFetchAction() : nothing}
			${actions.forcePush && primary.action === 'pull' ? this.renderForcePushAction(primary.ahead) : nothing}`;
	}

	private renderMenu(actions: GitActions, input: GitActionsInput) {
		return html`<gl-popover
			class="split__menu-popover"
			appearance="menu"
			placement="bottom-end"
			trigger="hover click"
			interactive
			label=${l10n.t('Branch Status and Actions')}
			?arrow=${false}
			.distance=${4}
			@gl-popover-show=${this.onPopoverShow}
			@gl-popover-hide=${this.onPopoverHide}
		>
			<button
				type="button"
				class="split__more"
				slot="anchor"
				aria-haspopup="dialog"
				aria-expanded=${this._menuOpen}
				aria-label=${l10n.t('Branch Status and More Actions')}
				@click=${this.onMoreClick}
				@keydown=${this.onMoreKeydown}
			>
				<code-icon icon="chevron-down" aria-hidden="true"></code-icon>
			</button>
			<gl-git-actions-menu
				slot="content"
				.actions=${actions}
				.input=${input}
				.state=${this.state}
				.branchName=${this.branchName}
				.pullConflicts=${this._pullConflicts.value}
				@gl-git-actions-menu-close=${this.onMenuClose}
			></gl-git-actions-menu>
		</gl-popover>`;
	}

	private renderPrimary(primary: GitActionsPrimary, input: GitActionsInput) {
		const branchState = this.branchState;
		const upstream = branchState?.upstream;
		const provider = branchState?.provider?.name;
		const status = getGitActionsStatusMessage(input);

		let icon: string;
		let label: string;
		let shortLabel: string | undefined;
		let description: string;
		let showStatus = true;
		let href: string | undefined;
		let onClick: ((e: MouseEvent) => void) | undefined;
		let counts: unknown = nothing;
		let age: string | undefined;

		switch (primary.action) {
			case 'pull':
				icon = 'repo-pull';
				label = l10n.t('Pull');
				description = getTransferMessage('pull', primary.behind, upstream, provider);
				href = this._webview.createCommandLink('gitlens.graph.pull');
				onClick = this.onPullClick;
				counts = html`<span class="split__counts"
					><span>${primary.behind}<code-icon icon="arrow-down"></code-icon></span>${
						primary.ahead > 0
							? html`<span>${primary.ahead}<code-icon icon="arrow-up"></code-icon></span>`
							: nothing
					}</span
				>`;
				break;
			case 'push':
				icon = 'repo-push';
				label = l10n.t('Push');
				description = getTransferMessage('push', primary.ahead, upstream, provider);
				href = this._webview.createCommandLink('gitlens.graph.push');
				onClick = this.onPushClick;
				counts = html`<span class="split__counts"
					><span>${primary.ahead}<code-icon icon="arrow-up"></code-icon></span
				></span>`;
				break;
			case 'publish-branch':
				icon = 'cloud-upload';
				label = l10n.t('Publish Branch');
				shortLabel = l10n.t('Publish');
				description = this.branchName
					? l10n.t('Publish (push) {branch} to a remote')
					: l10n.t('Publish (push) this branch to a remote');
				showStatus = false;
				href = this._webview.createCommandLink('gitlens.publishBranch:');
				break;
			case 'publish-repository':
				icon = 'cloud-upload';
				label = l10n.t('Publish Repository');
				shortLabel = l10n.t('Publish');
				description = this.branchName
					? l10n.t('Create a remote repository and publish {branch} to it')
					: l10n.t('Create a remote repository and publish this branch to it');
				showStatus = false;
				href = this._webview.createCommandLink('gitlens.publishRepository:');
				break;
			case 'resolve':
				icon = pausedOperationVariantIcons.conflicts;
				label = getResolveConflictsLabel(primary.conflictsCount);
				description = label;
				onClick = this.onResolveClick;
				if (primary.conflictsCount != null) {
					counts = html`<span class="split__counts split__counts--unlabeled"
						>${primary.conflictsCount}</span
					>`;
				}
				break;
			case 'continue':
				icon = pausedOperationVariantIcons[primary.variant];
				label = getPausedOperationBarActionLabel(primary.pausedOp, primary.variant, undefined);
				description = label;
				href = this._webview.createCommandLink('gitlens.pausedOperation.continue:', primary.pausedOp);
				break;
			case 'fetch':
				icon = 'repo-fetch';
				label = l10n.t('Fetch');
				description = getFetchMessage(upstream, provider);
				age = this.fetchedTextShort;
				href = this._webview.createCommandLink('gitlens.fetch:');
				break;
		}

		const statusShown = showStatus && status != null ? status : undefined;
		const ariaLabel =
			statusShown != null
				? l10n.t({
						message: '{action}. {status}',
						args: { action: this.toPlainText(description), status: this.toPlainText(statusShown) },
						comment: [
							'Accessible name of the Commit Graph header’s primary git action. “action” says what it does and “status” is a complete status sentence.',
						],
					})
				: this.toPlainText(description);

		const content = html`<code-icon icon=${icon} aria-hidden="true"></code-icon>${
				shortLabel != null
					? html`<span class="split__label split__label--long">${label}</span
							><span class="split__label split__label--short">${shortLabel}</span>`
					: html`<span class="split__label">${label}</span>`
			}${age != null ? html`<span class="split__age">${age}</span>` : nothing}${counts}`;

		const anchor =
			href != null
				? html`<a class="split__primary" slot="anchor" href=${href} aria-label=${ariaLabel} @click=${onClick}
						>${content}</a
					>`
				: html`<button
						type="button"
						class="split__primary"
						slot="anchor"
						aria-label=${ariaLabel}
						@click=${onClick}
					>
						${content}
					</button>`;

		if (primary.action === 'fetch') return this.renderFetchCard(anchor, description);

		const body = html`<div>${fillMessage(description, this.richValues)}</div>
			${
				statusShown != null && statusShown !== description
					? html`<div class="action-card__status">${fillMessage(statusShown, this.richValues)}</div>`
					: nothing
			}`;

		if (primary.action === 'pull' || primary.action === 'push') {
			return this.renderTransferCard(primary.action, anchor, label, body);
		}

		return html`<gl-popover
			class="action-card"
			placement="bottom"
			trigger="hover focus-visible"
			?arrow=${false}
			.distance=${4}
		>
			${anchor}
			<div slot="content" class="action-card__body">${body}</div>
		</gl-popover>`;
	}

	private renderTransferCard(action: 'pull' | 'push', anchor: unknown, label: string, body: unknown) {
		return html`<gl-popover
			class="action-card action-card--transfer"
			placement="bottom"
			trigger="hover focus-visible"
			interactive
			label=${label}
			?arrow=${false}
			.distance=${4}
			@gl-popover-show=${this.onTransferCardToggle}
			@gl-popover-hide=${this.onTransferCardToggle}
		>
			${anchor}
			<div slot="content" class="action-card__content">
				${action === 'pull' ? renderPullConflictBanner(this._pullConflicts.value) : nothing}
				<div class="action-card__body">${body}</div>
				${this.renderTransferFooter(action)}
			</div>
		</gl-popover>`;
	}

	private renderTransferFooter(action: 'pull' | 'push') {
		const jumps = getGitActionsJumps(this.input, () => this.state?.rows, this.branchName);
		const legs = (
			action === 'pull'
				? [
						jumps.upstream != null ? { ...jumps.upstream, label: this.upstreamJumpLabel } : undefined,
						jumps.incoming,
					]
				: [jumps.head != null ? { ...jumps.head, label: undefined } : undefined, jumps.outgoing]
		).filter((leg): leg is Omit<GitActionsJump, 'label'> & { label: string | undefined } => leg != null);

		const fetched = this.fetchedTextShort;
		if (legs.length === 0 && fetched == null) return nothing;

		return html`<div class="action-card__footer">
			${legs.map(
				leg =>
					html`<gl-tooltip placement="bottom"
						><button
							class="action-card__jump"
							type="button"
							aria-label=${leg.tooltip}
							@click=${() => this.onTransferJumpClick(leg.resolve)}
						>
							<code-icon icon=${leg.icon} aria-hidden="true"></code-icon>${
								leg.label != null ? html`<span>${leg.label}</span>` : nothing
							}</button
						><span slot="content">${leg.tooltip}</span></gl-tooltip
					>`,
			)}
			${
				fetched != null
					? html`<span class="action-card__fetched">${l10n.t('Fetched {time}', { time: fetched })}</span>`
					: nothing
			}
		</div>`;
	}

	private renderFetchCard(anchor: unknown, description: string, className?: string) {
		return html`<gl-popover
			class="fetch-card${className != null ? ` ${className}` : ''}"
			placement="bottom"
			trigger="hover focus-visible"
			interactive
			label=${l10n.t('Fetch')}
			?arrow=${false}
			.distance=${4}
		>
			${anchor}
			<div slot="content" class="fetch-card__menu">
				<div class="fetch-card__info">
					${fillMessage(description, this.richValues)}
					${
						this.fetchedText
							? html`<div class="fetch-card__info-secondary">
									${l10n.t('Last fetched {time}', { time: this.fetchedText })}
								</div>`
							: nothing
					}
				</div>
				<menu-divider class="fetch-card__divider"></menu-divider>
				${renderAutoFetchRow(this.state?.config, this.onAutoFetchToggle)}
			</div>
		</gl-popover>`;
	}

	private renderFetchAction() {
		const line = this.fetchedText
			? l10n.t('Fetch · last fetched {time}', { time: this.fetchedText })
			: l10n.t('Fetch');

		return this.renderFetchCard(
			html`<a
				class="icon-action icon-action--fetch"
				slot="anchor"
				href=${this._webview.createCommandLink('gitlens.fetch:')}
				aria-label=${line}
				><code-icon icon="repo-fetch" aria-hidden="true"></code-icon
			></a>`,
			getFetchMessage(this.branchState?.upstream, this.branchState?.provider?.name),
			'fetch-action',
		);
	}

	private renderForcePushAction(ahead: number) {
		const message = getTransferMessage(
			'forcePush',
			ahead,
			this.branchState?.upstream,
			this.branchState?.provider?.name,
		);

		return html`<gl-tooltip class="force-push-action" placement="bottom"
			><a
				class="icon-action icon-action--force-push"
				href=${this._webview.createCommandLink('gitlens.graph.pushWithForce')}
				aria-label=${this.toPlainText(message)}
				><code-icon icon="repo-force-push" aria-hidden="true"></code-icon></a
			><span slot="content">${fillMessage(message, this.richValues)}</span></gl-tooltip
		>`;
	}
}
