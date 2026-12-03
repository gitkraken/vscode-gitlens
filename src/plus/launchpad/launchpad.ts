import type { CancellationToken, QuickPick, QuickPickItem } from 'vscode';
import { commands, l10n, QuickInputButtons, ThemeIcon, Uri } from 'vscode';
import { getStackedMergeCount } from '@gitlens/git/utils/pullRequest.utils.js';
import type { IntegrationIds } from '@gitlens/integrations/constants.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '@gitlens/integrations/constants.js';
import {
	ActionablePullRequestBuildStatusState,
	ActionablePullRequestReviewState,
} from '@gitlens/integrations/index.js';
import { getScopedCounter } from '@gitlens/utils/counter.js';
import { fromNow } from '@gitlens/utils/date.js';
import { some } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type {
	AsyncStepResultGenerator,
	PartialStepState,
	StepGenerator,
	StepResultGenerator,
	StepsContext,
	StepSelection,
	StepState,
} from '../../commands/quick-wizard/models/steps.js';
import { StepResultBreak } from '../../commands/quick-wizard/models/steps.js';
import {
	AddToMergeQueueQuickInputButton,
	ConnectIntegrationButton,
	FeedbackQuickInputButton,
	LaunchpadSettingsQuickInputButton,
	LearnAboutProQuickInputButton,
	MergeQuickInputButton,
	OpenLogsQuickInputButton,
	OpenOnAzureDevOpsQuickInputButton,
	OpenOnBitbucketQuickInputButton,
	OpenOnGitHubQuickInputButton,
	OpenOnGitLabQuickInputButton,
	OpenOnWebQuickInputButton,
	OpenWorktreeInNewWindowQuickInputButton,
	PinQuickInputButton,
	RefreshQuickInputButton,
	SnoozeQuickInputButton,
	UnpinQuickInputButton,
	UnsnoozeQuickInputButton,
} from '../../commands/quick-wizard/quickButtons.js';
import { QuickCommand } from '../../commands/quick-wizard/quickCommand.js';
import { ensureAccessStep } from '../../commands/quick-wizard/steps/access.js';
import { StepsController } from '../../commands/quick-wizard/stepsController.js';
import { getSteps } from '../../commands/quick-wizard/utils/quickWizard.utils.js';
import { canPickStepContinue, createPickStep } from '../../commands/quick-wizard/utils/steps.utils.js';
import { proBadge, urls } from '../../constants.js';
import type { LaunchpadTelemetryContext, Source, Sources, TelemetryEvents } from '../../constants.telemetry.js';
import type { Container } from '../../container.js';
import { AuthenticationError } from '../../errors.js';
import { formatCurrentUserDisplayName } from '../../git/utils/-webview/commit.utils.js';
import {
	createIntegrationErrorQuickPickItem,
	getOpenOnGitProviderQuickInputButtons,
} from '../../quickpicks/integrationPicker.js';
import type { QuickPickItemOfT } from '../../quickpicks/items/common.js';
import { createQuickPickItemOfT, createQuickPickSeparator } from '../../quickpicks/items/common.js';
import type { DirectiveQuickPickItem } from '../../quickpicks/items/directive.js';
import { createDirectiveQuickPickItem, Directive, isDirectiveQuickPickItem } from '../../quickpicks/items/directive.js';
import { createAsyncDebouncer } from '../../system/-webview/asyncDebouncer.js';
import { executeCommand } from '../../system/-webview/command.js';
import { configuration } from '../../system/-webview/configuration.js';
import { openUrl } from '../../system/-webview/vscode/uris.js';
import { buildAgentResolvedTelemetryData, resolveAgentFlow } from '../agents/agentPicker.js';
import { ensureIntegrationConnectAllowed } from '../integrations/utils/-webview/integration.utils.js';
import { getPullRequestMergeRoute } from '../integrations/utils/pullRequest.mergeQueue.utils.js';
import { findLaunchpadItem, getLaunchpadItemKey } from './launchpadIdentity.js';
import type { LaunchpadCategorizedResult, LaunchpadItem } from './launchpadProvider.js';
import {
	countLaunchpadItemGroups,
	getLaunchpadItemIdHash,
	groupAndSortLaunchpadItems,
	supportedLaunchpadIntegrations,
} from './launchpadProvider.js';
import type {
	LaunchpadAction,
	LaunchpadActionCategory,
	LaunchpadGroup,
	LaunchpadMergeQueuePullRequest,
} from './models/launchpad.js';
import {
	actionGroupMap,
	getLaunchpadMergeQueueStatus,
	launchpadGroupIconMap,
	launchpadGroupLabelMap,
	launchpadGroups,
} from './models/launchpad.js';
import { startReviewFromLaunchpadItemDetached } from './utils/-webview/startReview.utils.js';

export interface LaunchpadItemQuickPickItem extends QuickPickItem {
	readonly type: 'item';
	readonly item: LaunchpadItem;
	readonly group: LaunchpadGroup;

	searchModeEnabled?: never;
}

interface ConnectMoreIntegrationsQuickPickItem extends QuickPickItem {
	readonly type: 'integrations';
	readonly item?: never;
	readonly group?: never;

	searchModeEnabled?: never;
}

interface ToggleSearchModeQuickPickItem extends QuickPickItem {
	readonly type: 'searchMode';
	readonly item?: never;
	readonly group?: never;

	searchMode: boolean;
}

interface StartWorkQuickPickItem extends QuickPickItem {
	readonly type: 'startWork';
	readonly item?: never;
	readonly group?: never;

	searchModeEnabled?: never;
}

type LaunchpadQuickPickItem =
	| LaunchpadItemQuickPickItem
	| ConnectMoreIntegrationsQuickPickItem
	| ToggleSearchModeQuickPickItem
	| StartWorkQuickPickItem
	| DirectiveQuickPickItem;

function isConnectMoreIntegrationsItem(item: LaunchpadQuickPickItem): item is ConnectMoreIntegrationsQuickPickItem {
	return !isDirectiveQuickPickItem(item) && item?.type === 'integrations';
}

// function isLaunchpadItem(item: LaunchpadQuickPickItem): item is LaunchpadItemQuickPickItem {
// 	return !isDirectiveQuickPickItem(item) && item?.type === 'item';
// }

function isToggleSearchModeItem(item: LaunchpadQuickPickItem): item is ToggleSearchModeQuickPickItem {
	return !isDirectiveQuickPickItem(item) && item?.type === 'searchMode';
}

function isStartWorkItem(item: LaunchpadQuickPickItem): item is StartWorkQuickPickItem {
	return !isDirectiveQuickPickItem(item) && item?.type === 'startWork';
}

const connectMoreIntegrationsItem: ConnectMoreIntegrationsQuickPickItem = {
	type: 'integrations',
	label: l10n.t('Connect an Additional Integration...'),
	detail: l10n.t('Connect additional integrations to view their pull requests in Launchpad'),
};

interface Context extends StepsContext<StepNames> {
	result: LaunchpadCategorizedResult;
	searchResult: LaunchpadCategorizedResult | undefined;

	title: string;
	collapsed: Map<LaunchpadGroup, boolean>;
	telemetryContext: LaunchpadTelemetryContext | undefined;
	connectedIntegrations: Map<IntegrationIds, boolean>;

	inSearch: boolean | 'mode';
	updateItemsDebouncer: ReturnType<typeof createAsyncDebouncer>;
}

interface GroupedLaunchpadItem extends LaunchpadItem {
	readonly group: LaunchpadGroup;
}

interface State {
	id?: { uuid: string; provider?: LaunchpadItem['provider']; group: LaunchpadGroup };
	item?: GroupedLaunchpadItem;
	action?: LaunchpadAction;
	initialGroup?: LaunchpadGroup;
	selectTopItem?: boolean;
}

export interface LaunchpadCommandArgs {
	readonly command: 'launchpad';
	confirm?: boolean;
	source?: Sources;
	state?: Partial<State>;
}

type LaunchpadStepState<T extends State = State> = RequireSome<StepState<T>, 'item'>;

