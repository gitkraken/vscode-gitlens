import * as l10n from '@vscode/l10n';
import type { PropertyValues } from 'lit';
import { html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { GlElement } from '@gitlens/components/components/element.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import type { GitBranchStatus } from '@gitlens/git/models/branch.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import type { OverlayEntry } from '@gitlens/utils/keys/keybinding.js';
import { formatPlural, getPluralLocale } from '@gitlens/utils/plural.js';
import type {
	ConnectRemoteProviderCommandArgs,
	RemoteNoWebInterfaceCommandArgs,
	SetUpRemoteProviderCommandArgs,
} from '../../../../commands/remoteProviders.js';
import type { RepositoryShape } from '../../../../git/models/repositoryShape.js';
import { createCommandLink } from '../../../../system/commands.js';
import { providerIconName } from '../git-utils.js';
import { getBranchStatusMessage } from './branch-icon.js';
import { locationCapsuleStyles } from './location-capsule.css.js';
import type { ProviderMarkAction } from './locationCapsule.utils.js';
import {
	fitBranchName,
	getChangesTotal,
	getProviderMarkAction,
	isMenuKey,
	shouldFoldRepoName,
} from './locationCapsule.utils.js';
import './button.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/commitStats.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';

export interface LocationCapsuleBranch {
	name: string;
	upstream?: string;
	status?: GitBranchStatus;
	worktree?: boolean;
	hasChanges?: boolean;
}

export interface LocationCapsuleChanges {
	added: number;
	modified: number;
	deleted: number;
	renamed?: number;
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-location-capsule': GlLocationCapsule;
	}

	interface GlobalEventHandlersEventMap {
		'gl-capsule-open-on-remote': CustomEvent<void>;
		'gl-capsule-switch-repository': CustomEvent<void>;
		'gl-capsule-toggle-focus': CustomEvent<void>;
		'gl-capsule-focus-branch': CustomEvent<void>;
		'gl-capsule-unscope': CustomEvent<void>;
		'gl-capsule-changes': CustomEvent<void>;
	}
}

/**
 * @tag gl-location-capsule
 *
 * @slot pull-request - The current branch's pull request pill, shown after the branch
 * @slot branch-menu - The branch card's action rows (`menu-item` elements with `role="menuitem"`), shown under its status header
 * @slot unscope-tooltip - Rich content for the unscope glyph's tooltip, shown while `scoped`
 *
 * @fires gl-capsule-open-on-remote - The single repository's provider mark, or the repo popover's link, opened the repository on its provider
 * @fires gl-capsule-switch-repository - The repository's provider mark and name (with multiple repositories), or the repo popover's Switch Repository row, was activated
 * @fires gl-capsule-toggle-focus - The branch node or name was activated without Alt
 * @fires gl-capsule-focus-branch - The branch node or name was activated with Alt (Alt+click, Alt+Enter)
 * @fires gl-capsule-unscope - The unscope glyph was activated
 * @fires gl-capsule-changes - The changes mark was activated
 */
@customElement('gl-location-capsule')
export class GlLocationCapsule extends GlElement {
	static override styles = [locationCapsuleStyles];

	@property({ attribute: false })
	repository?: RepositoryShape;

	@property({ type: Boolean, reflect: true, attribute: 'multi-repo' })
	multiRepo = false;

	@property({ type: Boolean, attribute: 'no-remote' })
	noRemote = false;

	@property({ attribute: false })
	unrecognizedRemote?: { readonly name: string; readonly domain: string };

	@property({ attribute: false })
	branch?: LocationCapsuleBranch;

	@property({ type: Boolean, reflect: true })
	focused = false;

	@property({ type: Boolean, reflect: true })
	scoped = false;

	@property({ attribute: false })
	scopedName?: string;

	@property({ attribute: false })
	changes?: LocationCapsuleChanges;

	@property({ type: Boolean, reflect: true, attribute: 'repo-folded' })
	repoFolded = false;

	@property({ type: Boolean, reflect: true, attribute: 'changes-total' })
	changesTotal = false;

	@property({ type: Number, attribute: 'name-max-width' })
	nameMaxWidth?: number;

	@property({ type: Number, attribute: 'repo-max-width' })
	repoMaxWidth?: number;

	@property({ attribute: false })
	pushOverlay?: (entry: OverlayEntry) => Disposable;

