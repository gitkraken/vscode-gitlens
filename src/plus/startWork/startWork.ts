import { l10n, window } from 'vscode';
import { isWeb } from '@env/platform.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { IssueShape } from '@gitlens/git/models/issue.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { getBranchNameWithoutRemote } from '@gitlens/utils/gitRefs.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import type { AsyncStepResultGenerator, StepSelection } from '../../commands/quick-wizard/models/steps.js';
import { StepResultBreak } from '../../commands/quick-wizard/models/steps.js';
import { getSteps } from '../../commands/quick-wizard/utils/quickWizard.utils.js';
import { canPickStepContinue, createPickStep } from '../../commands/quick-wizard/utils/steps.utils.js';
import type { Source, Sources } from '../../constants.telemetry.js';
import type { Container } from '../../container.js';
import { getPresentableErrorMessage } from '../../errors.js';
import type { GlRepository } from '../../git/models/repository.js';
import { locateOrCloneRepository } from '../../git/utils/-webview/repository.utils.js';
import type { QuickPickItemOfT } from '../../quickpicks/items/common.js';
import { createQuickPickItemOfT } from '../../quickpicks/items/common.js';
import type { DirectiveQuickPickItem } from '../../quickpicks/items/directive.js';
import { createDirectiveQuickPickItem, Directive } from '../../quickpicks/items/directive.js';
import { executeCoreCommand } from '../../system/-webview/command.js';
import { configuration } from '../../system/-webview/configuration.js';
import type { AgentRoute } from '../agents/agentDescriptor.js';
import type { ResolveAgentFlowResult } from '../agents/agentPicker.js';
import { buildAgentResolvedTelemetryData, getRequestedAgentRoute, resolveAgentFlow } from '../agents/agentPicker.js';
import type { StartWorkChatAction } from '../chat/chatActions.js';
import { getKeplerRepoPath, startKeplerTask } from '../kepler/keplerTask.js';
import type { StartWorkContext, StartWorkStepState } from './startWorkBase.js';
import { StartWorkBaseCommand } from './startWorkBase.js';
import { createBranchNameFromIssue } from './utils/-webview/startWork.utils.js';

export interface StartWorkCommandArgs {
	readonly command: 'startWork';
	source?: Sources | Source;

	// Pre-select issue by URL (skips issue picker)
	issueUrl?: string;

	// Use smart defaults and skip unnecessary steps
	useDefaults?: boolean;

	// Open chat on after branch/worktree is opened
	openChatOnComplete?: boolean;

	// Activates the manual-vs-agent flow after issue selection:
	//   - `'ask'`    : defer to the persisted `gitlens.ai.openInAgent` setting (default: pre-picker)
	//   - `'manual'` : force manual — skip chat hand-off entirely, regardless of persisted setting
	//   - `'agent'`  : force agent — skip the pre-picker and go straight to the agent picker (or the
	//                  persisted `gitlens.ai.defaultAgent` if set and available)
	//   - `'kepler'` : hand off to Kepler without creating a branch/worktree, or ask when Kepler
	//                  can't serve this item
	//   - undefined  : do not run the new flow; legacy `openChatOnComplete` behavior applies
	showOpenInAgent?: AgentRoute;

	// Instructions to include in the AI prompt
	instructions?: string;

	// Result tracking for programmatic usage
	result?: Deferred<{ branch: GitBranch; worktree?: GitWorktree }>;
}

export class StartWorkCommand extends StartWorkBaseCommand {
	overrides?: undefined;

	protected override get openRepositoriesOnly(): boolean {
		return this.hasOpenRepositories;
	}

	constructor(container: Container, args?: StartWorkCommandArgs) {
		super(container, { ...args, command: 'startWork' });

		// Populate initialState with args for CLI/programmatic usage
		this.initialState = {
			...this.initialState,
			issueUrl: args?.issueUrl,
			instructions: args?.instructions,
			useDefaults: args?.useDefaults,
			openChatOnComplete: args?.openChatOnComplete,
			showOpenInAgent: getRequestedAgentRoute(args),
			result: args?.result,
		};
	}

