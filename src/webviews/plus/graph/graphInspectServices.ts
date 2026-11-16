import type { CancellationTokenSource, Tab, TextDocumentShowOptions, ViewColumn } from 'vscode';
import { Disposable, env, l10n, ProgressLocation, TabInputTextDiff, Uri, window, workspace } from 'vscode';
import { AIError, AIErrorReason } from '@gitlens/ai/errors.js';
import type { AIReviewFinding, AIReviewFindingLocation, AIReviewResult } from '@gitlens/ai/models/results.js';
import { getReviewFindingLocations } from '@gitlens/ai/models/results.js';
import type { GitGraphSession } from '@gitlens/git/models/graphSession.js';
import { deletedOrMissing, uncommitted, uncommittedStaged } from '@gitlens/git/models/revision.js';
import type { GitCommitSearchContext } from '@gitlens/git/models/search.js';
import type { DisposableTemporaryGitIndex } from '@gitlens/git/providers/staging.js';
import type { DiffRange } from '@gitlens/git/providers/types.js';
import { classifyConflictAction, getConflictKindLabel } from '@gitlens/git/utils/conflictResolution.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { createRevisionRange, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { uuid } from '@gitlens/utils/crypto.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { annotateDiffWithNewLineNumbers, getAnnotatedNewLines, reanchorLineRange } from '@gitlens/utils/diff.js';
import { lazy } from '@gitlens/utils/lazy.js';
import { Logger } from '@gitlens/utils/logger.js';
import { LruMap } from '@gitlens/utils/lruMap.js';
import { arePathsEqual, normalizePath } from '@gitlens/utils/path.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { defer, getSettledValue, wait } from '@gitlens/utils/promise.js';
import { getAvatarUri } from '../../../avatars.js';
import type { ContinueRebaseWithAiCommandArgs } from '../../../commands/autoRebase.js';
import type { DiffWithCommandArgs } from '../../../commands/diffWith.js';
import { openExplainDocument } from '../../../commands/explainBase.js';
import type { ExplainCommitCommandArgs } from '../../../commands/explainCommit.js';
import { generateChangelogAndOpenMarkdownDocument } from '../../../commands/generateChangelog.js';
import type { RunPromptInAgentCommandArgs, RunPromptInAgentOutcome } from '../../../commands/runPromptInAgent.js';
import type { Source } from '../../../constants.telemetry.js';
import type { Container } from '../../../container.js';
import { getPresentableErrorMessage } from '../../../errors.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { getBranchMergeTarget } from '../../../git/utils/-webview/branch.utils.js';
import { getConflictFileInfos } from '../../../git/utils/-webview/conflictKind.utils.js';
import { getChangesForChangelog } from '../../../git/utils/-webview/log.utils.js';
import { showGenericErrorMessage } from '../../../messages.js';
import { loadSupportedAgentsInStages } from '../../../plus/agents/agentRegistry.js';
import type { AIGenerateChangelogChanges } from '../../../plus/ai/actions/generateChangelog.js';
import { shouldUseSinglePass } from '../../../plus/ai/actions/reviewChanges.js';
import { prepareCompareDataForAIRequest } from '../../../plus/ai/utils/-webview/ai.utils.js';
import type { ChangesContextCommit, ChangesContextInput } from '../../../plus/ai/utils/-webview/changesContext.js';
import {
	formatChangesContextForPrompt,
	gatherContextForChanges,
} from '../../../plus/ai/utils/-webview/changesContext.js';
import type { AutoRebaseSession } from '../../../plus/coretools/conflict/autoRebase.types.js';
import { isAutoRebaseUnchanged } from '../../../plus/coretools/conflict/autoRebase.types.js';
import type { ConsultedTool } from '../../../plus/coretools/conflict/consultation.js';
import { getConsultations, recordConsultation } from '../../../plus/coretools/conflict/consultation.js';
import type { ConflictToolsIntegration } from '../../../plus/coretools/conflict/integration.js';
import { getResolutionRefs } from '../../../plus/coretools/conflict/resolutionRefs.js';
import { forcePushStackForRepo } from '../../../plus/coretools/conflict/stackRebaseProgress.js';
import type {
	ConflictProgressEvent,
	Resolution as ConflictToolsResolution,
	ResolutionContext,
	ResolutionDescriptionKind,
} from '../../../plus/coretools/conflict/types.js';
import { canPurchaseAiCredits } from '../../../plus/gk/utils/subscription.utils.js';
import { showContributorsPicker } from '../../../quickpicks/contributorsPicker.js';
import { showReferencePicker2 } from '../../../quickpicks/referencePicker.js';
import { showRevisionFilesPicker } from '../../../quickpicks/revisionFilesPicker.js';
import { cancelAndDispose, fromAbortSignal, toAbortSignal } from '../../../system/-webview/cancellation.js';
import { executeCommand, executeCoreCommand } from '../../../system/-webview/command.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { setContext } from '../../../system/-webview/context.js';
import { loadChunk } from '../../../system/-webview/loadChunk.js';
import { focusGroupByColumnCommand } from '../../../system/-webview/vscode/editors.js';
import { getTabUris } from '../../../system/-webview/vscode/tabs.js';
import { getOpenVirtualSessionIds } from '../../../virtual/virtualFileSystemProvider.js';
import type { ExplainResult } from '../../commitDetails/commitDetailsService.js';
import { getCoreCommitDetails } from '../../commitDetails/commitDetailsWebview.utils.js';
import type { EventVisibilityBuffer, SubscriptionTracker } from '../../rpc/eventVisibilityBuffer.js';
import { createRpcEvent, createRpcEventSubscription } from '../../rpc/eventVisibilityBuffer.js';
import type { RpcEventSubscription } from '../../rpc/services/types.js';
import type { WebviewHost } from '../../webviewProvider.js';
import type { ChoosePathParams, DidChoosePathParams } from '../timeline/protocol.js';
import { buildTimelineDataset } from '../timeline/timelineDataset.js';
import type { GraphComposeIntegration } from './compose/integration.js';
import { isComposeSimulatorActive, runSimulatedComposeChanges } from './compose/simulator.js';
import {
	createCombinedDiffForCommit,
	executeComposeCommit,
	isComposeCancelled,
	isComposeInputError,
	libraryPlanToProposedCommits,
} from './compose/utils.js';
import { DeepReviewChannel, getDeepReviewDiffCommand, getDeepReviewPriorFindingsSection } from './deepReview.js';
import type { CommitDetails, CompareDiff, Wip } from './detailsProtocol.js';
import {
	GraphComposeVirtualContentProvider,
	GraphComposeVirtualNamespace,
} from './graphComposeVirtualContentProvider.js';
import {
	AutoRebaseVirtualNamespace,
	GraphResolveVirtualContentProvider,
	GraphResolveVirtualNamespace,
	ResolveVirtualSide,
} from './graphResolveVirtualContentProvider.js';
import { getScopeFiles } from './graphScopeService.js';
import type {
	AddressReviewFindingsArgs,
	AddressReviewFindingsResult,
	AutoRebaseRunUpdate,
	AutoRebaseSummaryResult,
	AutoRebaseSummaryStep,
	BranchCommitEntry,
	BranchCommitsOptions,
	BranchCommitsResult,
	BranchComparisonCommit,
	BranchComparisonContributor,
	BranchComparisonContributorsResult,
	BranchComparisonContributorsScope,
	BranchComparisonFile,
	BranchComparisonOptions,
	BranchComparisonSide,
	BranchComparisonSummary,
	CommitResult,
	ComposeChangesOptions,
	ComposeProgressUpdate,
	ComposeResult,
	ComposeSessionKey,
	ConflictFallbackInfo,
	ConflictSide,
	DeepReviewAnchor,
	DeepReviewArgs,
	DeepReviewAvailability,
	DeepReviewStartResult,
	DeepReviewState,
	GraphServices,
	OrientInRepoArgs,
	ProposedCommit,
	QueuedTakeSide,
	RegenerateProposedCommitMessageResult,
	ReresolveFileResult,
	ResolvedFileSummary,
	ResolveFileError,
	ResolveProgressUpdate,
	ResolveResult,
	ResolveSkippedFile,
	ReviewChangesOptions,
	ReviewCommentPlace,
	ReviewDetailResult,
	ReviewFilesArgs,
	ReviewOpenFileArgs,
	ReviewOrientResult,
	ReviewReadingAction,
	ReviewReadingState,
	ReviewResult,
	ReviewThreadAction,
	ReviewThreadActionsState,
	ReviewThreadsArgs,
	RewrittenHistory,
	ScopeSelection,
	StackRebasePushableBranch,
	TakeConflictSideResult,
	UndoAutoRebaseResult,
	VirtualRefShape,
} from './graphService.js';
import type { ResolveRunErrors } from './resolveAIUnavailable.js';
import { classifyResolveRunErrors, findAIUnavailableError, isAIQuotaExceededError } from './resolveAIUnavailable.js';
import { getReviewDiffEndpoints } from './reviewDiffEndpoints.js';
import { claimReviewFiles, getReviewStepTarget, releaseReviewFiles } from './reviewReading.js';
import {
	claimReviewCommenting,
	getReviewSideUri,
	isReviewWorkingSide,
	markReviewerAsked,
	refreshReviewCommenting,
	releaseReviewThreads,
	setReviewThreads,
	stopAskingReviewer,
} from './reviewThreads.js';

/** Collaborators the inspect/compose/review/timeline/treemap cluster reaches for on the host provider,
 *  assembled by `GraphWebviewProvider.createGraphInspectContext()`. `getSession` reads live provider
 *  state; `getWipForRepoAndStats` forwards into the WIP service's cache (kept there); `getSearchContext`
 *  reads the provider's active graph search state (kept there). */
export type GraphInspectServicesContext = {
	container: Container;
	host: WebviewHost<'gitlens.views.graph' | 'gitlens.graph'>;
	getSession: () => GitGraphSession | undefined;
	/** Where an editor opened from the graph goes (beside an editor-hosted graph) — the review walk opens its stops there. */
	getOpenEditorShowOptions: () => (TextDocumentShowOptions & { sourceViewColumn?: ViewColumn }) | undefined;
	getWipForRepoAndStats: (
		repo: GlRepository,
		signal?: AbortSignal,
		options?: { force?: boolean },
	) => Promise<{ wip: Wip } | undefined>;
	getSearchContext: (sha: string | undefined) => GitCommitSearchContext | undefined;
};

function toAutoRebaseRunStep(session: AutoRebaseSession): { current: number; total: number } | undefined {
	if (session.current != null) {
		return { current: session.current.stepNumber, total: session.current.totalSteps };
	}

	const escalation = session.escalation;
	if (escalation?.stepNumber != null && escalation.totalSteps != null) {
		return { current: escalation.stepNumber, total: escalation.totalSteps };
	}

	return undefined;
}

/** The run's live progress message, prefixed with its outer-scope label when it has one — a stack
 *  rebase sets `Branch 2 of 4`, so the panel reads `Branch 2 of 4 · Step 3/7 · Resolving 2 conflicts
 *  with AI…` and the user never has to work out which branch of the stack they're looking at. The
 *  loop's own messages stay per-rebase-step; the join lives here. */
function toAutoRebaseRunMessage(session: AutoRebaseSession): string | undefined {
	const { progressPrefix: prefix, progressMessage: message } = session;
	if (prefix == null) return message;
	if (message == null) return prefix;

	return l10n.t('{0} · {1}', prefix, message);
}

function getResolutionReasoning(description: string, kind: ResolutionDescriptionKind | undefined): string {
	switch (kind) {
		case 'automatic-both-deleted':
			return l10n.t('Deleted on both sides — removed automatically.');
		case undefined:
			return description;
	}
}

/** Flattens an auto-rebase session into the serializable shape the Resolve panel renders. Deliberately
 *  omits the per-file `virtualRef`s the summary sheet carries: registering a virtual diff session per
 *  progress tick would churn providers for diffs nothing is showing yet. */
function toAutoRebaseRunUpdate(
	repoPath: string,
	session: AutoRebaseSession | undefined,
): AutoRebaseRunUpdate | undefined {
	if (session == null) return undefined;

	return {
		sessionId: session.id,
		repoPath: repoPath,
		branch: session.preRun.branch,
		upstream: session.preRun.upstream,
		phase: session.phase,
		// While running this is the live step; on an escalation `current` is cleared, so fall back to the
		// step it stopped on — the review state still wants to say where in the rebase the user is.
		step: toAutoRebaseRunStep(session),
		message: toAutoRebaseRunMessage(session),
		escalation:
			session.escalation != null
				? { reason: session.escalation.reason, message: session.escalation.message }
				: undefined,
		unchanged: isAutoRebaseUnchanged(session),
		steps: session.steps.map(step => ({
			step: step.stepNumber,
			totalSteps: step.totalSteps,
			commit: { sha: step.commit.sha, message: step.commit.message },
			kind: step.kind,
			files: step.files.map(f => ({
				filePath: f.path,
				strategy: f.strategy,
				reasoning: getResolutionReasoning(f.description, f.descriptionKind),
				confidence: f.confidence,
				note: f.note,
				consulted: f.consulted,
			})),
		})),
	};
}

/** Host-side inspect/compose/review cluster for the graph, split out of `GraphWebviewProvider` (R3).
 *  Owns the commit-details / compare-diff / AI-review / changelog / compose / conflict-resolution logic
 *  behind the `graphInspect` RPC service (plus the small `graphTimeline`/`graphTreemap` services), the
 *  compose/resolve virtual-session machinery, the per-AI-request diff + review-history caches, and the
 *  in-flight AI-run cancellations. The provider keeps the decorated IPC forwarders and the RPC wiring
 *  and injects the collaborators via {@link GraphInspectServicesContext}. */
export class GraphInspectServices {
	constructor(private readonly context: GraphInspectServicesContext) {}

	private get container(): Container {
		return this.context.container;
	}
	private get host(): WebviewHost<'gitlens.views.graph' | 'gitlens.graph'> {
		return this.context.host;
	}
	private get session(): GitGraphSession | undefined {
		return this.context.getSession();
	}

	/** In-flight AI-run cancellation sources, so `dispose()` can cancel them when the webview is torn
	 *  down (their driving webview signal can't fire once its realm is gone). */
	private _aiCancellations = new Set<CancellationTokenSource>();
	/** Virtual FS session backing the compose panel's per-proposed-commit diffs. Lazy-initialized on first compose. */
	private _composeVirtual?: {
		readonly provider: GraphComposeVirtualContentProvider;
		readonly registration: Disposable;
		sessionId?: string;
	};
	private _composeToolsForGraph?: GraphComposeIntegration;
	/** Active compose plan per session — see {@link ComposeSessionKey} for why the key is the webview's
	 *  anchor key rather than a repo path. */
	private readonly _activeComposeCacheKeys = new Map<ComposeSessionKey, string>();
	/** Tracker for each session's AI conversation — sent with every AI request so the library's
	 *  validation retries and every refine of the resulting plan read as one session rather than many.
	 *  Kept separate from {@link _activeComposeCacheKeys} because it must exist before the first AI call
	 *  and survive a cancelled/failed generate that produced no plan (so the user's retry reuses it);
	 *  ended when the plan it belongs to is applied or abandoned — see {@link endComposeConversation}. */
	private readonly _composeConversationIds = new Map<ComposeSessionKey, string>();
	/** Virtual FS session backing the resolve panel's per-file resolved-vs-conflicted diffs. Lazy-initialized on first resolve. */
	private _resolveVirtual?: {
		readonly provider: GraphResolveVirtualContentProvider;
		readonly registration: Disposable;
		sessionId?: string;
	};
	private _conflictToolsForGraph?: ConflictToolsIntegration;
	/** Virtual FS sessions backing the auto-rebase summary sheet's per-step before/after diffs.
	 *  A second provider instance (namespace `auto-rebase`) so summary sessions never collide with
	 *  live resolve sessions. Lazy-initialized on first summary fetch. */
	private _autoRebaseVirtual?: {
		readonly provider: GraphResolveVirtualContentProvider;
		readonly registration: Disposable;
		/** Session id of the run whose step sessions are currently registered — when a different run's
		 *  summary is fetched, the prior run's sessions are released rather than accumulated. */
		runId?: string;
	};
	/** Cached full AI resolutions per repo (keyed by repoPath) — holds the resolved `content` for a
	 *  later `applyResolutions`, plus the virtual session id so it can be ended on discard/apply. */
	private readonly _activeResolveSessions = new Map<
		string,
		{ resolutions: readonly ConflictToolsResolution[]; sessionId: string }
	>();
	/** Per-repo AI conversation ID for the active resolve session — sent with every AI request so
	 *  the backend charges its flat per-feature fee once per session, across re-runs and per-file
	 *  retries. Kept separate from {@link _activeResolveSessions} because it must exist before the
	 *  first AI call and survive a cancelled/failed first run (so a re-run reuses it); cleared with
	 *  the session in {@link discardResolveSession}. */
	private readonly _resolveConversationIds = new Map<string, string>();
	/** Conversations adopted from an automatic rebase run via its escalation handoff. The run owns
	 *  their BYOK reporting (it flushes on its terminal paths), so the panel must not flush them —
	 *  see {@link endResolveConversation}. */
	private readonly _autoRebaseOwnedConversations = new Set<string>();
	private static readonly _diffCacheCap = 4;
	/** LRU-capped per-AI-request diff cache. Cap is small because only one review and one
	 *  compose can be active at a time — the only legitimate concurrent keys are (review, compose,
	 *  + a couple of variants from changing excludedFiles within a session). */
	private readonly _graphDetailsDiffCache = new LruMap<string, { diff: string; message: string; context: string }>(
		GraphInspectServices._diffCacheCap,
	);
	/** Completed exchanges of the active review conversation per diff-cache key (oldest first).
	 *  Replayed on `mode: 'refine'` requests so the AI sees the prior review as a conversation to
	 *  follow up on. Same keying and same reset as `_graphDetailsDiffCache`, but not the same
	 *  contents: `reviewFocusArea` populates the diff cache without recording an exchange, so the two
	 *  can hold different key sets and evict independently. Anything written to the diff cache must
	 *  therefore already be exclusion-filtered — a refine trusts whatever key it finds there. */
	private readonly _reviewHistoryCache = new LruMap<string, { instructions?: string; result: AIReviewResult }[]>(
		GraphInspectServices._diffCacheCap,
	);
	private readonly _composeProgressEvent = createRpcEvent<ComposeProgressUpdate | undefined>(
		'composeProgress',
		'save-last',
	);
	private readonly _resolveProgressEvent = createRpcEvent<ResolveProgressUpdate | undefined>(
		'resolveProgress',
		'save-last',
	);
	private readonly _reviewReadingEvent = createRpcEvent<ReviewReadingState | undefined>('reviewReading', 'save-last');
	private readonly _reviewThreadActionsEvent = createRpcEvent<ReviewThreadActionsState | undefined>(
		'reviewThreadActions',
		'save-last',
	);
	/** Thread actions taken from the editor on the panel's review, kept append-only so a hidden panel catches
	 *  up on all of them — started over for each review, see `followReview`. */
	private _reviewThreadActions?: ReviewThreadActionsState;
	/** The last thread action's sequence — it runs on across reviews, so a review the reader comes back to
	 *  takes the actions made in it since, and none of another's. */
	private _reviewThreadActionsSeq = 0;
	/** Every viewed mark the editor has made — what a review's new list of marks numbers on from. */
	private _reviewMarksMade = 0;
	private readonly _deepReviewEvent = createRpcEvent<DeepReviewState | undefined>('deepReview', 'save-last');
	/** The deep review's report channel — what the agent reported stays readable after it closes. */
	private _deepReview?: DeepReviewChannel;
	/** The review's files, the working-tree paths their diffs open under, which one the editor is on, and
	 *  what the editor marked viewed — host-owned so the keybindings keep working and the panel can follow
	 *  the reader while the graph webview is hidden behind the diff. */
	private _reviewFiles?: ReviewFilesArgs & {
		byPath: Map<string, string>;
		/** The right side of each file's diff, by URI string — where the reader can comment */
		commentable: Map<string, string>;
		marked: string[];
		/** See {@link ReviewReadingState.markedBefore} */
		markedBefore: number;
		/** How many of `marked` the panel had when it last sent `viewed` — the later ones it hasn't taken in yet */
		marksSynced: number;
		active?: string;
		/** Pending confirmation that no review diff is active — see `updateActiveReviewFile` */
		activeSettling?: ReturnType<typeof setTimeout>;
		tracking: Disposable;
	};
	/** The right side each review diff opens with — the commit that last changed the file, not the review's own ref */
	private _reviewSides?: { repoPath: string; rhs: string; byPath: Map<string, Uri> };
	/** The refs each review diff this instance opened is on, by its tab's sides */
	private readonly _openedReviewDiffs = new Map<string, OpenedReviewDiff>();
	private readonly _reopeningReviewDiffs = new Set<string>();
	/** The review diff last asked for, until its tab shows up — the editor can report it after the open returns */
	private _pendingReviewDiff?: { side: string; diff: OpenedReviewDiff; claimed: Deferred<string> };
	graphFocused = false;
	/** What the webview last set as the review's files and threads, kept while another graph instance has
	 *  the editor — so this one can take the review back as it stands, see `reclaimReview`. */
	private _reviewFilesArgs?: ReviewFilesArgs;
	private _reviewThreadsArgs?: ReviewThreadsArgs;
	/** Another graph instance took the editor's review over, and the reader hasn't come back to this one */
	private _reviewReleased = false;

	dispose(): void {
		this.clearReviewFiles();
		releaseReviewThreads(this);
		this._deepReview?.close();
		this._deepReview = undefined;
		// AI runs (generate/review/compose) are driven by the webview's AbortController, which can't
		// fire once the webview is gone — cancel host-side so the AI call doesn't run for a discarded result.
		cancelAndDispose(this._aiCancellations);
		this._aiCancellations.clear();
		// Release any compose-tools library plans we still hold cache keys for — otherwise the
		// library-side cache leaks plans across extension reloads (the keys are this side's
		// only handle to them; once we drop the Map without a `discardCachedPlan` call, the
		// library has no way to know the plans are abandoned).
		if (this._composeToolsForGraph != null && this._activeComposeCacheKeys.size > 0) {
			for (const cacheKey of this._activeComposeCacheKeys.values()) {
				this._composeToolsForGraph.discardCachedPlan(cacheKey);
			}
		}
		this._activeComposeCacheKeys.clear();
		// Flush each conversation's aggregated usage so a webview teardown mid-session doesn't drop it.
		// Snapshot the keys — the helper drops each entry as it goes, which is also why this needs no
		// follow-up `clear()`.
		for (const sessionKey of [...this._composeConversationIds.keys()]) {
			this.endComposeConversation(sessionKey);
		}
		if (this._composeVirtual != null) {
			this._composeVirtual.provider.dispose();
			this._composeVirtual.registration.dispose();
			this._composeVirtual = undefined;
		}
		this._activeResolveSessions.clear();
		// Flush each conversation's aggregated BYOK usage report (one feature fee per session) so a
		// webview teardown mid-session doesn't drop it.
		for (const conversationId of this._resolveConversationIds.values()) {
			this.endResolveConversation(conversationId);
		}
		this._resolveConversationIds.clear();
		this._autoRebaseOwnedConversations.clear();
		if (this._resolveVirtual != null) {
			this._resolveVirtual.provider.dispose();
			this._resolveVirtual.registration.dispose();
			this._resolveVirtual = undefined;
		}
		if (this._autoRebaseVirtual != null) {
			this._autoRebaseVirtual.provider.dispose();
			this._autoRebaseVirtual.registration.dispose();
			this._autoRebaseVirtual = undefined;
		}
	}