function assertsLaunchpadStepState(state: StepState<State>): asserts state is LaunchpadStepState {
	if (state.item != null) return;

	debugger;
	throw new Error('Missing item');
}

const instanceCounter = getScopedCounter();

const defaultCollapsedGroups: LaunchpadGroup[] = ['draft', 'other', 'snoozed'];

const Steps = {
	ConnectIntegrations: 'connect-integrations',
	EnsureAccess: 'ensure-access',
	PickItem: 'pick-item',
	StartWork: 'start-work',
	ConfirmAction: 'confirm-action',
} as const;
type StepNames = (typeof Steps)[keyof typeof Steps];

export class LaunchpadCommand extends QuickCommand<State> {
	private readonly source: Source;
	private readonly telemetryContext: LaunchpadTelemetryContext | undefined;
	private savedSearch: string | undefined;

	constructor(container: Container, args?: LaunchpadCommandArgs) {
		super(container, 'launchpad', 'launchpad', l10n.t('GitLens Launchpad\u00a0\u00a0{0}', proBadge), {
			description: l10n.t('focus on a pull request'),
		});

		if (
			args?.source === 'launchpad-indicator' &&
			container.storage.get('launchpad:indicator:hasInteracted') == null
		) {
			void container.storage.store('launchpad:indicator:hasInteracted', new Date().toISOString()).catch();
		}

		this.source = { source: args?.source ?? 'commandPalette' };
		if (this.container.telemetry.enabled) {
			this.telemetryContext = {
				instance: instanceCounter.next(),
				'initialState.group': args?.state?.initialGroup,
				'initialState.selectTopItem': args?.state?.selectTopItem ?? false,
			};

			this.container.telemetry.sendEvent('launchpad/open', { ...this.telemetryContext }, this.source);
		}

		this.initialState = { confirm: args?.confirm, ...args?.state };
	}

	// The "confirm" step is the action picker, not a yes/no — skipping it would leave no action to run,
	// so it can't be skipped via `skipConfirmations`; only a caller that also supplies the action can skip it
	override get canConfirm(): boolean {
		return false;
	}

	private async ensureIntegrationConnected(id: IntegrationIds) {
		const integration = await this.container.integrations.get(id);
		if (integration == null) return false;

		let connected = integration.maybeConnected ?? (await integration.isConnected());
		if (!connected) {
			if (!(await ensureIntegrationConnectAllowed(this.container, integration))) return false;

			connected = await integration.connect('launchpad');
		}

		return connected;
	}

	protected override createContext(context?: StepsContext<any>): Context {
		return {
			...context,
			container: this.container,
			result: { items: [] },
			searchResult: undefined,
			title: this.title,
			collapsed: undefined!,
			connectedIntegrations: undefined!,
			inSearch: false,
			telemetryContext: this.telemetryContext,
			updateItemsDebouncer: undefined!,
		};
	}

	protected async *steps(state: PartialStepState<State>, context?: Context): StepGenerator {
		if (this.container.git.isDiscoveringRepositories) {
			await this.container.git.isDiscoveringRepositories;
		}

		const storedCollapsed =
			(this.container.storage.get('launchpad:groups:collapsed') satisfies LaunchpadGroup[] | undefined) ??
			defaultCollapsedGroups;

		const collapsed = new Map<LaunchpadGroup, boolean>(storedCollapsed.map(g => [g, true]));
		if (state.initialGroup != null) {
			// set all to true except the initial group
			for (const group of launchpadGroups) {
				collapsed.set(group, group !== state.initialGroup);
			}
		}

		using updateItemsDebouncer = createAsyncDebouncer(500);

		context ??= this.createContext();
		context.collapsed = collapsed;
		context.connectedIntegrations = await this.container.launchpad.getConnectedIntegrations();
		context.updateItemsDebouncer = updateItemsDebouncer;

		const toggleSearchMode = (enabled: boolean) => {
			context.inSearch = enabled ? 'mode' : false;
			context.searchResult = undefined;
			context.updateItemsDebouncer.cancel();
			state.item = undefined;
		};

		using steps = new StepsController<StepNames>(context, this);

		let opened = false;

		while (!steps.isComplete) {
			context.title = this.title;
			context.updateItemsDebouncer.cancel();

			if (
				this.source.source !== 'mcp' &&
				steps.isAtStepOrUnset(Steps.EnsureAccess) &&
				(await this.container.subscription.getSubscription()).account == null
			) {
				using step = steps.enterStep(Steps.EnsureAccess);

				const result = yield* ensureAccessStep(this.container, 'launchpad', state, context, step);
				if (result === StepResultBreak) {
					// Signing in retries this step with a no-op that reads as a break — carry on instead of ending
					if ((await this.container.subscription.getSubscription()).account != null) {
						// The check-in that signed us in started the cloud-integration sync without waiting for it;
						// read before it lands and the account's connections look like none
						try {
							await this.container.integrations.refreshConnections();
						} catch (ex) {
							Logger.error(ex, 'Unable to refresh the connected integrations after signing in');
						}
						context.connectedIntegrations = await this.container.launchpad.getConnectedIntegrations();
						step.skip();
						continue;
					}
					if (step.goBack() == null) break;
					continue;
				}
			}

			let newlyConnected = false;
			const hasConnectedIntegrations = [...context.connectedIntegrations.values()].some(c => c);
			if (!hasConnectedIntegrations) {
				if (this.container.telemetry.enabled) {
					this.container.telemetry.sendEvent(
						opened ? 'launchpad/steps/connect' : 'launchpad/opened',
						{
							...context.telemetryContext!,
							connected: false,
						},
						this.source,
					);
				}

				opened = true;

				using step = steps.enterStep(Steps.ConnectIntegrations);

				const result = yield* this.confirmCloudIntegrationsConnectStep(state, context);
				if (result === StepResultBreak) {
					if (step.goBack() == null) break;
					continue;
				}

				result.resume();

				const connected = result.connected;
				if (!connected) {
					continue;
				}

				newlyConnected = Boolean(connected);
			}

			if (steps.isAtStepOrUnset(Steps.EnsureAccess)) {
				using step = steps.enterStep(Steps.EnsureAccess);

				const result = yield* ensureAccessStep(this.container, 'launchpad', state, context, step);
				if (result === StepResultBreak) {
					if (step.goBack() == null) break;
					continue;
				}
			}

			await updateContextItems(this.container, context, { force: newlyConnected });

			if (steps.isAtStepOrUnset(Steps.PickItem) || state.item == null) {
				if (state.id != null) {
					const item = findLaunchpadItem(context.result.items, state.id);
					if (item != null) {
						state.item = { ...item, group: state.id.group };
						continue;
					}
				}

				if (this.container.telemetry.enabled) {
					this.container.telemetry.sendEvent(
						opened ? 'launchpad/steps/main' : 'launchpad/opened',
						{
							...context.telemetryContext!,
							connected: true,
						},
						this.source,
					);
				}

				opened = true;

				using step = steps.enterStep(Steps.PickItem);

				const pickResult = yield* this.pickLaunchpadItemStep(state, context, {
					picked: state.item != null ? getLaunchpadItemKey(state.item) : undefined,
					selectTopItem: state.selectTopItem,
				});
				if (pickResult === StepResultBreak) {
					toggleSearchMode(false);
					state.item = undefined;
					if (step.goBack() == null) break;
					continue;
				}

				if (isConnectMoreIntegrationsItem(pickResult)) {
					toggleSearchMode(false);

					const connectResult = yield* this.confirmCloudIntegrationsConnectStep(state, context);
					if (connectResult === StepResultBreak) continue;

					connectResult.resume();

					const connected = connectResult.connected;
					newlyConnected = Boolean(connected);
					await updateContextItems(this.container, context, { force: newlyConnected });

					continue;
				}

				if (isToggleSearchModeItem(pickResult)) {
					toggleSearchMode(pickResult.searchMode);
					continue;
				}

				if (isStartWorkItem(pickResult)) {
					using startWorkStep = steps.enterStep(Steps.StartWork);

					const startWorkResult = yield* getSteps(
						this.container,
						{ command: 'startWork', source: { source: 'launchpad', detail: this.source.source } },
						context,
						this.startedFrom,
					);
					if (startWorkResult === StepResultBreak) {
						if (startWorkStep.goBack() == null) break;
						continue;
					}

					steps.markStepsComplete();
					continue;
				}

				state.item = { ...pickResult.item, group: pickResult.group };
			}

			assertsLaunchpadStepState(state);

			if (!steps.isAtStepOrUnset(Steps.ConfirmAction)) continue;

			if (state.confirm !== false || state.action == null) {
				using step = steps.enterStep(Steps.ConfirmAction);

				this.sendItemActionTelemetry('select', state.item, state.item.group, context);

				const confirmResult = yield* this.confirmStep(state, context);
				if (confirmResult === StepResultBreak) {
					state.action = undefined;
					if (step.goBack() == null) break;
					continue;
				}

				state.action = confirmResult;
			}

			if (state.action) {
				this.sendItemActionTelemetry(state.action, state.item, state.item.group, context);
			}

			if (typeof state.action === 'string') {
				switch (state.action) {
					case 'merge':
						void this.container.launchpad.merge(state.item);
						break;
					case 'dequeue':
						void this.container.launchpad.dequeue(state.item);
						break;
					case 'rebase-stack':
						this.container.launchpad.rebaseStack(state.item);
						break;
					case 'open':
						this.container.launchpad.open(state.item);
						break;
					case 'soft-open':
						this.container.launchpad.open(state.item);
						// Stay in the flow - go back to confirm step
						state.action = undefined;
						continue;
					case 'switch':
					case 'show-overview':
						void this.container.launchpad.switchTo(state.item);
						break;
					case 'open-worktree':
						void this.container.launchpad.switchTo(state.item, { openInWorktree: true });
						break;
					case 'start-review':
						// Cancelling the agent flow closes the wizard, mirroring StartReviewCommand.
						yield* this.startReviewWithAgent(state, context);
						break;
					case 'open-changes':
						void this.container.launchpad.openChanges(state.item);
						break;
					case 'open-in-graph':
						void this.container.launchpad.openInGraph(state.item);
						break;
				}
			}

			steps.markStepsComplete();
		}

		return steps.isComplete ? undefined : StepResultBreak;
	}

