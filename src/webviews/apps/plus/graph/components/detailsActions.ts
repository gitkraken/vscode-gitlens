/**
 * Actions for the Graph Details panel.
 *
 * Actions are methods that:
 * 1. Update local state (via signals from DetailsState)
 * 2. Make RPC calls to the backend (via resolved services)
 *
 * Follows the same resolve-once pattern as CommitDetailsActions:
 * resolved sub-services + state + resources are injected via constructor.
 *
 * Patterns used:
 * - Resources: commit, wip, compare, branchCompare, review, compose resources
 *   handle fetch/cancel/staleness (replaces manual AbortController management)
 * - enrichmentGuard: prevents stale enrichment callbacks from writing data
 *   for a commit/WIP that has since been replaced by a newer fetch
 */
import type { Remote } from '@eamodio/supertalk';
import * as l10n from '@vscode/l10n';
import type { AIReviewFinding } from '@gitlens/ai/models/results.js';
import type { GitFileChangeShape } from '@gitlens/git/models/fileChange.js';
import type { GitFileConflictStatus } from '@gitlens/git/models/fileStatus.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type { PullRequestShape } from '@gitlens/git/models/pullRequest.js';
import type { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import type { GitCommitReachability } from '@gitlens/git/providers/commits.js';
import { appendCoauthorsToMessage } from '@gitlens/git/utils/contributor.utils.js';
import { isConflictStatus } from '@gitlens/git/utils/fileStatus.utils.js';
import { areEqual } from '@gitlens/utils/array.js';
import { getRemoteNameFromBranchName } from '@gitlens/utils/gitRefs.js';
import { Logger } from '@gitlens/utils/logger.js';
import { LruMap } from '@gitlens/utils/lruMap.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type {
	PastAgentSessionDetail,
	PastAgentSessionsResult,
} from '../../../../../agents/models/agentSessionState.js';
import type { Autolink } from '../../../../../autolinks/models/autolinks.js';
import type { ViewFilesLayout } from '../../../../../config.js';
import type {
	GraphDetailsFileAction,
	GraphVirtualFileFailureReason,
	GraphVirtualFileMode,
	GraphWipStagingDiscardScope,
	GraphWipStagingOperation,
	GraphWipStagingScope,
	TelemetryEvents,
} from '../../../../../constants.telemetry.js';
import { getVirtualFsErrorReason } from '../../../../../virtual/virtualFsError.js';
import { defaultViewFilesConfig } from '../../../../commitDetails/protocol.js';
import type { CommitDetails, CommitSignatureShape, CompareDiff, Wip } from '../../../../plus/graph/detailsProtocol.js';
import type {
	AutoRebaseSummaryResult,
	BranchCommitEntry,
	BranchComparisonContributorsScope,
	BranchComparisonFile,
	BranchComparisonOptions,
	BranchComparisonSide,
	BranchComparisonSummary,
	ComposeResult,
	ComposeSessionKey,
	ConflictSide,
	DeepReviewArgs,
	DeepReviewStartResult,
	DeepReviewState,
	GraphServices,
	OrientInRepoArgs,
	ReresolveFileResult,
	ResolveResult,
	ReviewFilesArgs,
	ReviewOpenFileArgs,
	ReviewOrientResult,
	ReviewReadingAction,
	ReviewReadingState,
	ReviewResult,
	ReviewThreadActionsState,
	ReviewThreadsArgs,
	RewrittenHistory,
	ScopeFile,
	ScopeSelection,
	StackRebasePushableBranch,
	TakeConflictSideResult,
	UndoAutoRebaseResult,
} from '../../../../plus/graph/graphService.js';
import { isWipSelectionSha } from '../../../../plus/graph/protocol.js';
import type { BranchMergeTargetStatus } from '../../../../rpc/services/branches.js';
import type { ConflictDetails } from '../../../../rpc/services/types.js';
import type { OverviewBranchIssue, OverviewBranchPullRequest } from '../../../../shared/overviewBranches.js';
import type { FileChangeListItemDetail } from '../../../commitDetails/components/gl-details-base.js';
import {
	applyAvatars,
	applyReachableFromOtherWorktrees,
	fetchCommitEnrichment,
	withCachedEnrichment,
} from '../../../shared/actions/commitEnrichment.js';
import type { OpenMultipleChangesArgs } from '../../../shared/actions/file.js';
import * as fileActions from '../../../shared/actions/file.js';
import * as prActions from '../../../shared/actions/pr.js';
import {
	enrichmentGuard,
	guardedEnrich,
	isAbortError,
	isConnectionClosedError,
	noop,
	noopUnlessReal,
	notifyService,
} from '../../../shared/actions/rpc.js';
import { subscribeAll } from '../../../shared/events/subscriptions.js';
import { waitForFocusSettled } from '../../../shared/focus.js';
import type { Resource } from '../../../shared/state/resource.js';
import { isPullRequestQueued } from '../../shared/mergeQueue.utils.js';
import type { AppState } from '../context.js';
import { compareSides } from './detailsState.js';
import type { DetailsState } from './detailsState.js';
import type { ScopeItem } from './gl-commits-scope-pane.js';
import {
	getQueuedPullRequestRefreshOutcome,
	PausableRecheckTimer,
	queuedPullRequestRecheckMs,
} from './queuedPullRequestRecheck.js';

/** Structural equality for `ScopeSelection`. Used to avoid redundant signal sets and RPC fetches. */
/** Severity histogram of an AI review's findings. Used by graph-details review telemetry. */
export function countReviewFindingSeverities(findings: readonly AIReviewFinding[] | undefined): {
	critical: number;
	warning: number;
	suggestion: number;
} {
	const counts = { critical: 0, warning: 0, suggestion: 0 };
	if (findings == null) return counts;

	for (const f of findings) {
		if (f.severity === 'critical') {
			counts.critical++;
		} else if (f.severity === 'warning') {
			counts.warning++;
		} else if (f.severity === 'suggestion') {
			counts.suggestion++;
		}
	}
	return counts;
}

export function scopeSelectionEqual(a: ScopeSelection | undefined, b: ScopeSelection | undefined): boolean {
	if (a === b) return true;
	if (a == null || b == null) return false;
	if (a.type !== b.type) return false;
	if (a.type === 'commit' && b.type === 'commit') return a.sha === b.sha;
	if (a.type === 'compare' && b.type === 'compare') {
		return a.fromSha === b.fromSha && a.toSha === b.toSha && areEqual(a.includeShas, b.includeShas);
	}
	if (a.type === 'wip' && b.type === 'wip') {
		return (
			a.includeStaged === b.includeStaged &&
			a.includeUnstaged === b.includeUnstaged &&
			areEqual(a.includeShas, b.includeShas)
		);
	}
	return false;
}

type MergeBases = { prev?: string; next?: string };

type HistoryCommit = Pick<BranchCommitEntry, 'sha' | 'message'>;

function findRewrite(
	prev: readonly HistoryCommit[],
	next: readonly HistoryCommit[],
	mergeBases: MergeBases | undefined,
): { nextIndexes: Map<string, number>; prevForkIndex: number; rewritten: readonly HistoryCommit[] } {
	const nextIndexes = new Map(next.map((c, i) => [c.sha, i]));
	// A branch window leaves out its merge base, where the old and new history can still meet (a first commit, an undo)
	if (mergeBases?.next != null && !nextIndexes.has(mergeBases.next)) {
		nextIndexes.set(mergeBases.next, next.length);
	}
	const prevShas = mergeBases?.prev != null ? [...prev.map(c => c.sha), mergeBases.prev] : prev.map(c => c.sha);
	const prevForkIndex = prevShas.findIndex(sha => nextIndexes.has(sha));
	return prevForkIndex < 0
		? { nextIndexes: nextIndexes, prevForkIndex: prev.length, rewritten: next }
		: {
				nextIndexes: nextIndexes,
				prevForkIndex: prevForkIndex,
				rewritten: next.slice(0, nextIndexes.get(prevShas[prevForkIndex])),
			};
}

/** The scope's commits a rewrite replaced, plus the rewritten ones they may map to — the ones worth a patch id */
export function getRewrittenScopeShas(
	shas: readonly string[],
	prev: readonly BranchCommitEntry[] | undefined,
	next: readonly BranchCommitEntry[],
	mergeBases?: MergeBases,
): string[] {
	if (!prev?.length) return [];

	const { nextIndexes, prevForkIndex, rewritten } = findRewrite(prev, next, mergeBases);
	const replaced = shas.filter(sha => {
		const prevIndex = prev.findIndex(c => c.sha === sha);
		return !nextIndexes.has(sha) && prevIndex >= 0 && prevIndex < prevForkIndex;
	});
	return replaced.length && rewritten.length ? [...replaced, ...rewritten.map(c => c.sha)] : [];
}

function createRewriteMapper(
	prev: readonly HistoryCommit[],
	next: readonly HistoryCommit[],
	mergeBases: MergeBases | undefined,
	patchIds: Readonly<Record<string, string>> | undefined,
): { rewritten: readonly HistoryCommit[]; mapOne: (sha: string) => number | 'belowRewriteUnloaded' | undefined } {
	const { nextIndexes, prevForkIndex, rewritten } = findRewrite(prev, next, mergeBases);
	const mapOne = (sha: string): number | 'belowRewriteUnloaded' | undefined => {
		const index = nextIndexes.get(sha);
		if (index != null) return index;

		const prevIndex = prev.findIndex(c => c.sha === sha);
		if (prevIndex < 0 || prevIndex >= prevForkIndex) return 'belowRewriteUnloaded';

		const patchId = patchIds?.[sha];
		const subject = getCommitSubject(prev[prevIndex].message);
		const samePatch = patchId != null ? rewritten.filter(c => patchIds?.[c.sha] === patchId) : [];
		const sameSubject = rewritten.filter(c => getCommitSubject(c.message) === subject);
		const match =
			samePatch.length === 1
				? samePatch[0]
				: sameSubject.length === 1
					? sameSubject[0]
					: rewritten.length === prevForkIndex
						? rewritten[prevIndex]
						: undefined;
		return match != null ? nextIndexes.get(match.sha) : undefined;
	};
	return { rewritten: rewritten, mapOne: mapOne };
}

/** The commit `sha` became in a rewrite of the branch from `history.mergeBase` — itself when the rewrite didn't
 *  touch it, `undefined` when nothing in the new history matches it. */
export function mapRewrittenCommit(sha: string, history: RewrittenHistory): string | undefined {
	const { mergeBase, previous, next, patchIds } = history;
	const index = createRewriteMapper(previous, next, { prev: mergeBase, next: mergeBase }, patchIds).mapOne(sha);
	if (index === 'belowRewriteUnloaded') return sha;
	if (index == null) return undefined;

	return index < next.length ? next[index].sha : mergeBase;
}

/** Carries a scope's commit range, whole, across a history change: a rewritten commit maps by patch id, subject, or —
 *  at an unchanged count — place; a range holding the tip (or working changes) takes in commits added on top. */
export function remapScopeRange(
	scope: { includeShas: readonly string[]; includesWip: boolean },
	prev: readonly BranchCommitEntry[] | undefined,
	next: readonly BranchCommitEntry[],
	mergeBases?: MergeBases,
	patchIds?: Readonly<Record<string, string>>,
): string[] | undefined {
	const shas = scope.includeShas;
	if (!prev?.length || !next.length) return undefined;

	const { rewritten, mapOne } = createRewriteMapper(prev, next, mergeBases, patchIds);

	if (!shas.length) {
		if (!scope.includesWip) return undefined;

		const tip = mapOne(prev[0].sha);
		return typeof tip === 'number' && tip > 0 ? next.slice(0, tip).map(c => c.sha) : undefined;
	}

	const mapped = shas.map(sha => ({ sha: sha, index: mapOne(sha) }));
	const indexes = mapped.map(m => m.index).filter(i => typeof i === 'number');
	const unloaded = mapped.filter(m => m.index === 'belowRewriteUnloaded').map(m => m.sha);

	const holdsTip = scope.includesWip || shas[0] === prev[0].sha;
	const top = holdsTip ? 0 : indexes.length ? Math.min(...indexes) : undefined;
	let bottom = unloaded.length ? next.length - 1 : indexes.length ? Math.max(...indexes) : undefined;
	const oldestLost = mapped.at(-1)!.index == null;
	if (oldestLost && rewritten.length) {
		bottom = Math.max(bottom ?? 0, rewritten.length - 1);
	}
	if (top == null || bottom == null) return undefined;

	const remapped = [...next.slice(top, bottom + 1).map(c => c.sha), ...unloaded];
	return !remapped.length || areEqual(remapped, shas) ? undefined : remapped;
}

function getCommitSubject(message: string): string {
	return message.split('\n', 1)[0].trim();
}

type ResolvedSubService<K extends keyof GraphServices> = Awaited<Remote<GraphServices>[K]>;
type DeferredSubService<K extends keyof GraphServices> = Remote<GraphServices>[K];

export interface ResolvedServices {
	readonly agents: DeferredSubService<'agents'>;
	readonly files: ResolvedSubService<'files'>;
	readonly drafts: ResolvedSubService<'drafts'>;
	readonly graphInspect: ResolvedSubService<'graphInspect'>;
	readonly autolinks: ResolvedSubService<'autolinks'>;
	readonly branches: ResolvedSubService<'branches'>;
	readonly pullRequests: ResolvedSubService<'pullRequests'>;
	readonly repository: ResolvedSubService<'repository'>;
	readonly repoStatus: ResolvedSubService<'repoStatus'>;
	readonly config: ResolvedSubService<'config'>;
	readonly storage: ResolvedSubService<'storage'>;
	readonly subscription: ResolvedSubService<'subscription'>;
	readonly integrations: ResolvedSubService<'integrations'>;
	readonly commands: ResolvedSubService<'commands'>;
	readonly ai: ResolvedSubService<'ai'>;
	readonly telemetry: ResolvedSubService<'telemetry'>;
}

export interface DetailsResources {
	readonly commit: Resource<CommitDetails | undefined, [string, string]>;
	readonly wip: Resource<{ wip: Wip } | undefined, [string, boolean?]>;
	/** Past (resumable) agent sessions for a worktree, keyed on `worktreePath` + cumulative limit. */
	readonly pastAgentSessions: Resource<PastAgentSessionsResult | undefined, [string, number?]>;
	/** On-demand past-session enrichment (titles + first/last prompt), keyed on `(sessionId, providerId, cwd)`. */
	readonly pastAgentSessionDetail: Resource<
		PastAgentSessionDetail | undefined,
		[string, string | undefined, string | undefined]
	>;
	readonly compare: Resource<CompareDiff | undefined, [string, string, string]>;
	/** Phase 1 — counts + All Files. Keyed on `(repoPath, leftRef, rightRef, options)`. */
	readonly branchCompareSummary: Resource<
		BranchComparisonSummary | undefined,
		[string, string, string, BranchComparisonOptions]
	>;
	/** Phase 2 — that side's commits with per-commit files inline. Keyed on
	 *  `(repoPath, leftRef, rightRef, side, options)` so 'ahead' and 'behind' cache independently. */
	readonly branchCompareSide: Resource<
		BranchComparisonSide | undefined,
		[string, string, string, 'ahead' | 'behind', BranchComparisonOptions]
	>;
	readonly review: Resource<ReviewResult, [string, ScopeSelection, string | undefined, string[] | undefined]>;
	readonly compose: Resource<
		ComposeResult,
		[string, ComposeSessionKey, ScopeSelection, string | undefined, string[] | undefined, string[] | undefined]
	>;
	/** AI conflict-resolution result. Keyed on `(repoPath, focusedFilePaths, instructions)` — focused
	 *  paths scope the run to specific conflicted files; `undefined` resolves all conflicts. */
	readonly resolve: Resource<ResolveResult, [string, readonly string[] | undefined, string | undefined]>;
	readonly scopeFiles: Resource<ScopeFile[], [string, ScopeSelection]>;
}

interface WipBranchEnrichmentCacheEntry {
	/** The branch tip the entry was fetched for; a cached entry for another tip is never shown */
	tipSha?: string;
	autolinks?: OverviewBranchIssue[];
	issues?: OverviewBranchIssue[];
	mergeTarget?: BranchMergeTargetStatus;
	/** Sentinel: true once a `getMergeTargetStatus` call has actually resolved (even with
	 *  `mergeTarget: undefined`, which is a valid "no merge target configured" outcome).
	 *  Distinguishes "haven't fetched yet" from "fetched and got nothing", same convention
	 *  as `hasPullRequest` / `hasSignature` on the commit cache. */
	hasMergeTarget?: boolean;
	pullRequest?: OverviewBranchPullRequest;
	/** Sentinel paired with `pullRequest` — distinguishes "haven't fetched" from "fetched, no PR". */
	hasPullRequest?: boolean;
}

interface CommitEnrichmentCacheEntry {
	commit?: CommitDetails;
	autolinks?: Autolink[];
	formattedMessage?: string;
	autolinkedIssues?: IssueOrPullRequest[];
	pullRequest?: PullRequestShape | undefined;
	signature?: CommitSignatureShape | undefined;
	hasPullRequest?: boolean;
	hasSignature?: boolean;
}

const wipEnrichmentCacheLimit = 8;
const commitEnrichmentCacheLimit = 32;
/** How long the selection must hold still before a burst asks the host for the authoritative commit. Key
 *  repeat runs at roughly a third of this, so a held arrow key resolves to one fetch at the end. */
const commitFetchSettleMs = 100;
/** Age past which a cached WIP payload is revalidated in the background even when it reads as live.
 *  `isLive` is a point-in-time read of the host's watcher set, so it says "watched now", never "watched
 *  continuously since this was cached" — a worktree whose row left and re-entered the viewport reads live
 *  against a payload that missed everything in between. The revalidate doesn't block paint and lands on
 *  the host's short-lived status cache, so the ceiling on being wrong is this bound rather than forever. */
const wipCacheRevalidateAfterMs = 60_000;

export class DetailsActions {
	private _lastFetchedKey?: string;
	/** When the selection last changed, so an isolated one can skip the settle wait and a burst can extend it. */
	private _lastSelectionAt = 0;
	/** Bumped per selection so only the newest waiter may fetch, even if an older one holds the same key. */
	private _selectionGeneration = 0;
	/** The repo whose data the fetched signals currently hold. Assigned only where a fetch actually seeds, and never
	 *  cleared — a fetch that bails seeds nothing, so what's held (and therefore this description of it) is unchanged.
	 *  Lets a reset tell "stale value from the prior repo" apart from "value this cycle's fetch just seeded for the
	 *  incoming repo", which values like reachability can't answer about themselves. */
	private _lastFetchedRepoPath?: string;
	/** Highest {@link Wip.revision} applied to `state.wip`, per repo. WIP payloads (host pushes and fetch/refresh
	 *  responses) can arrive out of order relative to the working-tree state they reflect, so we order them by the
	 *  host's marker rather than by arrival — see {@link acceptWipRevision}. */
	private readonly _lastAppliedWipRevision = new Map<string, number>();
	private _pendingStagingOp?: Promise<void>;
	/** Repo path with a commit RPC in flight. While set, host-pushed WIP for this repo is ignored:
	 *  the commit's own pre-commit hooks (e.g. lint-staged stashing unstaged changes) churn the
	 *  working tree and produce transient statuses that must not overwrite the panel. */
	private _committingRepoPath?: string;
	private _disposed = false;
	private _eventUnsubscribe?: () => void;

	private _branchCommitsController?: AbortController;
	private _branchCommitsLoadMoreController?: AbortController;
	private _enrichmentController?: AbortController;
	private readonly _queuedPullRequestRecheck = new PausableRecheckTimer(queuedPullRequestRecheckMs);
	private _branchCompareEnrichmentControllers = new Map<BranchComparisonContributorsScope, AbortController>();
	private _branchCompareContributorsControllers = new Map<BranchComparisonContributorsScope, AbortController>();
	/** Per-(tab,sha) abort controllers for lazy commit-file fetches in branch-compare. New selection
	 *  on a tab aborts any in-flight fetch for the same tab so the latest click wins. */
	private _compareCommitFilesControllers = new Map<string, AbortController>();
	private _aiExcludedFilesGeneration = 0;
	/** Latest-fetch-wins guard for overlapping `fetchPreferences` re-fetches. */
	private _preferencesGeneration = 0;
	/** Latest-answer-wins guard between Review in Repo availability fetches and the host's pushes. */
	private _deepReviewAvailabilityGeneration = 0;

	/** Branch-keyed cache of WIP enrichment (autolinks/issues/mergeTarget). Populated on first
	 *  successful fetch; consulted on subsequent visits to hydrate state synchronously and avoid
	 *  the visible chip flash-out → flash-in (especially mergeTarget which costs ~250ms). */
	private _wipEnrichmentCache = new LruMap<string, WipBranchEnrichmentCacheEntry>(wipEnrichmentCacheLimit);
	/** SHA-keyed cache of commit enrichment (autolinks/PR/signature). Same purpose as wip cache. */
	private _commitEnrichmentCache = new LruMap<string, CommitEnrichmentCacheEntry>(commitEnrichmentCacheLimit);

	graphState?: AppState;

	constructor(
		readonly state: DetailsState,
		readonly services: ResolvedServices,
		readonly resources: DetailsResources,
	) {}

	sendTelemetryEvent(
		name: keyof TelemetryEvents,
		data?: Record<string, string | number | boolean | undefined>,
	): void {
		notifyService(this.services.telemetry, 'telemetry/sendEvent', svc => svc.sendEvent(name, data));
	}

	/** Builds the shared scope/AI/instructions payload for graph-details mode telemetry events.
	 *  Privacy-safe: emits only counts, booleans, and AI model identifiers — never paths or content. */
	buildModeTelemetryContext(
		instructions: string | undefined,
		excludedFilesCount: number,
		effectiveFilesCount: number,
	): Record<string, string | number | boolean | undefined> {
		const scope = this.state.scope.get();
		const aiModel = this.state.aiModel.get();
		const promptLength = instructions?.length ?? 0;

		const data: Record<string, string | number | boolean | undefined> = {
			'scope.type': scope?.type,
			'scope.includeStaged': scope?.type === 'wip' ? scope.includeStaged : undefined,
			'scope.includeUnstaged': scope?.type === 'wip' ? scope.includeUnstaged : undefined,
			'scope.commits.count':
				scope?.type === 'wip' || scope?.type === 'compare' ? (scope.includeShas?.length ?? 0) : 0,
			'scope.kind':
				scope?.type === 'wip'
					? (scope.includeShas?.length ?? 0) === 0
						? 'wip-only'
						: scope.includeStaged || scope.includeUnstaged
							? 'wip+commits'
							: 'commits-only'
					: undefined,
			'scope.files.count': effectiveFilesCount,
			'scope.files.excluded.count': excludedFilesCount,
			'customInstructions.used': promptLength > 0,
			'customInstructions.length': promptLength,
			'ai.model.id': aiModel?.id,
			'ai.model.name': aiModel?.name,
			'ai.model.provider.id': aiModel?.provider.id,
			'ai.model.provider.name': aiModel?.provider.name,
		};
		return data;
	}

	/** Builds just the AI-model fields — for events that don't carry full scope context (focus area). */
	buildAIModelTelemetryContext(): Record<string, string | undefined> {
		const aiModel = this.state.aiModel.get();
		return {
			'ai.model.id': aiModel?.id,
			'ai.model.name': aiModel?.name,
			'ai.model.provider.id': aiModel?.provider.id,
			'ai.model.provider.name': aiModel?.provider.name,
		};
	}

	private clearCompareCore(): void {
		this.state.commitFrom.set(undefined);
		this.state.commitTo.set(undefined);
		this.state.compareFiles.set(undefined);
		this.state.compareStats.set(undefined);
		this.state.compareBetweenCount.set(undefined);
	}

