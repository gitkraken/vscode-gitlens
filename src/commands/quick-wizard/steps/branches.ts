import { l10n } from 'vscode';
import type { QuickInputButton, ThemeIcon } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { GitBranchReference } from '@gitlens/git/models/reference.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import type { BranchSortOptions } from '@gitlens/git/utils/sorting.js';
import { mapSettledBounded } from '@gitlens/utils/promise.js';
import { pad } from '@gitlens/utils/string.js';
import { GlyphChars } from '../../../constants.js';
import { revealBranch } from '../../../git/actions/branch.js';
import type { GlRepository } from '../../../git/models/repository.js';
import {
	getBranchLandedStatus,
	getMergedByGitReason,
	getMergedPullRequestReason,
} from '../../../git/utils/-webview/branch.landed.utils.js';
import { createQuickPickSeparator } from '../../../quickpicks/items/common.js';
import type { DirectiveQuickPickItem } from '../../../quickpicks/items/directive.js';
import { createDirectiveQuickPickItem, Directive } from '../../../quickpicks/items/directive.js';
import type { BranchQuickPickItem } from '../../../quickpicks/items/gitWizard.js';
import { createBranchQuickPickItem } from '../../../quickpicks/items/gitWizard.js';
import type { PruneEvidence, PruneEvidencePhase } from '../../git/branch/prune.utils.js';
import {
	getPruneCandidateKind,
	isLandedPruneEvidence,
	pendingPruneEvidence,
	reducePruneEvidence,
} from '../../git/branch/prune.utils.js';
import type {
	AsyncStepResultGenerator,
	PartialStepState,
	StepResultGenerator,
	StepsContext,
	StepSelection,
} from '../models/steps.js';
import { StepResultBreak } from '../models/steps.js';
import type { QuickPickStep } from '../models/steps.quickpick.js';
import { RevealInSideBarQuickInputButton, SelectMergedBranchesQuickInputButton } from '../quickButtons.js';
import {
	appendReposToTitle,
	canInputStepContinue,
	canPickStepContinue,
	canStepContinue,
	createInputStep,
	createPickStep,
} from '../utils/steps.utils.js';
import { getBranchesAndOrTags } from './references.js';

export async function getBranches(
	repos: GlRepository | GlRepository[],
	options?: {
		buttons?: QuickInputButton[];
		filter?: (b: GitBranch) => boolean;
		picked?: string | string[];
		sort?: BranchSortOptions;
	},
): Promise<BranchQuickPickItem[]> {
	return getBranchesAndOrTags(repos, ['branches'], {
		buttons: options?.buttons,
		filter: options?.filter != null ? { branches: options.filter } : undefined,
		picked: options?.picked,
		sort: options?.sort != null ? { branches: options.sort } : true,
	});
}

export async function* inputBranchNameStep<
	State extends PartialStepState & ({ repo: GlRepository } | { repos: GlRepository[] }),
	Context extends StepsContext<any> & { repos: GlRepository[]; showTags?: boolean },
>(
	state: State,
	context: Context,
	options?: { placeholder?: string; prompt?: string; title?: string; value?: string },
): AsyncStepResultGenerator<string> {
	const step = createInputStep({
		title: appendReposToTitle(options?.title ?? context.title, state, context),
		placeholder: options?.placeholder ?? l10n.t('Branch name'),
		value: options?.value,
		prompt: options?.prompt ?? l10n.t('Please provide a branch name'),
		canGoBack: context.steps?.canGoBack,
		validate: async (value: string | undefined): Promise<[boolean, string | undefined]> => {
			if (!value) return [false, undefined];

			value = value.trim();
			if (!value.length) return [false, l10n.t('Please enter a valid branch name')];

			if ('repo' in state) {
				const valid = await state.repo.git.refs.checkIfCouldBeValidBranchOrTagName(value);
				if (!valid) return [false, l10n.t("'{0}' isn't a valid branch name", value)];

				const alreadyExists = await state.repo.git.branches.getBranch(value);
				if (alreadyExists) return [false, l10n.t("A branch named '{0}' already exists", value)];

				return [true, undefined];
			}

			for (const repo of state.repos) {
				const valid = await repo.git.refs.checkIfCouldBeValidBranchOrTagName(value);
				if (!valid) return [false, l10n.t("'{0}' isn't a valid branch name", value)];

				const alreadyExists = await repo.git.branches.getBranch(value);
				if (alreadyExists) return [false, l10n.t("A branch named '{0}' already exists", value)];
			}

			return [true, undefined];
		},
	});

	const value: StepSelection<typeof step> = yield step;
	if (!canStepContinue(step, state, value) || !(await canInputStepContinue(step, state, value))) {
		return StepResultBreak;
	}

	return value;
}

