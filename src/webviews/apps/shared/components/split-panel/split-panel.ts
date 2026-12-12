import * as l10n from '@vscode/l10n';
import { html, LitElement } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { isRtl } from '@gitlens/utils/dom.js';
import { splitPanelStyles } from './split-panel.css.js';

/** What triggered a snap evaluation. `'layout'` covers non-gesture callers — resize, orientation
 *  flip, and the initial measurement — where the position isn't a deliberate user choice. */
export type GlSplitPanelSnapSource = 'pointer' | 'keyboard' | 'layout';

export type GlSplitPanelSnapFunction = (params: {
	pos: number;
	size: number;
	source: GlSplitPanelSnapSource;
}) => number;

declare global {
	interface HTMLElementTagNameMap {
		['gl-split-panel']: GlSplitPanel;
	}

	interface GlobalEventHandlersEventMap {
		'gl-split-panel-change': CustomEvent<{ position: number }>;
		'gl-split-panel-drag-end': CustomEvent<{ position: number }>;
		'gl-split-panel-dblclick': CustomEvent<void>;
		'gl-split-panel-closed-change': CustomEvent<{ closed: boolean; position: number }>;
	}
}

/**
 * A split panel with a draggable divider.
 * Position is a percentage (0–100) representing the start panel's share of the available space.
 *
 * When `primary` is set, the designated panel maintains its pixel width on container resize
 * while the other panel absorbs the change. Without `primary`, both panels scale proportionally.
 *
 * A "closed" panel (position pinned to the 0 or 100 edge) is only collapsed to zero size — it
 * stays in the DOM and is NOT marked `inert`. Consumers that collapse a panel are responsible for
 * applying `inert` to their slotted content so it leaves the tab order / a11y tree while hidden.
 *
 * @slot start - Content for the start panel (left in horizontal, top in vertical).
 * @slot end - Content for the end panel (right in horizontal, bottom in vertical).
 *
 * @event gl-split-panel-change - Emitted when the divider position changes (drag or keyboard).
 *        detail: `{ position: number }` — the start panel size as a percentage (0–100).
 * @event gl-split-panel-drag-end - Emitted when a pointer drag gesture ends.
 *        detail: `{ position: number }` — the final position after the drag.
 *
 * @csspart start - The start panel container.
 * @csspart end - The end panel container.
 * @csspart divider - The divider element.
 *
 * @cssproperty --gl-split-panel-divider-width - Divider visual width. Default `4px`.
 * @cssproperty --gl-split-panel-divider-hit-area - Divider interactive hit area. Default `var(--vscode-sash-hoverSize, 8px)`.
 */
@customElement('gl-split-panel')
export class GlSplitPanel extends LitElement {
	static override styles = splitPanelStyles;

	/** Container size in pixels — tracked for pointer drag conversion and primary panel resize. */
	private _size = 0;
	private _position = 0;
	private _positionBeforeCollapse = 0;
	/**
	 * Cached pixel width of the primary panel, kept current on every position change (gesture or
	 * layout) so it always reflects the panel's actual size. Whether a resize PRESERVES this pixel
	 * width or lets it drift with the percentage depends on {@link _pxAnchored} — see there.
	 */
	private _cachedPrimaryPx = 0;
	/**
	 * True once the current position came from a deliberate user resize (pointer drag, keyboard,
	 * or the pointerdown visual re-sync) rather than a consumer-bound value or a layout pass. Only
	 * an anchored pixel width is worth preserving across container resizes — a mount-time or
	 * programmatic position may be a transient mid-layout measurement, and preserving THAT would
	 * fossilize an accidental size instead of an intended one. The `position` setter clears this
	 * unless {@link anchoredPosition} is set (a consumer-bound position makes the percentage
	 * authoritative again); the gesture paths set it back to true after writing through the setter.
	 */
	private _pxAnchored = false;
	private _dragAc: AbortController | undefined;
	private _resizeObserver: ResizeObserver | undefined;
	private _lastPointerDownTime = 0;
	/** Orientation last reconciled with `_size`/`_cachedPrimaryPx`. On an orientation flip we re-base
	 *  the cache to the new axis so the divider keeps its PERCENTAGE rather than carrying the old
	 *  axis's pixels across (which would snap it to an arbitrary spot). */
	private _observedOrientation: 'horizontal' | 'vertical' | undefined;