	private clearBranchCompareData(): void {
		this.state.branchCompareAheadCount.set(0);
		this.state.branchCompareBehindCount.set(0);
		for (const side of compareSides) {
			this.state.branchCompareCommitsBySide[side].set([]);
			this.state.branchCompareFilesBySide[side].set([]);
			this.state.branchCompareLoadedBySide[side].set(false);
			this.state.branchCompareHasMoreBySide[side].set(false);
			this.state.branchCompareLimitBySide[side].set(100);
			this.state.branchCompareLoadingMoreBySide[side].set(false);
		}
		this.state.branchCompareAllFiles.set([]);
		this.state.branchCompareAllFilesCount.set(0);
		this.state.branchCompareRightRefWorktreePath.set(undefined);
		this.state.branchCompareMergeBase.set(undefined);
	}

	private clearCompareEnrichment(): void {
		this.state.compareAutolinks.set(undefined);
		this.state.compareAutolinksLoading.set(false);
		this.state.compareEnrichedItems.set(undefined);
		this.state.compareEnrichmentLoading.set(false);
		this.state.signatureFrom.set(undefined);
		this.state.signatureTo.set(undefined);
	}

	dispose(): void {
		this._disposed = true;
		this._queuedPullRequestRecheck.dispose();
		this._branchCommitsController?.abort();
		this._branchCommitsLoadMoreController?.abort();
		this._enrichmentController?.abort();
		for (const c of this._branchCompareEnrichmentControllers.values()) {
			c.abort();
		}
		for (const c of this._branchCompareContributorsControllers.values()) {
			c.abort();
		}
		for (const c of this._compareCommitFilesControllers.values()) {
			c.abort();
		}
		this._branchCompareEnrichmentControllers.clear();
		this._branchCompareContributorsControllers.clear();
		this._compareCommitFilesControllers.clear();
		this._wipEnrichmentCache.clear();
		this._commitEnrichmentCache.clear();
		this.resources.commit.dispose();
		this.resources.wip.dispose();
		this.resources.pastAgentSessions.dispose();
		this.resources.pastAgentSessionDetail.dispose();
		this.resources.compare.dispose();
		this.resources.branchCompareSummary.dispose();
		this.resources.branchCompareSide.dispose();
		this.resources.review.dispose();
		this.resources.compose.dispose();
		this.resources.resolve.dispose();
		this._eventUnsubscribe?.();
		this._eventUnsubscribe = undefined;
	}

	/**
	 * Drops the webview-side enrichment caches and aborts in-flight branch-commits fetches
	 * keyed to the prior repo. Called by {@link DetailsWorkflowController} when the host's
	 * render target (`repoPath`) changes so cross-repo state doesn't linger.
	 *
	 * When `keepRepoPath` is provided, cache entries whose key suffix matches that repo are
	 * retained — the next `fetchWipBranchEnrichment` / `fetchDetails` hits cache and avoids
	 * an avoidable flash-out → flash-in cycle on the just-arrived selection. Without it, the
	 * full caches are wiped. The branch-commits aborts always run because those fetches have
	 * no post-resolve key gate; a slow response from the prior repo could land and write into
	 * state for the new one.
	 *
	 * NOT aborting `_enrichmentController` here: WIP-row-to-WIP-row transitions can fire
	 * `hostUpdate` (which calls this) AFTER `willUpdate` has already triggered fetchDetails
	 * for the new selection — aborting then would kill the fresh enrichment controller before
	 * its fetch even runs. The WIP enrichment legs are protected against stale writes by
	 * {@link enrichmentGuard} (resource generation ID) plus inner `signal.aborted` checks,
	 * and {@link DetailsActions.fetchDetails} via {@link resetEnrichment} aborts the prior
	 * controller when a new selection's fetch starts.
	 */
	clearEnrichmentCaches(keepRepoPath?: string): void {
		if (keepRepoPath == null) {
			this._wipEnrichmentCache.clear();
			this._commitEnrichmentCache.clear();
		} else {
			// LRU keys are `${branchName}:${repoPath}` and `${sha}:${repoPath}` — preserve entries
			// whose suffix matches the target repo so the next enrichment fetch hits cache.
			const suffix = `:${keepRepoPath}`;
			for (const k of [...this._wipEnrichmentCache.keys()]) {
				if (!k.endsWith(suffix)) {
					this._wipEnrichmentCache.delete(k);
				}
			}
			for (const k of [...this._commitEnrichmentCache.keys()]) {
				if (!k.endsWith(suffix)) {
					this._commitEnrichmentCache.delete(k);
				}
			}
		}
		this._branchCommitsController?.abort();
		this._branchCommitsLoadMoreController?.abort();
	}

	/**
	 * Reset repo-scoped state for a switch to {@link repoPath}, unless something else owns it. No-op when the
	 * last fetch already seeded this repo — that's what makes this safe to call from both the fetch prologues
	 * and {@link DetailsWorkflowController}'s render-target trigger without the two fighting.
	 *
	 * Skips while an open compare sheet (anchored to its own refs) or an active mode owns the state: a mode's
	 * `fetchBranchCommits` can be in flight, and resetting would clobber `branchCommitsFetching` back to false,
	 * stranding the picker in "no items + not loading". Cross-repo staleness on that path is caught instead by
	 * `toggleMode`'s {@link branchCommitsFetchedRepoPath} check.
	 */
	resetRepoScopedStateOnSwitch(repoPath?: string): void {
		if (this._lastFetchedRepoPath === repoPath) return;
		if (this.state.comparePresentation.get() !== 'closed') return;
		if (this.state.activeMode.get() != null) return;

		this.resetRepoScopedState(repoPath);
	}

	/**
	 * Invalidate every repo/worktree-scoped signal in {@link DetailsState} so the panel does not
	 * surface the prior repo's data after the host's render target switches.
	 *
	 * The implicit "next fetch overwrites" pattern fails for signals that are gated (e.g.
	 * `branchCommits`), never auto-refreshed on repo switch, or that return nothing for the new
	 * repo and leave the old value latent. Clearing here forces a clean slate so the picker /
	 * panel show a loading state until the new repo's fetches land.
	 *
	 * Callers MUST invoke this BEFORE seeding anything for the incoming repo — the fetch prologues
	 * do, which is the invariant that keeps this method a plain unconditional wipe. It used to run
	 * after the panel's `willUpdate` fetch had already seeded (Lit fires `willUpdate` ahead of the
	 * controller's `hostUpdate`), so each signal seeded synchronously needed its own preserve gate
	 * to survive; the ones that never got a gate were silently clobbered instead.
	 *
	 * Notes on what is NOT touched here:
	 * - `_lastFetchedKey` / `_lastFetchedRepoPath` are left alone — the prologue stamps them right
	 *   after this returns, and resetting them would re-arm this reset against its own fetch.
	 * - `_enrichmentController` is left alone — see the doc on {@link clearEnrichmentCaches}.
	 */
	resetRepoScopedState(repoPath?: string): void {
		// Which signals this covers is declared at each signal in `createDetailsState` — including the
		// repo-scoped slice of the transient layer (the commit-input form). Mode signals + scope +
		// aiExcludedFiles are already cleared by `exitMode`, which runs before this on the switch trigger;
		// `generating` is panel-derived from the registry, which the switch clears.
		this.state.resetRepoScoped();
		// The LRU caches + branch-commits controllers aren't signals, so they still need doing by hand.
		this.clearEnrichmentCaches(repoPath);
	}

	/**
	 * Aborts the previous enrichment batch (autolinks, PRs, signature, merge target, etc.) and
	 * returns a fresh signal that subsequent enrichment callbacks should check before writing
	 * state — so a slow merge-target lookup from a prior selection can't keep the loading flag
	 * stuck on or clobber the new selection's enrichment.
	 */
	private resetEnrichment(): AbortSignal {
		this._enrichmentController?.abort();
		const controller = new AbortController();
		this._enrichmentController = controller;
		return controller.signal;
	}

	isMultiCommit(shas?: string[]): boolean {
		return shas != null && shas.length >= 2;
	}

	/** A WIP selection carries EITHER the `uncommitted` revision (the graph's own selection path
	 *  normalizes to it) or a synthetic WIP row id (alt-mode / host-action slots). */
	isWip(sha?: string): boolean {
		return isWipSelectionSha(sha);
	}

	fromSha(shas: string[] | undefined, swapped: boolean): string | undefined {
		if (!shas?.length || shas.length < 2) return undefined;
		return swapped ? shas[0] : shas.at(-1);
	}

	toSha(shas: string[] | undefined, swapped: boolean): string | undefined {
		if (!shas?.length || shas.length < 2) return undefined;
		return swapped ? shas.at(-1) : shas[0];
	}

	async fetchCapabilities(): Promise<void> {
		// Preferences (fast config reads) gate the file-list render, so resolve them first; the slower
		// account/integration/AI-model capabilities settle into their own signals after.
		await this.fetchPreferences();

		// allSettled so one failing leg can't reject the batch and skip `subscribeEvents` below.
		const s = this.services;
		const [aiModelRes, autolinksEnabledRes, integrationsRes, hasAccountRes, orgSettingsRes] =
			await Promise.allSettled([
				s.ai.getModel(scopeForActiveMode(this.state.activeMode.get())),
				s.config.get('views.commitDetails.autolinks.enabled'),
				s.integrations.getIntegrationStates(),
				s.subscription.hasAccount(),
				s.subscription.getOrgSettings(),
			]);

		this.state.autolinksEnabled.set(getSettledValue(autolinksEnabledRes) ?? true);
		this.state.hasIntegrationsConnected.set(getSettledValue(integrationsRes)?.some(i => i.connected) ?? false);
		this.state.hasAccount.set(getSettledValue(hasAccountRes) ?? false);
		this.state.orgSettings.set(getSettledValue(orgSettingsRes) ?? { ai: false, drafts: false });
		this.state.aiModel.set(getSettledValue(aiModelRes));
		// Waits on agent detection, so it settles on its own rather than holding the capabilities up
		void this.refreshDeepReviewAvailability();

		// Subscribe to AI model + config changes so the chips and preferences stay in sync.
		void this.subscribeEvents();
	}

	/** Asks again whether Review in Repo can run — on mount and whenever review mode is entered; the host also
	 *  pushes the answer when it changes (`onDeepReviewAvailability`). Entering review mode is also what notices
	 *  an agent CLI installed since: once the agents list's cache has expired, this read refreshes it, and a list
	 *  that changed comes back as a push. */
	async refreshDeepReviewAvailability(): Promise<void> {
		const generation = ++this._deepReviewAvailabilityGeneration;
		try {
			const availability = await this.services.graphInspect.getDeepReviewAvailability();
			if (this._disposed || generation !== this._deepReviewAvailabilityGeneration) return;

			this.state.deepReviewAvailability.set(availability);
		} catch {
			// Unknown stays unknown — the depth remains offered and a click reports the reason
		}
	}

	/** Publishes the fast, config/storage-derived {@link Preferences}. Run up front by
	 *  {@link fetchCapabilities} (correct layout on first paint) and on every `config.onConfigChanged`. */
	private async fetchPreferences(): Promise<void> {
		// Latest-fetch-wins guard against overlapping re-fetches (see `_preferencesGeneration`).
		const generation = ++this._preferencesGeneration;
		// allSettled so a single failing read can't leave `preferences` unset (stuck loading gate);
		// each missing value falls back to its default below.
		const s = this.services;
		const [pullRequestExpandedRes, filesPrefsRes, treePrefsRes, aiEnabledRes] = await Promise.allSettled([
			s.storage.getWorkspace('views:commitDetails:pullRequestExpanded'),
			s.config.getMany(
				'views.commitDetails.avatars',
				'defaultCurrentUserNameStyle',
				'defaultDateFormat',
				'defaultDateStyle',
				'views.commitDetails.files',
				'signing.showSignatureBadges',
				'sortWorkingChangesBy',
				'keymap',
			),
			s.config.getManyCore(
				'workbench.tree.renderIndentGuides',
				'workbench.tree.indent',
				'git.enableSmartCommit',
				'scm.defaultViewSortKey',
			),
			s.ai.isEnabled(),
		]);

		// A newer fetch superseded this one mid-flight — it read fresher config, so don't clobber it.
		if (this._preferencesGeneration !== generation) return;

		const pullRequestExpanded = getSettledValue(pullRequestExpandedRes);
		const [
			avatars,
			currentUserNameStyle,
			dateFormat,
			dateStyle,
			files,
			showSignatureBadges,
			workingChangesSortBy,
			keymap,
		] = getSettledValue(filesPrefsRes) ?? [];
		const [indentGuides, indent, enableSmartCommit, workingFilesOrderBy] = getSettledValue(treePrefsRes) ?? [];
		const aiEnabled = getSettledValue(aiEnabledRes);

		this.state.preferences.set({
			pullRequestExpanded: pullRequestExpanded ?? true,
			avatars: avatars ?? true,
			currentUserNameStyle: currentUserNameStyle ?? 'you',
			dateFormat: dateFormat ?? 'MMMM Do, YYYY h:mma',
			dateStyle: dateStyle ?? 'relative',
			files: files ?? defaultViewFilesConfig,
			indentGuides: indentGuides ?? 'onHover',
			indent: indent,
			workingFilesOrderBy: workingFilesOrderBy ?? 'path',
			workingChangesSortBy: workingChangesSortBy ?? 'stage',
			aiEnabled: aiEnabled ?? false,
			keymap: keymap ?? 'chorded',
			enableSmartCommit: enableSmartCommit ?? false,
			showSignatureBadges: showSignatureBadges ?? true,
			// Graph reads its own per-view `details.showSearchBox` / `details.searchBoxFilter`
			// from `graph:state`; these fields satisfy the shared `Preferences` shape only.
			showSearchBox: true,
			searchBoxFilter: true,
		});
	}

	private async subscribeEvents(): Promise<void> {
		const unsubscribe = await subscribeAll([
			// Keep preferences in sync with external settings edits without a reload.
			() => this.services.config.onConfigChanged(() => void this.fetchPreferences()),
			// Re-read the model with the active mode's scope. The compose-mode chip should
			// reflect `'compose'` storage, the review-mode chip should reflect `'review'`
			// storage, and either falls back to the global default when its scope is unset.
			// Active-mode flips trigger a refresh via `refreshScopedAiModel()` directly from
			// the workflow controller setters — signals here don't expose a `.subscribe()`.
			() => this.services.ai.onModelChanged(() => void this.refreshScopedAiModel()),
			() =>
				this.services.graphInspect.onComposeProgress(event => {
					this.state.composeProgressMessage.set(event?.message);
				}),
			// The active review file and editor-made marks are host-owned; the workflow controller folds them into the session.
			() => this.services.graphInspect.onReviewReading(state => this.reviewReadingHandler?.(state)),
			() => this.services.graphInspect.onReviewThreadActions(state => this.reviewThreadActionsHandler?.(state)),
			() => this.services.graphInspect.onDeepReview(state => this.deepReviewHandler?.(state)),
			() =>
				this.services.graphInspect.onDeepReviewAvailability(availability => {
					// Newer than any fetch still in flight
					this._deepReviewAvailabilityGeneration++;
					this.state.deepReviewAvailability.set(availability);
				}),
			() =>
				this.services.graphInspect.onResolveProgress(event => {
					this.state.resolveProgressMessage.set(event?.message);
				}),
			// The automatic rebase narrates itself in the resolve panel — this is its only progress feed.
			() =>
				this.services.graphInspect.onAutoRebaseProgress(event => {
					this.state.autoRebaseRun.set(event);
				}),
		]);
		if (this._disposed) {
			unsubscribe();
			return;
		}

		this._eventUnsubscribe = unsubscribe;
	}

	switchAIModel(scope?: 'compose' | 'review' | 'resolve'): void {
		// Reuses VS Code's native AI provider quickpick — keeps a single point of truth for
		// model selection and avoids re-implementing the picker in the webview.
		// `scope` (set by the caller from the active mode) lets the compose / review / resolve chips
		// persist to their own Memento key without mutating the global default.
		const previous = this.state.aiModel.get();
		void (async () => {
			await this.services.commands.execute('gitlens.ai.switchProvider', {
				source: 'graph-details' as const,
				scope: scope,
			});

			// Only the scoped (compose/review) chips emit a change event. The command resolves
			// after the picker persists the selection, so read the scoped model directly rather
			// than racing the async `onModelChanged` → `refreshScopedAiModel` that updates state.
			if (scope == null) return;

			const current = await this.services.ai.getModel(scope);
			if (current?.id === previous?.id && current?.provider.id === previous?.provider.id) return;

			this.sendTelemetryEvent(`graphDetails/${scope}/changeAiModel`, {
				'ai.model.id': current?.id,
				'ai.model.name': current?.name,
				'ai.model.provider.id': current?.provider.id,
				'ai.model.provider.name': current?.provider.name,
				'ai.model.previous.id': previous?.id,
				'ai.model.previous.name': previous?.name,
				'ai.model.previous.provider.id': previous?.provider.id,
				'ai.model.previous.provider.name': previous?.provider.name,
			});
		})();
	}

	/**
	 * Re-reads `state.aiModel` for the active mode's scope. Call after the active mode flips
	 * so the chip displayed by the now-active panel matches its scope (compose, review, or resolve).
	 * Falls back to the global default for a scope that doesn't yet have a remembered model.
	 */
	async refreshScopedAiModel(): Promise<void> {
		const model = await this.services.ai.getModel(scopeForActiveMode(this.state.activeMode.get()));
		this.state.aiModel.set(model);
	}

	/** Direct-RPC review run. Bypasses {@link resources.review} so the run is owned by the
	 *  caller's `AbortController` (held on the registry entry), not the single-instance
	 *  `Resource` — letting the in-flight generation survive an anchor switch. The caller is
	 *  responsible for updating the registry entry on resolve/reject. */
	startReview(
		repoPath: string,
		scope: ScopeSelection,
		instructions: string | undefined,
		excludedFiles: string[] | undefined,
		signal: AbortSignal,
	): Promise<ReviewResult> {
		return this.services.graphInspect.reviewChanges(repoPath, scope, instructions, excludedFiles, signal);
	}

	/** Direct-RPC compose run. See {@link startReview} for rationale.
	 *
	 *  `continuation` threads the prior cached AI session into the host so the library uses
	 *  continuation prompts instead of a cold start. `'refine'` = same diff, new instruction;
	 *  `'post-apply'` = a commit-to-here just landed and the AI should plan the remainder with
	 *  a synthetic "you committed X" bridge turn. Both reuse `priorCacheKey` (the cacheKey from
	 *  the prior plan or, after partial apply, the retained continuation cacheKey). */
	startCompose(
		repoPath: string,
		sessionKey: ComposeSessionKey,
		scope: ScopeSelection,
		instructions: string | undefined,
		excludedFiles: string[] | undefined,
		aiExcludedFiles: string[] | undefined,
		signal: AbortSignal,
		options?: { priorCacheKey?: string; mode?: 'refine'; excludedCommitIds?: readonly string[] },
	): Promise<ComposeResult> {
		return this.services.graphInspect.composeChanges(
			repoPath,
			sessionKey,
			scope,
			instructions,
			excludedFiles,
			aiExcludedFiles,
			signal,
			options,
		);
	}

	/** Direct-RPC AI conflict-resolution run. See {@link startReview} for rationale — the run is
	 *  owned by the caller's `AbortController` so it survives an anchor switch. */
	startResolve(
		repoPath: string,
		focusedFilePaths: readonly string[] | undefined,
		instructions: string | undefined,
		signal: AbortSignal,
	): Promise<ResolveResult> {
		return this.services.graphInspect.resolveConflicts(repoPath, focusedFilePaths, instructions, signal);
	}

	/** One-shot pickup of an automatic rebase's escalation handoff — the host seeds the resolve
	 *  session with the escalated step's already-computed resolutions and returns them, so the
	 *  panel opens directly in its ready state. `undefined` when there's nothing to hand off. */
	fetchSeededResolveSession(repoPath: string): Promise<ResolveResult | undefined> {
		return this.services.graphInspect.getSeededResolveSession(repoPath);
	}

	/** Fetch the automatic rebase summary for the repo's session (`undefined` = no session). Also
	 *  (re)registers the host-side virtual diff sessions backing each file's View Changes. */
	fetchAutoRebaseSummary(repoPath: string): Promise<AutoRebaseSummaryResult | undefined> {
		return this.services.graphInspect.getAutoRebaseSummary(repoPath);
	}

	/** Undo a completed automatic rebase — validated host-side (refuses if the branch has moved). */
	undoAutoRebase(repoPath: string, sessionId: string): Promise<UndoAutoRebaseResult> {
		return this.services.graphInspect.undoAutoRebase(repoPath, sessionId);
	}

	/** Re-engage automatic rebase (takeover) to finish the remaining steps after an escalation was
	 *  resolved manually. Fire-and-forget — resolves once triggered, not when the rebase finishes. */
	resumeAutoRebase(repoPath: string): Promise<void> {
		return this.services.graphInspect.resumeAutoRebase(repoPath);
	}

	/** Branches a completed stack rebase rewrote but hasn't pushed yet — empty when the run wasn't
	 *  part of a stack cascade, or everything is already published. */
	fetchStackRebasePushable(repoPath: string): Promise<StackRebasePushableBranch[]> {
		return this.services.graphInspect.getStackRebasePushable(repoPath);
	}

	/** Runs the stack's force-push picker. Fire-and-forget — the picker and its result surface host-side. */
	forcePushStack(repoPath: string): Promise<void> {
		return this.services.graphInspect.forcePushStack(repoPath);
	}

	/** Aborts a running automatic rebase, restoring the branch to its pre-rebase state. */
	cancelAutoRebase(repoPath: string): Promise<void> {
		return this.services.graphInspect.cancelAutoRebase(repoPath);
	}

	/** Releases the summary's host-side virtual diff sessions — call when its sheet leaves the
	 *  stack (close, undo, invalidation). Fire-and-forget. */
	endAutoRebaseSummarySession(): Promise<void> {
		return this.services.graphInspect.endAutoRebaseSummarySession();
	}

	/** Re-resolves a single file with user feedback (per-file retry). See {@link startResolve}. */
	reresolveFile(
		repoPath: string,
		filePath: string,
		feedback: string,
		signal: AbortSignal,
	): Promise<ReresolveFileResult> {
		return this.services.graphInspect.reresolveFile(repoPath, filePath, feedback, signal);
	}

	/** Queue a manual take-side resolution for a single skipped/errored conflicted file (the fallback
	 *  for files the AI resolver can't auto-merge). Applied on Apply, dropped on Discard — nothing is
	 *  written to the working tree here. See {@link startResolve}. */
	takeConflictSide(repoPath: string, filePath: string, side: ConflictSide): Promise<TakeConflictSideResult> {
		return this.services.graphInspect.takeConflictSide(repoPath, filePath, side);
	}

	/** Apply the cached AI resolutions to the working tree. On success, tears down the engagement
	 *  signals (mirrors `hideMode`) and refreshes the WIP; the controller's `resolve.applyResolutions`
	 *  wrapper removes the registry entry. On failure, mutates the resource to an error sentinel so
	 *  the panel surfaces it. */
	async applyResolutions(repoPath: string | undefined, includedFilePaths?: readonly string[]): Promise<void> {
		if (!repoPath) return;

		const resolveValue = this.resources.resolve.value.get();
		if (!resolveValue || !('result' in resolveValue)) return;

		const sha = this.state.activeModeSha.get();
		this.state.resolveApplying.set(true);
		try {
			const result = await this.services.graphInspect.applyResolutions(repoPath, includedFilePaths);
			if ('error' in result && result.error) {
				this.resources.resolve.mutate({ error: { message: result.error.message } });
			} else {
				// Engagement teardown — mirrors `hideMode`'s clear so stale `activeMode*`/`scope`
				// can't bleed into the next action via `currentAnchor()`.
				this.state.activeMode.set(null);
				this.state.activeModeContext.set(null);
				this.state.activeModeRepoPath.set(undefined);
				this.state.activeModeSha.set(undefined);
				this.state.activeModeShas.set(undefined);
				this.state.scope.set(undefined);
				this.state.aiExcludedFiles.set(undefined);
				this.invalidateAiExcludedFilesFetch();
				this.state.wipStale.set(false);
				this.resources.resolve.reset();
				this.state.resolveFocusedFilePaths.set(undefined);
				void this.refreshScopedAiModel();
				this.refreshWip();
				void this.fetchDetails(sha, repoPath);
			}
		} catch {
			this.resources.resolve.mutate({ error: { message: l10n.t('Failed to apply conflict resolutions.') } });
		} finally {
			this.state.resolveApplying.set(false);
		}
	}

