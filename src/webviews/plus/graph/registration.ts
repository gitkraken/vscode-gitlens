import type { Comment, CommentReply, CommentThread, TextEditor, Uri } from 'vscode';
import { Disposable, l10n, ViewColumn, window, workspace } from 'vscode';
import type { GitReference } from '@gitlens/git/models/reference.js';
import type { SearchQuery } from '@gitlens/git/models/search.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import { isUri } from '@gitlens/utils/uri.js';
import type { Source } from '../../../constants.telemetry.js';
import type { Container } from '../../../container.js';
import { GitUri } from '../../../git/gitUri.js';
import { GlRepository } from '../../../git/models/repository.js';
import { showRepositoryPicker } from '../../../quickpicks/repositoryPicker.js';
import { executeCommand, registerCommand } from '../../../system/-webview/command.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { loadChunk } from '../../../system/-webview/loadChunk.js';
import { getScmResourceFolderUri, getScmResourceUri, isScm } from '../../../system/-webview/scm.js';
import { getNodeRepoPath, ViewNode } from '../../../views/nodes/abstract/viewNode.js';
import type { BranchNode } from '../../../views/nodes/branchNode.js';
import type { CommitFileNode } from '../../../views/nodes/commitFileNode.js';
import type { CommitNode } from '../../../views/nodes/commitNode.js';
import { PullRequestNode } from '../../../views/nodes/pullRequestNode.js';
import type { StashNode } from '../../../views/nodes/stashNode.js';
import type { TagNode } from '../../../views/nodes/tagNode.js';
import type {
	WebviewPanelShowCommandArgs,
	WebviewPanelsProxy,
	WebviewsController,
	WebviewViewProxy,
} from '../../webviewsController.js';
import type {
	GraphActionTarget,
	GraphCompareSeed,
	GraphComposeScopeSeed,
	GraphHealthTab,
	GraphIntent,
	GraphScopeBranch,
	GraphScopeOrigin,
	GraphShowAction,
	GraphSidebarPanel,
	State,
} from './protocol.js';
import { stepReviewReading } from './reviewReading.js';
import {
	cancelReviewCommentEdit,
	deleteReviewComment,
	deleteReviewThread,
	discardReviewThread,
	disposeReviewThreads,
	editReviewComment,
	runReviewThreadAction,
	runReviewThreadReply,
	saveReviewComment,
} from './reviewThreads.js';

export type GraphWebviewShowingArgs = [
	| GlRepository
	| { ref: GitReference; source?: Source }
	/** `intent` is carried by the caller rather than sniffed in `onShowing`: once a `file:"…"`
	 *  search is a query string it is indistinguishable from a user-typed search, so the two
	 *  history commands tag themselves. */
	| { repository: GlRepository; search?: SearchQuery; intent?: GraphIntent; source?: Source }
	| { repository: GlRepository; compare: GraphCompareSeed; source?: Source }
	| { sidebarPanel: GraphSidebarPanel; source?: Source }
	| { displayMode: 'health'; tab?: GraphHealthTab; repository?: GlRepository; source?: Source }
	/** Opens the Send Feedback dialog on the already-open graph (the panel's title-toolbar command). */
	| { feedback: true; source?: Source }
	| {
			action: GraphShowAction;
			target?: GraphActionTarget;
			source?: Source;
			composeInstructions?: string;
			composeScope?: GraphComposeScopeSeed;
			agentSessionId?: string;
			revealOnly?: boolean;
			followed?: boolean;
			scopeBranch?: GraphScopeBranch;
			scopeOrigin?: GraphScopeOrigin;
	  }
	| undefined,
];

export type ShowInCommitGraphCommandArgs =
	| { ref: GitReference; preserveFocus?: boolean; source?: Source; viewColumn?: ViewColumn }
	| {
			repository: GlRepository;
			search?: SearchQuery;
			/** See {@link GraphWebviewShowingArgs} — the history commands tag their own intent
			 *  because a `file:"…"` query is indistinguishable from a user-typed search. */
			intent?: GraphIntent;
			selectSha?: string;
			preserveFocus?: boolean;
			source?: Source;
			viewColumn?: ViewColumn;
	  }
	| {
			repository: GlRepository;
			compare: GraphCompareSeed;
			preserveFocus?: boolean;
			source?: Source;
			viewColumn?: ViewColumn;
	  }
	| GlRepository
	| BranchNode
	| CommitNode
	| CommitFileNode
	| PullRequestNode
	| StashNode
	| TagNode;