	/** Position of the divider as a percentage (0–100) from the start edge. */
	@property({ type: Number, reflect: true })
	get position(): number {
		return this._position;
	}
	set position(value: number) {
		const old = this._position;
		const next = clampPosition(value);
		// Only a value that actually MOVES the divider counts as a consumer override. Consumers
		// re-bind `.position` from the state a gesture just wrote, and that echo arrives here as a
		// fresh value (Lit's committed value is the pre-gesture one) — clearing the anchor on it
		// would drop the pixel width the drag just established. With `anchoredPosition`, bound values
		// are deliberate sizes, so they anchor rather than clear.
		if (next !== this._position && !this.anchoredPosition) {
			this._pxAnchored = false;
		} else if (next !== this._position && this._size > 0) {
			this._pxAnchored = true;
		}

		this._position = next;
		this.updateCachedPrimaryPx();
		// Emit closed-change on programmatic prop updates too (not just user interactions);
		// otherwise a consumer-initiated open (`.position=22`) leaves the internal
		// `_closedState` stale and the next user drag-to-close misses its transition. Skip
		// until `connectedCallback` has seeded the baseline — `_closedState === undefined`
		// marks "not yet seeded". Consumer handlers are idempotent so an echo is safe.
		if (this._closedState !== undefined) {
			this.emitClosedIfChanged();
		}
		this.requestUpdate('position', old);
	}

	/**
	 * Treats consumer-bound positions as deliberate sizes: each distinct bound value re-anchors the
	 * primary panel's pixel width for preservation across container resizes, instead of clearing the
	 * anchor like {@link _pxAnchored}'s default rule does. For consumers whose persisted position is
	 * already an intentional size (e.g. a pixel-policy-driven pane), this keeps that pixel height
	 * held across unrelated resizes without requiring a fresh gesture after every remount or
	 * visibility toggle.
	 */
	@property({ type: Boolean, reflect: true })
	anchoredPosition = false;

	/** Layout orientation. `horizontal` splits left/right, `vertical` splits top/bottom. */
	@property({ reflect: true })
	orientation: 'horizontal' | 'vertical' = 'horizontal';

	/**
	 * Custom snap function. Returns a snapped percentage (0–100).
	 * Receives:
	 * - `pos` — the candidate position as a percentage (0–100).
	 * - `size` — the container's current pixel size along the orientation axis
	 *    (width for horizontal, height for vertical). Use this to express pixel-based
	 *    constraints, e.g. `const px = (pos / 100) * size`.
	 * - `source` — what triggered the snap: `'pointer'`, `'keyboard'`, or `'layout'` (resize,
	 *    orientation flip, or the initial measurement). Consumers may ignore it, or use it to
	 *    skip a gesture-only heuristic (e.g. a magnet-to-default window) that shouldn't apply
	 *    to a single small keyboard step.
	 *
	 * Called on pointer drag, keyboard navigation, container resize, and once on first
	 * measurement — so returning a pixel-clamped value is sufficient to enforce min/max
	 * in pixels even for the initial/restored position.
	 */
	@property({ attribute: false })
	snap: GlSplitPanelSnapFunction | undefined;

	/**
	 * Which panel maintains its pixel width on container resize.
	 * When unset, both panels scale proportionally.
	 * `start` — the start panel stays fixed, end panel absorbs resize.
	 * `end` — the end panel stays fixed, start panel absorbs resize.
	 * Also affects Enter key collapse direction.
	 */
	@property({ reflect: true })
	primary: 'start' | 'end' | undefined;

	/**
	 * Layout mode. `split` (default) lays the panels out side-by-side via CSS grid; resizing
	 * one redistributes space. `overlay` keeps the same drag/snap/percentage math but stacks
	 * the start panel on top of the end panel via absolute positioning, so the end panel always
	 * occupies the full container — useful when the start panel should float over the end
	 * (e.g. an auto-collapsing drawer).
	 */
	@property({ reflect: true })
	mode: 'split' | 'overlay' = 'split';

	/** Whether resizing is disabled. */
	@property({ type: Boolean, reflect: true })
	disabled = false;