export function* pickBranchStep<
	State extends PartialStepState & { repo: GlRepository },
	Context extends StepsContext<any> & { repos: GlRepository[]; showTags?: boolean },
>(
	state: State,
	context: Context,
	options?: { filter?: (b: GitBranch) => boolean; picked?: string | string[]; placeholder: string; title?: string },
): StepResultGenerator<GitBranchReference> {
	const items = getBranches(state.repo, {
		buttons: [RevealInSideBarQuickInputButton],
		filter: options?.filter,
		picked: options?.picked,
	}).then(branches =>
		!branches.length
			? [createDirectiveQuickPickItem(Directive.Back, true), createDirectiveQuickPickItem(Directive.Cancel)]
			: branches,
	);

	const step = createPickStep<BranchQuickPickItem>({
		title: appendReposToTitle(options?.title ?? context.title, state, context),
		placeholder: count => (!count ? l10n.t('No branches found in {0}', state.repo.name) : options?.placeholder),
		matchOnDetail: true,
		items: items,
		canGoBack: context.steps?.canGoBack,
		onDidClickItemButton: (_quickpick, button, { item }) => {
			if (button === RevealInSideBarQuickInputButton) {
				void revealBranch(item, { select: true, focus: false, expand: true });
			}
		},
		keys: ['right', 'alt+right', 'ctrl+right'],
		onDidPressKey: async (_quickpick, _key, { item }) => {
			await revealBranch(item, { select: true, focus: false, expand: true });
		},
	});

	const selection: StepSelection<typeof step> = yield step;
	return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
}

export function* pickBranchesStep<
	State extends PartialStepState & { repo: GlRepository },
	Context extends StepsContext<any> & { repos: GlRepository[]; showTags?: boolean },
>(
	state: State,
	context: Context,
	options?: {
		filter?: (b: GitBranch) => boolean;
		picked?: string | string[];
		placeholder: string;
		emptyPlaceholder?: string;
		sort?: BranchSortOptions;
		title?: string;
	},
): StepResultGenerator<GitBranchReference[]> {
	const items = getBranches(state.repo, {
		buttons: [RevealInSideBarQuickInputButton],
		filter: options?.filter,
		picked: options?.picked,
		sort: options?.sort,
	}).then(branches =>
		!branches.length
			? [createDirectiveQuickPickItem(Directive.Back, true), createDirectiveQuickPickItem(Directive.Cancel)]
			: branches,
	);

	const step = createPickStep<BranchQuickPickItem>({
		multiselect: true,
		title: appendReposToTitle(options?.title ?? context.title, state, context),
		placeholder: count =>
			!count
				? (options?.emptyPlaceholder ?? l10n.t('No branches found in {0}', state.repo.name))
				: options?.placeholder,
		matchOnDetail: true,
		items: items,
		canGoBack: context.steps?.canGoBack,
		onDidClickItemButton: (_quickpick, button, { item }) => {
			if (button === RevealInSideBarQuickInputButton) {
				void revealBranch(item, { select: true, focus: false, expand: true });
			}
		},
		keys: ['right', 'alt+right', 'ctrl+right'],
		onDidPressKey: async (_quickpick, _key, { item }) => {
			await revealBranch(item, { select: true, focus: false, expand: true });
		},
	});

	const selection: StepSelection<typeof step> = yield step;
	return canPickStepContinue(step, state, selection) ? selection.map(i => i.item) : StepResultBreak;
}

