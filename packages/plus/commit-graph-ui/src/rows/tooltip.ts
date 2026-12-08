import type { ReactiveController, ReactiveControllerHost, TemplateResult } from 'lit';
import { html, nothing } from 'lit';
import type { Ref } from 'lit/directives/ref.js';
import { createRef, ref } from 'lit/directives/ref.js';
import type { GlPopover } from '@gitlens/components/components/overlays/popover.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';

/** One-time-bound view of the host state the delegated tooltip reads. Built ONCE by
 *  `<gl-commit-graph>` as closures over itself; none of these run on a hot path. */
export type DelegatedTooltipHost = {
	isDraggingColumn(): boolean;
	renderRefMetadataTooltip(
		type: 'pullRequest' | 'issue' | 'associated',
		refId: string | undefined,
	): TemplateResult | undefined;
	/** Closes the scroll-marker rail's own popover — it is a SEPARATE element, so showing this tooltip
	 *  doesn't replace it the way one shared popover used to. */
	hideScrollMarkerTooltip(): void;
};

// Ref-pill segments that own a tooltip of their own, in the order `expandedTwinIfCovered` tests them.
const pillTooltipSegmentClasses = [
	'gl-graph__ref-pill-upstream',
	'gl-graph__ref-pill-pr',
	'gl-graph__ref-pill-issue',
	'gl-graph__ref-pill-associated',
] as const;

function tooltipKey(target: HTMLElement): string {
	const { tooltip, tooltipDetail, tooltipKeys, tooltipAction, tooltipIcon, refMetadataType, refId } = target.dataset;
	return [tooltip, tooltipDetail, tooltipKeys, tooltipAction, tooltipIcon, refMetadataType, refId].join('\0');
}

/**
 * Shared delegated tooltip: ONE `<gl-popover trigger="manual">` retargeted per hover instead of a
 * tooltip per cell — rows carry a plain `data-tooltip` string and the host anchors + shows the single
 * popover. Keeps the rich GitLens tooltip styling without adding a tooltip to every row.
 *
 * Owns the show/hide timer state machine, the target resolution (`data-tooltip` strings, scroll-rail
 * row bands, PR/issue metadata cards), and the popover element ref + its render.
 */
export class DelegatedTooltipController implements ReactiveController {
	private readonly _popoverRef: Ref<GlPopover> = createRef();
	// Open state is DECOUPLED from the anchor: on hide we flip `_open` to false but KEEP the anchor
	// until the close settles. Nulling the anchor while still open made the popover reposition to the
	// webview's top-left corner (no reference) as it animated out — especially the jump tooltip, whose
	// anchor (the expand overlay's copy) loses its layout box the instant the pill un-hovers.
	private _anchor?: HTMLElement;
	private _shownKey = '';
	private _open = false;
	private _text = '';
	private _icon = '';
	// Rich tooltip body (a template) — for tooltips that need an INLINE icon mid-text (e.g. the split
	// pill's "Jump to ☁ origin/main"), which the scalar leading-icon path can't express.
	private _content?: TemplateResult;
	private _placement: 'top' | 'left' = 'top';
	private _showTimer?: ReturnType<typeof setTimeout>;
	private _hideTimer?: ReturnType<typeof setTimeout>;
	private _refreshFrame?: number;

	private readonly _controllerHost: ReactiveControllerHost;

	constructor(controllerHost: ReactiveControllerHost, deps: DelegatedTooltipHost) {
		this._controllerHost = controllerHost;
		this.deps = deps;
		controllerHost.addController(this);
	}

	private readonly deps: DelegatedTooltipHost;

	hostDisconnected(): void {
		this._clearShowTimer();
		this._clearHideTimer();
		if (this._refreshFrame != null) {
			cancelAnimationFrame(this._refreshFrame);
			this._refreshFrame = undefined;
		}
	}

	showForTarget(target: HTMLElement): void {
		// KEEP: close the rail's popover here, or both stay up.
		this.deps.hideScrollMarkerTooltip();

		const key = tooltipKey(target);
		if (target === this._anchor && key === this._shownKey) {
			if (this._hideTimer != null) {
				clearTimeout(this._hideTimer);
				this._hideTimer = undefined;
			}
			this._open = true;
			this._controllerHost.requestUpdate();

			return;
		}

		this._shownKey = key;

		const resolved = this._resolveTarget(target);
		if (resolved == null) {
			this.scheduleHide();
			return;
		}

		const { content, text, icon, placement, delay } = resolved;
		if (content != null) {
			this.showContent(target, content, placement, delay);
		} else {
			this.show(target, text, icon, placement, delay);
		}
	}

	get isOpen(): boolean {
		return this._open && this._anchor != null && this._showTimer == null;
	}

