import { l10n, window } from 'vscode';
import { TagError } from '@gitlens/git/errors.js';
import type { GitReference } from '@gitlens/git/models/reference.js';
import {
	getReferenceLabel,
	getReferenceNameWithoutRemote,
	isRevisionReference,
	isTagReference,
} from '@gitlens/git/utils/reference.utils.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { Container } from '../../../container.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { showGitErrorMessage } from '../../../messages.js';
import type { FlagsQuickPickItem } from '../../../quickpicks/items/flags.js';
import { createFlagsQuickPickItem } from '../../../quickpicks/items/flags.js';
import type {
	AsyncStepResultGenerator,
	PartialStepState,
	StepGenerator,
	StepResultGenerator,
	StepsContext,
	StepSelection,
	StepState,
} from '../../quick-wizard/models/steps.js';
import { StepResultBreak } from '../../quick-wizard/models/steps.js';
import type { QuickPickStep } from '../../quick-wizard/models/steps.quickpick.js';
import { QuickCommand } from '../../quick-wizard/quickCommand.js';
import { pickBranchOrTagStep } from '../../quick-wizard/steps/references.js';
import { canSkipRepositoryPick, pickRepositoryStep } from '../../quick-wizard/steps/repositories.js';
import { inputTagNameStep } from '../../quick-wizard/steps/tags.js';
import { StepsController } from '../../quick-wizard/stepsController.js';
import {
	appendReposToTitle,
	assertStepState,
	canInputStepContinue,
	canPickStepContinue,
	canStepContinue,
	createInputStep,
} from '../../quick-wizard/utils/steps.utils.js';
import type { TagContext } from '../tag.js';

const Steps = {
	PickRepo: 'tag-create-pick-repo',
	PickRef: 'tag-create-pick-ref',
	InputName: 'tag-create-input-name',
	InputMessage: 'tag-create-input-message',
	Confirm: 'tag-create-confirm',
} as const;
type StepNames = (typeof Steps)[keyof typeof Steps];
export type TagCreateStepNames = StepNames;

type Context = TagContext<StepNames>;

type Flags = '--force' | '-m';
interface State<Repo = string | GlRepository> {
	repo: Repo;
	reference: GitReference;
	name: string;
	message: string;
	flags: Flags[];
}
export type TagCreateState = State;

export interface TagCreateGitCommandArgs {
	readonly command: 'tag-create';
	confirm?: boolean;
	state?: Partial<State>;
}

export class TagCreateGitCommand extends QuickCommand<State> {
	constructor(container: Container, args?: TagCreateGitCommandArgs) {
		super(container, 'tag-create', 'create', l10n.t('Create Tag'), {
			description: l10n.t('creates a new tag'),
		});

		this.initialState = { confirm: args?.confirm, ...args?.state };
	}

	protected override get supportsSkipConfirmToggle(): boolean {
		return true;
	}

	protected createContext(context?: StepsContext<any>): Context {
		return {
			...context,
			container: this.container,
			repos: this.container.git.openRepositories,
			associatedView: this.container.views.tags,
			showTags: false,
			title: this.title,
		};
	}