	/** Opt-in animated glide on `.position` changes — normally a position change snaps instantly.
	 *  Set for a deliberate transition (e.g. a maximize release); leave unset for drag/keyboard, which
	 *  already move smoothly under the pointer/key and would otherwise fight the transition. Named
	 *  `animated` (attribute `animate`) — `animate` alone collides with `Element.prototype.animate`. */
	@property({ type: Boolean, attribute: 'animate', reflect: true })
	animated = false;

	/** The end panel overlays the entire container as a sticky STATE rather than a position write.
	 *  Purely visual — the grid tracks are untouched, so the start panel (e.g. the graph behind the
	 *  details pane) keeps its exact size and never reflows; `position` (and the cached pixel size)
	 *  stay untouched too, so restoring is exact even after resizes. Consumers should disable the
	 *  divider alongside this. */
	@property({ type: Boolean, reflect: true })
	maximized = false;

	/**
	 * Tracks the last-emitted closed state. `undefined` doubles as the "not yet seeded"
	 * sentinel — `emitClosedIfChanged` short-circuits until `connectedCallback` seeds the
	 * baseline, which prevents spurious mount-time events for the value the consumer just
	 * rendered (e.g. on first mount with `detailsVisible=false`, the initial `.position=100`
	 * binding would otherwise emit `closed:true` to a consumer that already knows).
	 */
	private _closedState: boolean | undefined;

	@query('.divider')
	private dividerEl!: HTMLElement;

	private get isHorizontal(): boolean {
		return this.orientation !== 'vertical';
	}

	/** Re-base `_size` and the cached primary pixels to the current orientation's axis, preserving the
	 *  divider percentage. Returns true when an orientation flip was reconciled (px-preservation across
	 *  axes is meaningless, so the percentage carries instead). */
	private reconcileOrientation(): boolean {
		// No-op until `connectedCallback` seeds the baseline (so the initial measure/snap isn't done
		// twice), and when the axis hasn't actually flipped.
		if (this._observedOrientation == null || this._observedOrientation === this.orientation) return false;

		const rect = this.getBoundingClientRect();
		const size = Math.round(this.isHorizontal ? rect.width : rect.height);
		if (size <= 0) return false;

		this._observedOrientation = this.orientation;
		this._size = size;
		// Re-clamp for the new axis (snap may be pixel-based) then re-cache, preserving the percentage.
		// No change event: a flip isn't a user gesture and the consumer drives persistence, so a snap
		// here must not masquerade as a deliberate resize.
		const snapped = this.applySnap(this._position, 'layout');
		if (snapped !== this._position) {
			this._position = snapped;
			this.requestUpdate();
		}
		this.updateCachedPrimaryPx();
		return true;
	}

	/** Update the cached pixel width of the primary panel from the current position and size. */
	private updateCachedPrimaryPx(): void {
		if (this._size <= 0) return;

		if (this.primary === 'end') {
			this._cachedPrimaryPx = ((100 - this._position) / 100) * this._size;
		} else {
			this._cachedPrimaryPx = (this._position / 100) * this._size;
		}
	}

