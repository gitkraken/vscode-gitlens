import type { Remote } from '@eamodio/supertalk';
import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import type { PropertyValues } from 'lit';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { inlineCode } from '@gitlens/components/components/styles/lit/base.css.js';
import type { GitPausedOperationStatus } from '@gitlens/git/models/pausedOperationStatus.js';
import { fromNow } from '@gitlens/utils/date.js';
import { pausedOperationVariantIcons } from '@gitlens/utils/pausedOperation.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { BranchGitCommandArgs } from '../../../../../commands/git/branch.js';
import type { StashSaveCommandArgs } from '../../../../../commands/stashSave.js';
import { isSubscriptionTrialOrPaidFromState } from '../../../../../plus/gk/utils/subscription.utils.js';
import { createCommandLink } from '../../../../../system/commands.js';
import type { GraphServices } from '../../../../plus/graph/graphService.js';
import type { PullConflictPreview } from '../../../../rpc/services/branches.js';
import { notifyService } from '../../../shared/actions/rpc.js';
import type { WebviewContext } from '../../../shared/contexts/webview.js';
import { webviewContext } from '../../../shared/contexts/webview.js';
import { providerIconName } from '../../../shared/git-utils.js';
import {
	getPausedOperationAbortLabel,
	getPausedOperationBarActionLabel,
} from '../../shared/components/merge-rebase-status.utils.js';
import type { AppState } from '../context.js';
import { graphServicesContext } from '../context.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import { isUnpublishedRow, isUnpulledRow } from '../utils/rowContext.utils.js';
import type { GitActions, GitActionsInput, GitActionsPrimary } from './gitActions.utils.js';
import {
	fillMessage,
	getAutoFetchIntervalHint,
	getGitActionsStatusMessage,
	getResolveConflictsLabel,
	jumpToCommit,
	resolveOldestRowSha,
} from './gitActions.utils.js';
import '../../../shared/components/button.js';
import '../../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/tooltip.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-git-actions-menu': GlGitActionsMenu;
	}
}

// KEEP: wait a beat after the menu opens, so a passing hover preview spends no merge simulation
const conflictSettleDelay = 150;

function samePullConflictPreview(a: PullConflictPreview | undefined, b: PullConflictPreview | undefined): boolean {
	if (a === b) return true;
	if (a == null || b == null) return false;
	if (a.kind !== b.kind) return false;

	return (
		(a.kind === 'clean' || a.kind === 'unavailable' ? undefined : a.count) ===
		(b.kind === 'clean' || b.kind === 'unavailable' ? undefined : b.count)
	);
}

function getAbortDetail(type: GitPausedOperationStatus['type']): string {
	switch (type) {
		case 'cherry-pick':
			return l10n.t('Restores the branch to its pre-cherry-pick state');
		case 'merge':
			return l10n.t('Restores the branch to its pre-merge state');
		case 'rebase':
			return l10n.t('Restores the branch to its pre-rebase state');
		case 'revert':
			return l10n.t('Restores the branch to its pre-revert state');
	}
}