	scheduleRefresh(): void {
		if (!this.isOpen || this._refreshFrame != null) return;

		// KEEP: a frame, not `updateComplete`; a new `items` array re-renders the rows in later microtasks.
		this._refreshFrame = requestAnimationFrame(() => {
			this._refreshFrame = undefined;
			this.refreshIfChanged();
		});
	}

	refreshIfChanged(): void {
		const anchor = this._anchor;
		if (!this.isOpen || anchor == null) return;

		if (!anchor.isConnected) {
			this.scheduleHide();
			return;
		}

		const key = tooltipKey(anchor);
		if (key === this._shownKey) return;

		this._shownKey = key;

		const resolved = this._resolveTarget(anchor);
		if (resolved == null) {
			this.scheduleHide();
			return;
		}

		this._content = resolved.content;
		this._text = resolved.content != null ? '' : resolved.text;
		this._icon = resolved.content != null ? '' : resolved.icon;
		this._controllerHost.requestUpdate();
	}

	private _resolveTarget(target: HTMLElement):
		| {
				content: TemplateResult | undefined;
				text: string;
				icon: string;
				placement: 'top' | 'left';
				delay: number;
		  }
		| undefined {
		const metadataType = target.dataset.refMetadataType;
		if (metadataType === 'pullRequest' || metadataType === 'issue' || metadataType === 'associated') {
			const content = this._resolveRefMetadataTooltip(metadataType, target.dataset.refId);
			if (content != null) {
				return { content: content, text: '', icon: '', placement: 'top', delay: 280 };
			}
		}

		const text = target.dataset.tooltip ?? '';
		if (text.length === 0) return undefined;

		const placement = target.dataset.tooltipPlacement === 'left' ? 'left' : 'top';
		const delay = placement === 'left' ? 60 : 280;
		const icon = target.dataset.tooltipIcon ?? '';
		const action = target.dataset.tooltipAction;
		const detail = target.dataset.tooltipDetail ?? '';
		const keys = (target.dataset.tooltipKeys ?? '').split(' ').filter(k => k.length > 0);
		if (detail.length > 0) {
			const line =
				action != null && action.length > 0 && icon.length > 0
					? html`${action}
							<code-icon class="gl-graph__tooltip-icon" icon=${icon}></code-icon>
							${text}`
					: icon.length > 0
						? html`<code-icon class="gl-graph__tooltip-icon" icon=${icon}></code-icon>${text}`
						: text;
			return {
				content: html`<span class="gl-graph__tooltip-lines"
					><span class="gl-graph__tooltip-line">${line}</span
					><span class="gl-graph__tooltip-detail"
						>${
							keys.length > 0
								? localizedContent(detail, {
										keys: keys.map(key => html`<kbd class="gl-graph__tooltip-key">${key}</kbd>`),
									})
								: detail
						}</span
					></span
				>`,
				text: '',
				icon: '',
				placement: placement,
				delay: delay,
			};
		}

		if (action != null && action.length > 0 && icon.length > 0) {
			return {
				content: html`${action}
					<code-icon class="gl-graph__tooltip-icon" icon=${icon}></code-icon>
					${text}`,
				text: '',
				icon: '',
				placement: placement,
				delay: delay,
			};
		}

		return { content: undefined, text: text, icon: icon, placement: placement, delay: delay };
	}

	// Keyboard focus → same delegated tooltip resolver. Cheap + delegated (rides the viewport `focusin`).
	showForFocus(event: FocusEvent): void {
		if (this.deps.isDraggingColumn()) return;

		const target = this.closestTarget(event.target);
		if (target == null) return;
		// The mode-picker strip labels itself (aria + is-current highlight) — a tooltip popping over the
		// just-opened menu from its own programmatic focus is noise, not help.
		if (target.closest('.gl-graph__changes-mode-strip') != null) return;

		// A focused pill sub-chip is hidden behind the expand overlay; anchor to its visible twin instead.
		this.showForTarget(this._expandedTwinIfCovered(target));
	}

	/** When `target` is a pill sub-chip covered by the (shown) expand overlay, return its visible twin inside
	 *  `.gl-graph__ref-pill-expand` so a keyboard tooltip anchors to what's on screen, not the covered copy. */
	private _expandedTwinIfCovered(target: HTMLElement): HTMLElement {
		const pill = target.closest<HTMLElement>('.gl-graph__ref-pill');
		if (pill == null || target.closest('.gl-graph__ref-pill-expand') != null) return target;

		const expand = pill.querySelector<HTMLElement>('.gl-graph__ref-pill-expand');
		if (expand == null || getComputedStyle(expand).display === 'none') return target;

		const segment = pillTooltipSegmentClasses.find(c => target.classList.contains(c));
		const twin = segment != null ? expand.querySelector<HTMLElement>(`.${segment}`) : null;

		return twin ?? target;
	}

