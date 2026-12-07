import { createWipRowId } from '@gitkraken/commit-graph/wip/identity.js';
import { Uri } from 'vscode';
import type { Account } from '@gitlens/git/models/author.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { GitGraph } from '@gitlens/git/models/graph.js';
import type { GitGraphSession } from '@gitlens/git/models/graphSession.js';
import type {
	PullRequest,
	PullRequestMergeQueueEntry,
	PullRequestReviewDecision,
	PullRequestStackInfo,
} from '@gitlens/git/models/pullRequest.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider } from '@gitlens/git/models/remoteProvider.js';
import type { GitStatus } from '@gitlens/git/models/status.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import { getPullRequestNumberFromUrl, isPullRequestInMergeQueue } from '@gitlens/git/utils/pullRequest.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { getDefaultRemoteOrOrigin } from '@gitlens/git/utils/remote.utils.js';
import { createRevisionRange } from '@gitlens/git/utils/revision.utils.js';
import { sortBranches, sortRemotes, sortTags, sortWorktrees } from '@gitlens/git/utils/sorting.js';
import type { SupportedCloudIntegrationIds } from '@gitlens/integrations/constants.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '@gitlens/integrations/constants.js';
import type { GitHostIntegration } from '@gitlens/integrations/index.js';
import {
	getAzureRepositoryIdentity,
	getIntegrationIdForRemote,
	getPullRequestFieldPresence,
	isAzureProviderId,
	toActionablePullRequestInput,
} from '@gitlens/integrations/index.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import { getBranchNameWithoutRemote, getRemoteNameFromBranchName } from '@gitlens/utils/gitRefs.js';
import { Logger } from '@gitlens/utils/logger.js';
import { areEqual } from '@gitlens/utils/object.js';
import { pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import type { ConnectCloudIntegrationsCommandArgs } from '../../../commands/cloudIntegrations.js';
import type { GlCommands } from '../../../constants.commands.js';
import type { StoredGraphExcludedRef } from '../../../constants.storage.js';
import type { Container } from '../../../container.js';
import { getPresentableErrorMessage } from '../../../errors.js';
import * as BranchActions from '../../../git/actions/branch.js';
import * as RemoteActions from '../../../git/actions/remote.js';
import * as RepoActions from '../../../git/actions/repository.js';
import * as StashActions from '../../../git/actions/stash.js';
import * as TagActions from '../../../git/actions/tag.js';
import * as WorktreeActions from '../../../git/actions/worktree.js';
import type { GlRepository } from '../../../git/models/repository.js';
import {
	getBranchLandedDeleteContext,
	getBranchLandedStatus,
	getBranchMergeTargetStatusInfo,
	getPullRequestBranchLandedStatus,
} from '../../../git/utils/-webview/branch.landed.utils.js';
import { getBranchWorktree, getPullRequestHeadLocalBranch } from '../../../git/utils/-webview/branch.utils.js';
import {
	getBestRemoteWithIntegration,
	getRemoteIntegration,
	remoteSupportsIntegration,
} from '../../../git/utils/-webview/remote.utils.js';
import { getOpenedWorktreesByBranch } from '../../../git/utils/-webview/worktree.utils.js';
import { isSubscriptionTrialOrPaidFromState } from '../../../plus/gk/utils/subscription.utils.js';
import { getViewerAccountKey } from '../../../plus/launchpad/launchpadIdentity.js';
import {
	canonicalizeViewerIdentity,
	categorizePullRequests,
	isSupportedLaunchpadIntegrationId,
} from '../../../plus/launchpad/launchpadProvider.js';
import type { LaunchpadActionCategory } from '../../../plus/launchpad/models/launchpad.js';
import {
	getLaunchpadActionCategory,
	getMergeQueueActionCategory,
	launchpadCategoryToGroupMap,
	launchpadPriorityGroups,
} from '../../../plus/launchpad/models/launchpad.js';
import {
	getReviewNotRequiredActionCategory,
	isReviewDecisionReportingProvider,
} from '../../../plus/launchpad/utils/reviewRequirement.utils.js';
import { executeCommand } from '../../../system/-webview/command.js';
import type { ConfigPath } from '../../../system/-webview/configuration.js';
import { configuration } from '../../../system/-webview/configuration.js';
import type { EventVisibilityBuffer, SubscriptionTracker } from '../../rpc/eventVisibilityBuffer.js';
import { createRpcEvent } from '../../rpc/eventVisibilityBuffer.js';
import type { SharedMergeTargetStatusSource } from '../../rpc/services/branches.js';
import type { DeleteBranchOrWorktreeRefs } from '../../shared/branchRefs.js';
import type {
	GetOverviewEnrichmentResponse,
	GetOverviewWipResponse,
	OverviewRecentThreshold,
} from '../../shared/overviewBranches.js';
import { getBranchOverviewType, toOverviewBranch } from '../../shared/overviewBranches.js';
import {
	getOverviewEnrichment,
	getOverviewWip,
	serializePullRequestMergeQueue,
	serializePullRequestMergeQueueRemoval,
} from '../../shared/overviewEnrichment.utils.js';
import type { WebviewHost } from '../../webviewProvider.js';
import type { GraphServices } from './graphService.js';
import { markSidebarInlineInvocation } from './graphSidebarActionTelemetry.js';
import { buildBranchContextSuffix, buildPullRequestContextSuffix, restampFilterRefId } from './graphWebview.utils.js';
import type {
	DidGetSidebarDataParams,
	GetOverviewParams,
	GraphBranchContextValue,
	GraphItemRefContext,
	GraphItemTypedContext,
	GraphOverviewBranch,
	GraphOverviewData,
	GraphPullRequestContextValue,
	GraphPullRequestSheetData,
	GraphRemoteContextValue,
	GraphSidebarItemOrigin,
	GraphSidebarPanel,
	GraphSidebarPullRequest,
	GraphSidebarPullRequestsEmptyState,
	GraphSidebarWorktree,
	GraphStashContextValue,
	GraphTagContextValue,
	SidebarWorktreeChange,
} from './protocol.js';
import { sidebarItemOrigin } from './protocol.js';
import { getMergeQueueBaseBranches, joinPullRequestMergeQueue } from './sidebarMergeQueue.utils.js';

/** Collaborators the panels cluster reaches for on the host provider, assembled by
 *  `GraphWebviewProvider.createGraphPanelsContext()`. `getRepository`/`getSession`/`getLoading` read
 *  live provider state; `getPinnedRefId`/`getExcludedRefsByRepo` read the provider's stored filters through
 *  its home-aware key — `getPinnedRefId` returns its id already re-stamped onto the LIVE path passed to it,
 *  while `getExcludedRefsByRepo` returns raw ids every caller here re-stamps (see `restampFilterRefId`);
 *  `fetchWipStatus`/
 *  `computeWorktreeChanges` forward into the WIP service's caches (kept there); `fireSidebarInvalidated`
 *  fires the provider's `sidebarInvalidated` RPC event (that transport stays wired in `getRpcServices`). */
export type GraphPanelsServiceContext = {
	container: Container;
	host: WebviewHost<'gitlens.views.graph' | 'gitlens.graph'>;
	getRepository: () => GlRepository | undefined;
	getSession: () => GitGraphSession | undefined;
	getLoading: () => Promise<GitGraph> | undefined;
	getPinnedRefId: (livePath: string) => string | undefined;
	getExcludedRefsByRepo: () => Record<string, StoredGraphExcludedRef> | undefined;
	fetchWipStatus: (path: string, signal?: AbortSignal) => Promise<GitStatus | undefined>;
	computeWorktreeChanges: (worktrees: GitWorktree[]) => void;
	getLastWorktreeChange: (path: string) => SidebarWorktreeChange | undefined;
	fireSidebarInvalidated: () => void;
	/** Hands over a pull request just read past the cache, so surfaces outside the panels (the header's PR pill)
	 *  can catch up with it. */
	didReadFreshPullRequest: (pr: PullRequest) => void;
	getSharedMergeTargetStatus: SharedMergeTargetStatusSource;
};

/** Page size for the Overview panel's "Load More" older-branches paging — how many additional
 *  older branches one page reveals. Mirrored on the webview side (`graph-overview.ts`); the host
 *  never sees a page size larger than what the webview asks for via `olderLimit`, but this bounds a
 *  malformed/oversized request. */
const overviewOlderBranchesMaxLimit = 500;

/** Open-PR list TTL. Matches Launchpad's list-level cache, which fronts the same kind of query. */
const pullRequestsCacheExpiration = 30 * 60 * 1000;
/** TTL for an *empty* list, which is the one answer that can be wrong without ever reporting a failure —
 *  GitLab's search converts an API failure into `[]`, indistinguishable from a repo with no open pull
 *  requests. Hold it only long enough to keep a burst of panel opens to a single request. */
const pullRequestsEmptyCacheExpiration = 60 * 1000;
/** TTL while any listed pull request is queued: merge queues move in minutes. Matches the queued expiry in
 *  `src/cache.ts`. */
const pullRequestsQueuedCacheExpiration = 5 * 60 * 1000;
/** Page size for the open-PR walk. Paging is sequential, so a big page is the difference between one
 *  round trip and many — this is a browse list, not an export. */
const pullRequestsPageSize = 100;
/** Upper bound on the page walk, so a repo with a huge backlog can't stall the panel. With the page
 *  size above this is 300 pull requests, well past what anyone browses in a side bar. */
const pullRequestsMaxPages = 3;
/** Bound on resolving the panel's viewer, which is a network call with no timeout of its own and which the
 *  rows wait on. Long enough for a cold account lookup over a slow connection, short enough that a hung one
 *  can't hold the list back; past it the rows categorize viewer-less. */
const viewerAccountTimeout = 3000;

/** The pull-requests panel's cached fetch: the open-PR list plus its Launchpad categorization (keyed by the
 *  pull request itself). Both come from one shared promise, so a row never waits on a categorization the
 *  cache has already paid for. An `undefined` list means nothing answered — a failed lookup or a host
 *  that can't be asked — and never that the repo has no open pull requests. */
type SidebarPullRequests = {
	prs: PullRequest[] | undefined;
	launchpadByPr: Map<PullRequest, NonNullable<GraphSidebarPullRequest['launchpad']>> | undefined;
	/** INTERIM (goals S6): GitHub.com merge-queue entries joined by number, for rows whose read selected none. */
	mergeQueueByNumber?: Map<number, PullRequestMergeQueueEntry>;
};

/** The project an Azure DevOps remote names, which its repo-scoped pull request read requires. Azure names a
 *  repository `{project}/_git/{repo}`, but a remote URL that doesn't parse into that form (an unrecognized
 *  layout) leaves `undefined`. */
function getAzureProjectName(remote: GitRemote<RemoteProvider>): string | undefined {
	const { owner, name } = remote.provider.repoDesc as { owner?: string; name?: string };
	if (owner == null || name == null) return undefined;

	return getAzureRepositoryIdentity({ owner: owner, name: name }).projectName;
}

/** Whether a pull request's url names the repository this remote's provider points at (same host, and its path
 *  under the repository's). An unparseable url is a mismatch — nothing safe to read by number from it. */
function isPullRequestUrlInRemote(url: string, provider: RemoteProvider): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}

	return (
		parsed.host.toLowerCase() === provider.domain.toLowerCase() &&
		`${parsed.pathname.toLowerCase()}/`.startsWith(`/${provider.path.toLowerCase()}/`)
	);
}

/** The checked-out branch's name, for deciding whether a pull request's head is already here. Matched by
 *  short name because that's how the deep link the row's actions run decides to skip the switch — a name
 *  match there means the action becomes a no-op, so the row must not offer it. */
function getCurrentBranchName(graph: GitGraph): string | undefined {
	for (const b of graph.branches.values()) {
		if (b.current) return b.name;
	}
	return undefined;
}

/** Reverse tracking map (upstream name → local branch), the same pass the remotes panel makes. Lets a
 *  pull request whose head is checked out focus the local branch, not a `remotes/*` ref, and name that
 *  branch's worktree — both without another walk of `graph.branches`. */
function buildLocalBranchesByUpstream(graph: GitGraph): {
	localByUpstream: Map<string, GitBranch>;
	/** Remote branch names present in this repository. Focus needs it: a pull request's head is named
	 *  `<remote>/<branch>` whether or not it was ever fetched, and scoping to a ref that isn't here
	 *  leaves the graph focused on nothing. Collected by name (not by the map's key) so it doesn't
	 *  depend on how branch ids happen to be built. */
	remoteNames: Set<string>;
} {
	const localByUpstream = new Map<string, GitBranch>();
	const remoteNames = new Set<string>();
	for (const b of graph.branches.values()) {
		if (b.remote) {
			remoteNames.add(b.name);
		} else if (b.upstream != null && !b.upstream.missing) {
			localByUpstream.set(b.upstream.name, b);
		}
	}
	return { localByUpstream: localByUpstream, remoteNames: remoteNames };
}