	/** Drop the host-side cached resolve session without writing anything. Fire-and-forget. */
	discardResolutions(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return Promise.resolve();

		return this.services.graphInspect.discardResolutions(repoPath);
	}

	refreshWip(): void {
		this._lastFetchedKey = undefined;
		// Drop cached wip enrichment for the current branch so the next fetch is authoritative.
		const wip = this.state.wip.get();
		const branchName = wip?.branch?.name;
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		if (branchName != null && repoPath != null) {
			this._wipEnrichmentCache.delete(`${branchName}:${repoPath}`);
		}
	}

	/**
	 * Gate the commit fetch on the selection holding still, so rapid navigation doesn't spawn a host
	 * `git log` per keypress. Leading edge: an isolated selection (a click, a single arrow press) goes
	 * straight through, so nothing gets slower in the common case. Inside a burst it waits, then reports
	 * whether this selection is still the current one — a superseded one returns false and never asks.
	 */
	private async settleBeforeCommitFetch(key: string): Promise<boolean> {
		const now = Date.now();
		// Measured against the previous SELECTION, not the previous permitted fetch. Keying it off the fetch
		// made this a throttle: the timestamp only advanced when a fetch was allowed through, so a sustained
		// key repeat re-armed the leading edge every window and started git work every ~100ms.
		const idle = now - this._lastSelectionAt >= commitFetchSettleMs;
		this._lastSelectionAt = now;
		// Claimed per SELECTION, not per key. Navigating away and back inside one window (A -> B -> C -> B)
		// leaves two waiters holding the same key, and a key check alone passes BOTH once the selection
		// returns to B — so the second fetch starts and immediately cancels the first, which is the exact
		// wasted git work this gate exists to prevent. Only the newest selection keeps its claim.
		const generation = ++this._selectionGeneration;
		if (idle) return true;

		// Inside a burst: wait for the selection to actually stop moving. Every newer selection pushes
		// `_lastSelectionAt` forward and so extends this wait, leaving exactly one fetch, at the end.
		for (;;) {
			const remaining = commitFetchSettleMs - (Date.now() - this._lastSelectionAt);
			if (remaining <= 0) return this._selectionGeneration === generation && this._lastFetchedKey === key;

			await new Promise(resolve => setTimeout(resolve, remaining));
			if (this._selectionGeneration !== generation) return false;
		}
	}

	/** Repo paths with a background WIP revalidate in flight. `resources.wip` cancels its previous fetch on
	 *  every new one, so an unguarded re-entry (the same-selection path can fire on any focus churn) would
	 *  kill the read it just started and restart it — a cancel-restart storm that never converges. */
	private readonly _wipRevalidatesInFlight = new Set<string>();
	/** Repos whose revalidation was suppressed because one was already running — re-run once it settles, so a
	 *  request arriving mid-flight isn't silently dropped along with whatever selection needed it. */
	private readonly _wipRevalidatesPending = new Set<string>();

	/**
	 * Background-revalidates the cached WIP for `repoPath` when the entry can't vouch for itself: the host
	 * isn't watching it, a local optimistic edit is awaiting reconciliation, its watcher coverage gapped,
	 * or it has simply aged past what a point-in-time liveness read is worth. Never blocks paint, and
	 * no-ops on a live, fresh entry — so the common revisit still costs zero git work.
	 */
	private revalidateWipIfStale(
		cached: NonNullable<ReturnType<AppState['getWipState']>>,
		repoPath: string,
		key: string,
		enrichSignal: AbortSignal | undefined,
	): void {
		if (cached.isLive && cached.ageMs <= wipCacheRevalidateAfterMs) return;
		if (this._wipRevalidatesInFlight.has(repoPath)) {
			// Don't stack a second fetch — the shared resource would cancel the first. Record that another
			// ask arrived instead, and re-run once this one settles: the in-flight read may be answering for
			// a selection that has since moved on (its payload is then rejected by the repo-path guard
			// below), and dropping this ask outright would leave the current selection unrevalidated with
			// nothing left to trigger it.
			this._wipRevalidatesPending.add(repoPath);
			return;
		}

		this._wipRevalidatesInFlight.add(repoPath);
		void (async () => {
			try {
				await this.resources.wip.fetch(repoPath);
				if (this._lastFetchedKey !== key) return;

				if (this.resources.wip.status.get() === 'success') {
					const result = this.resources.wip.value.get();
					if (result != null) {
						const { wip } = result;
						// `resources.wip` is a SHARED slot holding whichever fetch resolved last, and a
						// superseded fetch resolves silently rather than throwing (see `runFetch`) — so on an
						// A → B → A selection, awaiting A's cancelled fetch can read B's payload while
						// `_lastFetchedKey` is legitimately A again. Verify the payload names the repo we
						// asked about before applying it, or B's working tree lands under A's key.
						if (wip.repo?.path !== repoPath) return;
						// Drop if a newer WIP landed while this background revalidate was in flight.
						if (!this.acceptWipRevision(wip, repoPath)) return;

						const prevBranchName = this.state.wip.get()?.branch?.name;
						this.state.wip.set(wip);
						this.rederiveDeferredDefaultScope(repoPath);
						// Authoritative host result (stats travel embedded as `wip.stats`) — reconciles
						// every mirror and leaves the entry live, so revisits don't re-buy a `git status`.
						this.graphState?.ingestWip(repoPath, wip);
						if (this.state.activeMode.get() != null) {
							this.state.wipStale.set(true);
						}

						const freshBranchName = wip.branch?.name;
						// No signal means a repeat selection revalidating in place — the enrichment for this
						// very selection is already loaded, so the payload normally refreshes alone. UNLESS the
						// worktree checked out a different branch meanwhile: the merge-target / PR / autolink
						// chips on screen belong to the old one, and nothing else re-fires them for a selection
						// that never changed.
						const signal =
							enrichSignal ?? (freshBranchName !== prevBranchName ? this.resetEnrichment() : undefined);
						if (signal != null) {
							if (freshBranchName != null) {
								this.fetchWipBranchEnrichment(repoPath, freshBranchName, signal);
							} else {
								this.state.wipMergeTargetLoading.set(false);
							}
						}
					}
				}
			} catch {
				// ignore background fetch errors if we already have cached content
			} finally {
				this._wipRevalidatesInFlight.delete(repoPath);
				// Another ask arrived while this was running. Re-read the cache and re-decide: if it's live
				// and fresh now, this no-ops; if the earlier read answered for a selection that has moved on,
				// this is what gets the current one revalidated.
				// ...but only while the panel is still showing this repo. Firing for a repo the user has since
				// navigated away from would start a fetch on the SHARED resource slot, cancelling the fetch
				// the current selection is waiting on — and that one reads the slot without a repo guard.
				if (this._wipRevalidatesPending.delete(repoPath) && this._lastFetchedRepoPath === repoPath) {
					const current = this.graphState?.getWipState(repoPath);
					if (current != null) {
						this.revalidateWipIfStale(current, repoPath, this._lastFetchedKey ?? key, undefined);
					}
				}
			}
		})();
	}

	async fetchDetails(
		sha: string | undefined,
		repoPath: string | undefined,
		graphReachability?: GitCommitReachability,
		options?: { searchActive?: boolean; commitLite?: CommitDetails },
	): Promise<void> {
		const s = this.services;

		const key = `${sha}:${repoPath}`;
		if (key === this._lastFetchedKey) {
			// Same selection as last time. For a commit that means identical content — the sha IS the
			// content — so there's nothing to do. A WIP row is the exception: its sha is the fixed
			// `uncommitted` sentinel, so the key stays equal while the working tree underneath it changes
			// freely. Re-selecting one has to be able to revalidate, or a worktree that changed since the
			// last look can never repaint. Only the check, not the whole prologue: the graph re-emits a
			// selection on focus churn, and re-running the rest would flash the panel for no reason.
			if (repoPath != null && this.isWip(sha)) {
				const cached = this.graphState?.getWipState(repoPath);
				if (cached != null) {
					this.revalidateWipIfStale(cached, repoPath, key, undefined);
				}
			}
			return;
		}

		// New selection — abort any in-flight enrichment so a stale merge-target / PR / autolink
		// fetch from a prior selection can't write state (or pin the loading flag) over the new one.
		const enrichSignal = this.resetEnrichment();

		// Clear compare state when switching back to single-commit mode
		this.clearCompareCore();
		this.clearCompareEnrichment();
		this.state.compareExplainBusy.set(false);
		this.state.compareGenerateChangelogBusy.set(false);

		if (!sha || !repoPath) {
			this._lastFetchedKey = undefined;
			return;
		}

		// Landing on a different repo — drop its predecessor's state before seeding any of this one's
		// below, so "clear then seed" is one synchronous sequence. `clearEnrichmentCaches` keeps this
		// repo's cache entries, so the hydrate below still paints at t≈0.
		this.resetRepoScopedStateOnSwitch(repoPath);

		this._lastFetchedKey = key;
		this._lastFetchedRepoPath = repoPath;

		// For commit selections, hydrate enrichment from cache if we've seen this sha before.
		// Misses (or WIP) get cleared to undefined so stale prior-selection chips don't linger.
		const commitCacheHit = !this.isWip(sha) ? this._commitEnrichmentCache.get(`${sha}:${repoPath}`) : undefined;
		if (commitCacheHit != null) {
			// Hydrate the commit itself first so the displayed metadata + chips match the same sha.
			// Otherwise the await commit.fetch leaves _state.commit pointing at the prior selection
			// for ~30ms, mismatching the freshly-set enrichment.
			if (commitCacheHit.commit != null) {
				this.state.commit.set(commitCacheHit.commit);
			}
			this.state.autolinks.set(commitCacheHit.autolinks);
			this.state.formattedMessage.set(commitCacheHit.formattedMessage);
			this.state.autolinkedIssues.set(commitCacheHit.autolinkedIssues);
			if (commitCacheHit.hasPullRequest) {
				this.state.pullRequest.set(commitCacheHit.pullRequest);
			} else {
				this.state.pullRequest.set(undefined);
			}
			if (commitCacheHit.hasSignature) {
				this.state.signature.set(commitCacheHit.signature);
			} else {
				this.state.signature.set(undefined);
			}
		} else {
			// Cold-cache commit selection — paint the commit shell from the eager lite (built
			// from the graph row) so the metadata bar/header are visible at t≈0ms instead of
			// after the IPC roundtrip. WIP has no lite; multi-commit goes through fetchCompareDetails.
			// The subsequent `await commit.fetch` overwrites with the full payload (files/stats).
			if (!this.isWip(sha) && options?.commitLite?.sha === sha) {
				this.state.commit.set(options.commitLite);
			}
			this.state.autolinks.set(undefined);
			this.state.formattedMessage.set(undefined);
			this.state.autolinkedIssues.set(undefined);
			this.state.pullRequest.set(undefined);
			this.state.signature.set(undefined);
		}
		this.setGraphReachability(graphReachability);
		this.state.explain.set(undefined);
		this.state.searchContext.set(undefined);

		// Fire hasRemotes check in parallel with the main fetch
		void s.repository
			.hasRemotes(repoPath)
			.then(has => {
				if (this._lastFetchedKey === key) {
					this.state.hasRemotes.set(has);
				}
			})
			.catch(noop);

		// Fire search-context fetch in parallel — it drives match highlighting + filter button
		// in the embedded file trees. Skip for WIP (no graph SHA to look up) and skip when no
		// search is active in the graph (host would just return undefined — saves an RPC roundtrip
		// per click in the common no-search case).
		if (!this.isWip(sha) && options?.searchActive) {
			void s.graphInspect.getSearchContext(sha).then(ctx => {
				if (this._lastFetchedKey === key) {
					this.state.searchContext.set(ctx);
				}
			}, noop);
		}

		try {
			if (this.isWip(sha)) {
				// Don't eager-clear WIP enrichment — keep prior chips visible until either a cache
				// hit (in fetchWipBranchEnrichment) replaces them or the network fetch returns.
				// Avoids the flash-out → flash-in cycle on revisit. Loading flag is only set when
				// we know we don't have cached merge-target data (set in fetchWipBranchEnrichment).

				const cached = this.graphState?.getWipState(repoPath);
				// Seed through the same gate as every other writer: records the seeded revision (so a delayed older
				// push can't later apply over it). A cached payload OLDER than what's applied (an explicit refresh
				// advanced the panel past the cache) is a MISS, not a hit — it has to fall through to the fetch
				// below or nothing repaints and the panel keeps whatever the last selection left behind.
				if (cached != null && this.acceptWipRevision(cached.wip, repoPath)) {
					this.state.wip.set(cached.wip);
					this.rederiveDeferredDefaultScope(repoPath);
					if (this.state.activeMode.get() != null) {
						this.state.wipStale.set(true);
					}

					const branchName = cached.wip.branch?.name;
					if (branchName != null) {
						this.fetchWipBranchEnrichment(repoPath, branchName, enrichSignal);
					} else {
						this.state.wipMergeTargetLoading.set(false);
					}

					// Cache hit the entry can't fully vouch for — revalidate quietly in the background so the
					// panel converges without blocking the initial paint.
					this.revalidateWipIfStale(cached, repoPath, key, enrichSignal);
				} else {
					// Cache miss, or a cached payload older than what's already applied — block and fetch.
					await this.resources.wip.fetch(repoPath);

					if (this._lastFetchedKey !== key) return;

					if (this.resources.wip.status.get() === 'success') {
						const result = this.resources.wip.value.get();
						if (result != null) {
							const { wip } = result;
							// `resources.wip` is a shared slot and a superseded fetch resolves silently, so
							// reaching here proves only that SOMETHING succeeded — not that it was ours. Same
							// guard as the background revalidate; `acceptWipRevision` can't stand in for it,
							// since revisions are per-repo counters and comparing one repo's against another's
							// is meaningless.
							if (wip.repo?.path !== repoPath) return;
							// Drop if a newer WIP landed while this fetch was in flight.
							if (!this.acceptWipRevision(wip, repoPath)) return;

							this.state.wip.set(wip);
							this.rederiveDeferredDefaultScope(repoPath);
							// Authoritative host result (stats travel embedded as `wip.stats`) — reconciles every
							// mirror and leaves the entry live, so revisits don't re-buy a `git status`.
							this.graphState?.ingestWip(repoPath, wip);
							if (this.state.activeMode.get() != null) {
								this.state.wipStale.set(true);
							}

							const branchName = wip.branch?.name;
							if (branchName != null) {
								this.fetchWipBranchEnrichment(repoPath, branchName, enrichSignal);
							} else {
								this.state.wipMergeTargetLoading.set(false);
							}
						}
					} else {
						this.state.wipMergeTargetLoading.set(false);
					}
				}
			} else {
				// Every selection used to ask the host for the commit immediately, and the host answers by
				// running `git log` — so holding an arrow key spawned one subprocess per keypress, each
				// cancelled by the next a few ms after it had already started (measured: 20 spawns for 20
				// presses, 16 thrown away mid-flight). Let a burst settle first. The shell above already
				// painted from the eager lite, so only the authoritative payload (files/stats) waits, and a
				// superseded selection now costs no git work at all instead of a killed subprocess.
				if (!(await this.settleBeforeCommitFetch(key))) return;

				await this.resources.commit.fetch(repoPath, sha);

				if (this._lastFetchedKey !== key) return;

				if (this.resources.commit.status.get() === 'success') {
					const commit = this.resources.commit.value.get();
					// The graph already knows which refs reach this row and which branches live in sibling
					// worktrees, so a hit answers worktree-reachability with no git at all. A miss proves
					// nothing (the row's ref set is a lower bound), so it falls through to the deferred RPC.
					const knownReachable = this.isReachableFromSiblingWorktree(graphReachability);
					const next =
						commit != null ? withCachedEnrichment(commit, commitCacheHit?.commit, knownReachable) : commit;
					this.state.commit.set(next);
					if (next != null) {
						this._commitEnrichmentCache.update(`${sha}:${repoPath}`, { commit: next });
						this.fetchEnrichment(repoPath, sha, enrichSignal);
					}
				}
			}
		} catch {
			if (this._lastFetchedKey === key) {
				this.state.commit.set(undefined);
				this.state.wip.set(undefined);
				this.state.wipMergeTargetLoading.set(false);
			}
		}
	}

	private fetchEnrichment(repoPath: string, sha: string, signal: AbortSignal): void {
		const cacheKey = `${sha}:${repoPath}`;
		const isStash = this.state.commit.get()?.stashNumber != null;

		fetchCommitEnrichment(
			this.services,
			this.resources.commit,
			signal,
			{
				repoPath: repoPath,
				sha: sha,
				isStash: isStash,
				isUncommitted: this.isWip(sha),
				autolinksEnabled: this.state.autolinksEnabled.get(),
				avatarsEnabled: this.state.preferences.get()?.avatars ?? true,
			},
			{
				setBasicAutolinks: (autolinks, formattedMessage) => {
					this._commitEnrichmentCache.update(cacheKey, {
						autolinks: autolinks,
						formattedMessage: formattedMessage,
					});
					this.state.autolinks.set(autolinks);
					this.state.formattedMessage.set(formattedMessage);
				},
				setEnrichedAutolinks: (issues, formattedMessage) => {
					this._commitEnrichmentCache.update(cacheKey, {
						autolinkedIssues: issues,
						formattedMessage: formattedMessage,
					});
					this.state.autolinkedIssues.set(issues);
					this.state.formattedMessage.set(formattedMessage);
				},
				setPullRequest: pr => {
					this._commitEnrichmentCache.update(cacheKey, { pullRequest: pr, hasPullRequest: true });
					this.state.pullRequest.set(pr);
				},
				setSignature: sig => {
					this._commitEnrichmentCache.update(cacheKey, { signature: sig, hasSignature: true });
					this.state.signature.set(sig);
				},
				setAvatars: avatars => this.patchCommit(cacheKey, sha, repoPath, c => applyAvatars(c, avatars)),
				setReachableFromOtherWorktrees: reachable =>
					this.patchCommit(cacheKey, sha, repoPath, c => applyReachableFromOtherWorktrees(c, reachable)),
			},
		);
	}

	/**
	 * Applies a late-arriving enrichment onto the commit already in state (and its cache shell), so every
	 * consumer of `CommitDetails` — header, popover, compare pole cards, file contexts — upgrades at once.
	 * Returning the same object from `patch` is a no-op: the identical-value case (the common one) must
	 * not write, or it re-renders for nothing. Spreading preserves the `files` array identity, so the file
	 * tree never rebuilds off an avatar patch.
	 */
	private patchCommit(
		cacheKey: string,
		sha: string,
		repoPath: string,
		patch: (commit: CommitDetails) => CommitDetails,
	): void {
		const current = this.state.commit.get();
		// A newer selection already replaced the commit — drop the stale enrichment.
		if (current == null || current.sha !== sha || current.repoPath !== repoPath) return;

		const next = patch(current);
		if (next === current) return;

		this.state.commit.set(next);
		this._commitEnrichmentCache.update(cacheKey, { commit: next });
	}

	/**
	 * True when the row's reachable refs include a branch that's checked out in a sibling worktree — which
	 * means the commit is an ancestor of that worktree's HEAD, since a checked-out branch's tip IS its HEAD.
	 * Only a positive is sound: the graph's ref set is a documented lower bound (`partial`), and detached
	 * worktrees contribute no branch at all, so `undefined` means "ask git", not "no".
	 */
	private isReachableFromSiblingWorktree(reachability: GitCommitReachability | undefined): true | undefined {
		const branches = this.graphState?.worktreeBranches;
		if (!branches?.length || !reachability?.refs.length) return undefined;

		const siblings = new Set(branches);
		const reachable = reachability.refs.some(r => r.refType === 'branch' && !r.remote && siblings.has(r.name));
		return reachable ? true : undefined;
	}

	private fetchWipBranchEnrichment(repoPath: string, branchName: string, signal: AbortSignal): void {
		const s = this.services;
		const cacheKey = `${branchName}:${repoPath}`;
		let cached = this._wipEnrichmentCache.get(cacheKey);
		// Computed for another tip (a commit, pull or reset since), so it can't vouch for this one
		const tipSha = this.getWipBranchTipSha(repoPath, branchName);
		if (cached?.tipSha != null && tipSha != null && cached.tipSha !== tipSha) {
			this._wipEnrichmentCache.delete(cacheKey);
			cached = undefined;
		}

		// Hydrate from cache synchronously so chips are visible immediately. Partial-entry safety:
		// each field hydrates from cache *or* explicitly clears (arrays) / falls back to "loading"
		// (mergeTarget) — never leaves a prior-branch value visible because some fields happened
		// to be cached and others didn't. We still kick off the network refresh below to keep the
		// data fresh — the cache provides instant continuity, the fetch provides eventual consistency.
		if (cached != null) {
			// Arrays — undefined in cache means "haven't fetched / got cleared", so clear state too.
			this.state.wipAutolinks.set(cached.autolinks);
			this.state.wipIssues.set(cached.issues);
			// MergeTarget — undefined is a valid resolved value, so use the sentinel to distinguish.
			if (cached.hasMergeTarget) {
				this.state.wipMergeTarget.set(cached.mergeTarget);
				this.state.wipMergeTargetLoading.set(false);
			} else {
				this.state.wipMergeTarget.set(undefined);
				this.state.wipMergeTargetLoading.set(true);
			}
			// PullRequest — same sentinel convention as mergeTarget.
			if (cached.hasPullRequest) {
				this.state.wipPullRequest.set(cached.pullRequest);
				this.state.wipPullRequestLoading.set(false);
			} else {
				this.state.wipPullRequest.set(undefined);
				this.state.wipPullRequestLoading.set(true);
			}
		} else {
			// First visit to this branch — clear any prior-branch values and show loading.
			this.state.wipAutolinks.set(undefined);
			this.state.wipIssues.set(undefined);
			this.state.wipMergeTarget.set(undefined);
			this.state.wipMergeTargetLoading.set(true);
			this.state.wipPullRequest.set(undefined);
			this.state.wipPullRequestLoading.set(true);
		}

		// Single RPC, three deferred legs. The outer Promise resolves once the host has the
		// branch + worktree-aware shape (cheap); each leg below settles on its own roundtrip
		// so autolinks/issues don't wait on the slower mergeTargetStatus integration call.
		// Belt-and-suspenders: clear the spinner if the merge-target leg hasn't settled in 10s.
		// Set up before the outer .then so it covers the outer-rejection path too. The host
		// already times out the PR-based merge-target lookup at 5s — this is a final safety
		// net for transport stalls or future regressions in uncancellable subcalls.
		const maxWaitTimer = setTimeout(() => {
			if (signal.aborted) return;

			this.state.wipMergeTargetLoading.set(false);
		}, 10_000);

		void s.branches.getBranchEnrichment(repoPath, branchName, signal).then(
			enrichmentGuard(this.resources.wip, enrichment => {
				if (signal.aborted) return;
				if (enrichment == null) {
					clearTimeout(maxWaitTimer);
					this.state.wipMergeTargetLoading.set(false);
					this.state.wipPullRequestLoading.set(false);
					this.keepCheckingShownQueuedPullRequest(repoPath, branchName, signal);
					return;
				}

				// Every leg below is stored against the tip the host read the branch at
				this._wipEnrichmentCache.update(cacheKey, { tipSha: enrichment.branch.reference.sha });

				void enrichment.autolinks.then(
					enrichmentGuard(this.resources.wip, autolinks => {
						if (signal.aborted) return;

						this._wipEnrichmentCache.update(cacheKey, { autolinks: autolinks });
						this.state.wipAutolinks.set(autolinks);
					}),
					noopUnlessReal,
				);

				void enrichment.issues.then(
					enrichmentGuard(this.resources.wip, issues => {
						if (signal.aborted) return;

						this._wipEnrichmentCache.update(cacheKey, { issues: issues });
						this.state.wipIssues.set(issues);
					}),
					noopUnlessReal,
				);

				void enrichment.mergeTargetStatus
					.then(
						enrichmentGuard(this.resources.wip, mergeTarget => {
							if (signal.aborted) return;

							const status: BranchMergeTargetStatus = {
								branch: enrichment.branch,
								mergeTarget: mergeTarget,
							};
							this._wipEnrichmentCache.update(cacheKey, {
								mergeTarget: status,
								hasMergeTarget: true,
							});
							this.state.wipMergeTarget.set(status);
						}),
						noopUnlessReal,
					)
					.finally(() => {
						clearTimeout(maxWaitTimer);
						// Always clear the loading flag for THIS batch unless a newer batch has
						// taken over (signaled by abort). Without the abort gate, the prior
						// `guard()`-wrapped clear would skip on stale generations and leave the
						// flag stuck at `true`.
						if (signal.aborted) return;

						this.state.wipMergeTargetLoading.set(false);
					});

				void enrichment.pullRequest
					.then(
						enrichmentGuard(this.resources.wip, pr => {
							if (signal.aborted) return;

							this._wipEnrichmentCache.update(cacheKey, {
								pullRequest: pr,
								hasPullRequest: true,
							});
							this.state.wipPullRequest.set(pr);
							this.scheduleQueuedPullRequestRecheck(repoPath, branchName, pr, signal);
						}),
						(e: unknown) => {
							this.keepCheckingShownQueuedPullRequest(repoPath, branchName, signal);
							noopUnlessReal(e);
						},
					)
					.finally(() => {
						if (signal.aborted) return;

						this.state.wipPullRequestLoading.set(false);
					});
			}),
			(e: unknown) => {
				clearTimeout(maxWaitTimer);
				if (!signal.aborted) {
					this.state.wipMergeTargetLoading.set(false);
					this.state.wipPullRequestLoading.set(false);
					this.keepCheckingShownQueuedPullRequest(repoPath, branchName, signal);
				}
				noopUnlessReal(e);
			},
		);
	}

