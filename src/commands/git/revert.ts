import { l10n, QuickInputButtons, ThemeIcon, window } from 'vscode';
import { RevertError, SigningError } from '@gitlens/git/errors.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitLog } from '@gitlens/git/models/log.js';
import type { GitRevisionReference } from '@gitlens/git/models/reference.js';
import { getReferenceLabel } from '@gitlens/git/utils/reference.utils.js';
import { shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { Container } from '../../container.js';
import { showPausedOperationStatus } from '../../git/actions/pausedOperation.js';
import type { GlRepository } from '../../git/models/repository.js';
import { showGitErrorMessage } from '../../messages.js';
import type { QuickPickItemOfT } from '../../quickpicks/items/common.js';
import type { DirectiveQuickPickItem } from '../../quickpicks/items/directive.js';
import { createDirectiveQuickPickItem, Directive } from '../../quickpicks/items/directive.js';
import type { FlagsQuickPickItem } from '../../quickpicks/items/flags.js';
import { createFlagsQuickPickItem } from '../../quickpicks/items/flags.js';
import type { ViewsWithRepositoryFolders } from '../../views/viewBase.js';
import type {
	PartialStepState,
	StepGenerator,
	StepResult,
	StepResultGenerator,
	StepsContext,
	StepSelection,
	StepState,
} from '../quick-wizard/models/steps.js';
import { StepResultBreak } from '../quick-wizard/models/steps.js';
import type { QuickPickStep } from '../quick-wizard/models/steps.quickpick.js';
import { QuickCommand } from '../quick-wizard/quickCommand.js';
import { pickCommitsStep } from '../quick-wizard/steps/commits.js';
import { canSkipRepositoryPick, pickRepositoryStep } from '../quick-wizard/steps/repositories.js';
import { StepsController } from '../quick-wizard/stepsController.js';
import {
	appendReposToTitle,
	assertStepState,
	canPickStepContinue,
	createPickStep,
} from '../quick-wizard/utils/steps.utils.js';

const Steps = {
	PickRepo: 'revert-pick-repo',
	PickCommits: 'revert-pick-commits',
	PickMainline: 'revert-pick-mainline',
	Confirm: 'revert-confirm',
} as const;
type StepNames = (typeof Steps)[keyof typeof Steps];

interface Context extends StepsContext<StepNames> {
	repos: GlRepository[];
	associatedView: ViewsWithRepositoryFolders;
	cache: Map<string, Promise<GitLog | undefined>>;
	destination: GitBranch;
	title: string;
	commits?: GitCommit[];
	commitsFor?: GitRevisionReference[];
}

type Flags = '--edit' | '--no-edit';
interface State<Repo = string | GlRepository, Refs = GitRevisionReference | GitRevisionReference[]> {
	repo: Repo;
	references: Refs;
	flags: Flags[];
	mainline?: number;
}

export interface RevertGitCommandArgs {
	readonly command: 'revert';
	state?: Partial<State>;
}

export class RevertGitCommand extends QuickCommand<State> {
	constructor(container: Container, args?: RevertGitCommandArgs) {
		super(container, 'revert', 'revert', l10n.t('Revert'), {
			description: l10n.t(
				'undoes the changes of specified commits, by creating new commits with inverted changes',
			),
		});

		this.initialState = { confirm: true, ...args?.state };
	}

	override get canSkipConfirm(): boolean {
		return false;
	}

	private async execute(state: StepState<State<GlRepository, GitRevisionReference[]>>) {
		const refs = state.references.map(c => c.ref).reverse();

		const options: { editMessage?: boolean; mainline?: number } = {};
		if (state.mainline != null) {
			options.mainline = state.mainline;
		}

		if (state.flags.includes('--edit')) {
			options.editMessage = true;
		} else if (state.flags.includes('--no-edit')) {
			options.editMessage = false;
		}

		this.container.telemetry.sendEvent('gitCommand/run', { command: 'revert' });

		try {
			const result = await state.repo.git.ops?.revert(refs, options);
			if (result?.conflicted) {
				void window.showWarningMessage(
					l10n.t(
						'Unable to revert due to conflicts. Resolve the conflicts before continuing, or abort the revert.',
					),
				);
				void showPausedOperationStatus(this.container, state.repo.path, { source: { source: 'quick-wizard' } });
			}
		} catch (ex) {
			// Don't show an error message if the user intentionally aborted the revert
			if (RevertError.is(ex, 'aborted')) {
				Logger.debug(ex.message, 'Revert');
				return;
			}

			Logger.error(ex, 'Revert');

			if (RevertError.is(ex, 'uncommittedChanges') || RevertError.is(ex, 'wouldOverwriteChanges')) {
				void window.showWarningMessage(
					l10n.t(
						'Unable to revert. Your local changes would be overwritten. Please commit or stash your changes before trying again.',
					),
				);
				return;
			}

			if (RevertError.is(ex, 'alreadyInProgress')) {
				void window.showWarningMessage(
					l10n.t(
						'Unable to revert. A revert is already in progress. Continue or abort the current revert first.',
					),
				);
				void showPausedOperationStatus(this.container, state.repo.path, { source: { source: 'quick-wizard' } });
				return;
			}

			void showGitErrorMessage(
				ex,
				RevertError.is(ex) || SigningError.is(ex) ? undefined : l10n.t('Unable to revert'),
			);
		}
	}

	protected createContext(context?: StepsContext<any>): Context {
		return {
			...context,
			container: this.container,
			repos: this.container.git.openRepositories,
			associatedView: this.container.views.commits,
			cache: new Map<string, Promise<GitLog | undefined>>(),
			destination: undefined!,
			title: this.title,
		};
	}

	protected async *steps(state: PartialStepState<State>, context?: Context): StepGenerator {
		context ??= this.createContext();
		using steps = new StepsController<StepNames>(context, this);

		state.flags ??= [];

		if (state.references != null && !Array.isArray(state.references)) {
			state.references = [state.references];
		}

		while (!steps.isComplete) {
			context.title = this.title;

			if (steps.isAtStep(Steps.PickRepo) || state.repo == null || typeof state.repo === 'string') {
				// Skip the picker only when the sole available repo is the one requested
				if (canSkipRepositoryPick(context.repos, state.repo)) {
					[state.repo] = context.repos;
				} else {
					using step = steps.enterStep(Steps.PickRepo);

					const result = yield* pickRepositoryStep(state, context, step);
					if (result === StepResultBreak) {
						state.repo = undefined!;
						if (step.goBack() == null) break;
						continue;
					}

					state.repo = result;
				}
			}

			assertStepState<State<GlRepository>>(state);

			if (context.destination == null) {
				const branch = await state.repo.git.branches.getBranch();
				if (branch == null) break;

				context.destination = branch;
			}

			if (steps.isAtStep(Steps.PickCommits) || state.references == null || state.references.length === 0) {
				using step = steps.enterStep(Steps.PickCommits);

				const rev = context.destination.ref;

				let log = context.cache.get(rev);
				if (log == null) {
					log = state.repo.git.commits.getLog(rev, { merges: 'first-parent' });
					context.cache.set(rev, log);
				}

				const result: StepResult<GitRevisionReference[]> = yield* pickCommitsStep(state, context, {
					emptyItems: [
						createDirectiveQuickPickItem(Directive.Cancel, true, {
							label: l10n.t('OK'),
							detail: l10n.t('{0} has no commits', context.destination.name),
						}),
					],
					log: await log,
					onDidLoadMore: log => context.cache.set(rev, Promise.resolve(log)),
					placeholder: (context, log) =>
						!log?.commits.size
							? l10n.t('{0} has no commits', context.destination.name)
							: l10n.t('Choose commits to revert'),
					picked: state.references?.map(r => r.ref),
				});
				if (result === StepResultBreak) {
					state.references = undefined!;
					if (step.goBack() == null) break;
					continue;
				}

				state.references = result;
				state.mainline = undefined;
			}

			assertStepState<State<GlRepository, GitRevisionReference[]>>(state);

			if (context.commits == null || context.commitsFor !== state.references) {
				const references = state.references;
				const resolved = await Promise.all(
					references.map(async ref => {
						if (GitCommit.is(ref)) return ref;

						try {
							return await state.repo.git.commits.getCommit(ref.ref);
						} catch {
							return undefined;
						}
					}),
				);

				const unresolved = references.filter((_, i) => resolved[i] == null);
				if (unresolved.length) {
					void window.showErrorMessage(
						l10n.t(
							'Unable to revert. Could not find {0}',
							unresolved.map(r => getReferenceLabel(r, false)).join(', '),
						),
					);
					break;
				}

				context.commits = resolved.filter((c): c is GitCommit => c != null);
				context.commitsFor = references;
			}

			const commits = context.commits;
			const merges = commits.filter(c => c.parents.length > 1);
			if (!merges.length) {
				state.mainline = undefined;
			} else if (merges.length < commits.length) {
				state.mainline = 1;
			} else if (steps.isAtStep(Steps.PickMainline) || state.mainline == null) {
				using step = steps.enterStep(Steps.PickMainline);

				const { items, placeholder } = await this.getMainlineItems(state, commits, merges);

				const result = yield* this.pickMainlineStep(state, context, items, placeholder);
				if (result === StepResultBreak) {
					state.mainline = undefined;
					if (step.goBack() == null) break;
					continue;
				}

				state.mainline = result;
			}

			{
				using step = steps.enterStep(Steps.Confirm);

				const result = yield* this.confirmStep(state, context);
				if (result === StepResultBreak) {
					state.flags = [];
					if (step.goBack() == null) break;
					continue;
				}

				state.flags = result;
			}

			steps.markStepsComplete();
			void this.execute(state);
		}

		return steps.isComplete ? undefined : StepResultBreak;
	}

	private async getMainlineItems(
		state: StepState<State<GlRepository, GitRevisionReference[]>>,
		commits: GitCommit[],
		merges: GitCommit[],
	): Promise<{ items: QuickPickItemOfT<number>[]; placeholder: string }> {
		let items: QuickPickItemOfT<number>[];
		let placeholder: string;

		if (commits.length === 1 && merges.length === 1) {
			const [merge] = merges;
			items = await Promise.all(
				merge.parents.map(async (sha, index) => {
					const n = index + 1;

					const [parent, names] = await Promise.all([
						state.repo.git.commits.getCommit(sha).catch(() => undefined),
						state.repo.git.branches
							.getBranchesWithCommits([sha], undefined, { all: true, mode: 'pointsAt' })
							.catch(() => [] as string[]),
					]);

					const short = shortenRevision(sha);
					return {
						label: n === 1 ? l10n.t('Parent 1 (Target Branch)') : l10n.t('Parent {0} (Merged Branch)', n),
						description: names.length ? `${short} \u2022 ${names.join(', ')}` : short,
						detail: parent?.summary,
						picked: (state.mainline ?? 1) === n,
						item: n,
					};
				}),
			);
			placeholder =
				merge.parents.length > 2
					? l10n.t('Choose the parent to keep; changes from the other parents will be reverted')
					: l10n.t('Choose the parent to keep; changes from the other parent will be reverted');
		} else {
			const maxParent = Math.min(...merges.map(c => c.parents.length));

			items = [];
			for (let n = 1; n <= maxParent; n++) {
				items.push({
					label: l10n.t('Parent {0}', n),
					detail: l10n.t('Keeps parent {0} of each merge commit', n),
					picked: (state.mainline ?? 1) === n,
					item: n,
				});
			}
			placeholder = l10n.t('Choose the parent to keep for each merge commit');
		}

		return { items: items, placeholder: placeholder };
	}

	private *pickMainlineStep(
		state: StepState<State<GlRepository, GitRevisionReference[]>>,
		context: Context,
		items: QuickPickItemOfT<number>[],
		placeholder: string,
	): StepResultGenerator<number> {
		const step = createPickStep<QuickPickItemOfT<number>>({
			title: appendReposToTitle(l10n.t('Choose Parent to Keep'), state, context),
			placeholder: placeholder,
			matchOnDescription: true,
			items: items,
			buttons: [QuickInputButtons.Back],
		});
		const selection: StepSelection<typeof step> = yield step;
		return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
	}

	private *confirmStep(
		state: StepState<State<GlRepository, GitRevisionReference[]>>,
		context: Context,
	): StepResultGenerator<Flags[]> {
		const mainline = state.mainline != null ? ` -m ${state.mainline}` : '';
		const merges = context.commits?.filter(c => c.parents.length > 1) ?? [];

		const notices: DirectiveQuickPickItem[] = [];
		if (merges.length && merges.length < (context.commits?.length ?? 0)) {
			notices.push(
				createDirectiveQuickPickItem(Directive.Noop, false, {
					label: l10n.t('Keeping Parent 1'),
					detail: l10n.t('Only parent 1 can be used when reverting merge and non-merge commits together'),
					iconPath: new ThemeIcon('info'),
				}),
			);
		}

		if (state.mainline === 1) {
			notices.push(
				createDirectiveQuickPickItem(Directive.Noop, false, {
					label: l10n.t('Reverting a Merge Commit'),
					detail:
						merges.length > 1 || merges.some(c => c.parents.length > 2)
							? l10n.t(
									'Merging these branches again will not restore their changes; revert the revert first',
								)
							: l10n.t('Merging this branch again will not restore its changes; revert the revert first'),
					iconPath: new ThemeIcon('warning'),
				}),
			);
		}

		const step: QuickPickStep<DirectiveQuickPickItem | FlagsQuickPickItem<Flags>> = this.createConfirmStep(
			appendReposToTitle(l10n.t('Confirm Revert'), state, context),
			[
				createFlagsQuickPickItem<Flags>(state.flags, ['--no-edit'], {
					label: this.title,
					description: `--no-edit${mainline}`,
					detail: l10n.t('Will revert {0}', getReferenceLabel(state.references)),
				}),
				createFlagsQuickPickItem<Flags>(state.flags, ['--edit'], {
					label: l10n.t('Revert & Edit'),
					description: `--edit${mainline}`,
					detail: l10n.t('Will revert and edit {0}', getReferenceLabel(state.references)),
				}),
				...notices,
			],
			l10n.t('Confirm Revert'),
		);
		const selection: StepSelection<typeof step> = yield step;
		return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
	}
}