	protected override async *continuation(
		state: StartWorkStepState,
		context: StartWorkContext,
	): AsyncStepResultGenerator<void> {
		const issue = state.item.issue;
		const hasOpenRepos = this.hasOpenRepositories;
		let repo = issue && (await this.getIssueRepositoryIfExists(issue));

		if (repo == null) {
			// Hard contract (mirrors startReview): never pop an interactive prompt when running
			// unattended (MCP/CLI pass useDefaults) — fail deterministically instead.
			if (state.useDefaults) {
				const repository =
					issue.repository != null ? `${issue.repository.owner}/${issue.repository.repo}` : undefined;
				// Kept in English: this reaches a programmatic (MCP/agent) caller via `state.result`, which
				// mirrors the English-only protocol-message half of the `StartReviewError` dual pattern.
				const message = `No local repository found${
					repository != null ? ` for ${repository}` : ''
				}. Please clone the repository first.`;
				state.result?.cancel(new Error(message));
				// A programmatic (MCP/agent) caller surfaces the settled error itself — don't also pop a
				// notification in the user's editor for a command they never typed (mirrors the sibling
				// MCP guards in `StartWorkBaseCommand.steps`)
				if (this.source.source !== 'mcp') {
					void window.showErrorMessage(
						repository != null
							? l10n.t(
									'Failed to start work: No local repository found for {repository}. Please clone the repository first.',
									{ repository: repository },
								)
							: l10n.t(
									'Failed to start work: No local repository found. Please clone the repository first.',
								),
					);
				}

				return;
			}

			// KEEP: the branch wizard's repo picker lists only open repos and dead-ends when there are none
			if (!hasOpenRepos) {
				const located = yield* this.pickNoRepositoryFoundStep(state, context, issue);
				if (located === StepResultBreak || located == null) return;

				repo = located;
			}
		}

		// Determine defaults when useDefaults is enabled
		let defaultReference = undefined;

		if (state.useDefaults && repo) {
			// Get default branch (returns remote branch name like "origin/main")
			const defaultBranchName = await repo.git.branches.getDefaultBranchName();
			if (defaultBranchName) {
				// Strip remote prefix to get local branch name (e.g., "origin/main" -> "main")
				const localBranchName = getBranchNameWithoutRemote(defaultBranchName);

				// Get the local version of the default branch
				const defaultBranch = await repo.git.branches.getBranch(localBranchName);
				if (defaultBranch) {
					defaultReference = defaultBranch;
				}
			}

			if (defaultReference == null) {
				const repository =
					issue.repository != null ? `${issue.repository.owner}/${issue.repository.repo}` : repo.name;
				state.result?.cancel(
					new Error(
						`Unable to resolve the default branch for ${repository}. Fetch the remote and make sure its default branch exists locally.`,
					),
				);
				if (this.source.source !== 'mcp') {
					void window.showErrorMessage(
						l10n.t(
							'Failed to start work: Unable to resolve the default branch for {repository}. Fetch the remote and make sure its default branch exists locally.',
							{ repository: repository },
						),
					);
				}

				return;
			}
		}

		let branchName: string | undefined;
		if (issue) {
			try {
				branchName = createBranchNameFromIssue(issue, configuration.get('startWork.branchNameFormat'));
			} catch (ex) {
				if (state.useDefaults) {
					// Kept in English like the other `state.result` cancels; the localized `ex` is for the notification only
					state.result?.cancel(
						new Error('The Start Work branch name format setting produces an invalid branch name', {
							cause: ex,
						}),
					);
					if (this.source.source !== 'mcp') {
						void window.showErrorMessage(getPresentableErrorMessage(ex));
					}

					return;
				}

				void window.showErrorMessage(
					l10n.t(
						'Unable to format the branch name: {0} Enter a branch name to continue.',
						getPresentableErrorMessage(ex),
					),
				);
			}
		}

		// When `showOpenInAgent` is set, run the manual-vs-agent flow (overriding the persisted
		// route for this invocation). Otherwise, fall back to the legacy `openChatOnComplete`
		// behavior — always hand off to the host IDE chat.
		// Defense-in-depth: skip the agent flow entirely when AI is disabled (org or user setting),
		// even if a caller passed `showOpenInAgent`. UI surfaces gate, but the wizard enforces too.
		const aiAllowed = this.container.ai.allowed;
		let chatAction: StartWorkChatAction | undefined;
		if (aiAllowed && state.showOpenInAgent != null && issue) {
			// yield* so any picker steps go through the wizard machinery (NOT standalone QuickPicks,
			// which collide with the wizard's still-alive picker and silently exit the wizard).
			const flow = yield* resolveAgentFlow(this.container, {
				useDefaults: state.useDefaults,
				requestedRoute: state.showOpenInAgent,
				item: { kind: 'issue', providerId: issue.provider.id },
			});
			if (flow === StepResultBreak) return;

			this.sendAgentResolvedTelemetry(flow, context);

			if (flow.kind === 'cancel') return;

			// Kepler creates its own worktree for the task, so return BEFORE `getSteps` below — no
			// branch, no worktree. `state.result` can't be fulfilled without a branch, so settle it
			// with the reason rather than the base command's generic "cancelled".
			if (flow.kind === 'kepler') {
				state.result?.cancel(new Error('Start Work was handed off to Kepler'));
				void startKeplerTask(
					this.container,
					{
						intent: 'start-work',
						item: {
							kind: 'issue',
							url: issue.url,
							provider: { id: issue.provider.id, name: issue.provider.name },
						},
						repoPath: getKeplerRepoPath(this.container, repo?.path),
					},
					this.source,
					{ install: flow.install },
				);
				return;
			}

			if (flow.kind === 'agent') {
				chatAction = {
					type: 'startWork',
					issue: issue,
					instructions: state.instructions,
					agent: flow.descriptor,
				};
			}
			// flow.kind === 'manual' → leave chatAction undefined → no chat hand-off
		} else if (state.openChatOnComplete && issue) {
			chatAction = { type: 'startWork', issue: issue, instructions: state.instructions };
		}

		// When useDefaults is true, set repo directly to skip picker.
		// Otherwise, use suggestedRepo to hint at the picker. Also set repo directly when
		// there are no open repositories — a located-but-closed repo is added closed and
		// never appears in the picker's openRepositories list, so a suggestion would dead-end.
		const skipRepoPicker = state.useDefaults || !hasOpenRepos;

		yield* getSteps(
			this.container,
			{
				command: 'branch',
				confirm: state.useDefaults ? false : undefined,
				state: {
					subcommand: 'create',
					repo: skipRepoPicker ? repo : undefined,
					suggestedRepo: skipRepoPicker ? undefined : repo,
					reference: defaultReference,
					name: state.useDefaults ? branchName : undefined,
					suggestedName: branchName,
					flags: state.useDefaults ? ['--worktree'] : [],
					confirmOptions: ['--switch', '--worktree'],
					associateWithIssue: issue,
					// Agent-aware post-create open behavior:
					//   - CLI agent: skip the open step ('none'). The CLI dispatch opens a terminal
					//     in the current window with `cwd = worktree.uri.fsPath`; a window switch
					//     would tear down that terminal.
					//   - Non-CLI agent (IDE chat, Claude extension, legacy): force a new window
					//     ('new') so the deep-link bridge fires reliably. Without this, the "open
					//     after create" prompt may default to "don't open" and the agent dispatch
					//     sits in secret storage until manual window reload.
					//   - No agent: honor `useDefaults` if set, else fall through to the user's setting.
					worktreeDefaultOpen:
						chatAction?.agent?.kind === 'cli'
							? 'none'
							: chatAction?.agent != null || state.useDefaults
								? 'new'
								: undefined,
					result: state.result,
					chatAction: chatAction,
				},
			},
			context,
			this.startedFrom,
		);
	}