	/**
	 * A pull request leaves its merge queue (merged, or removed) on the provider, with nothing local to notice it —
	 * and the enrichment above only re-runs on a selection or branch change. Left alone, a WIP pane open on a queued
	 * pull request would keep withholding branch actions indefinitely. So while it's queued, ask again once the
	 * host's cached copy has expired, for as long as this selection's enrichment stays current (`signal`). The wait
	 * only counts while the Graph is visible (see {@link PausableRecheckTimer}).
	 */
	private scheduleQueuedPullRequestRecheck(
		repoPath: string,
		branchName: string,
		pr: OverviewBranchPullRequest | undefined,
		signal: AbortSignal,
	): void {
		if (signal.aborted || this._disposed || !isPullRequestQueued(pr)) {
			this._queuedPullRequestRecheck.cancel();
			return;
		}

		this._queuedPullRequestRecheck.schedule(
			() => this.refreshQueuedPullRequest(repoPath, branchName, signal),
			signal,
		);
	}

	/** After a failed or empty fetch, keep the recheck going if what's on screen (e.g. hydrated from cache) is still
	 *  a queued pull request — otherwise it would stay on screen, holding branch actions, with nothing to clear it. */
	private keepCheckingShownQueuedPullRequest(repoPath: string, branchName: string, signal: AbortSignal): void {
		if (signal.aborted) return;

		this.scheduleQueuedPullRequestRecheck(repoPath, branchName, this.state.wipPullRequest.get(), signal);
	}

	/** Re-asks for just the branch's pull request — not the whole enrichment, whose merge-target leg (ahead/behind,
	 *  merged status, conflict simulation), autolinks and issues don't change while the queue holds the branch. */
	private refreshQueuedPullRequest(repoPath: string, branchName: string, signal: AbortSignal): void {
		if (signal.aborted || this._disposed) return;

		const cacheKey = `${branchName}:${repoPath}`;
		const settle = (refreshed: PromiseSettledResult<OverviewBranchPullRequest | undefined>): void => {
			if (signal.aborted || this._disposed) return;

			const shown = this.state.wipPullRequest.get();
			const pr = refreshed.status === 'fulfilled' ? refreshed.value : undefined;
			switch (getQueuedPullRequestRefreshOutcome(shown, refreshed)) {
				case 'still-queued':
					this._wipEnrichmentCache.update(cacheKey, { pullRequest: pr, hasPullRequest: true });
					this.state.wipPullRequest.set(pr);
					this.scheduleQueuedPullRequestRecheck(repoPath, branchName, pr, signal);
					break;
				case 'left-queue':
					this._wipEnrichmentCache.update(cacheKey, { pullRequest: pr, hasPullRequest: true });
					this.state.wipPullRequest.set(pr);
					// Leaving the queue usually means the branch merged, so the merge-target status (and the actions
					// it drives) is stale too — run the full enrichment once to catch it up. It hydrates from the
					// cache entry just updated, so nothing flashes back to loading.
					this.fetchWipBranchEnrichment(repoPath, branchName, signal);
					break;
				case 'retry':
					this.scheduleQueuedPullRequestRecheck(repoPath, branchName, shown, signal);
					break;
				case 'stop':
					break;
			}
		};

		void this.services.branches.getBranchPullRequest(repoPath, branchName, signal, { fresh: true }).then(
			pr => settle({ status: 'fulfilled', value: pr }),
			(e: unknown) => {
				noopUnlessReal(e);
				settle({ status: 'rejected', reason: e });
			},
		);
	}

	/**
	 * Re-reads the WIP branch's pull request after a Graph action changed it on the provider — adding it to or
	 * removing it from its merge queue, or merging it. Nothing local changes, so the enrichment wouldn't re-run on its
	 * own, and the queued recheck only runs for a pull request already shown as queued: without this, a pull request
	 * just queued from its sheet keeps offering Rebase, Merge and Recompose here. A no-op unless it's the one shown.
	 */
	refreshWipPullRequest(number: string): void {
		if (this._disposed || this.state.wipPullRequest.get()?.number !== number) return;

		const wip = this.state.wip.get();
		const branchName = wip?.branch?.name;
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		const signal = this._enrichmentController?.signal;
		if (!branchName || !repoPath || signal == null || signal.aborted) return;

		void this.services.branches.getBranchPullRequest(repoPath, branchName, signal, { fresh: true }).then(pr => {
			if (signal.aborted || this._disposed) return;

			this._wipEnrichmentCache.update(`${branchName}:${repoPath}`, { pullRequest: pr, hasPullRequest: true });
			this.state.wipPullRequest.set(pr);
			if (pr?.state === 'opened') {
				this.scheduleQueuedPullRequestRecheck(repoPath, branchName, pr, signal);
				return;
			}

			// Merged (or gone with its head branch): the merge-target status and the actions it drives are stale too
			this.fetchWipBranchEnrichment(repoPath, branchName, signal);
		}, noopUnlessReal);
	}

	/**
	 * Open a pull request in the Pull Request sidebar view by `(repoPath, id, providerId)`.
	 *
	 * When all three are present, the host resolves the PR by id via the matching integration —
	 * unambiguous regardless of which branch/worktree is currently checked out. Falls back to
	 * the WIP branch's PR when no id/providerId are passed (legacy behavior; used by callers
	 * that don't yet have id/provider context).
	 */
	openPullRequestDetails(id?: string, providerId?: string): void {
		const wip = this.state.wip.get();
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		if (!repoPath) return;

		prActions.openPullRequestDetails(this.services.pullRequests, repoPath, id ?? '', providerId ?? '');
	}

	/** Re-fetch WIP branch enrichment in response to out-of-band git-config changes. */
	refreshWipBranchEnrichment(): void {
		const wip = this.state.wip.get();
		const branchName = wip?.branch?.name;
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		if (!branchName || !repoPath) return;

		// Revalidates in place: the cached values stay shown (unless computed for another tip) until the fresh ones
		// land, so a refresh doesn't flash the merge target through loading. A merge-target change drops the entry
		// instead — see `onMergeTargetsChanged`.
		this.fetchWipBranchEnrichment(repoPath, branchName, this.resetEnrichment());
	}

	/**
	 * Drops the cached enrichment of the branches whose merge targets changed (`undefined` is every branch), whether or
	 * not the WIP is shown, and refetches the WIP's when `wipShown` and it's one of them.
	 */
	onMergeTargetsChanged(refs: readonly string[] | undefined, wipShown: boolean): void {
		const matches = (branchName: string): boolean => refs == null || refs.includes(branchName);

		// Keys are `${branchName}:${repoPath}`, and a branch name can't contain a `:`
		for (const key of [...this._wipEnrichmentCache.keys()]) {
			if (matches(key.slice(0, key.indexOf(':')))) {
				this._wipEnrichmentCache.delete(key);
			}
		}

		const wip = this.state.wip.get();
		const branchName = wip?.branch?.name;
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		if (!wipShown || !branchName || !repoPath || !matches(branchName)) return;

		this.fetchWipBranchEnrichment(repoPath, branchName, this.resetEnrichment());
	}

	/** The WIP branch's tip, when the shown WIP is `branchName`'s in `repoPath` */
	private getWipBranchTipSha(repoPath: string, branchName: string): string | undefined {
		const wip = this.state.wip.get();
		if (wip?.branch?.name !== branchName || (wip.repo?.path ?? wip.branch.repoPath) !== repoPath) return undefined;

		return wip.branch.reference?.sha;
	}

	async removeAssociatedIssue(entityId: string): Promise<void> {
		const wip = this.state.wip.get();
		const branchName = wip?.branch?.name;
		const repoPath = wip?.repo?.path ?? wip?.branch?.repoPath;
		if (!branchName || !repoPath) return;

		// Optimistic update — remove locally so the chip disappears immediately.
		// Real reconciliation happens via the onRepositoryChanged (gkConfig) subscription
		// that re-fires fetchWipBranchEnrichment when the git config write lands.
		const previous = this.state.wipIssues.get();
		const cacheKey = `${branchName}:${repoPath}`;
		const previousCache = this._wipEnrichmentCache.get(cacheKey);
		if (previous?.length) {
			const next = previous.filter(i => i.entityId !== entityId);
			this.state.wipIssues.set(next);
			this._wipEnrichmentCache.update(cacheKey, { issues: next });
		}

		try {
			await this.services.branches.removeAssociatedIssue(repoPath, branchName, entityId);
		} catch {
			// Revert the optimistic update on failure; the gkConfig event won't fire.
			this.state.wipIssues.set(previous);
			if (previousCache !== undefined) {
				this._wipEnrichmentCache.set(cacheKey, previousCache);
			}
		}
	}

	setGraphReachability(graphReachability: GitCommitReachability | undefined): void {
		// KEEP: undefined means unknown, not empty — only a known-empty set may render as "Unreachable"
		this.state.reachability.set(graphReachability);
		this.state.reachabilityState.set(
			graphReachability != null ? 'loaded' : this.graphState?.hasReachability === false ? 'unavailable' : 'idle',
		);
	}

	adoptLateGraphReachability(sha: string, repoPath: string, graphReachability: GitCommitReachability): void {
		if (this._lastFetchedKey !== `${sha}:${repoPath}`) return;

		const state = this.state.reachabilityState.get();
		if (state !== 'idle' && state !== 'unavailable') return;

		this.setGraphReachability(graphReachability);
	}

	async loadReachability(): Promise<void> {
		const commit = this.state.commit.get();
		if (!commit) return;

		this.state.reachabilityState.set('loading');
		const start = performance.now();
		try {
			const result = await this.services.repository.getCommitReachability(commit.repoPath, commit.sha);
			this.state.reachability.set(result);
			this.state.reachabilityState.set('loaded');
			this.sendTelemetryEvent('graphDetails/reachability/loaded', {
				'refs.count': result?.refs?.length ?? 0,
				duration: performance.now() - start,
			});
		} catch (ex) {
			this.state.reachabilityState.set('error');
			this.sendTelemetryEvent('graphDetails/reachability/failed', {
				duration: performance.now() - start,
				'failed.reason': 'unknown',
				'failed.error': ex instanceof Error ? ex.message : String(ex),
			});
		}
	}

	refreshReachability(): void {
		this.state.reachability.set(undefined);
		this.state.reachabilityState.set('idle');
		void this.loadReachability();
	}

	async explainCommit(prompt?: string): Promise<void> {
		const commit = this.state.commit.get();
		if (!commit) return;

		const hasCustomPrompt = (prompt?.length ?? 0) > 0;
		const isStash = commit.stashNumber != null;
		const telemetryData = { hasCustomPrompt: hasCustomPrompt, isStash: isStash };
		this.sendTelemetryEvent('graphDetails/commit/explain', telemetryData);

		try {
			const result = await this.services.graphInspect.explainCommit(commit.repoPath, commit.sha, prompt);
			const isStale = this.state.commit.get()?.sha !== commit.sha;

			if ('error' in result && result.error) {
				if (!isStale) {
					this.state.explain.set({ error: result.error });
				}
				this.sendTelemetryEvent('graphDetails/commit/explain/failed', telemetryData);
			} else if ('result' in result && result.result) {
				if (!isStale) {
					this.state.explain.set({ result: result.result });
				}
				this.sendTelemetryEvent('graphDetails/commit/explain/completed', telemetryData);
			}
		} catch {
			if (this.state.commit.get()?.sha !== commit.sha) {
				this.sendTelemetryEvent('graphDetails/commit/explain/failed', telemetryData);
				return;
			}

			this.state.explain.set({ error: { message: l10n.t('Failed to explain commit') } });
			this.sendTelemetryEvent('graphDetails/commit/explain/failed', telemetryData);
		}
	}

	async fetchCompareDetails(
		shas: string[] | undefined,
		repoPath: string | undefined,
		commitLites?: Record<string, CommitDetails>,
	): Promise<void> {
		const swapped = this.state.swapped.get();
		const fromSha = this.fromSha(shas, swapped);
		const toSha = this.toSha(shas, swapped);

		const key = `compare:${fromSha}:${toSha}:${repoPath}`;
		if (key === this._lastFetchedKey) return;

		// New selection — abort any in-flight enrichment from a prior selection.
		const enrichSignal = this.resetEnrichment();

		if (!fromSha || !toSha || !repoPath) {
			this.clearCompareCore();
			this._lastFetchedKey = undefined;
			return;
		}

		// Same clear-then-seed sequence as `fetchDetails` — the eager `commitFrom`/`commitTo` lite paint
		// below is seeding, so the switch has to be cleared ahead of it.
		this.resetRepoScopedStateOnSwitch(repoPath);

		this._lastFetchedKey = key;
		this._lastFetchedRepoPath = repoPath;
		this.clearCompareEnrichment();
		// Search context only applies in single-commit selection — clear on entering compare.
		this.state.searchContext.set(undefined);

		try {
			const comparePromise = this.resources.compare.fetch(repoPath, fromSha, toSha);

			// Reuse cached commit shells (populated by single-commit visits) to skip the
			// two getCommit IPC roundtrips when we've seen these shas before. Saves ~30ms each
			// and avoids re-serializing two ~40KB payloads.
			const cachedFrom = this._commitEnrichmentCache.get(`${fromSha}:${repoPath}`)?.commit;
			const cachedTo = this._commitEnrichmentCache.get(`${toSha}:${repoPath}`)?.commit;

			// Cold-cache fallback: paint commit shells from the eager lites (built from graph row data)
			// so commitFrom/commitTo are visible at t≈0ms. The subsequent `await getCommit` IPCs still
			// fire to fetch the full data (files/stats) — but the synchronous set means the panel can
			// render the metadata immediately instead of waiting for the await to settle.
			const liteFrom = commitLites?.[fromSha];
			const liteTo = commitLites?.[toSha];
			if (cachedFrom == null && liteFrom?.sha === fromSha) {
				this.state.commitFrom.set(liteFrom);
			}
			if (cachedTo == null && liteTo?.sha === toSha) {
				this.state.commitTo.set(liteTo);
			}

			const fromPromise: Promise<CommitDetails | undefined> =
				cachedFrom != null
					? Promise.resolve(cachedFrom)
					: this.services.graphInspect.getCommit(repoPath, fromSha, enrichSignal);
			const toPromise: Promise<CommitDetails | undefined> =
				cachedTo != null
					? Promise.resolve(cachedTo)
					: this.services.graphInspect.getCommit(repoPath, toSha, enrichSignal);

			const [commitFrom, commitTo] = await Promise.all([fromPromise, toPromise, comparePromise]);

			if (this._lastFetchedKey !== key) return;

			this.state.commitFrom.set(commitFrom);
			this.state.commitTo.set(commitTo);

			// Write fresh shells back into the single-commit cache so future single-commit
			// visits (or repeat compare visits) skip the IPC.
			if (commitFrom != null && cachedFrom == null) {
				this._commitEnrichmentCache.update(`${fromSha}:${repoPath}`, { commit: commitFrom });
			}
			if (commitTo != null && cachedTo == null) {
				this._commitEnrichmentCache.update(`${toSha}:${repoPath}`, { commit: commitTo });
			}

			if (this.resources.compare.status.get() === 'success') {
				const diff = this.resources.compare.value.get();
				this.state.compareFiles.set(diff?.files);
				this.state.compareStats.set(diff?.stats);
				this.state.compareBetweenCount.set(diff?.commitCount);
			}

			this.fetchCompareEnrichment(repoPath, fromSha, toSha, enrichSignal);
		} catch {
			if (this._lastFetchedKey === key) {
				this.clearCompareCore();
			}
		}
	}

	private fetchCompareEnrichment(repoPath: string, fromSha: string, toSha: string, signal: AbortSignal): void {
		const s = this.services;

		// Reuse signatures from the single-commit cache when present (`hasSignature: true` means
		// we've previously resolved this sha's signature, even if the value is `undefined` —
		// signatures are immutable per-sha, so the cached value is authoritative).
		const cachedFromEntry = this._commitEnrichmentCache.get(`${fromSha}:${repoPath}`);
		const cachedToEntry = this._commitEnrichmentCache.get(`${toSha}:${repoPath}`);

		if (cachedFromEntry?.hasSignature) {
			this.state.signatureFrom.set(cachedFromEntry.signature);
		} else {
			guardedEnrich(
				this.resources.compare,
				signal,
				() => s.repository.getCommitSignature(repoPath, fromSha, signal),
				sig => {
					this._commitEnrichmentCache.update(`${fromSha}:${repoPath}`, {
						signature: sig,
						hasSignature: true,
					});
					this.state.signatureFrom.set(sig);
				},
			);
		}

		if (cachedToEntry?.hasSignature) {
			this.state.signatureTo.set(cachedToEntry.signature);
		} else {
			guardedEnrich(
				this.resources.compare,
				signal,
				() => s.repository.getCommitSignature(repoPath, toSha, signal),
				sig => {
					this._commitEnrichmentCache.update(`${toSha}:${repoPath}`, { signature: sig, hasSignature: true });
					this.state.signatureTo.set(sig);
				},
			);
		}

		if (!this.state.autolinksEnabled.get()) return;

		// Range-based — covers every commit in `from..to`, not just the user's explicit shas
		// (which can be a subset of the range when commits are picked individually with
		// cmd/ctrl-click rather than as a contiguous shift-click range).
		const gen = this.resources.compare.generationId.get();
		this.state.compareAutolinksLoading.set(true);
		void s.autolinks
			.getAutolinksForCompareRange(repoPath, fromSha, toSha, signal)
			.then(
				enrichmentGuard(this.resources.compare, autolinks => {
					if (signal.aborted) return;

					this.state.compareAutolinks.set(autolinks.length > 0 ? autolinks : undefined);
				}),
				noopUnlessReal,
			)
			.finally(() => {
				// Only clear the loading flag for THIS batch — a newer fetch (signaled via abort
				// or generation bump) has already taken over and reset the flag through
				// clearCompareEnrichment, so we'd otherwise stomp on its in-flight state.
				if (signal.aborted) return;
				if (this.resources.compare.generationId.get() !== gen) return;

				this.state.compareAutolinksLoading.set(false);
			});
	}

	async enrichAutolinks(repoPath: string, fromSha: string, toSha: string): Promise<void> {
		const gen = this.resources.compare.generationId.get();
		const signal = this._enrichmentController?.signal;
		this.state.compareEnrichmentLoading.set(true);

		try {
			const items = await this.services.autolinks.enrichAutolinksForCompareRange(
				repoPath,
				fromSha,
				toSha,
				signal,
			);
			if (this.resources.compare.generationId.get() !== gen) return;

			this.state.compareEnrichedItems.set(items);
		} catch (ex) {
			// Expected on navigation-away aborts — leave state alone for retry on real failures.
			if (!isAbortError(ex)) {
				// Leave undefined so the enrich button remains visible for retry
			}
		} finally {
			if (this.resources.compare.generationId.get() === gen) {
				this.state.compareEnrichmentLoading.set(false);
			}
		}
	}

	swap(shas: string[] | undefined): void {
		this.state.swapped.set(!this.state.swapped.get());

		// Swap cached commit/signature data in-place
		const tmpCommit = this.state.commitFrom.get();
		this.state.commitFrom.set(this.state.commitTo.get());
		this.state.commitTo.set(tmpCommit);

		const tmpSig = this.state.signatureFrom.get();
		this.state.signatureFrom.set(this.state.signatureTo.get());
		this.state.signatureTo.set(tmpSig);

		// Only re-fetch the diff (direction-dependent)
		void this.fetchSwappedDiff(shas);
	}

	private async fetchSwappedDiff(shas: string[] | undefined): Promise<void> {
		const swapped = this.state.swapped.get();
		const fromSha = this.fromSha(shas, swapped);
		const toSha = this.toSha(shas, swapped);
		const repoPath = this.state.commitFrom.get()?.repoPath;

		if (!fromSha || !toSha || !repoPath) return;

		const key = `compare:${fromSha}:${toSha}:${repoPath}`;
		this._lastFetchedKey = key;

		await this.resources.compare.fetch(repoPath, fromSha, toSha);

		if (this._lastFetchedKey !== key) return;

		if (this.resources.compare.status.get() === 'success') {
			const diff = this.resources.compare.value.get();
			this.state.compareFiles.set(diff?.files);
			this.state.compareStats.set(diff?.stats);
		}
	}

	compareExplain(shas: string[] | undefined, repoPath: string | undefined, prompt?: string): void {
		const swapped = this.state.swapped.get();
		const fromSha = this.fromSha(shas, swapped);
		const toSha = this.toSha(shas, swapped);
		if (!fromSha || !toSha || !repoPath) return;

		const telemetryData = {
			variant: 'compare' as const,
			hasCustomPrompt: (prompt?.length ?? 0) > 0,
			tab: undefined as 'all' | 'ahead' | 'behind' | undefined,
			includeWorkingTree: false,
		};
		this.sendTelemetryEvent('graphDetails/compare/explain', telemetryData);
		this.state.compareExplainBusy.set(true);
		void this.services.graphInspect
			.explainCompare(repoPath, fromSha, toSha, prompt)
			.then(
				result => {
					if ('error' in result && result.error) {
						this.sendTelemetryEvent('graphDetails/compare/explain/failed', telemetryData);
					} else {
						this.sendTelemetryEvent('graphDetails/compare/explain/completed', telemetryData);
					}
				},
				() => this.sendTelemetryEvent('graphDetails/compare/explain/failed', telemetryData),
			)
			.finally(() => {
				this.state.compareExplainBusy.set(false);
			});
	}