/** Whether a category paints a row indicator, which is what makes it worth preserving over an overlay.
 *  Resolved through the same maps the webview's `getLaunchpadItemGroup`/`getLaunchpadItemGrouping` pair
 *  uses, and carrying that pair's draft carve-out, so the host can't come to a different answer than the
 *  surface it's deciding for. */
function rendersIndicator(category: LaunchpadActionCategory, isDraft: boolean | undefined): boolean {
	// A draft nobody has been asked to review yet is a draft, not a blocked pull request, and the webview
	// renders nothing for it. Reading it as indicator-bearing here would skip the blocker overlay for a row
	// that then shows nothing at all — a conflicted draft with no indicator anywhere.
	if (isDraft && category === 'unassigned-reviewers') return false;

	const group = launchpadCategoryToGroupMap.get(category);
	return group != null && launchpadPriorityGroups.includes(group);
}

/** Host-side panels cluster for the graph, split out of `GraphWebviewProvider` (R3). Owns the Overview
 *  panel (data production + the `_lastSentOverview` dedup gate + `_overviewRecentThreshold` timeframe +
 *  the WIP/enrichment fetch handlers) and the Sidebar panels (branches/pull-requests/remotes/stashes/tags/
 *  worktrees data production + toggle/refresh/action handlers). The provider keeps the IPC forwarders and
 *  the RPC wiring and injects the collaborators via {@link GraphPanelsServiceContext}. */
export class GraphPanelsService {
	constructor(private readonly context: GraphPanelsServiceContext) {}

	private get container(): Container {
		return this.context.container;
	}
	private get host(): WebviewHost<'gitlens.views.graph' | 'gitlens.graph'> {
		return this.context.host;
	}
	private get repository(): GlRepository | undefined {
		return this.context.getRepository();
	}
	private get _graphSession(): GitGraphSession | undefined {
		return this.context.getSession();
	}

	// Timeframe for the Overview panel's "Recent" section. Seeded from the `graph:state` memento
	// in `getState`, updated in-place by `onGetOverview` when the webview changes it.
	private _overviewRecentThreshold: OverviewRecentThreshold = 'OneWeek';
	// How many older-than-threshold branches to include in `GraphOverviewData.older`. Updated in-place
	// by `onGetOverview` when the webview changes it (paging via "Load More"). Not persisted — each
	// panel mount/refresh starts back at 0, matching the webview's own `_olderLimit` reset.
	private _overviewOlderLimit = 0;
	// Last overview shipped to the webview. `setGraph` fires `notifyDidChangeOverview` on every graph
	// reload (repo/visibility/filter change, refresh); most reloads reproduce the prior overview, so
	// a deep-equal gate skips the redundant serialize + webview re-render. Cleared in `setGraph` on
	// graph identity change.
	private _lastSentOverview: GraphOverviewData | undefined;
	// `save-last`: the payload is a complete overview snapshot, so a hidden webview only ever needs the
	// newest one — the `EventVisibilityBuffer` replays it on show.
	private readonly _overviewChangedEvent = createRpcEvent<GraphOverviewData>('overviewChanged', 'save-last');
	// Open PRs (and their categorization) for the pull-requests panel, keyed by repo + integration +
	// remote. Holds the promise (not the value) so concurrent opens share one request; dropped on
	// rejection so a failure doesn't stick for the full TTL.
	private _pullRequestsCache: { key: string; expiresAt: number; promise: Promise<SidebarPullRequests> } | undefined;

	get overviewRecentThreshold(): OverviewRecentThreshold {
		return this._overviewRecentThreshold;
	}

	/** Seeds the Overview "Recent" timeframe from the persisted memento (`getState`), before the first
	 *  `getOverviewData()` runs. */
	setOverviewRecentThreshold(value: OverviewRecentThreshold): void {
		this._overviewRecentThreshold = value;
	}

	/** Clear the overview dedup gate — the data controller calls this on graph identity change so the
	 *  next `notifyDidChangeOverview` always ships. */
	clearLastSentOverview(): void {
		this._lastSentOverview = undefined;
	}

	async onGetOverview(params?: GetOverviewParams): Promise<GraphOverviewData> {
		if (params?.recentThreshold != null) {
			this._overviewRecentThreshold = params.recentThreshold;
		}

		if (params?.olderLimit != null) {
			this._overviewOlderLimit = Math.max(0, Math.min(params.olderLimit, overviewOlderBranchesMaxLimit));
		}
		try {
			if (this._graphSession == null) {
				await this.context.getLoading()?.catch(() => undefined);
			}

			return this.getOverviewData() ?? { active: [], recent: [] };
		} catch (ex) {
			Logger.error(ex, 'GraphWebviewProvider', 'onGetOverview');
			// Ship a structurally-valid shape so the frontend's `.length`/`.map` reads don't crash.
			return { active: [], recent: [], error: getPresentableErrorMessage(ex) };
		}
	}

	async onGetOverviewWip(
		branchIds: string[],
		cheap?: boolean,
		signal?: AbortSignal,
	): Promise<GetOverviewWipResponse> {
		signal?.throwIfAborted();
		if (branchIds.length === 0 || this._graphSession == null || this.repository == null) return {};

		// Visibility-refresh path: webview asks for current overview WIP on panel mount / focus.
		// Default mode routes through the shared `_wipStatusCache`, so when the per-event push has
		// just populated entries (within 10s TTL) this is essentially free — no extra `git status`.
		// Cold entries (off-screen worktree without active watcher) miss → fetched once →
		// populated for any subsequent reader (rich hover, worktrees panel, next event push).
		// `cheap` mode (Recent worktree-backed cards) probes `status.hasWorkingChanges()` per
		// worktree — `@gate`d at the sub-provider so concurrent identical calls dedup. It bypasses
		// the status cache entirely; the breakdown arrives later via the hover-triggered detailed
		// fetch which goes through the cache.
		try {
			return await this.computeOverviewWipFromCache(branchIds, cheap);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			Logger.error(ex, 'GraphWebviewProvider', 'onGetOverviewWip');
			// Record-shaped response — empty map is safe; frontend reads `response[sha]` and gets `undefined`.
			return {};
		}
	}

	async onGetOverviewWipDetailed(branchIds: string[], signal?: AbortSignal): Promise<GetOverviewWipResponse> {
		signal?.throwIfAborted();
		if (branchIds.length === 0 || this._graphSession == null || this.repository == null) return {};

		try {
			return await this.computeOverviewWipFromCache(branchIds);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			Logger.error(ex, 'GraphWebviewProvider', 'onGetOverviewWipDetailed');
			return {};
		}
	}

	private computeOverviewWipFromCache(branchIds: string[], cheap?: boolean): Promise<GetOverviewWipResponse> {
		const data = this._graphSession!.current;
		// Cheap mode probes `hasWorkingChanges()` directly (dirty bit only) and bypasses the
		// shared `_wipStatusCache`; the cheap probe's `@gate` dedups concurrent identical calls.
		// Full breakdown arrives on hover via the non-cheap path through the cache.
		const options = cheap
			? { cheap: true }
			: {
					fetchStatus: (path: string, signal?: AbortSignal) => this.context.fetchWipStatus(path, signal),
				};
		return getOverviewWip(
			this.container,
			data.branches.values(),
			data.worktreesByBranch ?? new Map(),
			branchIds,
			options,
		);
	}

	async onGetOverviewEnrichment(branchIds: string[], signal?: AbortSignal): Promise<GetOverviewEnrichmentResponse> {
		signal?.throwIfAborted();
		if (branchIds.length === 0 || this._graphSession == null || this.repository == null) return {};

		try {
			const subscription = await this.container.subscription.getSubscription();
			signal?.throwIfAborted();
			const isPro = isSubscriptionTrialOrPaidFromState(subscription.state);

			return await getOverviewEnrichment(
				this.container,
				this._graphSession.current.branches.values(),
				branchIds,
				{
					isPro: isPro,
					resolveLaunchpad: true,
					// Merge-target is fetched lazily by the overview card on hover (and by the click-to-scope
					// path in `graph-app`) via `BranchesService.getMergeTargetStatus`, so initial enrichment
					// doesn't block on ~4 git/integration ops per branch. The resolved value is then merged
					// back into shared `overviewEnrichment` state via `mergeMergeTargetIntoEnrichment` so the
					// scope-anchor's `reconcileScopeMergeTarget` hook still backfills the tip SHA.
					skipMergeTarget: true,
				},
			);
		} catch (ex) {
			// Rethrow rather than resolving `{}` — `publishOverviewEnrichment` treats an empty result as
			// authoritative and would drop every previously-published entry, blanking the overview cards
			Logger.error(ex, 'GraphWebviewProvider', 'onGetOverviewEnrichment');
			throw ex;
		}
	}

	getOverviewData(): GraphOverviewData | undefined {
		const active: GraphOverviewData['active'] = [];
		const recent: GraphOverviewData['recent'] = [];
		const older: GraphOverviewBranch[] = [];

		if (this._graphSession == null || this.repository == null) {
			return undefined;
		}

		const data = this._graphSession.current;
		const worktreesByBranch = data.worktreesByBranch ?? new Map();
		const pinnedRefId = this.context.getPinnedRefId(data.repoPath);
		const { hiddenIds } = this.getHiddenRefState(data.repoPath);
		const hasRemotes = data.remotes.size > 0;

		for (const branch of data.branches.values()) {
			if (branch.remote) continue;

			const branchType = getBranchOverviewType(
				branch,
				worktreesByBranch,
				this._overviewRecentThreshold,
				'OneYear',
			);
			switch (branchType) {
				case 'active':
					active.push({
						...toOverviewBranch(branch, worktreesByBranch, true),
						// Same context vocabulary as the sidebar branches panel — see `buildBranchContext`.
						// Overview never lists remote branches, so `hiddenByRemote` is always `false` here.
						context: this.buildBranchContext(
							branch,
							data.repoPath,
							pinnedRefId,
							hiddenIds,
							false,
							hasRemotes,
						),
					});
					break;
				case 'recent':
					recent.push({
						...toOverviewBranch(branch, worktreesByBranch, false),
						context: this.buildBranchContext(
							branch,
							data.repoPath,
							pinnedRefId,
							hiddenIds,
							false,
							hasRemotes,
						),
					});
					break;
				// 'stale' and `undefined` both fall outside the Recent threshold — pageable via "Load More"
				// rather than dropped.
				default:
					older.push({
						...toOverviewBranch(branch, worktreesByBranch, false),
						context: this.buildBranchContext(
							branch,
							data.repoPath,
							pinnedRefId,
							hiddenIds,
							false,
							hasRemotes,
						),
					});
					break;
			}
		}

		recent.sort((a, b) => (b.timestamp ?? -1) - (a.timestamp ?? -1));

		const overview: GraphOverviewData = { active: active, recent: recent };
		if (older.length > 0) {
			older.sort((a, b) => (b.timestamp ?? -1) - (a.timestamp ?? -1));
			overview.olderTotal = older.length;
			if (this._overviewOlderLimit > 0) {
				overview.older = older.slice(0, this._overviewOlderLimit);
			}
		}
		return overview;
	}

	@trace()
	notifyDidChangeOverview(): void {
		const overview = this.getOverviewData();
		// No graph/repo yet — the data isn't ready. Pushing this would clobber a real overview the
		// webview already has (or is about to receive) with a not-ready snapshot.
		if (overview == null) return;

		// Skip identical pushes — most graph reloads reproduce the prior overview verbatim. The
		// `EventVisibilityBuffer` (save-last) replays the latest emission to a hidden/not-yet-ready
		// webview, so there's no requeue-by-type bookkeeping to do here anymore.
		if (this._lastSentOverview != null && areEqual(overview, this._lastSentOverview)) {
			return;
		}

		this._lastSentOverview = overview;
		this._overviewChangedEvent.fire(overview);
	}