export function getPruneEvidenceText(evidence: PruneEvidence): string {
	switch (evidence.description) {
		case 'checking':
			return l10n.t('Checking whether it was merged…');
		case 'notKnownMerged':
			return l10n.t('Not known to be merged');
		case 'pullRequestMerged':
			return getMergedPullRequestReason(evidence.pullRequestId);
		case 'commitsInTarget':
			return getMergedByGitReason('commits', evidence.targetName);
		case 'changesInTarget':
			return getMergedByGitReason('changes', evidence.targetName);
	}
}

interface PruneRow {
	readonly branch: GitBranch;
	readonly item: BranchQuickPickItem;
	readonly baseDescription: string | undefined;
}

export function* pickPruneBranchesStep<
	State extends PartialStepState & { repo: GlRepository },
	Context extends StepsContext<any> & { repos: GlRepository[]; showTags?: boolean },
>(
	state: State,
	context: Context,
	options: {
		evidence: Map<string, PruneEvidence>;
		worktreesByBranch: Map<string, GitWorktree>;
		picked?: string[];
		placeholder: string;
		emptyPlaceholder: string;
		title?: string;
	},
): StepResultGenerator<GitBranchReference[]> {
	const { evidence, worktreesByBranch } = options;
	const container = context.container;
	const cancellation = new AbortController();
	const signal = cancellation.signal;

	const goneBranches: GitBranch[] = [];
	const keptBranches: GitBranch[] = [];
	const goneRows: PruneRow[] = [];
	const keptRows: PruneRow[] = [];
	let searching = false;
	let started = false;
	let renderScheduled = false;
	let step: QuickPickStep<BranchQuickPickItem>;

	const goneSeparator = createQuickPickSeparator<BranchQuickPickItem>(l10n.t('Branches'));
	const keptSeparator = createQuickPickSeparator<BranchQuickPickItem>(l10n.t('Merged — remote branch kept'));
	const lookingItem = createDirectiveQuickPickItem(Directive.Noop, false, {
		label: `$(loading~spin) \u00a0${l10n.t('Looking for merged branches…')}`,
	});

	const describe = (row: PruneRow): void => {
		const text = getPruneEvidenceText(evidence.get(row.branch.id) ?? pendingPruneEvidence);
		row.item.description = row.baseDescription ? `${text}${pad(GlyphChars.Dot, 2, 2)}${row.baseDescription}` : text;
	};

	const createRow = async (branch: GitBranch): Promise<PruneRow> => {
		const item = await createBranchQuickPickItem(branch, options.picked?.includes(branch.ref) ?? false, {
			buttons: [RevealInSideBarQuickInputButton],
			current: 'checkmark',
			ref: true,
			status: true,
			type: 'remote',
			worktree: worktreesByBranch.has(branch.id),
		});
		const row: PruneRow = { branch: branch, item: item, baseDescription: item.description };
		describe(row);
		return row;
	};

	const hasRows = (): boolean => goneRows.length !== 0 || keptRows.length !== 0;

	const compose = (): (DirectiveQuickPickItem | BranchQuickPickItem)[] => {
		const items: (DirectiveQuickPickItem | BranchQuickPickItem)[] = [];
		if (goneRows.length) {
			items.push(goneSeparator, ...goneRows.map(r => r.item));
		}
		if (keptRows.length) {
			items.push(keptSeparator, ...keptRows.map(r => r.item));
		}
		if (items.length) return items;

		return searching
			? [lookingItem]
			: [createDirectiveQuickPickItem(Directive.Back, true), createDirectiveQuickPickItem(Directive.Cancel)];
	};

	const getPlaceholder = (): string => (hasRows() || searching ? options.placeholder : options.emptyPlaceholder);

	const render = (selected?: readonly (DirectiveQuickPickItem | BranchQuickPickItem)[]): void => {
		const quickpick = step.quickpick;
		if (quickpick == null || signal.aborted) return;

		const items = compose();
		const active = quickpick.activeItems;
		selected ??= quickpick.canSelectMany ? quickpick.selectedItems : [];

		// KEEP: before `items` — the list reads the checkbox mode when its rows are rebuilt, in the same update
		const multiselect = hasRows();
		if (quickpick.canSelectMany !== multiselect) {
			quickpick.canSelectMany = multiselect;
		}
		quickpick.placeholder = getPlaceholder();

		step.items = items;
		quickpick.items = items;

		// KEEP: reassigning `items` rebuilds the list, which drops its focus and checks
		if (multiselect) {
			quickpick.activeItems = active.filter(i => items.includes(i));
			quickpick.selectedItems = selected.filter(i => items.includes(i));
		} else {
			quickpick.activeItems = items.filter(i => i.picked);
		}
	};

	const scheduleRender = (): void => {
		if (renderScheduled) return;

		renderScheduled = true;
		setTimeout(() => {
			renderScheduled = false;
			render();
		}, 0);
	};

	const check = async (branch: GitBranch, phase: PruneEvidencePhase): Promise<void> => {
		if (signal.aborted) return;

		let status;
		try {
			status = await getBranchLandedStatus(container, branch, {
				cachedOnly: phase === 'cachedOnly',
				cancellation: signal,
			});
		} catch {
			status = undefined;
		}
		if (signal.aborted) return;

		const previous = evidence.get(branch.id);
		const next = reducePruneEvidence(previous, status, branch.sha, phase);
		evidence.set(branch.id, next);
		if (next === previous) return;

		const goneRow = goneRows.find(r => r.branch === branch);
		if (goneRow != null) {
			describe(goneRow);
			scheduleRender();
			return;
		}

		if (!isLandedPruneEvidence(next)) return;

		const row = await createRow(branch);
		if (signal.aborted) return;

		keptRows.push(row);
		scheduleRender();
	};

	const run = async (): Promise<void> => {
		const pending = (branches: GitBranch[]): GitBranch[] =>
			branches.filter(b => evidence.get(b.id)?.state === 'pending');

		await mapSettledBounded(pending([...goneBranches, ...keptBranches]), 8, b => check(b, 'cachedOnly'));
		await mapSettledBounded(pending(goneBranches), 2, b => check(b, 'default'));
		await mapSettledBounded(pending(keptBranches), 4, b => check(b, 'default'));
		if (signal.aborted) return;

		searching = false;
		if (step.quickpick != null) {
			step.quickpick.busy = false;
		}
		render();
	};

	const items = (async () => {
		const result = await state.repo.git.branches.getBranches({
			filter: b => getPruneCandidateKind(b, worktreesByBranch.get(b.id)) != null,
			sort: { current: false, missingUpstream: true },
		});

		for (const branch of result.values) {
			const previous = evidence.get(branch.id);
			// KEEP: evidence only vouches for the tip it was checked against
			if (previous == null || (isLandedPruneEvidence(previous) && previous.sha !== branch.sha)) {
				evidence.set(branch.id, pendingPruneEvidence);
			}

			if (getPruneCandidateKind(branch, worktreesByBranch.get(branch.id)) === 'gone') {
				goneBranches.push(branch);
			} else {
				keptBranches.push(branch);
			}
		}

		searching = result.values.some(b => evidence.get(b.id)?.state === 'pending');

		goneRows.push(...(await Promise.all(goneBranches.map(createRow))));
		keptRows.push(
			...(await Promise.all(keptBranches.filter(b => isLandedPruneEvidence(evidence.get(b.id))).map(createRow))),
		);

		return compose();
	})();

	step = createPickStep<BranchQuickPickItem>({
		multiselect: true,
		title: appendReposToTitle(options.title ?? context.title, state, context),
		placeholder: getPlaceholder,
		matchOnDetail: true,
		items: items,
		canGoBack: context.steps?.canGoBack,
		additionalButtons: [SelectMergedBranchesQuickInputButton],
		onDidActivate: quickpick => {
			if (started) return;

			started = true;

			quickpick.keepScrollPosition = true;
			quickpick.onDidHide(() => {
				if (!step.frozen) {
					cancellation.abort();
				}
			});

			// KEEP: the base turns multi-select on only for more than one row at open, but rows can be appended later
			if (hasRows() && !quickpick.canSelectMany) {
				render(quickpick.items.filter(i => i.picked));
			}

			if (searching) {
				quickpick.busy = true;
				void run();
			}
		},
		onDidClickButton: (quickpick, button) => {
			if (button !== SelectMergedBranchesQuickInputButton || !quickpick.canSelectMany) return;

			const landed = [...goneRows, ...keptRows]
				.filter(r => isLandedPruneEvidence(evidence.get(r.branch.id)))
				.map(r => r.item);
			if (!landed.length) return;

			quickpick.selectedItems = [...new Set([...quickpick.selectedItems, ...landed])];
		},
		onDidClickItemButton: (_quickpick, button, { item }) => {
			if (button === RevealInSideBarQuickInputButton) {
				void revealBranch(item, { select: true, focus: false, expand: true });
			}
		},
		keys: ['right', 'alt+right', 'ctrl+right'],
		onDidPressKey: async (_quickpick, _key, { item }) => {
			await revealBranch(item, { select: true, focus: false, expand: true });
		},
	});

	let selection: StepSelection<typeof step>;
	try {
		selection = yield step;
	} finally {
		cancellation.abort();
	}

	return canPickStepContinue(step, state, selection) ? selection.map(i => i.item) : StepResultBreak;
}