	compareGenerateChangelog(shas: string[] | undefined, repoPath: string | undefined): void {
		const swapped = this.state.swapped.get();
		const fromSha = this.fromSha(shas, swapped);
		const toSha = this.toSha(shas, swapped);
		if (!fromSha || !toSha || !repoPath) return;

		this.sendTelemetryEvent('graphDetails/compare/generateChangelog', {
			variant: 'compare',
			tab: undefined,
			includeWorkingTree: false,
		});
		this.state.compareGenerateChangelogBusy.set(true);
		void this.services.graphInspect.generateChangelogCompare(repoPath, fromSha, toSha).finally(() => {
			this.state.compareGenerateChangelogBusy.set(false);
		});
	}

	/** Tab-aware (from, to) for compare-mode AI actions. Host treats the first ref as the BASE
	 *  and the second as the HEAD. In compare-mode state, `leftRef` is the Base (older / "from")
	 *  and `rightRef` is the Compare (newer / "to" / branch tip) — so the All Files / Ahead
	 *  direction maps to `(leftRef → rightRef)`, and Behind is the inverse. Mirrors
	 *  `getActiveTabRefs()` on the panel side, keeping the AI's diff direction aligned with what
	 *  the user is looking at on each tab. */
	private getCompareAIRefs(): { fromRef: string; toRef: string } | undefined {
		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!leftRef || !rightRef) return undefined;