	/**
	 * Resolves the agent flow and hands off to the shared review pipeline for the selected item.
	 * Forces the `'agent'` route so the action goes straight to the agent picker (or the persisted
	 * default agent) rather than the manual-vs-agent pre-picker. `yield*` keeps the agent picker on
	 * the wizard's step machinery, preserving the single-quickpick model and back-navigation history.
	 */
	private async *startReviewWithAgent(state: LaunchpadStepState, context: Context): AsyncStepResultGenerator<void> {
		// Defense-in-depth: the action is only offered when AI is enabled, but enforce it here too in
		// case an item's cached suggested actions are stale relative to the AI setting (org or user).
		if (!this.container.ai.allowed) return;

		const flow = yield* resolveAgentFlow(this.container, { requestedRoute: 'agent' });
		if (flow === StepResultBreak) return;

		if (this.container.telemetry.enabled) {
			this.container.telemetry.sendEvent(
				'launchpad/agent/resolved',
				{ ...context.telemetryContext!, ...buildAgentResolvedTelemetryData(flow) },
				this.source,
			);
		}

		// The route is forced to `'agent'` and no `item` is passed, so Kepler is never resolved here;
		// returning on it anyway keeps a Kepler result from ever falling through to creating a worktree
		if (flow.kind === 'cancel' || flow.kind === 'kepler') return;

		const agent = flow.kind === 'agent' ? flow.descriptor : undefined;
		// Detach the review from the wizard lifetime, mirroring the sibling fire-and-forget actions in
		// the switch above (e.g. `switchTo`) — a standalone quick pick shown while the wizard's picker is
		// still live silently tears the wizard down (unfrozen onDidHide).
		startReviewFromLaunchpadItemDetached(
			this.container,
			state.item,
			undefined,
			flow.kind === 'agent',
			false,
			agent,
		);
	}