	/** Mirrors {@link GraphSearchService.createServices} — the Overview panel's RPC service surface,
	 *  wired against the shared `EventVisibilityBuffer`/`SubscriptionTracker` from `getRpcServices`. */
	createServices(buffer?: EventVisibilityBuffer, tracker?: SubscriptionTracker): Pick<GraphServices, 'overview'> {
		return {
			overview: {
				getOverview: params => this.onGetOverview(params),
				getWip: (branchIds, cheap, signal) => this.onGetOverviewWip(branchIds, cheap, signal),
				getWipDetailed: (branchIds, signal) => this.onGetOverviewWipDetailed(branchIds, signal),
				getEnrichment: (branchIds, signal) => this.onGetOverviewEnrichment(branchIds, signal),
				onOverviewChanged: this._overviewChangedEvent.subscribe(buffer, tracker),
			},
		};
	}

	async onGetSidebarData(
		params: { panel: GraphSidebarPanel; displayed?: boolean },
		signal?: AbortSignal,
	): Promise<DidGetSidebarDataParams> {
		const graph = this._graphSession?.current ?? (await this.context.getLoading()?.catch(() => undefined));
		signal?.throwIfAborted();
		if (graph == null) return { panel: params.panel, items: [] };

		switch (params.panel) {
			case 'branches':
				return this.getSidebarBranches(graph);
			case 'pullRequests':
				return this.getSidebarPullRequests(graph, signal);
			case 'remotes':
				return this.getSidebarRemotes(graph);
			case 'stashes':
				return this.getSidebarStashes(graph);
			case 'tags':
				return this.getSidebarTags(graph);
			case 'worktrees':
				return this.getSidebarWorktrees(graph, params.displayed);
			default:
				return { panel: params.panel, items: [] };
		}
	}

	/** The stored `excludeRefs` filter, split into a per-id set (individually hidden branches/tags) and a
	 *  per-remote-name map (remotes hidden wholesale via the `name: '*'` wildcard entry, to the ids
	 *  exempted from that hide — the wildcard's `except`, empty when none). Sidebar rows bake these into
	 *  their `webviewItem` token as `+hidden`/`+hiddenbyremote` — see `getSidebarBranches`,
	 *  `getSidebarRemotes`, `getSidebarTags`. `+hiddenbyremote` is baked in ONLY for a branch that isn't
	 *  exempted; the remote header row itself keeps `+hidden` regardless of exceptions. Every returned id is
	 *  re-stamped onto `livePath`, since the bucket read is home-keyed — see {@link restampFilterRefId}. */
	private getHiddenRefState(livePath: string): { hiddenIds: Set<string>; hiddenRemotes: Map<string, Set<string>> } {
		const storedExcludeRefs = this.context.getExcludedRefsByRepo();
		const hiddenIds = new Set<string>();
		const hiddenRemotes = new Map<string, Set<string>>();
		if (storedExcludeRefs != null) {
			for (const id in storedExcludeRefs) {
				const stored = storedExcludeRefs[id];
				if (stored.type === 'remote' && stored.name === '*') {
					if (stored.owner) {
						hiddenRemotes.set(
							stored.owner,
							new Set(stored.except?.map(exceptId => restampFilterRefId(exceptId, livePath))),
						);
					}
				} else {
					hiddenIds.add(restampFilterRefId(stored.id, livePath));
				}
			}
		}
		return { hiddenIds: hiddenIds, hiddenRemotes: hiddenRemotes };
	}

	private getProviderByRemote(graph: GitGraph): Map<string, { name: string; icon: string }> {
		const providerByRemote = new Map<string, { name: string; icon: string }>();
		for (const r of graph.remotes.values()) {
			if (r.provider?.name) {
				providerByRemote.set(r.name, { name: r.provider.name, icon: r.provider.icon });
			}
		}
		return providerByRemote;
	}

	/**
	 * Builds a local/remote branch's native right-click context (the `gitlens:branch...` webviewItem and
	 * its `webviewItemValue`) — shared by the sidebar branches panel and the Overview panel's branch
	 * cards so the two surfaces can't drift out of the same menu. `hiddenByRemote` only ever applies to a
	 * remote branch under a wildcard-hidden remote (see `getHiddenRefState`); the Overview panel only
	 * ever lists local branches, so its caller always passes `false`.
	 */
	private buildBranchContext(
		b: GitBranch,
		repoPath: string,
		pinnedRefId: string | undefined,
		hiddenIds: Set<string>,
		hiddenByRemote: boolean,
		hasRemotes: boolean,
	): GraphItemRefContext<GraphBranchContextValue> & GraphSidebarItemOrigin {
		return {
			webview: this.host.id,
			webviewItemOrigin: sidebarItemOrigin,
			webviewItem: buildBranchContextSuffix(b, {
				isCheckedOut: b.worktree != null && b.worktree !== false,
				pinnedRefId: pinnedRefId,
				hiddenIds: hiddenIds,
				hiddenByRemote: hiddenByRemote,
				hasRemotes: hasRemotes,
			}),
			webviewItemValue: {
				type: 'branch',
				ref: createReference(b.name, repoPath, {
					id: b.id,
					refType: 'branch',
					name: b.name,
					remote: b.remote,
					upstream: b.upstream,
				}),
			},
		};
	}

	private getSidebarBranches(graph: GitGraph) {
		const providerByRemote = this.getProviderByRemote(graph);
		const pinnedRefId = this.context.getPinnedRefId(graph.repoPath);
		const { hiddenIds, hiddenRemotes } = this.getHiddenRefState(graph.repoPath);
		const hasRemotes = graph.remotes.size > 0;

		const branchCfg = configuration.get('views.branches.branches');
		// Shares the Branches view's setting, but not its dedupe — that view drops remote branches with a
		// local counterpart only because it strips the remote prefix; we keep it, so both can coexist.
		const showRemoteBranches = configuration.get('views.branches.showRemoteBranches');
		const defaultRemote = showRemoteBranches
			? getDefaultRemoteOrOrigin([...graph.remotes.values()])?.name
			: undefined;

		const sorted = sortBranches(
			[...graph.branches.values()].filter(
				b => !b.remote || (defaultRemote != null && b.remoteName === defaultRemote),
			),
			{
				current: true,
				orderBy: configuration.get('sortBranchesBy'),
				openedWorktreesByBranch: getOpenedWorktreesByBranch(graph.worktreesByBranch),
			},
		);

		const items = sorted.map(b => {
			// Exclude the default worktree from the worktree indicator (matches view behavior)
			const isCheckedOut = b.worktree != null && b.worktree !== false;
			const hasWorktree = isCheckedOut && !b.worktree.isDefault;
			const worktree = graph.worktreesByBranch?.get(b.id);
			// A remote branch names its own remote; a local one only reaches a provider through its upstream
			const remoteName = b.remote
				? b.remoteName
				: b.upstream
					? getRemoteNameFromBranchName(b.upstream.name)
					: undefined;
			const provider = remoteName ? providerByRemote.get(remoteName) : undefined;
			// The remote's exception set, when the whole remote is wildcard-hidden. Excepted from it:
			// still `b.remote`, but not `+hiddenbyremote`.
			const remoteExcept = remoteName != null ? hiddenRemotes.get(remoteName) : undefined;
			const hiddenByRemote = b.remote && remoteExcept != null && !remoteExcept.has(b.id);
			return {
				name: b.name,
				sha: b.sha,
				current: b.current,
				remote: b.remote,
				status: b.status,
				upstream: b.upstream ? { name: b.upstream.name, missing: b.upstream.missing } : undefined,
				tracking: b.upstream?.state,
				worktree: hasWorktree,
				worktreeOpened: worktree?.opened || undefined,
				checkedOut: isCheckedOut || undefined,
				disposition: b.disposition || undefined,
				date: b.date?.getTime(),
				providerName: provider?.name,
				providerIcon: provider?.icon,
				starred: b.starred || undefined,
				pinned: (pinnedRefId != null && b.id === pinnedRefId) || undefined,
				context: this.buildBranchContext(b, graph.repoPath, pinnedRefId, hiddenIds, hiddenByRemote, hasRemotes),
			};
		});
		return {
			panel: 'branches' as const,
			items: items,
			layout: branchCfg.layout,
			compact: branchCfg.compact,
			showRemoteBranches: showRemoteBranches,
		};
	}

	private async getSidebarRemotes(graph: GitGraph) {
		const sorted = sortRemotes([...graph.remotes.values()]);
		const branchOrderBy = configuration.get('sortBranchesBy');
		const pinnedRefId = this.context.getPinnedRefId(graph.repoPath);
		const { hiddenIds, hiddenRemotes } = this.getHiddenRefState(graph.repoPath);
		const branchesByRemote = new Map<string, GitBranch[]>();
		// Reverse tracking map (upstream name → local branch name) so each remote branch can name the
		// local branch that tracks it. Same pass as the grouping — no extra git work.
		const localByUpstream = new Map<string, string>();
		for (const b of graph.branches.values()) {
			if (!b.remote) {
				if (b.upstream != null && !b.upstream.missing) {
					localByUpstream.set(b.upstream.name, b.name);
				}
				continue;
			}

			const remote = getRemoteNameFromBranchName(b.name);
			let arr = branchesByRemote.get(remote);
			if (arr == null) {
				arr = [];
				branchesByRemote.set(remote, arr);
			}
			arr.push(b);
		}
		const items = await Promise.all(
			sorted.map(async r => {
				const rBranches = sortBranches(branchesByRemote.get(r.name) ?? [], {
					current: false,
					orderBy: branchOrderBy,
				});
				// The remote's exception set, when the whole remote is wildcard-hidden.
				const remoteExcept = hiddenRemotes.get(r.name);
				const branches = rBranches.map(b => ({
					name: getBranchNameWithoutRemote(b.name),
					sha: b.sha,
					localBranch: localByUpstream.get(b.name),
					pinned: (pinnedRefId != null && b.id === pinnedRefId) || undefined,
					context: {
						webview: this.host.id,
						webviewItemOrigin: sidebarItemOrigin,
						webviewItem: `gitlens:branch+remote${b.starred ? '+starred' : ''}${
							pinnedRefId != null && b.id === pinnedRefId ? '+pinned' : ''
						}${
							hiddenIds.has(b.id) ? '+hidden' : ''
						}${remoteExcept != null && !remoteExcept.has(b.id) ? '+hiddenbyremote' : ''}`,
						webviewItemValue: {
							type: 'branch',
							ref: createReference(b.name, graph.repoPath, {
								id: b.id,
								refType: 'branch',
								name: b.name,
								remote: true,
							}),
						},
					} satisfies GraphItemRefContext<GraphBranchContextValue> & GraphSidebarItemOrigin,
				}));

				let connected: boolean | undefined;
				if (remoteSupportsIntegration(r)) {
					const integration = await getRemoteIntegration(r);
					connected = integration?.maybeConnected ?? (await integration?.isConnected()) ?? false;
				}

				let webviewItem = 'gitlens:remote';
				if (r.default) {
					webviewItem += '+default';
				}
				if (connected != null) {
					webviewItem += connected ? '+connected' : '+disconnected';
				}
				if (hiddenRemotes.has(r.name)) {
					webviewItem += '+hidden';
				}

				return {
					name: r.name,
					url: r.urls[0]?.url,
					isDefault: r.default,
					providerIcon: r.provider?.icon,
					providerName: r.provider?.name,
					connected: connected,
					branches: branches,
					context: {
						webview: this.host.id,
						webviewItemOrigin: sidebarItemOrigin,
						webviewItem: webviewItem,
						webviewItemValue: {
							type: 'remote',
							name: r.name,
							repoPath: graph.repoPath,
						},
					} satisfies GraphItemTypedContext<GraphRemoteContextValue> & GraphSidebarItemOrigin,
				};
			}),
		);
		const remoteCfg = configuration.get('views.remotes.branches');
		return { panel: 'remotes' as const, items: items, layout: remoteCfg.layout, compact: remoteCfg.compact };
	}