		const reverse = this.state.branchCompareActiveTab.get() === 'behind';
		return { fromRef: reverse ? rightRef : leftRef, toRef: reverse ? leftRef : rightRef };
	}

	branchCompareExplain(repoPath: string | undefined, prompt?: string): void {
		const refs = this.getCompareAIRefs();
		if (!repoPath || !refs) return;

		const telemetryData = {
			variant: 'branchCompare' as const,
			hasCustomPrompt: (prompt?.length ?? 0) > 0,
			tab: this.state.branchCompareActiveTab.get(),
			includeWorkingTree: this.state.branchCompareIncludeWorkingTree.get(),
		};
		this.sendTelemetryEvent('graphDetails/compare/explain', telemetryData);
		this.state.compareExplainBusy.set(true);
		void this.services.graphInspect
			.explainCompare(repoPath, refs.fromRef, refs.toRef, prompt)
			.then(
				result => {
					if ('error' in result && result.error) {
						this.sendTelemetryEvent('graphDetails/compare/explain/failed', telemetryData);
					} else {
						this.sendTelemetryEvent('graphDetails/compare/explain/completed', telemetryData);
					}
				},
				() => this.sendTelemetryEvent('graphDetails/compare/explain/failed', telemetryData),
			)
			.finally(() => {
				this.state.compareExplainBusy.set(false);
			});
	}

	branchCompareGenerateChangelog(repoPath: string | undefined): void {
		const refs = this.getCompareAIRefs();
		if (!repoPath || !refs) return;

		this.sendTelemetryEvent('graphDetails/compare/generateChangelog', {
			variant: 'branchCompare',
			tab: this.state.branchCompareActiveTab.get(),
			includeWorkingTree: this.state.branchCompareIncludeWorkingTree.get(),
		});
		this.state.compareGenerateChangelogBusy.set(true);
		void this.services.graphInspect.generateChangelogCompare(repoPath, refs.fromRef, refs.toRef).finally(() => {
			this.state.compareGenerateChangelogBusy.set(false);
		});
	}

	async initCompareDefaults(repoPath: string | undefined, branchName?: string): Promise<void> {
		if (!repoPath) return;

		// The merge target is the BASE (what the Compare branch is being measured against), so it
		// seeds `leftRef` (Base) — not `rightRef`. The `rightRef` (Compare) is seeded separately
		// by the workflow controller from the active selection (wip / commit / multi-commit pivot).
		const defaultRef = await this.services.graphInspect.getMergeTargetComparisonRef(repoPath, branchName);
		this.state.branchCompareLeftRef.set(defaultRef ?? 'main');
		this.state.branchCompareLeftRefType.set('branch');
		this.clearBranchCompareEnrichmentCaches();
		void this.refreshCompare(repoPath);
	}

	/**
	 * Refresh on a comparison-identity change (refs / wip / initial entry). Triggers Phase 1
	 * (summary) immediately, and Phase 2 (active side's commits + files) only if the user is
	 * already sitting on Ahead or Behind. The 'all' tab has all the data it needs from Phase 1.
	 */
	async refreshCompare(repoPath: string | undefined): Promise<void> {
		this.state.branchCompareStale.set(false);
		await this.fetchCompareSummary(repoPath);
		const tab = this.state.branchCompareActiveTab.get();
		if (tab === 'ahead' || tab === 'behind') {
			void this.fetchCompareSide(repoPath, tab);
		}
	}

	refreshBranchCompare(repoPath: string | undefined): void {
		this.state.branchCompareStale.set(false);
		for (const side of compareSides) {
			this.state.branchCompareLoadedBySide[side].set(false);
			this.state.branchCompareHasMoreBySide[side].set(false);
			this.state.branchCompareLimitBySide[side].set(100);
		}
		this.state.branchCompareSelectedCommitShaByTab.set(new Map());
		this.clearBranchCompareEnrichmentCaches();
		void this.refreshCompare(repoPath);
	}

	markBranchCompareStale(): void {
		const compareOpen = this.state.comparePresentation.get() !== 'closed';
		if (!compareOpen || !this.state.branchCompareIncludeWorkingTree.get()) return;

		this.state.branchCompareStale.set(true);
	}

	/** Phase 1 — counts + the All Files diff. Cheap, runs on every comparison-identity change. */
	async fetchCompareSummary(repoPath: string | undefined): Promise<void> {
		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!repoPath || !leftRef || !rightRef) return;

		const options: BranchComparisonOptions = {
			includeWorkingTree: this.state.branchCompareIncludeWorkingTree.get(),
		};
		const identityKey = this.getBranchCompareIdentityKey(repoPath);

		await this.resources.branchCompareSummary.fetch(repoPath, leftRef, rightRef, options);
		if (identityKey == null || this.getBranchCompareIdentityKey(repoPath) !== identityKey) return;

		if (this.resources.branchCompareSummary.status.get() !== 'success') return;

		const result = this.resources.branchCompareSummary.value.get();
		if (!result) {
			this.clearBranchCompareData();
			return;
		}

		// Invalidate per-side loaded flags when the count changed since the last summary fetch —
		// re-running the summary (e.g. after a commit, fetch, or rebase landed) may show new
		// commits on a side, and `fetchCompareSideIfNeeded` short-circuits on `loaded=true`, so
		// without this the side's commit list and contributors view would stay stale until the
		// user manually refreshed. Identity-change paths (`changeCompareRef`, `swapCompareRefs`,
		// `closeCompare`, etc.) already clear `loaded` themselves; this only catches in-place
		// data changes for the same comparison identity.
		const prevAhead = this.state.branchCompareAheadCount.get();
		const prevBehind = this.state.branchCompareBehindCount.get();
		this.state.branchCompareAheadCount.set(result.aheadCount);
		this.state.branchCompareBehindCount.set(result.behindCount);
		this.state.branchCompareAllFiles.set(result.allFiles.slice());
		this.state.branchCompareAllFilesCount.set(result.allFilesCount);
		this.state.branchCompareRightRefWorktreePath.set(result.rightRefWorktreePath);
		this.state.branchCompareMergeBase.set(result.mergeBase);

		if (result.aheadCount !== prevAhead && this.state.branchCompareLoadedBySide.ahead.get()) {
			this.state.branchCompareLoadedBySide.ahead.set(false);
			// Per-scope enrichment caches are keyed by the (now-stale) commit set; evict the
			// 'ahead' entries so contributors and autolinks refetch from the new commits. Also
			// evict 'all' because it's the symmetric union of both sides.
			this.invalidateBranchCompareScopeCaches('ahead');
			this.invalidateBranchCompareScopeCaches('all');
		}
		if (result.behindCount !== prevBehind && this.state.branchCompareLoadedBySide.behind.get()) {
			this.state.branchCompareLoadedBySide.behind.set(false);
			this.invalidateBranchCompareScopeCaches('behind');
			this.invalidateBranchCompareScopeCaches('all');
		}

		// Seed enrichment for the active scope. Both calls no-op on cache hit.
		void this.fetchBranchCompareAutolinks(repoPath);
		if (this.state.branchCompareActiveView.get() === 'contributors') {
			void this.fetchBranchCompareContributors(repoPath);
		}
	}

	/**
	 * Phase 2 — that side's commits with per-commit files inline. After this lands, *all*
	 * interactions on that side (tab switches, commit selection, deselect) are pure client-side.
	 */
	async fetchCompareSide(repoPath: string | undefined, side: 'ahead' | 'behind'): Promise<void> {
		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!repoPath || !leftRef || !rightRef) return;

		const limit = this.state.branchCompareLimitBySide[side].get();
		const options: BranchComparisonOptions = {
			includeWorkingTree: this.state.branchCompareIncludeWorkingTree.get(),
			limit: limit,
			// Reuse the merge base already resolved by the summary fetch (when present) so the
			// host doesn't spawn a duplicate `git merge-base` process. Threading it through also
			// guarantees side and summary anchor on the SAME divergence point — without this,
			// a force-push between the two fetches could leave them with different bases and
			// produce inconsistent file lists.
			mergeBase: this.state.branchCompareMergeBase.get(),
		};
		const identityKey = this.getBranchCompareIdentityKey(repoPath, side);

		await this.resources.branchCompareSide.fetch(repoPath, leftRef, rightRef, side, options);
		if (identityKey == null || this.getBranchCompareIdentityKey(repoPath, side) !== identityKey) return;

		if (this.resources.branchCompareSide.status.get() !== 'success') return;

		const result = this.resources.branchCompareSide.value.get();
		if (!result) return;

		this.state.branchCompareCommitsBySide[side].set(result.commits);
		this.state.branchCompareFilesBySide[side].set(result.files);
		this.state.branchCompareLoadedBySide[side].set(true);
		this.state.branchCompareHasMoreBySide[side].set(result.hasMore);

		// Side commits arrived → re-seed enrichment for the active scope (autolinks may pick up
		// new shas, contributors view may need refresh).
		void this.fetchBranchCompareAutolinks(repoPath);
		if (this.state.branchCompareActiveView.get() === 'contributors') {
			void this.fetchBranchCompareContributors(repoPath);
		}
	}

	/** Phase 2 only if not already loaded for the current refs/wip. Cheap to call defensively. */
	async fetchCompareSideIfNeeded(repoPath: string | undefined, side: 'ahead' | 'behind'): Promise<void> {
		if (this.state.branchCompareLoadedBySide[side].get()) return;

		await this.fetchCompareSide(repoPath, side);
	}

	/** Load the next page of compare commits for the given side. Limit-replace pattern (mirrors
	 *  `loadMoreBranchCommits`): the side's `limit` signal is bumped by +100 and `fetchCompareSide`
	 *  re-runs with the larger cap; the new result idempotently supersedes the smaller one
	 *  (`git log -n` always returns from the side's tip, so the larger response includes the
	 *  smaller one). No-ops if already loading, if the side reports `hasMore: false`, or if the
	 *  side hasn't been loaded yet.
	 *
	 *  Rolls the bumped limit BACK to the prior value if the fetch didn't actually grow the
	 *  commits array — covers cancellation (e.g. the user switched tabs and `cancelPrevious` on
	 *  the shared `branchCompareSide` resource cancelled this fetch) and outright failures.
	 *  Without rollback, a stranded bump would cause the NEXT Load More click to jump two
	 *  pages (e.g. visible 100 → 300, silently skipping the next 100). */
	async loadMoreCompareCommits(side: 'ahead' | 'behind', repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		const loadingMoreSignal = this.state.branchCompareLoadingMoreBySide[side];
		const hasMoreSignal = this.state.branchCompareHasMoreBySide[side];
		const limitSignal = this.state.branchCompareLimitBySide[side];
		const loadedSignal = this.state.branchCompareLoadedBySide[side];
		const commitsSignal = this.state.branchCompareCommitsBySide[side];

		if (loadingMoreSignal.get() || !hasMoreSignal.get() || !loadedSignal.get()) return;

		const prevLimit = limitSignal.get();
		const prevCommitsLen = commitsSignal.get().length;
		const nextLimit = prevLimit + 100;
		loadingMoreSignal.set(true);
		try {
			limitSignal.set(nextLimit);
			await this.fetchCompareSide(repoPath, side);
			// If the side fetch was cancelled or errored, commits length stays at the prior
			// value (the post-await guards in `fetchCompareSide` bail before writing). Roll the
			// limit signal back so a subsequent retry resumes from the same page instead of
			// skipping ahead.
			if (commitsSignal.get().length <= prevCommitsLen) {
				limitSignal.set(prevLimit);
			}
		} finally {
			loadingMoreSignal.set(false);
		}
	}

	async changeCompareRef(side: 'left' | 'right', repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		// Clear the rightRef's worktree path synchronously (before the first await) so the IWT
		// toggle doesn't briefly flash for the old worktree while the user picks a new ref.
		// `mergeBase` is intentionally NOT cleared here — keeping the prior value means a click
		// during picker open still produces a coherent file context (against the OLD, unchanged
		// comparison) instead of falling through to the 2-dot fallback and producing a diff that
		// mismatches the visible file list. On picker confirm, `clearBranchCompareData()` below
		// wipes mergeBase + everything.
		if (side === 'right') {
			this.state.branchCompareRightRefWorktreePath.set(undefined);
		}

		// Wait for a pending click focus grant to land before opening the quick pick — opening it
		// mid-grant races the webview regaining focus after the picker shows, which dismisses it
		// (see `waitForFocusSettled`).
		await waitForFocusSettled();

		const currentRef =
			side === 'left' ? this.state.branchCompareLeftRef.get() : this.state.branchCompareRightRef.get();
		const result = await this.services.graphInspect.chooseRef(
			repoPath,
			l10n.t('Choose a Reference to Compare'),
			currentRef,
		);
		if (!result) {
			this.sendTelemetryEvent('graphDetails/compare/refChanged', {
				side: side,
				changed: false,
				refType: undefined,
			});
			// Picker cancelled — restore state for the unchanged identity. For the right side
			// specifically we already cleared `rightRefWorktreePath` synchronously above, which
			// hid the IWT toggle. Without this refetch the toggle would stay hidden permanently
			// even though the comparison identity didn't change.
			if (side === 'right') {
				void this.fetchCompareSummary(repoPath);
			}
			return;
		}

		this.sendTelemetryEvent('graphDetails/compare/refChanged', {
			side: side,
			changed: true,
			refType: result.refType,
		});
		// Write both the ref name AND its type so the panel's branch button renders the correct
		// icon (branch / tag / commit) after the pick — previously only the name was updated, so
		// picking a tag when a branch was set kept the branch icon next to the new tag name.
		if (side === 'left') {
			this.state.branchCompareLeftRef.set(result.name);
			this.state.branchCompareLeftRefType.set(result.refType);
		} else {
			this.state.branchCompareRightRef.set(result.name);
			this.state.branchCompareRightRefType.set(result.refType);
		}
		// Comparison identity changed — clear side/all-file data immediately so stale commits
		// cannot seed enrichment while the new summary/side fetches are in flight.
		this.clearBranchCompareData();
		this.clearBranchCompareEnrichmentCaches();
		void this.refreshCompare(repoPath);
	}

	openCompareInSearchAndCompare(repoPath: string | undefined): void {
		if (repoPath == null) return;

		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!leftRef || !rightRef) return;

		this.sendTelemetryEvent('graphDetails/compare/openedInSearchAndCompare', {
			tab: this.state.branchCompareActiveTab.get(),
			includeWorkingTree: this.state.branchCompareIncludeWorkingTree.get(),
		});
		// S&C's `compare(repoPath, ref1, ref2)` contract is `(head/Compare, compareWith/Base)`
		// (see `searchAndCompareView.compare` + `selectForCompare` flow). Our convention is the
		// opposite — `leftRef = Base, rightRef = Compare`. Swap on the wire so the S&C node opens
		// with Ahead/Behind oriented the same way as the graph compare panel.
		void this.services.graphInspect.openComparisonInSearchAndCompare(repoPath, rightRef, leftRef);
	}

	swapCompareRefs(repoPath: string | undefined): void {
		const tempRef = this.state.branchCompareLeftRef.get();
		const tempRefType = this.state.branchCompareLeftRefType.get();
		this.state.branchCompareLeftRef.set(this.state.branchCompareRightRef.get());
		this.state.branchCompareLeftRefType.set(this.state.branchCompareRightRefType.get());
		this.state.branchCompareRightRef.set(tempRef);
		this.state.branchCompareRightRefType.set(tempRefType);
		this.state.branchCompareActiveTab.set('ahead');
		// IWT is anchored to the (new) rightRef's worktree. After swap the new rightRef may not
		// have a worktree, which would hide the toggle while leaving the signal at `true`; on
		// a future swap back the toggle would silently re-apply without the user re-enabling it.
		// Reset to off so the user re-opts-in once the new identity settles.
		this.state.branchCompareIncludeWorkingTree.set(false);
		// Comparison identity changed — old commit selections no longer apply to the new range.
		this.state.branchCompareSelectedCommitShaByTab.set(new Map());
		for (const side of compareSides) {
			this.state.branchCompareLoadedBySide[side].set(false);
			this.state.branchCompareHasMoreBySide[side].set(false);
			this.state.branchCompareLimitBySide[side].set(100);
			this.state.branchCompareLoadingMoreBySide[side].set(false);
		}
		// Clear synchronously so the IWT toggle doesn't briefly flash for the prior rightRef's
		// worktree while the new summary fetch is in flight. `fetchCompareSummary` re-populates
		// this from the new identity's result.
		this.state.branchCompareRightRefWorktreePath.set(undefined);
		this.state.branchCompareMergeBase.set(undefined);
		this.clearBranchCompareEnrichmentCaches();
		void this.refreshCompare(repoPath);
	}

	toggleCompareWorkingTree(repoPath: string | undefined): void {
		this.state.branchCompareIncludeWorkingTree.set(!this.state.branchCompareIncludeWorkingTree.get());
		this.state.branchCompareStale.set(false);
		for (const side of compareSides) {
			this.state.branchCompareLoadedBySide[side].set(false);
			this.state.branchCompareHasMoreBySide[side].set(false);
			this.state.branchCompareLimitBySide[side].set(100);
		}
		this.state.branchCompareSelectedCommitShaByTab.set(new Map());
		this.clearBranchCompareEnrichmentCaches();
		void this.refreshCompare(repoPath);
	}

	switchCompareTab(tab: 'all' | 'ahead' | 'behind', repoPath: string | undefined): void {
		const previousTab = this.state.branchCompareActiveTab.get();
		if (previousTab !== tab) {
			this.sendTelemetryEvent('graphDetails/compare/tabChanged', {
				'tab.new': tab,
				'tab.old': previousTab,
				'ahead.count': this.state.branchCompareAheadCount.get(),
				'behind.count': this.state.branchCompareBehindCount.get(),
			});
		}
		this.state.branchCompareActiveTab.set(tab);
		// Re-validate counts/all-files/mergeBase on every tab switch — if the underlying repo
		// changed since the last fetch (a new commit landed, a fetch ran, a branch was rebased),
		// the tab badges, all-files list, and per-side commit/file lists could be stale. The
		// summary fetch is cheap (a `--left-right` count + a diff-status); when its counts
		// differ from the cached values, it invalidates the affected side's `loaded` flag so the
		// subsequent `fetchCompareSideIfNeeded` refetches commits. No-ops if the data is fresh
		// because the resource layer dedupes identical fetches.
		void this.fetchCompareSummary(repoPath).then(() => {
			// Guard against rapid tab switches: this `.then` was scheduled when `tab` was active,
			// but the cancelled summary still resolves so we'd fire `fetchCompareSideIfNeeded`
			// for the previous tab AFTER the user has moved on. The shared `branchCompareSide`
			// resource would then cancel the new tab's in-flight side fetch via cancelPrevious,
			// leaving the visible tab wedged in loading state.
			if (this.state.branchCompareActiveTab.get() !== tab) return;

			// 'all' tab is fully served by Phase 1; only Ahead/Behind require Phase 2. The
			// IfNeeded variant no-ops if already loaded for the current refs/wip — second switch
			// into a side is instant. Runs AFTER the summary so a count change can invalidate
			// `loaded` and force a fresh side fetch here.
			if (tab === 'ahead' || tab === 'behind') {
				void this.fetchCompareSideIfNeeded(repoPath, tab);
			}
		});
		// Contributors and autolinks are per-scope (ahead/behind/all). When the user is currently
		// viewing the Contributors pane, switching tabs has to fetch contributors for the new
		// scope — otherwise the pane keeps showing the previous tab's contributors. Both fetchers
		// no-op on cache hit, so revisited scopes are instant.
		if (this.state.branchCompareActiveView.get() === 'contributors') {
			void this.fetchBranchCompareContributors(repoPath, tab);
		}
		void this.fetchBranchCompareAutolinks(repoPath, tab);
	}

	selectCompareCommit(sha: string | undefined, repoPath: string | undefined): void {
		const tab = this.state.branchCompareActiveTab.get();
		// 'all' tab has no commit list, so it has no per-commit selection to persist.
		if (tab === 'all') return;

		const next = new Map(this.state.branchCompareSelectedCommitShaByTab.get());
		if (sha) {
			next.set(tab, sha);
		} else {
			next.delete(tab);
		}
		this.state.branchCompareSelectedCommitShaByTab.set(next);

		if (sha && repoPath) {
			void this.fetchCompareCommitFilesIfNeeded(repoPath, tab, sha);
		}
	}

	private async fetchCompareCommitFilesIfNeeded(
		repoPath: string,
		tab: 'ahead' | 'behind',
		sha: string,
	): Promise<void> {
		const listState = this.state.branchCompareCommitsBySide[tab];
		const commits = listState.get();
		if (!commits) return;

		const commit = commits.find(c => c.sha === sha);
		if (commit == null) return;
		if (commit.files != null) return; // Already fetched

		// One in-flight fetch per (tab, sha). New selection on the same tab cancels the prior one
		// so the latest click wins; same-sha re-clicks dedupe so we don't double-fetch.
		const controllerKey = `${tab}:${sha}`;
		if (this._compareCommitFilesControllers.has(controllerKey)) return;

		// Identity guard — refs/repo/worktree-toggle changes invalidate this fetch's target list.
		const identityKey = this.getBranchCompareIdentityKey(repoPath);
		if (identityKey == null) return;

		// Abort any other in-flight fetch on the same tab — only one selection can be active at a time.
		for (const [key, c] of this._compareCommitFilesControllers) {
			if (key.startsWith(`${tab}:`)) {
				c.abort();
				this._compareCommitFilesControllers.delete(key);
			}
		}

		const controller = new AbortController();
		this._compareCommitFilesControllers.set(controllerKey, controller);
		const signal = controller.signal;

		const setLoading = (loading: boolean): void => {
			const next = new Map(this.state.branchCompareCommitFilesLoading.get());
			if (loading) {
				next.set(sha, true);
			} else {
				next.delete(sha);
			}
			this.state.branchCompareCommitFilesLoading.set(next);
		};
		setLoading(true);

		try {
			const details = await this.services.graphInspect.getCommit(repoPath, sha, signal);
			if (this._disposed || signal.aborted) return;
			if (this.getBranchCompareIdentityKey(repoPath) !== identityKey) return;

			const currentCommits = listState.get();
			const currentCommitIndex = currentCommits.findIndex(c => c.sha === sha);
			if (currentCommitIndex === -1) return;

			// Cache an empty array on miss so re-clicks don't re-fetch the same dead sha.
			const files: BranchComparisonFile[] = details?.files != null ? [...details.files] : [];

			const nextCommits = [...currentCommits];
			nextCommits[currentCommitIndex] = {
				...currentCommits[currentCommitIndex],
				files: files,
			};
			listState.set(nextCommits);
		} catch (ex) {
			if (signal.aborted) return;

			if (isConnectionClosedError(ex)) {
				Logger.debug(`Fetch files for commit ${sha} dropped by deliberate connection teardown`);
			} else {
				Logger.error(ex, `Failed to fetch files for commit ${sha}`);
			}
		} finally {
			if (this._compareCommitFilesControllers.get(controllerKey) === controller) {
				this._compareCommitFilesControllers.delete(controllerKey);
			}
			if (!this._disposed && !signal.aborted) {
				setLoading(false);
			}
		}
	}

	/** Evict the per-scope enrichment cache entries for a single scope — used when the underlying
	 *  commit set for that scope changes without the comparison identity changing (e.g., new
	 *  commits landed on the right branch and were picked up by a tab-switch summary refetch).
	 *  Without this, contributors / autolinks would keep showing the previous commit set's
	 *  enrichments. Also aborts any in-flight fetch for the scope so it doesn't overwrite the
	 *  invalidation with stale results. */
	private invalidateBranchCompareScopeCaches(scope: BranchComparisonContributorsScope): void {
		this._branchCompareEnrichmentControllers.get(scope)?.abort();
		this._branchCompareContributorsControllers.get(scope)?.abort();
		this._branchCompareEnrichmentControllers.delete(scope);
		this._branchCompareContributorsControllers.delete(scope);

		const dropScope = <V>(map: ReadonlyMap<BranchComparisonContributorsScope, V>) => {
			const next = new Map(map);
			next.delete(scope);
			return next;
		};

		this.state.branchCompareAutolinksByScope.set(dropScope(this.state.branchCompareAutolinksByScope.get()));
		this.state.branchCompareEnrichedAutolinksByScope.set(
			dropScope(this.state.branchCompareEnrichedAutolinksByScope.get()),
		);
		this.state.branchCompareContributorsByScope.set(dropScope(this.state.branchCompareContributorsByScope.get()));
		this.state.branchCompareEnrichmentLoading.set(dropScope(this.state.branchCompareEnrichmentLoading.get()));
		this.state.branchCompareContributorsLoading.set(dropScope(this.state.branchCompareContributorsLoading.get()));
	}

	private clearBranchCompareEnrichmentCaches(): void {
		for (const c of this._branchCompareEnrichmentControllers.values()) {
			c.abort();
		}
		for (const c of this._branchCompareContributorsControllers.values()) {
			c.abort();
		}
		for (const c of this._compareCommitFilesControllers.values()) {
			c.abort();
		}
		this._branchCompareEnrichmentControllers.clear();
		this._branchCompareContributorsControllers.clear();
		this._compareCommitFilesControllers.clear();

		this.state.branchCompareAutolinksByScope.set(new Map());
		this.state.branchCompareEnrichedAutolinksByScope.set(new Map());
		this.state.branchCompareContributorsByScope.set(new Map());
		this.state.branchCompareEnrichmentLoading.set(new Map());
		this.state.branchCompareContributorsLoading.set(new Map());
		this.state.branchCompareCommitFilesLoading.set(new Map());
		this.state.branchCompareEnrichmentRequested.set(false);
	}

	private getBranchCompareIdentityKey(
		repoPath: string | undefined,
		scope?: BranchComparisonContributorsScope,
	): string | undefined {
		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!repoPath || !leftRef || !rightRef) return undefined;

		const includeWorkingTree = this.state.branchCompareIncludeWorkingTree.get() ? '1' : '0';
		return `${repoPath}:${leftRef}:${rightRef}:${includeWorkingTree}:${scope ?? ''}`;
	}

	private getShasInScope(scope: BranchComparisonContributorsScope): string[] {
		const ahead = this.state.branchCompareCommitsBySide.ahead.get();
		const behind = this.state.branchCompareCommitsBySide.behind.get();
		if (scope === 'ahead') return ahead.map(c => c.sha);
		if (scope === 'behind') return behind.map(c => c.sha);
		return [...ahead.map(c => c.sha), ...behind.map(c => c.sha)];
	}

	async fetchBranchCompareAutolinks(
		repoPath: string | undefined,
		scope?: BranchComparisonContributorsScope,
	): Promise<void> {
		if (!repoPath || !this.state.autolinksEnabled.get()) return;

		const activeScope = scope ?? this.state.branchCompareActiveTab.get();
		// The All Files tab doesn't render the autolinks row (no commits in scope), so skip the
		// fetch entirely. Ahead/Behind scopes still cache as the user switches between them.
		if (activeScope === 'all') return;
		if (this.state.branchCompareAutolinksByScope.get().has(activeScope)) return;

		const shas = this.getShasInScope(activeScope);
		if (!shas.length) return;

		try {
			const identityKey = this.getBranchCompareIdentityKey(repoPath, activeScope);
			const autolinks = await this.services.autolinks.getAutolinksForCommits(repoPath, shas);
			if (identityKey == null || this.getBranchCompareIdentityKey(repoPath, activeScope) !== identityKey) return;

			const next = new Map(this.state.branchCompareAutolinksByScope.get());
			next.set(activeScope, autolinks);
			this.state.branchCompareAutolinksByScope.set(next);

			// If the user has already opted into enrichment for this comparison, fan it out for
			// the newly-fetched scope too — keeps the popover content consistent across tabs.
			if (this.state.branchCompareEnrichmentRequested.get()) {
				void this.fetchBranchCompareEnrichment(repoPath, activeScope);
			}
		} catch {
			// Leave the cache untouched; a future fetch can retry.
		}
	}

	async fetchBranchCompareEnrichment(
		repoPath: string | undefined,
		scope?: BranchComparisonContributorsScope,
	): Promise<void> {
		if (!repoPath || !this.state.autolinksEnabled.get()) return;

		const activeScope = scope ?? this.state.branchCompareActiveTab.get();
		if (this.state.branchCompareEnrichedAutolinksByScope.get().has(activeScope)) return;

		const shas = this.getShasInScope(activeScope);
		if (!shas.length) return;

		this._branchCompareEnrichmentControllers.get(activeScope)?.abort();
		const controller = new AbortController();
		this._branchCompareEnrichmentControllers.set(activeScope, controller);
		const signal = controller.signal;

		const nextLoading = new Map(this.state.branchCompareEnrichmentLoading.get());
		nextLoading.set(activeScope, true);
		this.state.branchCompareEnrichmentLoading.set(nextLoading);
		const identityKey = this.getBranchCompareIdentityKey(repoPath, activeScope);
		try {
			const items = await this.services.autolinks.enrichAutolinksForCommits(repoPath, shas, signal);
			if (signal.aborted) return;
			if (identityKey == null || this.getBranchCompareIdentityKey(repoPath, activeScope) !== identityKey) return;

			const next = new Map(this.state.branchCompareEnrichedAutolinksByScope.get());
			next.set(activeScope, items);
			this.state.branchCompareEnrichedAutolinksByScope.set(next);
		} catch {
			// Leave the cache without an entry so a future request can retry.
		} finally {
			if (!signal.aborted) {
				if (identityKey != null && this.getBranchCompareIdentityKey(repoPath, activeScope) === identityKey) {
					const nextLoading = new Map(this.state.branchCompareEnrichmentLoading.get());
					nextLoading.set(activeScope, false);
					this.state.branchCompareEnrichmentLoading.set(nextLoading);
				}
			}
		}
	}

	async fetchBranchCompareContributors(
		repoPath: string | undefined,
		scope?: BranchComparisonContributorsScope,
	): Promise<void> {
		if (!repoPath) return;

		const activeScope = scope ?? this.state.branchCompareActiveTab.get();
		if (this.state.branchCompareContributorsByScope.get().has(activeScope)) return;

		const leftRef = this.state.branchCompareLeftRef.get();
		const rightRef = this.state.branchCompareRightRef.get();
		if (!leftRef || !rightRef) return;

		this._branchCompareContributorsControllers.get(activeScope)?.abort();
		const controller = new AbortController();
		this._branchCompareContributorsControllers.set(activeScope, controller);
		const signal = controller.signal;

		const nextLoading = new Map(this.state.branchCompareContributorsLoading.get());
		nextLoading.set(activeScope, true);
		this.state.branchCompareContributorsLoading.set(nextLoading);
		const identityKey = this.getBranchCompareIdentityKey(repoPath, activeScope);
		try {
			const result = await this.services.graphInspect.getContributorsForBranchComparison(
				repoPath,
				leftRef,
				rightRef,
				activeScope,
				signal,
			);
			if (signal.aborted) return;
			if (identityKey == null || this.getBranchCompareIdentityKey(repoPath, activeScope) !== identityKey) return;

			const next = new Map(this.state.branchCompareContributorsByScope.get());
			next.set(activeScope, result?.contributors ?? []);
			this.state.branchCompareContributorsByScope.set(next);
		} catch {
			// Leave the cache without an entry so a future request can retry.
		} finally {
			if (!signal.aborted) {
				if (identityKey != null && this.getBranchCompareIdentityKey(repoPath, activeScope) === identityKey) {
					const nextLoading = new Map(this.state.branchCompareContributorsLoading.get());
					nextLoading.set(activeScope, false);
					this.state.branchCompareContributorsLoading.set(nextLoading);
				}
			}
		}
	}

	setBranchCompareActiveView(view: 'files' | 'contributors', repoPath: string | undefined): void {
		if (this.state.branchCompareActiveView.get() === view) return;

		this.state.branchCompareActiveView.set(view);
		if (view === 'contributors') {
			void this.fetchBranchCompareContributors(repoPath);
		}
	}

	requestBranchCompareEnrichment(repoPath: string | undefined): void {
		if (this.state.branchCompareEnrichmentRequested.get()) {
			void this.fetchBranchCompareEnrichment(repoPath);
			return;
		}

		this.state.branchCompareEnrichmentRequested.set(true);
		void this.fetchBranchCompareEnrichment(repoPath);
	}

	/** Repo the current `branchCommits` were fetched against. Lets `toggleMode` detect a
	 *  cross-repo WIP switch and force a re-fetch — without this, `branchCommits` from a prior
	 *  repo would render briefly against the new WIP, or the scope picker would render an empty
	 *  list while the loading-state placeholder waits for a fetch that never gets triggered. */
	private _branchCommitsFetchedRepoPath: string | undefined;

	branchCommitsFetchedRepoPath(): string | undefined {
		return this._branchCommitsFetchedRepoPath;
	}

	/** The scope as it was when the tip moved, before the picker's fallback for vanished working-change rows replaced it */
	private _scopeBeforeTipMove: ScopeSelection | undefined;
	/** The branch tip when a rebase or other operation paused — what its commits are matched against once it lands */
	private _tipBeforePause: string | undefined;
	private _branchBeforePause: string | undefined;

	/** Set by the workflow controller — moves the reviews on commits a rewrite replaced onto the new ones */
	anchorRewrittenHandler?: (history: RewrittenHistory, repoPath: string) => void;
	/** Set by the workflow controller — whether a run on a commit review in the repo would report under its old anchor */
	anchorBusyHandler?: (repoPath: string) => boolean;
	/** Set by the workflow controller — whether any review on a commit in the repo could have been rewritten */
	commitReviewsHandler?: (repoPath: string) => boolean;
	/** The tip before a rewrite that came while the anchor was busy — the move it calls for waits for the run */
	private _deferredAnchorRewrite: { repoPath: string; previousTip: string } | undefined;

	get hasDeferredAnchorRewrite(): boolean {
		return this._deferredAnchorRewrite != null;
	}

	retryDeferredAnchorRewrite(): void {
		const deferred = this._deferredAnchorRewrite;
		if (deferred == null || this.anchorBusyHandler?.(deferred.repoPath)) return;

		void this.followRewrittenReviews(deferred.repoPath, deferred.previousTip);
	}

	/** Reads what a rewrite of the branch made of the commits the repo's commit reviews are on */
	private async followRewrittenReviews(repoPath: string, previousTip: string): Promise<void> {
		if (!this.commitReviewsHandler?.(repoPath)) {
			this._deferredAnchorRewrite = undefined;
			return;
		}

		// From the earliest tip a deferred move still holds: the history since then takes in every rewrite
		const tip =
			this._deferredAnchorRewrite?.repoPath === repoPath ? this._deferredAnchorRewrite.previousTip : previousTip;
		if (this.anchorBusyHandler?.(repoPath)) {
			this._deferredAnchorRewrite = { repoPath: repoPath, previousTip: tip };
			return;
		}

		this._deferredAnchorRewrite = undefined;
		const history = await this.services.graphInspect.getRewrittenHistory(repoPath, tip).catch(() => undefined);
		if (history == null) return;
		if (this.anchorBusyHandler?.(repoPath)) {
			this._deferredAnchorRewrite = { repoPath: repoPath, previousTip: tip };
			return;
		}

		this.anchorRewrittenHandler?.(history, repoPath);
	}

	/** A picker selection that came in while the tip-move remap was pending — applied only if the remap doesn't */
	private _scopeHeldForRemap: ScopeSelection | undefined;

	/** Holds `scope` back while a tip-move remap is pending, so the picker's fallback doesn't flash its files */
	holdScopeForRemap(scope: ScopeSelection): boolean {
		if (this._scopeBeforeTipMove == null) return false;

		this._scopeHeldForRemap = scope;
		return true;
	}

	async fetchBranchCommits(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		this._branchCommitsController?.abort();
		const controller = new AbortController();
		this._branchCommitsController = controller;

		this.state.branchCommitsFetching.set(true);
		const tipMoved = this._scopeBeforeTipMove != null;
		let scopeReplaced = false;
		let prevCommits: readonly BranchCommitEntry[] | undefined;
		try {
			const result = await this.services.graphInspect.getBranchCommits(repoPath, undefined, controller.signal);
			if (controller.signal.aborted) return;

			prevCommits =
				this._branchCommitsFetchedRepoPath != null &&
				normalizePath(this._branchCommitsFetchedRepoPath) === normalizePath(repoPath)
					? this.state.branchCommits.get()
					: undefined;
			const scopeBeforeTipMove = this._scopeBeforeTipMove;
			const scope = scopeBeforeTipMove ?? this.state.scope.get();
			const remapped = await this.remapScope(
				repoPath,
				scope,
				prevCommits,
				result.commits,
				{
					prev: this.state.branchMergeBase.get()?.sha,
					next: result.mergeBase?.sha,
				},
				controller.signal,
			);
			if (controller.signal.aborted) return;

			this.state.branchCommits.set(result.commits);
			this.state.branchMergeBase.set(result.mergeBase);
			this.state.branchCommitsHasMore.set(result.hasMore);
			this._branchCommitsFetchedRepoPath = repoPath;
			if (remapped != null && (scopeBeforeTipMove != null || this.state.scope.get() === scope)) {
				this._scopeHeldForRemap = undefined;
				this.state.scope.set(remapped);
				void this.resources.scopeFiles.fetch(repoPath, remapped);
				scopeReplaced = true;
			}
		} finally {
			if (!controller.signal.aborted) {
				this._scopeBeforeTipMove = undefined;
				const held = this._scopeHeldForRemap;
				this._scopeHeldForRemap = undefined;
				if (held != null) {
					this.state.scope.set(held);
					void this.resources.scopeFiles.fetch(repoPath, held);
				} else if (tipMoved && !scopeReplaced) {
					const scope = this.state.scope.get();
					if (scope?.type === 'wip') {
						void this.resources.scopeFiles.fetch(repoPath, scope);
					}
				}
			}
			if (this._branchCommitsController === controller) {
				this._branchCommitsController = undefined;
				this.state.branchCommitsFetching.set(false);
			}
		}

		this.rederiveDeferredDefaultScope(repoPath);
		this.reloadScopeCommitsPagedOut(repoPath, prevCommits);
	}

	/**
	 * Finalize a "deferred" default scope once fresh data for `repoPath` arrives. Runs after both
	 * the WIP fetch and the branch-commits fetch, in either completion order: a mode entry that
	 * couldn't see this repo's data yet (cold load, or a cross-repo mode entry where the state
	 * still held the outgoing repo's) leaves the deferred default (no flags, no shas), and this
	 * re-derives it with buildDefaultScope's priority: working/staged changes → unpushed commits →
	 * HEAD. Only acts while the scope still looks deferred — once the user drags or working
	 * changes are included, it's left alone. Only trusts WIP/commits that belong to `repoPath`;
	 * the commits fallback additionally waits for fresh WIP so a clean tree is a fact, not a
	 * stale read.
	 */
	private rederiveDeferredDefaultScope(repoPath: string): void {
		const activeMode = this.state.activeMode.get();
		const activeContext = this.state.activeModeContext.get();
		if (activeContext !== 'wip' || (activeMode !== 'review' && activeMode !== 'compose')) return;

		const currentScope = this.state.scope.get();
		if (currentScope?.type !== 'wip') return;
		if (currentScope.includeStaged || currentScope.includeUnstaged) return;
		if ((currentScope.includeShas?.length ?? 0) > 0) return;

		const wip = this.state.wip.get();
		const wipFresh = wip != null && normalizePath(wip.repo.path) === normalizePath(repoPath);
		const wipFiles = wipFresh ? (wip.changes?.files ?? []) : [];
		const hasUnstaged = wipFiles.some(f => !f.staged);
		const hasStaged = wipFiles.some(f => f.staged);

		let refreshedScope: ScopeSelection;
		if (hasUnstaged || hasStaged) {
			refreshedScope = { type: 'wip', includeUnstaged: hasUnstaged, includeStaged: hasStaged, includeShas: [] };
		} else {
			const commitsFresh =
				this._branchCommitsFetchedRepoPath != null &&
				normalizePath(this._branchCommitsFetchedRepoPath) === normalizePath(repoPath);
			if (!wipFresh || !commitsFresh) return;

			const commits = this.state.branchCommits.get();
			const unpushedShas = commits?.filter(c => !c.pushed).map(c => c.sha) ?? [];
			const refreshedIncludeShas =
				unpushedShas.length > 0 ? unpushedShas : commits?.length ? [commits[0].sha] : [];
			if (refreshedIncludeShas.length === 0) return;

			refreshedScope = {
				type: 'wip',
				includeStaged: false,
				includeUnstaged: false,
				includeShas: refreshedIncludeShas,
			};
		}

		this.state.scope.set(refreshedScope);
		void this.resources.scopeFiles.fetch(repoPath, refreshedScope);
	}

	private async remapScope(
		repoPath: string,
		scope: ScopeSelection | undefined,
		prevCommits: readonly BranchCommitEntry[] | undefined,
		nextCommits: readonly BranchCommitEntry[],
		mergeBases: MergeBases,
		signal: AbortSignal,
	): Promise<ScopeSelection | undefined> {
		if (scope?.type !== 'wip') return undefined;

		const rewrittenShas = getRewrittenScopeShas(scope.includeShas, prevCommits, nextCommits, mergeBases);
		const patchIds = rewrittenShas.length
			? await this.services.graphInspect.getCommitPatchIds(repoPath, rewrittenShas, signal).catch(() => undefined)
			: undefined;
		const includeShas = remapScopeRange(
			{ includeShas: scope.includeShas, includesWip: scope.includeStaged || scope.includeUnstaged },
			prevCommits,
			nextCommits,
			mergeBases,
			patchIds,
		);
		return includeShas != null ? { ...scope, includeShas: includeShas } : undefined;
	}

	/** A refetch lists the first page again: pages back while the scope holds commits that were listed before it */
	private reloadScopeCommitsPagedOut(repoPath: string, prevCommits: readonly BranchCommitEntry[] | undefined): void {
		const scope = this.state.scope.get();
		if (scope?.type !== 'wip' || prevCommits == null) return;

		const listed = new Set(this.state.branchCommits.get()?.map(c => c.sha));
		const newestUntouched = prevCommits.findIndex(c => listed.has(c.sha));
		if (newestUntouched < 0) return;

		const pagedOut = (sha: string) =>
			!listed.has(sha) && prevCommits.findIndex(c => c.sha === sha) > newestUntouched;
		if (scope.includeShas.some(pagedOut)) {
			void this.ensureBranchCommitsCover(repoPath, scope.includeShas);
		}
	}

	/**
	 * Load the next page of branch commits — extends the current commits list back toward the
	 * merge base. Re-runs the host `getBranchCommits` with a larger limit (idempotent: `git log
	 * -n` always returns from HEAD, so the larger response supersedes the smaller one).
	 */
	async loadMoreBranchCommits(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;
		if (this.state.branchCommitsLoadingMore.get()) return;
		if (!this.state.branchCommitsHasMore.get()) return;

		const currentCount = this.state.branchCommits.get()?.length ?? 0;
		const nextLimit = currentCount + 100;

		this._branchCommitsLoadMoreController?.abort();
		const controller = new AbortController();
		this._branchCommitsLoadMoreController = controller;

		this.state.branchCommitsLoadingMore.set(true);
		try {
			const result = await this.services.graphInspect.getBranchCommits(
				repoPath,
				{ limit: nextLimit, includePastMergeBase: true },
				controller.signal,
			);
			if (this._disposed || controller.signal.aborted) return;

			this.state.branchCommits.set(result.commits);
			this.state.branchMergeBase.set(result.mergeBase);
			this.state.branchCommitsHasMore.set(result.hasMore);
		} finally {
			if (this._branchCommitsLoadMoreController === controller) {
				this._branchCommitsLoadMoreController = undefined;
				this.state.branchCommitsLoadingMore.set(false);
			}
		}
	}

	/** Ensure the seeded recompose shas are all present in the loaded branch commits so the scope
	 *  picker can display them; pages back (bounded) when they fall past the first page. */
	async ensureBranchCommitsCover(repoPath: string | undefined, shas: readonly string[]): Promise<void> {
		if (!repoPath || shas.length === 0) return;

		const fetchedFresh =
			this._branchCommitsFetchedRepoPath != null &&
			normalizePath(this._branchCommitsFetchedRepoPath) === normalizePath(repoPath);
		if (!fetchedFresh) {
			await this.fetchBranchCommits(repoPath);
		}
		const covered = (): boolean => {
			const loaded = new Set(this.state.branchCommits.get()?.map(c => c.sha) ?? []);
			return shas.every(s => loaded.has(s));
		};
		let guard = 0;
		while (!covered() && this.state.branchCommitsHasMore.get() && guard < 10) {
			guard++;
			await this.loadMoreBranchCommits(repoPath);
		}
	}

	buildWipScopeItems(): ScopeItem[] | undefined {
		const wip = this.state.wip.get();
		if (!wip) return undefined;

		const items: ScopeItem[] = [];
		const files = wip.changes?.files ?? [];
		const unstaged = files.filter(f => !f.staged);
		const staged = files.filter(f => f.staged);

		if (unstaged.length > 0) {
			const added = unstaged.filter(f => f.status === 'A' || f.status === '?').length;
			const deleted = unstaged.filter(f => f.status === 'D').length;
			const modified = unstaged.length - added - deleted;
			items.push({
				id: 'unstaged',
				label: l10n.t('Unstaged changes'),
				additions: added || undefined,
				deletions: deleted || undefined,
				modified: modified || undefined,
				fileCount: unstaged.length,
				state: 'uncommitted',
			});
		}
		if (staged.length > 0) {
			const added = staged.filter(f => f.status === 'A' || f.status === '?').length;
			const deleted = staged.filter(f => f.status === 'D').length;
			const modified = staged.length - added - deleted;
			items.push({
				id: 'staged',
				label: l10n.t('Staged changes'),
				additions: added || undefined,
				deletions: deleted || undefined,
				modified: modified || undefined,
				fileCount: staged.length,
				state: 'uncommitted',
			});
		}

		const branchCommits = this.state.branchCommits.get();
		const mergeBase = this.state.branchMergeBase.get();
		if (branchCommits?.length) {
			for (const commit of branchCommits) {
				items.push({
					id: commit.sha,
					label: commit.message.split('\n')[0],
					fileCount: commit.fileCount || undefined,
					additions: commit.additions || undefined,
					deletions: commit.deletions || undefined,
					state: commit.pushed ? 'pushed' : 'unpushed',
					mergeBase: commit.sha === mergeBase?.sha || undefined,
					author: commit.author,
					avatarUrl: commit.avatarUrl,
					date: commit.date ? new Date(commit.date).getTime() : undefined,
				});
			}
		}
		// No rollup fallback: when `branchCommits` hasn't loaded (or is empty), the picker
		// renders only the working/staged rows above plus the merge-base footer below. A
		// pluralized "N unpushed commits" placeholder would imply a selectable aggregate that
		// can't actually be expanded — misleading, since the user has no way to drill in.

		// Load-more sits between the loaded commits and the merge-base footer when the host
		// indicates there are more commits to load.
		if (this.state.branchCommitsHasMore.get()) {
			items.push({
				id: 'load-more',
				label: this.state.branchCommitsLoadingMore.get() ? l10n.t('Loading…') : l10n.t('Load more commits'),
				loading: this.state.branchCommitsLoadingMore.get(),
				state: 'load-more',
			});
		}

		if (mergeBase && !items.some(i => i.mergeBase)) {
			items.push({
				id: `merge-base:${mergeBase.sha}`,
				label: mergeBase.message || mergeBase.sha.substring(0, 7),
				state: 'merge-base',
				author: mergeBase.author,
				avatarUrl: mergeBase.avatarUrl,
				date: mergeBase.date ? new Date(mergeBase.date).getTime() : undefined,
			});
		}

		return items;
	}

	async fetchAiExcludedFiles(
		repoPath: string | undefined,
		sha: string | undefined,
		shas: string[] | undefined,
	): Promise<void> {
		const files = this.getReviewFiles(sha, shas);
		if (!repoPath || !files?.length) return;

		const generation = ++this._aiExcludedFilesGeneration;
		const paths = files.map(f => f.path);
		const excluded = await this.services.graphInspect.getAiExcludedFiles(repoPath, paths);
		if (this._aiExcludedFilesGeneration !== generation) return;

		this.state.aiExcludedFiles.set(excluded);
	}

	/** Invalidates any in-flight {@link fetchAiExcludedFiles} so its resolution can't write a
	 *  stale result back into `state.aiExcludedFiles`. Called by the workflow controller on
	 *  mode-hide and repo-switch — both clear `aiExcludedFiles` synchronously, and the existing
	 *  generation guard only triggers when a NEW fetch increments the counter (which doesn't
	 *  happen in the "toggle-off then nothing" path). Without this bump, a slow RPC could
	 *  re-populate the signal after the user has already left the mode. */
	invalidateAiExcludedFilesFetch(): void {
		this._aiExcludedFilesGeneration++;
	}

	private getReviewFiles(sha: string | undefined, shas: string[] | undefined) {
		// Prefer the resolved scope file list (covers branch-commit files added via the scope picker)
		// over the context's static file list. Falls back to the context's files until scope resolves.
		const scoped = this.resources.scopeFiles.value.get();
		if (scoped?.length) return scoped;

		// Use activeModeContext when in a mode to avoid stale data from selection changes
		const ctx = this.state.activeModeContext.get();
		if (ctx === 'wip' || (!ctx && this.isWip(sha))) return this.state.wip.get()?.changes?.files;
		if (ctx === 'multicommit' || (!ctx && this.isMultiCommit(shas))) return this.state.compareFiles.get();
		return this.state.commit.get()?.files;
	}

	/**
	 * Translate a scope-picker selection into a `ScopeSelection`. Applied on scope-change.
	 *
	 * Takes the selected IDs directly (passed via the scope-change event detail) instead of
	 * walking back through the picker DOM, because the orchestrator's light-DOM `querySelector`
	 * can't reach into the review/compose panel's shadow root where the picker actually lives.
	 */
	buildScopeFromPicker(
		selectedIds: ReadonlySet<string> | undefined,
		scopeItems: ScopeItem[] | undefined,
	): ScopeSelection | undefined {
		const current = this.state.scope.get();
		if (!current || !selectedIds || !scopeItems) return current;

		const pickedShas = scopeItems
			.filter(
				i => (i.state === 'unpushed' || i.state === 'pushed') && selectedIds.has(i.id) && i.id !== 'unpushed',
			)
			.map(i => i.id);

		if (current.type === 'wip') {
			// Compose-only: a selection containing unstaged must also carry staged — unstaged diffs
			// are index-relative, so composing unstaged without staged is ill-defined. The picker
			// enforces this for compose; normalize here as a backstop. Review has no such
			// restriction — its diff calls handle staged/unstaged independently.
			const includeUnstaged = selectedIds.has('unstaged');
			const isCompose = this.state.activeMode.get() === 'compose';
			return {
				type: 'wip',
				includeStaged:
					selectedIds.has('staged') ||
					(isCompose && includeUnstaged && scopeItems.some(i => i.id === 'staged')),
				includeUnstaged: includeUnstaged,
				includeShas: pickedShas,
			};
		}
		if (current.type === 'compare') {
			return {
				...current,
				includeShas: pickedShas.length > 0 ? pickedShas : undefined,
			};
		}
		return current;
	}

	/** Set by the panel once its workflow controller exists — `onReviewReading` updates land here. */
	reviewReadingHandler?: (state: ReviewReadingState | undefined) => void;
	/** Likewise for thread actions taken in the editor. */
	reviewThreadActionsHandler?: (state: ReviewThreadActionsState | undefined) => void;
	/** And for what a delegated deep review reports. */
	deepReviewHandler?: (state: DeepReviewState | undefined) => void;

	startDeepReview(args: DeepReviewArgs): Promise<DeepReviewStartResult> {
		return this.services.graphInspect.startDeepReview(args);
	}

	stopDeepReview(): void {
		void this.services.graphInspect.stopDeepReview();
	}

	warnReviewHandOffDropped(to: 'reviewer' | 'agent'): void {
		void this.services.graphInspect.warnReviewHandOffDropped(to);
	}

	orientChanges(
		repoPath: string,
		scope: ScopeSelection,
		prompt: string | undefined,
		excludedFiles: string[] | undefined,
		inRepo: OrientInRepoArgs | undefined,
		signal: AbortSignal,
	): Promise<ReviewOrientResult> {
		return this.services.graphInspect.orientChanges(repoPath, scope, prompt, excludedFiles, inRepo, signal);
	}

	setReviewThreads(args: ReviewThreadsArgs | undefined): void {
		void this.services.graphInspect.setReviewThreads(args);
	}

	setReviewFiles(args: ReviewFilesArgs | undefined): void {
		void this.services.graphInspect.setReviewFiles(args);
	}

	stepReviewReading(action: ReviewReadingAction, path?: string, inListOrder?: boolean): void {
		void this.services.graphInspect.reviewStep(action, path, inListOrder);
	}

	openReviewFile(args: ReviewOpenFileArgs): void {
		void this.services.graphInspect.openReviewFile(args);
	}

	openFileByPath(
		filePath: string,
		repoPath: string | undefined,
		options?: { lhs?: string; rhs?: string; line?: number; lineEnd?: number },
	): void {
		if (!repoPath || !options?.lhs || !options.rhs) return;

		void this.services.files.openFileChanges(repoPath, filePath, options.lhs, options.rhs, {
			line: options.line,
			lineEnd: options.lineEnd,
		});
	}

	async composeCommitAll(
		repoPath: string | undefined,
		sessionKey: ComposeSessionKey,
		sha: string | undefined,
		graphReachability?: GitCommitReachability,
		includedCommitIds?: readonly string[],
	): Promise<void> {
		const composeValue = this.resources.compose.value.get();
		if (!repoPath || !composeValue || !('result' in composeValue)) return;

		// Snapshot the pre-error state so the panel's "Go Back" can restore the plan view
		// when the apply fails. Stored before the apply IPC so it survives the value mutation
		// to an error sentinel on failure. The prompt rides on the engaged entry's `prompt`
		// field (set when the compose run was dispatched) — left alone here so backFromError on
		// an apply failure still seeds the AI input from the plan's original prompt.
		this.state.composePreErrorValue.set(composeValue);
		this.state.composeLastFailedAction.set('commit-all');
		this.state.composeLastCommitAllIncludedIds.set(includedCommitIds);

		this.state.composeApplying.set(true);
		try {
			const result = await this.services.graphInspect.commitCompose(repoPath, sessionKey, {
				commits: composeValue.result.commits,
				base: composeValue.result.baseCommit,
				includedCommitIds: includedCommitIds,
			});
			if ('error' in result && result.error) {
				this.resources.compose.mutate({ error: { message: result.error.message } });
				return;
			}

			// Engagement teardown — mirrors the full `hideMode` clear so a stale
			// `activeModeRepoPath`/`Sha`/`Shas`/`scope`/`aiExcludedFiles` can't bleed into the
			// next action via `currentAnchor()`. (Registry-entry removal is handled by the
			// controller's `applyPlan` wrapper since the action has no controller reference.)
			this.state.activeMode.set(null);
			this.state.activeModeContext.set(null);
			this.state.activeModeRepoPath.set(undefined);
			this.state.activeModeSha.set(undefined);
			this.state.activeModeShas.set(undefined);
			this.state.scope.set(undefined);
			this.state.aiExcludedFiles.set(undefined);
			// Match `hideMode`'s fetch-generation bump so a slow `fetchAiExcludedFiles` RPC
			// from the prior `toggleMode` tail can't write its result back into the
			// just-cleared signal after the apply completes.
			this.invalidateAiExcludedFilesFetch();
			this.state.wipStale.set(false);
			this.resources.compose.reset();
			this.state.composeForwardAvailable.set(false);
			this.state.composeBackPreview.set(undefined);
			this.state.composePreErrorValue.set(undefined);
			this.state.composeLastFailedAction.set(undefined);
			this.state.composeLastCommitAllIncludedIds.set(undefined);
			void this.refreshScopedAiModel();
			this.refreshWip();
			void this.fetchDetails(sha, repoPath, graphReachability);
		} catch {
			this.resources.compose.mutate({ error: { message: l10n.t('Failed to commit plan.') } });
		} finally {
			this.state.composeApplying.set(false);
		}
	}

	/** Emits the real-commit/compare file open/diff engagement signal. The virtual-FS opens
	 *  (compose/resolve proposed commits) are tracked separately via {@link runVirtualFileOpen}. */
	private trackFileOpened(action: GraphDetailsFileAction, filesCount = 1): void {
		this.sendTelemetryEvent('graphDetails/file/opened', { action: action, 'files.count': filesCount });
	}

	openFile(detail: FileChangeListItemDetail, ref?: { ref: string; stash?: boolean }): void {
		this.trackFileOpened('open');
		fileActions.openFile(this.services.files, detail, detail.showOptions, ref);
	}

	openFileOnRemote(detail: FileChangeListItemDetail, ref?: { ref: string; stash?: boolean }): void {
		this.trackFileOpened('openOnRemote');
		fileActions.openFileOnRemote(this.services.files, detail, ref);
	}

	openFileCompareWorking(detail: FileChangeListItemDetail, ref?: { ref: string; stash?: boolean }): void {
		this.trackFileOpened('compareWorking');
		fileActions.openFileCompareWorking(this.services.files, detail, detail.showOptions, ref);
	}

	openFileComparePrevious(detail: FileChangeListItemDetail, ref?: { ref: string; stash?: boolean }): void {
		this.trackFileOpened('comparePrevious');
		fileActions.openFileComparePrevious(this.services.files, detail, detail.showOptions, ref);
	}

	openFileCompareWipChanges(detail: FileChangeListItemDetail): void {
		this.trackFileOpened('compareWip');
		fileActions.openFileCompareWipChanges(this.services.files, detail, detail.showOptions);
	}

	openFileCompareBetween(detail: FileChangeListItemDetail, fromRef?: string, toRef?: string): void {
		this.trackFileOpened('compareBetween');
		fileActions.openFileCompareBetween(this.services.files, detail, detail.showOptions, fromRef, toRef);
	}

	/** Open the virtual revision of `detail` via the virtual FS provider (no real SHA needed). */
	openVirtualFile(detail: FileChangeListItemDetail, ref: fileActions.VirtualRefShape): void {
		void this.runVirtualFileOpen('diff', 1, () =>
			this.services.files.openVirtualFile(ref, detail, detail.showOptions),
		);
	}

	/** Diff the virtual revision against its virtual (or real) parent via the virtual FS service. */
	openVirtualFileComparePrevious(detail: FileChangeListItemDetail, ref: fileActions.VirtualRefShape): void {
		void this.runVirtualFileOpen('comparePrevious', 1, () =>
			this.services.files.openVirtualFileComparePrevious(ref, detail, detail.showOptions),
		);
	}

	/** Diff a resolved file's AI content against its conflicted snapshot via the virtual FS — no
	 *  disk write. The `resolve` virtual session pairs `resolved` (rhs) with `conflicted` (lhs). */
	openResolutionDiff(file: GitFileChangeShape, ref: fileActions.VirtualRefShape): void {
		void this.runVirtualFileOpen('comparePrevious', 1, () =>
			this.services.files.openVirtualFileComparePrevious(ref, file),
		);
	}

	/** Open all files in the proposed-commit's virtual ref in VS Code's multi-diff editor. */
	openVirtualMultipleChanges(ref: fileActions.VirtualRefShape, files: readonly FileChangeListItemDetail[]): void {
		void this.runVirtualFileOpen('multiDiff', files.length, () =>
			this.services.files.openVirtualMultipleChanges(ref, files),
		);
	}

	/**
	 * Awaits a virtual-FS-backed open operation and emits adoption/reliability telemetry. Rejections
	 * raised as `VirtualFsError` (including ones reconstructed across the host → webview RPC
	 * boundary) are categorized via {@link getVirtualFsErrorReason}; anything else is `'unknown'`.
	 */
	private async runVirtualFileOpen(
		mode: GraphVirtualFileMode,
		fileCount: number,
		open: () => Promise<void>,
	): Promise<void> {
		try {
			await open();
			this.sendTelemetryEvent('graph/virtualFile/opened', { mode: mode, 'files.count': fileCount });
		} catch (ex) {
			const message = ex instanceof Error ? ex.message : String(ex);
			const reason: GraphVirtualFileFailureReason = getVirtualFsErrorReason(ex) ?? 'unknown';
			this.sendTelemetryEvent('graph/virtualFile/failed', {
				mode: mode,
				'files.count': fileCount,
				reason: reason,
				'error.message': message,
			});
		}
	}

	executeFileAction(detail: FileChangeListItemDetail, ref?: { ref: string; stash?: boolean }): void {
		this.trackFileOpened('defaultAction');
		fileActions.executeFileAction(this.services.files, detail, detail.showOptions, ref);
	}

	openMultipleChanges(args: OpenMultipleChangesArgs): void {
		this.trackFileOpened('multiDiff', args.files.length);
		fileActions.openMultipleChanges(this.services.files, args);
	}

	copyWipPatchToClipboard(repoPath: string, scope: 'all' | 'staged' | 'unstaged', uris?: readonly string[]): void {
		notifyService(this.services.drafts, 'copy WIP patch', svc =>
			svc.copyWipPatchToClipboard(repoPath, scope, uris),
		);
	}

	/**
	 * Copy a commit's (or stash's) full diff to the system clipboard.
	 * `to` is the commit sha, `from` the parent (undefined for a root commit).
	 */
	copyCommitPatchToClipboard(repoPath: string, to: string, from?: string): void {
		notifyService(this.services.drafts, 'copy commit patch', svc =>
			svc.copyCommitPatchToClipboard(repoPath, to, from),
		);
	}

	stageFile(detail: FileChangeListItemDetail): void {
		// Conflicted files may hit a host prompt the user can cancel (we can't check markers here), so
		// skip optimism and let the host's working-tree push reflect the real result.
		if (!isConflictStatus(detail.status)) {
			this.optimisticallyUpdateFileStaged(detail.path, true);
		}
		this.sendStagingTelemetry('stage', 'file', 1);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.stageFile(detail), 'stage file', {
			operation: 'stage',
			scope: 'file',
		});
	}

	openConflictChanges(detail: FileChangeListItemDetail, side: 'current' | 'incoming'): void {
		void this.services.repository.openConflictChanges(detail, side);
	}

	resolveAllConflicts(repoPath: string | undefined, resolution: 'current' | 'incoming'): void {
		if (!repoPath) return;

		this.sendTelemetryEvent('graph/wip/staging/resolveConflict', { scope: 'all', side: resolution });
		this._pendingStagingOp = this.runStagingOp(
			this.services.repository.resolveAllConflicts(repoPath, resolution),
			'resolve all conflicts',
			{ operation: 'resolveConflict', scope: 'all' },
		);
	}

	/** Lazy fetch of per-side conflict details for the WIP Conflict Details sheet. */
	getConflictDetails(repoPath: string, filePath: string, status: string): Promise<ConflictDetails | undefined> {
		return this.services.repository.getConflictDetails(repoPath, filePath, status);
	}

	/** Resolve a single conflicted file by taking one side, then stage it. */
	stageConflictSide(repoPath: string, filePath: string, status: string, side: 'current' | 'incoming'): void {
		this.sendTelemetryEvent('graph/wip/staging/resolveConflict', { scope: 'file', side: side });
		this._pendingStagingOp = this.runStagingOp(
			this.services.repository.stageConflictResolution(
				{ repoPath: repoPath, path: filePath, status: status as GitFileConflictStatus },
				side,
			),
			'stage conflict side',
			{ operation: 'resolveConflict', scope: 'file' },
		);
	}

	/** Open the diff a single commit made to the conflicted file (commit^ → commit). */
	openConflictCommit(repoPath: string, filePath: string, sha: string): void {
		this.openFileByPath(filePath, repoPath, { lhs: `${sha}^`, rhs: sha });
	}

	unstageFile(detail: FileChangeListItemDetail): void {
		this.optimisticallyUpdateFileStaged(detail.path, false);
		this.sendStagingTelemetry('unstage', 'file', 1);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.unstageFile(detail), 'unstage file', {
			operation: 'unstage',
			scope: 'file',
		});
	}

	stageFiles(files: GitFileChangeShape[]): void {
		for (const file of files) {
			this.optimisticallyUpdateFileStaged(file.path, true);
		}
		this.sendStagingTelemetry('stage', 'files', files.length);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.stageFiles(files), 'stage files', {
			operation: 'stage',
			scope: 'files',
		});
	}

	unstageFiles(files: GitFileChangeShape[]): void {
		for (const file of files) {
			this.optimisticallyUpdateFileStaged(file.path, false);
		}
		this.sendStagingTelemetry('unstage', 'files', files.length);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.unstageFiles(files), 'unstage files', {
			operation: 'unstage',
			scope: 'files',
		});
	}

	stageAll(repoPath: string | undefined): void {
		if (!repoPath) return;

		const wip = this.state.wip.get();
		const hasConflicts = wip?.changes?.hasConflicts ?? false;
		// Same as stageFile — skip optimism when the repo has conflicts (host may prompt + cancel).
		if (!hasConflicts) {
			this.optimisticallyUpdateAllFilesStaged(true);
		}
		this.sendStagingTelemetry('stage', 'all', wip?.changes?.files?.length ?? 0, hasConflicts);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.stageAll(repoPath), 'stage all', {
			operation: 'stage',
			scope: 'all',
		});
	}

	unstageAll(repoPath: string | undefined): void {
		if (!repoPath) return;

		this.optimisticallyUpdateAllFilesStaged(false);
		this.sendStagingTelemetry('unstage', 'all', this.state.wip.get()?.changes?.files?.length ?? 0);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.unstageAll(repoPath), 'unstage all', {
			operation: 'unstage',
			scope: 'all',
		});
	}

	discardFile(detail: FileChangeListItemDetail): void {
		this.sendDiscardTelemetry('file', 1);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.discardFile(detail), 'discard file', {
			operation: 'discard',
			scope: 'file',
		});
	}

	discardFiles(files: GitFileChangeShape[]): void {
		// Count distinct paths, not rows: the host de-dupes by path, so a caller that ever hands us
		// both row shapes of a mixed file would otherwise report one discarded file as two.
		this.sendDiscardTelemetry('files', new Set(files.map(f => f.path)).size);
		this._pendingStagingOp = this.runStagingOp(this.services.repository.discardFiles(files), 'discard files', {
			operation: 'discard',
			scope: 'files',
		});
	}

	stashFile(detail: FileChangeListItemDetail): void {
		this.sendTelemetryEvent('graph/wip/staging/stash', { scope: 'file', 'files.count': 1 });
		this._pendingStagingOp = this.runStagingOp(this.services.repository.stashFile(detail), 'stash file', {
			operation: 'stash',
			scope: 'file',
		});
	}

	stashFiles(files: GitFileChangeShape[]): void {
		this.sendTelemetryEvent('graph/wip/staging/stash', { scope: 'files', 'files.count': files.length });
		this._pendingStagingOp = this.runStagingOp(this.services.repository.stashFiles(files), 'stash files', {
			operation: 'stash',
			scope: 'files',
		});
	}

	discardUnstagedFiles(repoPath: string | undefined): void {
		if (!repoPath) return;

		this.sendDiscardTelemetry('unstaged', undefined);
		this._pendingStagingOp = this.runStagingOp(
			this.services.repository.discardUnstagedFiles(repoPath),
			'discard unstaged files',
			{ operation: 'discard', scope: 'unstaged' },
		);
	}

	discardStagedFiles(repoPath: string | undefined): void {
		if (!repoPath) return;

		this.sendDiscardTelemetry('staged', undefined);
		this._pendingStagingOp = this.runStagingOp(
			this.services.repository.discardStagedFiles(repoPath),
			'discard staged files',
			{ operation: 'discard', scope: 'staged' },
		);
	}

	private sendStagingTelemetry(
		action: 'stage' | 'unstage',
		scope: GraphWipStagingScope,
		filesCount: number,
		hasConflicts?: boolean,
	): void {
		if (action === 'stage') {
			this.sendTelemetryEvent('graph/wip/staging/stage', {
				scope: scope,
				'files.count': filesCount,
				hasConflicts: hasConflicts ?? this.state.wip.get()?.changes?.hasConflicts ?? false,
			});
		} else {
			this.sendTelemetryEvent('graph/wip/staging/unstage', { scope: scope, 'files.count': filesCount });
		}
	}

	private sendDiscardTelemetry(scope: GraphWipStagingDiscardScope, filesCount: number | undefined): void {
		this.sendTelemetryEvent('graph/wip/staging/discard', { scope: scope, 'files.count': filesCount });
	}

	/**
	 * Awaits the stage/unstage RPC and logs failures so they don't become unhandled rejections.
	 * No explicit refetch — the host's `git add` triggers its working-tree watcher, which
	 * pushes the updated WIP via the `workingTreeChanged` RPC event. The panel applies that
	 * push directly. The optimistic update (already fired by the caller) covers the brief
	 * window between RPC dispatch and the push arriving.
	 */
	private async runStagingOp(
		op: Promise<void>,
		context: string,
		telemetry?: { operation: GraphWipStagingOperation; scope: string },
	): Promise<void> {
		try {
			await op;
		} catch (ex) {
			if (isConnectionClosedError(ex)) {
				Logger.debug(`Staging op dropped by deliberate connection teardown (${context})`);
			} else {
				Logger.error(ex, `Staging op failed (${context})`);

				const repoPath = this.state.wip.get()?.repo.path;
				if (repoPath != null) {
					void this.refetchWipQuiet(repoPath, true);
				}
			}
			if (telemetry != null) {
				this.sendTelemetryEvent('graph/wip/staging/failed', telemetry);
			}
		}
	}

	/**
	 * Re-fetch the WIP file list without clearing enrichment (autolinks, issues, merge target,
	 * etc.). Used by explicit user refresh (mode header refresh button) — anywhere we WANT a
	 * fresh round-trip rather than waiting for the host's working-tree push. For host-driven
	 * working-tree updates, prefer `applyPushedWip` which consumes the pre-fetched WIP that
	 * the `workingTreeChanged` RPC event already carries.
	 */
	async refetchWipQuiet(repoPath: string, force?: boolean): Promise<void> {
		// Bypass the fetch dedup so we always re-query.
		this._lastFetchedKey = undefined;
		// `force` bypasses the host's `_wipStatusCache` so an explicit user refresh runs a
		// genuinely fresh `git status` instead of re-applying a possibly-stale cached value.
		await this.resources.wip.fetch(repoPath, force);
		if (this.resources.wip.status.get() !== 'success') return;

		const result = this.resources.wip.value.get();
		if (result == null) return;

		// `applyWipPayload` enforces the ordering: if a push reflecting a LATER working tree landed while this
		// refresh was in flight, this (older) result is dropped — and if this refresh is the newer read, it wins.
		// Bail on drop so the badge isn't reseeded from a payload the panel didn't apply.
		if (!this.applyWipPayload(result.wip, repoPath)) return;

		// Write the accepted response back to the graph cache, like every other fetch site. Skipping it leaves the
		// cache holding an OLDER revision than the panel just applied, so re-selecting this repo later seeds a
		// payload its own gate then rejects — a blank panel until the next push. `ingestWip` also reseeds the
		// header/row badge from the SAME `git status` the panel just applied: stats travel embedded as
		// `result.wip.stats` (one git-authoritative object), so the file list and the counts can't disagree.
		this.graphState?.ingestWip(repoPath, result.wip);
	}

	/**
	 * Re-fetch the displayed commit's details with a genuinely fresh round-trip, bypassing the
	 * `fetchDetails` dedup. Mirrors {@link refetchWipQuiet} for the commit Refresh button —
	 * enrichment chips stay visible (hydrated from cache) while the body + enrichment re-query.
	 */
	async refetchCommitQuiet(
		sha: string,
		repoPath: string,
		graphReachability?: GitCommitReachability,
		commitLite?: CommitDetails,
	): Promise<void> {
		// Bypass the fetch dedup so a same-selection click always re-queries the host.
		this._lastFetchedKey = undefined;
		await this.fetchDetails(sha, repoPath, graphReachability, { commitLite: commitLite });
	}

	/**
	 * Adopt a WIP payload pushed by the host (via the `workingTreeChanged` RPC event). Same
	 * semantics as the tail of `refetchWipQuiet` — replace local WIP in-place, mark stale when
	 * a mode is active, re-fire branch enrichment on branch identity changes — but without the
	 * round-trip fetch. Saves one `git status` per working-tree tick.
	 */
	applyPushedWip(wip: Wip): void {
		const repoPath = wip.repo?.path;
		if (repoPath == null) return;

		// While a commit for this repo is in flight, the working tree is churned by the commit's own
		// pre-commit hooks (e.g. lint-staged stashing unstaged changes), so the host emits transient
		// "all staged" statuses. Applying one would let the subsequent optimistic clear's
		// `filter(f => !f.staged)` empty the panel. Ignore it — the optimistic clear and the
		// post-commit reconciliation (once the commit completes) provide the correct state.
		if (repoPath === this._committingRepoPath) return;

		this.applyWipPayload(wip, repoPath);
	}

	/**
	 * Gates every `state.wip` write on the host's per-repo freshness marker ({@link Wip.revision}), recording it on
	 * accept. Payloads race: a debounced/delayed push can land after a newer push or a forced refresh, and a fetch
	 * can resolve after a newer push. Ordering by arrival would let any of those revert newer state, so we compare
	 * the host's marker instead and drop anything reflecting an older working tree than what's already applied.
	 * Payloads without a revision (non-Graph producers) are always accepted — they have no ordering to enforce.
	 */
	private acceptWipRevision(wip: Wip, repoPath: string): boolean {
		if (wip.revision == null) return true;

		const lastApplied = this._lastAppliedWipRevision.get(repoPath);
		if (lastApplied != null && wip.revision < lastApplied) return false;

		this._lastAppliedWipRevision.set(repoPath, wip.revision);
		return true;
	}

	/** @returns `false` if the payload was dropped as older than what's already applied (see {@link acceptWipRevision}). */
	private applyWipPayload(wip: Wip, repoPath: string): boolean {
		if (!this.acceptWipRevision(wip, repoPath)) return false;

		const prev = this.state.wip.get();
		this.state.wip.set(wip);

		// A rewrite moves the tip without shifting ahead/behind (all the branch-state refetch watches); mid-rebase it
		// waits, and a paused rebase can land with the tip it already had (an `edit` stop on the last commit)
		const tipBefore = prev?.branch?.reference?.sha;
		const rewritten = tipBefore !== wip.branch?.reference?.sha || prev?.changes?.pausedOpStatus != null;
		if (wip.changes?.pausedOpStatus != null && prev?.changes?.pausedOpStatus == null) {
			this._tipBeforePause = tipBefore;
			this._branchBeforePause = prev?.branch?.name;
		}
		// A checkout moves the tip too, onto another branch's commits — not a rewrite of these
		const branchBefore = prev?.changes?.pausedOpStatus != null ? this._branchBeforePause : prev?.branch?.name;
		const tipMovedHere =
			prev?.repo.path === repoPath &&
			rewritten &&
			wip.changes?.pausedOpStatus == null &&
			branchBefore === wip.branch?.name;

		if (this.state.activeMode.get() != null) {
			this.state.wipStale.set(true);
			const tipMoved = tipMovedHere && repoPath === this.state.activeModeRepoPath.get();

			// A working-tree change can move the files inside the current wip scope (or drop a
			// staged/unstaged row entirely). Refetch the scoped file list so the curation list and
			// the eventual run stay in agreement with the picker. Scoped to the active mode's repo so
			// a background repo's wip tick can't clobber the foreground scope's file list, and to wip
			// scopes since commit/compare scopes don't shift on a working-tree tick. (The picker
			// separately re-emits scope-change when its selection can no longer be honored, which
			// reconciles the stored scope *identity*; this covers identity-stable ticks whose file
			// set moved.)
			// A tip move's remap reloads them itself, for the scope that replaces this one
			const scope = this.state.scope.get();
			if (
				scope?.type === 'wip' &&
				repoPath === this.state.activeModeRepoPath.get() &&
				!tipMoved &&
				this._scopeBeforeTipMove == null
			) {
				void this.resources.scopeFiles.fetch(repoPath, scope);
			}

			if (tipMoved) {
				this._scopeBeforeTipMove ??= this.state.scope.get();
				void this.fetchBranchCommits(repoPath);
			}
		}

		// Commit reviews follow a rewrite whether engaged or kept for later
		if (tipMovedHere) {
			const previousTip = prev?.changes?.pausedOpStatus != null ? this._tipBeforePause : tipBefore;
			this._tipBeforePause = undefined;
			this._branchBeforePause = undefined;
			if (previousTip != null) {
				void this.followRewrittenReviews(repoPath, previousTip);
			}
		}
		const branchName = wip.branch?.name;
		if (branchName != null && prev?.branch?.name !== branchName) {
			this.fetchWipBranchEnrichment(repoPath, branchName, this.resetEnrichment());
		}
		return true;
	}

	private optimisticallyUpdateFileStaged(filePath: string, newStaged: boolean): void {
		const wip = this.state.wip.get();
		if (!wip?.changes?.files) return;

		// Direction-aware: only mutate the entry currently on the OPPOSITE side of `newStaged`.
		// For a mixed file (path appears twice — once staged, once unstaged), this collapses to
		// the correct single entry instead of flipping both, which would briefly show fully
		// staged/unstaged then flicker back to mixed when the next status fetch returns.
		const priorStaged = !newStaged;
		let changed = false;
		const nextFiles = wip.changes.files.map(f => {
			if (f.path !== filePath || f.staged !== priorStaged) return f;

			changed = true;
			return { ...f, staged: newStaged };
		});
		if (!changed) return;

		const updatedWip = { ...wip, changes: { ...wip.changes, files: nextFiles } };
		this.state.wip.set(updatedWip);
		this.graphState?.setWip(wip.repo.path, updatedWip);
	}

	private optimisticallyUpdateAllFilesStaged(staged: boolean): void {
		const wip = this.state.wip.get();
		if (!wip?.changes?.files) return;

		let changed = false;
		const nextFiles = wip.changes.files.map(f => {
			if (f.staged === staged) return f;

			changed = true;
			return { ...f, staged: staged };
		});
		if (!changed) return;

		const updatedWip = { ...wip, changes: { ...wip.changes, files: nextFiles } };
		this.state.wip.set(updatedWip);
		this.graphState?.setWip(wip.repo.path, updatedWip);
	}

	// Drops the files that the just-completed `git commit` removed from the WIP, so the panel
	// can flip to the "no changes" UI (or to the remaining unstaged subset) in the same task
	// instead of waiting for the host's debounced repo-change push to land.
	// - `all` (smart-commit / `git commit -a`): tracked changes are committed; untracked stays.
	// - Otherwise (including `--amend` without `all`): only staged entries are committed; the
	//   unstaged side of mixed files stays.
	private optimisticallyClearCommittedFiles(all: boolean): void {
		const wip = this.state.wip.get();
		if (!wip?.changes?.files?.length) return;

		const nextFiles = all
			? wip.changes.files.filter(f => f.status === '?')
			: wip.changes.files.filter(f => !f.staged);
		if (nextFiles.length === wip.changes.files.length) return;

		// When the WIP fully empties, also clear paused-op + conflict chrome — a successful
		// commit ends a paused merge/cherry-pick and can't leave conflicts behind. Partial
		// commits keep both flags as-is so a still-paused op stays visible until the host
		// push reconciles.
		const nextChanges =
			nextFiles.length === 0
				? { ...wip.changes, files: nextFiles, hasConflicts: false, pausedOpStatus: undefined }
				: { ...wip.changes, files: nextFiles };
		const updatedWip = { ...wip, changes: nextChanges };
		this.state.wip.set(updatedWip);
		this.graphState?.setWip(wip.repo.path, updatedWip);
	}

	canCommitReason(): 'no-message' | 'no-staged' | undefined {
		const message = this.state.commitMessage.get();
		const isAmend = this.state.amend.get();
		const wip = this.state.wip.get();
		const prefs = this.state.preferences.get();
		const hasStagedFiles = wip?.changes?.files?.some(f => f.staged) ?? false;
		const smartCommit = prefs?.enableSmartCommit ?? false;
		const hasChanges = (wip?.changes?.files?.length ?? 0) > 0;

		if (!message.trim()) return 'no-message';
		if (!isAmend && !hasStagedFiles && !(smartCommit && hasChanges)) return 'no-staged';
		return undefined;
	}

	canCommit(): boolean {
		return this.canCommitReason() == null;
	}

	async commit(repoPath: string | undefined, sha: string | undefined): Promise<void> {
		// Guard against double-submit while a commit RPC is already in flight.
		if (!repoPath || !this.canCommit() || this.state.committing.get()) return;

		const message = this.state.commitMessage.get();
		const isAmend = this.state.amend.get();
		const wip = this.state.wip.get();
		const hasStagedFiles = wip?.changes?.files?.some(f => f.staged) ?? false;
		const smartCommit = this.state.preferences.get()?.enableSmartCommit ?? false;

		// Wait for any in-flight staging operations
		if (this._pendingStagingOp != null) {
			await this._pendingStagingOp;
			this._pendingStagingOp = undefined;
		}

		const all = !hasStagedFiles && smartCommit;

		// Shared commit composition — emitted on both success and failure so they form a
		// comparable funnel. Privacy-safe: counts/booleans + message length only.
		const files = wip?.changes?.files;
		const composition = {
			amend: isAmend,
			all: all,
			smartCommit: smartCommit,
			hasStagedFiles: hasStagedFiles,
			'files.staged.count': files?.filter(f => f.staged).length ?? 0,
			'files.total.count': files?.length ?? 0,
			'message.length': message?.length ?? 0,
		};

		// Clear any prior error and enter the in-flight state (spinner + input lock).
		this.state.commitError.set(undefined);
		this.state.committing.set(true);
		// Suppress host WIP pushes for this repo until the commit settles (see `applyPushedWip`).
		this._committingRepoPath = repoPath;
		try {
			// `commit` returns a discriminated result and never throws for git failures — the host
			// classifies the error and presents the modal/full-output document itself.
			const result = await this.services.repository.commit(repoPath, message, { amend: isAmend, all: all });
			// Cancelled: the user backed out of a host confirmation — leave the box untouched.
			if (result.status === 'cancelled') return;

			if (result.status === 'committed') {
				this.state.commitMessage.set('');
				this.state.commitMessageDirty.set(false);
				this.state.amend.set(false);
				this.state.amendBaseSha.set(undefined);
				// Must run before `fetchDetails`, which reads `graphState.getWipState()` synchronously.
				this.optimisticallyClearCommittedFiles(all);
				this.refreshWip();
				void this.fetchDetails(sha, repoPath);
				this.sendTelemetryEvent('graph/wip/commit/succeeded', composition);
			} else {
				// Message + amend are intentionally preserved so the user can fix and retry.
				this.state.commitError.set(result.summary);
				this.sendTelemetryEvent('graph/wip/commit/failed', {
					...composition,
					reason: result.reason,
					hasOutput: result.hasOutput,
				});
			}
		} finally {
			this.state.committing.set(false);
			this._committingRepoPath = undefined;
		}
	}

	/** Fixup commit + squash: commits the current (`fixup! <subject>`) message, then immediately
	 *  rebases it onto `targetSha` — the commit the message's subject resolved to (see
	 *  `fixup.utils.ts#findFixupTargetRow`). Mirrors {@link commit} exactly (staging-op wait, gating,
	 *  in-flight flags, `all` computation, post-success cleanup, failure handling); the only
	 *  difference is the RPC call, which also does the follow-up squash host-side so the webview
	 *  doesn't have to sequence two round-trips. */
	async commitAndSquash(
		repoPath: string | undefined,
		sha: string | undefined,
		targetSha: string | undefined,
	): Promise<void> {
		// Guard against double-submit while a commit RPC is already in flight.
		if (!repoPath || !targetSha || !this.canCommit() || this.state.committing.get()) return;

		const message = this.state.commitMessage.get();
		const isAmend = this.state.amend.get();
		const wip = this.state.wip.get();
		const hasStagedFiles = wip?.changes?.files?.some(f => f.staged) ?? false;
		const smartCommit = this.state.preferences.get()?.enableSmartCommit ?? false;

		// Wait for any in-flight staging operations
		if (this._pendingStagingOp != null) {
			await this._pendingStagingOp;
			this._pendingStagingOp = undefined;
		}

		const all = !hasStagedFiles && smartCommit;

		// Shared commit composition — emitted on both success and failure so they form a
		// comparable funnel. Privacy-safe: counts/booleans + message length only.
		const files = wip?.changes?.files;
		const composition = {
			amend: isAmend,
			all: all,
			smartCommit: smartCommit,
			hasStagedFiles: hasStagedFiles,
			'files.staged.count': files?.filter(f => f.staged).length ?? 0,
			'files.total.count': files?.length ?? 0,
			'message.length': message?.length ?? 0,
		};

		// Clear any prior error and enter the in-flight state (spinner + input lock).
		this.state.commitError.set(undefined);
		this.state.committing.set(true);
		// Suppress host WIP pushes for this repo until the commit settles (see `applyPushedWip`).
		this._committingRepoPath = repoPath;
		try {
			// Same discriminated-result contract as `commit` — never throws for git failures.
			const result = await this.services.repository.commitAndSquashFixup(repoPath, message, {
				targetSha: targetSha,
				all: all,
			});
			// Cancelled: the user backed out of the pushed-target confirmation — leave the box untouched.
			if (result.status === 'cancelled') return;

			if (result.status === 'committed') {
				this.state.commitMessage.set('');
				this.state.commitMessageDirty.set(false);
				this.state.amend.set(false);
				this.state.amendBaseSha.set(undefined);
				// Must run before `fetchDetails`, which reads `graphState.getWipState()` synchronously.
				this.optimisticallyClearCommittedFiles(all);
				this.refreshWip();
				void this.fetchDetails(sha, repoPath);
				this.sendTelemetryEvent('graph/wip/commit/succeeded', composition);
			} else {
				// Message + amend are intentionally preserved so the user can fix and retry.
				this.state.commitError.set(result.summary);
				this.sendTelemetryEvent('graph/wip/commit/failed', {
					...composition,
					reason: result.reason,
					hasOutput: result.hasOutput,
				});
			}
		} finally {
			this.state.committing.set(false);
			this._committingRepoPath = undefined;
		}
	}

	async addCoauthors(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		// Wait for a pending click focus grant to land before opening the quick pick — opening it
		// mid-grant races the webview regaining focus after the picker shows, which dismisses it
		// (see `waitForFocusSettled`).
		await waitForFocusSettled();

		// Host shows the same contributor picker as the SCM `Add Co-authors…` action, pre-picking
		// anyone already in the message, and returns the selected `Name <email>` strings.
		const coauthors = await this.services.graphInspect.pickCoauthors(
			repoPath,
			this.state.commitMessage.get() || undefined,
		);
		if (coauthors == null) return; // cancelled — leave the message untouched

		this.sendTelemetryEvent('graph/wip/commit/coauthorsAdded', { count: coauthors.length });

		// Append against the live message so text typed before opening the picker is preserved.
		this.state.commitMessage.set(appendCoauthorsToMessage(this.state.commitMessage.get(), coauthors));
		// User-authored edit — survives the HEAD-move auto-clear; the debounced WIP-draft flush persists it.
		this.state.commitMessageDirty.set(true);
	}

	async loadLastCommitMessage(repoPath: string | undefined): Promise<void> {
		// Skip entirely unless we'd actually use the result: amend must be on AND the box must
		// be empty. The caller already checks both, but keeping the guard here means new
		// callers can't accidentally clobber the user's work.
		if (!repoPath || !this.state.amend.get() || this.state.commitMessage.get() !== '') return;

		const message = await this.services.repository.getLastCommitMessage(repoPath);
		if (!message) return;

		// Re-check post-await: the user could have toggled amend off, or typed in the box,
		// while the RPC was in flight. Only land the message into a still-empty box with
		// amend still on. Leave `commitMessageDirty` false — this snapshot of HEAD's message
		// is exactly what the HEAD-move auto-clear in `gl-graph-details-panel.ts` needs to be
		// able to drop when HEAD moves.
		if (this.state.amend.get() && this.state.commitMessage.get() === '') {
			this.state.commitMessage.set(message);
		}
	}

	async switchBranch(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		await waitForFocusSettled();
		notifyService(this.services.repository, 'repository/switchBranch', svc => svc.switchBranch(repoPath));
	}

	async createBranch(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		await waitForFocusSettled();
		notifyService(this.services.repository, 'repository/createBranch', svc => svc.createBranch(repoPath));
	}

	async stashSave(repoPath: string | undefined, onlyStaged?: boolean): Promise<void> {
		if (!repoPath) return;

		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.stashSave', svc =>
			svc.execute('gitlens.stashSave', { repoPath: repoPath, onlyStaged: onlyStaged }),
		);
	}

	async applyStash(repoPath: string | undefined): Promise<void> {
		if (!repoPath) return;

		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.stashesApply', svc =>
			svc.execute('gitlens.stashesApply', { repoPath: repoPath }),
		);
	}

	async createWorktree(): Promise<void> {
		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.views.createWorktree', svc =>
			svc.execute('gitlens.views.createWorktree'),
		);
	}

	async startWork(showOpenInAgent?: 'ask' | 'manual' | 'agent'): Promise<void> {
		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.startWork', svc =>
			svc.execute('gitlens.startWork', {
				source: 'graph-details' as const,
				...(showOpenInAgent != null ? { showOpenInAgent: showOpenInAgent } : {}),
			}),
		);
	}

	async startPRReview(showOpenInAgent?: 'ask' | 'manual' | 'agent'): Promise<void> {
		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.startReview', svc =>
			svc.execute('gitlens.startReview', {
				source: { source: 'graph-details' },
				...(showOpenInAgent != null ? { showOpenInAgent: showOpenInAgent } : {}),
			}),
		);
	}

	createPullRequest(repoPath: string | undefined, options?: { describeWithAI?: boolean }): void {
		if (!repoPath) return;

		const wip = this.state.wip.get();
		const branch = wip?.branch;
		const upstreamName = branch?.upstream?.name;
		if (branch?.name == null || upstreamName == null) return;

		notifyService(this.services.commands, 'command: gitlens.createPullRequestOnRemote', svc =>
			svc.execute('gitlens.createPullRequestOnRemote', {
				repoPath: repoPath,
				compare: branch.name,
				remote: getRemoteNameFromBranchName(upstreamName),
				describeWithAI: options?.describeWithAI,
			}),
		);
	}

	async rebaseOntoMergeTarget(): Promise<void> {
		const ref = this.buildMergeTargetBranchRef();
		if (ref == null) return;

		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.rebaseCurrentOnto:graph', svc =>
			svc.executeScoped('gitlens.rebaseCurrentOnto:graph', ref),
		);
	}

	async mergeMergeTargetIntoCurrent(): Promise<void> {
		const ref = this.buildMergeTargetBranchRef();
		if (ref == null) return;

		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.mergeIntoCurrent:graph', svc =>
			svc.executeScoped('gitlens.mergeIntoCurrent:graph', ref),
		);
	}

	private buildMergeTargetBranchRef(): { repoPath: string; branchId: string; branchName: string } | undefined {
		const status = this.state.wipMergeTarget.get();
		const target = status?.mergeTarget;
		const repoPath = status?.branch?.repoPath ?? target?.repoPath;
		if (target == null || repoPath == null) return undefined;

		return { repoPath: repoPath, branchId: target.id, branchName: target.name };
	}

	async openOnRemote(repoPath: string | undefined, sha: string): Promise<void> {
		if (!repoPath) return;

		await waitForFocusSettled();
		notifyService(this.services.commands, 'command: gitlens.openOnRemote', svc =>
			svc.execute('gitlens.openOnRemote', {
				repoPath: repoPath,
				resource: { type: 'commit' satisfies `${RemoteResourceType.Commit}`, sha: sha },
			}),
		);
	}

	changeFilesLayout(layout: ViewFilesLayout): void {
		const prefs = this.state.preferences.get();
		if (!prefs?.files) return;

		const files = { ...prefs.files, layout: layout };
		this.state.preferences.set({ ...prefs, files: files });
		void this.services.config.update('views.commitDetails.files.layout', layout);
	}
}

/**
 * Maps the active details mode to the AI model scope it owns. Compose, review, and resolve each
 * maintain their own remembered model; compare (and `null`) read the global default.
 */
function scopeForActiveMode(
	mode: 'review' | 'compose' | 'resolve' | 'compare' | null | undefined,
): 'compose' | 'review' | 'resolve' | undefined {
	// Compose, review, and resolve each maintain their own remembered model; compare (and `null`)
	// read the global default.
	return mode === 'compose' || mode === 'review' || mode === 'resolve' ? mode : undefined;
}
