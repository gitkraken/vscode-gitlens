import type { LitElement, ReactiveController } from 'lit';
import { isRtl } from '@gitlens/utils/dom.js';
import type { GlSearchBox } from '../../shared/components/search/search-box.js';
import type { SearchRowWidths } from './utils/searchRowFold.utils.js';
import { resolveSearchRowFold } from './utils/searchRowFold.utils.js';

const measuringClass = 'titlebar__row--measuring';
const maxPasses = 4;

export class SearchRowFoldController implements ReactiveController {
	folded = false;
	compact = false;

	private readonly _host: LitElement;
	private readonly _options: { quickToggleCount(): number; resultsShowing(): boolean };
	private _observer: ResizeObserver | undefined;
	private _row: HTMLElement | undefined;
	private readonly _observed = new Set<Element>();
	private _inputsKey: string | undefined;
	private _quickToggles: { count: number; width: number } | undefined;
	private _fitting = false;
	private _refit = false;

	constructor(host: LitElement, options: { quickToggleCount(): number; resultsShowing(): boolean }) {
		this._host = host;
		this._options = options;
		host.addController(this);
	}

	hostConnected(): void {
		this._observer = new ResizeObserver(this.onResize);
		this._row = undefined;
		this._inputsKey = undefined;
	}

	hostUpdated(): void {
		this.syncRow();
		const row = this._row;
		if (row == null) return;

		this.observeMeasured(row);
		const key = this.getInputsKey(row);
		if (key === this._inputsKey) return;

		this._inputsKey = key;
		void this.fit();
	}

	hostDisconnected(): void {
		this._observer?.disconnect();
		this._observer = undefined;
		this._observed.clear();
		this._row = undefined;
	}

	private syncRow(): void {
		const observer = this._observer;
		if (observer == null) return;

		const row = this._host.renderRoot.querySelector<HTMLElement>('.titlebar__row--search') ?? undefined;
		if (row === this._row) return;

		observer.disconnect();
		this._observed.clear();
		this._row = row;
		this._inputsKey = undefined;
		if (row != null) {
			this.observe(this._host);
			this.observe(row);
		}
	}

	private observe(el: Element): void {
		if (this._observed.has(el)) return;

		this._observed.add(el);
		this._observer?.observe(el);
	}

	private observeMeasured(row: HTMLElement): void {
		const searchBox = row.querySelector('gl-search-box');
		const nav = searchBox?.shadowRoot?.querySelector('.search-navigation') ?? undefined;
		const group = row.querySelector(':scope > .titlebar__group');
		const measured = new Set<Element>(group != null ? [...group.children].filter(el => el !== searchBox) : []);
		if (nav != null) {
			measured.add(nav);
		}

		for (const el of this._observed) {
			if (el === this._host || el === row || measured.has(el)) continue;

			this._observer?.unobserve(el);
			this._observed.delete(el);
		}
		for (const el of measured) {
			this.observe(el);
		}
	}

	private getInputsKey(row: HTMLElement): string {
		const searchBox = row.querySelector('gl-search-box');
		return [
			this._options.quickToggleCount(),
			this._options.resultsShowing(),
			searchBox?.aiAllowed ?? false,
			searchBox?.naturalLanguage ?? false,
		].join('|');
	}

	private readonly onResize = (): void => {
		void this.fit();
	};

	private async fit(): Promise<void> {
		if (this._fitting) {
			this._refit = true;
			return;
		}

		this._fitting = true;
		try {
			let passes = 0;
			do {
				this._refit = false;
				await this.fitOnce();
				passes++;
			} while (this._refit && passes < maxPasses);
		} finally {
			this._fitting = false;
		}
	}

	private async fitOnce(): Promise<void> {
		const row = this._row;
		if (row == null) return;

		const searchBox = row.querySelector('gl-search-box');
		await Promise.all([searchBox?.updateComplete, row.querySelector('gl-graph-scope-popover')?.updateComplete]);
		if (this._row !== row || searchBox == null) return;

		// KEEP: measure the non-compact box; the decision must not depend on the current compact state
		const restoreCompact = searchBox.compact;
		if (restoreCompact) {
			searchBox.compact = false;
			await searchBox.updateComplete;
			await searchBox.shadowRoot?.querySelector('gl-search-input')?.updateComplete;
		}

		const widths = this._row === row ? this.measure(row, searchBox) : undefined;
		if (restoreCompact) {
			searchBox.compact = true;
		}
		if (this._row === row) {
			this.observeMeasured(row);
		}
		if (widths == null) return;

		const next = resolveSearchRowFold(widths, this._options.resultsShowing());
		if (next.folded === this.folded && next.compact === this.compact) return;

		this.folded = next.folded;
		this.compact = next.compact;
		this._host.requestUpdate();
	}

	private measure(row: HTMLElement, searchBox: GlSearchBox): SearchRowWidths | undefined {
		const group = row.querySelector<HTMLElement>(':scope > .titlebar__group');
		const toolbar = group?.querySelector<HTMLElement>(':scope > .button-group');
		const layout = toolbar?.querySelector<HTMLElement>(':scope > gl-graph-layout-popover');
		if (group == null || toolbar == null || layout == null) return undefined;

		// KEEP: the row and group grow with their content once it overflows; only the host is bounded by the view
		const hostRect = this._host.getBoundingClientRect();
		const groupRect = group.getBoundingClientRect();
		const inset = isRtl(this._host) ? hostRect.right - groupRect.right : groupRect.left - hostRect.left;
		const available = hostRect.width - 2 * inset;
		if (available <= 0) return undefined;

		const gap = parseFloat(getComputedStyle(group).columnGap) || 0;

		row.classList.add(measuringClass);
		try {
			let others = 0;
			for (const child of group.children) {
				if (child === searchBox || child === toolbar) continue;

				others += child.getBoundingClientRect().width;
			}

			const layoutButton = layout.getBoundingClientRect().width;
			const nav = searchBox.shadowRoot?.querySelector('.search-navigation');
			const resultControls =
				nav != null
					? nav.getBoundingClientRect().width + (parseFloat(getComputedStyle(searchBox).columnGap) || 0)
					: 0;

			return {
				available: available,
				gaps: gap * (group.children.length - 1),
				others: others,
				layoutButton: layoutButton,
				quickToggles: this.getQuickTogglesWidth(toolbar, layoutButton),
				searchBoxMin: searchBox.getBoundingClientRect().width,
				resultControls: resultControls,
			};
		} finally {
			row.classList.remove(measuringClass);
		}
	}

	private getQuickTogglesWidth(toolbar: HTMLElement, layoutButton: number): number {
		const count = this._options.quickToggleCount();
		const rendered = toolbar.querySelectorAll(':scope > gl-button').length;
		if (rendered > 0 && rendered === count) {
			const width = toolbar.getBoundingClientRect().width - layoutButton;
			this._quickToggles = { count: count, width: width };
			return width;
		}

		if (this._quickToggles?.count === count) return this._quickToggles.width;

		return count * layoutButton;
	}
}