	/** Whether a pointerout is just a move WITHIN the current anchor's subtree (child-to-child churn) —
	 *  the caller must ignore those entirely rather than schedule a hide. */
	isPointerOutWithinAnchor(event: PointerEvent): boolean {
		// Only react when the pointer actually leaves the current anchor (not when moving to a child).
		const related = event.relatedTarget;
		return this._anchor != null && related instanceof Node && this._anchor.contains(related);
	}

	closestTarget(node: EventTarget | null): HTMLElement | undefined {
		if (!(node instanceof Element)) return undefined;

		// KEEP: chips carry no `data-tooltip`; without `[data-ref-metadata-type]` the row hover card fires over them.
		const el = node.closest<HTMLElement>('[data-tooltip], [data-ref-metadata-type]');
		// KEEP: a tooltip target under the pointer cancels the row's hover card, so a WIP title that isn't cut off
		// must not count as one.
		if (el?.classList.contains('gl-graph__message--wip-title') && el.scrollWidth <= el.clientWidth) {
			return undefined;
		}

		return el ?? undefined;
	}

	private _resolveRefMetadataTooltip(type: string, refId: string | undefined): TemplateResult | undefined {
		return type === 'pullRequest' || type === 'issue' || type === 'associated'
			? this.deps.renderRefMetadataTooltip(type, refId)
			: undefined;
	}

	// Scalar tooltip (one icon + one text string) — used by row cells, lane-fold chips, WIP stats.
	show(anchor: HTMLElement, text: string, icon: string, placement: 'top' | 'left', delay: number): void {
		this._schedule(anchor, placement, delay, () => {
			this._icon = icon;
			this._text = text;
			this._content = undefined;
		});
	}

	// Rich tooltip (a template with an inline icon). Mutually exclusive with the scalar path.
	showContent(anchor: HTMLElement, content: TemplateResult, placement: 'top' | 'left', delay: number): void {
		this._schedule(anchor, placement, delay, () => {
			this._icon = '';
			this._text = '';
			this._content = content;
		});
	}

	private _schedule(anchor: HTMLElement, placement: 'top' | 'left', delay: number, apply: () => void): void {
		if (this._hideTimer != null) {
			clearTimeout(this._hideTimer);
			this._hideTimer = undefined;
		}

		// Re-anchoring an open popover doesn't always reposition cleanly, so close-then-open on a
		// short delay — also debounces rapid passes over many cells so we don't flash per row.
		const open = (): void => {
			this._showTimer = undefined;
			this._placement = placement;
			this._anchor = anchor;
			this._open = true;
			apply();
			this._controllerHost.requestUpdate();
		};
		// Close the current popover (keep its anchor for a clean in-place close) before reopening.
		this._open = false;
		this._controllerHost.requestUpdate();

		if (this._showTimer != null) {
			clearTimeout(this._showTimer);
		}

		this._showTimer = setTimeout(open, delay);
	}

	scheduleHide(): void {
		if (this._showTimer != null) {
			clearTimeout(this._showTimer);
			this._showTimer = undefined;
		}
		if (!this._open || this._hideTimer != null) return;

		// Close IMMEDIATELY (so the popover stops tracking and animates out from its current spot — not from
		// the corner once its anchor's box vanishes), but keep the anchor + content briefly so re-entering
		// the same element reopens cleanly.
		this._open = false;
		this._controllerHost.requestUpdate();
		this._hideTimer = setTimeout(() => {
			this._hideTimer = undefined;
			this._anchor = undefined;
			this._text = '';
			this._content = undefined;
			this._controllerHost.requestUpdate();
		}, 120);
	}

	private _clearShowTimer(): void {
		if (this._showTimer != null) {
			clearTimeout(this._showTimer);
			this._showTimer = undefined;
		}
	}

	private _clearHideTimer(): void {
		if (this._hideTimer != null) {
			clearTimeout(this._hideTimer);
			this._hideTimer = undefined;
		}
	}

	render(): TemplateResult {
		return html`<gl-popover
			${ref(this._popoverRef)}
			class="gl-graph__tooltip"
			trigger="manual"
			placement=${this._placement}
			arrow
			.distance=${6}
			.anchor=${this._anchor}
			.open=${this._open}
		>
			<span slot="anchor"></span>
			<span slot="content" class="gl-graph__tooltip-content"
				>${
					this._content ??
					html`${
						this._icon.length > 0
							? html`<code-icon class="gl-graph__tooltip-icon" icon=${this._icon}></code-icon>`
							: nothing
					}${this._text}`
				}</span
			>
		</gl-popover>`;
	}
}
