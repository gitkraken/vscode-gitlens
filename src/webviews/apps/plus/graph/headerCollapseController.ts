import type { LitElement, ReactiveController } from 'lit';
import type { GlLocationCapsule } from '../../shared/components/location-capsule.js';
import type { GitActionsButtons } from './actions/gitActionsButtons.js';
import type {
	HeaderCollapseSnapshot,
	HeaderCollapseState,
	HeaderCollapseTarget,
} from './utils/headerCollapse.utils.js';
import {
	fitHeaderCollapse,
	getHeaderCollapseCaps,
	headerCollapseSteps,
	headerCollapseWidthTolerance,
	isHeaderCollapseCacheStale,
	isHeaderCollapseLevelStale,
} from './utils/headerCollapse.utils.js';

interface HeaderCollapseTargets {
	readonly row: HTMLElement;
	readonly left: HTMLElement;
	readonly right: HTMLElement;
	readonly capsule: GlLocationCapsule | undefined;
	readonly actions: GitActionsButtons | undefined;
	readonly indicators: readonly HTMLElement[];
}

const squeezedClass = 'titlebar__row--squeezed';
const maxPasses = 4;

export class HeaderCollapseController implements ReactiveController {
	private readonly _host: LitElement;
	private _observer: ResizeObserver | undefined;
	private _targets: HeaderCollapseTargets | undefined;
	private _gap: number | undefined;
	private _available: number | undefined;
	private readonly _state: HeaderCollapseState = { level: 0, requiredByLevel: [] };
	private _settled: HeaderCollapseSnapshot | undefined;
	private _settledReading: number | undefined;
	private _fitting = false;
	private _refit = false;
	private _reobserveFrame: number | undefined;

	constructor(host: LitElement) {
		this._host = host;
		host.addController(this);
	}

	hostConnected(): void {
		this._observer = new ResizeObserver(this.onResize);
		this._targets = undefined;
		if (this._host.hasUpdated) {
			this.syncTargets();
		}
	}

	hostUpdated(): void {
		this.syncTargets();
		if (this._targets != null) {
			void this.refitOnContentChange(this._targets);
		}
	}

	hostDisconnected(): void {
		this._observer?.disconnect();
		this._observer = undefined;
		this._targets = undefined;
		if (this._reobserveFrame != null) {
			cancelAnimationFrame(this._reobserveFrame);
			this._reobserveFrame = undefined;
		}
	}

	private syncTargets(): void {
		const observer = this._observer;
		if (observer == null) return;

		const row = this._host.renderRoot.querySelector<HTMLElement>('.titlebar__row--wrap');
		const left = row?.firstElementChild;
		const right = row?.lastElementChild;
		if (row == null || !(left instanceof HTMLElement) || !(right instanceof HTMLElement) || left === right) return;

		const targets: HeaderCollapseTargets = {
			row: row,
			left: left,
			right: right,
			capsule: row.querySelector('gl-location-capsule') ?? undefined,
			actions: row.querySelector('gl-git-actions-buttons') ?? undefined,
			indicators: [
				...row.querySelectorAll<HTMLElement>('gl-graph-launchpad-indicator, gl-graph-account-indicator'),
			],
		};
		if (areSameTargets(this._targets, targets)) return;

		observer.disconnect();
		this._targets = targets;
		this._gap = undefined;
		this._state.requiredByLevel = [];
		this._settled = undefined;
		this._settledReading = undefined;
		this.applyLevel(targets);

		observer.observe(row);
		this.observeContent(targets);
	}

	private observeContent(targets: HeaderCollapseTargets): void {
		for (const el of [targets.left, targets.actions, targets.right]) {
			if (el != null) {
				this._observer?.observe(el);
			}
		}
	}

	private unobserveContent(targets: HeaderCollapseTargets): void {
		for (const el of [targets.left, targets.actions, targets.right]) {
			if (el != null) {
				this._observer?.unobserve(el);
			}
		}
	}

	private readonly onResize = (entries: readonly ResizeObserverEntry[]): void => {
		const targets = this._targets;
		if (targets == null) return;

		const rowEntry = entries.find(entry => entry.target === targets.row);
		if (rowEntry != null) {
			this._available = rowEntry.contentRect.width;
			void this.fit(targets);
			return;
		}

		if (
			this._settledReading != null &&
			Math.abs(this.readRequired(targets) - this._settledReading) <= headerCollapseWidthTolerance
		) {
			return;
		}

		// KEEP: unwatched until the next frame; resizing a watched element here is a ResizeObserver loop error
		this.unobserveContent(targets);
		void this.fit(targets).finally(() => this.scheduleReobserve(targets));
	};

	private scheduleReobserve(targets: HeaderCollapseTargets): void {
		if (this._reobserveFrame != null) {
			cancelAnimationFrame(this._reobserveFrame);
		}

		this._reobserveFrame = requestAnimationFrame(() => {
			this._reobserveFrame = undefined;
			if (this._targets !== targets) return;

			this.observeContent(targets);
		});
	}