	/**
	 * Offers a way forward when no repository is open and none could be located/opened for the
	 * selected issue — cloning, choosing a local folder, or (on the web) opening a remote
	 * repository. Cloning/choosing a folder locates-or-adds the repository and returns it so the
	 * wizard can continue into branch creation; `undefined` ends the wizard.
	 */
	private async *pickNoRepositoryFoundStep(
		state: StartWorkStepState,
		context: StartWorkContext,
		issue: IssueShape,
	): AsyncStepResultGenerator<GlRepository | undefined> {
		type NoRepositoryAction = 'clone' | 'folder' | 'open-remote';

		const name = issue.repository != null ? `${issue.repository.owner}/${issue.repository.repo}` : undefined;
		const remoteUrl = issue.repository?.url;

		const items: (DirectiveQuickPickItem | QuickPickItemOfT<NoRepositoryAction>)[] = [];

		// `name != null` is implied by `remoteUrl != null` (both derive from `issue.repository`), but
		// testing it narrows `name` for the detail below instead of needing a non-null assertion
		if (!isWeb && remoteUrl != null && name != null) {
			items.push(
				createQuickPickItemOfT<NoRepositoryAction>(
					{
						label: l10n.t('Clone Repository...'),
						detail: l10n.t('Clone {name} to start work on this issue', { name: name }),
					},
					'clone',
				),
			);
		}

		if (!isWeb) {
			items.push(
				createQuickPickItemOfT<NoRepositoryAction>(
					{
						label: l10n.t('Choose a Local Folder...'),
						detail: l10n.t('Choose a folder containing the repository for this issue'),
					},
					'folder',
				),
			);
		} else {
			items.push(
				createQuickPickItemOfT<NoRepositoryAction>(
					{
						label: l10n.t('Open a Remote Repository...'),
						detail: l10n.t('Work with a repository without cloning it locally'),
					},
					'open-remote',
				),
			);
		}

		items.push(createDirectiveQuickPickItem(Directive.Cancel));

		const step = createPickStep<QuickPickItemOfT<NoRepositoryAction>>({
			title: context.title,
			placeholder:
				name != null
					? l10n.t('Unable to locate a local repository for {name}, choose how to find it', { name: name })
					: l10n.t('Unable to locate a local repository for this issue, choose how to find it'),
			items: items,
			// This step runs inside `continuation`, past the wizard's step loop — there's nothing to go
			// back to, and a Back press here would read as a silent wizard exit. Don't offer the button.
			canGoBack: false,
		});

		const selection: StepSelection<typeof step> = yield step;
		if (!canPickStepContinue(step, state, selection)) return undefined;

		const action = selection[0].item;
		switch (action) {
			case 'clone':
			case 'folder': {
				// Freeze the step while the native dialog/clone runs — otherwise losing focus hides
				// the quickpick and the wizard machinery resolves the step as cancelled, tearing the
				// wizard down before branch creation can continue.
				const resume = step.freeze?.();
				try {
					return await locateOrCloneRepository(this.container, action, {
						name: name ?? 'this issue',
						remoteUrl: remoteUrl,
					});
				} catch (ex) {
					// Only resume when we're not continuing. On success the flow advances into branch
					// creation and never returns to this picker, so unfreezing there would re-`show()` an
					// already-answered quickpick and re-arm close-on-focus-out over the next step — the
					// same reason `confirmIntegrationConnectStep` hands its disposable back to the caller
					// instead of using `using`.
					resume?.dispose();

					if (!isCancellationError(ex)) {
						void window.showErrorMessage(
							l10n.t('Failed to start work: {error}', { error: getPresentableErrorMessage(ex) }),
						);
					}
					return undefined;
				}
			}
			case 'open-remote':
				// Await so a missing RemoteHub (the command is contributed by the Remote Repositories
				// extension, not GitLens) surfaces instead of vanishing with the wizard, mirroring the
				// clone/folder branch above
				try {
					await executeCoreCommand('remoteHub.openRepository');
				} catch (ex) {
					void window.showErrorMessage(
						l10n.t('Failed to start work: {error}', { error: getPresentableErrorMessage(ex) }),
					);
				}

				return undefined;
		}
	}

	private sendAgentResolvedTelemetry(result: ResolveAgentFlowResult, context: StartWorkContext) {
		if (!this.container.telemetry.enabled) return;

		this.container.telemetry.sendEvent(
			'startWork/agent/resolved',
			{ ...context.telemetryContext!, connected: true, ...buildAgentResolvedTelemetryData(result) },
			this.source,
		);
	}
}