@customElement('gl-git-actions-menu')
export class GlGitActionsMenu extends SignalWatcher(LitElement) {
	static override styles = [
		inlineCode,
		css`
			:host {
				display: block;
				width: 28rem;
				max-width: 100%;
			}

			.menu {
				display: flex;
				flex-direction: column;
				font-size: var(--gl-font-md);
				line-height: 1.4;
			}

			.menu__status {
				padding: var(--gl-space-4) var(--gl-space-8) var(--gl-space-8);
				margin: 0;
				border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.menu__actions {
				display: flex;
				flex-direction: column;
				padding-block: var(--gl-space-4);
			}

			.row {
				box-sizing: border-box;
				display: flex;
				gap: var(--gl-space-8);
				align-items: flex-start;
				width: 100%;
				padding: var(--gl-space-4) var(--gl-space-8);
				margin: 0;
				font: inherit;
				color: var(--vscode-menu-foreground, var(--vscode-foreground));
				text-align: start;
				text-decoration: none;
				cursor: pointer;
				background: none;
				border: none;
				border-radius: var(--gl-radius-sm);
			}

			.row:focus-visible {
				${focusOutline}
			}

			.row:not(.row--primary):is(:hover, :focus-visible) {
				color: var(--vscode-menu-selectionForeground, var(--vscode-foreground));
				background-color: color-mix(
					in oklch,
					var(--vscode-menu-selectionBackground) 50%,
					var(--vscode-menu-background)
				);
			}

			.row:not(:focus-visible):hover {
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
			}

			.row--primary {
				color: var(--vscode-menu-selectionForeground, var(--vscode-foreground));
				background-color: var(--vscode-menu-selectionBackground, var(--vscode-list-activeSelectionBackground));
			}

			.row__icon {
				--code-icon-v-align: middle;

				flex: none;
				line-height: 1.8rem;
			}

			.row__text {
				display: flex;
				flex-direction: column;
				min-width: 0;
			}

			.row__label {
				line-height: 1.8rem;
			}

			.row__detail {
				font-size: var(--gl-font-sm);
				color: var(--vscode-descriptionForeground);
			}

			.row--primary .row__detail,
			.row:is(:hover, :focus-visible) .row__detail {
				color: inherit;
				opacity: 0.8;
			}

			.menu__section {
				padding-block: var(--gl-space-4) var(--gl-space-6);
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.menu__heading {
				padding: var(--gl-space-2) var(--gl-space-8) var(--gl-space-4);
				margin: 0;
				font-size: var(--gl-font-sm);
				font-weight: 500;
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.05em;
			}

			.jumps {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-4);
				padding-inline: var(--gl-space-8);
			}

			.jump {
				display: inline-flex;
				gap: var(--gl-space-4);
				align-items: center;
				padding: var(--gl-space-2) var(--gl-space-6);
				font: inherit;
				font-size: var(--gl-font-sm);
				color: inherit;
				white-space: nowrap;
				cursor: pointer;
				background-color: var(--gl-color-action-secondary-bg);
				border: var(--gl-border-width) solid var(--gl-color-action-secondary-border);
				border-radius: var(--gl-radius-sm);
			}

			.jump:hover {
				background-color: var(--gl-color-action-secondary-bg-hover);
			}

			.jump:focus-visible {
				${focusOutline}
			}

			.jump:not(:focus-visible):hover {
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
			}

			.jump code-icon {
				--code-icon-size: 1.2rem;
			}

			.jump__key {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				min-width: 1.3rem;
				height: 1.3rem;
				padding: 0 var(--gl-space-2);
				font-family: var(--vscode-editor-font-family, monospace);
				font-size: var(--gl-font-micro);
				color: var(--vscode-descriptionForeground);
				border: var(--gl-border-width) solid var(--gl-color-action-secondary-border);
				border-radius: var(--gl-radius-xs);
			}

			.menu__footer {
				padding-block: var(--gl-space-4) var(--gl-space-2);
				border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.footer__row {
				display: flex;
				gap: var(--gl-space-4);
				align-items: center;
				min-height: 2.4rem;
				padding: 0 var(--gl-space-4) 0 var(--gl-space-8);
			}

			.footer__row gl-checkbox {
				flex: 1;
				min-width: 0;
				margin: 0;
				font-size: var(--gl-font-md);
				--checkbox-foreground: currentcolor;
				--checkbox-background: var(--vscode-checkbox-selectBackground);
				--checkbox-border: var(--vscode-checkbox-selectBorder);
				--checkbox-hover-background: var(--vscode-checkbox-selectBackground);
			}

			.footer__label {
				display: inline-flex;
				flex: 1;
				gap: var(--gl-space-4);
				align-items: center;
				min-width: 0;
			}

			.footer__row gl-button {
				flex: none;
				--button-padding: 0.2rem;
				--button-foreground: var(--gl-color-action-quiet-fg);
				--button-hover-background: var(--gl-color-action-quiet-bg-hover);

				opacity: 0.7;
			}

			.footer__row gl-button:hover {
				opacity: 1;
			}

			.footer__hint {
				padding: 0 var(--gl-space-8) var(--gl-space-4) 2.6rem;
				font-size: var(--gl-font-sm);
				color: var(--vscode-descriptionForeground);
			}

			.banner-slot {
				display: grid;
				grid-template-rows: 0fr;
				transition: grid-template-rows 240ms ease;
			}

			.banner-slot.is-open {
				grid-template-rows: 1fr;
			}

			.banner-slot__inner {
				min-height: 0;
				overflow: hidden;
			}

			.banner-slot .banner {
				opacity: 0;
				transition: opacity 180ms ease 60ms;
			}

			.banner-slot.is-open .banner {
				opacity: 1;
			}

			@media (prefers-reduced-motion: reduce) {
				.banner-slot,
				.banner-slot .banner {
					transition: none;
				}
			}

			/* KEEP: inline flow, not flex; code-icon's vertical-align: text-bottom only applies in inline flow */
			.banner {
				--banner-fill: color-mix(in srgb, var(--banner-color) 82%, #000);

				padding: var(--gl-space-6) var(--gl-space-8);
				margin: var(--gl-space-6) var(--gl-space-8) 0;
				font-weight: 500;
				color: oklab(from var(--banner-fill) clamp(0, (0.57 - l) * 1000, 1) 0 0);
				background-color: var(--banner-fill);
				border-radius: var(--gl-radius-sm);
			}

			@supports (color: contrast-color(red)) {
				.banner {
					color: contrast-color(var(--banner-fill));
				}
			}

			.banner code-icon {
				margin-right: var(--gl-space-4);
			}

			.banner--blocked {
				--banner-color: var(--gl-color-feedback-danger-quiet-fg);
			}

			.banner--conflict {
				--banner-color: var(--vscode-gitlens-decorations\\.statusMergingOrRebasingConflictForegroundColor);
			}
		`,
	];

