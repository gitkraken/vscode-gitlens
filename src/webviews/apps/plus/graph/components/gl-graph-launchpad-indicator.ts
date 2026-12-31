import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { BranchGitCommandArgs } from '../../../../../commands/git/branch.js';
import type { LaunchpadCommandArgs } from '../../../../../plus/launchpad/launchpad.js';
import type { LaunchpadSummaryResult } from '../../../../../plus/launchpad/launchpadIndicator.js';
import { createCommandLink } from '../../../../../system/commands.js';
import type { State } from '../../../../plus/graph/protocol.js';
import { ruleStyles } from '../../shared/components/vscode.css.js';
import type { GraphLaunchpadState } from '../graphLaunchpadState.js';
import { graphLaunchpadContext } from '../graphLaunchpadState.js';
import { actionButton } from '../styles/graph.css.js';
import './gl-launchpad-summary.js';
import '../../../shared/components/button.js';
import '../../../shared/components/menu/menu-divider.js';
import '../../../shared/components/menu/menu-item.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/popover.js';

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-launchpad-indicator': GlGraphLaunchpadIndicator;
	}
}

type CountGroup = { total: number; label: string };
/** Mutually-exclusive rocket overlay: a centered spinner, or a corner-badge codicon name. */
type RocketOverlay = 'spinner' | 'plug' | 'circle-slash';

@customElement('gl-graph-launchpad-indicator')
export class GlGraphLaunchpadIndicator extends SignalWatcher(LitElement) {
	static override styles = [
		actionButton,
		ruleStyles,
		css`
			:host {
				display: inline-flex;
			}

			:host([compact]) .action-button__more {
				display: none;
			}

			/* One grid cell holds the rocket and every state overlay (spinner, badge, dot), so no state changes the pill's width. */
			.rocket {
				display: inline-grid;
			}

			/* line-height: 1 collapses the cell to the rocket's own 1.6rem glyph box, so overlays anchor to the
glyph instead of the pill's 2.2rem line box (the .action-button code-icon rule). The :is() bump
beats that rule on specificity rather than on static-styles ordering. */
			.rocket code-icon:is(.rocket__icon, .rocket__badge) {
				grid-area: 1 / 1;
				line-height: 1;
			}

			/* 1.2rem corner badge overhanging the rocket's bottom-right — the one slot every state overlay uses
(spinner, plug, circle-slash). Negative margins, not translate: the spin animation owns transform,
so a translate here would fight it and the badge would bob instead of spin. */
			.rocket__badge {
				--code-icon-size: 1.2rem;

				place-self: end end;
				margin-inline-end: -0.1rem;
				margin-bottom: -0.1rem;
				pointer-events: none;
			}

			/* Punch a hole in the rocket behind the badge rather than backing the badge with an opaque chip: the
pill is transparent at rest and tinted on hover, and a cutout tracks neither. Geometry resolves in
the rocket's own em box (1em = 1.6rem): the 1.2rem badge centers 0.69em in from each edge, so a
0.4em radius clears it. Only applied with a badge present, so a lone rocket isn't notched. */
			.rocket__icon--badged {
				--gl-launchpad-badge-cutout: radial-gradient(
					circle 0.4em at calc(0.5em + var(--gl-dir) * 0.19em) 0.69em,
					transparent 96%,
					#000 100%
				);

				-webkit-mask-image: var(--gl-launchpad-badge-cutout);
				mask-image: var(--gl-launchpad-badge-cutout);
			}

			.dot {
				z-index: 1;
				grid-area: 1 / 1;
				place-self: end end;
				width: 0.6rem;
				aspect-ratio: 1;
				pointer-events: none;
				background-color: var(--gl-launchpad-dot-color);
				border-radius: 100%;

				/* +40% (not -10%) because the cell is the glyph's 1.6rem box, not the 2.2rem line box — same rendered position. */
				transform: translate(calc(var(--gl-dir) * 48%), 40%);
			}

			.dot--blocked {
				--gl-launchpad-dot-color: var(--vscode-gitlens-launchpadIndicatorBlockedColor);
			}

			.dot--attention {
				--gl-launchpad-dot-color: var(--vscode-gitlens-launchpadIndicatorAttentionColor);
			}

			.popover__header {
				display: flex;
				gap: var(--gl-space-6);
				align-items: center;
				justify-content: space-between;
				padding: var(--gl-space-4) var(--gl-space-8) 0;
			}

			.popover__heading {
				margin: 0;
				font-size: var(--gl-font-sm);
				font-weight: 500;
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.05em;
			}

			.popover__body {
				padding: 0 var(--gl-space-8) var(--gl-space-4);
			}

			/* Not-connected welcome blurb — constrain width so the popover wraps to a readable column instead of stretching to the single-line max-content width. */
			.welcome {
				max-width: 26rem;
				margin: 0 0 var(--gl-space-6);
				font-size: var(--gl-font-md);
				line-height: 1.4;
				color: var(--vscode-foreground);
			}

			.popover__footer {
				padding: var(--gl-space-4) var(--gl-space-8) var(--gl-space-8);
			}

			.start-menu {
				padding-inline: var(--gl-space-2);
			}

			.start-menu menu-item:hover,
			.start-menu menu-item:focus-within {
				color: var(--vscode-menu-selectionForeground);
				background-color: var(--gl-menu-item-active-bg, var(--vscode-list-hoverBackground));
			}

			/* KEEP: no fallback on contrastActiveBorder, which only high contrast sets */
			.start-menu menu-item:hover {
				outline: var(--gl-border-width) dashed var(--vscode-contrastActiveBorder);
				outline-offset: -0.1rem;
			}

			.start-menu__item {
				display: inline-flex;
				gap: var(--gl-space-6);
				align-items: center;
			}

			@media (prefers-reduced-motion: reduce) {
				/* Outer-tree rule wins over code-icon's own :host([modifier='spin']) animation. */
				.rocket code-icon[modifier='spin'] {
					animation: none;
				}
			}
		`,
	];