	/**
	 * Open pull requests for the graph's repo. Unlike every other panel this reads from an integration
	 * rather than the in-memory graph, so it carries its own cache (`src/cache.ts` keys PRs by
	 * branch/sha/id and has no list bucket) and resolves each PR's focus target here, where the local
	 * branch set is known.
	 */
	private async getSidebarPullRequests(graph: GitGraph, signal?: AbortSignal): Promise<DidGetSidebarDataParams> {
		const empty = { panel: 'pullRequests' as const, items: [] };

		// Gates on a connected integration, so a disconnected repo yields an empty panel rather than an
		// error — but "nothing to connect to" and "nothing connected yet" read identically as a bare empty
		// list, so the latter carries an empty state the panel can turn into a connect pitch.
		const remote = await getBestRemoteWithIntegration(graph.repoPath, undefined, signal);
		const integration = remote != null ? await getRemoteIntegration(remote) : undefined;
		if (remote == null || integration == null) {
			signal?.throwIfAborted();
			return { ...empty, emptyState: await this.getPullRequestsEmptyState(graph) };
		}

		signal?.throwIfAborted();

		// Asked before fetching, not after: Azure's repo-scoped read refuses a scope without a project and its
		// provider-native search is a stub, so for a remote whose URL names no project nothing a refresh does
		// changes the answer — say so rather than spend the list request (and, since a null list evicts the
		// cache, spend it again on every invalidation) only to offer a Try Again that can't succeed.
		if (isAzureProviderId(integration.id) && getAzureProjectName(remote) == null) {
			return { ...empty, emptyState: { reason: 'unsupported' as const, providerName: remote.provider.name } };
		}

		// Started alongside the list fetch, not after it: the two are independent requests, and serializing
		// them put a whole extra round trip in front of every panel build. Cancellation is the only error it
		// can raise (everything else is logged and folded to `undefined`), and the `throwIfAborted` below
		// re-raises that — so the swallow here only keeps an early return from leaving it unhandled.
		const stacks = this.getStacksByPullRequestNumber(remote, integration, signal).catch(() => undefined);

		const result = await this.fetchPullRequests(graph.repoPath, integration, remote);
		signal?.throwIfAborted();
		// No list at all means nothing answered — a failed lookup (which resolves rather than throwing) or an
		// unresolvable session. Reject so the panel's Resource owns the failure: the tree stays mounted and a
		// failed refresh keeps its last good rows rather than replacing them with a successful empty payload.
		if (result.prs == null) {
			throw new Error('Unable to load pull requests');
		}
		if (!result.prs.length) return empty;

		const { localByUpstream, remoteNames } = buildLocalBranchesByUpstream(graph);
		const currentBranchName = getCurrentBranchName(graph);
		// These pull requests come from the shared providers API, whose type carries no stack membership,
		// so it's joined in separately — one request for the whole repository rather than per pull request.
		const stacksByNumber = await stacks;
		signal?.throwIfAborted();

		const behindByStack = await this.getStacksBehind(
			graph,
			remote.name,
			result.prs.map(pr => ({ stack: pr.stack ?? stacksByNumber?.get(this.getPullRequestNumber(pr)), pr: pr })),
		);
		signal?.throwIfAborted();

		const items = result.prs.map(pr =>
			this.toSidebarPullRequest(
				pr,
				graph.repoPath,
				remote.name,
				localByUpstream,
				remoteNames,
				result.launchpadByPr?.get(pr),
				currentBranchName,
				stacksByNumber,
				behindByStack,
				result.mergeQueueByNumber,
			),
		);

		return { panel: 'pullRequests' as const, items: items };
	}

	/**
	 * Why the panel has nothing to list when no integration answered. Reads the graph's own remotes — the
	 * same set the remotes panel renders — so this costs no extra git work, and pitches the default (or
	 * origin) remote's provider, the one the repo actually publishes to.
	 */
	private async getPullRequestsEmptyState(graph: GitGraph): Promise<GraphSidebarPullRequestsEmptyState> {
		// Distinct from an unrecognized host only in what the panel says — a missing remote is the real
		// blocker there — and in telemetry; both render the generic connect pitch.
		if (graph.remotes.size === 0) return { reason: 'no-remotes' };

		const supported = [...graph.remotes.values()].filter(remoteSupportsIntegration);
		if (!supported.length) return { reason: 'no-supported-remote' };

		const remote = getDefaultRemoteOrOrigin(supported) ?? supported[0];
		// Always set: `supported` was filtered by `remoteSupportsIntegration`, which resolves this same id.
		const integrationId = getIntegrationIdForRemote(remote.provider)!;

		// `getBestRemoteWithIntegration` skips a remote whose connected state it can't settle cheaply — it
		// only resolves `isConnected()` for the default or the only remote, so any repo with two remotes and
		// no default lands here on a cold session — meaning a connected integration can still reach this. It
		// gets neither a Connect pitch (it's already connected) nor a bare empty list (we never got to ask,
		// which is not the same as there being none). Reject so the panel's Resource reports the retryable
		// failure inside the tree; the remote selection can settle on the next invalidation.
		const integration = await getRemoteIntegration(remote);
		if (integration?.maybeConnected ?? (await integration?.isConnected())) {
			throw new Error('Unable to load pull requests');
		}

		return {
			reason: 'integration-disconnected',
			providerName: remote.provider.name,
			integrationId: integrationId,
		};
	}

	/**
	 * Resolves the viewer for the connection the pull requests came from. Started alongside the list rather
	 * than after it, so the bound below overlaps the fetch instead of being added to it — the panel used to
	 * cost list latency plus this.
	 *
	 * Off the integration instance rather than looked up by id: a self-managed host can have several
	 * connections, and resolving by id would categorize these rows against whichever one is primary. Bounded
	 * because the rows wait on it and the lookup carries no timeout of its own; past the bound they
	 * categorize viewer-less, and the caller shortens the list's cache so that verdict isn't held for the
	 * full TTL.
	 */
	private async resolveViewerAccount(
		integration: GitHostIntegration,
	): Promise<{ account: Account | undefined; timedOut: boolean; pending?: Promise<Account | undefined> }> {
		if (!isSupportedLaunchpadIntegrationId(integration.id)) return { account: undefined, timedOut: false };

		try {
			// Held rather than inlined so the caller can still act on it: past the bound the request keeps
			// running, and the rows are left on a viewer-less categorization a refetch would now get right.
			// Handed back rather than acted on here — recovering means evicting a specific cache entry and
			// re-fetching, and only the caller knows which entry this categorization ended up in.
			const accountPromise = integration.getCurrentAccount();
			const result = await pauseOnCancelOrTimeout(accountPromise, undefined, viewerAccountTimeout);
			if (result.paused) return { account: undefined, timedOut: true, pending: accountPromise };

			return { account: result.value, timedOut: false };
		} catch (ex) {
			Logger.warn(`Unable to resolve the current account: ${ex}`, 'getSidebarPullRequests');
			return { account: undefined, timedOut: false };
		}
	}

	/**
	 * Launchpad categorization for the panel's rows, keyed by the pull request itself — the grouping
	 * indicator and the hover's signals line. Best-effort: any failure yields `undefined` so the rows still
	 * render, just un-enriched. Deliberately skips enriched items (pin/snooze), which the panel doesn't
	 * surface and which would couple it to a GitKraken account.
	 *
	 * The rule is: match Launchpad exactly wherever the viewer is involved, and show a best-effort
	 * objective signal for everyone else's pull requests. Categorizing against the real account is what
	 * buys the first half — a pull request you authored, are assigned to, or have been asked to review
	 * reads here exactly as it reads in Launchpad and in the branch hover, same category, same colour,
	 * same words, with no second vocabulary to keep in sync. The shared cascade gates every other category
	 * on the viewer, so anyone else's pull request comes back uncategorized, and those get one overlay and
	 * only one: conflicts or failing checks paint red "Blocked", because surfacing exactly that is why a
	 * repo-wide list of pull requests earns its space. With a viewer resolved the overlay never displaces a
	 * category the cascade already gave an indicator to, and it never invents a green one — `readyToMerge`
	 * is gated on the viewer being author or assignee, so "Ready to Merge" stays confined to your own work.
	 *
	 * With no account at all — the integration isn't connected, the lookup returns nothing, or it doesn't
	 * answer inside {@link viewerAccountTimeout} — or for a row whose provider couldn't resolve the viewer
	 * (`viewerUnresolved`), it categorizes viewer-less, and that mode needs demotions of its own, because with
	 * no viewer every author-side rule fires for every row. `readyToMerge` is one: its only surviving gate is
	 * `canMerge`, which the shared cascade defaults to `true` for a pull request carrying no permissions — and
	 * the list's paged read never reports a negative one — so a
	 * stranger's approved pull request would come back green. `unassignedReviewers` is another: it's the
	 * cascade's last writer and is true of any pull request nobody has been asked to review yet, so left
	 * alone it paints every brand-new pull request red "Blocked". And last-writer-wins would let a
	 * changes-requested review outrank real conflicts. So that mode alone drops both `mergeable` and
	 * `unassigned-reviewers`, and lets conflicts and failing checks outrank whatever the cascade picked —
	 * leaving it to what's objectively true of a pull request, claiming nothing about what you may do with
	 * someone else's.
	 */
	private async categorizeSidebarPullRequests(
		prs: PullRequest[],
		integration: GitHostIntegration,
		viewer: Promise<{ account: Account | undefined; timedOut: boolean }>,
		mergeQueueByNumber: Map<number, PullRequestMergeQueueEntry> | undefined,
	): Promise<SidebarPullRequests['launchpadByPr']> {
		try {
			const integrationId = integration.id;
			if (!isSupportedLaunchpadIntegrationId(integrationId)) return undefined;

			const { account } = await viewer;

			const prsByUuid = new Map<string, PullRequest>();
			type CategorizeInput = Parameters<typeof categorizePullRequests>[0][number];
			const withViewer: CategorizeInput[] = [];
			// A row whose provider couldn't resolve the user's identity in its organization (Azure DevOps marks it
			// `viewerUnresolved`) can't be matched against the account — its id is the one that may not match
			// there — so whether it's the user's is unknown, and it categorizes viewer-less like a missing account.
			const viewerless: CategorizeInput[] = [];
			// A single malformed pull request shouldn't cost the whole panel its enrichment, so a failed
			// conversion drops just that one.
			for (const pr of prs) {
				try {
					const providerPr = toActionablePullRequestInput(pr);
					prsByUuid.set(providerPr.uuid, pr);
					// The shared pull request model carries no provider reference, and the per-integration
					// split keys on it.
					if (account != null && !pr.viewerUnresolved) {
						withViewer.push({
							...canonicalizeViewerIdentity(providerPr, pr, account),
							provider: pr.provider,
						});
					} else {
						viewerless.push({ ...providerPr, provider: pr.provider });
					}
				} catch (ex) {
					Logger.warn(`Unable to convert pull request '${pr.url}': ${ex}`, 'getSidebarPullRequests');
				}
			}

			// Bitbucket's API reports no mergeable state, checks, or draft flag, so the shared categorizer
			// sees a hardcoded "mergeable" and calls almost every pull request ready to merge. Demote that
			// one verdict to `other` — the category `getLaunchpadItemGroup` renders no indicator for —
			// rather than paint a green one nothing verified. Only the verdict goes: the review counts and
			// the review-driven categories still come from real data.
			const mergeableUnverifiable =
				integrationId === GitCloudHostIntegrationId.Bitbucket ||
				integrationId === GitSelfManagedHostIntegrationId.BitbucketServer;

			// Keyed the way `categorizePullRequests` groups — every pull request here came from this integration.
			const currentUsers = account != null ? new Map([[getViewerAccountKey(integration), account]]) : undefined;

			// Keyed by the pull request itself, not by a field of it — these are the very objects the rows are
			// built from, so object identity is exact and can't be wrong about which row a verdict belongs to.
			const launchpadByPr = new Map<PullRequest, NonNullable<GraphSidebarPullRequest['launchpad']>>();
			const categorized = [
				...(withViewer.length ? categorizePullRequests(withViewer, currentUsers) : []).map(item => ({
					item: item,
					viewerless: false,
				})),
				...(viewerless.length ? categorizePullRequests(viewerless, undefined, { viewer: 'none' }) : []).map(
					item => ({ item: item, viewerless: true }),
				),
			];
			const reviewDecisions = await this.getSidebarReviewDecisions(
				categorized,
				prsByUuid,
				integration,
				mergeQueueByNumber,
			);
			for (const { item, viewerless: isViewerless } of categorized) {
				const pr = prsByUuid.get(item.uuid);
				if (pr == null) continue;

				const queueable = joinPullRequestMergeQueue(pr, mergeQueueByNumber);
				let category = getLaunchpadActionCategory(item.suggestedActionCategory, queueable);
				// A queued pull request skips every demotion: the queue's own verdict is objective, and a queued pull
				// request isn't one you can act on as "Ready to Merge" or "Blocked" outside the queue. Likewise one its
				// queue run just failed out of: that failure is the verdict.
				if (getMergeQueueActionCategory(queueable) == null) {
					if (mergeableUnverifiable && category === 'mergeable') {
						category = 'other';
					}

					// Matches Launchpad: "needs reviewers" only where the host may require a review. Viewer-less
					// rows drop `unassigned-reviewers` below regardless.
					if (!isViewerless) {
						category =
							getReviewNotRequiredActionCategory(category, item, pr, reviewDecisions?.get(pr)) ??
							category;
					}

					if (isViewerless) {
						// Viewer-less only — see above for why these demotions exist and why they don't apply
						// once a real viewer resolves.
						if (category === 'mergeable' || category === 'unassigned-reviewers') {
							category = 'other';
						}
						if (item.hasConflicts) {
							category = 'conflicts';
						} else if (item.failingCI) {
							category = 'failed-checks';
						}
					} else if (!rendersIndicator(category, pr.isDraft)) {
						// Rows that would otherwise show nothing — everyone else's pull requests, which the
						// cascade leaves blank, and your own drafts. Objective blockers only.
						if (item.hasConflicts) {
							category = 'conflicts';
						} else if (item.failingCI) {
							category = 'failed-checks';
						}
					}
				}

				launchpadByPr.set(pr, {
					category: category,
					failingCI: item.failingCI,
					hasConflicts: item.hasConflicts,
					reviewCounts: {
						approval: item.approvalReviewCount,
						changeRequest: item.changeRequestReviewCount,
						comment: item.commentReviewCount,
					},
				});
			}
			return launchpadByPr;
		} catch (ex) {
			Logger.warn(`Unable to categorize pull requests: ${ex}`, 'getSidebarPullRequests');
			return undefined;
		}
	}