	override connectedCallback(): void {
		super.connectedCallback?.();
		this._resizeObserver = new ResizeObserver(entries => {
			const rect = entries[0].contentRect;
			const size = Math.round(this.isHorizontal ? rect.width : rect.height);
			// Ignore zero-size measurements (e.g. when the host is `display: none`). Recomputing
			// `_position` against a 0 size collapses it to 0 or 100 via division-by-zero clamp,
			// emits a spurious change event that persists corrupted state, and causes a one-frame
			// flash of the collapsed position when the element is re-shown.
			if (size === 0) return;

			// An orientation flip changes which axis `size` measures; re-base the cache to keep the
			// divider's percentage rather than px-preserving across axes. (No-op for fixed-orientation
			// splits like the sidebar/minimap.)
			if (this.reconcileOrientation()) return;

			if (size !== this._size) {
				const oldPos = this._position;
				this._size = size;

				// When a primary panel is set AND the cached width came from a deliberate user
				// resize, maintain its pixel width across the resize.
				if (this.primary && this._cachedPrimaryPx > 0 && this._pxAnchored) {
					const raw =
						this.primary === 'end'
							? clampPosition(100 - (this._cachedPrimaryPx / size) * 100)
							: clampPosition((this._cachedPrimaryPx / size) * 100);
					// Apply snap for visual constraints but DON'T update the cache —
					// this preserves the intended pixel width for when the container grows back.
					const snapped = this.applySnap(raw, 'layout');
					// A resize is not a user gesture — the container changed shape, the user
					// didn't ask to close the panel. If snap would transition open → closed,
					// refuse and keep the unsnapped raw position (still clamped 0–100, still
					// honors the cached pixel width). User-driven paths (pointer/keyboard/
					// setter) still honor close-snap because they don't go through this branch.
					const wasClosed = this._closedState === true;
					this._position = !wasClosed && this.computeClosed(snapped) ? raw : snapped;
				} else if (this.primary) {
					// Not anchored — the cached pixel width may be a transient mid-layout
					// measurement (e.g. seeded on reload before the container settled), not a
					// user's intended size. Let the percentage ride the resize instead of
					// fossilizing it, and refresh the cache so it tracks the new size.
					this.updateCachedPrimaryPx();
				}
				// No primary: position stays the same percentage → proportional scaling

				// A container resize is NOT a user gesture: hold the primary panel's pixel width by
				// updating `_position` (→ `--_start-size` via `willUpdate`) but DON'T emit
				// `gl-split-panel-change`. Emitting makes consumers persist the resize-adjusted
				// percentage, which then feeds `.position` back into the setter and overwrites
				// `_cachedPrimaryPx` — corrupting the very pixel width this branch preserves when snap
				// clamps mid-resize (the panel then can't restore its width once the container grows
				// back). Drag/keyboard still emit via their own paths; a closed transition can't happen
				// here (refused above), so no closed-change is owed either.
				if (this._position !== oldPos) {
					this.requestUpdate();
				}
			}
		});
		void this.updateComplete.then(() => {
			// This continuation runs a microtask later, by which point the panel may already have
			// disconnected — `disconnectedCallback` clears the observer, so the non-null assertion this
			// replaces threw `undefined.observe` on a connect/disconnect inside one update cycle. Nothing
			// below (observing, seeding size/closed state, re-snapping) means anything for a detached
			// panel, so bail rather than guard each step.
			if (this._resizeObserver == null) return;

			this._resizeObserver.observe(this);
			const rect = this.getBoundingClientRect();
			this._size = Math.round(this.isHorizontal ? rect.width : rect.height);
			this._observedOrientation = this.orientation;
			// Seed initial closed state so transition-detection has a baseline. Setting it to
			// a non-undefined value also flips the position setter's "not seeded" gate, so
			// subsequent programmatic updates emit transitions. Without a `primary` there is
			// no closed edge; seed as `false` to unlock the gate while keeping the setter's
			// `computeClosed` always returning `false` (no transitions will ever fire).
			this._closedState = this.primary != null ? this.computeClosed(this._position) : false;
			// Anchored-position consumers treat their bound value as deliberate — anchor it now that
			// the size is known, so the very first container resize preserves pixels. Without this the
			// anchor only engages on a later distinct bound value (the setter skips anchoring while
			// `_size` is still 0 during initial property setup), leaving the mount-time position riding
			// resizes as a percentage.
			if (this.anchoredPosition) {
				this._pxAnchored = true;
			}
			// Re-apply snap now that container size is known so pixel-aware snap
			// functions can clamp initial position (from restored/default percentage).
			const snapped = this.applySnap(this._position, 'layout');
			if (snapped !== this._position) {
				this._position = snapped;
				this.emitChange();
			}
			this.updateCachedPrimaryPx();
			this.requestUpdate();
		});
	}

	override disconnectedCallback(): void {
		super.disconnectedCallback?.();
		this._resizeObserver?.disconnect();
		this._resizeObserver = undefined;
		this._dragAc?.abort();
		this._dragAc = undefined;
	}

	/** Re-applies the snap policy to the current position (source 'layout'), e.g. after slotted
	 *  content changed the constraints a custom snap function derives. Non-persisting, like a resize
	 *  — does NOT update the cached pixel width, and refuses an open→closed transition (mirrors the
	 *  ResizeObserver's pixel-anchored branch in `connectedCallback`). */
	refreshSnap(): void {
		if (this._size <= 0) return;

		const snapped = this.applySnap(this._position, 'layout');
		if (snapped === this._position) return;

		const wasClosed = this._closedState === true;
		if (!wasClosed && this.computeClosed(snapped)) return;

		this._position = snapped;
		this.requestUpdate();
	}

