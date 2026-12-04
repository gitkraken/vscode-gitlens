export type HeaderCollapseTarget = 'actions' | 'capsule' | 'indicators';

export interface HeaderCollapseStep {
	readonly target: HeaderCollapseTarget;
	readonly attribute: string;
}

export const headerCollapseSteps: readonly HeaderCollapseStep[] = [
	{ target: 'actions', attribute: 'hide-fetch' },
	{ target: 'actions', attribute: 'hide-force-push' },
	{ target: 'actions', attribute: 'short-label' },
	{ target: 'actions', attribute: 'no-label' },
	{ target: 'actions', attribute: 'no-counts' },
	{ target: 'capsule', attribute: 'changes-total' },
	{ target: 'capsule', attribute: 'repo-folded' },
	{ target: 'indicators', attribute: 'compact' },
];

export const headerCollapseMaxLevel = headerCollapseSteps.length;
export const headerCollapseRepoLevel = headerCollapseSteps.findIndex(step => step.attribute === 'repo-folded');

const maxFitPasses = 4 * (headerCollapseMaxLevel + 1);

export type HeaderCollapseAction = 'measure' | 'collapse' | 'expand' | 'probe' | 'done';

export interface HeaderCollapseCaps {
	repoMaxWidth?: number;
	nameMaxWidth?: number;
}

export interface HeaderCollapseState {
	level: number;
	requiredByLevel: (number | undefined)[];
}

export interface HeaderCollapseFitOptions {
	readonly repoAbsorbs: (deficit: number) => boolean;
	readonly applyLevel: (level: number) => void;
	readonly measure: () => Promise<number | undefined>;
}

export async function fitHeaderCollapse(
	state: HeaderCollapseState,
	available: number,
	options: HeaderCollapseFitOptions,
): Promise<boolean> {
	for (let pass = 0; pass < maxFitPasses; pass++) {
		const action = getHeaderCollapseAction(state.requiredByLevel, state.level, available, options.repoAbsorbs);
		if (action === 'done') return true;

		if (action !== 'measure') {
			state.level += action === 'collapse' ? 1 : -1;
			options.applyLevel(state.level);
		}
		if (action === 'expand' || (action === 'collapse' && state.requiredByLevel[state.level] != null)) continue;

		const required = await options.measure();
		if (required == null) return false;

		state.requiredByLevel[state.level] = required;
	}

	return true;
}

export function getHeaderCollapseAction(
	requiredByLevel: readonly (number | undefined)[],
	level: number,
	available: number,
	repoAbsorbs: (deficit: number) => boolean,
): HeaderCollapseAction {
	const current = requiredByLevel[level];
	if (current == null) return 'measure';

	if (current > available) {
		if (level === headerCollapseRepoLevel && repoAbsorbs(current - available)) return 'done';

		return level < headerCollapseMaxLevel ? 'collapse' : 'done';
	}

	if (level === 0) return 'done';

	const previous = requiredByLevel[level - 1];
	if (previous == null) return 'probe';
	if (previous <= available) return 'expand';
	if (level - 1 === headerCollapseRepoLevel && repoAbsorbs(previous - available)) return 'expand';

	return 'done';
}

export function getHeaderCollapseCaps(
	requiredByLevel: readonly (number | undefined)[],
	level: number,
	available: number,
	getNameWidths: () => { repo: number; branch: number },
): HeaderCollapseCaps {
	const current = requiredByLevel[level];
	if (current == null || current <= available) return {};

	const deficit = current - available;
	if (level === headerCollapseRepoLevel) {
		return { repoMaxWidth: Math.max(0, Math.floor(getNameWidths().repo - deficit)) };
	}
	if (level === headerCollapseMaxLevel) {
		return { nameMaxWidth: Math.max(0, Math.floor(getNameWidths().branch - deficit)) };
	}

	return {};
}