	/**
	 * GitHub's own review decision, and whether any review is still requested, for the rows the shared cascade calls
	 * "needs reviewers", keyed by the pull request itself. This panel's GitHub rows come from provider-apis' fragment,
	 * which doesn't select the decision and drops code owner and team review requests, so without this none of them
	 * could be judged the way Launchpad judges its own (see `getReviewNotRequiredActionCategory`). Only rows with a
	 * real viewer — viewer-less ones drop the category anyway — and only when one needs it: ONE batched read for the integration, none at all when no row is a candidate.
	 * Best-effort: any failure is logged and yields `undefined` (a target that couldn't be checked yields no entry),
	 * so those rows keep their category.
	 */
	private async getSidebarReviewDecisions(
		categorized: readonly { item: { uuid: string; suggestedActionCategory: string }; viewerless: boolean }[],
		prsByUuid: ReadonlyMap<string, PullRequest>,
		integration: GitHostIntegration,
		mergeQueueByNumber: Map<number, PullRequestMergeQueueEntry> | undefined,
	): Promise<
		| Map<PullRequest, { reviewDecision: PullRequestReviewDecision | undefined; hasReviewRequests: boolean }>
		| undefined
	> {
		if (!isReviewDecisionReportingProvider(integration.id)) return undefined;

		const candidates: PullRequest[] = [];
		for (const { item, viewerless } of categorized) {
			if (viewerless) continue;

			const pr = prsByUuid.get(item.uuid);
			// A row whose own read selected the decision is judged from it directly.
			if (pr == null || getPullRequestFieldPresence(pr)?.reviewDecision === 'fetched') continue;

			const category = getLaunchpadActionCategory(
				item.suggestedActionCategory,
				joinPullRequestMergeQueue(pr, mergeQueueByNumber),
			);
			if (category === 'unassigned-reviewers') {
				candidates.push(pr);
			}
		}
		if (!candidates.length) return undefined;

		try {
			// The public batch read resolves each pull request by coordinate (aliased, up to 25 per request on
			// GitHub/GHE), and its rows select the decision. Keys are the candidates' positions.
			const result = await this.container.integrations.getPullRequestsBatch({
				providerId: integration.id,
				// The integration the remote resolved to, as the panel's own read uses.
				domain: integration.domain,
				targets: candidates.map((pr, i) => ({
					key: String(i),
					owner: pr.repository.owner,
					repo: pr.repository.repo,
					number: this.getPullRequestNumber(pr),
				})),
				// Only the decision is used, so the merge-queue selection would be spent on nothing.
				mergeQueue: false,
			});
			if (result.warnings.length) {
				Logger.warn(
					`Unable to resolve review decisions: ${result.warnings.map(w => w.message).join('; ')}`,
					'getSidebarPullRequests',
				);
			}

			const decisions = new Map<
				PullRequest,
				{ reviewDecision: PullRequestReviewDecision | undefined; hasReviewRequests: boolean }
			>();
			for (const row of result.items) {
				// A target the read couldn't check has no row, and a row without a pull request is one it couldn't
				// find — neither says anything, nor does a row whose read didn't select both the decision and the
				// review requests.
				if (row.pullRequest == null) continue;

				const presence = getPullRequestFieldPresence(row.pullRequest);
				if (presence?.reviewDecision !== 'fetched' || presence.reviewRequests !== 'fetched') continue;

				const candidate = candidates[Number(row.key)];
				if (candidate == null) continue;

				decisions.set(candidate, {
					reviewDecision: row.pullRequest.reviewDecision,
					hasReviewRequests: (row.pullRequest.reviewRequests?.length ?? 0) > 0,
				});
			}
			return decisions;
		} catch (ex) {
			Logger.warn(`Unable to resolve review decisions: ${ex}`, 'getSidebarPullRequests');
			return undefined;
		}
	}

	/**
	 * Looks up a single pull request by number, for the Focus pane's "search for this PR" fallback —
	 * the panel lists only open PRs, so a pasted URL for a merged or closed one finds nothing locally.
	 */
	async onFindPullRequest(params: { number: string }): Promise<GraphSidebarPullRequest | undefined> {
		const graph = this._graphSession?.current ?? (await this.context.getLoading()?.catch(() => undefined));
		if (graph == null) return undefined;

		const remote = await getBestRemoteWithIntegration(graph.repoPath);
		if (remote == null) return undefined;

		const integration = await getRemoteIntegration(remote);
		if (integration == null) return undefined;

		// Cached by id in `src/cache.ts`, so repeated lookups of the same PR don't re-hit the API.
		const pr = await integration.getPullRequest(remote.provider.repoDesc, params.number);
		if (pr == null) return undefined;

		const { localByUpstream, remoteNames } = buildLocalBranchesByUpstream(graph);
		return this.toSidebarPullRequest(
			pr,
			graph.repoPath,
			remote.name,
			localByUpstream,
			remoteNames,
			undefined,
			getCurrentBranchName(graph),
		);
	}

	/**
	 * Everything the pull request sheet renders, in ONE round trip: the pull request itself and, when
	 * it's one layer of a stack, every layer beside it. Also resolves a whole stack by number, for the
	 * stack's own summary sheet.
	 *
	 * Deliberately independent of the pull requests panel. The sheet used to wait on that panel's list —
	 * the whole repository's open pull requests, up to three paged fetches plus a viewer lookup and a
	 * categorization pass — purely to find the handful of pull requests in one stack, and gave up on it
	 * after 5s, dropping the user out to the browser. Here each layer is one by-number lookup, cached by
	 * id, so a cold open costs one request per layer and a re-open costs none.
	 *
	 * Separate from {@link onFindPullRequest} rather than folded into it: that one answers the Focus
	 * pane's search, which wants the single pull request and none of the stack work.
	 */
	async onResolvePullRequestSheet(
		params: { number: string; url?: string } | { stackNumber: number },
		options?: { fresh?: boolean },
	): Promise<GraphPullRequestSheetData | undefined> {
		const graph = this._graphSession?.current ?? (await this.context.getLoading()?.catch(() => undefined));
		if (graph == null) return undefined;

		const remote = await getBestRemoteWithIntegration(graph.repoPath);
		if (remote == null) return undefined;

		// A caller holding the pull request's url (the header pill's recheck) pins it to its own repository: the best
		// remote can be another one (a fork's upstream), and reading this number there is a different pull request.
		if ('number' in params && params.url != null && !isPullRequestUrlInRemote(params.url, remote.provider)) {
			return undefined;
		}

		const integration = await getRemoteIntegration(remote);
		if (integration == null) return undefined;

		// Best-effort, exactly as the panel treats it — a stacked pull request whose membership can't be
		// resolved still opens, just without its layers. Cancellation is the only error it raises, and
		// nothing here is cancellable, so swallowing it is the whole story.
		const stacks = await this.getStacksByPullRequestNumber(remote, integration).catch(() => undefined);

		const { localByUpstream, remoteNames } = buildLocalBranchesByUpstream(graph);
		const currentBranchName = getCurrentBranchName(graph);
		const toSidebar = (pr: PullRequest, behindByStack?: Map<number, number | undefined>) =>
			this.toSidebarPullRequest(
				pr,
				graph.repoPath,
				remote.name,
				localByUpstream,
				remoteNames,
				undefined,
				currentBranchName,
				stacks,
				behindByStack,
			);

		// Set only on the by-number path — it's the pull request the sheet was opened for, and it's
		// already in hand, so it's never re-fetched below.
		let requestedPr: PullRequest | undefined;
		let requested: GraphSidebarPullRequest | undefined;
		let stackNumber: number;

		if ('stackNumber' in params) {
			stackNumber = params.stackNumber;
		} else {
			// Cached by id in `src/cache.ts`, so re-opening the same sheet doesn't re-hit the API — unless the caller
			// asked for a fresh read, which replaces the cached copy.
			const pr = await integration.getPullRequest(
				remote.provider.repoDesc,
				params.number,
				options?.fresh ? { expiryOverride: true } : undefined,
			);
			if (pr == null) return undefined;

			if (options?.fresh) {
				this.context.didReadFreshPullRequest(pr);
			}

			requestedPr = pr;
			// Built without `behind` — only to learn whether it's stacked; rebuilt with it below.
			requested = toSidebar(pr);
			// Not stacked (or membership unavailable) — the sheet renders the one pull request.
			if (requested.stack == null) return { pr: requested };

			stackNumber = requested.stack.number;
		}

		const numbers: number[] = [];
		if (stacks != null) {
			for (const [number, stack] of stacks) {
				if (stack.number !== stackNumber || String(number) === requested?.number) continue;

				numbers.push(number);
			}
		}

		// In parallel, and settled rather than all-or-nothing: one layer the provider won't answer for
		// shouldn't cost the sheet the rest of the stack.
		const results = await Promise.allSettled(
			numbers.map(n => integration.getPullRequest(remote.provider.repoDesc, String(n))),
		);

		const memberPrs: PullRequest[] = requestedPr != null ? [requestedPr] : [];
		for (const result of results) {
			if (result.status !== 'fulfilled' || result.value == null) continue;

			memberPrs.push(result.value);
		}

		// Only now is the roster known, so the bottom layer's head can be read. The rows are built after
		// this, not before, so `behind` rides on each layer's `stack` the same way the panel path carries it.
		const behindByStack = await this.getStacksBehind(
			graph,
			remote.name,
			memberPrs.map(pr => ({ stack: pr.stack ?? stacks?.get(this.getPullRequestNumber(pr)), pr: pr })),
		);
		const members = memberPrs.map(pr => toSidebar(pr, behindByStack));
		if (requested != null) {
			requested = members[0];
		}

		// Top layer first, matching how the panel's own stack rows are ordered — `position` is 1-based
		// from the stack's base.
		members.sort((a, b) => (b.stack?.position ?? 0) - (a.stack?.position ?? 0));

		if (requested == null) {
			const top = members[0];
			if (top == null) return undefined;

			// A partial roster can't be summarized honestly, so `stackRoot` stays false and the sheet
			// falls back to the top loaded layer's own sheet — the same rule the panel-loaded path applies.
			return { pr: top, layers: members, stackRoot: members.length === top.stack?.size };
		}

		// One member is just the requested pull request itself, which is a single-layer sheet.
		return { pr: requested, layers: members.length >= 2 ? members : undefined };
	}