	@state() private _fittedName?: string;
	@state() private _repoOpen = false;
	@state() private _repoPinned = false;
	@property({ type: Boolean, attribute: 'keyboard-hints', reflect: true })
	private _keyboardHints = false;

	@query('.repo-popover')
	private readonly _repoPopover?: GlPopover;

	@query('.repo-card')
	private readonly _repoCard?: HTMLElement;

	@query('.provider')
	private readonly _providerEl?: HTMLElement;

	@query('.branch')
	private readonly _branchEl?: HTMLElement;

	@query('.branch-popover')
	private readonly _branchPopover?: GlPopover;

	@query('.branch-card')
	private readonly _branchCard?: HTMLElement;

	@query('slot[name="branch-menu"]')
	private readonly _branchMenuSlot?: HTMLSlotElement;

	@query('.branch__name')
	private readonly _nameEl?: HTMLElement;

	@query('.measure--branch')
	private readonly _branchMeasureEl?: HTMLElement;

	@query('.measure--repo')
	private readonly _repoMeasureEl?: HTMLElement;

	private readonly _nameObserver = new ResizeObserver(() => this.fitName());
	private _observedNameEl?: HTMLElement;
	private readonly _openPopovers = new Set<Element>();
	private _repoOverlay?: Disposable;
	private _branchCardOverlay?: Disposable;

	override connectedCallback(): void {
		super.connectedCallback?.();
		this.addEventListener('gl-popover-show', this.onAnyPopoverShow);
		this.addEventListener('gl-popover-hide', this.onAnyPopoverHide);
	}

	override disconnectedCallback(): void {
		this.removeEventListener('gl-popover-show', this.onAnyPopoverShow);
		this.removeEventListener('gl-popover-hide', this.onAnyPopoverHide);
		this._nameObserver.disconnect();
		this._observedNameEl = undefined;
		this._openPopovers.clear();
		this.toggleAttribute('popover-open', false);
		this._repoOverlay?.dispose();
		this._repoOverlay = undefined;
		this._branchCardOverlay?.dispose();
		this._branchCardOverlay = undefined;
		super.disconnectedCallback?.();
	}

	override willUpdate(changedProperties: PropertyValues<this>): void {
		super.willUpdate(changedProperties);

		// KEEP: set through CSSOM; the webview CSP blocks the style attribute a first styleMap render writes
		if (changedProperties.has('nameMaxWidth')) {
			this.setMaxWidthProperty('--gl-capsule-name-max-width', this.nameMaxWidth);
		}
		if (changedProperties.has('repoMaxWidth')) {
			this.setMaxWidthProperty('--gl-capsule-repo-max-width', this.repoMaxWidth);
		}
		if (changedProperties.has('repository') && this.repository == null) {
			this._repoOpen = false;
			this._repoPinned = false;
		}
	}

	override updated(changedProperties: PropertyValues<this>): void {
		super.updated(changedProperties);

		this.observeName();
		if (
			changedProperties.has('nameMaxWidth') ||
			(changedProperties.has('branch') && changedProperties.get('branch')?.name !== this.branch?.name)
		) {
			this.fitName();
		}

		this.toggleAttribute('branch-compact', this.isBranchCompact);
		this.releaseRemovedPopovers();
	}

	shouldFoldRepo(availableWidth: number): boolean {
		const name = this.repository?.name;
		const measure = this._repoMeasureEl;
		if (!this.multiRepo || !name || measure == null) return false;

		const fold = shouldFoldRepoName(name, candidate => this.measure(measure, candidate) <= availableWidth);
		measure.textContent = '';
		return fold;
	}

	measureNameWidths(): { repo: number; branch: number } {
		const repoName = this.multiRepo ? this.repository?.name : undefined;
		const branchName = this.branch?.name;
		const repoMeasure = this._repoMeasureEl;
		const branchMeasure = this._branchMeasureEl;
		if (repoMeasure != null) {
			repoMeasure.textContent = repoName ?? '';
		}
		if (branchMeasure != null) {
			branchMeasure.textContent = branchName ?? '';
		}

		const widths = {
			repo: repoName && repoMeasure != null ? repoMeasure.getBoundingClientRect().width : 0,
			branch: branchName && branchMeasure != null ? branchMeasure.getBoundingClientRect().width : 0,
		};

		if (repoMeasure != null) {
			repoMeasure.textContent = '';
		}
		if (branchMeasure != null) {
			branchMeasure.textContent = '';
		}
		return widths;
	}