export function registerGraphWebviewPanel(
	controller: WebviewsController,
): WebviewPanelsProxy<'gitlens.graph', GraphWebviewShowingArgs, State> {
	return controller.registerWebviewPanel<'gitlens.graph', State, State, GraphWebviewShowingArgs>(
		{ id: 'gitlens.showGraphPage', options: { preserveInstance: true } },
		{
			id: 'gitlens.graph',
			fileName: 'graph.html',
			iconPath: 'images/gitlens-icon.png',
			title: l10n.t('Commit Graph'),
			contextKeyPrefix: `gitlens:webview:graph`,
			trackingFeature: 'graphWebview',
			type: 'graph',
			plusFeature: true,
			column: ViewColumn.Active,
			webviewHostOptions: {
				retainContextWhenHidden: true,
				enableFindWidget: false,
			},
			allowMultipleInstances: configuration.get('graph.allowMultiple'),
		},
		async (container, host) => {
			const { GraphWebviewProvider } = await loadChunk(
				() => import(/* webpackChunkName: "webview-graph" */ './graphWebview.js'),
			);
			return new GraphWebviewProvider(container, host);
		},
	);
}

export function registerGraphWebviewView(
	controller: WebviewsController,
): WebviewViewProxy<'gitlens.views.graph', GraphWebviewShowingArgs, State> {
	return controller.registerWebviewView<'gitlens.views.graph', State, State, GraphWebviewShowingArgs>(
		{
			id: 'gitlens.views.graph',
			fileName: 'graph.html',
			title: l10n.t('Commit Graph'),
			contextKeyPrefix: `gitlens:webviewView:graph`,
			trackingFeature: 'graphView',
			type: 'graph',
			plusFeature: true,
			webviewHostOptions: {
				retainContextWhenHidden: true,
			},
		},
		async (container, host) => {
			const { GraphWebviewProvider } = await loadChunk(
				() => import(/* webpackChunkName: "webview-graph" */ './graphWebview.js'),
			);
			return new GraphWebviewProvider(container, host);
		},
	);
}

async function showRepositoryHealth(
	tab: GraphHealthTab,
	repository: GlRepository | undefined,
	source: Source | undefined,
): Promise<void> {
	const showingArg = {
		displayMode: 'health',
		tab: tab,
		repository: repository,
		source: source,
	} satisfies GraphWebviewShowingArgs[0];

	// KEEP: the view command takes its showing-args raw; only the panel command takes a leading options object
	if (configuration.get('graph.layout') === 'panel') {
		await executeCommand('gitlens.showGraphView', showingArg);
		return;
	}

	await executeCommand<WebviewPanelShowCommandArgs>('gitlens.showGraphPage', { source: source }, showingArg);
}