	protected override willUpdate(): void {
		// Maximize no longer touches the track sizes — the [maximized] CSS overlays the end panel
		// across the container instead, leaving the start panel's layout (and anything rendering
		// inside it) completely unaffected.
		this.style.setProperty('--_start-size', `${this._position}%`);
	}

	protected override updated(): void {
		// A resize-driven flip's ResizeObserver fires before this render applies the new orientation,
		// and a flip with no container-size change never fires it at all — reconcile here so the cache
		// is re-based to the new axis regardless. No-ops once the orientation is already reconciled.
		this.reconcileOrientation();
	}

	override render() {
		return html`
			<slot name="start" part="start" class="start"></slot>

			<div
				part="divider"
				class="divider"
				tabindex=${this.disabled ? -1 : 0}
				role="separator"
				aria-orientation=${this.orientation}
				aria-valuenow=${Math.max(0, Math.min(100, Math.round(this._position)))}
				aria-valuemin="0"
				aria-valuemax="100"
				aria-label=${l10n.t('Resize')}
				@keydown=${this.handleKeyDown}
				@pointerdown=${this.handlePointerDown}
			>
				<slot name="divider"></slot>
			</div>

			<slot name="end" part="end" class="end"></slot>
		`;
	}

	private applySnap(pos: number, source: GlSplitPanelSnapSource): number {
		if (this.snap) {
			return this.snap({ pos: pos, size: this._size, source: source });
		}
		return pos;
	}

	private emitChange(): void {
		this.dispatchEvent(
			new CustomEvent('gl-split-panel-change', {
				detail: { position: this._position },
			}),
		);
		this.emitClosedIfChanged();
	}

	/**
	 * Closed state is exact-edge: `primary='end'` → closed at 100, `primary='start'` → closed
	 * at 0. Snap functions are expected to land on the edge when the user drags a pane to hide
	 * it (e.g. `if (pos < min/2) return 0`). Without a `primary`, there's no dedicated panel
	 * to close, so no event is emitted.
	 */
	private computeClosed(pos: number): boolean {
		if (this.primary == null) return false;
		return this.primary === 'end' ? pos >= 100 : pos <= 0;
	}

	/**
	 * Emits `gl-split-panel-closed-change` only when the closed state transitions. The initial
	 * closed state is seeded (without emitting) in `connectedCallback` so consumers receive an
	 * event only for genuine user-driven transitions, not the value they just rendered.
	 */
	private emitClosedIfChanged(): void {
		if (this.primary == null) return;

		const closed = this.computeClosed(this._position);
		if (this._closedState === closed) return;

		this._closedState = closed;
		// Do NOT bubble — split-panels are legitimately nested (details > sidebar > minimap),
		// so bubbling would fire outer handlers for an inner split's transition, corrupting
		// unrelated visibility/position state. Listeners bind directly via `@event=` so they
		// fire regardless.
		this.dispatchEvent(
			new CustomEvent('gl-split-panel-closed-change', {
				detail: { closed: closed, position: this._position },
			}),
		);
	}

	private inlineOffsetPx(clientX: number, rect: DOMRect): number {
		return isRtl(this) ? rect.right - clientX : clientX - rect.left;
	}