	private async refitOnContentChange(targets: HeaderCollapseTargets): Promise<void> {
		if (this._settled == null) return;

		await this.settle(targets);
		if (this._targets !== targets || this._settled?.contentKey === readContentKey(targets)) return;

		this.unobserveContent(targets);
		void this.fit(targets).finally(() => this.scheduleReobserve(targets));
	}

	private async fit(targets: HeaderCollapseTargets): Promise<void> {
		if (this._fitting) {
			this._refit = true;
			return;
		}

		this._fitting = true;
		try {
			let passes = 0;
			do {
				this._refit = false;
				await this.fitOnce(targets);
				passes++;
			} while (this._refit && this._targets === targets && passes < maxPasses);
		} finally {
			this._fitting = false;
		}
	}

	private async fitOnce(targets: HeaderCollapseTargets): Promise<void> {
		const available = this._available;
		if (available == null || available <= 0 || this._targets !== targets) return;

		const { row, capsule } = targets;
		if (row.classList.contains(squeezedClass)) {
			row.classList.remove(squeezedClass);
		}

		const contentKey = readContentKey(targets);
		if (
			isHeaderCollapseCacheStale(this._settled, { contentKey: contentKey, reading: this.readRequired(targets) })
		) {
			this._state.requiredByLevel = [];
		}

		const measured = new Set<number>();
		let nameWidths: { repo: number; branch: number } | undefined;
		const getNameWidths = (): { repo: number; branch: number } =>
			(nameWidths ??= capsule?.measureNameWidths() ?? { repo: 0, branch: 0 });

		const fitted = await fitHeaderCollapse(this._state, available, {
			repoAbsorbs: deficit => {
				if (capsule == null || !capsule.multiRepo) return false;

				const { repo } = getNameWidths();
				return repo > 0 && !capsule.shouldFoldRepo(repo - deficit);
			},
			applyLevel: () => this.applyLevel(targets),
			measure: async () => {
				const required = await this.measureUncapped(targets);
				if (this._targets !== targets) return undefined;

				measured.add(this._state.level);
				return required;
			},
		});
		if (!fitted || this._targets !== targets) return;

		const caps = getHeaderCollapseCaps(this._state.requiredByLevel, this._state.level, available, getNameWidths);
		if (capsule != null) {
			capsule.repoMaxWidth = caps.repoMaxWidth;
			capsule.nameMaxWidth = caps.nameMaxWidth;
		}

		await this.settle(targets);
		if (this._targets !== targets) return;

		const reading = this.readRequired(targets);
		this._settled = { contentKey: contentKey, reading: reading };
		this._settledReading = reading;
		const { level, requiredByLevel } = this._state;
		if (isHeaderCollapseLevelStale(requiredByLevel, level, available, reading, measured.has(level))) {
			this._state.requiredByLevel = [];
			this._refit = true;
		}
		if (reading > available + headerCollapseWidthTolerance) {
			row.classList.add(squeezedClass);
			this._settledReading = this.readRequired(targets);
		}
	}

	private applyLevel(targets: HeaderCollapseTargets): void {
		for (const [index, step] of headerCollapseSteps.entries()) {
			for (const el of getStepElements(targets, step.target)) {
				el.toggleAttribute(step.attribute, index < this._state.level);
			}
		}
	}

	private async measureUncapped(targets: HeaderCollapseTargets): Promise<number> {
		const { capsule } = targets;
		if (capsule != null) {
			capsule.repoMaxWidth = undefined;
			capsule.nameMaxWidth = undefined;
		}

		await this.settle(targets);
		return this.readRequired(targets);
	}

	private async settle(targets: HeaderCollapseTargets): Promise<void> {
		for (const el of [targets.capsule, targets.actions]) {
			if (el == null) continue;

			for (let pass = 0; pass < maxPasses; pass++) {
				if (await el.updateComplete) break;
			}
		}
	}

	private readRequired(targets: HeaderCollapseTargets): number {
		this._gap ??= parseFloat(getComputedStyle(targets.row).columnGap) || 0;

		return (
			targets.left.getBoundingClientRect().width +
			(targets.actions?.getBoundingClientRect().width ?? 0) +
			targets.right.getBoundingClientRect().width +
			this._gap * 2
		);
	}
}

function readContentKey(targets: HeaderCollapseTargets): string {
	return `${targets.capsule?.layoutKey ?? ''}\n${targets.actions?.layoutKey ?? ''}`;
}

function getStepElements(targets: HeaderCollapseTargets, target: HeaderCollapseTarget): readonly HTMLElement[] {
	switch (target) {
		case 'actions':
			return targets.actions != null ? [targets.actions] : [];
		case 'capsule':
			return targets.capsule != null ? [targets.capsule] : [];
		case 'indicators':
			return targets.indicators;
	}
}

function areSameTargets(a: HeaderCollapseTargets | undefined, b: HeaderCollapseTargets): boolean {
	return (
		a != null &&
		a.row === b.row &&
		a.left === b.left &&
		a.right === b.right &&
		a.capsule === b.capsule &&
		a.actions === b.actions &&
		a.indicators.length === b.indicators.length &&
		a.indicators.every((el, index) => el === b.indicators[index])
	);
}
