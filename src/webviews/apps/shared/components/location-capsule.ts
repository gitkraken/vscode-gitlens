import * as l10n from '@vscode/l10n';
import type { PropertyValues } from 'lit';
import { html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { getAltKeySymbol } from '@env/platform.js';
import { GlElement } from '@gitlens/components/components/element.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import type { GitBranchStatus } from '@gitlens/git/models/branch.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import type { OverlayEntry } from '@gitlens/utils/keys/keybinding.js';
import { formatPlural, getPluralLocale } from '@gitlens/utils/plural.js';
import type { ConnectRemoteProviderCommandArgs } from '../../../../commands/remoteProviders.js';
import type { RepositoryShape } from '../../../../git/models/repositoryShape.js';
import { createCommandLink } from '../../../../system/commands.js';
import { providerIconName } from '../git-utils.js';
import { getBranchStatusMessage } from './branch-icon.js';
import { locationCapsuleStyles } from './location-capsule.css.js';
import type { ProviderMarkAction } from './locationCapsule.utils.js';
import {
	fitMiddleEllipsis,
	getChangesTotal,
	getProviderMarkAction,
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
 * @slot pull-request - The current branch's pull request pill, shown after the branch menu toggle
 * @slot branch-menu - The branch menu's items (`menu-item` elements with `role="menuitem"`), shown under its status header
 * @slot unscope-tooltip - Rich content for the unscope glyph's tooltip, shown while `scoped`
 *
 * @fires gl-capsule-open-on-remote - The provider mark, or the repo popover's link, opened the repository on its provider
 * @fires gl-capsule-switch-repository - The repo name, or the repo popover's Switch Repository row, was activated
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
	branch?: LocationCapsuleBranch;

	@property({ type: Boolean, reflect: true })
	focused = false;

	@property({ type: Boolean, reflect: true })
	scoped = false;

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
	@state() private _branchMenuOpen = false;
	@state() private _branchMenuPinned = false;
	@state() private _keyboardHints = false;

	@query('.repo-popover')
	private readonly _repoPopover?: GlPopover;

	@query('.repo-card')
	private readonly _repoCard?: HTMLElement;

	@query('.provider')
	private readonly _providerEl?: HTMLElement;

	@query('.branch')
	private readonly _branchEl?: HTMLElement;

	@query('.branch-menu')
	private readonly _branchMenu?: GlPopover;

	@query('.branch-card--menu')
	private readonly _branchMenuCard?: HTMLElement;

	@query('.branch-toggle')
	private readonly _branchToggleEl?: HTMLElement;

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
	private readonly _openPopovers = new Set<EventTarget>();
	private _repoOverlay?: Disposable;
	private _branchMenuOverlay?: Disposable;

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
		this._branchMenuOverlay?.dispose();
		this._branchMenuOverlay = undefined;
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
		this._fittedName = fitMiddleEllipsis(name, candidate => this.measure(measure, candidate) <= available);
		measure.textContent = '';
	}

	private readonly onAnyPopoverShow = (e: Event): void => {
		this._openPopovers.add(e.composedPath()[0]);
		this.toggleAttribute('popover-open', true);
	};

	private readonly onAnyPopoverHide = (e: Event): void => {
		this._openPopovers.delete(e.composedPath()[0]);
		this.toggleAttribute('popover-open', this._openPopovers.size > 0);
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
		if (this._repoCard?.matches(':focus-within')) {
			this._providerEl?.focus();
		}
	};

	private readonly onBranchMenuShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._branchMenuOpen = true;
		this._branchMenuOverlay ??= this.pushOverlay?.({
			id: 'location-capsule-branch-menu',
			onClose: () => this.closePopover(this._branchMenu),
		});
	};

	private readonly onBranchMenuHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._branchMenuOpen = false;
		this._branchMenuPinned = false;
		this._branchMenuOverlay?.dispose();
		this._branchMenuOverlay = undefined;
		if (this._branchMenuCard?.matches(':focus-within')) {
			this._branchToggleEl?.focus();
		}
	};

	private focusRepoCard(): void {
		const card = this._repoCard;
		(card?.querySelector<HTMLElement>('gl-button, button') ?? card?.querySelector<HTMLElement>('a[href]'))?.focus();
	}

	private readonly onProviderClick = (): void => {
		if (getProviderMarkAction(this.repository?.provider, this.isRepoFolded) === 'openProvider') {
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

	private readonly onRepoCardKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'Escape') return;

		e.preventDefault();
		e.stopPropagation();
		void this._repoPopover?.hide();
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
		if (e.altKey) {
			this.emit('gl-capsule-focus-branch');
			return;
		}
		if (this.branch?.status === 'detached') return;

		this.emit('gl-capsule-toggle-focus');
	};

	private readonly onBranchKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'Enter' || !e.altKey) return;

		e.preventDefault();
		this.emit('gl-capsule-focus-branch');
	};

	private readonly onBranchFocus = (e: FocusEvent): void => {
		this._keyboardHints = (e.currentTarget as HTMLElement).matches(':focus-visible');
	};

	private readonly onBranchPointerEnter = (): void => {
		this._keyboardHints = false;
	};

	private getMenuItems(): HTMLElement[] {
		return (this._branchMenuSlot?.assignedElements({ flatten: true }) ?? []).filter(
			(el): el is HTMLElement =>
				el instanceof HTMLElement && el.getAttribute('role') === 'menuitem' && !el.hasAttribute('disabled'),
		);
	}

	private readonly onBranchToggleClick = (e: MouseEvent): void => {
		const keyboard = e.detail === 0;
		requestAnimationFrame(() => {
			const open = this._branchMenu?.open ?? false;
			this._branchMenuPinned = open;
			if (open && keyboard) {
				this.getMenuItems()[0]?.focus();
			}
		});
	};

	private readonly onBranchToggleKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'ArrowDown') return;

		e.preventDefault();
		void this._branchMenu?.show('click').then(() => {
			this._branchMenuPinned = true;
			requestAnimationFrame(() => this.getMenuItems()[0]?.focus());
		});
	};

	private readonly onBranchMenuKeydown = (e: KeyboardEvent): void => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			void this._branchMenu?.hide();
			return;
		}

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

	private readonly onBranchMenuClick = (e: MouseEvent): void => {
		const activated = e
			.composedPath()
			.some(target => target instanceof HTMLElement && target.getAttribute('role') === 'menuitem');
		if (!activated) return;

		// KEEP: hide only after this click finishes dispatching, so the item's own handler runs first
		setTimeout(() => void this._branchMenu?.hide(), 0);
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
			${this.renderProvider()}${this.renderRepoName()}${this.renderBranch()}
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
		const folded = this.isRepoFolded;
		const action = getProviderMarkAction(provider, folded);
		const connected = provider?.integration?.connected;
		const badge = connected === true ? 'connected' : connected === false ? 'disconnected' : undefined;

		const glyph = html`<span class="provider__glyph">
				<code-icon
					class="provider__icon${badge != null ? ` provider__icon--${badge}` : ''}"
					icon=${provider != null ? providerIconName(provider.icon) : 'gl-repository'}
				></code-icon>
				${
					badge === 'connected'
						? html`<span class="provider__dot"></span>`
						: badge === 'disconnected'
							? html`<span class="provider__badge"><code-icon icon="plug" size="9"></code-icon></span>`
							: nothing
				}
			</span>
			${folded ? html`<code-icon class="provider__chevron" icon="chevron-down" size="12"></code-icon>` : nothing}`;

		const providerUrl = action === 'openProvider' ? provider?.url : undefined;
		const label = this.getProviderLabel(repo, action);
		const className = `provider${folded ? ' provider--folded' : ''}${this._repoPinned ? ' is-pressed' : ''}`;

		return html`<gl-popover
			class="repo-popover"
			placement="bottom-start"
			trigger=${providerUrl != null && !this._repoPinned ? 'hover' : 'hover click'}
			interactive
			label=${l10n.t('Repository')}
			?arrow=${false}
			.distance=${2}
			@gl-popover-show=${this.onRepoPopoverShow}
			@gl-popover-hide=${this.onRepoPopoverHide}
		>
			${
				providerUrl != null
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
							aria-description=${folded ? l10n.t('Switch Repository...') : nothing}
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

	private getProviderLabel(repo: RepositoryShape, action: ProviderMarkAction): string {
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

		return html`<div
			slot="content"
			class="repo-card"
			@keydown=${this.onRepoCardKeydown}
			@click=${this.onRepoCardClick}
		>
			<div class="repo-card__title">
				<code-icon icon="gl-repository"></code-icon>
				<div>
					<strong>${repo.name}</strong>
					${provider?.displayPath ? html`<small class="card-muted">${provider.displayPath}</small>` : nothing}
				</div>
			</div>
			${
				provider == null
					? this.noRemote
						? html`<p class="repo-card__none card-muted">${l10n.t('No remote')}</p>`
						: nothing
					: provider.url != null
						? html`<a class="repo-card__link" href=${provider.url} @click=${this.onOpenOnRemoteClick}
								>${l10n.t('Open on {0}', provider.name)}<code-icon icon="link-external"></code-icon
							></a>`
						: nothing
			}
			${provider != null ? this.renderRepoConnection(repo, provider) : nothing}
			${
				this.multiRepo
					? html`<hr />
							<button type="button" class="card-row" @click=${this.onSwitchRepositoryClick}>
								<code-icon icon="gl-switch"></code-icon>${l10n.t('Switch Repository...')}
							</button>`
					: nothing
			}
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

	private renderRepoName() {
		const repo = this.repository;
		if (repo == null || !this.multiRepo || this.isRepoFolded) return nothing;

		return html`<gl-tooltip placement="bottom">
			<button
				type="button"
				class="repo"
				aria-label=${repo.name}
				aria-description=${l10n.t('Switch to Another Repository...')}
				@click=${this.onSwitchRepositoryClick}
			>
				<span class="repo__name">${repo.name}</span
				><code-icon class="repo__chevron" icon="chevron-down" size="12"></code-icon>
			</button>
			<div slot="content">
				${l10n.t('Switch to Another Repository...')}
				<hr />
				${repo.name}
			</div>
		</gl-tooltip>`;
	}

	private getStatusSentence(branch: LocationCapsuleBranch): string | undefined {
		if (branch.status == null) return undefined;

		return getBranchStatusMessage(branch.status, true, Boolean(branch.upstream))
			.replaceAll('{branch}', () => branch.name)
			.replaceAll('{upstream}', () => branch.upstream ?? '');
	}

	private renderBranch() {
		const branch = this.branch;
		if (branch == null) return nothing;

		const detached = branch.status === 'detached';
		const status = this.getStatusSentence(branch);

		return html`<gl-tooltip placement="bottom-start">
				<button
					type="button"
					class="branch${this.focused ? ' branch--focused' : ''}"
					aria-label=${detached ? branch.name : l10n.t('Focus on {0}', branch.name)}
					aria-pressed=${detached ? nothing : this.focused ? 'true' : 'false'}
					aria-description=${status ?? nothing}
					@click=${this.onBranchClick}
					@keydown=${this.onBranchKeydown}
					@focus=${this.onBranchFocus}
					@pointerenter=${this.onBranchPointerEnter}
				>
					${this.renderBranchNode(branch, 'branch__node')}
					${
						this.isBranchCompact
							? nothing
							: html`<span class="branch__name"
									><span class="branch__sizer" aria-hidden="true">${branch.name}</span
									><span class="branch__text">${this._fittedName ?? branch.name}</span></span
								>`
					}
				</button>
				<div slot="content" class="branch-card">
					${this.renderBranchHeader(branch, status, false)}
					<hr />
					${this.renderBranchHints(detached)}
				</div>
			</gl-tooltip>
			<gl-popover
				class="branch-menu"
				appearance="menu"
				placement="bottom-start"
				trigger="hover click"
				?arrow=${false}
				.distance=${2}
				@gl-popover-show=${this.onBranchMenuShow}
				@gl-popover-hide=${this.onBranchMenuHide}
			>
				<button
					slot="anchor"
					type="button"
					class="branch-toggle${this._branchMenuPinned ? ' is-pressed' : ''}"
					aria-label=${l10n.t('Branch Actions')}
					aria-haspopup="menu"
					aria-expanded=${this._branchMenuOpen ? 'true' : 'false'}
					@click=${this.onBranchToggleClick}
					@keydown=${this.onBranchToggleKeydown}
				>
					<code-icon icon="chevron-down" size="12"></code-icon>
				</button>
				<div
					slot="content"
					class="branch-card branch-card--menu"
					@keydown=${this.onBranchMenuKeydown}
					@click=${this.onBranchMenuClick}
				>
					${this.renderBranchHeader(branch, status, true)}
					<hr />
					<div
						class="branch-card__menu"
						role="menu"
						aria-labelledby="branch-menu-name"
						aria-describedby=${status != null ? 'branch-menu-status' : nothing}
					>
						<slot name="branch-menu"></slot>
					</div>
				</div>
			</gl-popover>
			<slot name="pull-request"></slot>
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

	private renderBranchHeader(branch: LocationCapsuleBranch, status: string | undefined, labelled: boolean) {
		return html`<div class="branch-card__header">
			${this.renderBranchNode(branch, 'branch-card__node')}
			<div class="branch-card__text">
				<strong id=${labelled ? 'branch-menu-name' : nothing}>${branch.name}</strong>
				${
					status != null
						? html`<small class="card-muted" id=${labelled ? 'branch-menu-status' : nothing}
								>${status}</small
							>`
						: nothing
				}
				${
					branch.hasChanges
						? html`<small class="card-muted">${l10n.t('Has working (uncommitted) changes')}</small>`
						: nothing
				}
			</div>
		</div>`;
	}

	private renderBranchHints(detached: boolean) {
		const alt = getAltKeySymbol();
		const keyboard = this._keyboardHints;

		return html`<div class="branch-card__hints">
			${
				detached
					? nothing
					: html`<span
							>${keyboard ? l10n.t({ message: 'Enter', comment: ['The Enter key'] }) : l10n.t('Click')} ·
							${this.focused ? l10n.t('Unfocus') : l10n.t('Focus on this branch')}</span
						>`
			}
			<span
				>${
					keyboard
						? l10n.t({ message: '{0}+Enter', args: [alt], comment: ['{0} is the Alt key'] })
						: l10n.t({ message: '{0}+click', args: [alt], comment: ['{0} is the Alt key'] })
				}
				· ${l10n.t('Focus on a Branch...')}</span
			>
			<span>▾ · ${this.scoped ? l10n.t('Switch Branch in Worktree...') : l10n.t('Switch Branch...')}</span>
		</div>`;
	}

	private renderUnscope() {
		return html`<gl-tooltip placement="bottom">
			<button
				type="button"
				class="unscope"
				aria-label=${l10n.t('Unscope Worktree')}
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

		const parts = this.getChangesParts(changes);
		const byType = !this.changesTotal && changes.added + changes.modified + changes.deleted > 0;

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
								.modified=${changes.modified || undefined}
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

	private getChangesParts(changes: LocationCapsuleChanges): string[] {
		const parts: string[] = [];
		if (changes.added) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file added} other{{count} files added}}'), {
					count: changes.added,
				}),
			);
		}
		if (changes.modified) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file modified} other{{count} files modified}}'), {
					count: changes.modified,
				}),
			);
		}
		if (changes.deleted) {
			parts.push(
				formatPlural(l10n.t('{count, plural, one{{count} file deleted} other{{count} files deleted}}'), {
					count: changes.deleted,
				}),
			);
		}
		return parts;
	}
}