	@consume({ context: webviewContext })
	private _webview!: WebviewContext;

	@consume({ context: graphServicesContext, subscribe: true })
	private _services?: Remote<GraphServices> | undefined;

	@property({ attribute: false })
	actions?: GitActions;

	@property({ attribute: false })
	input?: GitActionsInput;

	@property({ attribute: false })
	state?: AppState;

	@property()
	branchName?: string;

	@property({ type: Boolean })
	open = false;

	@state() private _conflicts?: PullConflictPreview;
	private _conflictsKey?: string;
	private _conflictRequestId = 0;
	private _settleTimer?: ReturnType<typeof setTimeout>;

	focusFirstItem(): void {
		this.getNavigableItems()[0]?.focus();
	}

	override disconnectedCallback(): void {
		this.cancelSettle();
		super.disconnectedCallback?.();
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		if (changed.has('input') && this._conflictsKey !== this.conflictsKey) {
			this._conflictsKey = undefined;
			this._conflicts = undefined;
		}

		super.willUpdate(changed);
	}

	override updated(changed: PropertyValues<this>): void {
		if (!this.open) {
			if (changed.has('open')) {
				this.cancelSettle();
			}
			return;
		}

		if (changed.has('open') || changed.has('input')) {
			this.armSettle();
		}
	}

	private get repoPath(): string | undefined {
		return getSelectedRepoPath(this.state ?? {});
	}

	private get fetchedText(): string | undefined {
		const lastFetched = this.input?.lastFetched;
		return lastFetched ? fromNow(lastFetched) : undefined;
	}

	private get conflictsKey(): string | undefined {
		const repoPath = this.repoPath;
		const branchState = this.input?.branchState;
		if (repoPath == null || branchState == null || this.actions?.primary?.action !== 'pull') return undefined;

		const stats = this.input?.wipState?.workDirStats;
		const fingerprint =
			stats != null ? `${stats.added}.${stats.modified}.${stats.deleted}.${stats.renamed ?? 0}` : '-';
		return `${repoPath}|${this.branchName ?? ''}|${branchState.behind}|${branchState.ahead}|${branchState.upstreamSha ?? ''}|${fingerprint}`;
	}