	private *pickLaunchpadItemStep(
		state: StepState<State>,
		context: Context,
		{ picked, selectTopItem }: { picked?: string; selectTopItem?: boolean },
	): StepResultGenerator<
		| LaunchpadItemQuickPickItem
		| ConnectMoreIntegrationsQuickPickItem
		| ToggleSearchModeQuickPickItem
		| StartWorkQuickPickItem
	> {
		const hasDisconnectedIntegrations = [...context.connectedIntegrations.values()].some(c => !c);

		// Should only be used for optimistic update of the list when some UI property (like pinned, snoozed, collapsed) changed with an
		// item. For all other cases, use updateItems.
		const optimisticallyUpdateItems = (quickpick: QuickPick<LaunchpadQuickPickItem>) => {
			const { items, placeholder, title } = getItemsAndQuickpickProps(Boolean(quickpick.value));
			quickpick.title = title;
			quickpick.placeholder = placeholder;
			quickpick.items = items;
		};

		const buildGroupHeading = (
			ui: LaunchpadGroup,
			groupLength: number,
		): [DirectiveQuickPickItem, DirectiveQuickPickItem] => {
			return [
				createQuickPickSeparator(groupLength ? groupLength.toString() : undefined),
				createDirectiveQuickPickItem(Directive.Noop, false, {
					label: `$(${
						context.collapsed.get(ui) ? 'chevron-down' : 'chevron-up'
					})\u00a0\u00a0${launchpadGroupIconMap.get(ui)!}\u00a0\u00a0${launchpadGroupLabelMap
						.get(ui)
						?.toUpperCase()}`, //'\u00a0',
					//detail: groupMap.get(group)?.[0].toUpperCase(),
					onDidSelect: quickpick => {
						const collapsed = !context.collapsed.get(ui);
						context.collapsed.set(ui, collapsed);
						if (state.initialGroup == null) {
							void this.container.storage.store(
								'launchpad:groups:collapsed',
								[...context.collapsed.keys()].filter(g => context.collapsed.get(g)),
							);
						}

						if (this.container.telemetry.enabled) {
							updateTelemetryContext(context);
							this.container.telemetry.sendEvent(
								'launchpad/groupToggled',
								{
									...context.telemetryContext!,
									group: ui,
									collapsed: collapsed,
								},
								this.source,
							);
						}

						// Refresh the quickpick items with the updated collapsed state
						optimisticallyUpdateItems(quickpick as QuickPick<LaunchpadQuickPickItem>);
					},
				}),
			];
		};

		const buildLaunchpadQuickPickItem = (
			i: LaunchpadItem,
			ui: LaunchpadGroup,
			topItem: LaunchpadItem | undefined,
			alwaysShow: boolean | undefined,
		): LaunchpadItemQuickPickItem => {
			const buttons = [];

			if (i.actionableCategory === 'mergeable') {
				buttons.push(
					getPullRequestMergeRoute(i.underlyingPullRequest) === 'enqueue'
						? AddToMergeQueueQuickInputButton
						: MergeQuickInputButton,
				);
			}

			if (!i.isSearched) {
				buttons.push(
					i.viewer.pinned ? UnpinQuickInputButton : PinQuickInputButton,
					i.viewer.snoozed ? UnsnoozeQuickInputButton : SnoozeQuickInputButton,
				);
			}

			buttons.push(...getOpenOnGitProviderQuickInputButtons(i.provider.id));

			if (!i.openRepository?.localBranch?.current) {
				buttons.push(OpenWorktreeInNewWindowQuickInputButton);
			}

			const author = i.author?.username;
			const detail = getLaunchpadItemDetail(
				i.actionableCategory,
				fromNow(i.updatedDate),
				author,
				i.underlyingPullRequest,
			);

			return {
				type: 'item',
				label: i.title.length > 60 ? `${i.title.substring(0, 60)}...` : i.title,
				// description: `${i.repoAndOwner}#${i.id}, by @${i.author}`,
				description: `\u00a0 ${i.repository.owner.login}/${i.repository.name}#${i.id} \u00a0 ${
					i.isNew ? l10n.t('(New since last view)') : ''
				}`,
				detail: `      ${i.viewer.pinned ? '$(pinned) ' : ''}${
					i.isDraft && ui !== 'draft' ? '$(git-pull-request-draft) ' : ''
				}${
					i.underlyingPullRequest.stack != null
						? `$(layers) ${i.underlyingPullRequest.stack.position}/${i.underlyingPullRequest.stack.size} \u2022  `
						: ''
				}${detail}`,

				alwaysShow: alwaysShow,
				buttons: buttons,
				iconPath:
					i.provider.id === GitSelfManagedHostIntegrationId.AzureDevOpsServer ||
					i.provider.id === GitCloudHostIntegrationId.AzureDevOps
						? new ThemeIcon('account')
						: i.author?.avatarUrl != null
							? Uri.parse(i.author.avatarUrl)
							: new ThemeIcon('account'),
				item: i,
				picked:
					getLaunchpadItemKey(i) === picked ||
					(topItem != null && getLaunchpadItemKey(i) === getLaunchpadItemKey(topItem)),
				group: ui,
			};
		};

		const getLaunchpadQuickPickItems = (items: LaunchpadItem[] = [], isFiltering?: boolean) => {
			const groupedAndSorted: LaunchpadQuickPickItem[] = [];

			if (items.length) {
				const uiGroups = groupAndSortLaunchpadItems(items);
				const topItem: LaunchpadItem | undefined =
					!selectTopItem || picked != null
						? undefined
						: (uiGroups.get('mergeable')?.[0] ??
							uiGroups.get('blocked')?.[0] ??
							uiGroups.get('follow-up')?.[0] ??
							uiGroups.get('needs-review')?.[0]);
				for (let [ui, groupItems] of uiGroups) {
					if (context.inSearch) {
						groupItems = groupItems.filter(i => i.isSearched);
					}

					if (!groupItems.length) continue;

					if (!isFiltering) {
						groupedAndSorted.push(...buildGroupHeading(ui, groupItems.length));
						if (context.collapsed.get(ui)) {
							continue;
						}
					}

					groupedAndSorted.push(
						...groupItems.map(i => buildLaunchpadQuickPickItem(i, ui, topItem, Boolean(context.inSearch))),
					);
				}
			}

			return groupedAndSorted;
		};

		function getItemsAndQuickpickProps(isFiltering?: boolean) {
			const startWorkItem: StartWorkQuickPickItem = {
				type: 'startWork',
				label: l10n.t('Start Work on an Issue…'),
				description: l10n.t('Create a branch or worktree from one of your issues'),
				alwaysShow: true,
				picked: false,
			};

			const result = context.inSearch ? context.searchResult : context.result;

			if (result?.error == null && !result?.items?.length) {
				if (context.inSearch === 'mode') {
					return {
						title: l10n.t('Search For Pull Request \u00a0•\u00a0 {title}', { title: context.title }),
						placeholder: l10n.t('Enter a term to search for a pull request to act on'),
						items: [
							{
								type: 'searchMode',
								searchMode: false,
								label: l10n.t('Cancel Searching'),
								detail: isFiltering ? l10n.t('No pull requests found') : l10n.t('Go back to Launchpad'),
								alwaysShow: true,
								picked: true,
							} satisfies ToggleSearchModeQuickPickItem,
						],
					};
				}

				return {
					title: context.title,
					placeholder: l10n.t('All done! Take a vacation'),
					items: [
						{
							type: 'searchMode',
							searchMode: true,
							label: l10n.t('Search for Pull Request...'),
							alwaysShow: true,
							picked: false,
						} satisfies ToggleSearchModeQuickPickItem,
						{ ...startWorkItem, picked: true },
					],
				};
			}

			const items = getLaunchpadQuickPickItems(result.items, isFiltering);

			// Add error information item if there's an error but items were still loaded
			const errorItem: DirectiveQuickPickItem | undefined =
				result?.error != null ? createIntegrationErrorQuickPickItem(result.error, 'items') : undefined;

			const hasPicked = items.some(i => i.picked);
			if (context.inSearch === 'mode') {
				const offItem: ToggleSearchModeQuickPickItem = {
					type: 'searchMode',
					searchMode: false,
					label: l10n.t('Cancel Searching'),
					detail: l10n.t('Go back to Launchpad'),
					alwaysShow: true,
					picked: !isFiltering && !hasPicked,
				};

				return {
					title: l10n.t('Search For Pull Request \u00a0•\u00a0 {title}', { title: context.title }),
					placeholder: l10n.t('Enter a term to search for a pull request to act on'),
					items: isFiltering
						? [...(errorItem != null ? [errorItem] : []), ...items, offItem]
						: [offItem, ...(errorItem != null ? [errorItem] : []), ...items],
				};
			}

			const onItem: ToggleSearchModeQuickPickItem = {
				type: 'searchMode',
				searchMode: true,
				label: l10n.t('Search for Pull Request...'),
				alwaysShow: true,
				picked: !isFiltering && !hasPicked,
			};

			return {
				title: context.title,
				placeholder: l10n.t('Choose a pull request or paste a pull request URL to act on'),
				items: isFiltering
					? [...(errorItem != null ? [errorItem] : []), ...items, onItem, startWorkItem]
					: [onItem, startWorkItem, ...(errorItem != null ? [errorItem] : []), ...items],
			};
		}

		const updateItems = async (
			quickpick: QuickPick<LaunchpadQuickPickItem>,
			options?: { force?: boolean; immediate?: boolean },
		) => {
			const search = context.inSearch ? quickpick.value : undefined;
			quickpick.busy = true;
			try {
				const update = async (cancellationToken: CancellationToken | undefined) => {
					if (context.inSearch === 'mode') {
						quickpick.items = [
							{
								type: 'searchMode',
								searchMode: false,
								label: l10n.t('Searching for "{query}"...', { query: quickpick.value }),
								detail: l10n.t('Click to cancel searching'),
								alwaysShow: true,
								picked: true,
							} satisfies ToggleSearchModeQuickPickItem,
						];
					}

					await updateContextItems(
						this.container,
						context,
						{ force: options?.force, search: search },
						cancellationToken,
					);

					if (cancellationToken?.isCancellationRequested) return;

					const { items, placeholder, title } = getItemsAndQuickpickProps(Boolean(search));
					quickpick.title = title;
					quickpick.placeholder = placeholder;
					quickpick.items = items;
				};

				if (options?.immediate) {
					context.updateItemsDebouncer.cancel();
					await update(undefined);
				} else {
					await context.updateItemsDebouncer(update);
				}
			} finally {
				quickpick.busy = false;
			}
		};

		const { items, placeholder, title } = getItemsAndQuickpickProps();

		const inSearchMode = context.inSearch === 'mode';
		const step = createPickStep({
			title: title,
			placeholder: placeholder,
			matchOnDescription: !inSearchMode,
			matchOnDetail: !inSearchMode,
			items: items,
			buttons: [
				...(inSearchMode ? [QuickInputButtons.Back] : []),
				// FeedbackQuickInputButton,
				OpenOnWebQuickInputButton,
				...(hasDisconnectedIntegrations ? [ConnectIntegrationButton] : []),
				LaunchpadSettingsQuickInputButton,
				RefreshQuickInputButton,
			],
			// Used to persist the search value when switching between non-search and search mode
			onDidActivate: quickpick => {
				if (!this.savedSearch?.length) return;

				if (context.inSearch === 'mode') {
					quickpick.value = this.savedSearch;
				}

				this.savedSearch = undefined;
			},
			onDidChangeValue: async quickpick => {
				const { value } = quickpick;
				this.savedSearch = value;

				// Nothing to search
				if (!value?.length) {
					context.updateItemsDebouncer.cancel();

					context.searchResult = undefined;
					if (context.inSearch === true) {
						context.inSearch = false;
					}

					// Restore category/divider items
					const { items, placeholder, title } = getItemsAndQuickpickProps();
					quickpick.title = title;
					quickpick.placeholder = placeholder;
					quickpick.items = items;

					return true;
				}

				// In API search mode, search the API and update the quickpick
				if (context.inSearch || this.container.launchpad.isMaybeSupportedLaunchpadPullRequestSearchUrl(value)) {
					let immediate = false;
					if (!context.inSearch) {
						immediate = value.length >= 3;

						// Hide the category/divider items quickly
						const { items } = getItemsAndQuickpickProps(true);
						quickpick.items = items;

						context.inSearch = true;
					}

					await updateItems(quickpick, { force: true, immediate: immediate });
				} else {
					// Out of API search mode
					context.updateItemsDebouncer.cancel();

					// Hide the category/divider items quickly
					const { items } = getItemsAndQuickpickProps(true);
					quickpick.title = title;
					quickpick.placeholder = placeholder;
					quickpick.items = items;
				}

				return true;
			},
			onDidClickButton: async (quickpick, button) => {
				switch (button) {
					case ConnectIntegrationButton:
						this.sendTitleActionTelemetry('connect', context);
						return this.next([connectMoreIntegrationsItem]);

					case LaunchpadSettingsQuickInputButton:
						this.sendTitleActionTelemetry('settings', context);
						void commands.executeCommand('workbench.action.openSettings', 'gitlens.launchpad');
						break;

					case FeedbackQuickInputButton:
						this.sendTitleActionTelemetry('feedback', context);
						void openUrl('https://github.com/gitkraken/vscode-gitlens/discussions/3286');
						break;

					case OpenOnWebQuickInputButton:
						this.sendTitleActionTelemetry('open-on-gkdev', context);
						void openUrl(await this.container.launchpad.generateWebUrl());
						break;

					case RefreshQuickInputButton:
						this.sendTitleActionTelemetry('refresh', context);
						await updateItems(quickpick, { force: true, immediate: true });
						break;
				}
				return undefined;
			},

			onDidClickItemButton: async (quickpick, button, { group, item }) => {
				if (button === LearnAboutProQuickInputButton) {
					void openUrl(urls.proFeatures);
					return;
				}

				if (button === OpenLogsQuickInputButton) {
					Logger.showOutputChannel();
					return;
				}

				if (button === ConnectIntegrationButton) {
					await this.container.integrations.manageCloudIntegrations({ source: 'launchpad' });
					return;
				}

				if (!item) return;

				switch (button) {
					case OpenOnGitHubQuickInputButton:
					case OpenOnGitLabQuickInputButton:
					case OpenOnAzureDevOpsQuickInputButton:
					case OpenOnBitbucketQuickInputButton:
						this.sendItemActionTelemetry('soft-open', item, group, context);
						this.container.launchpad.open(item);
						break;

					case SnoozeQuickInputButton: {
						this.sendItemActionTelemetry('snooze', item, group, context);

						// Update optimistically
						const contextItem = findLaunchpadItem(context.result.items, item);
						if (contextItem != null) {
							contextItem.viewer.snoozed = true;
							optimisticallyUpdateItems(quickpick);
						}

						await this.container.launchpad.snooze(item);
						break;
					}
					case UnsnoozeQuickInputButton: {
						this.sendItemActionTelemetry('unsnooze', item, group, context);

						// Update optimistically
						const contextItem = findLaunchpadItem(context.result.items, item);
						if (contextItem != null) {
							contextItem.viewer.snoozed = false;
							optimisticallyUpdateItems(quickpick);
						}

						await this.container.launchpad.unsnooze(item);
						break;
					}
					case PinQuickInputButton: {
						this.sendItemActionTelemetry('pin', item, group, context);

						// Update optimistically
						const contextItem = findLaunchpadItem(context.result.items, item);
						if (contextItem != null) {
							contextItem.viewer.pinned = true;
							optimisticallyUpdateItems(quickpick);
						}

						await this.container.launchpad.pin(item);
						break;
					}
					case UnpinQuickInputButton: {
						this.sendItemActionTelemetry('unpin', item, group, context);

						// Update optimistically
						const contextItem = findLaunchpadItem(context.result.items, item);
						if (contextItem != null) {
							contextItem.viewer.pinned = false;
							optimisticallyUpdateItems(quickpick);
						}

						await this.container.launchpad.unpin(item);
						break;
					}
					case MergeQuickInputButton:
					case AddToMergeQueueQuickInputButton:
						this.sendItemActionTelemetry('merge', item, group, context);
						await this.container.launchpad.merge(item);
						break;

					case OpenWorktreeInNewWindowQuickInputButton:
						this.sendItemActionTelemetry('open-worktree', item, group, context);
						await this.container.launchpad.switchTo(item, { openInWorktree: true });
						break;
				}

				await updateItems(quickpick);
			},
		});

		const selection: StepSelection<typeof step> = yield step;
		if (!canPickStepContinue(step, state, selection)) return StepResultBreak;

		return selection[0];
	}