export function registerGraphWebviewCommands<T>(
	container: Container,
	panels: WebviewPanelsProxy<'gitlens.graph', GraphWebviewShowingArgs, T>,
): Disposable {
	if (DEBUG) {
		void import(/* webpackChunkName: "__debug__" */ './__debug__signInGateDebug.js').then(m => {
			m.registerSignInGateDebug(container, panels);
		});
	}

	/** Routes to the best graph surface: an existing/visible instance wins over the configured
	 *  layout, so the request lands on the graph the user is looking at instead of opening a
	 *  second one in the other surface. */
	function showOnBestGraphSurface(
		options: { preserveFocus?: boolean; column?: ViewColumn; source?: Source },
		...args: GraphWebviewShowingArgs
	): void {
		const { preserveFocus = false, column, source } = options;
		if (configuration.get('graph.layout') === 'panel') {
			if (!container.views.graph.visible) {
				const instance = panels.getBestInstance({ preserveFocus: preserveFocus }, ...args);
				if (instance != null) {
					void instance.show({ preserveFocus: preserveFocus, column: column, source: source }, ...args);
					return;
				}
			}

			void container.views.graph.show({ preserveFocus: preserveFocus, source: source }, ...args);
		} else {
			const instance = panels.getBestInstance({ preserveFocus: preserveFocus }, ...args);
			if (instance != null) {
				void instance.show({ preserveFocus: preserveFocus, column: column, source: source }, ...args);
				return;
			}

			if (container.views.graph.visible) {
				void container.views.graph.show({ preserveFocus: preserveFocus, source: source }, ...args);
				return;
			}

			void panels.show({ preserveFocus: preserveFocus, column: column, source: source }, ...args);
		}
	}

	function showInCommitGraph(args: ShowInCommitGraphCommandArgs): void {
		if (args instanceof PullRequestNode) {
			if (args.ref == null) return;

			args = { ref: args.ref };
		}

		const preserveFocus = 'preserveFocus' in args ? (args.preserveFocus ?? false) : false;
		const column = 'viewColumn' in args ? args.viewColumn : undefined;
		const source = 'source' in args ? args.source : undefined;
		showOnBestGraphSurface({ preserveFocus: preserveFocus, column: column, source: source }, args);
	}

	async function openFileHistoryInGraph(...args: any[]): Promise<void> {
		const uri = getUriFromArgs(args);
		if (uri == null) return;

		const gitUri = await GitUri.fromUri(uri);
		if (gitUri?.repoPath == null) return;

		const repository =
			container.git.getRepository(gitUri.repoPath) ??
			(await container.git.getOrAddRepository(gitUri.repoPath, {
				opened: false,
				detectNested: true,
			}));
		if (repository == null) return;

		const relativePath = container.git.getRelativePath(gitUri, gitUri.repoPath);
		const searchQuery: SearchQuery = {
			query: `file:"${relativePath}"`,
			filter: true,
			matchAll: false,
			matchCase: false,
			matchRegex: false,
		};

		// Optional sha passed by callers that have a commit context (e.g. graph details file commands).
		// Fall back to `gitUri.sha` when the URI itself carries a revision (e.g. Search & Compare results,
		// graph compare-mode/multicommit panels whose context builds a `gitlens-git://` URI).
		const selectSha = typeof args[1] === 'string' ? args[1] : gitUri.sha;

		showInCommitGraph({
			repository: repository,
			search: searchQuery,
			selectSha: selectSha,
			intent: { kind: 'show-file-history', subject: relativePath },
		});
	}
	async function openFolderHistoryInGraph(...args: any[]): Promise<void> {
		const uri = getUriFromArgs(args);
		if (uri == null) return;

		const gitUri = await GitUri.fromUri(uri);
		if (gitUri?.repoPath == null) return;

		const repository = container.git.getRepository(gitUri.repoPath);
		if (repository == null) return;

		const relativePath = container.git.getRelativePath(gitUri, gitUri.repoPath);
		const searchQuery: SearchQuery = {
			query: `file:"${relativePath}/**"`,
			filter: true,
			matchAll: false,
			matchCase: false,
			matchRegex: false,
		};

		showInCommitGraph({
			repository: repository,
			search: searchQuery,
			intent: { kind: 'show-folder-history', subject: relativePath },
		});
	}

	return Disposable.from(
		// The title-bar variants receive the editor's resource; the keybinding and palette ones take the
		// active editor's
		registerCommand('gitlens.review.walkNext', () => stepReviewReading('next')),
		registerCommand('gitlens.review.walkNext:editor/title', (uri?: Uri) => stepReviewReading('next', uri)),
		registerCommand('gitlens.review.walkNext:key', () => stepReviewReading('next')),
		registerCommand('gitlens.review.walkPrevious', () => stepReviewReading('previous')),
		registerCommand('gitlens.review.walkPrevious:editor/title', (uri?: Uri) => stepReviewReading('previous', uri)),
		registerCommand('gitlens.review.walkPrevious:key', () => stepReviewReading('previous')),
		registerCommand('gitlens.review.walkNextInListOrder', (uri?: Uri) => stepReviewReading('next', uri, true)),
		registerCommand('gitlens.review.walkPreviousInListOrder', (uri?: Uri) =>
			stepReviewReading('previous', uri, true),
		),
		registerCommand('gitlens.review.markViewedAndNext', () => stepReviewReading('markViewed')),
		registerCommand('gitlens.review.markViewedAndNext:editor/title', (uri?: Uri) =>
			stepReviewReading('markViewed', uri),
		),
		registerCommand('gitlens.review.markViewedAndNext:key', () => stepReviewReading('markViewed')),
		registerCommand('gitlens.review.dismissFinding', (thread?: CommentThread) =>
			runReviewThreadAction(thread, 'dismiss'),
		),
		registerCommand('gitlens.review.reopenFinding', (thread?: CommentThread) =>
			runReviewThreadAction(thread, 'reopen'),
		),
		registerCommand('gitlens.review.sendFindingToAgent', (thread?: CommentThread) =>
			runReviewThreadAction(thread, 'sendToAgent'),
		),
		registerCommand('gitlens.review.replyToFinding', (reply?: CommentReply) => runReviewThreadReply(reply)),
		registerCommand('gitlens.review.replyAndAskReviewer', (reply?: CommentReply) =>
			runReviewThreadReply(reply, 'askReviewer'),
		),
		registerCommand('gitlens.review.replyAndAddress', (reply?: CommentReply) =>
			runReviewThreadReply(reply, 'address'),
		),
		registerCommand('gitlens.review.editComment', (comment?: Comment) => editReviewComment(comment)),
		registerCommand('gitlens.review.saveComment', (comment?: Comment) => saveReviewComment(comment)),
		registerCommand('gitlens.review.cancelCommentEdit', (comment?: Comment) => cancelReviewCommentEdit(comment)),
		registerCommand('gitlens.review.deleteComment', (comment?: Comment) => deleteReviewComment(comment)),
		registerCommand('gitlens.review.deleteThread', (thread?: CommentThread) => deleteReviewThread(thread)),
		registerCommand('gitlens.review.discardComment', (reply?: CommentReply) => discardReviewThread(reply)),
		{ dispose: () => disposeReviewThreads() },
		registerCommand('gitlens.showGitHealth', async (...args: unknown[]) => {
			// Canonical entry point for the Health surface — the palette, the Phase 3 banner CTA, and any
			// future link all route through here, so the surface can move without breaking its callers.
			const [arg] = args;
			const source =
				arg != null && typeof arg === 'object' && 'source' in arg
					? (arg as { source?: Source }).source
					: undefined;

			// Untrusted workspaces block git execution outright, so the maintenance sub-provider would
			// never populate — check this before the other gates so the message is unambiguous.
			if (!workspace.isTrusted) {
				void window.showInformationMessage(l10n.t('Repository Health requires a trusted workspace.'));
				return;
			}

			// With optimizations off, every probe in gitHealthService short-circuits, so the view would
			// render an all-clear for a repo it never examined instead of the real report.
			if (configuration.get('gitOptimizations.enabled') !== true) {
				const enable = l10n.t('Enable Git Optimizations');
				const picked = await window.showInformationMessage(
					l10n.t('Repository Health requires Git optimizations, which are currently turned off.'),
					enable,
					l10n.t('Cancel'),
				);
				if (picked !== enable) return;

				await configuration.updateEffective('gitOptimizations.enabled', true);
			}

			// Health needs the maintenance sub-provider, which is absent on web builds, virtual repos, and
			// Live Share guests. Select a concrete supported repository rather than merely proving one
			// exists — the graph otherwise keeps whatever repo it currently has selected (e.g. a virtual
			// repo in a mixed workspace), which silently falls back to the graph. An empty workspace falls
			// through and lets the graph handle its own empty state.
			const { openRepositories } = container.git;
			const best = container.git.getBestRepositoryOrFirst();
			const repository =
				best?.git.maintenance != null ? best : openRepositories.find(r => r.git.maintenance != null);
			if (openRepositories.length > 0 && repository == null) {
				void window.showInformationMessage(
					l10n.t(
						"Repository Health isn't available here — it requires a local repository with Git installed.",
					),
				);
				return;
			}

			await showRepositoryHealth('optimizations', repository, source);
		}),
		registerCommand('gitlens.cleanupBranches', async (...args: unknown[]) => {
			const [arg] = args;
			const source =
				arg != null && typeof arg === 'object' && 'source' in arg
					? (arg as { source?: Source }).source
					: undefined;

			if (!workspace.isTrusted) {
				void window.showInformationMessage(l10n.t('Repository Health requires a trusted workspace.'));
				return;
			}

			const cleanup = container.branchCleanup;
			const { openRepositories } = container.git;
			const supported = openRepositories.filter(r => cleanup?.supports(r));
			if (cleanup == null || (openRepositories.length > 0 && supported.length === 0)) {
				void window.showInformationMessage(
					l10n.t(
						"Repository Health isn't available here — it requires a local repository with Git installed.",
					),
				);
				return;
			}

			let repository: GlRepository | undefined;
			if (GlRepository.is(arg) && cleanup.supports(arg)) {
				repository = arg;
			} else {
				const nodeRepoPath = arg instanceof ViewNode ? getNodeRepoPath(arg) : undefined;
				const fromNode = nodeRepoPath != null ? container.git.getRepository(nodeRepoPath) : undefined;
				if (fromNode != null && cleanup.supports(fromNode)) {
					repository = fromNode;
				} else if (supported.length === 1) {
					[repository] = supported;
				} else if (supported.length > 1) {
					const best = container.git.getBestRepositoryOrFirst();
					repository = await showRepositoryPicker(
						container,
						l10n.t('Clean Up Branches & Worktrees'),
						l10n.t('Choose a repository to clean up'),
						supported,
						{
							ignoreFocusOut: true,
							getDetail: async (r, signal) => {
								const summary = await cleanup.getSummary(r.path, signal);
								if (summary == null) return undefined;

								const parts: string[] = [];
								if (summary.safe > 0) {
									parts.push(
										formatPlural(
											l10n.t(
												'{count, plural, one{{count} branch or worktree safe to delete} other{{count} branches or worktrees safe to delete}}',
											),
											{ count: summary.safe },
										),
									);
								}
								if (summary.review > 0) {
									parts.push(
										formatPlural(
											l10n.t(
												'{count, plural, one{{count} branch or worktree needs review} other{{count} branches or worktrees need review}}',
											),
											{ count: summary.review },
										),
									);
								}
								if (!parts.length) return l10n.t('Nothing to clean up');

								return parts.length > 1 ? l10n.t('{0}, {1}', parts[0], parts[1]) : parts[0];
							},
							picked: best != null && supported.includes(best) ? best : undefined,
						},
					);
					if (repository == null) return;
				}
			}

			await showRepositoryHealth('branches', repository, source);
		}),
		registerCommand('gitlens.showGraph', async (...args: unknown[]) => {
			const [arg] = args;

			let showInGraphArg;
			if (isScm(arg)) {
				if (arg.rootUri != null) {
					// The SCM provider's rootUri is a repo root, so resolve it exactly — registering it on demand, the
					// same way the vscode.git open event does. `getRepository` falls back to the closest enclosing repo,
					// which opens the parent's graph for a submodule or nested repo GitLens hasn't registered yet
					const repo = await container.git.getOrAddRepository(arg.rootUri, {
						opened: true,
						detectNested: true,
					});
					if (repo != null) {
						showInGraphArg = { repository: repo };
					}
				}
				args = [];
			} else if (arg instanceof ViewNode) {
				if (arg.is('repo-folder')) {
					showInGraphArg = { repository: arg.repo };
				}
				args = [];
			}

			if (showInGraphArg != null) {
				showInCommitGraph(showInGraphArg);
				return;
			}

			const source =
				arg != null && typeof arg === 'object' && 'source' in arg
					? (arg as { source?: Source }).source
					: undefined;

			// An action (e.g. `enter-compose` from a recompose command) targets the graph the user
			// can see — route through the same instance-aware selection as `showInCommitGraph`, so
			// acting from a tree view doesn't open a second graph in the other surface.
			if (arg != null && typeof arg === 'object' && 'action' in arg) {
				showOnBestGraphSurface({ source: source }, arg as GraphWebviewShowingArgs[0]);
				return;
			}

			if (configuration.get('graph.layout') === 'panel') {
				// Panel-layout source-forwarding is deferred: `container.views.graph.show({ source }, ...args)`
				// doesn't typecheck here since `args` is `unknown[]`, not the `WebviewShowingArgs` tuple.
				await executeCommand('gitlens.showGraphView', ...args);
				return;
			}

			await executeCommand<WebviewPanelShowCommandArgs>('gitlens.showGraphPage', { source: source }, ...args);
		}),
		registerCommand(`${panels.id}.switchToEditorLayout`, async () => {
			await configuration.updateEffective('graph.layout', 'editor');
			queueMicrotask(
				() =>
					void executeCommand<WebviewPanelShowCommandArgs<GraphWebviewShowingArgs>>('gitlens.showGraphPage'),
			);
		}),
		registerCommand(`${panels.id}.switchToPanelLayout`, async () => {
			await configuration.updateEffective('graph.layout', 'panel');
			queueMicrotask(() => void executeCommand('gitlens.showGraphView'));
		}),
		registerCommand('gitlens.showInCommitGraph', showInCommitGraph),
		registerCommand('gitlens.showInCommitGraphView', (args: ShowInCommitGraphCommandArgs) => {
			if (args instanceof PullRequestNode) {
				if (args.ref == null) return;

				args = { ref: args.ref };
			}

			const preserveFocus = 'preserveFocus' in args ? (args.preserveFocus ?? false) : false;
			const source = 'source' in args ? args.source : undefined;
			void container.views.graph.show({ preserveFocus: preserveFocus, source: source }, args);
		}),
		registerCommand(`${panels.id}.refresh`, () => void panels.getActiveInstance()?.refresh(true)),
		registerCommand(
			`${panels.id}.sendFeedback`,
			() => void panels.getActiveInstance()?.show(undefined, { feedback: true }),
		),
		registerCommand(
			`${panels.id}.split`,
			() => void panels.splitActiveInstance({ preserveInstance: false, column: ViewColumn.Beside }),
		),
		registerCommand('gitlens.openFileHistoryInGraph', openFileHistoryInGraph),
		registerCommand('gitlens.openFileHistoryInGraph:editor', openFileHistoryInGraph),
		registerCommand('gitlens.openFileHistoryInGraph:explorer', openFileHistoryInGraph),
		registerCommand('gitlens.openFileHistoryInGraph:scm', async (...args: any[]): Promise<void> => {
			const uri = getScmResourceUri(args);
			await openFileHistoryInGraph(uri);
		}),
		registerCommand('gitlens.openFolderHistoryInGraph', openFolderHistoryInGraph),
		registerCommand('gitlens.openFolderHistoryInGraph:explorer', openFolderHistoryInGraph),
		registerCommand('gitlens.openFolderHistoryInGraph:scm', async (...args: any[]): Promise<void> => {
			const uri = getScmResourceFolderUri(args) ?? getUriFromArgs(args);
			await openFolderHistoryInGraph(uri);
		}),
	);
}

function getUriFromArgs(args: any[]): Uri | undefined {
	const scmUri = getScmResourceUri(args);
	if (scmUri) return scmUri;

	let uri: Uri | undefined;
	let editor: TextEditor | undefined;

	if (args.length > 0) {
		const [arg] = args;
		if (isUri(arg)) {
			uri = arg;
		} else if (isUri(arg?.uri)) {
			uri = arg.uri;
		} else if (arg?.editor != null) {
			editor = arg.editor;
		}
	}

	if (uri == null && editor == null) {
		editor = window.activeTextEditor;
	}

	if (uri == null && editor != null) {
		uri = editor.document.uri;
	}

	return uri;
}