	async onGetPullRequestCleanup(
		number: string,
		signal?: AbortSignal,
	): Promise<DeleteBranchOrWorktreeRefs | undefined> {
		signal?.throwIfAborted();

		const graph = this._graphSession?.current ?? (await this.context.getLoading()?.catch(() => undefined));
		signal?.throwIfAborted();
		if (graph == null) return undefined;

		const remote = await getBestRemoteWithIntegration(graph.repoPath, undefined, signal);
		if (remote == null) return undefined;

		const integration = await getRemoteIntegration(remote);
		if (integration == null) return undefined;

		const pr = await integration.getPullRequest(remote.provider.repoDesc, number);
		signal?.throwIfAborted();
		if (pr?.state !== 'merged') return undefined;

		const branch = await getPullRequestHeadLocalBranch(this.container, graph.repoPath, remote.name, pr, signal);
		signal?.throwIfAborted();
		if (branch == null) return undefined;

		const status = await ((branch.current ? this.context.getSharedMergeTargetStatus(branch) : undefined) ??
			getPullRequestBranchLandedStatus(
				branch,
				pr,
				() =>
					getBranchMergeTargetStatusInfo(this.container, branch, signal, Promise.resolve(pr), {
						landedOnly: true,
					}),
				() => getBranchLandedStatus(this.container, branch, { cancellation: signal }),
			));
		signal?.throwIfAborted();
		if (status?.landed == null) return undefined;

		const [context, worktree] = await Promise.all([
			getBranchLandedDeleteContext(this.container, branch, status),
			getBranchWorktree(this.container, branch, signal),
		]);
		signal?.throwIfAborted();
		if (context == null) return undefined;

		const localTarget = status.mergedStatus?.merged ? status.mergedStatus.localBranchOnly : undefined;
		return {
			repoPath: branch.repoPath,
			branchId: branch.id,
			branchName: branch.name,
			worktree: worktree != null ? { name: worktree.name, isDefault: worktree.isDefault } : undefined,
			mergeTarget: {
				repoPath: status.repoPath,
				branchId: localTarget?.id ?? status.id,
				branchName: context.mergeTargetName,
			},
			...context.evidence,
		};
	}

	/**
	 * For each distinct stack, how many commits its trunk has that its bottom layer doesn't — computed
	 * once per stack rather than per pull request, since every layer shares the value. Measured against
	 * the remote-tracking refs: the panel describes the stack as it exists on the host, and a layer may
	 * not be checked out locally. A stack maps to `undefined` (never `0`, which means "up to date") when
	 * it can't be determined — bottom layer not loaded, no same-repo head, or the read failed — so the UI
	 * keeps offering the rebase.
	 */
	/**
	 * How far each stack is behind its trunk, keyed by stack number — one read per stack, not per pull
	 * request, so it rides alongside the two network round trips this panel already makes.
	 *
	 * Measured as the stack's **local** bottom branch against the remote trunk, deliberately: that is the
	 * pair the cascade itself rebases, so the count answers "would rebasing do anything" rather than
	 * "is the host's copy stale". Measuring the remote head instead would keep reading behind through the
	 * whole rebase-then-push window, and re-offer a cascade that has already run.
	 *
	 * A layer with no local branch yields `undefined`, not 0 — the cascade would create it from its
	 * remote-tracking ref and so genuinely has work to do, and callers treat `undefined` as "offer it".
	 */
	private async getStacksBehind(
		graph: GitGraph,
		remoteName: string,
		layers: Iterable<{ stack: PullRequestStackInfo | undefined; pr: PullRequest }>,
	): Promise<Map<number, number | undefined>> {
		const bottoms = new Map<number, { baseRef: string; headBranch: string | undefined }>();
		for (const { stack, pr } of layers) {
			if (stack?.position !== 1) continue;

			// Same-repo heads only: a fork's head resolves no local branch under `remoteName`.
			bottoms.set(stack.number, {
				baseRef: stack.baseRef,
				headBranch: pr.refs?.isCrossRepository === true ? undefined : pr.refs?.head?.branch || undefined,
			});
		}

		const behindByStack = new Map<number, number | undefined>();
		if (!bottoms.size) return behindByStack;

		const { localByUpstream } = buildLocalBranchesByUpstream(graph);
		const commits = this.container.git.getRepositoryService(graph.repoPath).commits;

		await Promise.all(
			Array.from(bottoms, async ([number, { baseRef, headBranch }]) => {
				const local = headBranch != null ? localByUpstream.get(`${remoteName}/${headBranch}`) : undefined;
				if (!baseRef || local == null) {
					behindByStack.set(number, undefined);
					return;
				}

				try {
					const counts = await commits.getLeftRightCommitCount(
						createRevisionRange(`${remoteName}/${baseRef}`, local.name, '...'),
						{ excludeMerges: true },
					);
					behindByStack.set(number, counts?.left);
				} catch {
					behindByStack.set(number, undefined);
				}
			}),
		);

		return behindByStack;
	}

	/** `PullRequest.id` is the number only on the provider-native path; the URL carries it on both. */
	private getPullRequestNumber(pr: PullRequest): number {
		return Number(getPullRequestNumberFromUrl(pr.url) ?? pr.id);
	}

	/**
	 * Resolves a pull request and its integration for the merge action — same resolution as
	 * {@link onFindPullRequest}, but returns the raw model (with `refs`/`stack`) instead of the
	 * sidebar-mapped shape, since the merge confirmation and the mutation itself need those fields.
	 */
	async resolvePullRequestForMerge(
		number: string,
	): Promise<{ integration: GitHostIntegration; pr: PullRequest } | undefined> {
		const graph = this._graphSession?.current ?? (await this.context.getLoading()?.catch(() => undefined));
		if (graph == null) return undefined;

		const remote = await getBestRemoteWithIntegration(graph.repoPath);
		if (remote == null) return undefined;

		const integration = await getRemoteIntegration(remote);
		if (integration == null) return undefined;

		// Bypass the cache — a merge decision must act on the pull request's current mergeability, not a
		// stale snapshot from an earlier read.
		const pr = await integration.getPullRequest(remote.provider.repoDesc, number, { expiryOverride: true });
		if (pr == null) return undefined;

		return { integration: integration, pr: pr };
	}

	/** Evicts the pull-requests panel cache (list + stack membership) so a subsequent load doesn't
	 *  re-serve stale state. Shared by the sidebar refresh action, an integration connection change,
	 *  and a successful pull request merge. */
	resetPullRequests(): void {
		this._pullRequestsCache = undefined;
		this._stacksCache.clear();
	}

	/**
	 * Stack membership for the repository's stacked pull requests, keyed by number — GitHub-only, since no
	 * other host has stacks. Best-effort: a repository not enrolled in the preview, or any failure, yields
	 * `undefined` and the rows simply render unstacked.
	 */
	private async getStacksByPullRequestNumber(
		remote: GitRemote<RemoteProvider>,
		integration: GitHostIntegration,
		signal?: AbortSignal,
	): Promise<Map<number, PullRequestStackInfo> | undefined> {
		// Only github.com has stacks. Without this every GitHub Enterprise Server panel build would spend a
		// round-trip on a request that can only 404 — the same reasoning as the GraphQL selections' gate.
		if (integration.id !== GitCloudHostIntegrationId.GitHub) return undefined;

		const owner = remote.provider.owner;
		const repo = remote.provider.repoName;
		if (owner == null || repo == null) return undefined;

		const cached = this._stacksCache.get(`${owner}/${repo}`);
		if (cached != null && Date.now() - cached.timestamp < pullRequestsCacheExpiration) return cached.stacks;

		try {
			const stacks = await integration.getStacksByPullRequestNumber?.(owner, repo, signal);

			// Only a real answer is cached — caching `undefined` would pin a transient failure for the
			// cache's whole lifetime, and the rows silently de-group when membership goes missing.
			if (stacks != null) {
				this._stacksCache.set(`${owner}/${repo}`, { stacks: stacks, timestamp: Date.now() });
			}
			return stacks ?? cached?.stacks;
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			// The doc above promises best-effort: a malformed preview payload must degrade to rows without
			// badges, not take the whole panel down.
			Logger.warn(`Unable to resolve stacks for ${owner}/${repo}: ${ex}`, 'getSidebarPullRequests');
			return cached?.stacks;
		}
	}

	/** Stacks live outside `_pullRequestsCache` (a different request), so they get the same expiry here. */
	private readonly _stacksCache = new Map<string, { stacks: Map<number, PullRequestStackInfo>; timestamp: number }>();

	private toSidebarPullRequest(
		pr: PullRequest,
		repoPath: string,
		remoteName: string,
		localByUpstream: Map<string, GitBranch>,
		remoteNames: Set<string>,
		launchpad?: GraphSidebarPullRequest['launchpad'],
		currentBranchName?: string,
		stacksByNumber?: Map<number, PullRequestStackInfo>,
		behindByStack?: Map<number, number | undefined>,
		mergeQueueByNumber?: Map<number, PullRequestMergeQueueEntry>,
	): GraphSidebarPullRequest {
		// Truthiness, not a null check: `fromProviderPullRequest` always builds `refs` and fills a gone head
		// repo (merged-and-deleted, deleted fork) with `''` — the same test the command handlers make before
		// acting on a head. The GitHub-native builder leaves them `undefined` instead, so both spellings of
		// "no head" have to fall out here.
		const headBranch = pr.refs?.head?.branch || undefined;
		const headUrl = pr.refs?.head?.url || undefined;
		// Only a same-repo head can be named against this repo's remote; a fork's head lives under a
		// remote that may not exist locally, so leave `focus` unset rather than invent a ref.
		const upstreamName =
			headBranch != null && pr.refs?.isCrossRepository !== true ? `${remoteName}/${headBranch}` : undefined;
		const localBranch = upstreamName != null ? localByUpstream.get(upstreamName) : undefined;
		// Checked out anywhere, default worktree included — `isCurrent` below is what separates "here" from
		// "somewhere else", so excluding the default one here would call a branch checked out in the primary
		// worktree switchable while the graph is scoped to a secondary one, and git refuses that. The
		// branches panel draws the same two lines (`isCheckedOut` vs `hasWorktree`); only its *icon* cares
		// about the worktree being non-default, and a pull request row has no such icon.
		const branchWorktree = localBranch?.worktree;
		const isCheckedOut = branchWorktree != null && branchWorktree !== false;
		// By short name, and independent of `localBranch` — a fork head resolves no local branch, but its
		// name can still be what's checked out, which is all the deep link compares before skipping.
		const isCurrent =
			localBranch?.current === true || (headBranch != null && currentBranchName === headBranch) || undefined;

		// Set only when the ref is already here, which lets the row scope instantly instead of round-tripping
		// to the host. Absent is no longer "no Focus" — the row falls back to the host command, which offers
		// to fetch the ref (adding a fork's remote) and then scopes. So this is a fast path, not a gate.
		const focus =
			localBranch != null
				? { branchName: localBranch.name, upstreamName: upstreamName }
				: upstreamName != null && remoteNames.has(upstreamName)
					? { branchName: upstreamName, remote: true }
					: undefined;

		// `PullRequest.id` is the number only on the provider-native path; the paged read
		// puts the provider's internal id there. The URL carries the real number on both.
		const number = getPullRequestNumberFromUrl(pr.url) ?? pr.id;
		// Prefer what the model already carries (the native reads select it) and fall back to the
		// per-repository join, which is the only source on the paged read this panel uses.
		const stack = pr.stack ?? stacksByNumber?.get(Number(number));
		const queueable = joinPullRequestMergeQueue(pr, mergeQueueByNumber);

		return {
			number: number,
			id: pr.id,
			title: pr.title,
			state: pr.state,
			url: pr.url,
			isDraft: pr.isDraft,
			authorName: pr.author.name,
			authorAvatarUrl: pr.author.avatarUrl,
			// The date the byline's verb names: a merged pull request says "merged <when>", and a comment
			// landing after the merge bumps `updatedDate` — which would date the merge to that comment.
			// Same precedence `PullRequest.formatDateFromNow` uses; identical to `updatedDate` while open.
			date: (pr.mergedDate ?? pr.closedDate ?? pr.updatedDate).getTime(),
			headBranch: headBranch,
			headUrl: headUrl,
			headSha: upstreamName != null ? pr.refs?.head?.sha || undefined : undefined,
			baseBranch: pr.refs?.base?.branch,
			commitCount: pr.commitCount,
			headOwner: pr.refs?.isCrossRepository === true ? pr.refs.head?.owner || undefined : undefined,
			focus: focus,
			// Checked out, but not where the graph is looking — the chip opens that worktree instead of
			// offering a switch git would refuse.
			worktree: (isCheckedOut && !isCurrent) || undefined,
			current: isCurrent,
			additions: pr.additions,
			deletions: pr.deletions,
			filesChanged: pr.filesChanged,
			body: pr.body,
			commentsCount: pr.commentsCount,
			statusCheckRollup: pr.statusCheckRollupState,
			mergeableState: pr.mergeableState,
			reviewDecision: pr.reviewDecision,
			mergeQueue: serializePullRequestMergeQueue(queueable),
			mergeQueueRequired: pr.mergeQueueRequired,
			mergeQueueRemoval: serializePullRequestMergeQueueRemoval(queueable),
			launchpad: launchpad,
			stack:
				stack != null
					? {
							number: stack.number,
							position: stack.position,
							size: stack.size,
							baseRef: stack.baseRef,
							mergedLayers: stack.mergedLayers,
							behind: behindByStack?.get(stack.number),
						}
					: undefined,
			context: {
				webview: this.host.id,
				webviewItemOrigin: sidebarItemOrigin,
				// Suffix tokens and their preconditions are documented on `buildPullRequestContextSuffix`.
				webviewItem: buildPullRequestContextSuffix(pr, isCurrent === true),
				webviewItemValue: {
					type: 'pullrequest',
					id: pr.id,
					title: pr.title,
					url: pr.url,
					repoPath: repoPath,
					refs: pr.refs,
					// Identifiers only, for commands invoked against this row. No command reads them today —
					// `focusPullRequest` deliberately scopes to the one layer, and whole-stack focus is driven
					// from the stack row's own webview-side action.
					stack:
						stack != null
							? { number: stack.number, position: stack.position, size: stack.size }
							: undefined,
					provider: {
						id: pr.provider.id,
						name: pr.provider.name,
						domain: pr.provider.domain,
						icon: pr.provider.icon,
					},
				},
			} satisfies GraphItemTypedContext<GraphPullRequestContextValue> & GraphSidebarItemOrigin,
		};
	}

