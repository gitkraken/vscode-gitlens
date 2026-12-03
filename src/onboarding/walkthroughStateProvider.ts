import type { Event } from 'vscode';
import { Disposable, env, EventEmitter } from 'vscode';
import { wait } from '@gitlens/utils/promise.js';
import { SubscriptionState } from '../constants.subscription.js';
import type { TrackedUsageKeys } from '../constants.telemetry.js';
import type { GraphWalkthroughContextKeys, WalkthroughContextKeys } from '../constants.walkthroughs.js';
import type { Container } from '../container.js';
import type { SubscriptionChangeEvent } from '../plus/gk/subscriptionService.js';
import { setContext } from '../system/-webview/context.js';
import type { UsageChangeEvent } from './usageTracker.js';

type WalkthroughUsage = {
	subscriptionStates?: SubscriptionState[] | Readonly<SubscriptionState[]>;
	subscriptionCommands?: TrackedUsageKeys[] | Readonly<TrackedUsageKeys[]>;
	usage: TrackedUsageKeys[];
};

const triedProStates: Readonly<SubscriptionState[]> = [
	SubscriptionState.Trial,
	SubscriptionState.TrialExpired,
	SubscriptionState.TrialReactivationEligible,
	SubscriptionState.Paid,
	SubscriptionState.PaidExpired,
];

const tryProCommands: Readonly<TrackedUsageKeys[]> = ['command:gitlens.plus.reactivateProTrial:executed'];

const walkthroughRequiredMapping: Readonly<Map<WalkthroughContextKeys, WalkthroughUsage>> = new Map<
	WalkthroughContextKeys,
	WalkthroughUsage
>([
	[
		'gettingStarted',
		{
			subscriptionStates: triedProStates,
			subscriptionCommands: tryProCommands,
			usage: [],
		},
	],
	[
		'visualizeCodeHistory',
		{
			subscriptionStates: triedProStates,
			subscriptionCommands: tryProCommands,
			usage: [
				'graphView:shown',
				'graphWebview:shown',
				'commitDetailsView:shown',
				'command:gitlens.showGraph:executed',
				'command:gitlens.showGraphPage:executed',
				'command:gitlens.showGraphView:executed',
				'command:gitlens.showInCommitGraph:executed',
				'command:gitlens.showInCommitGraphView:executed',
			],
		},
	],
	['gitBlame', { usage: ['command:gitlens.toggleFileBlame:executed', 'command:gitlens.toggleLineBlame:executed'] }],
	[
		'prReviews',
		{
			subscriptionStates: triedProStates,
			subscriptionCommands: tryProCommands,
			usage: [
				'launchpadView:shown',
				'worktreesView:shown',
				'command:gitlens.showLaunchpad:executed',
				'command:gitlens.showLaunchpadView:executed',
				'command:gitlens.git.worktree:executed',
				'command:gitlens.git.worktree.create:executed',
				'command:gitlens.git.worktree.delete:executed',
				'command:gitlens.git.worktree.open:executed',
			],
		},
	],
	[
		'aiFeatures',
		{
			usage: [
				'command:gitlens.ai.explainBranch:executed',
				'command:gitlens.ai.explainCommit:executed',
				'command:gitlens.ai.explainStash:executed',
				'command:gitlens.ai.explainWip:executed',
				'command:gitlens.ai.generateChangelog:executed',
				'command:gitlens.ai.generateCommitMessage:executed',
				'command:gitlens.ai.explainBranch:graph:executed',
				'command:gitlens.ai.explainBranch:views:executed',
				'command:gitlens.ai.explainCommit:graph:executed',
				'command:gitlens.ai.explainCommit:views:executed',
				'command:gitlens.ai.explainStash:graph:executed',
				'command:gitlens.ai.explainStash:views:executed',
				'command:gitlens.ai.explainWip:graph:executed',
				'command:gitlens.ai.explainWip:views:executed',
				'command:gitlens.ai.generateChangelogFrom:graph:executed',
				'command:gitlens.ai.generateChangelogFrom:views:executed',
				'command:gitlens.ai.generateCommitMessage:scm:executed',
				'command:gitlens.ai.generateChangelog:views:executed',
				'action:gitlens.ai.generateCommits:happened',
			],
		},
	],
	[
		'kepler',
		{
			// `command:gitlens.getKepler:executed` is a PERSISTED usage key (`storage.get('usages')`)
			// from before `gitlens.getKepler` was renamed to `gitlens.kepler.openProductPage`. It stays
			// alongside the new key because dropping it would silently un-complete this step for every
			// existing user who already triggered it under the old id.
			usage: [
				'command:gitlens.welcome.openKepler:executed',
				'command:gitlens.getKepler:executed',
				'command:gitlens.kepler.openProductPage:executed',
				// Tracked by `KeplerService` when it detects an installed Kepler, so a user who already
				// has it isn't invited to get it
				'action:gitlens.kepler.installed:happened',
			],
		},
	],
	[
		'mcpFeatures',
		{
			usage: [
				'command:gitlens.ai.mcp.install:executed',
				'command:gitlens.ai.mcp.reinstall:executed',
				'action:gitlens.mcp.ipcRequest:happened',
				'action:gitlens.ai.openInAgent:happened',
				'action:gitlens.mcp.bundledMcpDefinitionProvided:happened',
			],
		},
	],
]);