	protected async *steps(state: PartialStepState<State>, context?: Context): StepGenerator {
		context ??= this.createContext();
		using steps = new StepsController<StepNames>(context);

		state.flags ??= [];

		while (!steps.isComplete) {
			context.title = this.title;

			if (steps.isAtStep(Steps.PickRepo) || state.repo == null || typeof state.repo === 'string') {
				// Skip the picker only when the sole available repo is the one requested
				if (canSkipRepositoryPick(context.repos, state.repo)) {
					[state.repo] = context.repos;
				} else {
					using step = steps.enterStep(Steps.PickRepo);

					const result = yield* pickRepositoryStep(state, context, step, { excludeWorktrees: true });
					if (result === StepResultBreak) {
						state.repo = undefined!;
						if (step.goBack() == null) break;
						continue;
					}

					state.repo = result;
				}
			}

			assertStepState<State<GlRepository>>(state);

			if (steps.isAtStep(Steps.PickRef) || state.reference == null) {
				using step = steps.enterStep(Steps.PickRef);

				const result = yield* pickBranchOrTagStep(state, context, {
					placeholder: ctx =>
						ctx.showTags
							? l10n.t('Choose a branch or tag to create the new tag from')
							: l10n.t('Choose a branch to create the new tag from'),
					picked: state.reference?.ref ?? (await state.repo.git.branches.getBranch())?.ref,
					title: l10n.t('Create Tag from'),
					value: isRevisionReference(state.reference) ? state.reference.ref : undefined,
				});
				if (result === StepResultBreak) {
					state.reference = undefined!;
					if (step.goBack() == null) break;
					continue;
				}

				state.reference = result;
			}

			if (steps.isAtStep(Steps.InputName) || state.name == null) {
				using step = steps.enterStep(Steps.InputName);

				const result = yield* inputTagNameStep(state, context, {
					prompt: l10n.t('Please provide a name for the new tag'),
					title: l10n.t(
						'Create Tag at {0}',
						getReferenceLabel(state.reference, {
							capitalize: true,
							icon: false,
						}),
					),
					value:
						state.name ?? // if it's not a tag, pre-fill the name
						(!isTagReference(state.reference) ? getReferenceNameWithoutRemote(state.reference) : undefined),
				});
				if (result === StepResultBreak) {
					state.name = undefined!;
					if (step.goBack() == null) break;
					continue;
				}

				state.name = result;
			}

			if (steps.isAtStep(Steps.InputMessage) || state.message == null) {
				using step = steps.enterStep(Steps.InputMessage);

				const result = yield* this.inputMessageStep(state, context);
				if (result === StepResultBreak) {
					state.message = undefined!;
					if (step.goBack() == null) break;
					continue;
				}

				state.message = result;
			}

			if (state.message.length && !state.flags.includes('-m')) {
				state.flags.push('-m');
			}

			if (!steps.isAtStepOrUnset(Steps.Confirm)) continue;

			const tagExists = (await state.repo.git.tags.getTag(state.name)) != null;

			if (tagExists || this.confirm(state.confirm)) {
				using step = steps.enterStep(Steps.Confirm);

				const result = yield* this.confirmStep(state, context, tagExists);
				if (result === StepResultBreak) {
					state.flags = [];
					if (step.goBack() == null) break;
					continue;
				}

				state.flags = result;
			}

			steps.markStepsComplete();

			try {
				await state.repo.git.tags.createTag?.(state.name, state.reference.ref, state.message, {
					force: state.flags.includes('--force'),
				});
			} catch (ex) {
				Logger.error(ex, 'Create Tag');

				if (TagError.is(ex, 'alreadyExists')) {
					void window.showWarningMessage(
						l10n.t("Unable to create tag '{0}'. A tag with that name already exists.", state.name),
					);
					return;
				}

				if (TagError.is(ex, 'invalidName')) {
					void window.showWarningMessage(
						l10n.t("Unable to create tag '{0}'. The tag name is invalid.", state.name),
					);
					return;
				}

				void showGitErrorMessage(ex, TagError.is(ex) ? undefined : l10n.t('Unable to create tag'));
			}
		}

		return steps.isComplete ? undefined : StepResultBreak;
	}

	private async *inputMessageStep(
		state: StepState<State<GlRepository>>,
		context: TagContext,
	): AsyncStepResultGenerator<string> {
		const step = createInputStep({
			title: appendReposToTitle(
				l10n.t('Create Tag at {0}', getReferenceLabel(state.reference, { capitalize: true, icon: false })),
				state,
				context,
			),
			placeholder: l10n.t('Please provide an optional message to annotate the tag'),
			value: state.message,
			prompt: l10n.t('Enter optional message'),
		});

		const value: StepSelection<typeof step> = yield step;

		if (!canStepContinue(step, state, value) || !(await canInputStepContinue(step, state, value))) {
			return StepResultBreak;
		}

		return value;
	}

	private *confirmStep(
		state: StepState<State<GlRepository>>,
		context: TagContext,
		tagExists: boolean,
	): StepResultGenerator<Flags[]> {
		const forceItem = createFlagsQuickPickItem<Flags>(
			state.flags,
			state.message.length !== 0 ? ['--force', '-m'] : ['--force'],
			{
				label: l10n.t('Force Create Tag'),
				description: `--force${state.message.length !== 0 ? ' -m' : ''}`,
				detail: tagExists
					? l10n.t('Will move the existing tag {0} to {1}', state.name, getReferenceLabel(state.reference))
					: l10n.t(
							'Will forcibly create a new tag named {0} at {1}',
							state.name,
							getReferenceLabel(state.reference),
						),
			},
		);

		const step: QuickPickStep<FlagsQuickPickItem<Flags>> = this.createConfirmStep(
			appendReposToTitle(l10n.t('Confirm Create Tag'), state, context),
			tagExists
				? [forceItem]
				: [
						createFlagsQuickPickItem<Flags>(state.flags, state.message.length !== 0 ? ['-m'] : [], {
							label: context.title,
							description: state.message.length !== 0 ? '-m' : '',
							detail: l10n.t(
								'Will create a new tag named {0} at {1}',
								state.name,
								getReferenceLabel(state.reference),
							),
						}),
						forceItem,
					],
			l10n.t('Confirm Create Tag'),
			undefined,
			tagExists ? { skipConfirmToggle: false } : undefined,
		);
		const selection: StepSelection<typeof step> = yield step;
		return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
	}
}