	/**
	 * Fetches the repo's open PRs and their Launchpad categorization, deduping concurrent callers and
	 * caching the result — neither `listPullRequestsPage` nor `searchMyPullRequests` is `@gate()`d,
	 * so without this every panel open and every sidebar invalidation would issue its own request.
	 */
	private async fetchPullRequests(
		repoPath: string,
		integration: GitHostIntegration,
		remote: GitRemote<RemoteProvider>,
	): Promise<SidebarPullRequests> {
		const key = `${repoPath}|${integration.id}|${remote.provider.repoDesc.key ?? remote.name}`;
		const cached = this._pullRequestsCache;
		if (cached?.key === key && cached.expiresAt > Date.now()) return cached.promise;

		// Started before the list so the viewer's bounded lookup overlaps the fetch rather than following it.
		const viewer = this.resolveViewerAccount(integration);

		// Deliberately not given the caller's AbortSignal. This promise is shared, so cancelling it on
		// behalf of one caller — a panel switch, say — would fail every other caller waiting on it, and
		// leave the cancelled result cached. Callers check their own signal after awaiting instead.
		let promise: Promise<SidebarPullRequests>;
		const evict = () => {
			if (this._pullRequestsCache?.promise === promise) {
				this._pullRequestsCache = undefined;
			}
		};
		promise = this.fetchPullRequestsCore(integration, remote).then(
			async listed => {
				// Only a real list is worth keeping. No list means the lookup failed or the provider can't
				// answer it, and caching either would hold that for the full TTL with refresh unable to
				// shift it.
				if (listed == null) {
					evict();
					return { prs: undefined, launchpadByPr: undefined };
				}

				const { prs, incomplete } = listed;

				// Sorted here rather than at either producer: the paged read and the provider-native
				// fallback each return their own order, so without this the same repository lists differently
				// depending on which path answered. Most-recently-updated first, matching the row's own byline
				// and every other panel's explicit sort. `updatedDate` specifically — the row's `date` prefers
				// a merge/close date, which only the search fallback's rows ever carry.
				prs.sort((a, b) => b.updatedDate.getTime() - a.updatedDate.getTime());

				// An empty list can be a swallowed failure rather than an empty repository, and an incomplete one
				// is missing rows a failed request or skipped page left out, so either gets a short window
				// instead of the full one — long enough to dedupe a burst of panel opens, short enough that a
				// transient outage can't serve "No items" or a partial list for half an hour.
				if ((!prs.length || incomplete) && this._pullRequestsCache?.promise === promise) {
					this._pullRequestsCache.expiresAt = Math.min(
						this._pullRequestsCache.expiresAt,
						Date.now() + pullRequestsEmptyCacheExpiration,
					);
				}

				// Within the shared promise, before categorizing, so the queue's verdict reaches the category
				// override as well as the rows. Never throws: a failed read costs the queue status, not the list.
				const mergeQueueByNumber = await this.getMergeQueueEntriesByPullRequestNumber(prs, integration, remote);

				// Merge queues move in minutes, so a list showing a queued pull request isn't held for the full
				// window.
				if (
					this._pullRequestsCache?.promise === promise &&
					prs.some(pr => isPullRequestInMergeQueue(joinPullRequestMergeQueue(pr, mergeQueueByNumber)))
				) {
					this._pullRequestsCache.expiresAt = Math.min(
						this._pullRequestsCache.expiresAt,
						Date.now() + pullRequestsQueuedCacheExpiration,
					);
				}

				// Categorize within the shared promise so the rows wait on it exactly once, no matter how
				// many panel opens land on this fetch. It neither throws nor waits unbounded, so it can cost
				// the enrichment but never the list.
				const launchpadByPr = await this.categorizeSidebarPullRequests(
					prs,
					integration,
					viewer,
					mergeQueueByNumber,
				);

				// A viewer that timed out categorized every row viewer-less. That's a worse answer than the one
				// a second attempt would give — the account request it gave up on has very likely landed in
				// its own cache by now — so don't hold it for the full window, and re-fetch once it lands.
				const { timedOut, pending } = await viewer;
				if (timedOut && this._pullRequestsCache?.promise === promise) {
					this._pullRequestsCache.expiresAt = Math.min(
						this._pullRequestsCache.expiresAt,
						Date.now() + pullRequestsEmptyCacheExpiration,
					);

					// Wired here, not where the account is resolved, and only now that the list is in hand: an
					// account landing mid-fetch would otherwise evict an entry still being filled and have the
					// invalidation start a second identical request. Identity-checked because there's one cache
					// field for the whole service — by the time this runs it may belong to another repository,
					// and evicting that one recovers nothing while costing it its list.
					void pending?.then(
						account => {
							if (account == null || this._pullRequestsCache?.promise !== promise) return;

							// Evict, then invalidate. Invalidating alone re-enters `fetchPullRequests`, which
							// finds this entry still inside its (shortened) window and hands back the very
							// viewer-less result being replaced.
							this._pullRequestsCache = undefined;
							this.context.fireSidebarInvalidated();
						},
						() => {},
					);
				}

				return { prs: prs, launchpadByPr: launchpadByPr, mergeQueueByNumber: mergeQueueByNumber };
			},
			(ex: unknown) => {
				evict();
				throw ex;
			},
		);
		this._pullRequestsCache = { key: key, expiresAt: Date.now() + pullRequestsCacheExpiration, promise: promise };
		return promise;
	}

	/**
	 * INTERIM (goals S6): remove once provider-apis carries the merge-queue entry on its pull requests. GitHub.com's
	 * merge-queue entries for the open pull requests' base branches, keyed by number — one request for the repository.
	 * Skipped when every row's own read already selected its queue (the provider-native fallback). Best-effort: any
	 * failure is logged and yields `undefined`, so the rows render without queue status rather than not at all.
	 */
	private async getMergeQueueEntriesByPullRequestNumber(
		prs: readonly PullRequest[],
		integration: GitHostIntegration,
		remote: GitRemote<RemoteProvider>,
	): Promise<Map<number, PullRequestMergeQueueEntry> | undefined> {
		if (integration.id !== GitCloudHostIntegrationId.GitHub) return undefined;
		if (prs.every(pr => getPullRequestFieldPresence(pr)?.mergeQueue === 'fetched')) return undefined;

		const owner = remote.provider.owner;
		const repo = remote.provider.repoName;
		if (owner == null || repo == null) return undefined;

		const branches = getMergeQueueBaseBranches(prs);
		if (!branches.length) return undefined;

		try {
			return await integration.getMergeQueueEntriesByPullRequestNumber?.(owner, repo, branches);
		} catch (ex) {
			Logger.warn(`Unable to resolve merge queues for ${owner}/${repo}: ${ex}`, 'getSidebarPullRequests');
			return undefined;
		}
	}

	/** The repo's open pull requests, with whether the paged read reported them incomplete, or `undefined`
	 *  when nothing answered — a failure or an unresolvable session. Never an empty list for either. */
	private async fetchPullRequestsCore(
		integration: GitHostIntegration,
		remote: GitRemote<RemoteProvider>,
	): Promise<{ prs: PullRequest[]; incomplete: boolean } | undefined> {
		const repoDesc = remote.provider.repoDesc as { key: string; owner?: string; name?: string };

		if (repoDesc.owner != null && repoDesc.name != null) {
			try {
				const listed = await this.listOpenPullRequests(integration, repoDesc.owner, repoDesc.name);
				if (listed != null) return listed;
			} catch (ex) {
				// Not fatal — fall through to the provider-native path below, which every provider implements.
				Logger.warn(`Unable to list pull requests: ${ex}`, 'getSidebarPullRequests');
			}
		}

		// Fallback: provider-native, and only the current user's PRs. Every integration exposes it, but not
		// every one answers a repo-scoped query — Azure DevOps (both editions) and Bitbucket Server stub
		// that out. Bitbucket Cloud only stubs this path; it lists via the paged read above.
		const result = await integration.searchMyPullRequests(remote.provider.repoDesc, undefined, {
			silent: true,
			state: 'open',
		});
		// It reports failure by resolving with `error` rather than throwing, and resolves a bare `undefined`
		// when the session can't be resolved at all (expired token, revoked connection) — so an unchecked
		// `value` turns either into an empty list, which the caller would then cache as the truth. Both are
		// `undefined` here, which the caller reports as a retryable failure.
		if (result == null || 'error' in result || result.value == null) return undefined;
		return { prs: result.value, incomplete: false };
	}

	/** Every open pull request of the repo through the core's repo-scoped paged read, with whether any page
	 *  reported it incomplete, or `undefined` when its first page answered nothing — so the caller can try the
	 *  provider-native path instead. */
	private async listOpenPullRequests(
		integration: GitHostIntegration,
		owner: string,
		name: string,
	): Promise<{ prs: PullRequest[]; incomplete: boolean } | undefined> {
		// Azure names a repository `{project}/_git/{repo}` and its repo-scoped read refuses a scope without a
		// `project`, so split the name into the two the read takes.
		let repo: { namespace: string; name: string; project?: string };
		if (isAzureProviderId(integration.id)) {
			const identity = getAzureRepositoryIdentity({ owner: owner, name: name });
			repo = { namespace: owner, name: identity.repositoryName, project: identity.projectName };
		} else {
			repo = { namespace: owner, name: name };
		}

		const prs: PullRequest[] = [];
		let cursor: string | undefined;
		let incomplete = false;
		let capped = true;

		// Every open PR, not just the current user's — the read is only user-scoped when `filters` is passed.
		// It takes no AbortSignal, so the caller discards a superseded result rather than cancelling it. A full
		// page is asked for up front: each round trip is sequential (the cursor for page N+1 only arrives with
		// page N), so a large page is what keeps this to one request on almost every repo.
		for (let page = 1; page <= pullRequestsMaxPages; page++) {
			const result = await this.container.integrations.listPullRequestsPage({
				providerId: integration.id,
				// The integration the remote resolved to, so a self-managed host with several connections
				// reads from the same one the viewer is resolved against.
				domain: integration.domain,
				repos: [repo],
				states: ['open'],
				page: page,
				cursor: cursor,
				itemsPerPage: pullRequestsPageSize,
			});
			if (result.warnings.length) {
				Logger.warn(
					`Pull request read reported: ${result.warnings.map(w => w.message).join('; ')}`,
					'getSidebarPullRequests',
				);
			}

			// The read never throws for a provider-side failure: a first page that failed outright comes back
			// empty and `fetchFailed`, and leaves the provider-native path to try.
			if (page === 1 && result.fetchFailed && !result.items.length) return undefined;

			// `page.truncated` is a page that couldn't confirm it drained everything (an interrupted read or
			// incomplete metadata) — rows missing just the same, so it counts with the other two.
			if (result.requestFailed || result.unexpectedGap || result.page.truncated) {
				incomplete = true;
			}

			// The read types its rows as the plain shape, but builds each as the `PullRequest` model the rows,
			// the categorizer and the actions all take.
			prs.push(...(result.items as PullRequest[]));

			if (!result.hasMore || result.cursor == null) {
				capped = false;
				break;
			}

			cursor = result.cursor;
		}

		if (capped) {
			Logger.warn(`Stopped paging pull requests at ${pullRequestsMaxPages} pages`, 'getSidebarPullRequests');
		}
		if (incomplete) {
			Logger.warn(
				'Pull request results may be incomplete: a request failed, a page was cut short, or the provider skipped one',
				'getSidebarPullRequests',
			);
		}

		return { prs: prs, incomplete: incomplete };
	}