	private cancelSettle(): void {
		if (this._settleTimer != null) {
			clearTimeout(this._settleTimer);
			this._settleTimer = undefined;
		}
	}

	private armSettle(): void {
		// KEEP: never restart a running countdown; WIP pushes faster than the delay would starve the fetch
		if (this._settleTimer != null) return;

		this._settleTimer = setTimeout(() => {
			this._settleTimer = undefined;
			if (!this.open) return;

			void this.ensureConflictsFetched();
		}, conflictSettleDelay);
	}

	private async ensureConflictsFetched(): Promise<void> {
		const repoPath = this.repoPath;
		const key = this.conflictsKey;
		if (repoPath == null || key == null) return;
		if (this._conflictsKey === key) return;

		const subState = this.state?.subscription?.state;
		if (subState != null && !isSubscriptionTrialOrPaidFromState(subState)) return;

		const services = this._services;
		if (services == null) return;

		this._conflictsKey = key;
		const requestId = ++this._conflictRequestId;

		let result: PullConflictPreview | undefined;
		try {
			const branches = await services.branches;
			result = await branches.getPullConflictPreview(repoPath);
		} catch {
			result = undefined;
		}

		if (requestId !== this._conflictRequestId) return;

		if (result == null) {
			this._conflictsKey = undefined;
		}

		if (samePullConflictPreview(this._conflicts, result)) return;

		this._conflicts = result;
	}

	private requestClose(): void {
		this.dispatchEvent(new CustomEvent('gl-git-actions-menu-close'));
	}

	// KEEP: close only after the click finishes dispatching, and never stop its propagation: a command link
	// needs the click to bubble, and closing earlier lets gl-popover's own click handler reopen a hover preview
	private closeAfterClick(): void {
		setTimeout(() => this.requestClose(), 0);
	}

	private getNavigableItems(): HTMLElement[] {
		return [...this.renderRoot.querySelectorAll<HTMLElement>('[data-menu-item]')];
	}