	private handlePointerDown(e: PointerEvent): void {
		if (this.disabled || e.button !== 0) return;

		e.preventDefault();

		// Detect double-click from pointer events (dblclick is suppressed by preventDefault above)
		const now = e.timeStamp;
		if (now - this._lastPointerDownTime < 400) {
			this._lastPointerDownTime = 0;
			this.dispatchEvent(new CustomEvent('gl-split-panel-dblclick', { bubbles: true, composed: true }));
			return;
		}

		this._lastPointerDownTime = now;

		const horiz = this.isHorizontal;
		const rect = this.getBoundingClientRect();
		const clickPosPx = horiz ? this.inlineOffsetPx(e.clientX, rect) : e.clientY - rect.top;

		// Sync _position from actual visual position BEFORE setting [dragging],
		// because [dragging] may change CSS rules (e.g. removing fit-content) which
		// would re-layout the grid and change the divider position.
		const dividerRect = this.dividerEl.getBoundingClientRect();
		const dividerCenterPx = horiz
			? this.inlineOffsetPx(dividerRect.left + dividerRect.width / 2, rect)
			: dividerRect.top - rect.top + dividerRect.height / 2;
		const visualPos = clampPosition((dividerCenterPx / this._size) * 100);
		if (Math.abs(visualPos - this._position) > 1) {
			this._position = visualPos;
			this.updateCachedPrimaryPx();
			this._pxAnchored = true;
			// Sync the CSS variable immediately so the grid doesn't jump when
			// [dragging] removes fit-content and falls back to min(--_start-size, ...)
			this.style.setProperty('--_start-size', `${this._position}%`);
		}

		this.toggleAttribute('dragging', true);

		// A pointer can vanish between `pointerdown` and here (pen lift, touch cancel, synthetic
		// events) making `setPointerCapture` throw — an unguarded throw here would leave the panel
		// wedged in [dragging] with no listeners attached and no way to recover.
		try {
			this.dividerEl.setPointerCapture(e.pointerId);
		} catch {
			this.toggleAttribute('dragging', false);
			return;
		}

		this._dragAc?.abort();
		const ac = new AbortController();
		this._dragAc = ac;

		const dividerPosPx = (this._position / 100) * this._size;
		const offsetPx = clickPosPx - dividerPosPx;

		const onMove = (ev: PointerEvent) => {
			if (this._size <= 0) return;

			const rect = this.getBoundingClientRect();
			const posPx = (horiz ? this.inlineOffsetPx(ev.clientX, rect) : ev.clientY - rect.top) - offsetPx;
			const posPct = (posPx / this._size) * 100;
			this.position = this.applySnap(posPct, 'pointer');
			this._pxAnchored = true;
			this.emitChange();
		};

		const cleanup = () => {
			this.toggleAttribute('dragging', false);
			ac.abort();
			this._dragAc = undefined;

			this.dispatchEvent(
				new CustomEvent('gl-split-panel-drag-end', {
					detail: { position: this._position },
					bubbles: true,
					composed: true,
				}),
			);
		};

		this.dividerEl.addEventListener('pointermove', onMove, { passive: true, signal: ac.signal });
		this.dividerEl.addEventListener('lostpointercapture', cleanup, { signal: ac.signal });
	}

	private handleKeyDown(e: KeyboardEvent): void {
		if (this.disabled) return;

		const step = e.shiftKey ? 10 : 1;
		let newPos = this._position;
		let handled = true;
		const horiz = this.isHorizontal;
		const inlineStep = isRtl(this) ? -step : step;

		switch (e.key) {
			case 'ArrowLeft':
				if (horiz) {
					newPos -= inlineStep;
				} else {
					handled = false;
				}
				break;
			case 'ArrowRight':
				if (horiz) {
					newPos += inlineStep;
				} else {
					handled = false;
				}
				break;
			case 'ArrowUp':
				if (!horiz) {
					newPos -= step;
				} else {
					handled = false;
				}
				break;
			case 'ArrowDown':
				if (!horiz) {
					newPos += step;
				} else {
					handled = false;
				}
				break;
			case 'Home':
				newPos = 0;
				break;
			case 'End':
				newPos = 100;
				break;
			case 'Enter':
				if (this.primary === 'end') {
					if (this._position >= 100 && this._positionBeforeCollapse < 100) {
						newPos = this._positionBeforeCollapse;
					} else {
						this._positionBeforeCollapse = this._position;
						newPos = 100;
					}
				} else if (this._position <= 0 && this._positionBeforeCollapse > 0) {
					newPos = this._positionBeforeCollapse;
				} else {
					this._positionBeforeCollapse = this._position;
					newPos = 0;
				}
				break;
			default:
				handled = false;
				break;
		}

		if (handled) {
			e.preventDefault();
			this.position = this.applySnap(newPos, 'keyboard');
			this._pxAnchored = true;
			this.emitChange();
		}
	}
}

function clampPosition(value: number): number {
	return Math.max(0, Math.min(100, value));
}