	private getSidebarStashes(graph: GitGraph) {
		const items =
			graph.stashes != null
				? Array.from(graph.stashes.values(), s => ({
						name: s.stashName,
						sha: s.sha,
						message: s.message ?? '',
						date: s.author.date.getTime(),
						stashNumber: s.stashNumber ?? '',
						stashOnRef: s.stashOnRef,
						context: {
							webview: this.host.id,
							webviewItemOrigin: sidebarItemOrigin,
							webviewItem: 'gitlens:stash',
							webviewItemValue: {
								type: 'stash',
								ref: createReference(s.sha, graph.repoPath, {
									refType: 'stash',
									name: s.stashName,
									message: s.message,
									number: s.stashNumber,
								}),
							},
						} satisfies GraphItemRefContext<GraphStashContextValue> & GraphSidebarItemOrigin,
					}))
				: [];
		return { panel: 'stashes' as const, items: items };
	}

	private async getSidebarTags(graph: GitGraph) {
		const tagCfg = configuration.get('views.tags.branches');
		const { hiddenIds } = this.getHiddenRefState(graph.repoPath);
		const result = await this.container.git.getRepositoryService(graph.repoPath).tags.getTags({ sort: true });
		const sorted = sortTags(result.values, { orderBy: configuration.get('sortTagsBy') });
		const items = sorted.map(t => ({
			name: t.name,
			sha: t.sha,
			message: t.message || undefined,
			annotated: t.annotated,
			date: t.date?.getTime(),
			context: {
				webview: this.host.id,
				webviewItemOrigin: sidebarItemOrigin,
				webviewItem: `gitlens:tag${hiddenIds.has(t.id) ? '+hidden' : ''}`,
				webviewItemValue: {
					type: 'tag',
					ref: createReference(t.name, graph.repoPath, {
						id: t.id,
						refType: 'tag',
						name: t.name,
					}),
				},
			} satisfies GraphItemRefContext<GraphTagContextValue> & GraphSidebarItemOrigin,
		}));
		return { panel: 'tags' as const, items: items, layout: tagCfg.layout, compact: tagCfg.compact };
	}

	private getSidebarWorktrees(graph: GitGraph, displayed?: boolean) {
		const providerByRemote = this.getProviderByRemote(graph);
		const pinnedRefId = this.context.getPinnedRefId(graph.repoPath);
		// Per repo, not the workspace-wide `gitlens:repos:withRemotes` — see `buildBranchContextSuffix`
		const hasRemotes = graph.remotes.size > 0;

		const wtCfg = configuration.get('views.worktrees.branches');
		const worktrees =
			graph.worktrees != null
				? sortWorktrees([...graph.worktrees], { orderBy: configuration.get('sortWorktreesBy') })
				: [];

		const items = worktrees.map(w => {
			const upstreamName = w.branch?.upstream?.name;
			const remoteName = upstreamName ? getRemoteNameFromBranchName(upstreamName) : undefined;

			let webviewItem = `gitlens:worktree${w.isDefault ? '+default' : ''}${
				w.workspaceFolder != null ? '+active' : ''
			}${w.locked ? '+locked' : ''}`;
			if (w.branch != null) {
				webviewItem += '+branch';
				if (w.branch.starred) {
					webviewItem += '+starred';
				}
				if (w.branch.upstream != null && !w.branch.upstream.missing) {
					webviewItem += '+tracking';
				}
				switch (w.branch.status) {
					case 'ahead':
						webviewItem += '+ahead';
						break;
					case 'behind':
						webviewItem += '+behind';
						break;
					case 'diverged':
						webviewItem += '+ahead+behind';
						break;
				}
				if (w.branch.rebasing) {
					webviewItem += '+rebasing';
				}
				if (pinnedRefId != null && w.branch.id === pinnedRefId) {
					webviewItem += '+pinned';
				}
			} else if (w.type === 'detached') {
				webviewItem += '+detached';
			}
			if (hasRemotes) {
				webviewItem += '+remotes';
			}

			// The graph row this worktree's WIP anchors to — one path-keyed id per worktree, mirroring
			// `getWipRows` (only when a row can exist at all, i.e. non-bare).
			const wipSha = w.type === 'bare' ? undefined : createWipRowId(w.path);

			// Base context — `+working` is appended in the webview when the async hasChanges resolves.
			const context: GraphSidebarWorktree['context'] =
				w.branch != null
					? {
							webview: this.host.id,
							webviewItemOrigin: sidebarItemOrigin,
							webviewItem: webviewItem,
							webviewItemValue: {
								type: 'branch',
								ref: createReference(w.branch.name, graph.repoPath, {
									id: w.branch.id,
									refType: 'branch',
									name: w.branch.name,
									remote: false,
									upstream: w.branch.upstream,
								}),
								// `w.path` (normalized), NOT `w.uri.fsPath` (raw, backslashed on Windows) — this
								// round-trips as a `GraphScopeOrigin.path`/rebind `worktreePath` and must
								// compare byte-for-byte equal against `RepositoryShape.path`, also normalized.
								worktreePath: w.path,
							},
						}
					: w.sha != null
						? {
								webview: this.host.id,
								webviewItemOrigin: sidebarItemOrigin,
								webviewItem: webviewItem,
								webviewItemValue: {
									type: 'commit',
									ref: createReference(w.sha, graph.repoPath, {
										refType: 'revision',
										name: w.sha,
										message: '',
									}),
									worktreePath: w.path,
								},
							}
						: undefined;

			return {
				name: w.name,
				// Normalized, for the same reason as `worktreePath` above.
				uri: w.path,
				branch: w.branch?.name,
				sha: w.sha,
				isDefault: w.isDefault,
				locked: w.locked !== false,
				opened: w.workspaceFolder != null,
				wipSha: wipSha,
				// Last known verdict; the probe fired below re-pushes and corrects it.
				hasChanges: this.context.getLastWorktreeChange(w.path)?.hasChanges,
				status: w.branch?.status,
				upstream: w.branch?.upstream?.name,
				tracking: w.branch?.upstream?.state,
				providerName: remoteName ? providerByRemote.get(remoteName)?.name : undefined,
				pinned: (pinnedRefId != null && w.branch?.id === pinnedRefId) || undefined,
				context: context,
			};
		});

		// Fire-and-forget: compute working changes per worktree and notify the webview. Gated on the panel
		// actually being on screen — this is the only call site, and it's the expensive half of this request
		// (a per-worktree git probe; the item list above is in-memory). The sidebar panel component is never
		// unmounted (it stays slotted with `inert` when collapsed), so without the flag this ran on every
		// repo event for a surface nobody could see. `undefined` computes, so any caller that doesn't pass
		// the flag keeps the old behavior; a wrong `false` costs only the dirty-pill enrichment, which the
		// working-tree push channel refreshes anyway — it can never blank or stale the panel's own data.
		if (worktrees.length > 0 && displayed !== false) {
			this.context.computeWorktreeChanges(worktrees);
		}

		return { panel: 'worktrees' as const, items: items, layout: wtCfg.layout, compact: wtCfg.compact };
	}

	onSidebarToggleLayout(params: { panel: GraphSidebarPanel }): void {
		const configKey = {
			branches: 'views.branches.branches.layout',
			remotes: 'views.remotes.branches.layout',
			tags: 'views.tags.branches.layout',
			worktrees: 'views.worktrees.branches.layout',
		} as const satisfies Partial<Record<GraphSidebarPanel, ConfigPath>>;

		const key = configKey[params.panel as keyof typeof configKey];
		if (key == null) return;

		const current = configuration.get(key);
		void configuration.updateEffective(key, current === 'tree' ? 'list' : 'tree');
	}

	onSidebarToggleShowRemoteBranches(): void {
		const current = configuration.get('views.branches.showRemoteBranches');
		void configuration.updateEffective('views.branches.showRemoteBranches', !current);
	}

	onSidebarRefresh(params: { panel: GraphSidebarPanel }): void {
		// Refresh has to reach past the list cache, or it just re-serves whatever is already held —
		// which is the one thing a user pressing Refresh is trying to get rid of.
		if (params.panel === 'pullRequests') {
			this.resetPullRequests();
		}

		// The agents panel renders from pushed session state, not the sidebar resource loop — reach
		// past it: reconcile providers with their durable stores and force a snapshot re-publish.
		if (params.panel === 'agents') {
			void this.container.agentStatus?.refresh();
		}

		this.notifySidebarInvalidated();
	}

	onSidebarAction(params: { command: GlCommands; context?: string; args?: unknown[] }): void {
		// The pull-requests panel's connect empty state passes the integration to connect, not the
		// command's own args shape, and the connect flow needs no repo context — so it's handled ahead of
		// both the typed-args dispatch and the repoPath gate below.
		if (params.command === 'gitlens.plus.cloudIntegrations.connect') {
			const [arg] = params.args ?? [];
			const integrationId = (arg as { integrationId?: SupportedCloudIntegrationIds } | undefined)?.integrationId;

			// No specific integration (an unrecognized host): the generic manage flow, where connecting a
			// self-managed integration with its domain is what makes the host recognized.
			if (integrationId == null) {
				void this.container.integrations.manageCloudIntegrations({
					source: 'graph-sidebar',
					detail: 'pullRequests',
				});
				return;
			}

			// Through the command, not the service, so a signed-out user gets its up-front account check
			void executeCommand<ConnectCloudIntegrationsCommandArgs>('gitlens.plus.cloudIntegrations.connect', {
				integrationIds: [integrationId],
				source: { source: 'graph-sidebar', detail: 'pullRequests' },
			});
			return;
		}

		const repoPath = this._graphSession?.repoPath;
		if (repoPath == null) return;

		// Typed-args path — used by panels (e.g. agents) where the action target is a structured
		// payload, not a serialized webview-item context. Args bypass the context+repoPath fallback
		// because the receiving command takes its own typed arguments.
		if (params.args != null) {
			void executeCommand(params.command, ...params.args);
			return;
		}

		if (params.context != null) {
			try {
				const ctx = JSON.parse(params.context);
				ctx.webview = this.host.id;
				ctx.webviewInstance = this.host.instanceId;
				// Mark this as an inline (hover-icon) invocation so the context-menu telemetry gate
				// skips it — the webview already emitted the action with `location: 'inline'`. Only
				// this host-side parsed copy is mutated; serialized sidebar contexts (and thus native
				// context-menu invocations) always carry 'sidebar'. INVARIANT: the no-double-count
				// guarantee depends on this executeCommand routing through the registered command
				// wrapper (registerCommands) with THIS marked ctx as args[0] — dispatching inline
				// commands any other way would reintroduce double-counting for dual-surface commands.
				markSidebarInlineInvocation(ctx);
				void executeCommand(params.command, ctx);
				return;
			} catch {}
		}

		// Header actions — dispatch directly to action functions with repoPath,
		// since view commands expect view node context, not Uri
		switch (params.command) {
			case 'gitlens.views.title.createWorktree':
				void WorktreeActions.create(repoPath);
				return;
			case 'gitlens.views.title.createBranch':
				void BranchActions.create(repoPath);
				return;
			case 'gitlens.views.title.createTag':
				void TagActions.create(repoPath);
				return;
			case 'gitlens.views.addRemote':
				void RemoteActions.add(repoPath);
				return;
			case 'gitlens.switchToAnotherBranch:views':
				void RepoActions.switchTo(repoPath);
				return;
			case 'gitlens.stashSave:views':
				void StashActions.push(repoPath);
				return;
			case 'gitlens.stashesApply:views':
				void StashActions.apply(repoPath);
				return;
			case 'gitlens.graph.pull':
				void RepoActions.pull(repoPath);
				return;
			case 'gitlens.graph.push':
				void RepoActions.push(repoPath);
				return;
			case 'gitlens.fetch:graph':
				void RepoActions.fetch(repoPath);
				return;
			default:
				void executeCommand(params.command, Uri.file(repoPath));
		}
	}

	/** A git host integration connected or disconnected — the pull-requests panel's list (and its connect
	 *  empty state) is entirely a function of that, so drop the cached list and re-fetch. */
	onIntegrationConnectionChanged(): void {
		this.resetPullRequests();
		this.notifySidebarInvalidated();
	}

	@trace()
	notifySidebarInvalidated(): void {
		this.context.fireSidebarInvalidated();
	}
}
