import type { MessageItem, Uri } from 'vscode';
import { l10n, ThemeIcon, window } from 'vscode';
import { BranchError, WorktreeDeleteError } from '@gitlens/git/errors.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import { GitWorktree } from '@gitlens/git/models/worktree.js';
import { getBranchNameAndRemote } from '@gitlens/git/utils/branch.utils.js';
import { getNumericFormat } from '@gitlens/utils/date.js';
import { Logger } from '@gitlens/utils/logger.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type { Container } from '../../../container.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { getReferenceFromBranch } from '../../../git/utils/-webview/reference.utils.js';
import { showGitErrorMessage } from '../../../messages.js';
import { createQuickPickSeparator } from '../../../quickpicks/items/common.js';
import type { ConfirmToggleQuickPickItem, DirectiveQuickPickItem } from '../../../quickpicks/items/directive.js';
import {
	createConfirmToggleQuickPickItem,
	createDirectiveQuickPickItem,
	Directive,
} from '../../../quickpicks/items/directive.js';
import type { FlagsQuickPickItem } from '../../../quickpicks/items/flags.js';
import { createFlagsQuickPickItem } from '../../../quickpicks/items/flags.js';
import { revealInFileExplorer } from '../../../system/-webview/vscode.js';
import { exists } from '../../../system/-webview/vscode/uris.js';
import { getWorkspaceFriendlyPath } from '../../../system/-webview/vscode/workspaces.js';
import type {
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
import { ensureAccessStep } from '../../quick-wizard/steps/access.js';
import { canSkipRepositoryPick, pickRepositoryStep } from '../../quick-wizard/steps/repositories.js';
import { pickWorktreesStep } from '../../quick-wizard/steps/worktrees.js';
import { StepsController } from '../../quick-wizard/stepsController.js';
import {
	appendReposToTitle,
	assertStepState,
	canPickStepContinue,
	confirmOptionsSeparatorLabel,
	createConfirmStep,
	refreshConfirmStepItems,
} from '../../quick-wizard/utils/steps.utils.js';
import type { WorktreeContext } from '../worktree.js';

const Steps = {
	PickRepo: 'worktree-delete-pick-repo',
	EnsureAccess: 'worktree-delete-ensure-access',
	PickWorktrees: 'worktree-delete-pick-worktrees',
	Confirm: 'worktree-delete-confirm',
} as const;
type StepNames = (typeof Steps)[keyof typeof Steps];
export type WorktreeDeleteStepNames = StepNames;

type Context = WorktreeContext<StepNames> & {
	/** Whether the confirm step's pre-flight dirty check had settled (its notice had its chance to render) before the user accepted */
	dirtyCheckSettledBeforeConfirm?: boolean;
	/** Worktree URIs whose pre-flight dirty check failed, so the notice couldn't speak for them */
	dirtyCheckFailedUris?: Set<string>;
};

type Flags = '--force' | '--delete-branches' | '--delete-upstreams';
interface State<Repo = string | GlRepository> {
	repo: Repo;
	uris: Uri[];
	flags: Flags[];

	/** Entered from branch delete/prune -- pre-checks Delete Branch(es) and uses branch-first copy */
	fromBranchDelete?: 'delete' | 'prune';
	reason?: string;
	overrides?: {
		title?: string;
	};
}
export type WorktreeDeleteState = State;

export interface WorktreeDeleteGitCommandArgs {
	readonly command: 'worktree-delete';
	confirm?: boolean;
	state?: Partial<State>;
}

export class WorktreeDeleteGitCommand extends QuickCommand<State> {
	constructor(container: Container, args?: WorktreeDeleteGitCommandArgs) {
		super(container, 'worktree-delete', 'delete', l10n.t('Delete Worktrees'), {
			description: l10n.t('deletes the specified worktrees'),
		});

		this.initialState = { confirm: args?.confirm, flags: [], ...args?.state };
	}

	override get canSkipConfirm(): boolean {
		return false;
	}

	protected createContext(context?: StepsContext<any>): Context {
		return {
			...context,
			container: this.container,
			repos: this.container.git.openRepositories,
			associatedView: this.container.views.worktrees,
			showTags: false,
			title: this.title,
		};
	}

	protected async *steps(state: PartialStepState<State>, context?: Context): StepGenerator {
		context ??= this.createContext();
		using steps = new StepsController<StepNames>(context, this);

		state.flags ??= [];

		while (!steps.isComplete) {
			// The pre-confirm steps need the entry title too -- a Community user deleting a branch with a
			// worktree sees the access gate before ever reaching the confirm
			context.title =
				state.overrides?.title ??
				(state.fromBranchDelete != null
					? this.getEntryTitle(state.fromBranchDelete, state.uris?.length === 1)
					: this.title);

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

			if (steps.isAtStepOrUnset(Steps.EnsureAccess)) {
				using step = steps.enterStep(Steps.EnsureAccess);

				const result = yield* ensureAccessStep(this.container, 'worktrees', state, context, step);
				if (result === StepResultBreak) {
					if (step.goBack() == null) break;
					continue;
				}
			}

			context.worktrees = (await state.repo.git.worktrees?.getWorktrees()) ?? [];

			if (steps.isAtStep(Steps.PickWorktrees) || !state.uris?.length) {
				using step = steps.enterStep(Steps.PickWorktrees);

				context.title = this.title;

				const result = yield* pickWorktreesStep(state, context, {
					// Can't delete the main or opened worktree
					excludeOpened: true,
					filter: wt => !wt.isDefault,
					includeStatus: true,
					picked: state.uris?.map(uri => uri.toString()),
					placeholder: l10n.t('Choose worktrees to delete'),
				});
				if (result === StepResultBreak) {
					state.uris = undefined!;
					if (step.goBack() == null) break;
					continue;
				}

				state.uris = result.map(w => w.uri);
			}

			context.title = this.title;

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

			const deleteBranches = state.flags.includes('--delete-branches');
			const deleteUpstreams = state.flags.includes('--delete-upstreams');
			// Confirmed up front via the Force toggle -- distinct from the mutable `force` below, which can
			// also become truthy through reactive escalation (a failed attempt asked and the user agreed)
			const forceConfirmed = state.flags.includes('--force');

			const branchesToDelete: GitBranch[] = [];

			for (const uri of state.uris) {
				let skipHasChangesPrompt = false;
				let succeeded: boolean;

				// `'locked'` escalates to a double `--force`, which is required to delete a locked worktree
				let force: boolean | 'locked' = forceConfirmed;
				const worktree = context.worktrees?.find(wt => wt.uri.toString() === uri.toString());

				while (true) {
					succeeded = false;

					try {
						// Force chosen at the confirm step already carries the notice's warning — but only if the
						// pre-flight dirty check actually surfaced before the user accepted; on a fast accept (or
						// reactive escalation below) verify here so uncommitted changes are never destroyed unwarned
						if (
							force &&
							(!forceConfirmed ||
								!context.dirtyCheckSettledBeforeConfirm ||
								context.dirtyCheckFailedUris?.has(uri.toString()))
						) {
							let hasChanges;
							let unverified = false;
							try {
								hasChanges =
									worktree != null ? await GitWorktree.hasWorkingChanges(worktree) : undefined;
							} catch {
								// A folder that's already gone has nothing to lose
								unverified = await exists(uri);
							}

							const warning = unverified
								? l10n.t(
										"Unable to check the worktree in '{0}' for uncommitted changes.\n\nIf it has any, deleting it will cause them to be FOREVER LOST.\nThis is IRREVERSIBLE!\n\nAre you sure you still want to delete it?",
										uri.fsPath,
									)
								: hasChanges
									? l10n.t(
											"The worktree in '{0}' has uncommitted changes.\n\nDeleting it will cause those changes to be FOREVER LOST.\nThis is IRREVERSIBLE!\n\nAre you sure you still want to delete it?",
											uri.fsPath,
										)
									: undefined;
							if (warning != null && !skipHasChangesPrompt) {
								const confirm: MessageItem = { title: l10n.t('Force Delete') };
								const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };
								const result = await window.showWarningMessage(
									warning,
									{ modal: true },
									confirm,
									cancel,
								);

								if (result !== confirm) break;
							}
						}

						await state.repo.git.worktrees?.deleteWorktree(uri, { force: force });
						succeeded = true;
					} catch (ex) {
						if (WorktreeDeleteError.is(ex)) {
							if (ex.details.reason === 'defaultWorkingTree') {
								void window.showErrorMessage(l10n.t('Cannot delete the default worktree.'));
								break;
							}

							if (ex.details.reason === 'directoryNotEmpty') {
								// Force already told us to proceed without interruption -- the notice warned up front
								if (forceConfirmed) {
									succeeded = true;
									break;
								}

								const openFolder: MessageItem = { title: l10n.t('Open Folder') };
								const confirm: MessageItem = { title: l10n.t('OK'), isCloseAffordance: true };
								const result = await window.showErrorMessage(
									l10n.t(
										"Unable to fully clean up the delete worktree in '{0}' because the folder is not empty.",
										uri.fsPath,
									),
									{ modal: true },
									openFolder,
									confirm,
								);

								if (result === openFolder) {
									void revealInFileExplorer(uri);
								}

								succeeded = true;
								break;
							}

							// Handled before the `!force` check below, because a single `--force` can't delete a
							// locked worktree -- it takes a double `--force`, so this must escalate even when forcing
							if (ex.details.reason === 'locked') {
								// Already double-forced and it's still locked, so there's nothing left to escalate to
								if (force !== 'locked') {
									const confirm: MessageItem = { title: l10n.t('Force Delete') };
									const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };
									const result = await window.showWarningMessage(
										ex.details.lockReason
											? l10n.t(
													"Unable to delete worktree in '{0}' because it is locked.\n\nLock reason: {1}\n\nSomething may still be using this worktree. Forcibly deleting it could disrupt whatever locked it.\n\nWould you like to forcibly delete it?",
													uri.fsPath,
													ex.details.lockReason,
												)
											: l10n.t(
													"Unable to delete worktree in '{0}' because it is locked.\n\nSomething may still be using this worktree. Forcibly deleting it could disrupt whatever locked it.\n\nWould you like to forcibly delete it?",
													uri.fsPath,
												),
										{ modal: true },
										confirm,
										cancel,
									);

									if (result === confirm) {
										// If we were already forcing, the changes prompt (if any) has been answered -- don't re-ask on the retry
										skipHasChangesPrompt = force === true;
										force = 'locked';
										continue;
									}

									break;
								}
							} else if (!force) {
								const confirm: MessageItem = { title: l10n.t('Force Delete') };
								const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };
								const result = await window.showErrorMessage(
									ex.details.reason === 'uncommittedChanges'
										? l10n.t(
												"Unable to delete worktree because there are UNCOMMITTED changes in '{0}'.\n\nForcibly deleting it will cause those changes to be FOREVER LOST.\nThis is IRREVERSIBLE!\n\nWould you like to forcibly delete it?",
												uri.fsPath,
											)
										: l10n.t(
												"Unable to delete worktree in '{0}'.\n\nWould you like to try to forcibly delete it?",
												uri.fsPath,
											),
									{ modal: true },
									confirm,
									cancel,
								);

								if (result === confirm) {
									force = true;
									skipHasChangesPrompt = ex.details.reason === 'uncommittedChanges';
									continue;
								}

								break;
							}
						}

						void showGitErrorMessage(ex, l10n.t("Unable to delete worktree in '{0}'", uri.fsPath));
					}

					break;
				}

				if (succeeded && (deleteBranches || deleteUpstreams) && worktree?.branch) {
					branchesToDelete.push(worktree.branch);
				}
			}

			steps.markStepsComplete();

			for (const branch of branchesToDelete) {
				await this.deleteBranch(state.repo, branch, {
					force: forceConfirmed,
					deleteUpstream: deleteUpstreams,
					reason: state.reason,
				});
			}

			// Force is never sticky -- only the Additional Actions choices are remembered, and only when this
			// wasn't entered from branch delete (where Delete Branch is seeded on, not chosen by the user)
			if (state.fromBranchDelete == null) {
				await this.container.storage.storeWorkspace('gitComandPalette:worktreeDelete:actions', {
					branch: deleteBranches,
					upstream: deleteUpstreams,
				});
			}
		}

		return steps.isComplete ? undefined : StepResultBreak;
	}

	/** Deletes a worktree's checked-out branch (and, when requested, its upstream) directly via the same
	 *  ops branch-delete's execute uses -- not the branch GitCommand wizard, which would open a second
	 *  confirm step and can't run while this step's modals are still settling. */
	private async deleteBranch(
		repo: GlRepository,
		branch: GitBranch,
		options: { force: boolean; deleteUpstream: boolean; reason?: string },
	): Promise<void> {
		const [name, remote] = getBranchNameAndRemote(getReferenceFromBranch(branch));
		try {
			await repo.git.branches.deleteLocalBranch?.(name, { force: options.force });
			if (options.deleteUpstream && remote) {
				await repo.git.branches.deleteRemoteBranch?.(name, remote);
			}
		} catch (ex) {
			if (BranchError.is(ex, 'notFullyMerged')) {
				const confirm: MessageItem = { title: l10n.t('Delete Branch') };
				const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };
				const result = await window.showWarningMessage(
					l10n.t(
						"Unable to delete branch '{0}' as it is not fully merged. Do you want to delete it anyway?",
						name,
					),
					{ modal: true, detail: options.reason },
					confirm,
					cancel,
				);

				if (result === confirm) {
					try {
						await repo.git.branches.deleteLocalBranch?.(name, { force: true });
						if (options.deleteUpstream && remote) {
							await repo.git.branches.deleteRemoteBranch?.(name, remote);
						}
					} catch (ex) {
						Logger.error(ex, 'Delete Worktrees');
						void showGitErrorMessage(
							ex,
							BranchError.is(ex) ? undefined : l10n.t('Unable to force delete branch'),
						);
					}
				}

				return;
			}

			Logger.error(ex, 'Delete Worktrees');
			void showGitErrorMessage(ex, BranchError.is(ex) ? undefined : l10n.t('Unable to delete branch'));
		}
	}

	/** The wizard's title for how it was entered -- branch delete/prune hands both deletions here, so the
	 *  title names both. Prune keeps each verb on its own noun: `git worktree prune` means something else
	 *  entirely (cleaning stale worktree records), so "Prune Worktree" would actively mislead. */
	private getEntryTitle(mode: 'delete' | 'prune' | undefined, isSingleWorktree: boolean): string {
		if (mode === 'delete') {
			return isSingleWorktree ? l10n.t('Delete Branch & Worktree') : l10n.t('Delete Branches & Worktrees');
		}

		if (mode === 'prune') {
			return isSingleWorktree
				? l10n.t('Prune Branch & Delete Worktree')
				: l10n.t('Prune Branches & Delete Worktrees');
		}

		return isSingleWorktree ? l10n.t('Delete Worktree') : l10n.t('Delete Worktrees');
	}

	private *confirmStep(state: StepState<State<GlRepository>>, context: Context): StepResultGenerator<Flags[]> {
		const isSingleWorktree = state.uris.length === 1;
		context.title = this.getEntryTitle(state.fromBranchDelete, isSingleWorktree);

		const formattedWorktreeCount = getNumericFormat()(state.uris.length);

		const selectedWorktrees = state.uris
			.map(uri => context.worktrees?.find(wt => wt.uri.toString() === uri.toString()))
			.filter((wt): wt is GitWorktree => wt != null);
		// A missing upstream is still a non-null upstream (`missing: true`) -- offering to delete a remote
		// branch already known not to exist would just fail
		const canDeleteUpstreams = selectedWorktrees.some(
			wt => wt.branch?.upstream != null && !wt.branch.upstream.missing,
		);

		const stored = this.container.storage.getWorkspace('gitComandPalette:worktreeDelete:actions');

		// Force is never sticky and never seeded from storage -- only the Additional Actions choices are
		// remembered. Entering from branch delete pre-checks Delete Branch regardless of what's remembered,
		// since deleting the branch is the whole point of that entry -- the user can still uncheck it.
		let force = state.flags.includes('--force');
		let deleteBranches =
			state.fromBranchDelete != null || state.flags.includes('--delete-branches') || (stored?.branch ?? false);
		let deleteUpstreams =
			canDeleteUpstreams && (state.flags.includes('--delete-upstreams') || (stored?.upstream ?? false));

		// Folds the live toggle values into the mode row's flags and detail -- the accepted item's flags
		// are the whole contract with the delete loop above, so the list says what will actually happen.
		const buildItem = (): FlagsQuickPickItem<Flags> => {
			const flags: Flags[] = [];
			if (force) {
				flags.push('--force');
			}
			if (deleteBranches) {
				flags.push('--delete-branches');
			}
			if (deleteUpstreams) {
				flags.push('--delete-upstreams');
			}

			// Branch-first copy only while the branch is actually going to be deleted -- if the user unchecks
			// Delete Branch this falls back to the worktree-only wording, since the row has to say what will
			// actually happen
			const branchFirst = state.fromBranchDelete != null && deleteBranches;

			let label: string;
			if (branchFirst && state.fromBranchDelete === 'prune') {
				if (isSingleWorktree) {
					label = force
						? l10n.t('Force Prune Branch & Delete Worktree')
						: l10n.t('Prune Branch & Delete Worktree');
				} else {
					label = force
						? l10n.t('Force Prune Branches & Delete Worktrees')
						: l10n.t('Prune Branches & Delete Worktrees');
				}
			} else if (branchFirst) {
				if (isSingleWorktree) {
					label = force ? l10n.t('Force Delete Branch & Worktree') : l10n.t('Delete Branch & Worktree');
				} else {
					label = force ? l10n.t('Force Delete Branches & Worktrees') : l10n.t('Delete Branches & Worktrees');
				}
			} else if (isSingleWorktree) {
				label = force ? l10n.t('Force Delete Worktree') : l10n.t('Delete Worktree');
			} else {
				label = force ? l10n.t('Force Delete Worktrees') : l10n.t('Delete Worktrees');
			}

			// `GitWorktree.branch` is optional, so fall back to the worktree-first wording when there's no name
			const branchName = branchFirst && isSingleWorktree ? selectedWorktrees[0]?.branch?.name : undefined;

			let detail: string;
			if (branchName != null) {
				const worktreePath = getWorkspaceFriendlyPath(state.uris[0]);
				if (deleteUpstreams) {
					detail = force
						? l10n.t(
								'Will forcibly delete branch {0}, its upstream, and its worktree in $(folder) {1}, discarding uncommitted changes and any unmerged commits',
								branchName,
								worktreePath,
							)
						: l10n.t(
								'Will delete branch {0}, its upstream, and its worktree in $(folder) {1}',
								branchName,
								worktreePath,
							);
				} else {
					detail = force
						? l10n.t(
								'Will forcibly delete branch {0} and its worktree in $(folder) {1}, discarding uncommitted changes and any unmerged commits',
								branchName,
								worktreePath,
							)
						: l10n.t('Will delete branch {0} and its worktree in $(folder) {1}', branchName, worktreePath);
				}
			} else if (branchFirst && !isSingleWorktree) {
				if (deleteUpstreams) {
					detail = force
						? l10n.t(
								'Will forcibly delete {0} branches, their upstreams, and their worktrees, discarding uncommitted changes and any unmerged commits',
								formattedWorktreeCount,
							)
						: l10n.t(
								'Will delete {0} branches, their upstreams, and their worktrees',
								formattedWorktreeCount,
							);
				} else {
					detail = force
						? l10n.t(
								'Will forcibly delete {0} branches and their worktrees, discarding uncommitted changes and any unmerged commits',
								formattedWorktreeCount,
							)
						: l10n.t('Will delete {0} branches and their worktrees', formattedWorktreeCount);
				}
			} else if (isSingleWorktree) {
				const worktreePath = getWorkspaceFriendlyPath(state.uris[0]);
				if (deleteUpstreams) {
					detail = force
						? l10n.t(
								'Will forcibly delete worktree in $(folder) {0}, along with its branch and upstream, discarding uncommitted changes and any unmerged commits',
								worktreePath,
							)
						: l10n.t(
								'Will delete worktree in $(folder) {0}, along with its branch and upstream',
								worktreePath,
							);
				} else if (deleteBranches) {
					detail = force
						? l10n.t(
								'Will forcibly delete worktree in $(folder) {0}, along with its branch, discarding uncommitted changes and any unmerged commits',
								worktreePath,
							)
						: l10n.t('Will delete worktree in $(folder) {0}, along with its branch', worktreePath);
				} else {
					detail = force
						? l10n.t(
								'Will forcibly delete worktree in $(folder) {0}, even with uncommitted changes',
								worktreePath,
							)
						: l10n.t('Will delete worktree in $(folder) {0}', worktreePath);
				}
			} else if (deleteUpstreams) {
				detail = force
					? l10n.t(
							'Will forcibly delete {0} worktrees, along with their branches and upstreams, discarding uncommitted changes and any unmerged commits',
							formattedWorktreeCount,
						)
					: l10n.t(
							'Will delete {0} worktrees, along with their branches and upstreams',
							formattedWorktreeCount,
						);
			} else if (deleteBranches) {
				detail = force
					? l10n.t(
							'Will forcibly delete {0} worktrees, along with their branches, discarding uncommitted changes and any unmerged commits',
							formattedWorktreeCount,
						)
					: l10n.t('Will delete {0} worktrees, along with their branches', formattedWorktreeCount);
			} else {
				detail = force
					? l10n.t(
							'Will forcibly delete {0} worktrees, even with uncommitted changes',
							formattedWorktreeCount,
						)
					: l10n.t('Will delete {0} worktrees', formattedWorktreeCount);
			}

			return createFlagsQuickPickItem<Flags>(state.flags, flags, {
				label: label,
				description: force ? '--force' : undefined,
				detail: detail,
				picked: true,
			});
		};

		let items: FlagsQuickPickItem<Flags>[] = [buildItem()];

		let step: QuickPickStep<FlagsQuickPickItem<Flags> | DirectiveQuickPickItem>;

		const notices: DirectiveQuickPickItem[] = [];
		let dirtyCheckSettled = false;
		const dirtyCheckFailedUris = new Set<string>();

		interface Toggles {
			force?: ConfirmToggleQuickPickItem;
			deleteBranch?: ConfirmToggleQuickPickItem;
			deleteUpstream?: ConfirmToggleQuickPickItem;
		}
		// A mutable holder rather than separate variables so each toggle's `onDidChange` can reach its
		// siblings without forward-referencing a not-yet-declared `const` (an `eslint(no-use-before-define)`
		// build error) -- the `force` property is always populated below before `buildRows` is ever called.
		const toggles: Toggles = {};

		/** Every row the confirm step shows, minus the separator + Cancel that `createConfirmStep` appends. */
		const buildRows = (): (FlagsQuickPickItem<Flags> | DirectiveQuickPickItem)[] => [
			...notices,
			...items,
			createQuickPickSeparator(confirmOptionsSeparatorLabel),
			toggles.force!,
			...(toggles.deleteBranch != null
				? [
						createQuickPickSeparator<FlagsQuickPickItem<Flags> | DirectiveQuickPickItem>(
							l10n.t('Additional Actions'),
						),
						toggles.deleteBranch,
						...(toggles.deleteUpstream != null ? [toggles.deleteUpstream] : []),
					]
				: []),
		];

		toggles.force = createConfirmToggleQuickPickItem({
			label: force ? l10n.t('$(warning) Force') : l10n.t('Force'),
			detail: force
				? l10n.t('Delete even with uncommitted changes — the changes will be lost')
				: l10n.t('Delete even with uncommitted changes'),
			checked: force,
			onDidChange: item => {
				force = item.checked;
				item.label = force ? l10n.t('$(warning) Force') : l10n.t('Force');
				item.detail = force
					? l10n.t('Delete even with uncommitted changes — the changes will be lost')
					: l10n.t('Delete even with uncommitted changes');
				items = [buildItem()];
				refreshConfirmStepItems(step, buildRows());
			},
		});

		toggles.deleteBranch = createConfirmToggleQuickPickItem({
			label: isSingleWorktree ? l10n.t('Delete Branch') : l10n.t('Delete Branches'),
			detail: isSingleWorktree
				? l10n.t('Also delete the branch checked out in the worktree')
				: l10n.t('Also delete the branches checked out in the worktrees'),
			checked: deleteBranches,
			onDidChange: item => {
				deleteBranches = item.checked;
				if (!deleteBranches && toggles.deleteUpstream != null) {
					deleteUpstreams = false;
					toggles.deleteUpstream.checked = false;
					toggles.deleteUpstream.iconPath = new ThemeIcon('gitlens-checkbox-unchecked');
				}
				items = [buildItem()];
				refreshConfirmStepItems(step, buildRows());
			},
		});

		if (canDeleteUpstreams) {
			toggles.deleteUpstream = createConfirmToggleQuickPickItem({
				label: isSingleWorktree ? l10n.t('Delete Upstream') : l10n.t('Delete Upstreams'),
				detail: isSingleWorktree
					? l10n.t("Also delete the branch's upstream from the remote")
					: l10n.t("Also delete the branches' upstreams from their remotes"),
				checked: deleteUpstreams,
				onDidChange: item => {
					deleteUpstreams = item.checked;
					if (deleteUpstreams && toggles.deleteBranch != null) {
						deleteBranches = true;
						toggles.deleteBranch.checked = true;
						toggles.deleteBranch.iconPath = new ThemeIcon('gitlens-checkbox-checked');
					}
					items = [buildItem()];
					refreshConfirmStepItems(step, buildRows());
				},
			});
		}

		// Async pre-flight: check each selected worktree for uncommitted changes so Force's stakes are
		// visible before the user picks a mode, mirroring the conflict-notice pattern used elsewhere.
		if (state.uris.length) {
			void Promise.allSettled(
				state.uris.map(async uri => {
					const worktree = context.worktrees?.find(wt => wt.uri.toString() === uri.toString());
					if (worktree == null) return undefined;

					try {
						return (await GitWorktree.hasWorkingChanges(worktree)) ? worktree : undefined;
					} catch {
						dirtyCheckFailedUris.add(uri.toString());
						return undefined;
					}
				}),
			).then(results => {
				dirtyCheckSettled = true;

				const dirty = results.map(r => getSettledValue(r)).filter((wt): wt is GitWorktree => wt != null);

				if (dirty.length) {
					notices.splice(
						0,
						1,
						createDirectiveQuickPickItem(Directive.Noop, false, {
							label: l10n.t('Contains uncommitted changes'),
							iconPath: new ThemeIcon('warning'),
							detail: formatPlural(
								l10n.t(
									'{count, plural, one{{name} has uncommitted changes — enable Force to delete anyway} other{{count} worktrees have uncommitted changes — enable Force to delete anyway}}',
								),
								{ count: dirty.length, name: dirty[0].name },
							),
						}),
					);
				} else {
					// Fail open on a check error too -- no evidence of dirty state means no notice; a worktree
					// whose check failed is re-checked at execute time before a force delete
					notices.splice(0, notices.length);
				}

				refreshConfirmStepItems(step, buildRows());
			});

			notices.push(
				createDirectiveQuickPickItem(Directive.Noop, false, {
					label: l10n.t('$(loading~spin) \u00a0Checking Worktrees...'),
				}),
				createQuickPickSeparator(),
			);
		}

		let confirmTitle: string;
		if (state.fromBranchDelete === 'delete') {
			confirmTitle = isSingleWorktree
				? l10n.t('Confirm Delete Branch & Worktree')
				: l10n.t('Confirm Delete Branches & Worktrees');
		} else if (state.fromBranchDelete === 'prune') {
			confirmTitle = isSingleWorktree
				? l10n.t('Confirm Prune Branch & Delete Worktree')
				: l10n.t('Confirm Prune Branches & Delete Worktrees');
		} else {
			confirmTitle = isSingleWorktree ? l10n.t('Confirm Delete Worktree') : l10n.t('Confirm Delete Worktrees');
		}

		step = createConfirmStep(
			appendReposToTitle(confirmTitle, state, context),
			buildRows(),
			state.reason ?? confirmTitle,
		);

		const selection: StepSelection<typeof step> = yield step;
		context.dirtyCheckSettledBeforeConfirm = dirtyCheckSettled;
		context.dirtyCheckFailedUris = dirtyCheckFailedUris;

		return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
	}
}