	private *confirmStep(state: LaunchpadStepState, context: Context): StepResultGenerator<LaunchpadAction> {
		const gitProviderWebButtons = getOpenOnGitProviderQuickInputButtons(state.item.provider.id);

		function getConfirmations(): (QuickPickItemOfT<LaunchpadAction> | DirectiveQuickPickItem)[] {
			const confirmations: (QuickPickItemOfT<LaunchpadAction> | DirectiveQuickPickItem)[] = [
				createQuickPickSeparator(fromNow(state.item.updatedDate)),
				createQuickPickItemOfT<LaunchpadAction>(
					{
						label: state.item.title,
						description: `${state.item.repository.owner.login}/${state.item.repository.name}#${state.item.id}`,
						detail: actionGroupMap.get(state.item.actionableCategory)![1](
							state.item.author?.username ?? null,
							fromNow(state.item.createdDate),
							state.item.underlyingPullRequest,
						),
						iconPath:
							state.item.provider.id === GitSelfManagedHostIntegrationId.AzureDevOpsServer ||
							state.item.provider.id === GitCloudHostIntegrationId.AzureDevOps
								? new ThemeIcon('account')
								: state.item.author?.avatarUrl != null
									? Uri.parse(state.item.author.avatarUrl)
									: undefined,
						buttons: [
							...gitProviderWebButtons,
							...(state.item.isSearched
								? []
								: [
										state.item.viewer.pinned ? UnpinQuickInputButton : PinQuickInputButton,
										state.item.viewer.snoozed ? UnsnoozeQuickInputButton : SnoozeQuickInputButton,
									]),
						],
					},
					'soft-open',
				),
				createDirectiveQuickPickItem(Directive.Noop, false, { label: '' }),
				...getLaunchpadItemInformationRows(state.item),
				createQuickPickSeparator(l10n.t('Actions')),
			];

			for (const action of state.item.suggestedActions) {
				switch (action) {
					case 'merge': {
						let from: string | undefined;
						let into: string | undefined;
						if (
							state.item.headRepository?.owner != null &&
							state.item.headRepository.owner !== state.item.repository.owner
						) {
							from =
								state.item.headRef != null
									? `${state.item.headRepository.owner.login}:${state.item.headRef.name}`
									: undefined;
							into =
								state.item.baseRef != null
									? `${state.item.repository.owner.login}:${state.item.baseRef.name}`
									: undefined;
						} else {
							from = state.item.headRef?.name;
							into = state.item.baseRef?.name;
						}

						const stack = state.item.underlyingPullRequest.stack;
						const count = getStackedMergeCount(stack);
						let detail: string;
						if (getPullRequestMergeRoute(state.item.underlyingPullRequest) === 'enqueue') {
							// Its base branch merges only through a merge queue, so Merge adds it to the queue
							if (from == null) {
								detail =
									into == null
										? l10n.t('Will add these changes to the merge queue')
										: l10n.t('Will add these changes to the merge queue for {target}', {
												target: into,
											});
							} else {
								detail =
									into == null
										? l10n.t('Will add {source} to the merge queue', { source: from })
										: l10n.t('Will add {source} to the merge queue for {target}', {
												source: from,
												target: into,
											});
							}

							confirmations.push(
								createQuickPickItemOfT(
									{
										label: l10n.t('Add to Merge Queue...'),
										detail: detail,
										buttons: [...gitProviderWebButtons],
									},
									action,
								),
							);
							break;
						}

						if (stack != null && count > 1) {
							if (from == null) {
								detail = formatPlural(
									l10n.t(
										'{count, plural, one{Will merge these changes and the {count} pull request below it in the stack, into {target}} other{Will merge these changes and the {count} pull requests below it in the stack, into {target}}}',
									),
									{ count: count - 1, target: stack.baseRef },
								);
							} else {
								detail = formatPlural(
									l10n.t(
										'{count, plural, one{Will merge {source} and the {count} pull request below it in the stack, into {target}} other{Will merge {source} and the {count} pull requests below it in the stack, into {target}}}',
									),
									{ count: count - 1, source: from, target: stack.baseRef },
								);
							}
						} else if (from == null) {
							detail =
								into == null
									? l10n.t('Will merge these changes')
									: l10n.t('Will merge these changes into {target}', { target: into });
						} else {
							detail =
								into == null
									? l10n.t('Will merge {source}', { source: from })
									: l10n.t('Will merge {source} into {target}', { source: from, target: into });
						}

						confirmations.push(
							createQuickPickItemOfT(
								{
									label: formatPlural(
										l10n.t('{count, plural, one{Merge...} other{Merge Stack...}}'),
										{
											count: count,
										},
									),
									detail: detail,
									buttons: [...gitProviderWebButtons],
								},
								action,
							),
						);
						break;
					}
					case 'dequeue':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Remove from Merge Queue...'),
									detail: l10n.t(
										'Will remove this pull request from the merge queue, losing its place',
									),
									buttons: [...gitProviderWebButtons],
								},
								action,
							),
						);
						break;
					case 'rebase-stack': {
						const stack = state.item.underlyingPullRequest.stack;
						const count = getStackedMergeCount(stack, { wholeStack: true });
						const detail =
							stack != null
								? formatPlural(
										l10n.t(
											'{count, plural, one{Will rebase {count} branch onto {target}} other{Will rebase {count} branches onto {target}}}',
										),
										{ count: count, target: stack.baseRef },
									)
								: l10n.t('Will rebase this stack');

						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Rebase Stack...'),
									detail: detail,
									buttons: [...gitProviderWebButtons],
								},
								action,
							),
						);
						break;
					}
					case 'open':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: getOpenActionLabel(
										state.item.actionableCategory,
										getIntegrationTitle(state.item.provider.id),
									),
									buttons: [...gitProviderWebButtons],
								},
								action,
							),
						);
						break;
					case 'switch':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Switch to Branch'),
									detail: l10n.t('Will checkout the branch, create or open a worktree'),
								},
								action,
							),
						);
						break;
					case 'open-worktree':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Open in Worktree'),
									detail: l10n.t('Will create or open a worktree in a new window'),
								},
								action,
							),
						);
						break;
					case 'start-review':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Start Review with an Agent'),
									detail: l10n.t(
										'Will open the pull request in a worktree and start a review with an AI agent',
									),
								},
								action,
							),
						);
						break;
					case 'show-overview':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Open Working Changes'),
									detail: l10n.t('Will open the working changes in the Commit Graph'),
								},
								action,
							),
						);
						break;
					case 'open-changes':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Open Changes'),
									detail: l10n.t('Will open the pull request changes for review'),
								},
								action,
							),
						);
						break;
					case 'open-in-graph':
						confirmations.push(
							createQuickPickItemOfT(
								{
									label: l10n.t('Open in Commit Graph'),
								},
								action,
							),
						);
						break;
				}
			}

			return confirmations;
		}

		const step = this.createConfirmStep(
			l10n.t('Launchpad \u00a0•\u00a0 Pull Request {pullRequest}', {
				pullRequest: `${state.item.repository.owner.login}/${state.item.repository.name}#${state.item.id}`,
			}),
			getConfirmations(),
			l10n.t('Choose an action to perform'),
			undefined,
			{
				onDidClickItemButton: async (quickpick, button): Promise<void> => {
					switch (button) {
						case OpenOnGitHubQuickInputButton:
						case OpenOnGitLabQuickInputButton:
						case OpenOnAzureDevOpsQuickInputButton:
						case OpenOnBitbucketQuickInputButton:
							this.sendItemActionTelemetry('soft-open', state.item, state.item.group, context);
							this.container.launchpad.open(state.item);
							break;
						case PinQuickInputButton:
							this.sendItemActionTelemetry('pin', state.item, state.item.group, context);
							quickpick.busy = true;
							await this.container.launchpad.pin(state.item);
							quickpick.items = [
								...getConfirmations(),
								createQuickPickSeparator(),
								createDirectiveQuickPickItem(Directive.Cancel),
							];
							quickpick.busy = false;
							break;
						case UnpinQuickInputButton:
							this.sendItemActionTelemetry('unpin', state.item, state.item.group, context);
							quickpick.busy = true;
							await this.container.launchpad.unpin(state.item);
							quickpick.items = [
								...getConfirmations(),
								createQuickPickSeparator(),
								createDirectiveQuickPickItem(Directive.Cancel),
							];
							quickpick.busy = false;
							break;
						case SnoozeQuickInputButton:
							this.sendItemActionTelemetry('snooze', state.item, state.item.group, context);
							quickpick.busy = true;
							void this.container.launchpad.snooze(state.item);
							quickpick.items = [
								...getConfirmations(),
								createQuickPickSeparator(),
								createDirectiveQuickPickItem(Directive.Cancel),
							];
							quickpick.busy = false;
							break;
						case UnsnoozeQuickInputButton:
							this.sendItemActionTelemetry('unsnooze', state.item, state.item.group, context);
							void this.container.launchpad.unsnooze(state.item);
							quickpick.items = [
								...getConfirmations(),
								createQuickPickSeparator(),
								createDirectiveQuickPickItem(Directive.Cancel),
							];
							quickpick.busy = false;
							break;
					}
				},
			},
		);

		const selection: StepSelection<typeof step> = yield step;
		return canPickStepContinue(step, state, selection) ? selection[0].item : StepResultBreak;
	}

	private async *confirmCloudIntegrationsConnectStep(
		state: StepState<State>,
		context: Context,
	): AsyncStepResultGenerator<{ connected: boolean | IntegrationIds; resume: () => void | undefined }> {
		const hasConnectedIntegration = some(context.connectedIntegrations.values(), c => c);
		const step = this.createConfirmStep(
			hasConnectedIntegration
				? l10n.t('{title} \u00a0•\u00a0 Connect an Additional Integration', { title: this.title })
				: l10n.t('{title} \u00a0•\u00a0 Connect an Integration', { title: this.title }),
			[
				...(hasConnectedIntegration
					? []
					: [
							createDirectiveQuickPickItem(Directive.Cancel, undefined, {
								label: l10n.t(
									'Launchpad prioritizes your pull requests to keep you focused and your team unblocked',
								),
								detail: l10n.t('Click to learn more about Launchpad'),
								iconPath: new ThemeIcon('rocket'),
								onDidSelect: () => void executeCommand('gitlens.showWelcomeView'),
							}),
							createQuickPickSeparator(),
						]),
				createQuickPickItemOfT(
					{
						label: hasConnectedIntegration
							? l10n.t('Connect an Additional Integration...')
							: l10n.t('Connect an Integration...'),
						detail: hasConnectedIntegration
							? l10n.t('Connect additional integrations to view their pull requests in Launchpad')
							: l10n.t('Connect an integration to accelerate your PR reviews'),
						picked: true,
					},
					true,
				),
			],
			hasConnectedIntegration
				? l10n.t('Connect additional integrations to Launchpad')
				: l10n.t('Connect an integration to get started with Launchpad'),
			createDirectiveQuickPickItem(Directive.Cancel, false, { label: l10n.t('Cancel') }),
			{
				buttons: [],
				ignoreFocusOut: true,
			},
		);

		const selection: StepSelection<typeof step> = yield step;

		if (canPickStepContinue(step, state, selection)) {
			let previousPlaceholder: string | undefined;
			if (step.quickpick) {
				previousPlaceholder = step.quickpick.placeholder;
				step.quickpick.placeholder = l10n.t('Connecting integrations...');
			}
			const resume = step.freeze?.();
			const connected = await this.container.integrations.connectCloudIntegrations(
				{ integrationIds: supportedLaunchpadIntegrations },
				{
					source: 'launchpad',
				},
			);
			if (step.quickpick) {
				step.quickpick.placeholder = previousPlaceholder;
			}
			return { connected: connected, resume: () => resume?.dispose() };
		}

		return StepResultBreak;
	}

	private sendItemActionTelemetry(
		action: LaunchpadAction | 'pin' | 'unpin' | 'snooze' | 'unsnooze' | 'select',
		item: LaunchpadItem,
		group: LaunchpadGroup,
		context: Context,
	) {
		if (!this.container.telemetry.enabled) return;

		this.container.telemetry.sendEvent(
			action === 'select' ? 'launchpad/steps/details' : 'launchpad/action',
			{
				...context.telemetryContext!,
				action: action,
				'item.id': getLaunchpadItemIdHash(item),
				'item.type': item.type,
				'item.provider': item.provider.id,
				'item.actionableCategory': item.actionableCategory,
				'item.group': group,
				'item.assignees.count': item.assignees?.length ?? undefined,
				'item.createdDate': item.createdDate.getTime(),
				'item.updatedDate': item.updatedDate.getTime(),
				'item.isNew': item.isNew,

				'item.comments.count': item.commentCount ?? undefined,
				'item.upvotes.count': item.upvoteCount ?? undefined,

				'item.pr.isDraft': item.isDraft,
				'item.pr.mergeableState': item.mergeableState,
				'item.pr.state': item.state,

				'item.pr.changes.additions': item.additions ?? undefined,
				'item.pr.changes.deletions': item.deletions ?? undefined,
				'item.pr.changes.commits': item.commitCount ?? undefined,
				'item.pr.changes.files': item.fileCount ?? undefined,

				'item.pr.failingCI': item.failingCI,
				'item.pr.hasConflicts': item.hasConflicts,

				'item.pr.reviews.count': item.reviews?.length ?? undefined,
				'item.pr.reviews.decision': item.reviewDecision ?? undefined,
				'item.pr.reviews.changeRequestCount': item.changeRequestReviewCount ?? undefined,

				'item.viewer.isAuthor': item.viewer.isAuthor,
				'item.viewer.isAssignee': item.viewer.isAssignee,
				'item.viewer.pinned': item.viewer.pinned,
				'item.viewer.snoozed': item.viewer.snoozed,
				'item.viewer.pr.canMerge': item.viewer.canMerge,
				'item.viewer.pr.isReviewer': item.viewer.isReviewer,
				'item.viewer.pr.shouldAssignReviewer': item.viewer.shouldAssignReviewer,
				'item.viewer.pr.shouldMerge': item.viewer.shouldMerge,
				'item.viewer.pr.shouldReview': item.viewer.shouldReview,
				'item.viewer.pr.waitingOnReviews': item.viewer.waitingOnReviews,
			},
			this.source,
		);
	}

	private sendTitleActionTelemetry(action: TelemetryEvents['launchpad/title/action']['action'], context: Context) {
		if (!this.container.telemetry.enabled) return;

		this.container.telemetry.sendEvent(
			'launchpad/title/action',
			{ ...context.telemetryContext!, action: action },
			this.source,
		);
	}
}