	get layoutKey(): string {
		const changes = this.changes;
		return [
			this.multiRepo ? (this.repository?.name ?? '') : '',
			this.branch?.name ?? '',
			changes != null ? `${changes.added}.${changes.modified}.${changes.deleted}.${changes.renamed ?? 0}` : '',
		].join('|');
	}

	private get isBranchCompact(): boolean {
		return this.branch != null && this.nameMaxWidth != null && this._fittedName === '';
	}

	private get isRepoFolded(): boolean {
		return this.repoFolded && this.multiRepo;
	}

	private setMaxWidthProperty(name: string, width: number | undefined): void {
		if (width == null) {
			this.style.removeProperty(name);
		} else {
			this.style.setProperty(name, `${width}px`);
		}
	}

	private measure(el: HTMLElement, text: string): number {
		el.textContent = text;
		return el.getBoundingClientRect().width;
	}

	private observeName(): void {
		const el = this._nameEl;
		if (el === this._observedNameEl) return;

		if (this._observedNameEl != null) {
			this._nameObserver.unobserve(this._observedNameEl);
		}
		this._observedNameEl = el;
		if (el != null) {
			this._nameObserver.observe(el);
		}
	}

	private fitName(): void {
		const name = this.branch?.name;
		const measure = this._branchMeasureEl;
		if (!name || measure == null) {
			this._fittedName = undefined;
			return;
		}

		let room = this._nameEl?.getBoundingClientRect().width;
		if (this.nameMaxWidth != null) {
			room = room != null ? Math.min(room, this.nameMaxWidth) : this.nameMaxWidth;
		}
		if (room == null) return;

		const available = room;
		this._fittedName = fitBranchName(name, candidate => this.measure(measure, candidate) <= available);
		measure.textContent = '';
	}

	private readonly onAnyPopoverShow = (e: Event): void => {
		const popover = e.composedPath()[0];
		if (!(popover instanceof Element)) return;

		this._openPopovers.add(popover);
		this.toggleAttribute('popover-open', true);
	};

	private readonly onAnyPopoverHide = (e: Event): void => {
		const popover = e.composedPath()[0];
		if (popover instanceof Element) {
			this._openPopovers.delete(popover);
		}
		this.toggleAttribute('popover-open', this._openPopovers.size > 0);
	};

	private readonly releaseRemovedPopovers = (): void => {
		for (const popover of this._openPopovers) {
			if (!popover.isConnected) {
				this._openPopovers.delete(popover);
			}
		}
		this.toggleAttribute('popover-open', this._openPopovers.size > 0);

		if (!this._repoPopover?.open) {
			this._repoOverlay?.dispose();
			this._repoOverlay = undefined;
		}
		if (!this._branchPopover?.open) {
			this._branchCardOverlay?.dispose();
			this._branchCardOverlay = undefined;
		}
	};

	private closePopover(popover: GlPopover | undefined): boolean {
		if (!popover?.open) return false;

		void popover.hide();
		return true;
	}