export function* pickOrResetBranchStep<
	State extends PartialStepState & { repo: GlRepository },
	Context extends StepsContext<any> & { repos: GlRepository[]; showTags?: boolean },
>(
	state: State,
	context: Context,
	options?: {
		filter?: (b: GitBranch) => boolean;
		picked?: string | string[];
		placeholder: string;
		reset?: { label: string; description?: string; detail?: string; button?: { icon: ThemeIcon; tooltip: string } };
		title?: string;
	},
): StepResultGenerator<GitBranchReference | undefined> {
	const items = getBranches(state.repo, {
		buttons: [RevealInSideBarQuickInputButton],
		filter: options?.filter,
		picked: options?.picked,
	}).then(branches =>
		!branches.length
			? [createDirectiveQuickPickItem(Directive.Back, true), createDirectiveQuickPickItem(Directive.Cancel)]
			: [
					...(options?.reset
						? [
								createDirectiveQuickPickItem(Directive.Reset, false, {
									label: options.reset.label,
									description: options.reset.description,
									detail: options.reset.detail,
								}),
							]
						: []),
					...branches,
				],
	);

	const resetButton: QuickInputButton | undefined = options?.reset?.button
		? { iconPath: options?.reset.button.icon, tooltip: options?.reset.button?.tooltip }
		: undefined;
	let resetButtonClicked = false;

	const step = createPickStep<BranchQuickPickItem>({
		title: appendReposToTitle(options?.title ?? context.title, state, context),
		placeholder: count => (!count ? l10n.t('No branches found in {0}', state.repo.name) : options?.placeholder),
		matchOnDetail: true,
		items: items,
		canGoBack: context.steps?.canGoBack,
		additionalButtons: resetButton ? [resetButton] : [],
		onDidClickButton: (_quickpick, button) => {
			if (button === resetButton) {
				resetButtonClicked = true;
				return true;
			}
			return false;
		},
		onDidClickItemButton: (_quickpick, button, { item }) => {
			if (button === RevealInSideBarQuickInputButton) {
				void revealBranch(item, { select: true, focus: false, expand: true });
			}
		},
		keys: ['right', 'alt+right', 'ctrl+right'],
		onDidPressKey: async (_quickpick, _key, { item }) => {
			await revealBranch(item, { select: true, focus: false, expand: true });
		},
	});

	const selection: StepSelection<typeof step> = yield step;
	if (resetButtonClicked) return undefined;

	return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
}