function getLaunchpadItemInformationRows(
	item: LaunchpadItem,
): (QuickPickItemOfT<LaunchpadAction> | DirectiveQuickPickItem)[] {
	const information: (QuickPickItemOfT<LaunchpadAction> | DirectiveQuickPickItem)[] = [];
	switch (item.actionableCategory) {
		case 'mergeable':
		case 'queued':
			information.push(
				createQuickPickSeparator(l10n.t('Status')),
				getLaunchpadItemStatusInformation(item),
				...getLaunchpadItemReviewInformation(item),
			);
			break;
		case 'failed-checks':
		case 'conflicts':
		case 'queue-failing':
			information.push(createQuickPickSeparator(l10n.t('Status')), getLaunchpadItemStatusInformation(item));
			break;
		case 'unassigned-reviewers':
		case 'needs-my-review':
		case 'changes-requested':
		case 'reviewer-commented':
		case 'waiting-for-review':
			information.push(createQuickPickSeparator(l10n.t('Reviewers')), ...getLaunchpadItemReviewInformation(item));
			break;
		default:
			break;
	}

	if (information.length > 0) {
		information.push(createDirectiveQuickPickItem(Directive.Noop, false, { label: '' }));
	}

	return information;
}

function getLaunchpadItemStatusInformation(item: LaunchpadItem): QuickPickItemOfT<LaunchpadAction> {
	// A queue failure is what puts the item under Blocked, so say that instead of "No conflicts, and passed CI checks"
	if (item.actionableCategory === 'queue-failing') {
		const queueStatus = getLaunchpadMergeQueueStatus(item.underlyingPullRequest);
		if (queueStatus != null) {
			return createQuickPickItemOfT(
				{
					label: l10n.t('$(error) {status}', { status: queueStatus }),
					buttons: [...getOpenOnGitProviderQuickInputButtons(item.provider.id)],
				},
				'soft-open',
			);
		}
	}

	let status: string | undefined;
	const base = item.baseRef?.name != null ? `$(git-branch) ${item.baseRef.name}` : undefined;
	const ciStatus = item.headCommit?.buildStatuses?.[0].state;
	if (ciStatus === ActionablePullRequestBuildStatusState.Success) {
		if (item.hasConflicts) {
			status =
				base == null
					? l10n.t('$(error) Conflicts, but passed CI checks')
					: l10n.t('$(error) Conflicts with {base}, but passed CI checks', { base: base });
		} else {
			status = l10n.t('$(pass) No conflicts, and passed CI checks');
		}
	} else if (ciStatus === ActionablePullRequestBuildStatusState.Failed) {
		if (item.hasConflicts) {
			status =
				base == null
					? l10n.t('$(error) Conflicts, and failed CI checks')
					: l10n.t('$(error) Conflicts with {base}, and failed CI checks', { base: base });
		} else {
			status = l10n.t('$(error) No conflicts, but failed CI checks');
		}
	} else if (item.hasConflicts) {
		status =
			base == null ? l10n.t('$(error) Has conflicts') : l10n.t('$(error) Conflicts with {base}', { base: base });
	} else {
		status = l10n.t('$(pass) No conflicts');
	}

	const gitProviderWebButtons = getOpenOnGitProviderQuickInputButtons(item.provider.id);
	return createQuickPickItemOfT({ label: status, buttons: [...gitProviderWebButtons] }, 'soft-open');
}