const graphWalkthroughRequiredMapping: Readonly<Map<GraphWalkthroughContextKeys, WalkthroughUsage>> = new Map<
	GraphWalkthroughContextKeys,
	WalkthroughUsage
>([
	[
		'graphAgentMonitoring',
		{
			usage: ['action:gitlens.graph.overview.shown:happened'],
		},
	],
	[
		'graphParallelWork',
		{
			usage: ['action:gitlens.graph.scope.changed:happened'],
		},
	],
	[
		'graphAiReview',
		{
			usage: ['action:gitlens.graph.details.reviewMode:happened'],
		},
	],
	[
		'graphCompose',
		{
			usage: ['action:gitlens.graph.details.composeMode:happened'],
		},
	],
	[
		'graphCompare',
		{
			usage: ['action:gitlens.graph.details.compareMode:happened'],
		},
	],
	[
		'graphNextSteps',
		{
			usage: ['action:gitlens.graph.details.wipShown:happened'],
		},
	],
]);

export class WalkthroughStateProvider implements Disposable {
	private readonly _onDidChangeProgress = new EventEmitter<void>();
	get onDidChangeProgress(): Event<void> {
		return this._onDidChangeProgress.event;
	}

	readonly walkthroughSize = walkthroughRequiredMapping.size;
	readonly graphWalkthroughSize = graphWalkthroughRequiredMapping.size;

	protected disposables: Disposable[] = [];
	private readonly completed = new Set<WalkthroughContextKeys>();
	private readonly graphCompleted = new Set<GraphWalkthroughContextKeys>();
	private subscriptionState: SubscriptionState | undefined;

	readonly isWalkthroughSupported = isWalkthroughSupported();

	constructor(private readonly container: Container) {
		if (this.isWalkthroughSupported) {
			void setContext('gitlens:walkthroughSupported', true);
		}

		this.disposables.push(
			this._onDidChangeProgress,
			this.container.usage.onDidChange(this.onUsageChanged, this),
			this.container.subscription.onDidChange(this.onSubscriptionChanged, this),
		);

		void this.initializeState();
	}

	private async initializeState() {
		this.subscriptionState = (await this.container.subscription.getSubscription(true)).state;

		for (const key of walkthroughRequiredMapping.keys()) {
			if (this.validateStep(key)) {
				void this.completeStep(key);
			}
		}

		for (const key of graphWalkthroughRequiredMapping.keys()) {
			if (this.validateGraphStep(key)) {
				void this.completeGraphStep(key);
			}
		}

		this._onDidChangeProgress.fire(undefined);
	}

	private onUsageChanged(e: UsageChangeEvent | void) {
		const usageTrackingKey = e?.key;
		if (!usageTrackingKey) {
			return;
		}

		const stepsToValidate = this.getStepsFromUsage(usageTrackingKey);
		let shouldFire = false;
		for (const step of stepsToValidate) {
			// no need to check if the step is already completed
			if (this.completed.has(step)) {
				continue;
			}

			if (this.validateStep(step)) {
				void this.completeStep(step);
				this.container.telemetry.sendEvent('walkthrough/completion', {
					'context.key': step,
				});
				shouldFire = true;
			}
		}

		const graphStepsToValidate = this.getGraphStepsFromUsage(usageTrackingKey);
		for (const step of graphStepsToValidate) {
			if (this.graphCompleted.has(step)) {
				continue;
			}

			if (this.validateGraphStep(step)) {
				void this.completeGraphStep(step);
				this.container.telemetry.sendEvent('walkthrough/completion', {
					'context.key': step,
				});
				shouldFire = true;
			}
		}

		if (shouldFire) {
			this._onDidChangeProgress.fire(undefined);
		}
	}

	private onSubscriptionChanged(e: SubscriptionChangeEvent) {
		this.subscriptionState = e.current.state;
		const stepsToValidate = this.getStepsFromSubscriptionState(e.current.state);
		let shouldFire = false;
		for (const step of stepsToValidate) {
			// no need to check if the step is already completed
			if (this.completed.has(step)) {
				continue;
			}

			if (this.validateStep(step)) {
				void this.completeStep(step);
				this.container.telemetry.sendEvent('walkthrough/completion', {
					'context.key': step,
				});
				shouldFire = true;
			}
		}
		if (shouldFire) {
			this._onDidChangeProgress.fire(undefined);
		}
	}