	/** Clears the per-AI-request diff + review-history caches — the repo-reset hook, mirroring
	 *  `resetRepositoryState`. */
	resetCaches(): void {
		this._graphDetailsDiffCache.clear();
		this._reviewHistoryCache.clear();
	}

	createServices(
		buffer?: EventVisibilityBuffer,
		tracker?: SubscriptionTracker,
	): Pick<GraphServices, 'graphInspect' | 'graphTimeline'> & {
		// `onDidInvalidate` isn't produced here — graphWebview.ts owns the invalidation event and
		// spreads it into this block when wiring `getRpcServices()`.
		graphTreemap: Omit<GraphServices['graphTreemap'], 'onDidInvalidate'>;
	} {
		return {
			graphInspect: {
				getAiExcludedFiles: async (repoPath: string, filePaths: string[]) => {
					try {
						const { loadRepoAIIgnore } = await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '../../../plus/ai/aiIgnore.js'),
						);
						const aiIgnore = await loadRepoAIIgnore(this.container, repoPath);
						return filePaths.filter(p => aiIgnore.isIgnored(p));
					} catch (ex) {
						// Rules that can't be read can't clear any file. A list of nothing but excluded files disables
						// the review, so no request is left to report this, and the list alone doesn't say why
						Logger.error(ex, 'graph.getAiExcludedFiles');
						void showGenericErrorMessage(getPresentableErrorMessage(ex));
						return filePaths;
					}
				},
				getScopeFiles: async (repoPath: string, scope: ScopeSelection, signal?: AbortSignal) =>
					getScopeFiles(this.container, repoPath, scope, signal),
				getBranchCommits: (repoPath, options, signal) => this.getBranchCommits(repoPath, options, signal),
				getRewrittenHistory: (repoPath, previousTip, signal) =>
					this.getRewrittenHistory(repoPath, previousTip, signal),
				getCommitPatchIds: async (repoPath, shas, signal) => {
					const ids = await this.container.git
						.getRepositoryService(repoPath)
						.commits.getCommitPatchIds?.(shas, undefined, signal);
					return ids != null ? Object.fromEntries(ids) : undefined;
				},
				getCommit: async (
					repoPath: string,
					sha: string,
					signal?: AbortSignal,
				): Promise<CommitDetails | undefined> => {
					signal?.throwIfAborted();
					const commit =
						this.session?.current.stashes?.get(sha) ??
						(await this.container.git.getRepositoryService(repoPath).commits.getCommit(sha, signal));
					if (commit == null) return undefined;

					signal?.throwIfAborted();
					return getCoreCommitDetails(commit, { knownAvatars: this.session?.current.avatars });
				},
				getSearchContext: (sha: string): Promise<GitCommitSearchContext | undefined> => {
					return Promise.resolve(this.context.getSearchContext(sha));
				},
				getCompareDiff: (repoPath, from, to, signal) => this.getCompareDiff(repoPath, from, to, signal),
				getWip: async (
					repoPath: string,
					signal?: AbortSignal,
					force?: boolean,
				): Promise<{ wip: Wip } | undefined> => {
					signal?.throwIfAborted();

					// Secondary worktrees (incl. ones nested in the main working tree) may not be pre-registered
					// as Repository instances; resolve the precise worktree, opening on demand — closed, so they
					// don't surface in the VS Code UI. `detectNested` avoids getRepository()'s nearest-ancestor fold.
					const repo = await this.container.git.getOrAddRepository(Uri.file(repoPath), {
						opened: false,
						detectNested: true,
					});
					if (repo == null) return undefined;

					// Returning `wip` (with stats embedded as `wip.stats`) lets the cold-load path
					// reseed this worktree's hot-plane status group from the same `git status` the
					// panel uses — if a prior initial-state fetch landed with bad data and no FS event
					// has fired since, the header/row badges stay stuck on stale stats until the next
					// incidental tick.
					// `force` (user-initiated refresh) advances the repo's status generation so the button runs
					// a genuinely fresh `git status` — rather than joining one already in flight from before
					// the click, or re-serving a cached entry.
					return this.context.getWipForRepoAndStats(repo, signal, force ? { force: true } : undefined);
				},
				explainCommit: async (
					repoPath: string,
					sha: string,
					prompt?: string,
					signal?: AbortSignal,
				): Promise<ExplainResult> => {
					try {
						signal?.throwIfAborted();
						await executeCommand<ExplainCommitCommandArgs>('gitlens.ai.explainCommit', {
							repoPath: repoPath,
							rev: sha,
							prompt: prompt || undefined,
							source: { source: 'graph', context: { type: 'commit' } },
						});
						return { result: { summary: '', body: '' } };
					} catch (ex) {
						return { error: { message: getPresentableErrorMessage(ex) } };
					}
				},
				generateChangelogCompare: (repoPath, fromRef, toRef, signal) =>
					this.generateChangelogCompare(repoPath, fromRef, toRef, signal),
				getPreviousTag: async (
					repoPath: string,
					tagName: string,
					tagSha: string,
					signal?: AbortSignal,
				): Promise<string | undefined> => {
					try {
						signal?.throwIfAborted();
						const svc = this.container.git.getRepositoryService(repoPath);
						const { values: tags } = await svc.tags.getTags({ sort: true }, signal);

						// Anchor on the current tag's date so only strictly-older tags are considered
						// (the reachability check below is the real guarantee; this just bounds cost).
						const currentDate = tags.find(t => t.name === tagName)?.date?.getTime();

						// `tags` is date-desc, so the first older tag that is an ancestor of the current
						// tag is the newest previous reachable tag.
						for (const tag of tags) {
							signal?.throwIfAborted();
							if (tag.sha === tagSha || tag.name === tagName) continue;
							if (currentDate != null && (tag.date?.getTime() ?? 0) >= currentDate) continue;

							const mergeBase = await svc.refs.getMergeBase(tag.sha, tagSha, undefined, signal);
							if (mergeBase === tag.sha) return tag.name;
						}
						return undefined;
					} catch (ex) {
						if (isCancellationError(ex)) throw ex;

						Logger.error(ex, 'GraphWebviewProvider', 'getPreviousTag');
						return undefined;
					}
				},
				explainCompare: (repoPath, fromSha, toSha, prompt, signal) =>
					this.explainCompare(repoPath, fromSha, toSha, prompt, signal),
				reviewChanges: (repoPath, scope, prompt, excludedFiles, signal, options) =>
					this.reviewChanges(repoPath, scope, prompt, excludedFiles, signal, options),
				reviewFocusArea: (
					repoPath,
					scope,
					focusAreaId,
					focusAreaFiles,
					overviewContext,
					prompt,
					excludedFiles,
					signal,
				) =>
					this.reviewFocusArea(
						repoPath,
						scope,
						focusAreaId,
						focusAreaFiles,
						overviewContext,
						prompt,
						excludedFiles,
						signal,
					),
				orientChanges: (repoPath, scope, prompt, excludedFiles, inRepo, signal) =>
					this.orientChanges(repoPath, scope, prompt, excludedFiles, inRepo, signal),
				startDeepReview: args => this.startDeepReview(args),
				stopDeepReview: () => {
					this.stopDeepReview();
					return Promise.resolve();
				},
				getDeepReviewAvailability: () => this.refreshDeepReviewAvailability(),
				onDeepReviewAvailability: this.subscribeToDeepReviewAvailability(buffer, tracker),
				onDeepReview: this._deepReviewEvent.subscribe(buffer, tracker, () => this._deepReview?.state),
				setReviewFiles: args => this.setReviewFiles(args),
				moveReview: (from, to, anchor) => {
					this.moveReview(from, to, anchor);
					return Promise.resolve();
				},
				reviewStep: (action, path, inListOrder) => this.reviewStep(action, path, inListOrder),
				openReviewFile: args => {
					this.reclaimReview();
					void this.openReviewFile(args);
					return Promise.resolve();
				},
				onReviewReading: this._reviewReadingEvent.subscribe(buffer, tracker, () =>
					this.getReviewReadingState(),
				),
				setReviewThreads: args => {
					this._reviewThreadsArgs = args;
					if (args != null) {
						this.followReview(args.anchor);
					}
					if (!this._reviewReleased) {
						setReviewThreads(this, args);
					}
					return Promise.resolve();
				},
				onReviewThreadActions: this._reviewThreadActionsEvent.subscribe(buffer, tracker, () =>
					this._reviewThreadActions?.actions.length ? this._reviewThreadActions : undefined,
				),
				warnReviewHandOffDropped: to => {
					void window.showWarningMessage(
						to === 'reviewer'
							? l10n.t(
									'Your question was not sent to the reviewer because the review was switched. Open that review and ask again.',
								)
							: l10n.t(
									'The finding was not sent to the agent because the review was switched. Open that review and send it again.',
								),
					);
					return Promise.resolve();
				},
				trackReviewAction: args => {
					if (args.action === 'copy') {
						void this.container.usage.track('action:gitlens.ai.review.copied:happened');
						const label =
							args.granularity === 'review'
								? l10n.t('Review findings copied to clipboard')
								: args.granularity === 'focusArea'
									? l10n.t('Focus area findings copied to clipboard')
									: l10n.t('Finding copied to clipboard');
						window.setStatusBarMessage(l10n.t('$(check) {0}', label), 3000);
					}
					return Promise.resolve();
				},
				addressReviewFindingsInChat: args => this.addressReviewFindingsInChat(args),
				generateCommitMessage: (repoPath, currentMessage, amend, signal) =>
					this.generateCommitMessage(repoPath, currentMessage, amend, signal),
				pickCoauthors: async (repoPath, currentMessage) => {
					try {
						const repo = this.container.git.getRepository(repoPath);
						if (repo == null) return undefined;

						// Same multi-select contributor picker the SCM `Add Co-authors…` action uses;
						// pre-pick anyone already present in the message so re-opening it keeps them
						// selected (deselecting removes them when the trailer block is rewritten).
						const contributors = await showContributorsPicker(
							this.container,
							repo,
							l10n.t('Add Co-authors'),
							l10n.t('Choose contributors to add as co-authors'),
							{
								appendReposToTitle: true,
								clearButton: true,
								multiselect: true,
								picked: c => currentMessage?.includes(c.coauthor) ?? false,
							},
						);
						// Return the `Name <email>` strings — `GitContributor`'s `coauthor` getter
						// wouldn't survive RPC serialization, so compute it host-side.
						return contributors?.map(c => c.coauthor);
					} catch (ex) {
						// Match generateCommitMessage: surface the failure in logs rather than letting
						// it become an unhandled rejection in the webview's fire-and-forget caller.
						Logger.error(ex, 'graph.pickCoauthors');
						return undefined;
					}
				},
				composeChanges: (
					repoPath,
					sessionKey,
					scope,
					instructions,
					excludedFiles,
					aiExcludedFiles,
					signal,
					options,
				) =>
					this.composeChanges(
						repoPath,
						sessionKey,
						scope,
						instructions,
						excludedFiles,
						aiExcludedFiles,
						signal,
						options,
					),
				onComposeProgress: this._composeProgressEvent.subscribe(buffer, tracker),
				discardCompose: (sessionKey, cacheKey) => {
					// Naming no plan is not enough to end a session: a session whose first generate is still in
					// flight also holds no plan, so a call that lands after the user has started over would end a
					// conversation that request is about to report under — splitting the session and leaving its
					// later usage with nothing to flush it. Those sessions are instead continued by a retry, which
					// is what should happen to a cancelled or failed generate, or flushed on dispose.
					if (cacheKey == null) return Promise.resolve();

					// And only while we still hold that exact plan, so a late call cannot discard a newer one.
					if (this._activeComposeCacheKeys.get(sessionKey) !== cacheKey) return Promise.resolve();

					this._composeToolsForGraph?.discardCachedPlan(cacheKey);
					this._activeComposeCacheKeys.delete(sessionKey);
					this.endComposeConversation(sessionKey);
					return Promise.resolve();
				},
				commitCompose: async (repoPath, sessionKey, plan) => {
					const composeTools = await this.getOrCreateComposeToolsForGraph();
					if (composeTools == null) {
						return { error: { message: l10n.t('Compose is not available in this environment.') } };
					}

					const cacheKey = this._activeComposeCacheKeys.get(sessionKey);
					if (cacheKey == null) {
						return { error: { message: l10n.t('No active compose plan; please regenerate.') } };
					}

					try {
						return await executeComposeCommit(this.container, repoPath, plan, composeTools, cacheKey);
					} finally {
						this._activeComposeCacheKeys.delete(sessionKey);
						// Apply is terminal on both success and failure — the plan is dropped either way,
						// so the session's conversation ends with it (a re-compose mints a new one).
						this.endComposeConversation(sessionKey);
						// `discardCachedPlan` is idempotent (Map.delete on missing key is a no-op).
						// Always call so a thrown `executeComposeCommit` can't leak the library
						// plan — once we drop our cache-key handle, the library has no other way
						// to discard it later. `dispose()` only iterates keys still in our map.
						composeTools.discardCachedPlan(cacheKey);
					}
				},
				regenerateProposedCommitMessage: (sessionKey, cacheKey, commitId, signal) =>
					this.regenerateProposedCommitMessage(sessionKey, cacheKey, commitId, signal),
				reorderProposedCommits: async (sessionKey, cacheKey, orderedCommitIds) => {
					const composeTools = await this.getOrCreateComposeToolsForGraph();
					if (composeTools == null) {
						return { error: { message: l10n.t('Compose is not available in this environment.') } };
					}

					// Defend against a stale cacheKey (refine swaps keys, panel close discards): the
					// panel must always send the active key from its workflow signal. A miss surfaces
					// a recoverable error so the user can simply re-run compose.
					const activeKey = this._activeComposeCacheKeys.get(sessionKey);
					if (activeKey !== cacheKey) {
						return {
							error: { message: l10n.t('This compose plan is no longer active; please regenerate.') },
						};
					}

					if (!composeTools.reorderCachedPlan(cacheKey, orderedCommitIds)) {
						return {
							error: { message: l10n.t('This compose plan is no longer active; please regenerate.') },
						};
					}

					return { result: true };
				},
				moveComposeFile: async (repoPath, sessionKey, cacheKey, fromCommitId, toCommitId, paths) => {
					const composeTools = await this.getOrCreateComposeToolsForGraph();
					if (composeTools == null) {
						return { error: { message: l10n.t('Compose is not available in this environment.') } };
					}

					const activeKey = this._activeComposeCacheKeys.get(sessionKey);
					if (activeKey !== cacheKey) {
						return {
							error: { message: l10n.t('This compose plan is no longer active; please regenerate.') },
						};
					}

					if (!composeTools.moveFilesBetweenCommits(cacheKey, fromCommitId, toCommitId, paths)) {
						return {
							error: {
								message: formatPlural(
									l10n.t(
										'{0, plural, one{Unable to move that file; please regenerate the plan.} other{Unable to move those files; please regenerate the plan.}}',
									),
									[paths.length],
								),
							},
						};
					}

					// Moving a file changes the affected commits' content (and may have dropped an
					// emptied commit), so re-derive the plan's display commits from the mutated cache.
					const planResult = composeTools.getCachedPlanResult(cacheKey);
					if (planResult == null) {
						return {
							error: { message: l10n.t('This compose plan is no longer active; please regenerate.') },
						};
					}

					const commits = this.deriveComposeCommits(repoPath, planResult);
					return { result: { commits: commits.toReversed() } };
				},
				resolveConflicts: (repoPath, focusedFilePaths, instructions, signal) =>
					this.resolveConflicts(repoPath, focusedFilePaths, instructions, signal),
				reresolveFile: (repoPath, filePath, feedback, signal) =>
					this.reresolveFile(repoPath, filePath, feedback, signal),
				applyResolutions: (repoPath, includedFilePaths) => this.applyResolutions(repoPath, includedFilePaths),
				discardResolutions: repoPath => {
					this.discardResolveSession(repoPath);
					return Promise.resolve();
				},
				takeConflictSide: (repoPath, filePath, side) => this.takeConflictSide(repoPath, filePath, side),
				onResolveProgress: this._resolveProgressEvent.subscribe(buffer, tracker),
				getSeededResolveSession: repoPath => this.getSeededResolveSession(repoPath),
				getAutoRebaseSummary: repoPath => this.getAutoRebaseSummary(repoPath),
				undoAutoRebase: async (repoPath: string, sessionId: string): Promise<UndoAutoRebaseResult> => {
					// A refused undo also has to speak outside the sheet: its inline banner can sit below
					// the fold of a short details pane, leaving a confirmed destructive action looking like
					// it did nothing. Same toast `undoWithConfirmation` gives from the completion notice.
					const refuse = (message: string, completeMessage = false): UndoAutoRebaseResult => {
						void window.showWarningMessage(
							completeMessage
								? message
								: l10n.t("Can't undo the Auto-Rebase — {reason}", { reason: message }),
						);
						return { error: { message: message } };
					};

					const session = this.container.autoRebase.getSession(repoPath);
					if (session == null || session.id !== sessionId) {
						return refuse(l10n.t('The Auto-Rebase session is no longer available.'));
					}

					const result = await this.container.autoRebase.undo(repoPath);
					if (!result.ok) return refuse(result.message, true);

					return {
						result: {
							restoredTo: result.restoredTo,
							warning:
								result.warning === 'changes-left-in-stash'
									? l10n.t('Your working changes were left in the stash.')
									: undefined,
						},
					};
				},
				resumeAutoRebase: (repoPath: string): Promise<void> => {
					// Delegate to the command so the Pro-plan gate is reused; fire-and-forget (the takeover
					// runs the rest of the rebase, reporting through `onAutoRebaseProgress`).
					void executeCommand<ContinueRebaseWithAiCommandArgs>('gitlens.ai.continueRebase', {
						repoPath: repoPath,
						source: 'graph',
					});
					return Promise.resolve();
				},
				getStackRebasePushable: async (repoPath: string): Promise<StackRebasePushableBranch[]> => {
					const steps = await this.container.stackRebase.getPushableBranches(repoPath);
					return steps.map(s => ({ branchName: s.branchName, prNumber: s.prNumber }));
				},
				forcePushStack: async (repoPath: string): Promise<void> => {
					// Calls the implementation directly rather than dispatching `gitlens.git.forcePushStack`,
					// unlike its `resumeAutoRebase` neighbour. The caller re-reads the pushable list when this
					// resolves, to retire its own offer — and `registerCommand` only returns a handler's promise
					// when registered with `returnResult`, so routing through the command would resolve before
					// the picker even opened and leave a stale button. There's no gate on the command worth
					// reusing here; it exists for the palette.
					await forcePushStackForRepo(this.container, this.container.git.getRepositoryService(repoPath), {
						source: 'graph',
					});
				},
				onAutoRebaseProgress: this.subscribeToAutoRebaseProgress(buffer, tracker),
				cancelAutoRebase: (repoPath: string): Promise<void> => {
					// Handles both a running loop (checkpoint cancellation) and an escalated run
					// (immediate abort + session transition, so the Resolve panel exits)
					this.container.autoRebase.cancel(repoPath, 'abort');
					return Promise.resolve();
				},
				endAutoRebaseSummarySession: (): Promise<void> => {
					this.releaseAutoRebaseSummarySessions();
					return Promise.resolve();
				},
				getBranchComparisonSummary: (repoPath, leftRef, rightRef, options, signal) =>
					this.getBranchComparisonSummary(repoPath, leftRef, rightRef, options, signal),
				getBranchComparisonSide: (repoPath, leftRef, rightRef, side, options, signal) =>
					this.getBranchComparisonSide(repoPath, leftRef, rightRef, side, options, signal),
				getContributorsForBranchComparison: (repoPath, leftRef, rightRef, scope, signal) =>
					this.getContributorsForBranchComparison(repoPath, leftRef, rightRef, scope, signal),
				chooseRef: async (repoPath, title, picked) => {
					const result = await showReferencePicker2(repoPath, title, l10n.t('Choose a branch or tag'), {
						include: ['branches', 'tags'],
						picked: picked,
					});
					const pick = result?.value;
					if (pick?.sha == null) return undefined;

					// Map GitReference.refType to the compare panel's narrower refType union.
					// Branches/tags map 1:1; anything else (commits via revision input) gets 'commit'
					// so the panel renders the commit icon.
					const refType: 'branch' | 'tag' | 'commit' =
						pick.refType === 'branch' || pick.refType === 'tag' ? pick.refType : 'commit';
					return { name: pick.name, sha: pick.sha, refType: refType };
				},
				getMergeTargetComparisonRef: async (repoPath, branchName) => {
					try {
						const svc = this.container.git.getRepositoryService(repoPath);
						const branch =
							branchName != null
								? await svc.branches.getBranch(branchName)
								: await svc.branches.getBranch();
						if (branch != null) {
							const target = (await getBranchMergeTarget(this.container, branch)).target;
							if (target != null) return target.ref;
						}

						const name = await svc.branches.getDefaultBranchName();
						return name ?? undefined;
					} catch {
						return undefined;
					}
				},
				openComparisonInSearchAndCompare: async (repoPath, leftRef, rightRef) => {
					await this.container.views.searchAndCompare.compare(repoPath, leftRef, rightRef);
				},
			},
			graphTimeline: {
				getDataset: async (scope, config, signal) => {
					const result = await buildTimelineDataset(this.container, scope, config, signal);
					return {
						dataset: result.dataset,
						scope: result.scope,
						repository: result.repository,
						access: result.access,
					};
				},
				getShasForPath: async (repoPath, path, signal) => {
					const repo = this.container.git.getRepository(repoPath);
					if (repo == null) return [];

					const shas = await repo.git.commits.getLogShas?.(
						undefined,
						{ all: true, pathOrUri: path, limit: 0 },
						signal,
					);
					if (signal?.aborted) return [];
					return shas != null ? [...shas] : [];
				},
				choosePath: params => this.onTimelineChoosePath(params),
			},
			graphTreemap: {
				getData: async (repoPath, mode, config, signal) => {
					const data = await this.container.treemapAggregator.getData(repoPath, mode, config, signal);
					return { root: data.root, frequencies: data.frequencies };
				},
			},
		};
	}

	private async getRewrittenHistory(
		repoPath: string,
		previousTip: string,
		signal?: AbortSignal,
	): Promise<RewrittenHistory | undefined> {
		const svc = this.container.git.getRepositoryService(repoPath);
		const mergeBase = await svc.refs.getMergeBase(previousTip, 'HEAD');
		signal?.throwIfAborted();
		if (mergeBase == null) return undefined;

		const list = async (ref: string) => {
			const log = await svc.commits.getLog(`${mergeBase}..${ref}`, { limit: 100 });
			return Array.from(log?.commits.values() ?? [], c => ({ sha: c.sha, message: c.message ?? '' }));
		};
		const [previous, next] = await Promise.all([list(previousTip), list('HEAD')]);
		signal?.throwIfAborted();

		const ids = await svc.commits.getCommitPatchIds?.(
			[...previous, ...next].map(c => c.sha),
			undefined,
			signal,
		);
		return {
			mergeBase: mergeBase,
			previous: previous,
			next: next,
			patchIds: ids != null ? Object.fromEntries(ids) : undefined,
		};
	}

	private async getBranchCommits(
		repoPath: string,
		options?: BranchCommitsOptions,
		signal?: AbortSignal,
	): Promise<BranchCommitsResult> {
		signal?.throwIfAborted();
		const branchCommitsPageSize = 100;
		const limit = options?.limit ?? branchCommitsPageSize;
		try {
			const svc = this.container.git.getRepositoryService(repoPath);
			const branch = await svc.branches.getBranch();
			if (!branch) return { commits: [], hasMore: false };

			const upstreamRef = branch.upstream?.name;
			const hasUpstream = upstreamRef != null && !branch.upstream?.missing;
			const aheadCount = hasUpstream ? (branch.upstream!.state.ahead ?? 0) : 0;

			// Always compute merge base against the merge target — even when an upstream
			// exists — so the picker can extend the scope into already-pushed commits.
			// Bounded like the graph's scope anchor, so both measure from the same target.
			let mergeBaseSha: string | undefined;
			let baseBranch: string | undefined;
			try {
				baseBranch = (await getBranchMergeTarget(this.container, branch, { timeout: 100, keepSelfAtTip: true }))
					.target?.ref;
			} catch {
				// APIs may not be available
			}

			const candidates = baseBranch ? [baseBranch] : ['main', 'master', 'develop'];
			for (const candidate of candidates) {
				if (candidate === branch.name) continue;

				try {
					const result = await svc.refs.getMergeBase(branch.ref, candidate);
					if (result) {
						mergeBaseSha = result;
						break;
					}
				} catch (ex) {
					Logger.debug(`getMergeBase(${branch.ref}, ${candidate}) failed: ${String(ex)}`, 'graph.compose');
				}
			}

			const pastMergeBase = options?.includePastMergeBase === true;
			if (mergeBaseSha == null && hasUpstream && upstreamRef != null && !pastMergeBase) {
				mergeBaseSha = upstreamRef;
			}

			let logRef = mergeBaseSha && !pastMergeBase ? `${mergeBaseSha}..${branch.ref}` : branch.ref;
			// Request one extra so we can detect "more available" without a separate count.
			let log = await svc.commits.getLog(logRef, { limit: limit + 1 });
			signal?.throwIfAborted();

			if (mergeBaseSha != null && !log?.commits?.size) {
				mergeBaseSha = undefined;
				logRef = branch.ref;
				log = await svc.commits.getLog(logRef, { limit: limit + 1 });
				signal?.throwIfAborted();
			} else if (pastMergeBase && mergeBaseSha != null && log != null) {
				const index = [...log.commits.keys()].indexOf(mergeBaseSha);
				const ownCount =
					index > 0
						? await svc.commits.getCommitCount(branch.ref, { excluding: { refs: [mergeBaseSha] } }, signal)
						: undefined;
				signal?.throwIfAborted();

				if (index === 0 || (index > 0 && ownCount !== index)) {
					mergeBaseSha = undefined;
				}
			}

			if (!log?.commits?.size) return { commits: [], hasMore: false };

			const total = log.commits.size;
			const hasMore = (mergeBaseSha != null && !pastMergeBase) || total > limit;

			const entries: BranchCommitEntry[] = [];
			let index = 0;
			let reachedMergeBase = false;
			for (const [sha, commit] of log.commits) {
				if (index >= limit) break;

				reachedMergeBase ||= sha === mergeBaseSha;

				const fileCount =
					commit.stats?.files != null
						? typeof commit.stats.files === 'number'
							? commit.stats.files
							: commit.stats.files.added + commit.stats.files.deleted + commit.stats.files.changed
						: 0;

				const isPushed = hasUpstream ? index >= aheadCount : reachedMergeBase;

				const entry: BranchCommitEntry = {
					sha: sha,
					message: commit.message ?? '',
					author: commit.author?.name ?? '',
					date: commit.author?.date != null ? String(commit.author.date) : '',
					fileCount: fileCount,
					additions: commit.stats?.additions,
					deletions: commit.stats?.deletions,
					pushed: isPushed,
				};
				entries.push(entry);

				this.setAvatarIfCached(entry, commit.author?.email, sha, repoPath);
				index++;
			}

			// Resolve the merge base commit message
			let mergeBase: BranchCommitsResult['mergeBase'];
			if (mergeBaseSha) {
				try {
					const mbCommit = await svc.commits.getCommit(mergeBaseSha);
					signal?.throwIfAborted();
					if (mbCommit) {
						const mbEntry: NonNullable<typeof mergeBase> = {
							sha: mbCommit.sha,
							message: mbCommit.message?.split('\n')[0] ?? '',
							author: mbCommit.author?.name,
							date: mbCommit.author?.date != null ? String(mbCommit.author.date) : undefined,
						};
						this.setAvatarIfCached(mbEntry, mbCommit.author?.email, mbCommit.sha, repoPath);
						mergeBase = mbEntry;
					}
				} catch {
					// If we can't resolve it, just use the SHA
					mergeBase = { sha: mergeBaseSha, message: '' };
				}
			}

			return { commits: entries, mergeBase: mergeBase, hasMore: hasMore };
		} catch {
			return { commits: [], hasMore: false };
		}
	}

	private async getCompareDiff(
		repoPath: string,
		from: string,
		to: string,
		signal?: AbortSignal,
	): Promise<CompareDiff | undefined> {
		signal?.throwIfAborted();
		const svc = this.container.git.getRepositoryService(repoPath);
		const comparison = `${from}..${to}`;
		const [filesResult, countResult] = await Promise.allSettled([
			svc.diff.getDiffStatus(comparison),
			// The DIFF is directional (the swap button owns that), but the between-count is not:
			// which sha lands in `from` follows the order the user clicked the two rows in, so a
			// one-sided `from..to` count reads 0 whenever they picked the newer commit first.
			// `--left-right` returns both sides in one call; the larger side is the ancestry
			// distance, and it is 1 for diverged siblings — which have nothing in between.
			svc.commits.getLeftRightCommitCount(createRevisionRange(from, to, '...'), undefined, signal),
		]);
		signal?.throwIfAborted();
		const files = getSettledValue(filesResult);
		const counts = getSettledValue(countResult);
		let additions = 0;
		let deletions = 0;
		const changedFiles = { added: 0, deleted: 0, changed: 0 };
		const mappedFiles =
			files?.map(f => {
				if (f.stats != null) {
					additions += f.stats.additions;
					deletions += f.stats.deletions;
				}
				switch (f.status) {
					case 'A':
					case '?':
						changedFiles.added++;
						break;
					case 'D':
						changedFiles.deleted++;
						break;
					default:
						changedFiles.changed++;
						break;
				}
				return {
					repoPath: repoPath,
					path: f.path,
					status: f.status,
					originalPath: f.originalPath,
					staged: false,
					stats: f.stats,
				};
			}) ?? [];
		return {
			files: mappedFiles,
			stats: files != null ? { files: changedFiles, additions: additions, deletions: deletions } : undefined,
			commitCount: counts != null ? Math.max(counts.left, counts.right) : undefined,
		};
	}

	private async generateChangelogCompare(
		repoPath: string,
		fromRef: string,
		toRef: string,
		signal?: AbortSignal,
	): Promise<void> {
		// Call `generateChangelogAndOpenMarkdownDocument` directly rather than going
		// through `executeCommand('gitlens.ai.generateChangelog', …)`. The command
		// indirection breaks the await chain on the webview-side IPC — the proxy
		// resolves before `execute()`'s inner awaits settle, clearing the webview's
		// busy state in milliseconds even though the AI is still running. Calling the
		// markdown-generator directly keeps the host method pinned through the full AI
		// cycle, mirroring the `explainCompare` pattern below.
		try {
			signal?.throwIfAborted();
			const svc = this.container.git.getRepositoryService(repoPath);
			const baseRef = createReference(fromRef, repoPath, { refType: 'revision' });
			const headRef = createReference(toRef, repoPath, { refType: 'revision' });
			const mergeBase = await svc.refs.getMergeBase(headRef.ref, baseRef.ref);

			await generateChangelogAndOpenMarkdownDocument(
				this.container,
				lazy(async () => {
					const range: AIGenerateChangelogChanges['range'] = {
						base: mergeBase
							? {
									ref: mergeBase,
									label:
										mergeBase === baseRef.ref
											? `\`${shortenRevision(mergeBase)}\``
											: `\`${baseRef.ref}@${shortenRevision(mergeBase)}\``,
								}
							: { ref: baseRef.ref, label: `\`${shortenRevision(baseRef.ref)}\`` },
						head: {
							ref: headRef.ref,
							label: `\`${shortenRevision(headRef.ref)}\``,
						},
					};
					const log = await svc.commits.getLog(
						createRevisionRange(mergeBase ?? baseRef.ref, headRef.ref, '..'),
					);
					if (!log?.commits?.size) return { changes: [], range: range };
					return getChangesForChangelog(this.container, range, [...log.commits.values()]);
				}),
				{ source: 'graph', detail: 'compare' },
				{ progress: { location: ProgressLocation.Notification } },
			);
		} catch (ex) {
			Logger.error(ex, 'GraphWebviewProvider', 'generateChangelogCompare');
		}
	}

	private async explainCompare(
		repoPath: string,
		fromSha: string,
		toSha: string,
		prompt?: string,
		signal?: AbortSignal,
	): Promise<ExplainResult> {
		try {
			signal?.throwIfAborted();
			const svc = this.container.git.getRepositoryService(repoPath);
			const data = await prepareCompareDataForAIRequest(svc, toSha, fromSha);
			if (data == null) {
				return { error: { message: l10n.t('No changes found between the selected commits') } };
			}

			const fromShort = shortenRevision(fromSha);
			const toShort = shortenRevision(toSha);
			const changes = {
				diff: data.diff,
				message: l10n.t('Changes between {0} and {1}:\n\n{2}', fromShort, toShort, data.logMessages),
				instructions: prompt || undefined,
			};

			const result = await this.container.ai.actions.explainChanges(
				changes,
				{ source: 'graph', context: { type: 'compare' } },
				{
					progress: {
						location: ProgressLocation.Notification,
						title: l10n.t('Explaining changes between {0}..{1}...', fromShort, toShort),
					},
				},
			);

			if (result === 'cancelled' || result == null) {
				return { result: { summary: '', body: '' } };
			}

			const { promise, model } = result;

			openExplainDocument(
				this.container,
				promise,
				`/explain/compare/${fromSha}/${toSha}`,
				model,
				'explain-compare',
				{
					header: {
						title: l10n.t('Comparison Summary'),
						subtitle: l10n.t('{0}..{1}', fromShort, toShort),
					},
					command: {
						label: l10n.t('Explain Comparison'),
						name: 'gitlens.ai.explainCommit' as const,
						args: { repoPath: repoPath, rev: toSha, source: { source: 'graph' } },
					},
				},
			);

			// Keep the webview's busy state pinned for the full generation cycle —
			// `openExplainDocument` fire-and-forgets `promise` to stream content into the
			// already-opened placeholder doc, so without this await the busy signal would
			// clear as soon as the placeholder doc opens (not when the AI actually
			// finishes). Errors are already surfaced into the doc by openExplainDocument's
			// own .then handler, so we just swallow rejections here.
			await promise.catch(() => undefined);

			return { result: { summary: '', body: '' } };
		} catch (ex) {
			return { error: { message: getPresentableErrorMessage(ex) } };
		}
	}

	private async reviewChanges(
		repoPath: string,
		scope: ScopeSelection,
		prompt?: string,
		excludedFiles?: string[],
		signal?: AbortSignal,
		options?: ReviewChangesOptions,
	): Promise<ReviewResult> {
		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		try {
			signal?.throwIfAborted();

			const reviewType = this.getReviewTypeForScope(scope);
			const diffCacheKey = this.getDiffCacheKey(repoPath, scope, excludedFiles);

			// A follow-up (refine) continues the cached conversation against the same
			// diff; anything else — including a refine request whose conversation is no
			// longer cached — starts fresh
			const exchanges = options?.mode === 'refine' ? this._reviewHistoryCache.get(diffCacheKey) : undefined;
			const followUp = exchanges?.length ? { exchanges: exchanges } : undefined;
			if (followUp == null) {
				this._reviewHistoryCache.delete(diffCacheKey);
				this._graphDetailsDiffCache.delete(diffCacheKey);
			}

			const excluded = this.getNormalizedExclusions(excludedFiles);

			const cachedData = followUp != null ? this._graphDetailsDiffCache.get(diffCacheKey) : undefined;
			const data = cachedData ?? (await this.getDiffForScope(repoPath, scope, excluded, signal));
			if (!data) return { error: { message: l10n.t('No changes found.') } };

			if (cachedData == null) {
				// Drop anything excluded that still made it into the diff (cached entries are already
				// filtered). `getDiffForScope` already kept excluded untracked files out of the
				// collection, so this covers what it can't: tracked working-tree files, and
				// commit/compare diffs.
				data.diff = await this.filterExcludedFromDiff(repoPath, data.diff, excluded, signal);
				if (!data.diff?.trim()) return { error: { message: l10n.t('No changes found.') } };

				this._graphDetailsDiffCache.set(diffCacheKey, {
					diff: data.diff,
					message: data.message,
					context: data.context,
				});
			} else {
				this._graphDetailsDiffCache.touch(diffCacheKey);
			}

			// Adaptive strategy: single-pass for small diffs, two-pass for large. The
			// threshold is scoped to the selected model's input-context budget — a 1M-
			// token model happily single-passes a 100KB diff that an 8k-context model
			// couldn't. `{ silent: true }` avoids prompting the user from a background
			// fetch; on an unset model the helper falls back to a conservative default.
			// Pass `scope: 'review'` so the threshold matches the model that the
			// downstream `reviewChanges` action will actually run.
			// A follow-up keeps the conversation's original strategy — its replayed
			// exchanges were produced under it — even if a model switch would now
			// decide differently.
			const aiModel = await this.container.ai.getModel({ silent: true, scope: 'review' });
			signal?.throwIfAborted();
			const useSinglePass =
				followUp != null
					? followUp.exchanges.at(-1)?.result.mode === 'single-pass'
					: shouldUseSinglePass(data.diff, aiModel);
			if (useSinglePass) {
				const result = await this.container.ai.actions.reviewChanges(
					{
						diff: data.diff,
						message: data.message,
						context: data.context,
						instructions: prompt || undefined,
					},
					{ source: 'graph', context: { type: reviewType, mode: 'single-pass' } },
					{ cancellation: cancellation, followUp: followUp },
				);

				if (result === 'cancelled' || result == null) {
					return { error: { message: l10n.t('Review was cancelled.') } };
				}

				const response = await result.promise;
				if (response === 'cancelled' || response == null) {
					return { error: { message: l10n.t('Review was cancelled.') } };
				}

				this.recordReviewExchange(diffCacheKey, prompt, response.result, followUp != null);
				return { result: await this.anchorReviewResultLines(repoPath, scope, data.diff, response.result) };
			}

			// Two-pass: build file manifest from the (already filtered) diff
			const fileManifest = await this.buildFileManifest(data.diff);
			signal?.throwIfAborted();

			const overviewResult = await this.container.ai.actions.reviewOverview(
				{
					files: fileManifest,
					message: data.message,
					context: data.context,
					instructions: prompt || undefined,
				},
				{ source: 'graph', context: { type: reviewType, mode: 'two-pass' } },
				{ cancellation: cancellation, followUp: followUp },
			);

			if (overviewResult === 'cancelled' || overviewResult == null) {
				return { error: { message: l10n.t('Review was cancelled.') } };
			}

			const overviewResponse = await overviewResult.promise;
			if (overviewResponse === 'cancelled' || overviewResponse == null) {
				return { error: { message: l10n.t('Review was cancelled.') } };
			}

			this.recordReviewExchange(diffCacheKey, prompt, overviewResponse.result, followUp != null);
			return { result: overviewResponse.result };
		} catch (ex) {
			return { error: { message: getPresentableErrorMessage(ex) } };
		} finally {
			disposeCancellation();
		}
	}

	/** {@link ReviewThreadsOwner} — a thread's title-bar command lands here and is relayed to the webview. */
	reviewThreadAction(
		findingId: string,
		action: ReviewThreadAction,
		text?: string,
		place?: ReviewCommentPlace,
		noteId?: string,
	): void {
		// Threads and comments only exist once the panel has said whose review they are
		const journal = this._reviewThreadActions;
		if (journal == null) return;

		journal.actions.push({
			seq: ++this._reviewThreadActionsSeq,
			findingId: findingId,
			action: action,
			...(text != null ? { text: text } : {}),
			...(place != null ? { place: place } : {}),
			...(noteId != null ? { noteId: noteId } : {}),
		});
		this._reviewThreadActionsEvent.fire({ anchor: journal.anchor, actions: [...journal.actions] });
	}

	private moveReview(from: string, to: string, anchor: DeepReviewAnchor): void {
		if (this._deepReview?.state.anchorKey === from) {
			this._deepReview.moveTo(anchor, to);
		}
		for (const [key, diff] of this._openedReviewDiffs) {
			if (diff.anchor === from) {
				this._openedReviewDiffs.set(key, { ...diff, anchor: to });
			}
		}
		if (this._pendingReviewDiff?.diff.anchor === from) {
			this._pendingReviewDiff.diff = { ...this._pendingReviewDiff.diff, anchor: to };
		}
		if (this._reviewFiles?.anchor === from) {
			this._reviewFiles.anchor = to;
		}
		if (this._reviewFilesArgs?.anchor === from) {
			this._reviewFilesArgs = { ...this._reviewFilesArgs, anchor: to };
		}
		if (this._reviewThreadsArgs?.anchor === from) {
			this._reviewThreadsArgs = { ...this._reviewThreadsArgs, anchor: to };
		}
		if (this._reviewThreadActions?.anchor === from) {
			this._reviewThreadActions = { ...this._reviewThreadActions, anchor: to };
		}
	}

	/** The panel's threads and files are for its review: what the reader does in the editor from now on is
	 *  that review's, so the journal starts over when the review changes — while released too, since the
	 *  panel goes on with its review either way. */
	private followReview(anchor: string): void {
		if (this._reviewThreadActions?.anchor === anchor) return;

		this._reviewThreadActions = { anchor: anchor, actions: [] };
	}

	/** {@link ReviewReadingOwner} */
	reviewFilesReleased(): void {
		this.releaseReview();
	}

	/** {@link ReviewThreadsOwner} */
	reviewThreadsReleased(): void {
		this.releaseReview();
	}

	/** {@link ReviewThreadsOwner} */
	reviewSideUri(repoPath: string, rhs: string, path: string): Uri {
		const sides = this._reviewSides;
		const opened = sides?.repoPath === repoPath && sides.rhs === rhs ? sides.byPath.get(path) : undefined;
		return opened ?? getReviewSideUri(this.container, repoPath, rhs, path);
	}

	/** Another graph instance took the editor over — the reading, the threads, the comment gutter go together,
	 *  so this one lets go of all of them, and its panel stops following a reading the editor no longer
	 *  shows. It doesn't take them back on its next change, which would have two graphs pulling the editor
	 *  between them; only once the reader works in it again. */
	private releaseReview(): void {
		if (this._reviewReleased) return;

		this._reviewReleased = true;
		this.clearReviewFiles();
		releaseReviewThreads(this);
		this._reviewReadingEvent.fire(undefined);
	}

	/** The reader is working in this instance again — its webview took focus, or its panel opened or stepped
	 *  a file — so its review takes the editor back from whichever instance has it. */
	reclaimReview(): void {
		if (!this._reviewReleased) return;

		this._reviewReleased = false;
		if (this._reviewFilesArgs != null) {
			void this.setReviewFiles(this._reviewFilesArgs);
		}
		if (this._reviewThreadsArgs != null) {
			setReviewThreads(this, this._reviewThreadsArgs);
		}
	}

	/** {@link ReviewThreadsOwner} — only in a diff: the same working file open on its own is not the review. */
	reviewCommentPath(uri: Uri): string | undefined {
		const key = uri.toString();
		const path = this._reviewFiles?.commentable.get(key);
		if (path == null) return undefined;

		const inDiff = window.tabGroups.all.some(g =>
			g.tabs.some(t => t.input instanceof TabInputTextDiff && t.input.modified.toString() === key),
		);
		return inDiff ? path : undefined;
	}

	/** The manifest a diff-less pass (two-pass overview, orient) reads instead of the diff: every
	 *  field is what git would report — the parsed status per file (not a blanket "modified", which
	 *  reads an added file as having a previous version), and changed-line counts that exclude
	 *  unchanged context (see `countDiffInsertionsAndDeletions`). */
	private async buildFileManifest(diff: string): Promise<string> {
		const { parseGitDiff, countDiffInsertionsAndDeletions } = await loadChunk(
			() => import(/* webpackChunkName: "ai" */ '@gitlens/git/parsers/diffParser.js'),
		);
		const parsed = parseGitDiff(diff);
		return JSON.stringify(
			parsed.files.map(f => {
				const { insertions, deletions } = countDiffInsertionsAndDeletions(f);
				return { path: f.path, status: f.status, additions: insertions, deletions: deletions };
			}),
		);
	}

	@debug()
	private async orientChanges(
		repoPath: string,
		scope: ScopeSelection,
		prompt?: string,
		excludedFiles?: string[],
		inRepo?: OrientInRepoArgs,
		signal?: AbortSignal,
	): Promise<ReviewOrientResult> {
		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		try {
			signal?.throwIfAborted();

			const reviewType = this.getReviewTypeForScope(scope);
			const excluded = this.getNormalizedExclusions(excludedFiles);
			// The diff cache is shared with the review runs under the same key — an orient that lands
			// first leaves a filtered diff for the review to reuse, and the other way round.
			const diffCacheKey = this.getDiffCacheKey(repoPath, scope, excludedFiles);
			const cachedData = this._graphDetailsDiffCache.get(diffCacheKey);
			const data = cachedData ?? (await this.getDiffForScope(repoPath, scope, excluded, signal));
			if (!data) return { error: { message: l10n.t('No changes found.') } };

			if (cachedData == null) {
				data.diff = await this.filterExcludedFromDiff(repoPath, data.diff, excluded, signal);
				if (!data.diff?.trim()) return { error: { message: l10n.t('No changes found.') } };

				this._graphDetailsDiffCache.set(diffCacheKey, {
					diff: data.diff,
					message: data.message,
					context: data.context,
				});
			}

			const fileManifest = await this.buildFileManifest(data.diff);
			signal?.throwIfAborted();

			let response;
			try {
				const result = await this.container.ai.actions.reviewOrient(
					{
						files: fileManifest,
						message: data.message,
						context: data.context,
						instructions: prompt || undefined,
					},
					{ source: 'graph', context: { type: reviewType, mode: 'orient' } },
					{ cancellation: cancellation, tooLargeHandled: inRepo != null },
				);
				if (result === 'cancelled' || result == null) {
					return { error: { message: l10n.t('Orient was cancelled.') } };
				}

				// The request is under way by now: a refusal — ours before sending, or the provider's — comes
				// through its promise
				response = await result.promise;
			} catch (ex) {
				// Too much for the model — its own limits or ours: the agent reads the changes itself instead,
				// with no manifest to fit anywhere. Without an agent, the model's refusal stands
				if (inRepo == null || !(ex instanceof AIError) || ex.reason !== AIErrorReason.RequestTooLarge) throw ex;

				const viaAgent = await this.orientInRepo(repoPath, scope, prompt, inRepo, signal);
				if (viaAgent == null) throw ex;

				return viaAgent;
			}
			if (response === 'cancelled' || response == null) {
				return { error: { message: l10n.t('Orient was cancelled.') } };
			}

			return { result: response.result };
		} catch (ex) {
			return { error: { message: getPresentableErrorMessage(ex) } };
		} finally {
			disposeCancellation();
		}
	}

	/** The channel is known up front; the agents take a detection pass, so the result is a snapshot. A failed CLI
	 *  detection leaves the CLI agents unknown rather than absent, so it doesn't count as "no agents". */
	private async getDeepReviewAvailability(): Promise<DeepReviewAvailability> {
		// The server starts on first use, and with AI off nothing else may have used it yet: a server that can
		// start counts — it is started when a review is handed over, not for asking
		if (this.container.ipc.address == null && !this.container.ipc.canStart) {
			return { available: false, reason: 'no-channel' };
		}

		const load = loadSupportedAgentsInStages(this.container);
		if ((await load.nonCli).length > 0) return { available: true };

		const { agents, cliDetectionFailed } = await load.all;
		if (agents.length === 0 && !cliDetectionFailed) return { available: false, reason: 'no-agents' };
		return { available: true };
	}

	private _deepReviewAvailabilityChecks = 0;

	/** {@link getDeepReviewAvailability}, with the threads' Ask Reviewer button kept to the same answer — a
	 *  question on a thread goes to the agent through the same channel. Agent detection takes a while, so
	 *  answers can settle out of order: only the latest one sets the button. */
	private async refreshDeepReviewAvailability(): Promise<DeepReviewAvailability> {
		const current = ++this._deepReviewAvailabilityChecks;
		const availability = await this.getDeepReviewAvailability();
		if (current === this._deepReviewAvailabilityChecks) {
			void setContext('gitlens:review:canAsk', availability.available);
		}
		return availability;
	}

	/** Backs `onDeepReviewAvailability`. The panel asks once when it mounts, which can be before the IPC server is
	 *  up (right after activation, or until AI is enabled) or before an agent CLI is installed — so the answer is
	 *  sent again when the server starts and when the agents list changes. */
	private subscribeToDeepReviewAvailability(
		buffer: EventVisibilityBuffer | undefined,
		tracker: SubscriptionTracker | undefined,
	): RpcEventSubscription<DeepReviewAvailability> {
		return createRpcEventSubscription<DeepReviewAvailability>(
			buffer,
			'deepReviewAvailability',
			'save-last',
			handler => {
				// Agent detection takes a while, so answers can settle out of order — only the latest one is sent
				let pending = 0;
				const update = async () => {
					const current = ++pending;
					const availability = await this.refreshDeepReviewAvailability();
					if (current !== pending) return;

					handler(availability);
				};
				return Disposable.from(
					this.container.ipc.onDidStart(() => void update()),
					this.container.agents.onDidChangeAgents(() => void update()),
				);
			},
			undefined,
			tracker,
		);
	}

	/** Opens a report channel on the IPC server and hands the scope to an agent whose prompt carries the
	 *  channel's address and token — findings come back through {@link _deepReviewEvent} as they are
	 *  POSTed. One channel per instance; starting again replaces it. */
	@debug()
	private async startDeepReview(args: DeepReviewArgs): Promise<DeepReviewStartResult> {
		// The channel this start hands its prompt over into, once it has begun to
		let channel: DeepReviewChannel | undefined;
		// Backing out of the agent picker, a dispatch that failed (the command has said so) or a throw: the
		// channel learns its review or question has no agent, and closes if nothing else holds it. A start
		// that never got as far as a channel leaves alone whatever is open — another start's
		const giveUp = (): void => {
			if (channel == null) return;

			if (args.focus != null) {
				channel.questionFailed();
				stopAskingReviewer(this, args.focus.findingId);
			} else {
				channel.reviewFailed();
			}
		};
		try {
			const availability = await this.getDeepReviewAvailability();
			// The local channel, started now if nothing has yet
			if (availability.available && this.container.ipc.address == null) {
				await this.container.ipc.ensureStarted();
			}
			const endpoint = this.container.ipc.address;
			if ((!availability.available && availability.reason === 'no-channel') || endpoint == null) {
				void window.showWarningMessage(
					l10n.t(
						'Review in Repo needs the GitLens local channel, which is not available in this environment.',
					),
				);
				return { ok: false, reason: 'no-channel' };
			}
			if (!availability.available) {
				void window.showWarningMessage(l10n.t('No supported AI agent is available in this editor.'));
				return { ok: false, reason: availability.reason };
			}

			// A question on one finding goes into the channel that is open — the agent's answer is a comment
			// on the finding, and a review that may be running keeps reporting; a whole review starts afresh
			// …and a whole review goes into a channel that was open only for questions, rather than cutting
			// off an answer that may still be coming. Only a channel of the same review, though: what comes
			// in by it lands in the review it was opened for, so another review's is replaced as by a fresh
			// run — its strip reads as stopped, and a question still waiting on it gets no answer
			const open =
				this._deepReview?.state.active === true && this._deepReview.state.anchorKey === args.anchorKey
					? this._deepReview
					: undefined;
			const reuse = open != null && (args.focus != null || open.state.purpose === 'ask');
			// The channel is held open while this start's prompt is on its way
			channel = reuse
				? open
				: this.openDeepReviewChannel(args.anchor, args.anchorKey, args.focus != null ? 'ask' : 'review');
			if (args.focus != null) {
				channel.beginQuestion();
				// The finding's threads say an answer is on its way, until it shows in them
				markReviewerAsked(this, args.focus.findingId);
			} else if (reuse) {
				channel.beginReview();
			}

			const endpoints = getReviewDiffEndpoints(args.scope);
			const reportEndpoint = `${endpoint}/${channel.route}`;
			// The channel's own bearer, never the server's: the prompt leaves this window with the agent
			const token = channel.token;
			const diffCommand =
				endpoints != null ? getDeepReviewDiffCommand(args.scope, endpoints.lhs, endpoints.rhs) : 'git diff';
			const { prompt } =
				args.focus != null
					? await this.container.ai.getPrompt('deep-review-focus', undefined, {
							scopeLabel: args.scopeLabel,
							diffCommand: diffCommand,
							finding: args.focus.finding,
							question: args.focus.question || 'The reader asked you to look at it again.',
							endpoint: reportEndpoint,
							token: token,
						})
					: await this.container.ai.getPrompt('deep-review', undefined, {
							scopeLabel: args.scopeLabel,
							diffCommand: diffCommand,
							files: args.files.join('\n'),
							endpoint: reportEndpoint,
							token: token,
							priorFindings: args.priorFindings
								? getDeepReviewPriorFindingsSection(args.priorFindings, reportEndpoint, token)
								: undefined,
							instructions: args.prompt,
						});
			void this.container.usage.track('action:gitlens.ai.openInAgent:happened');
			const outcome = await executeCommand<RunPromptInAgentCommandArgs, RunPromptInAgentOutcome>(
				'gitlens.runPromptInAgent',
				{
					prompt: prompt,
					cwd: args.repoPath,
					mode: 'agent',
					autoExecute: true,
					source: 'graph',
					// Reviews of one repository share a CLI session: the next one is the next turn of the
					// conversation, with everything the agent learned the last time
					session: `review:${args.repoPath}`,
					// The channel stays open while a failed hand-over's Retry is on offer — a retry that gets
					// through reports into it
					waitForRetry: true,
					// …and its strip says no agent has the review yet, rather than reading as a review running
					onRetryOffer: args.focus == null ? offered => channel?.reviewOffered(offered) : undefined,
				},
			);
			if (outcome !== 'dispatched') {
				giveUp();
				return { ok: false, reason: outcome === 'cancelled' ? 'cancelled' : 'error' };
			}

			if (args.focus != null) {
				channel.questionDelivered();
			} else {
				channel.reviewDelivered();
			}
			return { ok: true };
		} catch (ex) {
			giveUp();
			const message = getPresentableErrorMessage(ex);
			void window.showWarningMessage(l10n.t('Unable to start a review in the repository: {0}', message));
			return { ok: false, reason: 'error', message: message };
		}
	}

	private _deepReviewRuns = 0;
	/** Replaces the open channel, if any, with a new one for `anchor`'s review. */
	private openDeepReviewChannel(
		anchor: DeepReviewAnchor,
		anchorKey: string,
		purpose: DeepReviewState['purpose'],
	): DeepReviewChannel {
		this.stopDeepReview();
		const opened = new DeepReviewChannel(
			this.container.ipc,
			++this._deepReviewRuns,
			anchor,
			anchorKey,
			state => {
				if (this._deepReview !== opened) return;

				this._deepReviewEvent.fire(state);
				// A closed channel takes no more answers — a question still waiting on one gets none
				if (!state.active) {
					stopAskingReviewer(this);
				}
			},
			uuid(),
			purpose,
		);
		this._deepReview = opened;
		this._deepReviewEvent.fire(opened.state);
		return opened;
	}

	/** Orient for a scope too large for the model: the plan comes from the CLI agent instead, which reads the
	 *  changes itself — handed over like a question, into the review's open channel or one of its own, and
	 *  awaited until the agent posts it. `undefined` when there is no agent to hand it to. */
	private async orientInRepo(
		repoPath: string,
		scope: ScopeSelection,
		prompt: string | undefined,
		inRepo: OrientInRepoArgs,
		signal: AbortSignal | undefined,
	): Promise<ReviewOrientResult | undefined> {
		if (!(await this.getDeepReviewAvailability()).available) return undefined;

		// The local channel, started now if nothing has yet
		if (this.container.ipc.address == null) {
			await this.container.ipc.ensureStarted();
		}
		const endpoint = this.container.ipc.address;
		if (endpoint == null) return undefined;

		signal?.throwIfAborted();
		const open =
			this._deepReview?.state.active === true && this._deepReview.state.anchorKey === inRepo.anchorKey
				? this._deepReview
				: undefined;
		const channel = open ?? this.openDeepReviewChannel(inRepo.anchor, inRepo.anchorKey, 'ask');
		channel.beginQuestion();
		// Waited on before the hand-over, so a plan the agent posts at once isn't missed
		const plan = channel.waitForPlan(signal);
		plan.catch(() => {});

		try {
			const endpoints = getReviewDiffEndpoints(scope);
			const { prompt: agentPrompt } = await this.container.ai.getPrompt('deep-review-orient', undefined, {
				scopeLabel: inRepo.scopeLabel,
				diffCommand:
					endpoints != null ? getDeepReviewDiffCommand(scope, endpoints.lhs, endpoints.rhs) : 'git diff',
				endpoint: `${endpoint}/${channel.route}`,
				// The channel's own bearer, never the server's: the prompt leaves this window with the agent
				token: channel.token,
				instructions: prompt,
			});
			void this.container.usage.track('action:gitlens.ai.openInAgent:happened');
			const outcome = await executeCommand<RunPromptInAgentCommandArgs, RunPromptInAgentOutcome>(
				'gitlens.runPromptInAgent',
				{
					prompt: agentPrompt,
					cwd: repoPath,
					mode: 'agent',
					autoExecute: true,
					source: 'graph',
					// The review's CLI session: a Review in Repo after it goes on from what the agent read here
					session: `review:${repoPath}`,
					waitForRetry: true,
				},
			);
			if (outcome !== 'dispatched') {
				channel.questionFailed();
				return { error: { message: l10n.t('Orient was cancelled.') } };
			}

			channel.questionDelivered();
			return { result: await plan };
		} catch (ex) {
			channel.questionFailed();
			throw ex;
		}
	}

	/** Closes the channel; what the agent reported stays with the review. */
	private stopDeepReview(): void {
		this._deepReview?.close();
	}

	private getReviewReadingState(): ReviewReadingState | undefined {
		const files = this._reviewFiles;
		if (files == null) return undefined;

		return {
			anchor: files.anchor,
			active: files.active,
			marked: [...files.marked],
			markedBefore: files.markedBefore,
		};
	}

	@debug()
	async setReviewFiles(args: ReviewFilesArgs | undefined): Promise<void> {
		const reappliedByHost = args != null && args === this._reviewFilesArgs;
		this._reviewFilesArgs = args;
		if (args != null) {
			this.followReview(args.anchor);
		}
		if (this._reviewReleased) return;

		if (args == null || args.paths.length === 0) {
			this.clearReviewFiles();
			this._reviewReadingEvent.fire(undefined);
			return;
		}

		// Reshaping the set (the list moved, a plan was applied) keeps the marks; another review — a commit
		// after the working tree in the same repo too — starts clean
		const prior = this._reviewFiles;
		const same = prior?.anchor === args.anchor;
		const marked = same ? prior.marked : [];
		const markedBefore = same ? prior.markedBefore : this._reviewMarksMade;
		prior?.tracking.dispose();
		// The old set's wait for a settled active tab would fire on the new one
		if (prior?.activeSettling != null) {
			clearTimeout(prior.activeSettling);
		}

		const svc = this.container.git.getRepositoryService(args.repoPath);
		const uris: Uri[] = [];
		const byPath = new Map<string, string>();
		const commentable = new Map<string, string>();
		for (const path of args.paths) {
			const uri = svc.getAbsoluteUri(path, args.repoPath);
			uris.push(uri);
			byPath.set(uri.path, path);
			// The diff's right side is what the title buttons and the comment gutter match on — a revision
			// document goes in beside the working file
			const side = this.reviewSideUri(args.repoPath, args.rhs, path);
			if (!isReviewWorkingSide(args.rhs)) {
				uris.push(side);
			}
			commentable.set(side.toString(), path);
		}

		// Whether a file takes comments depends on its diff being open, so the gutter is asked again as tabs change
		const onTabs = () => {
			this.updateActiveReviewFile();
			refreshReviewCommenting();
			this.claimPendingReviewDiff();
			this.refreshStaleReviewDiffs();
		};
		const tracking = Disposable.from(
			window.tabGroups.onDidChangeTabs(onTabs),
			window.tabGroups.onDidChangeTabGroups(onTabs),
		);
		this._reviewFiles = {
			...args,
			byPath: byPath,
			commentable: commentable,
			marked: marked,
			markedBefore: markedBefore,
			marksSynced: same && reappliedByHost ? prior.marksSynced : marked.length,
			tracking: tracking,
		};
		this._reviewFiles.active = this.findActiveReviewFile();
		claimReviewFiles(this, uris);
		claimReviewCommenting(this);
		this._reviewReadingEvent.fire(this.getReviewReadingState());
		this.refreshStaleReviewDiffs();
		return Promise.resolve();
	}

	private clearReviewFiles(): void {
		if (this._reviewFiles?.activeSettling != null) {
			clearTimeout(this._reviewFiles.activeSettling);
		}
		this._reviewFiles?.tracking.dispose();
		this._reviewFiles = undefined;
		releaseReviewFiles(this);
		refreshReviewCommenting();
	}

	/** The review file under the active editor: the active group's tab first, then any other group's —
	 *  a diff open beside the graph counts as being read even while the graph has focus. */
	private findActiveReviewFile(): string | undefined {
		if (this._reviewFiles == null) return undefined;

		const active = window.tabGroups.activeTabGroup;
		for (const group of [active, ...window.tabGroups.all.filter(g => g !== active)]) {
			const path = this.getReviewFilePath(getTabUris(group.activeTab).modified);
			if (path != null) return path;
		}
		return undefined;
	}

	/** Matches by path, so either side of a diff — revision document or working file — names its review file. */
	private getReviewFilePath(uri: Uri | undefined): string | undefined {
		const files = this._reviewFiles;
		if (uri == null || files == null) return undefined;

		for (const [absolute, path] of files.byPath) {
			if (arePathsEqual(absolute, uri.path)) return path;
		}
		return undefined;
	}

	private updateActiveReviewFile(): void {
		const files = this._reviewFiles;
		if (files == null) return;

		const active = this.findActiveReviewFile();
		if (files.activeSettling != null) {
			clearTimeout(files.activeSettling);
			files.activeSettling = undefined;
		}
		if (active === files.active) return;

		// Replacing a preview tab passes through a moment with no review diff active; waiting it out
		// keeps the panel from flashing its progress state between two files
		if (active == null) {
			files.activeSettling = setTimeout(() => {
				files.activeSettling = undefined;
				const settled = this.findActiveReviewFile();
				if (settled === files.active) return;

				files.active = settled;
				this._reviewReadingEvent.fire(this.getReviewReadingState());
			}, 250);
			return;
		}

		files.active = active;
		this._reviewReadingEvent.fire(this.getReviewReadingState());
	}

	/** Steps from a path (the panel's buttons), from an editor's resource (the diff title buttons), or from
	 *  the active editor (the keybindings) — so several open diffs each step from their own file. */
	@debug()
	async reviewStep(action: ReviewReadingAction, from?: string | Uri, inListOrder?: boolean): Promise<void> {
		// The editor's commands only ever reach the instance that has the editor, so a released one is
		// being stepped from its panel
		this.reclaimReview();
		const files = this._reviewFiles;
		if (files == null) return;

		const path =
			typeof from === 'string'
				? from
				: (this.getReviewFilePath(from ?? window.activeTextEditor?.document.uri) ??
					this.findActiveReviewFile());
		const index = path != null ? files.paths.indexOf(path) : -1;
		if (index < 0) return;

		if (action === 'markViewed') {
			files.marked.push(files.paths[index]);
			this._reviewMarksMade++;
		}
		const viewed = new Set([...files.viewed, ...files.marked.slice(files.marksSynced)]);
		const target = getReviewStepTarget(
			files.paths,
			index,
			action === 'previous' ? -1 : 1,
			viewed,
			inListOrder ?? false,
		);
		if (target != null) {
			void this.openReviewFile({ repoPath: files.repoPath, lhs: files.lhs, rhs: files.rhs, path: target });
		}

		this._reviewReadingEvent.fire(this.getReviewReadingState());
		return Promise.resolve();
	}

	/** One preview tab, reused file after file, beside an editor-hosted graph — so the panel stays in
	 *  view to follow along. The checklist, a finding and a plan open through here too, so the first
	 *  file lands where the steps will keep it. */
	private async openReviewFile(
		args: ReviewOpenFileArgs,
		showOptions?: TextDocumentShowOptions,
	): Promise<Deferred<string> | undefined> {
		const svc = this.container.git.getRepositoryService(args.repoPath);
		const fileUri = svc.getAbsoluteUri(args.path, args.repoPath);
		await this.resolveReviewSide(args, fileUri);

		const range: DiffRange | undefined =
			args.line != null && args.line > 0
				? {
						startLine: args.line,
						startCharacter: 1,
						endLine: args.lineEnd ?? args.line,
						endCharacter: 1,
						active: 'start',
					}
				: undefined;
		await executeCommand<DiffWithCommandArgs>('gitlens.diffWith', {
			repoPath: args.repoPath,
			lhs: { sha: args.lhs, uri: fileUri },
			rhs: { sha: args.rhs, uri: fileUri },
			range: range,
			showOptions: showOptions ?? {
				preview: true,
				preserveFocus: false,
				...this.context.getOpenEditorShowOptions(),
			},
		});
		return this.rememberOpenedReviewDiff(args);
	}

	/** Resolves the diff's right side the way the diff does, so the reading commands, gutter and threads find it */
	private async resolveReviewSide(args: ReviewOpenFileArgs, fileUri: Uri): Promise<void> {
		if (isReviewWorkingSide(args.rhs)) return;

		let sides = this._reviewSides;
		if (sides?.repoPath !== args.repoPath || sides.rhs !== args.rhs) {
			sides = { repoPath: args.repoPath, rhs: args.rhs, byPath: new Map() };
			this._reviewSides = sides;
		}
		if (sides.byPath.has(args.path)) return;

		let side: Uri | undefined;
		try {
			const svc = this.container.git.getRepositoryService(args.repoPath);
			const resolved = await svc.revision.resolveRevision(args.rhs, fileUri);
			const sha = resolved.status === 'D' ? deletedOrMissing : resolved.sha;
			side = (await svc.getBestRevisionUri(fileUri, sha)) ?? svc.getRevisionUri(deletedOrMissing, fileUri.fsPath);
		} catch (ex) {
			Logger.error(ex, 'graph: failed to resolve the review diff side');
		}
		if (side == null || this._reviewSides !== sides) return;

		const unchanged = side.toString() === this.reviewSideUri(args.repoPath, args.rhs, args.path).toString();
		sides.byPath.set(args.path, side);
		if (unchanged || this._reviewReleased) return;

		// The files and threads went on the review's own ref — they go again on the side the diff opens
		if (this._reviewFilesArgs != null) {
			await this.setReviewFiles(this._reviewFilesArgs);
		}
		if (this._reviewThreadsArgs != null) {
			setReviewThreads(this, this._reviewThreadsArgs);
		}
	}

	private rememberOpenedReviewDiff(args: ReviewOpenFileArgs): Deferred<string> | undefined {
		const files = this._reviewFiles;
		if (files == null) return undefined;

		const claimed = defer<string>();
		this._pendingReviewDiff = {
			side: this.reviewSideUri(args.repoPath, args.rhs, args.path).toString(),
			diff: { anchor: files.anchor, path: args.path, lhs: args.lhs, rhs: args.rhs },
			claimed: claimed,
		};
		// The editor may have reported the tab before the open returned
		this.claimPendingReviewDiff();
		return claimed;
	}

	private claimPendingReviewDiff(): void {
		const pending = this._pendingReviewDiff;
		if (pending == null) return;

		for (const group of window.tabGroups.all) {
			const input = group.activeTab?.input;
			if (!(input instanceof TabInputTextDiff) || input.modified.toString() !== pending.side) continue;

			// The tab being reopened has the same right side when only the left one moved
			const key = getDiffTabKey(input);
			if (this._reopeningReviewDiffs.has(key)) continue;

			this._openedReviewDiffs.set(key, pending.diff);
			this._pendingReviewDiff = undefined;
			pending.claimed.fulfill(key);
			return;
		}
	}

	/** Reopens a shown review diff left on refs the review moved off; one in the background, once it's shown */
	private refreshStaleReviewDiffs(): void {
		const files = this._reviewFiles;
		if (files == null) return;

		const open = new Set<string>();
		for (const group of window.tabGroups.all) {
			for (const tab of group.tabs) {
				if (!(tab.input instanceof TabInputTextDiff)) continue;

				const key = getDiffTabKey(tab.input);
				open.add(key);
				if (!tab.isActive || this._reopeningReviewDiffs.has(key)) continue;

				const opened = this._openedReviewDiffs.get(key);
				if (opened?.anchor !== files.anchor || !files.paths.includes(opened.path)) continue;
				if (opened.lhs === files.lhs && opened.rhs === files.rhs) continue;

				void this.reopenReviewDiff(files, opened.path, tab, key);
			}
		}
		for (const key of this._openedReviewDiffs.keys()) {
			if (!open.has(key)) {
				this._openedReviewDiffs.delete(key);
			}
		}
	}

	private async reopenReviewDiff(files: ReviewFilesArgs, path: string, tab: Tab, key: string): Promise<void> {
		this._reopeningReviewDiffs.add(key);
		try {
			const modified = (tab.input as TabInputTextDiff).modified.toString();
			// A diff's side editors have no view column of their own
			const editor = window.visibleTextEditors.find(e => e.document.uri.toString() === modified);
			// The open below takes the active group with it, which leaves the graph only if it had focus
			const graphColumn = this.graphFocused
				? this.context.getOpenEditorShowOptions()?.sourceViewColumn
				: undefined;
			const claimed = await this.openReviewFile(
				{
					repoPath: files.repoPath,
					lhs: files.lhs,
					rhs: files.rhs,
					path: path,
					line: editor != null ? editor.selection.active.line + 1 : undefined,
				},
				{ viewColumn: tab.group.viewColumn, preview: tab.isPreview, preserveFocus: true },
			);

			const reopenedKey =
				claimed != null ? await Promise.race([claimed.promise, wait(2000).then(() => undefined)]) : undefined;
			if (reopenedKey == null) {
				// The diff on the current refs is this one, or failed to open — not to be retried on every tab change
				this._openedReviewDiffs.set(key, { anchor: files.anchor, path: path, lhs: files.lhs, rhs: files.rhs });
			} else {
				// A preview tab was replaced by the one just opened; a kept one is still there beside it
				const old = tab.group.tabs.find(
					t => t.input instanceof TabInputTextDiff && getDiffTabKey(t.input) === key,
				);
				if (old != null) {
					await window.tabGroups.close(old, true);
				}
			}

			const focusGraph =
				graphColumn != null && graphColumn !== tab.group.viewColumn
					? focusGroupByColumnCommand(graphColumn)
					: undefined;
			if (focusGraph != null) {
				await executeCoreCommand(focusGraph);
			}
		} finally {
			this._reopeningReviewDiffs.delete(key);
		}
	}

	private async reviewFocusArea(
		repoPath: string,
		scope: ScopeSelection,
		focusAreaId: string,
		focusAreaFiles: string[],
		overviewContext: string,
		prompt?: string,
		excludedFiles?: string[],
		signal?: AbortSignal,
	): Promise<ReviewDetailResult> {
		// Registry-tracked like every other AI run (see `reviewChanges`): a superseded focus-area
		// review must stop consuming the model when the webview aborts, and `dispose()` must be
		// able to cancel it on teardown.
		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		try {
			signal?.throwIfAborted();

			const reviewType = this.getReviewTypeForScope(scope);
			const diffCacheKey = this.getDiffCacheKey(repoPath, scope, excludedFiles);
			const excluded = this.getNormalizedExclusions(excludedFiles);

			const cachedData = this._graphDetailsDiffCache.get(diffCacheKey);
			const data = cachedData ?? (await this.getDiffForScope(repoPath, scope, excluded, signal));
			if (!data) return { error: { message: l10n.t('No changes found for this focus area.') } };

			if (cachedData == null) {
				// Exclusion-filter before caching, matching what `reviewChanges` stores under this
				// same key. The focus-area filter below would keep excluded files out of *this*
				// request's prompt regardless, but a cache entry that still carried them would be
				// handed to a later `reviewChanges` refine, which trusts cached entries as filtered.
				data.diff = await this.filterExcludedFromDiff(repoPath, data.diff, excluded, signal);
				if (!data.diff?.trim()) return { error: { message: l10n.t('No changes found for this focus area.') } };

				this._graphDetailsDiffCache.set(diffCacheKey, data);
			} else {
				this._graphDetailsDiffCache.touch(diffCacheKey);
			}

			// Filter diff to only include focus area files, excluding user-excluded files. Both
			// sides normalized — the focus-area list names diff paths, so it has to be put in the
			// same shape as the exclusion set (see `getNormalizedExclusions`) before they can meet.
			const { filterDiffFiles } = await loadChunk(
				() => import(/* webpackChunkName: "ai" */ '@gitlens/git/parsers/diffParser.js'),
			);
			const filteredDiff = await filterDiffFiles(data.diff, () =>
				excluded?.size ? focusAreaFiles.filter(f => !excluded.has(normalizePath(f))) : focusAreaFiles,
			);
			signal?.throwIfAborted();

			if (!filteredDiff?.trim()) {
				return { error: { message: l10n.t('No diff content found for the specified files.') } };
			}

			const result = await this.container.ai.actions.reviewFocusArea(
				{
					diff: filteredDiff,
					overview: overviewContext,
					message: data.message,
					focusArea: focusAreaFiles.join(', '),
					context: data.context,
					instructions: prompt || undefined,
				},
				focusAreaId,
				{ source: 'graph', context: { type: reviewType, mode: 'two-pass' } },
				{ cancellation: cancellation },
			);

			if (result === 'cancelled' || result == null) {
				return { error: { message: l10n.t('Review was cancelled.') } };
			}

			const response = await result.promise;
			if (response === 'cancelled' || response == null) {
				return { error: { message: l10n.t('Review was cancelled.') } };
			}

			return {
				result: {
					...response.result,
					findings: await this.anchorFindingLines(repoPath, scope, filteredDiff, response.result.findings),
				},
			};
		} catch (ex) {
			return { error: { message: getPresentableErrorMessage(ex) } };
		} finally {
			disposeCancellation();
		}
	}

	private async anchorReviewResultLines(
		repoPath: string,
		scope: ScopeSelection,
		diff: string,
		result: AIReviewResult,
	): Promise<AIReviewResult> {
		const findings = result.focusAreas.flatMap(a => a.findings ?? []);
		if (!findings.length) return result;

		const anchored = await this.anchorFindingLines(repoPath, scope, diff, findings);
		let index = 0;
		return {
			...result,
			focusAreas: result.focusAreas.map(a =>
				a.findings == null ? a : { ...a, findings: a.findings.map(() => anchored[index++]) },
			),
		};
	}

	/** The AI's diff numbers each of its parts (unstaged, staged, each commit) on that part's own new side,
	 *  which only the last part shares with the file the reader opens — so finding lines are re-pointed at
	 *  that file by their quoted text, and dropped when the text isn't there. */
	private async anchorFindingLines(
		repoPath: string,
		scope: ScopeSelection,
		diff: string,
		findings: readonly AIReviewFinding[],
	): Promise<AIReviewFinding[]> {
		const rhs = getReviewDiffEndpoints(scope)?.rhs;
		const quoted = getAnnotatedNewLines(diff);
		const paths = new Set<string>();
		for (const f of findings) {
			for (const location of getReviewFindingLocations(f)) {
				if (location.lineRange != null && quoted.has(location.filePath)) {
					paths.add(location.filePath);
				}
			}
		}
		if (rhs == null || !paths.size) return [...findings];

		const svc = this.container.git.getRepositoryService(repoPath);
		const targets = new Map<string, string[]>();
		await Promise.all(
			Array.from(paths, async path => {
				try {
					const bytes = isReviewWorkingSide(rhs)
						? await workspace.fs.readFile(svc.getAbsoluteUri(path, repoPath))
						: await svc.revision.getRevisionContent(path, rhs);
					if (bytes != null) {
						targets.set(path, new TextDecoder().decode(bytes).split('\n'));
					}
				} catch (ex) {
					Logger.error(ex, `Failed to read ${path} to anchor review findings`);
				}
			}),
		);

		const anchorLocation = (location: AIReviewFindingLocation): AIReviewFindingLocation => {
			if (location.lineRange == null) return location;

			const target = targets.get(location.filePath);
			const lines = quoted.get(location.filePath);
			if (target == null || lines == null) return location;

			const range = reanchorLineRange(location.lineRange, lines, target);
			if (range?.start === location.lineRange.start && range.end === location.lineRange.end) return location;

			return { filePath: location.filePath, lineRange: range };
		};

		// Every place is re-pointed; the first stays the finding's own file and lines
		return findings.map(f => {
			const before = getReviewFindingLocations(f);
			if (before.length === 0) return f;

			const after = before.map(anchorLocation);
			if (after.every((l, i) => l === before[i])) return f;

			return {
				...f,
				filePath: after[0].filePath,
				lineRange: after[0].lineRange,
				...(after.length > 1 ? { locations: after } : {}),
			};
		});
	}

	private async addressReviewFindingsInChat(args: AddressReviewFindingsArgs): Promise<AddressReviewFindingsResult> {
		try {
			// Any agent will do, so a non-CLI one spares waiting on CLI detection, which can stall
			const load = loadSupportedAgentsInStages(this.container);
			if ((await load.nonCli).length === 0) {
				const { agents, cliDetectionFailed } = await load.all;
				if (agents.length === 0) {
					// A failed CLI detection leaves the CLI agents unknown, not absent, so don't claim there are none
					void window.showWarningMessage(
						cliDetectionFailed
							? l10n.t(
									'Unable to detect agents. The review has been copied to your clipboard so you can paste it elsewhere.',
								)
							: l10n.t(
									'No supported AI agent is available in this editor. The review has been copied to your clipboard so you can paste it elsewhere.',
								),
					);
					await env.clipboard.writeText(args.reviewMarkdown);
					return { ok: false, reason: 'no-agents' };
				}
			}

			// The prompt is a template filled in here and the agent does the work, so no AI model is involved
			const { prompt } = await this.container.ai.getPrompt('address-review-findings', undefined, {
				reviewMarkdown: args.reviewMarkdown,
				scopeLabel: args.scopeLabel,
				granularity: args.granularity,
				instructions: args.instructions,
			});

			void this.container.usage.track('action:gitlens.ai.openInAgent:happened');

			// Review-level is a conversational opener; area/finding-level are self-contained
			// tasks that should auto-submit.
			const outcome = await executeCommand<RunPromptInAgentCommandArgs, RunPromptInAgentOutcome>(
				'gitlens.runPromptInAgent',
				{
					prompt: prompt,
					cwd: args.repoPath,
					mode: 'agent',
					autoExecute: args.granularity !== 'review',
					source: 'graph',
				},
			);
			if (outcome === 'dispatched') return { ok: true };

			// A failed hand-over has been reported by the command, with a Retry that runs on its own
			return { ok: false, reason: outcome === 'cancelled' ? 'cancelled' : 'error' };
		} catch (ex) {
			const message = getPresentableErrorMessage(ex);
			void window.showWarningMessage(l10n.t('Unable to send review findings to chat: {0}', message));
			return { ok: false, reason: 'error', message: message };
		}
	}

	private async generateCommitMessage(
		repoPath: string,
		currentMessage: string | undefined,
		amend: { sha: string; all: boolean } | undefined,
		signal?: AbortSignal,
	): Promise<{ summary: string; body?: string } | undefined> {
		// Pass the Repository (not a raw diff) so the AI service applies its
		// staged-first → unstaged-fallback convention. The previous implementation
		// always grabbed the full uncommitted diff (staged + unstaged), which produced
		// messages that didn't match what the user was about to commit on a
		// staging-aware repo.
		// Omit `progress` so no VS Code notification is shown — the WIP panel drives
		// its own inline generating UI and exposes cancel via the sparkle button.
		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		// Cancellable by both the webview signal and host `dispose()` (via the registry).
		const cancellationSignal = toAbortSignal(cancellation);
		try {
			const repo = this.container.git.getRepository(repoPath);
			if (repo == null) return undefined;

			// When amending, generate against what the amend will actually produce: the
			// existing commit's content plus the changes being folded in. Diff from the
			// amend target's parent (`sha^`) to the index (staged-only) or working tree
			// (`all`), matching the staged-vs-all decision the commit itself makes. If
			// that yields nothing (a message-only amend with no new changes), fall back
			// to the existing commit's own diff so the AI still has content to describe.
			let changesOrRepo: GlRepository | string = repo;
			if (amend != null) {
				const from = `${amend.sha}^`;
				let diff = await repo.git.diff.getDiff?.(
					amend.all ? uncommitted : uncommittedStaged,
					from,
					{ renames: 'copies' },
					cancellationSignal,
				);
				if (!diff?.contents) {
					diff = await repo.git.diff.getDiff?.(
						amend.sha,
						undefined,
						{ renames: 'copies' },
						cancellationSignal,
					);
				}
				if (diff?.contents) {
					// A raw diff skips the AI ignore rules the service applies to a Repository
					const { loadRepoAIIgnore } = await loadChunk(
						() => import(/* webpackChunkName: "ai" */ '../../../plus/ai/aiIgnore.js'),
					);
					const aiIgnore = await loadRepoAIIgnore(this.container, repoPath);
					changesOrRepo = aiIgnore.filterDiff(diff.contents).diff;
					if (!changesOrRepo) {
						void window.showInformationMessage(l10n.t('No changes to generate a commit message from.'));
						return undefined;
					}
				}
			}

			const result = await this.container.ai.actions.generateCommitMessage(
				changesOrRepo,
				{ source: 'graph-details' },
				{ context: currentMessage, cancellation: cancellation },
			);
			if (result === 'cancelled' || result == null) return undefined;

			return result.result;
		} catch (ex) {
			// Untyped provider errors (e.g. Copilot credit limit) arrive unnotified — surface
			// them like the SCM command does
			Logger.error(ex, 'graph.generateCommitMessage');
			void showGenericErrorMessage(getPresentableErrorMessage(ex));
			return undefined;
		} finally {
			disposeCancellation();
		}
	}

	private async composeChanges(
		repoPath: string,
		sessionKey: ComposeSessionKey,
		scope: ScopeSelection,
		instructions?: string,
		excludedFiles?: string[],
		aiExcludedFiles?: string[],
		signal?: AbortSignal,
		options?: ComposeChangesOptions,
	): Promise<ComposeResult> {
		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		// Hoisted so the catch block can `discardCachedPlan` if any step after the
		// library-side plan registration throws — otherwise an exception after the
		// `generatePlan...` cache write leaks the cached plan in the compose-tools
		// library with no path to discard it.
		let cacheKeyToRegister: string | undefined;
		// Set once a refine has produced its replacement plan, which is the point the library drops
		// the prior one. Lets the catch tell that case from a failed cold start, which drops nothing.
		let refineSwappedPlan = false;
		try {
			signal?.throwIfAborted();

			if (scope.type !== 'wip') {
				return {
					error: {
						message: l10n.t('Compose supports working changes and commit ranges on the current branch.'),
					},
				};
			}

			const svc = this.container.git.getRepositoryService(repoPath);

			// AI simulator bypass — `compose-tools`' validators reject synthetic AI
			// responses (they require real diff-hunk indices), so the simulator can't
			// drive a successful compose end-to-end through the real pipeline. When the
			// simulator is active we synthesize a `planResult` from the working tree
			// directly and reuse the same downstream conversion + virtual session wiring.
			// `commitCompose` is intentionally out of scope (no cache key is registered);
			// the bypass surfaces "No active compose plan" if the user tries to commit.
			// Gated on DEBUG so the bypass is unreachable in production builds even if a
			// user manually flips `gitlens.ai.model` to `simulator:*` in settings.json.
			const simulated = DEBUG && isComposeSimulatorActive();

			const composeTools = simulated ? undefined : await this.getOrCreateComposeToolsForGraph();
			if (!simulated && composeTools == null) {
				return { error: { message: l10n.t('Compose is not available in this environment.') } };
			}

			// Refine path: chat-style continuation against the cached plan. NO git operations, NO
			// re-analysis. Gated on the webview's key matching the plan we still hold for this
			// session: a handle that outlived its plan (host restarted between turns, or the
			// webview retried a cold run that already discarded it) falls through to a fresh
			// generate rather than failing the library's cache lookup.
			const trackedCacheKey = this._activeComposeCacheKeys.get(sessionKey);
			const priorCacheKey = options?.priorCacheKey ?? trackedCacheKey;
			const useRefinePath =
				!simulated &&
				options?.mode === 'refine' &&
				priorCacheKey != null &&
				priorCacheKey === trackedCacheKey &&
				composeTools != null;

			if (!useRefinePath && trackedCacheKey != null) {
				// Starting fresh while we still hold a plan means that plan is abandoned — the user
				// walked back and is starting over — so its conversation ends with it. Holding NO
				// plan instead means the prior attempt errored or was cancelled, and the
				// `getOrCreate` below reuses that conversation rather than starting a second one.
				composeTools?.discardCachedPlan(trackedCacheKey);
				this._activeComposeCacheKeys.delete(sessionKey);
				this.endComposeConversation(sessionKey);
			}

			// One conversation ID per compose session — the library's validation retries and
			// every refine of the resulting plan reuse it until the plan is applied or
			// abandoned, so the whole session is tracked as one conversation instead of one
			// per AI request.
			const conversationId = this.getOrCreateComposeConversationId(sessionKey);

			this._composeProgressEvent.fire({
				phase: useRefinePath ? 'refining' : 'collecting',
				message: useRefinePath ? l10n.t('Refining commits…') : l10n.t('Preparing changes…'),
			});

			const planResult = simulated
				? await runSimulatedComposeChanges({
						svc: svc,
						scope: scope,
						signal: signal,
						onProgress: event => {
							this._composeProgressEvent.fire({
								phase: event.phase,
								message: event.message,
							});
						},
					})
				: useRefinePath
					? await composeTools.refinePlanForGraphDetails({
							svc: svc,
							priorCacheKey: priorCacheKey,
							customInstructions: instructions,
							excludedCommitIds: options?.excludedCommitIds,
							cancellation: cancellation,
							conversationId: conversationId,
							telemetrySource: { source: 'graph' },
							onProgress: event => {
								this._composeProgressEvent.fire({
									phase: event.phase,
									message: event.message,
								});
							},
						})
					: await composeTools!.generatePlanForGraphDetails({
							svc: svc,
							scope: scope,
							customInstructions: instructions,
							excludedFiles: excludedFiles,
							aiExcludedFiles: aiExcludedFiles,
							cancellation: cancellation,
							conversationId: conversationId,
							telemetrySource: { source: 'graph' },
							onProgress: event => {
								this._composeProgressEvent.fire({
									phase: event.phase,
									message: event.message,
								});
							},
						});
			signal?.throwIfAborted();

			// The library cached the plan keyed by `planResult.cacheKey` once
			// `generatePlan...` resolved — we must `discardCachedPlan(key)` if the
			// downstream steps throw, otherwise the library-side plan leaks (the key is
			// our only handle to it). Tracked in the hoisted `cacheKeyToRegister`
			// until we know the full pipeline succeeded; only then do we register it
			// for `commitCompose` to apply.
			cacheKeyToRegister = simulated ? undefined : (planResult as { cacheKey: string }).cacheKey;
			refineSwappedPlan = useRefinePath;

			// getCommit('HEAD') is optional base metadata — tolerate its failure.
			const headCommitPromise = svc.commits.getCommit('HEAD').catch(() => undefined);
			const commits = this.deriveComposeCommits(repoPath, planResult);
			signal?.throwIfAborted();

			const headCommit = await headCommitPromise;

			const baseAnchorSha = planResult.kind === 'wip-only' ? planResult.headSha : planResult.rewriteFromSha;
			const baseAnchorCommit =
				baseAnchorSha === planResult.headSha
					? headCommit
					: baseAnchorSha === (await svc.revision.getEmptyTreeSha())
						? undefined
						: await svc.commits.getCommit(baseAnchorSha);
			signal?.throwIfAborted();

			// Register the cache key NOW that the full pipeline succeeded.
			// Anything that threw between `generatePlan...` and here lands in the
			// catch below, where we explicitly `discardCachedPlan` so the
			// library doesn't leak the abandoned plan.
			if (cacheKeyToRegister != null) {
				this._activeComposeCacheKeys.set(sessionKey, cacheKeyToRegister);
			}

			void this.container.usage.track('action:gitlens.ai.generateCommits:happened');

			return {
				result: {
					commits: commits.toReversed(),
					baseCommit: {
						sha: baseAnchorSha,
						message: baseAnchorCommit?.message?.split('\n')[0] ?? '',
						author: baseAnchorCommit?.author?.name,
						date: baseAnchorCommit?.author?.date?.toISOString(),
						rewriteFromSha: planResult.rewriteFromSha,
						kind: planResult.kind,
						selectedShas: planResult.selectedShas,
					},
					cacheKey: cacheKeyToRegister,
				},
			};
		} catch (ex) {
			// Discard the library-cached plan that `generatePlan...` registered —
			// this throw path leaves us with no way for the user to apply it.
			// `composeTools` is scoped to the try block; re-fetch the (cached) singleton
			// for the discard call here.
			if (cacheKeyToRegister != null) {
				this._composeToolsForGraph?.discardCachedPlan(cacheKeyToRegister);
				if (refineSwappedPlan) {
					// The refine swapped the plan before this throw, so the key we still have registered
					// names a plan the library has already dropped. Let go of it, or the next attempt's
					// refine gate matches a dead key and fails the lookup instead of starting fresh. The
					// conversation stays — the user is retrying this session, not abandoning it.
					this._activeComposeCacheKeys.delete(sessionKey);
				}
			}
			if (isCancellationError(ex) || isComposeCancelled(ex)) {
				return { cancelled: true };
			}
			return {
				error: {
					message: getPresentableErrorMessage(ex),
					kind: isComposeInputError(ex) ? 'invalid-scope' : undefined,
				},
			};
		} finally {
			this._composeProgressEvent.fire(undefined);
			disposeCancellation();
		}
	}

	private async regenerateProposedCommitMessage(
		sessionKey: ComposeSessionKey,
		cacheKey: string,
		commitId: string,
		signal?: AbortSignal,
	): Promise<RegenerateProposedCommitMessageResult> {
		const composeTools = await this.getOrCreateComposeToolsForGraph();
		if (composeTools == null) {
			return { error: { message: l10n.t('Compose is not available in this environment.') } };
		}

		// Defend against a stale cacheKey (refine swaps keys, panel close discards):
		// the panel must always send the active key from its workflow signal. A miss
		// surfaces a recoverable error so the user can simply re-run compose.
		const activeKey = this._activeComposeCacheKeys.get(sessionKey);
		if (activeKey !== cacheKey) {
			return {
				error: { message: l10n.t('This compose plan is no longer active; please regenerate.') },
			};
		}

		const cached = composeTools.getMaskedHunksForCachedCommit(cacheKey, commitId);
		if (cached == null) {
			return {
				error: { message: l10n.t('Unable to find the selected commit in the current plan.') },
			};
		}

		const { token: cancellation, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		try {
			const { patch } = createCombinedDiffForCommit(cached.hunks);
			if (!patch) {
				return { error: { message: l10n.t('Unable to build a diff for the selected commit.') } };
			}

			// Regenerating one commit's message is part of the compose the user is in, not a task of
			// its own, so it continues that session's conversation.
			const result = await this.container.ai.actions.generateCommitMessage(
				patch,
				{ source: 'graph-details', correlationId: this.host.instanceId },
				{
					cancellation: cancellation,
					conversationId: this.getOrCreateComposeConversationId(sessionKey),
				},
			);

			if (result === 'cancelled') return { cancelled: true };
			if (result == null) {
				return { error: { message: l10n.t('AI did not return a message. Please try again.') } };
			}

			const message = result.result.body
				? `${result.result.summary}\n\n${result.result.body}`
				: result.result.summary;

			// Mutate the cached plan so subsequent refine sees the new message in
			// priorPlan (used for locked-commit substitution) and apply commits it.
			// If the cache entry was discarded between our earlier read and now (race
			// with a parallel refine or close), the mutation just no-ops and the
			// caller falls back to refreshing.
			composeTools.updateCachedPlanCommitMessage(cacheKey, commitId, message);

			return { result: { commitId: commitId, message: message } };
		} catch (ex) {
			if (isCancellationError(ex)) return { cancelled: true };

			Logger.error(ex, 'graph.regenerateProposedCommitMessage');
			return {
				error: { message: getPresentableErrorMessage(ex) },
			};
		} finally {
			disposeCancellation();
		}
	}

	private async resolveConflicts(
		repoPath: string,
		focusedFilePaths: readonly string[] | undefined,
		instructions?: string,
		signal?: AbortSignal,
	): Promise<ResolveResult> {
		const integration = await this.getOrCreateConflictToolsForGraph();
		if (integration == null) {
			return { error: { message: l10n.t('AI conflict resolution is not available in this environment.') } };
		}

		const svc = this.container.git.getRepositoryService(repoPath);
		// Conflicts can exist WITHOUT a paused operation (stash pop/apply, a `pull --rebase --autostash`
		// re-apply, or `merge --quit`) — refs are optional enrichment, so a missing status must not block
		// the run. The `targets.length === 0` check below handles the truly-nothing-to-resolve case.
		const refs = getResolutionRefs(await svc.pausedOps?.getPausedOperationStatus?.());

		// `instructions` (whole-run "Refine" feedback) rides conflict-tools' first-class
		// `ResolutionContext.userGuidance`, which 0.2.0 renders into the prompt — combined with
		// the standing custom-instructions setting, since both are guidance for the same prompt.
		const guidance = combineResolveGuidance(instructions);
		const context: ResolutionContext = {
			...(refs != null ? { refs: refs } : {}),
			...(guidance ? { userGuidance: guidance } : {}),
		};

		const { token, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		const resolveSignal = toAbortSignal(token);

		// What the AI consulted, per file — the progress events are the only place the resolver
		// reports it, and the line below is overwritten within milliseconds when a run has
		// several files, so keep it for the panel's per-file rows.
		const consultations = new Map<string, ConsultedTool[]>();

		const onProgress = (event: ConflictProgressEvent) => {
			switch (event.type) {
				case 'conflict:found':
					this._resolveProgressEvent.fire({
						phase: event.type,
						message: l10n.t('Analyzing {file}…', { file: event.filePath }),
					});
					break;
				case 'resolution:applied':
					this._resolveProgressEvent.fire({
						phase: event.type,
						message: l10n.t('Resolved {file}.', { file: event.filePath }),
					});
					break;
				case 'resolution:failed':
					this._resolveProgressEvent.fire({
						phase: event.type,
						message: l10n.t("Couldn't resolve {file} — skipping.", { file: event.filePath }),
					});
					break;
				case 'conflict:skipped':
					this._resolveProgressEvent.fire({
						phase: event.type,
						message: l10n.t('Skipping {file} — no conflict markers.', { file: event.filePath }),
					});
					break;
				case 'resolver:tool-call':
					recordConsultation(consultations, event);
					this._resolveProgressEvent.fire({
						phase: event.type,
						message: l10n.t('{file}: inspecting {tool}…', {
							file: event.filePath,
							tool: event.tool,
						}),
					});
					break;
			}
		};

		try {
			this._resolveProgressEvent.fire({ phase: 'collecting', message: l10n.t('Reading conflicts…') });

			// Entries carry each file's conflict reason (porcelain v2), which makes
			// delete/modify conflicts extractable instead of appearing marker-less.
			const entries = await integration.listUnmergedEntries(svc);

			// Scope to the requested files (per-file / multi-select entry points); undefined
			// means all conflicts. Requested files no longer unmerged just drop out.
			const focused = focusedFilePaths != null && focusedFilePaths.length > 0;
			const targets = focused ? entries.filter(e => focusedFilePaths.includes(e.path)) : entries;
			if (targets.length === 0) {
				return {
					error: {
						message: focused
							? focusedFilePaths.length === 1
								? l10n.t('{file} is no longer conflicted.', { file: focusedFilePaths[0] })
								: l10n.t('The selected files are no longer conflicted.')
							: l10n.t('No conflicted files to resolve.'),
					},
				};
			}

			// One conversation ID per resolve session — re-runs ("Refine") and per-file
			// retries reuse it until apply/discard, so the backend's flat per-feature fee
			// is charged once for the whole session instead of once per AI request.
			const conversationId = this.getOrCreateResolveConversationId(repoPath);

			// Resolve the model once, up front, and hand it to every request: left to `sendRequest` it is
			// resolved per request, so parallel files would race to open pickers (and an unconfigured user
			// would refetch the models list before each one). Placed after the cheap refusals above so we
			// never prompt only to report nothing to resolve.
			const source: Source = {
				source: 'graph',
				detail: focused ? (focusedFilePaths.length === 1 ? 'resolveFile' : 'resolveFiles') : 'resolveAll',
			};
			const model = await this.container.ai.getModel({ scope: 'resolve' }, source);
			// Dismissing the picker is a user cancel, not an error
			if (model == null) return { cancelled: true };

			// Resolve the conflicted files in a bounded-concurrency pool so one file's failure
			// is isolated (recorded in `errors`) and the rest still resolve — and they run in
			// parallel rather than one-at-a-time.
			const result = await integration.resolveAllParallel(
				{
					svc: svc,
					entries: targets,
					context: context,
					signal: resolveSignal,
					onProgress: onProgress,
					conversationId: conversationId,
					model: model,
				},
				source,
			);
			const resolutions: ConflictToolsResolution[] = result.resolutions;

			// AI becoming unavailable fails every remaining file the same way — report it once, and as the
			// whole run's error when it left nothing AI resolved.
			const runErrors = await this.classifyResolveErrors(resolutions, result.errors);
			if (resolveSignal?.aborted) return { cancelled: true };
			if ('error' in runErrors) return { error: runErrors.error };

			const { errors, skipped } = await this.enrichUnresolvedFiles(
				repoPath,
				runErrors.errors,
				result.skipped ?? [],
			);

			if (resolveSignal?.aborted) return { cancelled: true };

			// Snapshot the conflicted (working-tree) content of every resolved file BEFORE anything
			// is applied, so "View diff" can show resolved-vs-conflicted. `applyResolutions` runs
			// later (and may never run if the user discards), so capture now while the markers are
			// still on disk.
			const conflictedContents = await integration.readWorkingFiles(
				svc,
				resolutions.filter(r => r.strategy !== 'skipped').map(r => r.filePath),
			);

			logResolutionUsage(resolutions, 'graph.resolveConflicts');

			const summaries = this.seedResolveSession(repoPath, resolutions, conflictedContents, consultations);

			// A Retry or Refine of an escalated automatic rebase's step is still mid-run, so keep
			// offering "Apply & Resume with AI" — not only on the result seeded from the handoff.
			const autoRebase = await this.getPausedEscalatedAutoRebase(repoPath);

			return {
				result: {
					resolutions: summaries,
					errors: errors.length > 0 ? errors : undefined,
					skipped: skipped.length > 0 ? skipped : undefined,
					metrics: sumResolutionEffort(resolutions),
					aiUnavailable: runErrors.aiUnavailable,
					autoRebase:
						autoRebase != null
							? {
									sessionId: autoRebase.id,
									stepNumber: autoRebase.escalation?.stepNumber,
									totalSteps: autoRebase.escalation?.totalSteps,
								}
							: undefined,
				},
			};
		} catch (ex) {
			if (resolveSignal?.aborted || isCancellationError(ex)) return { cancelled: true };
			return { error: { message: getPresentableErrorMessage(ex) } };
		} finally {
			disposeCancellation();
			this._resolveProgressEvent.fire(undefined);
		}
	}

	private async reresolveFile(
		repoPath: string,
		filePath: string,
		feedback: string,
		signal?: AbortSignal,
	): Promise<ReresolveFileResult> {
		const integration = await this.getOrCreateConflictToolsForGraph();
		if (integration == null) {
			return { error: { message: l10n.t('AI conflict resolution is not available in this environment.') } };
		}

		const session = this._activeResolveSessions.get(repoPath);
		if (session == null) {
			return { error: { message: l10n.t('No active resolutions to retry; please re-run.') } };
		}

		const svc = this.container.git.getRepositoryService(repoPath);
		// No paused-op requirement — see `resolveConflicts` above. Staleness is covered by the
		// session check above and the `entry == null` check below.
		const refs = getResolutionRefs(await svc.pausedOps?.getPausedOperationStatus?.());

		const { token, dispose: disposeCancellation } = fromAbortSignal(signal, this._aiCancellations);
		const resolveSignal = toAbortSignal(token);
		try {
			const entries = await integration.listUnmergedEntries(svc);
			const entry = entries.find(e => e.path === filePath);
			if (entry == null) {
				return { error: { message: l10n.t('{file} is no longer conflicted.', { file: filePath }) } };
			}

			const conflict = await integration.extract({
				svc: svc,
				filePath: filePath,
				reason: entry.reason,
				signal: resolveSignal,
			});
			if (conflict == null) {
				return {
					error: {
						message: l10n.t('No conflict markers were found in {file} — it needs manual resolution.', {
							file: filePath,
						}),
					},
				};
			}

			// A retry consults the repository the same way the original run does, so collect its
			// evidence too — otherwise re-resolving a file would blank out the `consulted` line the
			// row was already showing.
			const consultations = new Map<string, ConsultedTool[]>();

			// Resolve the model once up front rather than per request (no racing pickers, no repeated
			// models fetch); after the cheap refusals above, so we never prompt for nothing to retry.
			const source: Source = { source: 'graph', detail: 'resolveRetryFile' };
			const model = await this.container.ai.getModel({ scope: 'resolve' }, source);
			// Dismissing the picker is a user cancel, not an error
			if (model == null) return { cancelled: true };

			// Feedback rides conflict-tools' first-class `ResolutionContext.userGuidance`, combined
			// with the standing custom-instructions setting — a retry shouldn't drop it.
			const resolution = await integration.resolveSingle(
				{
					svc: svc,
					conflict: conflict,
					context: {
						...(refs != null ? { refs: refs } : {}),
						userGuidance: combineResolveGuidance(feedback),
					},
					signal: resolveSignal,
					// Same conversation as the run being retried (an active session implies
					// the ID exists; minting here is just a defensive fallback).
					conversationId: this.getOrCreateResolveConversationId(repoPath),
					model: model,
					onProgress: event => {
						if (event.type !== 'resolver:tool-call') return;

						recordConsultation(consultations, event);
						this._resolveProgressEvent.fire({
							phase: event.type,
							message: l10n.t('{file}: inspecting {tool}…', {
								file: event.filePath,
								tool: event.tool,
							}),
						});
					},
				},
				source,
			);
			if (resolveSignal?.aborted) return { cancelled: true };

			// Re-read the cached session right before writing — the `session` snapshot above was
			// captured before the (long) resolveSingle await, so reusing it here would let a
			// concurrent retry/take-side that completed meanwhile get clobbered. Bail if it was
			// discarded mid-flight.
			const latest = this._activeResolveSessions.get(repoPath);
			if (latest == null) return { cancelled: true };

			// Replace this file's resolution in the cached session (others untouched).
			const exists = latest.resolutions.some(r => r.filePath === filePath);
			this._activeResolveSessions.set(repoPath, {
				...latest,
				resolutions: exists
					? latest.resolutions.map(r => (r.filePath === filePath ? resolution : r))
					: [...latest.resolutions, resolution],
			});

			// Refresh the file's virtual content in place so its existing `resolved` ref re-reads
			// the new content (the row's "View diff" stays valid — same sessionId).
			const conflictedContents = await integration.readWorkingFiles(svc, [filePath]);
			let virtualRef: VirtualRefShape | undefined;
			if (resolution.strategy !== 'skipped' && conflictedContents.has(filePath)) {
				this._resolveVirtual?.provider.updateFile(latest.sessionId, {
					path: filePath,
					conflictedContent: conflictedContents.get(filePath)!,
					resolvedContent: resolution.content,
				});
				virtualRef = {
					namespace: GraphResolveVirtualNamespace,
					sessionId: latest.sessionId,
					commitId: ResolveVirtualSide.resolved,
				};
			}

			logResolutionUsage([resolution], 'graph.reresolveFile');

			return {
				result: {
					filePath: resolution.filePath,
					strategy: resolution.strategy,
					reasoning: getResolutionReasoning(resolution.description, resolution.descriptionKind),
					confidence: resolution.confidence,
					note: resolution.note,
					consulted: getConsultations(consultations, resolution.filePath),
					virtualRef: virtualRef,
				},
			};
		} catch (ex) {
			if (resolveSignal?.aborted || isCancellationError(ex)) return { cancelled: true };
			return { error: { message: getPresentableErrorMessage(ex) } };
		} finally {
			disposeCancellation();
			// Clears the inspecting line this path now fires — without it a retry that consulted
			// the repo would leave the panel stuck on its last tool call.
			this._resolveProgressEvent.fire(undefined);
		}
	}

	private async applyResolutions(repoPath: string, includedFilePaths?: readonly string[]): Promise<CommitResult> {
		const integration = await this.getOrCreateConflictToolsForGraph();
		if (integration == null) {
			return { error: { message: l10n.t('AI conflict resolution is not available in this environment.') } };
		}

		const session = this._activeResolveSessions.get(repoPath);
		if (session == null) {
			return { error: { message: l10n.t('No resolutions to apply; please re-run.') } };
		}

		const svc = this.container.git.getRepositoryService(repoPath);
		try {
			const included = includedFilePaths != null ? new Set(includedFilePaths) : undefined;
			// Never apply 'skipped' files — they were intentionally left conflicted.
			const selected = session.resolutions.filter(
				r => r.strategy !== 'skipped' && (included == null || included.has(r.filePath)),
			);
			if (selected.length === 0) {
				return { error: { message: l10n.t('No applicable resolutions were selected.') } };
			}

			// Per-file stale guard — the sole staleness defense: only apply files still unmerged.
			// A file resolved externally (manually, via another tool, or by an op ending — abort/
			// continue/reset all clear unmerged entries) since generation must not be clobbered
			// with stale AI content. Deliberately NOT gated on a paused operation existing:
			// op-less conflicts (stash pop, autostash) never have one, and `merge --quit` removes
			// the op while the files remain genuinely conflicted. Skipped files are surfaced in
			// the result.
			const stillConflicted = await integration.listUnmergedPaths(svc);
			const toApply = selected.filter(r => stillConflicted.has(r.filePath));
			const skipped = selected.length - toApply.length;
			if (toApply.length === 0) {
				this.discardResolveSession(repoPath);
				return {
					error: { message: l10n.t('These files are no longer conflicted — nothing was applied.') },
				};
			}

			await integration.applyBatch({ svc: svc, resolutions: toApply });
			// `applyBatch` stages ai/merged + take-ours/theirs but not deletions (its port only
			// unlinks). Stage every applied path once — idempotent for the rest, and it stages
			// deletions so the merge can be completed.
			const stagePaths = toApply.map(r => r.filePath);
			if (stagePaths.length > 0) {
				await svc.staging?.stageFiles?.(stagePaths);
			}

			this.discardResolveSession(repoPath);
			void window.showInformationMessage(
				skipped > 0
					? formatPlural(
							l10n.t(
								'{resolved, plural, one{Resolved {resolved} file — {skipped} skipped (no longer conflicted).} other{Resolved {resolved} files — {skipped} skipped (no longer conflicted).}}',
							),
							{ resolved: toApply.length, skipped: skipped },
						)
					: formatPlural(
							l10n.t('{count, plural, one{Resolved {count} file.} other{Resolved {count} files.}}'),
							{
								count: toApply.length,
							},
						),
			);
			if (skipped === 0) return { success: true };

			return {
				success: true,
				warning: formatPlural(
					l10n.t(
						'{count, plural, one{{count} file was skipped because it is no longer conflicted.} other{{count} files were skipped because they are no longer conflicted.}}',
					),
					{ count: skipped },
				),
			};
		} catch (ex) {
			return {
				error: {
					message: getPresentableErrorMessage(ex),
				},
			};
		}
	}

	private async takeConflictSide(
		repoPath: string,
		filePath: string,
		side: ConflictSide,
	): Promise<TakeConflictSideResult> {
		const svc = this.container.git.getRepositoryService(repoPath);
		try {
			// Take-side rides the same cached session + Apply/Discard lifecycle as AI resolutions,
			// so it must not touch the working tree here — it queues a pending resolution that
			// `applyResolutions` writes (and `discardResolutions` drops).

			// Do all the IO (rename/kind classification) up front, before touching the cached
			// session — see the atomic read-modify-write note below.
			const infos = await getConflictFileInfos(svc);
			const info = infos.get(filePath);
			if (info == null) {
				return { error: { message: l10n.t('{file} is no longer conflicted.', { file: filePath }) } };
			}

			// 'delete' is only offered for both-deleted (DD), where either side maps to a delete.
			const resolution: 'current' | 'incoming' = side === 'delete' ? 'current' : side;
			const action = classifyConflictAction(info.conflictStatus, resolution);
			if (action === 'unsupported') {
				return {
					error: {
						message:
							side === 'current'
								? l10n.t("Can't take the current side for this conflict.")
								: side === 'incoming'
									? l10n.t("Can't take the incoming side for this conflict.")
									: l10n.t("Can't take the delete side for this conflict."),
					},
				};
			}

			const strategy = action === 'delete' ? 'deleted' : action === 'take-ours' ? 'take-ours' : 'take-theirs';

			// The library's `applyResolutions` applies take-ours/take-theirs/deleted via
			// checkout/remove with no content, so a content-less Resolution is all we queue.
			const queued: QueuedTakeSide[] = [{ filePath: filePath, strategy: strategy }];
			// rename/rename: keeping this name makes the other side's target the loser — queue its
			// deletion so applying resolves both and the tree isn't left carrying both names.
			if (info.kind === 'rename-rename' && info.renamePairPath != null) {
				queued.push({ filePath: info.renamePairPath, strategy: 'deleted' });
			}

			// Read-modify-write the cached session atomically (no `await` between the read and the
			// `set`) so two concurrent take-side clicks on different rows can't each derive from a
			// stale snapshot and clobber the other's queued resolution. A session always exists once
			// the panel is in its ready state (resolveConflicts caches one even when empty).
			const session = this._activeResolveSessions.get(repoPath);
			if (session == null) {
				return { error: { message: l10n.t('No active resolve session; please re-run.') } };
			}

			const queuedPaths = new Set(queued.map(q => q.filePath));
			const resolutions: ConflictToolsResolution[] = [
				...session.resolutions.filter(r => !queuedPaths.has(r.filePath)),
				...queued.map(q => ({
					filePath: q.filePath,
					content: '',
					strategy: q.strategy,
					confidence: 1,
					description: '',
				})),
			];
			this._activeResolveSessions.set(repoPath, { ...session, resolutions: resolutions });

			return { result: { resolved: queued } };
		} catch (ex) {
			return { error: { message: getPresentableErrorMessage(ex) } };
		}
	}

	/** Gets the repo's escalated automatic rebase session, but only while that same rebase is still
	 *  paused here. The escalated session lingers if its rebase is ended outside the service (external
	 *  abort, or a manual continue/finish) — nothing transitions it off `escalated` — so the orig-head
	 *  must match before anything treats a resolve as mid-run. */
	private async getPausedEscalatedAutoRebase(repoPath: string): Promise<AutoRebaseSession | undefined> {
		const session = this.container.autoRebase.getSession(repoPath);
		if (session?.phase !== 'escalated') return undefined;

		const svc = this.container.git.getRepositoryService(repoPath);
		const status = await svc.pausedOps?.getPausedOperationStatus?.({ force: true });
		if (status?.type !== 'rebase' || !status.isPaused || status.source.ref !== session.preRun.headSha) {
			return undefined;
		}

		return session;
	}

	private async getSeededResolveSession(repoPath: string): Promise<ResolveResult | undefined> {
		// Only adopt the one-shot handoff if the escalated rebase is still paused here, so a stale
		// handoff can't seed — and clobber the AI conversation of — an unrelated later resolve in
		// this repo.
		const session = await this.getPausedEscalatedAutoRebase(repoPath);
		if (session == null) return undefined;

		const handoff = this.container.autoRebase.takeEscalationHandoff(repoPath);
		if (handoff == null) return undefined;

		// Adopt the run's AI conversation so per-file retries and Refine stay in the same
		// billed session; flush any unrelated conversation being replaced. Mark it as the
		// run's so Apply/discard here doesn't report usage the run will report itself.
		const existingConversation = this._resolveConversationIds.get(repoPath);
		if (existingConversation != null && existingConversation !== handoff.sessionId) {
			this.endResolveConversation(existingConversation);
		}
		this._resolveConversationIds.set(repoPath, handoff.sessionId);
		this._autoRebaseOwnedConversations.add(handoff.sessionId);

		// An `ai-unavailable` escalation gets the same single-message treatment as a resolve run that lost AI.
		const runErrors = await this.classifyResolveErrors(handoff.resolutions, handoff.errors);
		if ('error' in runErrors) return { error: runErrors.error };

		const summaries = this.seedResolveSession(
			repoPath,
			handoff.resolutions,
			handoff.conflictedContents,
			handoff.consultations,
		);
		const { errors, skipped } = await this.enrichUnresolvedFiles(repoPath, runErrors.errors, handoff.skipped);

		// Mark the result as mid-run so the panel offers "Apply & Resume with AI". The
		// session stays `escalated` after the one-shot handoff, so its escalation info is
		// still readable here.
		const escalation = this.container.autoRebase.getSession(repoPath)?.escalation;

		return {
			result: {
				resolutions: summaries,
				errors: errors.length > 0 ? errors : undefined,
				skipped: skipped.length > 0 ? skipped : undefined,
				// The escalated step's effort, for the same reason the run path reports it —
				// the panel doesn't report a completion for a seeded session today, so this is
				// only for shape parity if it ever does.
				metrics: sumResolutionEffort(handoff.resolutions),
				aiUnavailable: runErrors.aiUnavailable,
				autoRebase: {
					sessionId: handoff.sessionId,
					stepNumber: escalation?.stepNumber,
					totalSteps: escalation?.totalSteps,
				},
			},
		};
	}

	private async getAutoRebaseSummary(repoPath: string): Promise<AutoRebaseSummaryResult | undefined> {
		const session = this.container.autoRebase.getSession(repoPath);
		if (session == null) return undefined;

		const terminalOutcomes = {
			completed: 'completed',
			escalated: 'escalated',
			aborted: 'aborted',
			failed: 'failed',
			undone: 'undone',
		} as const;
		const outcome = terminalOutcomes[session.phase as keyof typeof terminalOutcomes];
		if (outcome == null) {
			return { error: { message: l10n.t('The Auto-Rebase is still running.') } };
		}

		const validation = await this.container.autoRebase.canUndo(repoPath);
		// A dirty tree that's only the autostash (reapplied/left-in-stash) is still undoable —
		// `undo()` stashes before resetting. Only genuine user changes truly block it.
		const undoable =
			outcome === 'completed' &&
			(validation.ok || (validation.reason === 'dirty' && validation.recoverable === true));
		// Whether that recoverable-dirty path applies, so the confirm can warn it'll stash first.
		const undoWillStash = !validation.ok && validation.reason === 'dirty' && validation.recoverable === true;

		// (Re-)register the per-step virtual diff sessions — the webview may not have
		// existed when the run finished, so they're built lazily on each summary fetch
		// (deterministic ids make a re-fetch replace rather than accumulate).
		const { provider } = this.getOrCreateAutoRebaseVirtual(session.id);
		const steps: AutoRebaseSummaryStep[] = session.steps.map(step => {
			const virtualSessionId = `${session.id}:step-${step.stepNumber}`;
			const previewable = step.files.filter(
				f => isPreviewableText(f.conflictedContent) && isPreviewableText(f.resolvedContent),
			);
			if (previewable.length > 0) {
				provider.startSession({
					repoPath: repoPath,
					sessionId: virtualSessionId,
					files: previewable.map(f => ({
						path: f.path,
						conflictedContent: f.conflictedContent!,
						resolvedContent: f.resolvedContent!,
					})),
				});
			}
			return {
				step: step.stepNumber,
				totalSteps: step.totalSteps,
				commit: { sha: step.commit.sha, message: step.commit.message },
				kind: step.kind,
				files: step.files.map(f => ({
					filePath: f.path,
					strategy: f.strategy,
					reasoning: getResolutionReasoning(f.description, f.descriptionKind),
					confidence: f.confidence,
					note: f.note,
					consulted: f.consulted,
					// Only files with a registered session above get a diff affordance — offering
					// one for content the editor can't open as text yields two "file is binary"
					// panes.
					virtualRef: previewable.includes(f)
						? {
								namespace: AutoRebaseVirtualNamespace,
								sessionId: virtualSessionId,
								commitId: ResolveVirtualSide.resolved,
							}
						: undefined,
				})),
			};
		});

		this.container.telemetry.sendEvent('autoRebase/summary/shown', {
			takeover: session.mode !== 'started',
			'steps.count': session.steps.length,
			duration: Date.now() - session.preRun.startedAt,
		});

		return {
			summary: {
				sessionId: session.id,
				branch: session.preRun.branch,
				upstream: session.preRun.upstream,
				preRebaseSha: session.preRun.headSha,
				postRebaseSha: session.postRun?.headSha,
				totalSteps: session.steps[0]?.totalSteps ?? 0,
				outcome: outcome,
				undoable: undoable,
				undoWillStash: undoWillStash,
				undoRefusal: undoable
					? undefined
					: outcome === 'undone'
						? l10n.t('This rebase was already undone.')
						: outcome !== 'completed'
							? l10n.t('The rebase did not complete.')
							: !validation.ok
								? validation.message
								: undefined,
				autostash: session.postRun?.autostash,
				steps: steps,
			},
		};
	}

	private async getBranchComparisonSummary(
		repoPath: string,
		leftRef: string,
		rightRef: string,
		options?: BranchComparisonOptions,
		signal?: AbortSignal,
	): Promise<BranchComparisonSummary | undefined> {
		// Phase 1 — counts + the unified All Files diff + the merge base. Smallest payload
		// to land the user on a useful panel; per-side commits + their files are fetched
		// on demand via `getBranchComparisonSide`.
		//
		// Convention: leftRef = Base (older / "from"), rightRef = Compare (newer / "to").
		// The working tree, when included, lives on the Compare side (rightRef).
		signal?.throwIfAborted();
		const svc = this.container.git.getRepositoryService(repoPath);

		// Always resolve rightRef's (Compare) worktree path — independent of the IWT
		// toggle's current state. This separates two concerns the old code conflated:
		//  (a) "does a worktree exist for rightRef?" — drives the IWT toggle's visibility.
		//  (b) "should the diff include working-tree changes?" — drives the data shape.
		// Conflating them caused the toggle to disappear after the user turned IWT off
		// (issue #5269 in the old left-anchored model; preserved here for the Compare side).
		// `useWorktree` below combines both concerns to gate only the data-shape branches.
		const rightRefWorktreePath = await this.resolveRightRefWorktreePath(repoPath, rightRef, signal);
		signal?.throwIfAborted();
		const useWorktree = options?.includeWorkingTree === true && rightRefWorktreePath != null;

		// Promise.allSettled per project convention — independent parallel awaits
		// shouldn't let one failure abort the rest of the comparison. Missing pieces
		// degrade gracefully into the partial-data path below (e.g. a diff-status
		// failure still shows the commit counts).
		//
		// `mergeBase` anchors the per-side file lists in `getBranchComparisonSide`. For
		// divergent branches, `mergeBase..rightRef` gives only the Compare side's
		// additions and `mergeBase..leftRef` only the Base side's additions — distinct
		// from the cumulative `leftRef..rightRef` which is shown on the All Files tab.
		// A null result (disjoint refs) lets the side fetch fall back to 2-dot ranges.
		const [countsResult, filesResult, mergeBaseResult] = await Promise.allSettled([
			svc.commits.getLeftRightCommitCount(`${leftRef}...${rightRef}`),
			useWorktree
				? this.container.git
						.getRepositoryService(rightRefWorktreePath)
						.diff.getDiffStatus(leftRef, undefined, { includeUntracked: true })
				: svc.diff.getDiffStatus(`${leftRef}..${rightRef}`),
			svc.refs.getMergeBase(leftRef, rightRef),
		]);
		signal?.throwIfAborted();
		const counts = getSettledValue(countsResult);
		const files = getSettledValue(filesResult);
		const mergeBase = getSettledValue(mergeBaseResult) ?? undefined;

		// Commit-count semantics from the Compare side's perspective:
		//  - `aheadCount` = commits the Compare branch has that Base doesn't
		//    (`git rev-list leftRef..rightRef`, returned as `.right` from --left-right).
		//  - `behindCount` = commits Base has that Compare doesn't
		//    (`git rev-list rightRef..leftRef`, returned as `.left`).
		// The "Working Changes" pseudo-commit row injected by `getBranchComparisonSide`
		// is still visible in the Ahead-tab commit list, but doesn't inflate the badge.
		const aheadCount = counts?.right ?? 0;
		const behindCount = counts?.left ?? 0;

		// File `repoPath` follows the worktree path ONLY when IWT is actively in use —
		// not just because a worktree exists. With the toggle off (or no worktree), file
		// URIs/multi-diff requests resolve against the panel's `repoPath`. The conditional
		// is on `useWorktree` (not `rightRefWorktreePath != null`) so toggle-off state
		// doesn't accidentally route through the worktree.
		const filesRepoPath = useWorktree ? rightRefWorktreePath : repoPath;
		const allFiles: BranchComparisonFile[] = (files ?? []).map(f => ({
			repoPath: filesRepoPath,
			path: f.path,
			status: f.status,
			originalPath: f.originalPath,
			staged: false,
			stats: f.stats,
		}));

		return {
			aheadCount: aheadCount,
			behindCount: behindCount,
			allFilesCount: allFiles.length,
			allFiles: allFiles,
			rightRefWorktreePath: rightRefWorktreePath,
			mergeBase: mergeBase,
		};
	}

	private async getBranchComparisonSide(
		repoPath: string,
		leftRef: string,
		rightRef: string,
		side: 'ahead' | 'behind',
		options?: BranchComparisonOptions,
		signal?: AbortSignal,
	): Promise<BranchComparisonSide | undefined> {
		// Phase 2: that side's commits, files fetched on demand. leftRef = Base, rightRef = Compare; the
		// Ahead side carries Compare's new commits (+ the working-tree pseudo-commit when IWT is on), so its
		// worktree path is resolved only for Ahead — Behind shows Base's commits and never has WT files.
		signal?.throwIfAborted();
		const svc = this.container.git.getRepositoryService(repoPath);

		const [worktreeResult, mergeBaseResult] = await Promise.allSettled([
			side === 'ahead' && options?.includeWorkingTree === true
				? this.resolveRightRefWorktreePath(repoPath, rightRef, signal)
				: Promise.resolve(undefined),
			options?.mergeBase != null ? Promise.resolve(options.mergeBase) : svc.refs.getMergeBase(leftRef, rightRef),
		]);
		signal?.throwIfAborted();
		const rightRefWorktreePath = getSettledValue(worktreeResult);
		const mergeBase = getSettledValue(mergeBaseResult) ?? undefined;

		// Commit log uses the 2-dot range — commits reachable from one side but not the
		// other (equivalent to merge-base-anchored for divergent branches; no need to
		// resolve mergeBase first).
		const commitRange = side === 'ahead' ? `${leftRef}..${rightRef}` : `${rightRef}..${leftRef}`;
		// File diff is merge-base-anchored when available — Ahead shows `mergeBase..Compare`
		// (only what Compare contributed since divergence), Behind shows `mergeBase..Base`
		// (only what Base contributed). Falls back to the 2-dot symmetric form when there
		// is no merge base.
		const target = side === 'ahead' ? rightRef : leftRef;
		const diffRange = mergeBase != null ? `${mergeBase}..${target}` : commitRange;
		// Promise.allSettled per project convention — see the sibling
		// `getBranchComparisonSummary` for rationale.
		const limit = options?.limit ?? 100;
		const [logResult, comparisonFilesResult, workingTreeFilesResult] = await Promise.allSettled([
			svc.commits.getLog(commitRange, { limit: limit, includeFiles: false }, signal),
			svc.diff.getDiffStatus(diffRange),
			rightRefWorktreePath != null
				? this.getBranchComparisonWorkingTreeFiles(rightRefWorktreePath, true, signal)
				: Promise.resolve([]),
		]);
		signal?.throwIfAborted();
		const log = getSettledValue(logResult);
		const comparisonFiles = getSettledValue(comparisonFilesResult);
		const workingTreeFiles = getSettledValue(workingTreeFilesResult) ?? [];
		const hasMore = log?.hasMore ?? false;

		const mappedFiles: BranchComparisonFile[] = [];
		for (const f of comparisonFiles ?? []) {
			mappedFiles.push({
				repoPath: repoPath,
				path: f.path,
				status: f.status,
				originalPath: f.originalPath,
				staged: false,
				stats: f.stats,
			});
		}
		// Ahead-tab top-level shows the committed Ahead range only; WT files are
		// reachable by scoping to the WIP pseudo-commit injected below.
		const allFilesForSide = mappedFiles;

		const commits: BranchComparisonCommit[] = [];
		if (workingTreeFiles.length) {
			commits.push({
				sha: uncommitted,
				shortSha: 'Working',
				message: l10n.t('Working Changes'),
				author: '',
				date: '',
				files: workingTreeFiles,
			});
		}

		for (const [sha, commit] of log?.commits ?? []) {
			const commitStats = commit.stats;
			const entry: BranchComparisonCommit = {
				sha: sha,
				shortSha: sha.substring(0, 7),
				message: commit.message ?? '',
				author: commit.author?.name ?? '',
				authorEmail: commit.author?.email,
				date: commit.author?.date != null ? String(commit.author.date) : '',
				additions: commitStats?.additions,
				deletions: commitStats?.deletions,
			};
			this.setAvatarIfCached(entry, commit.author?.email, sha, repoPath);
			// Committer identity only when the committer differs from the author (name OR email,
			// mirroring gl-commit-author.hasDistinctCommitter).
			const committerEmail = commit.committer?.email;
			if (
				(commit.committer?.name != null && commit.committer.name !== commit.author?.name) ||
				(committerEmail != null && committerEmail.toLowerCase() !== commit.author?.email?.toLowerCase())
			) {
				entry.committerName = commit.committer?.name;
				entry.committerEmail = committerEmail;
				entry.committerDate = commit.committer?.date != null ? String(commit.committer.date) : undefined;
				this.setAvatarIfCached(entry, committerEmail, sha, repoPath, 'committerAvatarUrl');
			}
			commits.push(entry);
		}

		return { commits: commits, files: allFilesForSide, hasMore: hasMore };
	}

	private async getContributorsForBranchComparison(
		repoPath: string,
		leftRef: string,
		rightRef: string,
		scope: BranchComparisonContributorsScope,
		signal?: AbortSignal,
	): Promise<BranchComparisonContributorsResult | undefined> {
		signal?.throwIfAborted();
		const svc = this.container.git.getRepositoryService(repoPath);

		// Two-dot for ahead/behind (commits only on one side); three-dot for the
		// symmetric "all" union — matches the ranges used by `getBranchComparisonSide`.
		// Convention: leftRef = Base, rightRef = Compare.
		//  - Ahead = Base..Compare (commits Compare contributed)
		//  - Behind = Compare..Base (commits Base contributed)
		const rev =
			scope === 'ahead'
				? `${leftRef}..${rightRef}`
				: scope === 'behind'
					? `${rightRef}..${leftRef}`
					: `${leftRef}...${rightRef}`;

		const result = await svc.contributors.getContributors(rev, { stats: true }, signal);
		signal?.throwIfAborted();

		const contributors: BranchComparisonContributor[] = [];
		for (const c of result.contributors) {
			const stats = c.stats;
			const entry: BranchComparisonContributor = {
				name: c.name,
				email: c.email,
				avatarUrl: c.avatarUrl,
				commits: c.contributionCount,
				additions: stats?.additions ?? 0,
				deletions: stats?.deletions ?? 0,
				files: typeof stats?.files === 'number' ? stats.files : 0,
				current: c.current || undefined,
			};
			if (entry.avatarUrl == null) {
				this.setAvatarIfCached(entry, c.email, undefined, undefined);
			}
			contributors.push(entry);
		}

		return { contributors: contributors };
	}

	/** Lazy-init the compose virtual content provider + register it with the virtual FS service. */
	private getOrCreateComposeVirtual(): { provider: GraphComposeVirtualContentProvider; sessionId?: string } {
		if (this._composeVirtual == null) {
			const provider = new GraphComposeVirtualContentProvider(this.container);
			const registration = this.container.virtualFs.registerProvider(provider);
			this._composeVirtual = { provider: provider, registration: registration };
		}
		return this._composeVirtual;
	}

	/**
	 * Derive the graph's `ProposedCommit[]` (library order) from a compose plan snapshot: builds the
	 * combined diffs, (re)starts the virtual content session, and stamps each commit's `virtualRef`.
	 * Shared by the initial compose derive and post-mutation re-derives (e.g. a file move). Callers
	 * reverse the result for display order.
	 */
	private deriveComposeCommits(
		repoPath: string,
		planResult: Parameters<typeof libraryPlanToProposedCommits>[0] & { rewriteFromSha: string },
	): ProposedCommit[] {
		const { commits, commitHunksByIndex } = libraryPlanToProposedCommits(planResult, repoPath);

		if (commits.length > 0) {
			const { provider } = this.getOrCreateComposeVirtual();
			const sessionId = provider.startSession(
				{
					repoPath: repoPath,
					baseSha: planResult.rewriteFromSha,
					baseLabel: shortenRevision(planResult.rewriteFromSha),
					commits: commits.map((commit, i) => ({
						id: commit.id,
						message: commit.message,
						hunks: commitHunksByIndex[i] ?? [],
					})),
				},
				this._composeVirtual!.sessionId,
			);
			this._composeVirtual!.sessionId = sessionId;

			for (const commit of commits) {
				commit.virtualRef = {
					namespace: GraphComposeVirtualNamespace,
					sessionId: sessionId,
					commitId: commit.id,
				};
			}
		}

		return commits;
	}

	private async getOrCreateComposeToolsForGraph(): Promise<GraphComposeIntegration | undefined> {
		if (this._composeToolsForGraph == null) {
			// Lazily import the node-only compose-tools library on demand, keeping it (and its eager zod
			// schema/JIT setup that trips VS Code's `navigator` deprecation warning) off the graph init path.
			const { createGraphComposeIntegration } = await import(
				/* webpackChunkName: "core-tools" */ '@env/coretools/composer.js'
			);
			this._composeToolsForGraph ??= createGraphComposeIntegration(this.container);
		}
		return this._composeToolsForGraph;
	}

	/** Lazy-init the resolve virtual content provider + register it with the virtual FS service. */
	private getOrCreateResolveVirtual(): { provider: GraphResolveVirtualContentProvider; sessionId?: string } {
		if (this._resolveVirtual == null) {
			const provider = new GraphResolveVirtualContentProvider();
			const registration = this.container.virtualFs.registerProvider(provider);
			this._resolveVirtual = { provider: provider, registration: registration };
		}
		return this._resolveVirtual;
	}

	/** Lazy-init the auto-rebase summary's virtual content provider (namespace `auto-rebase`). */
	private getOrCreateAutoRebaseVirtual(runId?: string): { provider: GraphResolveVirtualContentProvider } {
		if (this._autoRebaseVirtual == null) {
			const provider = new GraphResolveVirtualContentProvider(AutoRebaseVirtualNamespace);
			const registration = this.container.virtualFs.registerProvider(provider);
			this._autoRebaseVirtual = { provider: provider, registration: registration, runId: runId };
		} else if (runId != null && this._autoRebaseVirtual.runId !== runId) {
			// A different run's summary — release the previous run's step sessions (each retains every
			// previewable file's full before/after contents) instead of leaking them for the webview's
			// lifetime. Re-fetching the same run reuses its sessions (deterministic ids).
			this._autoRebaseVirtual.provider.endAllSessions();
			this._autoRebaseVirtual.runId = runId;
		}
		return this._autoRebaseVirtual;
	}

	/** Releases the auto-rebase summary's per-step virtual sessions when its sheet closes — keeping
	 *  alive only sessions whose diff is still open in an editor tab (ending those would break the
	 *  tab; see {@link getOpenVirtualSessionIds}). No-op if the summary was never fetched. */
	private releaseAutoRebaseSummarySessions(): void {
		if (this._autoRebaseVirtual == null) return;

		const openSessionIds = getOpenVirtualSessionIds(AutoRebaseVirtualNamespace);
		this._autoRebaseVirtual.provider.endSessionsExcept(openSessionIds);
	}

	/**
	 * Backs `onAutoRebaseProgress` with the auto-rebase service's change event.
	 *
	 * Seeds each subscriber from the live session on subscribe: the run opens the Resolve panel itself, so
	 * the webview usually starts subscribing while the run is already underway — and a graph closed and
	 * reopened mid-run would otherwise sit blank until the next tick (which, during a long `git rebase`
	 * call, can be a while).
	 */
	private subscribeToAutoRebaseProgress(
		buffer: EventVisibilityBuffer | undefined,
		tracker: SubscriptionTracker | undefined,
	): RpcEventSubscription<AutoRebaseRunUpdate | undefined> {
		return createRpcEventSubscription<AutoRebaseRunUpdate | undefined>(
			buffer,
			'autoRebaseProgress',
			'save-last',
			handler => {
				const repoPath = this.session?.repoPath;
				if (repoPath != null) {
					const session = this.container.autoRebase.getSession(repoPath);
					if (session != null) {
						handler(toAutoRebaseRunUpdate(repoPath, session));
					}
				}

				// Scoped to the graph's repo: sessions are tracked per repo and can run concurrently, but the
				// webview holds a single run slot — so another repo's tick (including the `undefined` its run
				// clears with) would blank a live run here until the next tick from this one.
				return this.container.autoRebase.onDidChange(e => {
					if (e.repoPath !== this.session?.repoPath) return;

					handler(toAutoRebaseRunUpdate(e.repoPath, e.session));
				});
			},
			undefined,
			tracker,
		);
	}

	private async getOrCreateConflictToolsForGraph(): Promise<ConflictToolsIntegration | undefined> {
		if (this._conflictToolsForGraph == null) {
			// Lazily import the node-only conflict-tools integration on demand (browser resolves to a
			// stub returning `undefined`, so callers gate the feature off in VS Code Web).
			const { createConflictToolsIntegration } = await import(
				/* webpackChunkName: "core-tools" */ '@env/coretools/conflict.js'
			);
			this._conflictToolsForGraph ??= createConflictToolsIntegration(this.container);
		}
		return this._conflictToolsForGraph;
	}

	/** Gets the compose session's AI conversation ID, minting one for a new session. */
	private getOrCreateComposeConversationId(sessionKey: ComposeSessionKey): string {
		let conversationId = this._composeConversationIds.get(sessionKey);
		if (conversationId == null) {
			conversationId = uuid();
			this._composeConversationIds.set(sessionKey, conversationId);
		}
		return conversationId;
	}

	/**
	 * Ends a compose session's conversation — sends its accumulated usage as ONE report (the reason for
	 * accumulating it in the first place) and drops the ID so the next compose mints a fresh one. No-op
	 * when there's no conversation, so it's safe on every terminal path (apply, abandon, dispose).
	 */
	private endComposeConversation(sessionKey: ComposeSessionKey): void {
		const conversationId = this._composeConversationIds.get(sessionKey);
		if (conversationId == null) return;

		this._composeConversationIds.delete(sessionKey);
		void this.container.ai.flushBYOKUsage(conversationId);
	}

	/** Gets the repo's resolve-session AI conversation ID, minting one for a new session. */
	private getOrCreateResolveConversationId(repoPath: string): string {
		let conversationId = this._resolveConversationIds.get(repoPath);
		if (conversationId == null) {
			conversationId = uuid();
			this._resolveConversationIds.set(repoPath, conversationId);
		}
		return conversationId;
	}

	/**
	 * Ends a resolve conversation's BYOK reporting — unless an automatic rebase run owns it. The panel
	 * adopts the run's conversation when automation escalates (so retries/Refine stay in one billed
	 * session), and the run flushes it itself on every terminal path; since each report is charged the
	 * backend's flat per-feature fee, reporting here too would bill one run twice (once at the panel's
	 * Apply, again when the resumed run finishes). Skipping loses nothing: a live run flushes when it
	 * ends, and `AIProviderService.dispose` flushes whatever is still pending. Clears the ownership
	 * mark as it goes — a re-escalation re-adopts the same conversation and marks it again.
	 */
	private endResolveConversation(conversationId: string): void {
		if (this._autoRebaseOwnedConversations.delete(conversationId)) return;

		void this.container.ai.flushBYOKUsage(conversationId);
	}

	/** Drops the cached resolve session for a repo and ends its virtual session (no disk writes). */
	private discardResolveSession(repoPath: string): void {
		// The conversation outlives the session entry (it exists from before the first AI call), so
		// end it before the `session == null` return — a run cancelled before any session entry was
		// created still needs its BYOK usage flushed (one aggregated report = one feature fee).
		const conversationId = this._resolveConversationIds.get(repoPath);
		if (conversationId != null) {
			this._resolveConversationIds.delete(repoPath);
			this.endResolveConversation(conversationId);
		}

		const session = this._activeResolveSessions.get(repoPath);
		if (session == null) return;

		this._activeResolveSessions.delete(repoPath);
		this._resolveVirtual?.provider.endSession(session.sessionId);
	}

	/**
	 * Seeds the repo's resolve session — starts the virtual diff session and caches the full
	 * resolutions (with `content`) for a later `applyResolutions` — and returns the per-file
	 * summaries the panel renders. Shared by the resolve run and the automatic rebase's
	 * escalation handoff.
	 */
	private seedResolveSession(
		repoPath: string,
		resolutions: ConflictToolsResolution[],
		conflictedContents: Map<string, string>,
		consultations?: Map<string, ConsultedTool[]>,
	): ResolvedFileSummary[] {
		const previewable = resolutions.filter(r => r.strategy !== 'skipped');
		const { provider } = this.getOrCreateResolveVirtual();
		const sessionId = provider.startSession(
			{
				repoPath: repoPath,
				files: previewable
					.filter(r => conflictedContents.has(r.filePath))
					.map(r => ({
						path: r.filePath,
						conflictedContent: conflictedContents.get(r.filePath)!,
						resolvedContent: r.content,
					})),
			},
			this._resolveVirtual!.sessionId,
		);
		this._resolveVirtual!.sessionId = sessionId;

		this._activeResolveSessions.set(repoPath, { resolutions: resolutions, sessionId: sessionId });

		return resolutions.map(r => ({
			filePath: r.filePath,
			strategy: r.strategy,
			reasoning: getResolutionReasoning(r.description, r.descriptionKind),
			confidence: r.confidence,
			note: r.note,
			consulted: consultations != null ? getConsultations(consultations, r.filePath) : undefined,
			virtualRef:
				r.strategy !== 'skipped' && conflictedContents.has(r.filePath)
					? {
							namespace: GraphResolveVirtualNamespace,
							sessionId: sessionId,
							commitId: ResolveVirtualSide.resolved,
						}
					: undefined,
		}));
	}

	/** {@link classifyResolveRunErrors}, reading the subscription only when the run ran out of AI quota —
	 *  that's the one case whose call to action depends on whether this user may buy more credits. */
	private async classifyResolveErrors(
		resolutions: readonly ConflictToolsResolution[],
		errors: readonly { filePath: string; error: Error }[],
	): Promise<ResolveRunErrors> {
		const canPurchaseCredits = isAIQuotaExceededError(findAIUnavailableError(errors))
			? canPurchaseAiCredits(await this.container.subscription.getSubscription())
			: false;
		return classifyResolveRunErrors(resolutions, errors, canPurchaseCredits);
	}

	/**
	 * Enriches files the resolver couldn't handle with conflict-type info so the panel can label
	 * them and offer the right manual take-side fallback. One cheap `ls-files --unmerged` (+ diff
	 * for rename detection); only runs when there are files to enrich. Best-effort: an enrichment
	 * failure must not throw away the AI resolutions already computed — fall back to unlabeled rows.
	 */
	private async enrichUnresolvedFiles(
		repoPath: string,
		errors: readonly { filePath: string; message?: string }[],
		skipped: readonly { filePath: string; reason: string }[],
	): Promise<{ errors: ResolveFileError[]; skipped: ResolveSkippedFile[] }> {
		const needInfos = errors.length > 0 || skipped.length > 0;
		const infos = needInfos
			? await getConflictFileInfos(this.container.git.getRepositoryService(repoPath)).catch(() => undefined)
			: undefined;
		const fallbackInfo = (filePath: string): ConflictFallbackInfo => {
			const info = infos?.get(filePath);
			if (info == null) return {};
			return {
				conflictStatus: info.conflictStatus,
				kind: info.kind,
				canStageCurrent: info.canStageCurrent,
				canStageIncoming: info.canStageIncoming,
				renameOf: info.renameOf,
			};
		};

		return {
			errors: errors.map(entry => ({
				filePath: entry.filePath,
				...(entry.message != null ? { message: entry.message } : {}),
				...fallbackInfo(entry.filePath),
			})),
			skipped: skipped.map(s => {
				const info = fallbackInfo(s.filePath);
				// A skipped file that would otherwise classify as plain text is binary/unsupported by
				// inference (it was skipped precisely because no markers were parseable).
				const kind = info.kind == null || info.kind === 'text' ? 'binary' : info.kind;
				return {
					filePath: s.filePath,
					message: getConflictKindLabel(kind, info.renameOf).reason,
					...info,
					kind: kind,
				};
			}),
		};
	}

	private async onTimelineChoosePath(params: ChoosePathParams): Promise<DidChoosePathParams> {
		const { repoUri: repoPath, ref, title, initialPath } = params;
		const repo = this.container.git.getRepository(repoPath);
		if (repo == null) return { picked: undefined };

		const picked = await showRevisionFilesPicker(this.container, createReference(ref?.ref ?? 'HEAD', repo.path), {
			allowFolders: true,
			initialPath: initialPath,
			title: title,
		});

		return {
			picked:
				picked != null
					? { type: picked.type, relativePath: this.container.git.getRelativePath(picked.uri, repo.uri) }
					: undefined,
		};
	}

	private getReviewTypeForScope(scope: ScopeSelection): 'wip' | 'compare' | 'commit' {
		switch (scope.type) {
			case 'wip':
				return 'wip';
			case 'compare':
				return 'compare';
			default:
				return 'commit';
		}
	}

	private setAvatarIfCached(
		entry: { avatarUrl?: string; committerAvatarUrl?: string },
		email: string | undefined,
		ref: string | undefined,
		repoPath: string | undefined,
		field: 'avatarUrl' | 'committerAvatarUrl' = 'avatarUrl',
	): void {
		if (!email) return;

		const avatar =
			ref != null && repoPath != null
				? getAvatarUri(email, { ref: ref, repoPath: repoPath }, { size: 16 })
				: getAvatarUri(email, undefined, { size: 16 });
		if (!(avatar instanceof Promise)) {
			entry[field] = avatar.toString();
		} else {
			void avatar.catch(() => undefined);
		}
	}

	private async getBranchComparisonWorkingTreeFiles(
		worktreePath: string,
		includeWorkingTree: boolean,
		signal?: AbortSignal,
	): Promise<BranchComparisonFile[]> {
		if (!includeWorkingTree) return [];

		const svc = this.container.git.getRepositoryService(worktreePath);
		const status = await svc.status.getStatus(undefined, signal);
		signal?.throwIfAborted();

		const files: BranchComparisonFile[] = [];
		const seen = new Set<string>();
		for (const f of status?.files ?? []) {
			if (!seen.has(f.path)) {
				seen.add(f.path);
				files.push({
					repoPath: worktreePath,
					path: f.path,
					status: f.status,
					originalPath: f.originalPath,
					staged: f.staged,
				});
			}
		}

		return files;
	}

	/** Returns the worktree path currently checked out at `rightRef` (the Compare side), or
	 *  `undefined` when rightRef isn't checked out anywhere, when the worktree's HEAD has drifted
	 *  away from rightRef (e.g. external `git checkout` in that worktree), or when the branch
	 *  lookup fails. The left ref's (Base) worktree is intentionally not resolved — IWT only reads
	 *  the Compare side's working tree, so exposing the Base side's would invite asymmetric
	 *  comparisons we don't support. */
	private async resolveRightRefWorktreePath(
		repoPath: string,
		rightRef: string,
		signal?: AbortSignal,
	): Promise<string | undefined> {
		try {
			const svc = this.container.git.getRepositoryService(repoPath);
			const branch = await svc.branches.getBranch(rightRef);
			signal?.throwIfAborted();
			if (branch == null) return undefined;

			const worktree = branch.worktree;
			if (worktree == null || worktree === false) return undefined;

			// Validate the worktree's HEAD still matches rightRef — guards against drift from an
			// external `git checkout` in that worktree that we haven't observed yet.
			const candidatePath = worktree.path;
			const wtBranch = await this.container.git.getRepositoryService(candidatePath).branches.getBranch();
			signal?.throwIfAborted();
			if (wtBranch == null || (wtBranch.name !== rightRef && wtBranch.ref !== rightRef)) {
				console.warn(
					`[graph] resolveRightRefWorktreePath: worktree at ${candidatePath} no longer at ${rightRef}; falling back to no-worktree mode`,
				);
				return undefined;
			}
			return candidatePath;
		} catch (ex) {
			// Re-throw cancellation so the caller's `signal?.throwIfAborted()` after the await
			// propagates correctly; without this, an in-flight ref change that aborts mid-resolve
			// would be treated as a generic failure and the rest of the summary fetch would
			// continue with `undefined` instead of bailing out. Check `ex` itself (rather than
			// just `signal?.aborted`) so an unrelated git error that happens to coincide with
			// an abort isn't silently re-thrown as a cancellation — that masks real failures
			// behind the resource layer's cancel-swallowing guard.
			if (ex instanceof DOMException && ex.name === 'AbortError') throw ex;

			console.warn(`[graph] resolveRightRefWorktreePath failed for ${rightRef}: ${String(ex)}`);
			return undefined;
		}
	}

	/** The user's excluded paths in the one shape everything downstream compares against: normalized,
	 *  so the `nested-repo/` git reports and the `nested-repo` a diff names are one entry (#5603), and
	 *  deduped as a result. `undefined` when nothing is excluded. */
	private getNormalizedExclusions(excludedFiles: readonly string[] | undefined): Set<string> | undefined {
		if (!excludedFiles?.length) return undefined;

		return new Set(excludedFiles.map(normalizePath));
	}

	private getDiffCacheKey(repoPath: string, scope: ScopeSelection, excludedFiles?: readonly string[]): string {
		// Keyed on the normalized set so it matches what the filters compare — two spellings of one
		// logical exclusion would otherwise each take a slot in an LRU sized for a couple of
		// `excludedFiles` variants, holding byte-identical filtered diffs.
		const excluded = this.getNormalizedExclusions(excludedFiles);
		return JSON.stringify({
			repoPath: repoPath,
			scope: scope,
			excludedFiles: excluded != null ? [...excluded].sort() : undefined,
		});
	}

	/** Drops AI-ignored files and the user's excluded paths from an assembled diff — the backstop for
	 *  content that can't be kept out of the collection in the first place: tracked working-tree files,
	 *  and commit/compare diffs. `getDiffForScope` handles untracked files earlier, before they're staged
	 *  and read. The rules are applied here as well as through `excluded` because the webview only knows
	 *  each file's new name, and a rename out of an ignored path still carries that file's lines (the diffs
	 *  are read with `renames: 'copies'` so such a rename names its old path). */
	private async filterExcludedFromDiff(
		repoPath: string,
		diff: string,
		excluded: Set<string> | undefined,
		signal?: AbortSignal,
	): Promise<string> {
		const { filterDiffChunks } = await loadChunk(
			() => import(/* webpackChunkName: "ai" */ '@gitlens/git/parsers/diffParser.js'),
		);
		const { loadRepoAIIgnore } = await loadChunk(
			() => import(/* webpackChunkName: "ai" */ '../../../plus/ai/aiIgnore.js'),
		);
		const aiIgnore = await loadRepoAIIgnore(this.container, repoPath);
		signal?.throwIfAborted();

		return filterDiffChunks(diff, p => aiIgnore.isIgnored(p) || excluded?.has(normalizePath(p)) === true).diff;
	}

	/** Records a completed review exchange for follow-up (refine) replay — appending to the
	 *  conversation on a follow-up, starting a new one otherwise. */
	private recordReviewExchange(
		cacheKey: string,
		instructions: string | undefined,
		result: AIReviewResult,
		followUp: boolean,
	): void {
		const exchanges = (followUp ? this._reviewHistoryCache.get(cacheKey) : undefined) ?? [];
		exchanges.push({ instructions: instructions || undefined, result: result });
		this._reviewHistoryCache.set(cacheKey, exchanges);
	}

	/** @param excluded Normalized exclusion set (see `getNormalizedExclusions`). Consulted while
	 *  *collecting* the diff so excluded untracked content is never staged or read — the assembled diff
	 *  is still exclusion-filtered by the caller for everything a collection-time filter can't cover. */
	private async getDiffForScope(
		repoPath: string,
		scope: ScopeSelection,
		excluded: Set<string> | undefined,
		signal?: AbortSignal,
	): Promise<{ diff: string; message: string; context: string } | undefined> {
		const svc = this.container.git.getRepositoryService(repoPath);

		if (scope.type === 'commit') {
			const diffResult = await svc.diff?.getDiff?.(scope.sha, undefined, { renames: 'copies' });
			signal?.throwIfAborted();
			if (!diffResult?.contents) return undefined;

			const commit = await svc.commits.getCommit(scope.sha);
			signal?.throwIfAborted();

			const context = await this.buildChangesContext(
				repoPath,
				{
					commits: [{ sha: scope.sha, message: commit?.message ?? '' }],
					changeKind: 'commit',
				},
				signal,
			);

			return {
				diff: annotateDiffWithNewLineNumbers(diffResult.contents),
				message: commit?.message ?? '',
				context: context,
			};
		}

		if (scope.type === 'compare') {
			if (scope.includeShas?.length) {
				const parts: string[] = [];
				const messages: string[] = [];
				const commits: ChangesContextCommit[] = [];
				// Per-sha getDiff+getCommit are independent; parallelize the pair and across shas. allSettled
				// preserves input order; the outer throwIfAborted re-propagates a mid-flight abort.
				const shaResults = await Promise.allSettled(
					scope.includeShas.map(async sha => {
						const [diffResult, commitResult] = await Promise.allSettled([
							svc.diff?.getDiff?.(sha, undefined, { renames: 'copies' }),
							svc.commits.getCommit(sha),
						]);
						signal?.throwIfAborted();
						return { sha: sha, diff: getSettledValue(diffResult), commit: getSettledValue(commitResult) };
					}),
				);
				signal?.throwIfAborted();
				for (const result of shaResults) {
					const value = getSettledValue(result);
					if (value == null) continue;

					if (value.diff?.contents) {
						parts.push(value.diff.contents);
					}
					if (value.commit) {
						messages.push(
							l10n.t('{0}: {1}', shortenRevision(value.commit.sha), value.commit.message ?? ''),
						);
						commits.push({ sha: value.sha, message: value.commit.message ?? '' });
					}
				}
				if (!parts.length) return undefined;

				const context = await this.buildChangesContext(
					repoPath,
					{ commits: commits, changeKind: 'commit-range' },
					signal,
				);

				return {
					diff: annotateDiffWithNewLineNumbers(parts.join('\n')),
					message: l10n.t(
						'Selected commits between {0} and {1}:\n\n{2}',
						shortenRevision(scope.fromSha),
						shortenRevision(scope.toSha),
						messages.join('\n'),
					),
					context: context,
				};
			}

			const data = await prepareCompareDataForAIRequest(svc, scope.toSha, scope.fromSha);
			signal?.throwIfAborted();
			if (!data) return undefined;

			const log = await svc.commits.getLog?.(`${scope.fromSha}..${scope.toSha}`);
			signal?.throwIfAborted();
			const commits: ChangesContextCommit[] = [];
			if (log?.commits) {
				for (const c of log.commits.values()) {
					commits.push({ sha: c.sha, message: c.message ?? c.summary ?? '' });
				}
			}

			const context = await this.buildChangesContext(
				repoPath,
				{ commits: commits, changeKind: 'commit-range' },
				signal,
			);

			return {
				diff: annotateDiffWithNewLineNumbers(data.diff),
				message: l10n.t(
					'Changes between {0} and {1}:\n\n{2}',
					shortenRevision(scope.fromSha),
					shortenRevision(scope.toSha),
					data.logMessages,
				),
				context: context,
			};
		}

		// WIP scope — gather parts based on selection
		const parts: string[] = [];
		const labels: string[] = [];

		if (scope.includeUnstaged) {
			// Untracked files never appear in `git diff` (working-vs-index); intent-to-add stages them so the
			// unstaged diff includes their contents. That staging goes into a scratch index copy and the diff is
			// taken against that, so the real index is never written — which is what let the teardown undo a
			// `git add` the user made mid-review (#5604), and what made the review's own churn register as a
			// working-tree change, marking a just-finished review stale (#5605).
			let index: DisposableTemporaryGitIndex | undefined;
			try {
				// No staging provider (e.g. virtual repos) means there's nothing to stage into.
				if (svc.staging != null) {
					let untrackedPaths: string[] | undefined;
					try {
						untrackedPaths = (await svc.status.getUntrackedFiles(undefined, signal)).map(f => f.path);
						// Drop excluded paths before staging rather than after diffing: the contents of a file
						// the user explicitly excluded should never be read into memory at all — that's what
						// the control means — and staging + diffing content guaranteed to be filtered out is
						// wasted work scaling with the size of what was excluded. It also keeps `git add -N`
						// off an excluded untracked nested repository, whose `adding embedded git repository`
						// warning would otherwise be logged on every review.
						if (excluded?.size) {
							untrackedPaths = untrackedPaths.filter(p => !excluded.has(normalizePath(p)));
						}
					} catch (ex) {
						// Best-effort: fall back to the plain unstaged diff rather than sinking the whole review.
						Logger.error(ex, `Failed to enumerate untracked files for review`);
					}
					if (untrackedPaths?.length) {
						signal?.throwIfAborted();
						try {
							index = await svc.staging.createTemporaryIndex('current');
						} catch (ex) {
							Logger.error(ex, `Failed to create a scratch index for review`);
						}
						// Without a scratch index, skip staging entirely — never fall back to the real index.
						if (index != null) {
							try {
								await svc.staging.stageFiles(untrackedPaths, { index: index, intentToAdd: true });
							} catch (ex) {
								Logger.error(
									ex,
									`Failed to stage (${untrackedPaths.length}) untracked files for review`,
								);
								// `stageFiles` batches, so a mid-way failure leaves the scratch index holding an
								// arbitrary subset — a review silently covering some untracked files and not
								// others, with nothing in the output saying which. Drop it and degrade uniformly
								// to the plain unstaged diff instead. Cleared before the (best-effort) teardown so
								// which index we diff against never depends on cleanup succeeding.
								const partial = index;
								index = undefined;
								await disposeScratchIndex(partial);
							}
						}
					}
				}
				// Honor cancellation before the (potentially expensive) diff.
				signal?.throwIfAborted();

				const d = await svc.diff?.getDiff?.(
					uncommitted,
					undefined,
					index != null ? { index: index, renames: 'copies' } : { renames: 'copies' },
				);
				signal?.throwIfAborted();
				if (d?.contents) {
					parts.push(d.contents);
				}
				labels.push(l10n.t('unstaged'));
			} finally {
				await disposeScratchIndex(index);
			}
		}
		if (scope.includeStaged) {
			const d = await svc.diff?.getDiff?.(uncommittedStaged, undefined, { renames: 'copies' });
			signal?.throwIfAborted();
			if (d?.contents) {
				parts.push(d.contents);
			}
			labels.push(l10n.t('staged'));
		}
		const commitMessages: string[] = [];
		// Per-sha getDiff+getCommit are independent; parallelize the pair and across shas. allSettled
		// preserves input order; the outer throwIfAborted re-propagates a mid-flight abort.
		const shaResults = await Promise.allSettled(
			scope.includeShas.map(async sha => {
				const [diffResult, commitResult] = await Promise.allSettled([
					svc.diff?.getDiff?.(sha, undefined, { renames: 'copies' }),
					svc.commits.getCommit(sha),
				]);
				signal?.throwIfAborted();
				return { diff: getSettledValue(diffResult), commit: getSettledValue(commitResult) };
			}),
		);
		signal?.throwIfAborted();
		for (const result of shaResults) {
			const value = getSettledValue(result);
			if (value == null) continue;

			if (value.diff?.contents) {
				parts.push(value.diff.contents);
			}
			if (value.commit) {
				commitMessages.push(l10n.t('{0}: {1}', shortenRevision(value.commit.sha), value.commit.message ?? ''));
			}
		}

		if (!parts.length) return undefined;

		const workingChanges = labels.length
			? l10n.t('Working changes ({0})', labels.join(' + '))
			: l10n.t('Working changes');
		const message =
			scope.includeShas.length === 0
				? workingChanges
				: commitMessages.length === 0
					? formatPlural(l10n.t('{1, plural, one{{0} + {1} commit} other{{0} + {1} commits}}'), [
							workingChanges,
							scope.includeShas.length,
						])
					: formatPlural(
							l10n.t('{1, plural, one{{0} + {1} commit:\n\n{2}} other{{0} + {1} commits:\n\n{2}}}'),
							[workingChanges, scope.includeShas.length, commitMessages.join('\n')],
						);

		const wipBranch = await svc.branches.getBranch();
		signal?.throwIfAborted();
		const context = await this.buildChangesContext(
			repoPath,
			{ branch: wipBranch ?? undefined, changeKind: 'wip' },
			signal,
		);

		return {
			diff: annotateDiffWithNewLineNumbers(parts.join('\n')),
			message: message,
			context: context,
		};
	}

	private async buildChangesContext(
		repoPath: string,
		input: ChangesContextInput,
		signal?: AbortSignal,
	): Promise<string> {
		try {
			const payload = await gatherContextForChanges(this.container, repoPath, input, signal);
			return formatChangesContextForPrompt(payload);
		} catch {
			return '';
		}
	}
}

/** How much of a snapshot to sniff for binary-ness — mirrors VS Code's own text-file heuristic,
 *  which only inspects the head of the buffer before refusing to open it as text. */
const binarySniffLength = 512;

/** Best-effort teardown of a review's scratch index. `dispose` is typed `() => Promise<void>` with no
 *  promise not to reject — today's implementation swallows its own `fs.rm` errors, but relying on that
 *  couples this path to a detail of one provider. A rejection from the `finally` would replace the
 *  in-flight exception, turning a cancelled review into an unrelated filesystem error. */
async function disposeScratchIndex(index: DisposableTemporaryGitIndex | undefined): Promise<void> {
	try {
		await index?.dispose();
	} catch (ex) {
		Logger.error(ex, `Failed to dispose the scratch index for review`);
	}
}

/** Whether a recorded before/after snapshot can be shown in a text diff. Snapshots are decoded from
 *  the working tree with no binary check (any bytes decode to *some* string), so a binary conflict
 *  records mojibake on both sides — the editor then refuses to open it and both diff panes render
 *  its "file is binary" placeholder. NUL and U+FFFD (replacement chars from a failed decode) are the
 *  signals that the content was never text. */
function isPreviewableText(content: string | undefined): boolean {
	if (content == null) return false;

	const end = Math.min(content.length, binarySniffLength);
	for (let i = 0; i < end; i++) {
		const code = content.charCodeAt(i);
		if (code === 0 || code === 0xfffd) return false;
	}
	return true;
}

/** Derives the AI conflict resolver's ours/theirs/base refs from a paused operation's status.
 *  Returns `undefined` when no operation is active — conflicts can exist without one (stash
 *  pop/apply, `pull --rebase --autostash` re-apply, `merge --quit`), and there is no reliable
 *  ref to name for `theirs` (e.g. `stash@{0}` may be the wrong stash). Guessing would feed the
 *  resolver a misleading three-way diff; without refs, conflict-tools skips that diff and
 *  resolves from the conflict markers, which is the safe degradation. */
/**
 * Combines the standing `ai.resolveConflicts.customInstructions` setting with the guidance typed for
 * this run (the panel's Refine box, or a row's retry feedback) into one `userGuidance` block.
 *
 * Both are guidance for the same prompt, so neither should silently replace the other: the setting is
 * a standing preference ("prefer the incoming side for lockfiles"), the typed text is a correction for
 * the run in front of you. The typed text goes last and is labelled as taking priority, matching how
 * `generateCommits` layers its setting under its per-session instructions.
 */
function combineResolveGuidance(instructions: string | undefined): string | undefined {
	const setting = configuration.get('ai.resolveConflicts.customInstructions')?.trim();
	const typed = instructions?.trim();

	if (!setting) return typed || undefined;
	if (!typed) return setting;

	return `${setting}\n\nAnd here is additional guidance for this run (it takes highest priority): ${typed}`;
}

/** Sums the resolver's step and tool-call counts over a run for the panel's completion telemetry —
 *  the same accounting `autoRebase/step/resolved` reports, so the two paths can be compared. Stays
 *  `undefined` when no resolution reported a count, matching that path's `sumOf`: a provider that
 *  reports no metrics has to stay distinguishable from one that did the work in zero steps, or the
 *  comparison reads "no data" as "free". */
function sumResolutionEffort(resolutions: readonly ConflictToolsResolution[]): {
	steps: number | undefined;
	toolCalls: number | undefined;
} {
	let steps: number | undefined;
	let toolCalls: number | undefined;
	for (const r of resolutions) {
		if (r.metrics?.stepCount != null) {
			steps = (steps ?? 0) + r.metrics.stepCount;
		}
		if (r.metrics?.toolCallCount != null) {
			toolCalls = (toolCalls ?? 0) + r.metrics.toolCallCount;
		}
	}
	return { steps: steps, toolCalls: toolCalls };
}

/** Logs each resolution's AI token usage (when the provider reported it) plus a run total to the
 *  debug logs — usage is diagnostic detail, so it stays out of the resolve results UI. */
function logResolutionUsage(resolutions: readonly ConflictToolsResolution[], scope: string): void {
	let input = 0;
	let output = 0;
	for (const r of resolutions) {
		const m = r.metrics;
		if (m == null) continue;

		input += m.inputTokens;
		output += m.outputTokens;
		Logger.debug(
			`resolved ${r.filePath}: tokens=${m.inputTokens} in / ${m.outputTokens} out${
				m.stepCount != null ? `, steps=${m.stepCount}` : ''
			}${m.toolCallCount != null ? `, toolCalls=${m.toolCallCount}` : ''}${
				m.durationMs != null ? `, duration=${m.durationMs}ms` : ''
			}`,
			scope,
		);
	}
	if (resolutions.length > 1 && (input > 0 || output > 0)) {
		Logger.debug(`run total: tokens=${input} in / ${output} out`, scope);
	}
}

type OpenedReviewDiff = { anchor: string; path: string; lhs: string; rhs: string };

function getDiffTabKey(input: TabInputTextDiff): string {
	return `${input.original.toString()}|${input.modified.toString()}`;
}