function getLaunchpadItemReviewInformation(item: LaunchpadItem): QuickPickItemOfT<LaunchpadAction>[] {
	const gitProviderWebButtons = getOpenOnGitProviderQuickInputButtons(item.provider.id);
	if (item.reviews == null || item.reviews.length === 0) {
		return [
			createQuickPickItemOfT(
				{ label: l10n.t('$(info) No reviewers have been assigned'), buttons: [...gitProviderWebButtons] },
				'soft-open',
			),
		];
	}

	const reviewInfo: QuickPickItemOfT<LaunchpadAction>[] = [];

	for (const review of item.reviews) {
		const isCurrentUser = review.reviewer.username === item.currentViewer.username;
		const style = isCurrentUser ? configuration.get('defaultCurrentUserNameStyle') : undefined;
		const reviewerName = isCurrentUser
			? formatCurrentUserDisplayName(review.reviewer.username ?? '', style)
			: review.reviewer.username;
		let reviewLabel: string | undefined;
		const iconPath =
			item.provider.id === GitSelfManagedHostIntegrationId.AzureDevOpsServer ||
			item.provider.id === GitCloudHostIntegrationId.AzureDevOps
				? new ThemeIcon('account')
				: review.reviewer.avatarUrl != null
					? Uri.parse(review.reviewer.avatarUrl)
					: new ThemeIcon('account');
		switch (review.state) {
			case ActionablePullRequestReviewState.Approved:
				reviewLabel =
					reviewerName == null
						? l10n.t('An unknown reviewer approved these changes')
						: l10n.t('{reviewer} approved these changes', { reviewer: reviewerName });
				break;
			case ActionablePullRequestReviewState.ChangesRequested:
				reviewLabel =
					reviewerName == null
						? l10n.t('An unknown reviewer requested changes')
						: l10n.t('{reviewer} requested changes', { reviewer: reviewerName });
				break;
			case ActionablePullRequestReviewState.Commented:
				reviewLabel =
					reviewerName == null
						? l10n.t('An unknown reviewer left a comment review')
						: l10n.t('{reviewer} left a comment review', { reviewer: reviewerName });
				break;
			case ActionablePullRequestReviewState.ReviewRequested:
				reviewLabel =
					reviewerName == null
						? l10n.t("An unknown reviewer hasn't reviewed these changes yet")
						: style === 'you'
							? l10n.t("{reviewer} haven't reviewed these changes yet", { reviewer: reviewerName })
							: l10n.t("{reviewer} hasn't reviewed these changes yet", { reviewer: reviewerName });
				break;
		}

		if (reviewLabel != null) {
			reviewInfo.push(
				createQuickPickItemOfT(
					{ label: reviewLabel, iconPath: iconPath, buttons: [...gitProviderWebButtons] },
					'soft-open',
				),
			);
		}
	}

	return reviewInfo;
}