	@property({ attribute: false })
	branch?: State['branch'];

	@property({ attribute: false })
	repoPath?: string;

	@property({ type: Boolean, reflect: true })
	compact = false;

	@consume({ context: graphLaunchpadContext, subscribe: true })
	private _state?: GraphLaunchpadState;

	@query('gl-popover')
	private _popover?: GlPopover;

	@query('.launchpad-anchor')
	private _anchor?: HTMLButtonElement;

	@query('.popover__content')
	private _content?: HTMLElement;

	@state()
	private _open = false;

	private readonly onPopoverShow = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._open = true;
	};

	private readonly onPopoverHide = (e: Event): void => {
		if (e.target !== e.currentTarget) return;

		this._open = false;
		if (this._content?.matches(':focus-within')) {
			this._anchor?.focus();
		}
	};

	private readonly onAnchorClick = (e: MouseEvent): void => {
		const keyboardActivated = e.detail === 0;
		if (!keyboardActivated) return;

		requestAnimationFrame(() => {
			if (this._popover?.open) {
				this.getNavigableItems()[0]?.focus();
			}
		});
	};

	private readonly onAnchorKeydown = (e: KeyboardEvent): void => {
		if (e.key !== 'ArrowDown') return;

		e.preventDefault();
		void this._popover?.show('click').then(() => requestAnimationFrame(() => this.getNavigableItems()[0]?.focus()));
	};

	private readonly onContentKeydown = (e: KeyboardEvent): void => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			void this._popover?.hide();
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

	private readonly onContentClick = (e: MouseEvent): void => {
		const activated = e.composedPath().some(target => target instanceof HTMLElement && target.hasAttribute('href'));
		if (!activated) return;

		// KEEP: hide only after this click finishes dispatching, and never stop its propagation:
		// the command link needs the click to bubble.
		setTimeout(() => void this._popover?.hide(), 0);
	};

	private get summary(): LaunchpadSummaryResult | { error: Error } | undefined {
		return this._state?.summary.get();
	}

	override render(): unknown {
		const connected = this._state?.connected.get();
		const overlay = this.overlay;

		return html`<gl-popover
			appearance="menu"
			placement="bottom-end"
			trigger="hover click"
			interactive
			label=${l10n.t('Launchpad and Start New')}
			?arrow=${false}
			.distance=${0}
			@gl-popover-show=${this.onPopoverShow}
			@gl-popover-hide=${this.onPopoverHide}
		>
			<button
				type="button"
				class="action-button launchpad-anchor"
				slot="anchor"
				aria-haspopup="dialog"
				aria-expanded=${this._open}
				aria-label=${this.buttonLabel}
				aria-busy=${this._state?.loading.get() ?? false}
				@click=${this.onAnchorClick}
				@keydown=${this.onAnchorKeydown}
			>
				<span class="rocket">
					<code-icon
						class="rocket__icon${overlay != null ? ' rocket__icon--badged' : ''}"
						icon="rocket"
					></code-icon>
					${this.renderOverlay(overlay)}${this.renderDot(connected)}
				</span>
				<code-icon class="action-button__more" icon="chevron-down" aria-hidden="true"></code-icon>
			</button>
			<div
				slot="content"
				class="popover__content"
				@keydown=${this.onContentKeydown}
				@click=${this.onContentClick}
			>
				<div class="popover__header">
					<h3 class="popover__heading">${l10n.t('Needs you')}</h3>
					<gl-button
						appearance="toolbar"
						density="compact"
						tooltip=${l10n.t('Refresh Launchpad')}
						?disabled=${this._state?.loading.get() ?? false}
						aria-busy=${this._state?.loading.get() ?? false}
						@click=${() => this._state?.refresh()}
					>
						<code-icon icon="refresh"></code-icon>
					</gl-button>
				</div>
				<div class="popover__body">
					${
						connected !== true
							? html`<p class="welcome">
									${l10n.t(
										'Launchpad organizes your pull requests into actionable groups to help you focus and keep your team unblocked.',
									)}
								</p>`
							: nothing
					}
					<gl-launchpad-summary
						.summary=${this.summary}
						?has-integrations-connected=${connected === true}
						source="graph-header"
					></gl-launchpad-summary>
				</div>
				<div class="popover__footer">
					<gl-button full appearance="secondary" href=${this.openLaunchpadLink}
						>${l10n.t('Open Launchpad')}</gl-button
					>
				</div>
				<hr />
				<div class="popover__header">
					<h3 class="popover__heading">${l10n.t('Start')}</h3>
				</div>
				${this.renderStartMenu()}
			</div>
		</gl-popover>`;
	}

	private renderStartMenu(): unknown {
		return html`<div class="start-menu">
			<menu-item role="none" href=${createCommandLink('gitlens.startWork', { source: 'graph-header' })}>
				<span class="start-menu__item"
					><code-icon icon="issues"></code-icon>${l10n.t('Start Work on an Issue…')}</span
				>
			</menu-item>
			<menu-item
				role="none"
				href=${createCommandLink('gitlens.startReview', { source: { source: 'graph-header' } })}
			>
				<span class="start-menu__item"
					><code-icon icon="git-pull-request"></code-icon>${l10n.t('Start Review on a PR…')}</span
				>
			</menu-item>
			<menu-divider></menu-divider>
			<menu-item
				role="none"
				href=${createCommandLink<BranchGitCommandArgs>('gitlens.git.branch', {
					command: 'branch',
					confirm: true,
					state: { subcommand: 'create', reference: this.branch },
				})}
			>
				<span class="start-menu__item"
					><code-icon icon="git-branch"></code-icon>${l10n.t('Create Branch…')}</span
				>
			</menu-item>
			<menu-item role="none" href=${createCommandLink('gitlens.views.createWorktree')}>
				<span class="start-menu__item"
					><code-icon icon="gl-worktree"></code-icon>${l10n.t('Create Worktree…')}</span
				>
			</menu-item>
			<menu-divider></menu-divider>
			<menu-item role="none" href=${createCommandLink('gitlens.stashesApply', { repoPath: this.repoPath })}>
				<span class="start-menu__item"
					><code-icon icon="gl-stash-pop"></code-icon>${l10n.t('Apply / Pop Stash…')}</span
				>
			</menu-item>
		</div>`;
	}

	private getNavigableItems(): HTMLElement[] {
		const content = this._content;
		if (content == null) return [];

		const summaryLinks = [
			...(content.querySelector('gl-launchpad-summary')?.shadowRoot?.querySelectorAll<HTMLElement>('a[href]') ??
				[]),
		];
		const openLaunchpad = [...content.querySelectorAll<HTMLElement>('.popover__footer gl-button')];
		const startRows = [...content.querySelectorAll('.start-menu menu-item')].flatMap(item => {
			const link = item.shadowRoot?.querySelector<HTMLElement>('a[href]');
			return link != null ? [link] : [];
		});
		return [...summaryLinks, ...openLaunchpad, ...startRows];
	}

	/**
	 * Mutually-exclusive rocket overlay, in the same precedence {@link buttonLabel} uses: not-connected wins
	 * over an in-flight first load, which wins over a failed load. `undefined` leaves the rocket to
	 * {@link renderDot}.
	 */
	private get overlay(): RocketOverlay | undefined {
		if (this._state?.connected.get() === false) return 'plug';

		const summary = this.summary;
		// Still resolving — spin only while a fetch is in flight (avoids a bare rocket flash before one starts).
		if (summary == null) return (this._state?.loading.get() ?? false) ? 'spinner' : undefined;

		if (!('total' in summary)) return 'circle-slash';

		// Connected — actionable presence is surfaced by the severity dot on the rocket (see renderDot).
		return undefined;
	}

	/**
	 * State overlay as a corner badge on the rocket — a spinning loader while resolving, otherwise the
	 * failure glyph. Shares the rocket's grid cell, so no state widens the pill.
	 */
	private renderOverlay(overlay: RocketOverlay | undefined): unknown {
		if (overlay == null) return nothing;

		const spinning = overlay === 'spinner';
		return html`<code-icon
			class="rocket__badge"
			icon=${spinning ? 'loading' : overlay}
			modifier=${spinning ? 'spin' : ''}
			aria-hidden="true"
		></code-icon>`;
	}

	/**
	 * Severity dot overlaid on the rocket, replacing the old per-group counts: red when anything is
	 * blocked, otherwise yellow when there's other actionable work (mergeable / follow-up / needs review),
	 * and nothing when disconnected, resolving, errored, or all caught up.
	 */
	private renderDot(connected: boolean | undefined): unknown {
		if (connected !== true) return nothing;

		const summary = this.summary;
		if (summary == null || !('total' in summary)) return nothing;

		if ((summary.blocked?.total ?? 0) > 0) {
			return html`<span class="dot dot--blocked" aria-hidden="true"></span>`;
		}

		const actionable =
			(summary.mergeable?.total ?? 0) + (summary.followUp?.total ?? 0) + (summary.needsReview?.total ?? 0);
		if (actionable > 0) {
			return html`<span class="dot dot--attention" aria-hidden="true"></span>`;
		}

		return nothing; // connected & all caught up → rocket alone
	}

	private getCountGroups(summary: LaunchpadSummaryResult): CountGroup[] {
		const mergeable = summary.mergeable?.total ?? 0;
		const blocked = summary.blocked?.total ?? 0;
		const followUp = summary.followUp?.total ?? 0;
		const needsReview = summary.needsReview?.total ?? 0;
		const groups: CountGroup[] = [
			{
				total: mergeable,
				label: formatPlural(
					l10n.t(
						'{count, plural, one{{count} pull request can be merged} other{{count} pull requests can be merged}}',
					),
					{ count: mergeable },
				),
			},
			{
				total: blocked,
				label: formatPlural(
					l10n.t(
						'{count, plural, one{{count} pull request is blocked} other{{count} pull requests are blocked}}',
					),
					{ count: blocked },
				),
			},
			{
				total: followUp,
				label: formatPlural(
					l10n.t(
						'{count, plural, one{{count} pull request requires follow-up} other{{count} pull requests require follow-up}}',
					),
					{ count: followUp },
				),
			},
			{
				total: needsReview,
				label: formatPlural(
					l10n.t(
						'{count, plural, one{{count} pull request needs your review} other{{count} pull requests need your review}}',
					),
					{ count: needsReview },
				),
			},
		];
		return groups.filter(g => g.total > 0);
	}

	private get buttonLabel(): string {
		// The badges and spinner are decorative, so every state has to be distinguishable here or a screen
		// reader hears the same bare "Launchpad" for loading, not-connected, and failure alike.
		switch (this.overlay) {
			case 'plug':
				return l10n.t('Launchpad — connect an integration to see pull requests');
			case 'spinner':
				return l10n.t('Launchpad — loading');
			case 'circle-slash':
				return l10n.t('Launchpad — unable to load pull requests');
		}

		const summary = this.summary;
		if (summary == null || !('total' in summary)) return l10n.t('Launchpad');

		const groups = this.getCountGroups(summary);
		if (groups.length === 0) return l10n.t('Launchpad — all caught up');

		const groupList = new Intl.ListFormat(document.documentElement.lang || undefined, {
			style: 'long',
			type: 'conjunction',
		}).format(groups.map(group => group.label));
		return l10n.t('Launchpad — {groups}', { groups: groupList });
	}

	private get openLaunchpadLink(): string {
		return `command:gitlens.showLaunchpad?${encodeURIComponent(
			JSON.stringify({ source: 'graph-header' } satisfies Omit<LaunchpadCommandArgs, 'command'>),
		)}`;
	}
}