	private readonly onRepoPopoverShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._repoOpen = true;
		this._repoOverlay ??= this.pushOverlay?.({
			id: 'location-capsule-repo',
			onClose: () => this.closePopover(this._repoPopover),
		});
	};

	private readonly onRepoPopoverHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._repoOpen = false;
		this._repoPinned = false;
		this._repoOverlay?.dispose();
		this._repoOverlay = undefined;
		if (!this._repoCard?.matches(':focus-within')) return;

		const popover = e.currentTarget as GlPopover;
		const trigger = popover.trigger;
		// KEEP: focus with the focus-visible trigger off, or the returned focus reopens the card as a preview
		popover.trigger = 'hover';
		this._providerEl?.focus();
		popover.trigger = trigger;
	};

	private readonly onBranchCardShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._branchCardOverlay ??= this.pushOverlay?.({
			id: 'location-capsule-branch-card',
			onClose: () => this.closePopover(this._branchPopover),
		});
	};

	private readonly onBranchCardHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._branchCardOverlay?.dispose();
		this._branchCardOverlay = undefined;
		if (!this._branchCard?.matches(':focus-within')) return;

		const popover = e.currentTarget as GlPopover;
		const trigger = popover.trigger;
		// KEEP: focus with the focus-visible trigger off, or the returned focus reopens the card as a preview
		popover.trigger = 'hover';
		this._branchEl?.focus();
		popover.trigger = trigger;
	};

	private focusRepoCard(): void {
		const card = this._repoCard;
		(card?.querySelector<HTMLElement>('gl-button, button') ?? card?.querySelector<HTMLElement>('a[href]'))?.focus();
	}

	private readonly onProviderClick = (): void => {
		if (
			getProviderMarkAction(this.repository?.provider, this.isRepoFolded, this.unrecognizedRemote != null) ===
			'openProvider'
		) {
			this.emit('gl-capsule-open-on-remote');
			return;
		}

		requestAnimationFrame(() => {
			const open = this._repoPopover?.open ?? false;
			this._repoPinned = open;
			if (open) {
				this.focusRepoCard();
			}
		});
	};

	private readonly onProviderKeydown = async (e: KeyboardEvent): Promise<void> => {
		if (e.key !== 'ArrowDown') return;

		e.preventDefault();
		this._repoPinned = true;
		// KEEP: let the pinned trigger (which adds click) render before opening, so an outside click closes it
		await this.updateComplete;
		await this._repoPopover?.show('click');
		requestAnimationFrame(() => this.focusRepoCard());
	};

	private readonly onRepoClick = (e: MouseEvent): void => {
		if (e.detail > 0) {
			this.closePopover(this._repoPopover);
		}
		this.emit('gl-capsule-switch-repository');
	};

	private readonly onRepoKeydown = (e: KeyboardEvent): void => {
		const arrowDown = e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
		if (!arrowDown && !isMenuKey(e)) return;

		e.preventDefault();
		if (e.repeat) return;

		this._keyboardHints = true;
		void this._repoPopover
			?.show('click')
			.then(() =>
				requestAnimationFrame(() =>
					this._repoCard?.querySelector<HTMLElement>('a[href], gl-button, button')?.focus(),
				),
			);
	};

	private readonly onRepoCardClick = (e: MouseEvent): void => {
		const activated = e
			.composedPath()
			.some(
				target => target instanceof HTMLElement && (target.hasAttribute('href') || target.tagName === 'BUTTON'),
			);
		if (!activated) return;

		// KEEP: hide only after this click finishes dispatching, and never stop its propagation: command links need it
		setTimeout(() => void this._repoPopover?.hide(), 0);
	};

	private readonly onOpenOnRemoteClick = (): void => {
		this.emit('gl-capsule-open-on-remote');
	};

	private readonly onSwitchRepositoryClick = (): void => {
		this.emit('gl-capsule-switch-repository');
	};

	private readonly onBranchClick = (e: MouseEvent): void => {
		if (e.detail > 0) {
			this.closePopover(this._branchPopover);
		}
		if (e.altKey) {
			this.emit('gl-capsule-focus-branch');
			return;
		}
		if (this.branch?.status === 'detached') return;

		this.emit('gl-capsule-toggle-focus');
	};

	private readonly onBranchKeydown = (e: KeyboardEvent): void => {
		if (e.key === 'Enter' && e.altKey) {
			e.preventDefault();
			this.emit('gl-capsule-focus-branch');
			return;
		}

		const arrowDown = e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
		if (!arrowDown && !isMenuKey(e)) return;

		e.preventDefault();
		if (e.repeat) return;

		this._keyboardHints = true;
		void this._branchPopover
			?.show('click')
			.then(() => requestAnimationFrame(() => this.getMenuItems()[0]?.focus()));
	};

	private readonly onCardKeyup = (e: KeyboardEvent): void => {
		// SEE: Chromium WebViewImpl::HandleKeyEvent raises the Windows menu-key contextmenu on key-up unless handled
		if (isMenuKey(e)) {
			e.preventDefault();
		}
	};

	private readonly onCardAnchorFocus = (e: FocusEvent): void => {
		this._keyboardHints = (e.currentTarget as HTMLElement).matches(':focus-visible');
	};

	private readonly onCardAnchorPointerEnter = (): void => {
		this._keyboardHints = false;
	};

	private getMenuItems(): HTMLElement[] {
		return (this._branchMenuSlot?.assignedElements({ flatten: true }) ?? []).filter(
			(el): el is HTMLElement =>
				el instanceof HTMLElement && el.getAttribute('role') === 'menuitem' && !el.hasAttribute('disabled'),
		);
	}

	private readonly onBranchCardKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;

		const items = this.getMenuItems();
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

	private readonly onBranchCardClick = (e: MouseEvent): void => {
		const activated = e
			.composedPath()
			.some(target => target instanceof HTMLElement && target.getAttribute('role') === 'menuitem');
		if (!activated) return;

		// KEEP: hide only after this click finishes dispatching, so the item's own handler runs first
		setTimeout(() => void this._branchPopover?.hide(), 0);
	};

	private readonly onUnscopeClick = (e: MouseEvent): void => {
		if (this.shadowRoot?.activeElement === e.currentTarget) {
			this._branchEl?.focus();
		}
		this.emit('gl-capsule-unscope');
	};

	private readonly onChangesClick = (): void => {
		this.emit('gl-capsule-changes');
	};

	override render(): unknown {
		return html`<div class="capsule" part="base">
			${this.renderProvider()}${this.renderBranch()}
			<span class="measure measure--branch" aria-hidden="true"></span>
			<span class="measure measure--repo" aria-hidden="true"></span>
		</div>`;
	}

	private renderProvider() {
		const repo = this.repository;
		if (repo == null) {
			return html`<span class="provider provider--static" aria-hidden="true"
				><code-icon icon="gl-repository"></code-icon
			></span>`;
		}

		const provider = repo.provider;
		const needsSetup = this.unrecognizedRemote != null;
		const multiRepo = this.multiRepo;
		const folded = this.isRepoFolded;
		const action = multiRepo ? 'openPopover' : getProviderMarkAction(provider, folded, needsSetup);
		const connected = provider?.integration?.connected;
		const badge = needsSetup
			? 'warning'
			: connected === true
				? 'connected'
				: connected === false
					? 'disconnected'
					: undefined;

		const glyph = html`<span class="provider__glyph">
			<code-icon
				class="provider__icon${badge != null ? ` provider__icon--${badge}` : ''}"
				icon=${provider != null && !needsSetup ? providerIconName(provider.icon) : 'gl-repository'}
			></code-icon>
			${
				badge === 'warning'
					? html`<span class="provider__warn"></span>`
					: badge === 'connected'
						? html`<span class="provider__dot"></span>`
						: badge === 'disconnected'
							? html`<span class="provider__badge"><code-icon icon="plug" size="9"></code-icon></span>`
							: nothing
			}
		</span>`;

		const providerUrl = action === 'openProvider' ? provider?.url : undefined;
		const label = this.getProviderLabel(repo, action);
		const className = `provider${this._repoPinned ? ' is-pressed' : ''}`;

		return html`<gl-popover
			class="repo-popover"
			placement="bottom-start"
			trigger=${multiRepo ? 'hover focus-visible' : providerUrl != null && !this._repoPinned ? 'hover' : 'hover click'}
			interactive
			label=${l10n.t('Repository')}
			?arrow=${false}
			.distance=${2}
			@gl-popover-show=${this.onRepoPopoverShow}
			@gl-popover-hide=${this.onRepoPopoverHide}
			@keyup=${multiRepo ? this.onCardKeyup : nothing}
		>
			${
				multiRepo
					? html`<button
							slot="anchor"
							type="button"
							class="provider ${folded ? 'provider--folded' : 'provider--named'}"
							aria-label=${label}
							aria-description=${this.getRepoDescription()}
							@click=${this.onRepoClick}
							@keydown=${this.onRepoKeydown}
							@focus=${this.onCardAnchorFocus}
							@pointerenter=${this.onCardAnchorPointerEnter}
						>
							${glyph}${
								folded
									? html`<code-icon
											class="provider__chevron"
											icon="chevron-down"
											size="12"
										></code-icon>`
									: html`<span class="repo__name" dir="auto">${repo.name}</span>`
							}
						</button>`
					: providerUrl != null
						? html`<a
								slot="anchor"
								class=${className}
								href=${providerUrl}
								aria-label=${label}
								@click=${this.onProviderClick}
								@keydown=${this.onProviderKeydown}
								>${glyph}</a
							>`
						: html`<button
								slot="anchor"
								type="button"
								class=${className}
								aria-label=${label}
								aria-haspopup="dialog"
								aria-expanded=${this._repoOpen ? 'true' : 'false'}
								@click=${this.onProviderClick}
								@keydown=${this.onProviderKeydown}
							>
								${glyph}
							</button>`
			}
			${this.renderRepoCard(repo)}
		</gl-popover>`;
	}

	private getRepoDescription(): string {
		return l10n.t({
			message: '{description} {hint}',
			args: {
				description: l10n.t('Switch to Another Repository...'),
				hint: l10n.t('{key} · Repository details', { key: '↓' }),
			},
			comment: [
				'Accessible description of the Commit Graph header’s repository button. “description” says a click switches to another repository and ends with an ellipsis, so no period follows it, and “hint” names the key that opens the repository’s details, e.g. “↓ · Repository details”.',
			],
		});
	}

	private getProviderLabel(repo: RepositoryShape, action: ProviderMarkAction): string {
		const remote = this.unrecognizedRemote;
		if (remote != null) {
			return this.multiRepo
				? l10n.t("{0}. {1} on {2} isn't set up.", repo.name, remote.name, remote.domain)
				: l10n.t("{0}. {1} on {2} isn't set up. Show remote setup", repo.name, remote.name, remote.domain);
		}

		const provider = repo.provider;
		if (provider == null) return this.noRemote ? l10n.t('{0}. No remote.', repo.name) : repo.name;

		const connected = provider.integration?.connected;
		if (action === 'openProvider') {
			return connected
				? l10n.t('Open {0} on {1}. Connected.', repo.name, provider.name)
				: l10n.t('Open {0} on {1}', repo.name, provider.name);
		}

		if (connected === true) return l10n.t('{0} on {1}. Connected.', repo.name, provider.name);
		if (connected === false) return l10n.t('{0} on {1}. Not connected.', repo.name, provider.name);
		return l10n.t('{0} on {1}', repo.name, provider.name);
	}

	private renderRepoCard(repo: RepositoryShape) {
		const provider = repo.provider;
		const switchFirst = this.isRepoFolded;
		const switchRepository = html`<button type="button" class="card-row" @click=${this.onSwitchRepositoryClick}>
			<code-icon icon="gl-switch"></code-icon>${l10n.t('Switch Repository...')}
			<span class="card-row__hint card-row__hint--pointer" aria-hidden="true"
				>${l10n.t({ message: 'Click', comment: ['Shortcut hint: a mouse click'] })}</span
			>
			<span class="card-row__hint card-row__hint--keyboard" aria-hidden="true"
				>${l10n.t({ message: 'Enter', comment: ['The Enter key'] })}</span
			>
		</button>`;

		return html`<div slot="content" class="repo-card" @click=${this.onRepoCardClick}>
			${
				switchFirst
					? html`${switchRepository}
							<hr />`
					: nothing
			}
			<div class="repo-card__title">
				<code-icon icon="gl-repository"></code-icon>
				<div>
					<strong dir="auto">${repo.name}</strong>
					${
						provider?.displayPath && this.unrecognizedRemote == null
							? html`<small class="card-muted" dir="auto">${provider.displayPath}</small>`
							: nothing
					}
				</div>
			</div>
			${
				provider == null
					? this.noRemote && this.unrecognizedRemote == null
						? html`<p class="repo-card__none card-muted">${l10n.t('No remote')}</p>`
						: nothing
					: provider.url != null
						? html`<a class="repo-card__link" href=${provider.url} @click=${this.onOpenOnRemoteClick}
								><span class="repo-card__link-label">${l10n.t('Open on {0}', provider.name)}</span
								><code-icon icon="link-external"></code-icon
							></a>`
						: nothing
			}
			${this.renderRepoSetup(repo)} ${provider != null ? this.renderRepoConnection(repo, provider) : nothing}
			${
				this.multiRepo && !switchFirst
					? html`<hr />
							${switchRepository}`
					: nothing
			}
		</div>`;
	}

	private renderRepoSetup(repo: RepositoryShape) {
		const remote = this.unrecognizedRemote;
		if (remote == null) return nothing;

		const explanation = l10n.t(
			"GitLens doesn't recognize this host, so commit and file links, avatars, and pull requests for {0} are off.",
			remote.name,
		);

		return html`<hr />
			<div class="repo-card__status">
				<code-icon class="repo-card__warning" icon="warning"></code-icon>
				<div>
					<p>${l10n.t('{0} · {1} · Not set up', remote.name, remote.domain)}</p>
					<small class="card-muted">${explanation}</small>
					<div class="repo-card__setup">
						<gl-button
							aria-description=${explanation}
							href=${createCommandLink<SetUpRemoteProviderCommandArgs>('gitlens.setUpRemoteProvider', {
								repoPath: repo.path,
								remote: remote.name,
								source: { source: 'graph', detail: 'header' },
							})}
							>${l10n.t('Set Up Remote...')}</gl-button
						>
						<gl-button
							appearance="secondary"
							tooltip=${l10n.t('Stop asking about {0} in every repository', remote.domain)}
							href=${createCommandLink<RemoteNoWebInterfaceCommandArgs>(
								'gitlens.setRemoteNoWebInterface',
								{
									repoPath: repo.path,
									remote: remote.name,
									source: { source: 'graph', detail: 'header' },
								},
							)}
							>${l10n.t('No Web Interface')}</gl-button
						>
					</div>
				</div>
			</div>`;
	}

	private renderRepoConnection(repo: RepositoryShape, provider: NonNullable<RepositoryShape['provider']>) {
		const connected = provider.integration?.connected;
		if (connected === true) {
			return html`<hr />
				<div class="repo-card__status">
					<code-icon icon="check"></code-icon>
					<span>${l10n.t('Connected to {provider}', { provider: provider.name })}</span>
				</div>`;
		}
		if (connected !== false) return nothing;

		return html`<hr />
			<div class="repo-card__status">
				<code-icon icon="plug"></code-icon>
				<div>
					<p>${l10n.t('Not connected to {0}', provider.name)}</p>
					<gl-button
						class="repo-card__connect"
						appearance=${this.unrecognizedRemote != null ? 'secondary' : nothing}
						href=${createCommandLink<ConnectRemoteProviderCommandArgs>('gitlens.connectRemoteProvider', {
							repoPath: repo.path,
							remote: provider.bestRemoteName,
						})}
						>${l10n.t('Connect to {provider}', { provider: provider.name })}</gl-button
					>
					<small class="card-muted"
						>${l10n.t('View pull requests and issues in the Commit Graph, Launchpad, autolinks, and more')}</small
					>
				</div>
			</div>`;
	}

	private getStatusSentence(branch: LocationCapsuleBranch): string | undefined {
		if (branch.status == null) return undefined;

		return getBranchStatusMessage(branch.status, true, Boolean(branch.upstream))
			.replaceAll('{branch}', () => branch.name)
			.replaceAll('{upstream}', () => branch.upstream ?? '');
	}

	private getScopeSentence(): string | undefined {
		if (!this.scoped || !this.scopedName) return undefined;

		return l10n.t('Scoped to worktree {0}', this.scopedName);
	}

	private getBranchDescription(status: string | undefined, scope: string | undefined, actionsHint: string): string {
		const description =
			status != null && scope != null
				? l10n.t({
						message: '{status}. {scope}',
						args: { status: status, scope: scope },
						comment: [
							'Accessible description of the Commit Graph header’s branch button. “status” and “scope” are complete sentences: the branch’s status, and the worktree the graph is scoped to.',
						],
					})
				: (status ?? scope);
		if (description == null) return actionsHint;

		return l10n.t({
			message: '{description}. {hint}',
			args: { description: description, hint: actionsHint },
			comment: [
				'Accessible description of the Commit Graph header’s branch button. “description” is the branch’s status and scope sentences, and “hint” names the key that opens the branch’s actions, e.g. “↓ · Branch actions”.',
			],
		});
	}

	private renderBranch() {
		const branch = this.branch;
		if (branch == null) return nothing;

		const detached = branch.status === 'detached';
		const status = this.getStatusSentence(branch);
		const scope = this.getScopeSentence();
		const actionsHint = l10n.t('{key} · Branch actions', { key: '↓' });
		const menuDescribedBy = [status != null ? 'branch-menu-status' : '', scope != null ? 'branch-menu-scope' : '']
			.filter(Boolean)
			.join(' ');

		return html`<gl-popover
				class="branch-popover"
				appearance="menu"
				placement="bottom-start"
				trigger="hover focus-visible"
				interactive
				label=${l10n.t('Branch Actions')}
				?arrow=${false}
				.distance=${2}
				@gl-popover-show=${this.onBranchCardShow}
				@gl-popover-hide=${this.onBranchCardHide}
				@keyup=${this.onCardKeyup}
			>
				<button
					slot="anchor"
					type="button"
					class="branch${this.focused ? ' branch--focused' : ''}"
					aria-label=${detached ? branch.name : l10n.t('Focus on {0}', branch.name)}
					aria-pressed=${detached ? nothing : this.focused ? 'true' : 'false'}
					aria-description=${this.getBranchDescription(status, scope, actionsHint)}
					@click=${this.onBranchClick}
					@keydown=${this.onBranchKeydown}
					@focus=${this.onCardAnchorFocus}
					@pointerenter=${this.onCardAnchorPointerEnter}
				>
					${this.renderBranchNode(branch, 'branch__node')}
					${
						this.isBranchCompact
							? nothing
							: html`<span class="branch__name" dir="auto"
									><span class="branch__sizer" aria-hidden="true">${branch.name}</span
									><span class="branch__text">${this._fittedName ?? branch.name}</span></span
								>`
					}
				</button>
				<div
					slot="content"
					class="branch-card"
					@keydown=${this.onBranchCardKeydown}
					@click=${this.onBranchCardClick}
				>
					${this.renderBranchHeader(branch, status, scope)}
					<hr />
					<div
						class="branch-card__menu"
						role="menu"
						aria-labelledby="branch-menu-name"
						aria-describedby=${menuDescribedBy || nothing}
					>
						<slot name="branch-menu"></slot>
					</div>
				</div>
			</gl-popover>
			<slot name="pull-request" @slotchange=${this.releaseRemovedPopovers}></slot>
			${this.scoped ? this.renderUnscope() : nothing}${this.renderChanges()}`;
	}

	private renderBranchNode(branch: LocationCapsuleBranch, className: string) {
		return html`<gl-branch-icon
			class=${className}
			no-tooltip
			.branch=${branch.name}
			.status=${branch.status}
			.upstream=${branch.upstream}
			.hasChanges=${branch.hasChanges ?? false}
			.worktree=${branch.worktree ?? false}
		></gl-branch-icon>`;
	}

	private renderBranchHeader(branch: LocationCapsuleBranch, status: string | undefined, scope: string | undefined) {
		return html`<div class="branch-card__header">
			${this.renderBranchNode(branch, 'branch-card__node')}
			<div class="branch-card__text">
				<strong id="branch-menu-name" dir="auto">${branch.name}</strong>
				${status != null ? html`<small class="card-muted" id="branch-menu-status">${status}</small>` : nothing}
				${scope != null ? html`<small class="card-muted" id="branch-menu-scope">${scope}</small>` : nothing}
				${
					branch.hasChanges
						? html`<small class="card-muted">${l10n.t('Has working (uncommitted) changes')}</small>`
						: nothing
				}
			</div>
		</div>`;
	}

	private renderUnscope() {
		return html`<gl-tooltip placement="bottom">
			<button
				type="button"
				class="unscope"
				aria-label=${
					this.scopedName
						? l10n.t('Unscope Worktree {name}', { name: this.scopedName })
						: l10n.t('Unscope Worktree')
				}
				@click=${this.onUnscopeClick}
			>
				<code-icon icon="gl-unscope"></code-icon>
			</button>
			<slot name="unscope-tooltip" slot="content">${l10n.t('Unscope Worktree')}</slot>
		</gl-tooltip>`;
	}

	private renderChanges() {
		const changes = this.changes;
		const total = getChangesTotal(changes);
		if (changes == null || total === 0) return nothing;

		const modified = changes.modified + (changes.renamed ?? 0);
		const parts = this.getChangesParts(changes.added, modified, changes.deleted);
		const byType = !this.changesTotal;

		return html`<gl-tooltip placement="bottom">
			<button
				type="button"
				class="changes"
				aria-label=${l10n.t('Jump to WIP')}
				aria-description=${
					parts.length
						? new Intl.ListFormat(getPluralLocale() || undefined, { style: 'short', type: 'unit' }).format(
								parts,
							)
						: nothing
				}
				@click=${this.onChangesClick}
			>
				${
					byType
						? html`<commit-stats
								symbol="icons"
								no-tooltip
								.added=${changes.added || undefined}
								.modified=${modified || undefined}
								.removed=${changes.deleted || undefined}
							></commit-stats>`
						: html`<commit-stats symbol="icons" no-tooltip .modified=${total}></commit-stats>`
				}
			</button>
			<div slot="content">
				${l10n.t('Jump to WIP')}
				<hr />
				${l10n.t('Working Changes')} ${parts.map(part => html`<br />${part}`)}
			</div>
		</gl-tooltip>`;
	}

	private getChangesParts(added: number, modified: number, deleted: number): string[] {
		const parts: string[] = [];
		if (added) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file added} other{{count} files added}}'), {
					count: added,
				}),
			);
		}
		if (modified) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file modified} other{{count} files modified}}'), {
					count: modified,
				}),
			);
		}
		if (deleted) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file deleted} other{{count} files deleted}}'), {
					count: deleted,
				}),
			);
		}
		return parts;
	}
}