function getLaunchpadItemDetail(
	actionCategory: LaunchpadActionCategory,
	date: string,
	author: string | null | undefined,
	pr: LaunchpadMergeQueuePullRequest,
): string {
	switch (actionCategory) {
		case 'mergeable':
			return author == null
				? l10n.t('Ready to Merge • {date} by @unknown', { date: date })
				: l10n.t('Ready to Merge • {date} by @{author}', { date: date, author: author });
		case 'unassigned-reviewers':
			return author == null
				? l10n.t('Unassigned Reviewers • {date} by @unknown', { date: date })
				: l10n.t('Unassigned Reviewers • {date} by @{author}', { date: date, author: author });
		case 'failed-checks':
			return author == null
				? l10n.t('Failed Checks • {date} by @unknown', { date: date })
				: l10n.t('Failed Checks • {date} by @{author}', { date: date, author: author });
		case 'conflicts':
			return author == null
				? l10n.t('Resolve Conflicts • {date} by @unknown', { date: date })
				: l10n.t('Resolve Conflicts • {date} by @{author}', { date: date, author: author });
		case 'queue-failing': {
			// Still in the queue reads as failing there; removed from it by the failed run reads as the removal
			const removal = pr.mergeQueue == null ? getLaunchpadMergeQueueStatus(pr) : undefined;
			if (removal != null) {
				return author == null
					? l10n.t('{status} • {date} by @unknown', { status: removal, date: date })
					: l10n.t('{status} • {date} by @{author}', { status: removal, date: date, author: author });
			}

			return author == null
				? l10n.t('Failing in Merge Queue • {date} by @unknown', { date: date })
				: l10n.t('Failing in Merge Queue • {date} by @{author}', { date: date, author: author });
		}
		case 'needs-my-review':
			return author == null
				? l10n.t('Needs Your Review • {date} by @unknown', { date: date })
				: l10n.t('Needs Your Review • {date} by @{author}', { date: date, author: author });
		case 'changes-requested':
			return author == null
				? l10n.t('Changes Requested • {date} by @unknown', { date: date })
				: l10n.t('Changes Requested • {date} by @{author}', { date: date, author: author });
		case 'reviewer-commented':
			return author == null
				? l10n.t('Reviewers Commented • {date} by @unknown', { date: date })
				: l10n.t('Reviewers Commented • {date} by @{author}', { date: date, author: author });
		case 'waiting-for-review':
			return author == null
				? l10n.t('Waiting for Review • {date} by @unknown', { date: date })
				: l10n.t('Waiting for Review • {date} by @{author}', { date: date, author: author });
		case 'queued': {
			const status = getLaunchpadMergeQueueStatus(pr) ?? l10n.t('Queued to merge');
			return author == null
				? l10n.t('{status} • {date} by @unknown', { status: status, date: date })
				: l10n.t('{status} • {date} by @{author}', { status: status, date: date, author: author });
		}
		case 'draft':
			return author == null
				? l10n.t('Draft • {date} by @unknown', { date: date })
				: l10n.t('Draft • {date} by @{author}', { date: date, author: author });
		case 'other':
			return author == null
				? l10n.t('{date} by @unknown', { date: date })
				: l10n.t('{date} by @{author}', { date: date, author: author });
	}
}

function getOpenActionLabel(actionCategory: string, integration: string): string {
	switch (actionCategory) {
		case 'unassigned-reviewers':
			return l10n.t('Assign Reviewers on {integration}', { integration: integration });
		case 'failed-checks':
			return l10n.t('Resolve Failing Checks on {integration}', { integration: integration });
		case 'conflicts':
			return l10n.t('Resolve Conflicts on {integration}', { integration: integration });
		case 'needs-my-review':
			return l10n.t('Start Reviewing on {integration}', { integration: integration });
		case 'changes-requested':
		case 'reviewer-commented':
			return l10n.t('Respond to Reviewers on {integration}', { integration: integration });
		case 'waiting-for-review':
			return l10n.t('Check In with Reviewers on {integration}', { integration: integration });
		case 'draft':
			return l10n.t('View draft on {integration}', { integration: integration });
		default:
			return l10n.t('Open on {integration}', { integration: integration });
	}
}

function getIntegrationTitle(integrationId: string): string {
	switch (integrationId) {
		case GitCloudHostIntegrationId.GitLab:
		case GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted:
			return 'GitLab';
		case GitCloudHostIntegrationId.GitHub:
		case GitSelfManagedHostIntegrationId.CloudGitHubEnterprise:
			return 'GitHub';
		case GitCloudHostIntegrationId.AzureDevOps:
			return 'Azure DevOps';
		case GitSelfManagedHostIntegrationId.AzureDevOpsServer:
			return 'Azure DevOps Server';
		case GitCloudHostIntegrationId.Bitbucket:
			return 'Bitbucket';
		case GitSelfManagedHostIntegrationId.BitbucketServer:
			return 'Bitbucket Data Center';
		default:
			return integrationId;
	}
}

async function updateContextItems(
	container: Container,
	context: Context,
	options?: { force?: boolean; search?: string },
	cancellation?: CancellationToken,
) {
	const result = await container.launchpad.getCategorizedItems(options, cancellation);
	if (context.inSearch) {
		context.searchResult = result;
	} else {
		context.result = result;
		if (container.telemetry.enabled) {
			updateTelemetryContext(context);
		}
	}
	context.connectedIntegrations = await container.launchpad.getConnectedIntegrations();
}

function updateTelemetryContext(context: Context) {
	if (context.telemetryContext == null) return;

	let updatedContext: NonNullable<(typeof context)['telemetryContext']>;

	if (!context.result.items) {
		const errorMessage =
			context.result.error == null
				? 'items not loaded'
				: context.result.error instanceof AuthenticationError
					? context.result.error.message
					: String(context.result.error);
		updatedContext = {
			...context.telemetryContext,
			'items.error': errorMessage,
		};
	} else {
		const grouped = countLaunchpadItemGroups(context.result.items);

		updatedContext = {
			...context.telemetryContext,
			'items.count': context.result.items.length,
			'items.timings.prs': context.result.timings?.prs,
			'items.timings.enrichedItems': context.result.timings?.enrichedItems,
			'groups.count': grouped.size,
		};

		for (const [group, count] of grouped) {
			updatedContext[`groups.${group}.count`] = count;
			updatedContext[`groups.${group}.collapsed`] = context.collapsed.get(group);
		}

		if (context.result.error != null) {
			updatedContext['items.error'] =
				context.result.error instanceof AuthenticationError
					? context.result.error.message
					: String(context.result.error);
		}
	}

	context.telemetryContext = updatedContext;
}