	private readonly onKeydown = (e: KeyboardEvent): void => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.requestClose();
			return;
		}

		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;

		const items = this.getNavigableItems();
		if (items.length === 0) return;

		const path = e.composedPath();
		const current = items.findIndex(item => path.includes(item));

		let next: number;
		if (e.key === 'Home') {
			next = 0;
		} else if (e.key === 'End') {
			next = items.length - 1;
		} else if (e.key === 'ArrowDown') {
			next = current < 0 ? 0 : (current + 1) % items.length;
		} else {
			next = current <= 0 ? items.length - 1 : current - 1;
		}

		e.preventDefault();
		e.stopPropagation();
		items[next].focus();
	};

	private readonly onClick = (e: MouseEvent): void => {
		const activated = e.composedPath().some(target => target instanceof HTMLElement && target.hasAttribute('href'));
		if (!activated) return;

		this.closeAfterClick();
	};

	private readonly onResolveClick = (): void => {
		this.closeAfterClick();
		this.dispatchEvent(new CustomEvent('jump-to-wip', { bubbles: true, composed: true }));
		this.dispatchEvent(new CustomEvent('show-details', { bubbles: true, composed: true }));
	};

	private onJumpClick(resolve: () => string | undefined): void {
		const sha = resolve();
		if (sha == null) return;

		this.closeAfterClick();
		jumpToCommit(sha);
	}

	private onAutoFetchToggle(e: CustomEvent): void {
		const $el = e.target as HTMLInputElement | null;
		if ($el == null) return;

		const services = this._services;
		if (services == null) return;

		notifyService(services.configuration, 'configuration/update', svc =>
			svc.update({ autoFetchEnabled: $el.checked }),
		);
	}

	private get messageValues(): Record<string, unknown> {
		const branchState = this.input?.branchState;
		return {
			branch: html`<span class="inline-code">${this.branchName}</span>`,
			upstream: html`<span class="inline-code">${branchState?.upstream}</span>`,
			provider: branchState?.provider?.name,
		};
	}

	override render(): unknown {
		const primary = this.actions?.primary;
		if (primary == null) return nothing;

		const status = this.input != null ? getGitActionsStatusMessage(this.input) : undefined;

		return html`<div class="menu" @keydown=${this.onKeydown} @click=${this.onClick}>
			${status != null ? html`<p class="menu__status">${fillMessage(status, this.messageValues)}</p>` : nothing}
			${primary.action === 'pull' ? this.renderConflictBanner() : nothing}
			<div class="menu__actions">${this.renderRows(primary)}</div>
			${this.actions?.fetch ? this.renderFooter() : nothing} ${this.renderJumps()}
		</div>`;
	}

	private renderConflictBanner() {
		const conflicts = this._conflicts;

		let banner;
		if (conflicts != null && conflicts.kind !== 'clean' && conflicts.kind !== 'unavailable') {
			const blocked = conflicts.kind === 'dirty-overlap';

			banner = html`<p class="banner ${blocked ? 'banner--blocked' : 'banner--conflict'}">
				<code-icon icon=${blocked ? 'error' : 'warning'}></code-icon>${
					blocked
						? formatPlural(
								l10n.t(
									'{count, plural, one{Unable to pull — uncommitted changes in {count} file} other{Unable to pull — uncommitted changes in {count} files}}',
								),
								{ count: conflicts.count },
							)
						: formatPlural(
								l10n.t(
									'{count, plural, one{Pulling will cause conflicts in {count} file} other{Pulling will cause conflicts in {count} files}}',
								),
								{ count: conflicts.count },
							)
				}
			</p>`;
		}

		// KEEP: render the slot while empty, so the verdict arriving later can transition open instead of popping
		return html`<div class="banner-slot${banner != null ? ' is-open' : ''}">
			<div class="banner-slot__inner">${banner ?? nothing}</div>
		</div>`;
	}

	private renderRows(primary: GitActionsPrimary) {
		const actions = this.actions;
		const branchState = this.input?.branchState;
		const pausedOp = this.input?.wipState?.pausedOpStatus;
		const fetchDetail = this.fetchedText ? l10n.t('Last fetched {time}', { time: this.fetchedText }) : undefined;

		return html`${this.renderPrimaryRow(primary, fetchDetail)}${
			actions?.forcePush && primary.action === 'pull'
				? this.renderRow({
						icon: 'repo-force-push',
						label: formatPlural(
							l10n.t(
								'{count, plural, one{Force Push {count} commit…} other{Force Push {count} commits…}}',
							),
							{ count: primary.ahead },
						),
						detail: formatPlural(
							l10n.t(
								'{count, plural, one{Overwrites {count} commit on {upstream}. Asks you to confirm.} other{Overwrites {count} commits on {upstream}. Asks you to confirm.}}',
							),
							{ count: primary.behind, upstream: branchState?.upstream },
						),
						href: this._webview.createCommandLink('gitlens.graph.pushWithForce'),
					})
				: nothing
		}${
			pausedOp != null
				? this.renderRow({
						icon: 'gl-abort',
						label: getPausedOperationAbortLabel(pausedOp),
						detail: getAbortDetail(pausedOp.type),
						href: this._webview.createCommandLink('gitlens.pausedOperation.abort:', pausedOp),
					})
				: nothing
		}${
			actions?.fetch && primary.action !== 'fetch'
				? this.renderRow({
						icon: 'repo-fetch',
						label: l10n.t('Fetch'),
						detail: fetchDetail,
						href: this._webview.createCommandLink('gitlens.fetch:'),
					})
				: nothing
		}${
			actions?.stash
				? this.renderRow({
						icon: 'gl-stash-save',
						label: l10n.t('Stash changes'),
						href: createCommandLink<StashSaveCommandArgs>('gitlens.stashSave', { repoPath: this.repoPath }),
					})
				: nothing
		}${this.input?.branch?.detached === true && pausedOp == null ? this.renderDetachedRows() : nothing}`;
	}

	private renderPrimaryRow(primary: GitActionsPrimary, fetchDetail: string | undefined) {
		switch (primary.action) {
			case 'pull':
				return this.renderRow({
					primary: true,
					icon: 'repo-pull',
					label: formatPlural(
						l10n.t('{count, plural, one{Pull {count} commit} other{Pull {count} commits}}'),
						{
							count: primary.behind,
						},
					),
					href: this._webview.createCommandLink('gitlens.graph.pull'),
				});
			case 'push':
				return this.renderRow({
					primary: true,
					icon: 'repo-push',
					label: formatPlural(
						l10n.t('{count, plural, one{Push {count} commit} other{Push {count} commits}}'),
						{
							count: primary.ahead,
						},
					),
					href: this._webview.createCommandLink('gitlens.graph.push'),
				});
			case 'publish-branch':
				return this.renderRow({
					primary: true,
					icon: 'cloud-upload',
					label: l10n.t('Publish Branch…'),
					href: this._webview.createCommandLink('gitlens.publishBranch:'),
				});
			case 'publish-repository':
				return this.renderRow({
					primary: true,
					icon: 'cloud-upload',
					label: l10n.t('Publish Repository…'),
					href: this._webview.createCommandLink('gitlens.publishRepository:'),
				});
			case 'resolve':
				return this.renderRow({
					primary: true,
					icon: pausedOperationVariantIcons.conflicts,
					label: getResolveConflictsLabel(primary.conflictsCount),
					detail: l10n.t('Jumps to the WIP row and opens the details'),
					onClick: this.onResolveClick,
				});
			case 'continue':
				return this.renderRow({
					primary: true,
					icon: pausedOperationVariantIcons[primary.variant],
					label: getPausedOperationBarActionLabel(primary.pausedOp, primary.variant, undefined),
					href: this._webview.createCommandLink('gitlens.pausedOperation.continue:', primary.pausedOp),
				});
			case 'fetch':
				return this.renderRow({
					primary: true,
					icon: 'repo-fetch',
					label: l10n.t('Fetch'),
					detail: fetchDetail,
					href: this._webview.createCommandLink('gitlens.fetch:'),
				});
		}
	}

	private renderDetachedRows() {
		return html`${this.renderRow({
			icon: 'git-branch',
			label: l10n.t('Create Branch…'),
			href: createCommandLink<BranchGitCommandArgs>('gitlens.git.branch', {
				command: 'branch',
				confirm: true,
				state: { subcommand: 'create', reference: this.state?.branch },
			}),
		})}${this.renderRow({
			icon: 'gl-switch',
			label: l10n.t('Switch Branch…'),
			href: this._webview.createCommandLink('gitlens.switchToAnotherBranch:'),
		})}`;
	}

	private renderRow(row: {
		icon: string;
		label: string;
		detail?: string;
		href?: string;
		onClick?: () => void;
		primary?: boolean;
	}) {
		const content = html`<code-icon class="row__icon" icon=${row.icon} aria-hidden="true"></code-icon
			><span class="row__text"
				><span class="row__label">${row.label}</span>${
					row.detail != null ? html`<span class="row__detail">${row.detail}</span>` : nothing
				}</span
			>`;
		const classes = `row${row.primary ? ' row--primary' : ''}`;

		if (row.href != null) {
			return html`<a class=${classes} href=${row.href} data-menu-item>${content}</a>`;
		}

		return html`<button type="button" class=${classes} data-menu-item @click=${row.onClick}>${content}</button>`;
	}

	private renderJumps() {
		const input = this.input;
		const branchState = input?.branchState;
		const legs: {
			resolve: () => string | undefined;
			label: string;
			tooltip: string;
			icon: string;
			key?: string;
		}[] = [];

		const upstream = branchState?.upstream;
		const upstreamSha = branchState?.upstreamSha;
		if (upstream != null && upstreamSha != null) {
			legs.push({
				resolve: () => upstreamSha,
				label: l10n.t('Upstream'),
				tooltip: l10n.t('Jump to Upstream ({upstream})', { upstream: upstream }),
				icon: providerIconName(branchState?.provider?.icon),
				key: 'u',
			});
		}

		const behind = branchState?.behind ?? 0;
		if (behind > 0) {
			legs.push({
				resolve: () => resolveOldestRowSha(this.state?.rows, isUnpulledRow, behind),
				label: l10n.t('Oldest Incoming'),
				tooltip: l10n.t('Jump to Oldest Incoming Commit'),
				icon: 'arrow-down',
			});
		}

		const ahead = branchState?.ahead ?? 0;
		if (ahead > 0) {
			legs.push({
				resolve: () => resolveOldestRowSha(this.state?.rows, isUnpublishedRow, ahead),
				label: l10n.t('Oldest Outgoing'),
				tooltip: l10n.t('Jump to Oldest Outgoing Commit'),
				icon: 'arrow-up',
			});
		}

		const headSha = input?.branch?.sha;
		if (headSha != null) {
			legs.push({
				resolve: () => headSha,
				label: 'HEAD',
				tooltip: this.branchName
					? l10n.t('Jump to HEAD ({branch})', { branch: this.branchName })
					: l10n.t('Jump to HEAD'),
				icon: 'vm-active',
				key: 'h',
			});
		}

		if (legs.length === 0) return nothing;

		return html`<div class="menu__section">
			<h3 class="menu__heading">${l10n.t('Jump to')}</h3>
			<div class="jumps">
				${legs.map(
					leg =>
						html`<gl-tooltip placement="bottom"
							><button
								class="jump"
								type="button"
								data-menu-item
								aria-label=${leg.tooltip}
								@click=${() => this.onJumpClick(leg.resolve)}
							>
								<code-icon icon=${leg.icon} aria-hidden="true"></code-icon>${leg.label}${
									leg.key != null
										? html`<kbd class="jump__key" aria-hidden="true">${leg.key}</kbd>`
										: nothing
								}</button
							><span slot="content">${leg.tooltip}</span></gl-tooltip
						>`,
				)}
			</div>
		</div>`;
	}

	private renderFooter() {
		const mode = this.state?.config?.autoFetchMode ?? 'off';
		const hint = getAutoFetchIntervalHint(mode, this.state?.config?.autoFetchIntervalSeconds ?? 180);
		const ids = mode === 'vscode' ? '@id:git.autofetch @id:git.autofetchPeriod' : '@id:git.autofetchPeriod';
		// KEEP: no gl-tooltip on the cog; its body would cover the menu the user is reading
		const cog = html`<gl-button
			appearance="toolbar"
			density="compact"
			href=${`command:workbench.action.openSettings?${encodeURIComponent(`"${ids}"`)}`}
			aria-label=${l10n.t('Open Git Auto-fetch Settings')}
			data-menu-item
		>
			<code-icon icon="gear"></code-icon>
		</gl-button>`;

		return html`<div class="menu__footer">
			<div class="footer__row">
				${
					mode === 'vscode'
						? html`<span class="footer__label"
								><code-icon icon="check" aria-hidden="true"></code-icon>${l10n.t(
									'Auto-fetch handled by VS Code Git',
								)}</span
							>`
						: html`<gl-checkbox
								value="autoFetchEnabled"
								?checked=${mode === 'gitlens'}
								data-menu-item
								@gl-change-value=${this.onAutoFetchToggle}
								>${l10n.t('Auto-fetch')}</gl-checkbox
							>`
				}
				${cog}
			</div>
			<div class="footer__hint">${hint}</div>
		</div>`;
	}
}