	private _isInitialized: boolean = false;
	private _initPromise: Promise<void> | undefined;
	/**
	 * Walkthrough view is not ready to listen to context changes immediately after opening VSCode with the walkthrough page opened
	 * As we're not able to check if the walkthrough is ready, we need to add a delay.
	 * The 1s delay will not be too annoying for user but it's enough to init
	 */
	private async waitForWalkthroughInitialized() {
		if (this._isInitialized) {
			return;
		}

		this._initPromise ??= wait(1000).then(() => {
			this._isInitialized = true;
		});
		await this._initPromise;
	}

	/**
	 * Set up the walkthrough step completed.
	 * According to [VSCode docs](https://code.visualstudio.com/api/references/contribution-points?source=post_page#Completion-events)
	 * we don't have an ability to reset the flag
	 */
	private async completeStep(key: WalkthroughContextKeys) {
		this.completed.add(key);
		await this.waitForWalkthroughInitialized();
		void setContext(`gitlens:walkthroughState:${key}`, true);
	}

	get doneCount(): number {
		return this.completed.size;
	}

	get progress(): number {
		return this.doneCount / this.walkthroughSize;
	}

	getState(): Map<WalkthroughContextKeys, boolean> {
		const state = new Map<WalkthroughContextKeys, boolean>();
		for (const key of walkthroughRequiredMapping.keys()) {
			state.set(key, this.completed.has(key));
		}
		return state;
	}

	get graphDoneCount(): number {
		return this.graphCompleted.size;
	}

	get graphProgress(): number {
		return this.graphDoneCount / this.graphWalkthroughSize;
	}

	getGraphState(): Map<GraphWalkthroughContextKeys, boolean> {
		const state = new Map<GraphWalkthroughContextKeys, boolean>();
		for (const key of graphWalkthroughRequiredMapping.keys()) {
			state.set(key, this.graphCompleted.has(key));
		}
		return state;
	}

	dispose(): void {
		Disposable.from(...this.disposables).dispose();
	}

	private getStepsFromUsage(usageKey: TrackedUsageKeys): WalkthroughContextKeys[] {
		const keys: WalkthroughContextKeys[] = [];
		for (const [key, { subscriptionCommands, usage }] of walkthroughRequiredMapping) {
			if (subscriptionCommands?.includes(usageKey) || usage.includes(usageKey)) {
				keys.push(key);
			}
		}

		return keys;
	}

	private getStepsFromSubscriptionState(_state: SubscriptionState): WalkthroughContextKeys[] {
		const keys: WalkthroughContextKeys[] = [];
		for (const [key, { subscriptionStates }] of walkthroughRequiredMapping) {
			if (subscriptionStates != null) {
				keys.push(key);
			}
		}

		return keys;
	}

	private async completeGraphStep(key: GraphWalkthroughContextKeys) {
		this.graphCompleted.add(key);
		await this.waitForWalkthroughInitialized();
		void setContext(`gitlens:walkthroughState:${key}`, true);
	}

	private getGraphStepsFromUsage(usageKey: TrackedUsageKeys): GraphWalkthroughContextKeys[] {
		const keys: GraphWalkthroughContextKeys[] = [];
		for (const [key, { usage }] of graphWalkthroughRequiredMapping) {
			if (usage.includes(usageKey)) {
				keys.push(key);
			}
		}
		return keys;
	}

	private validateGraphStep(key: GraphWalkthroughContextKeys): boolean {
		const mapping = graphWalkthroughRequiredMapping.get(key);
		if (mapping == null) return false;

		const { usage } = mapping;
		if (usage.length > 0 && !usage.some(event => this.container.usage.isUsed(event))) {
			return false;
		}
		return true;
	}

	private validateStep(key: WalkthroughContextKeys): boolean {
		const { subscriptionStates, subscriptionCommands, usage } = walkthroughRequiredMapping.get(key)!;

		let subscriptionState: boolean | undefined;
		if (subscriptionStates != null && subscriptionStates.length > 0) {
			subscriptionState = this.subscriptionState != null && subscriptionStates.includes(this.subscriptionState);
		}
		let subscriptionCommandState: boolean | undefined;
		if (subscriptionCommands != null && subscriptionCommands.length > 0) {
			subscriptionCommandState = subscriptionCommands.some(event => this.container.usage.isUsed(event));
		}
		if (
			(subscriptionState === undefined && subscriptionCommandState === false) ||
			(subscriptionState === false && subscriptionCommandState !== true)
		) {
			return false;
		}

		if (usage.length > 0 && !usage.some(event => this.container.usage.isUsed(event))) {
			return false;
		}
		return true;
	}
}

const walkthroughsUnsupportedByApp = ['Cursor', 'Qoder', 'Trae', 'Void'];
export function isWalkthroughSupported(): boolean {
	return !walkthroughsUnsupportedByApp.includes(env.appName);
}
