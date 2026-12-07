import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { GitReference } from '@gitlens/git/models/reference.js';
import type { RemoteProviderId } from '@gitlens/git/models/remoteProvider.js';
import type { GkProviderId } from '@gitlens/git/models/repositoryIdentities.js';
import { isGitReference } from '@gitlens/git/utils/reference.utils.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
} from '@gitlens/integrations/constants.js';
import type { Unbrand } from '@gitlens/utils/brand.js';
import { getShortcutOverrideProblems } from '@gitlens/utils/keys/keybinding.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type { GraphActivityDecay } from '../../../config.js';
import type {
	StoredGraphColumn,
	StoredGraphDefaultLayout,
	StoredGraphExcludedRef,
	StoredGraphState,
} from '../../../constants.storage.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { getUnrecognizedRemotes, remoteSupportsIntegration } from '../../../git/utils/-webview/remote.utils.js';
import { toRepositoryShape, toRepositoryShapeWithProvider } from '../../../git/utils/-webview/repository.utils.js';
import { isWebviewItemContext, isWebviewItemGroupContext } from '../../../system/webview.js';
import type {
	GraphBranchContextValue,
	GraphColumnsSettings,
	GraphCommitContextValue,
	GraphContributorContextValue,
	GraphHostingServiceType,
	GraphIssueContextValue,
	GraphIssueTrackerType,
	GraphItemContext,
	GraphItemGroupContext,
	GraphItemRefContext,
	GraphItemRefGroupContext,
	GraphItemTypedContext,
	GraphItemTypedContextValue,
	GraphPullRequestContextValue,
	GraphRefMetadata,
	GraphRefMetadataType,
	GraphRemoteContextValue,
	GraphRepository,
	GraphStashContextValue,
	GraphTagContextValue,
	GraphUnrecognizedRemote,
	GraphUpstreamStatusContextValue,
} from './protocol.js';

/** Hard ceiling on an adaptively-grown page size — keeps the wire payload per page bounded. */
export const maxAdaptivePageLimit = 1000;

/**
 * The canonical refname a stored hidden ref would appear under in `git for-each-ref`, for checking whether
 * it still exists. Returns `undefined` when there's nothing to check against — a remote-wide hide
 * (`name: '*'`, which is validated against the remote list instead) or a legacy remote entry stored without
 * an `owner`. Callers must treat `undefined` as "keep": never prune what can't be resolved.
 */
export function getExcludedRefName(ref: StoredGraphExcludedRef): string | undefined {
	switch (ref.type) {
		case 'head':
			return `refs/heads/${ref.name}`;
		case 'tag':
			return `refs/tags/${ref.name}`;
		case 'remote':
			if (!ref.owner || ref.name === '*') return undefined;
			return `refs/remotes/${ref.owner}/${ref.name}`;
		default:
			return undefined;
	}
}

/**
 * Re-stamps a stored filter ref id (`filters.pinnedRef.id`, an `excludeRefs` key/`.id`, or an `except[]`
 * entry) onto `toRepoPath` — the invariant every `graph:filtersByRepo` consumer follows: the BUCKET is
 * home-keyed (survives a rebind), but every id INSIDE it was minted at whatever path was live when it was
 * stored, and both host and webview match those ids by EXACT equality against a LIVE row/ref/branch's
 * `.id`, which is always stamped to the graph's CURRENT path. Re-stamp at the read/serve boundary or a
 * pin/hide made pre-rebind (or while rebound onto a DIFFERENT worktree) silently stops matching.
 *
 * Unlike `restampRowIds`, which knows the EXACT prior path, a stored filter id could have been minted at
 * ANY worktree of the family — there's no single `fromPath` to prefix-match. Ids all format as
 * `${repoPath}|<type>/<name>`, so replacing everything BEFORE the first `|` is unambiguous for every id the
 * scheme can round-trip. (`|` is legal in git paths and refnames; an id containing one is already
 * unparseable everywhere ids are split, not just here.)
 */
export function restampFilterRefId(id: string, toRepoPath: string): string {
	const sep = id.indexOf('|');
	return sep === -1 ? id : `${toRepoPath}${id.slice(sep)}`;
}

// The shipped column layout — the base layer under stored column state, and what "Reset Layout"
// writes back.
export const defaultGraphColumnsSettings: GraphColumnsSettings = {
	ref: { width: 130, isHidden: false, order: 0, isFilterable: true },
	graph: { width: 150, mode: undefined, isHidden: false, order: 1 },
	message: { width: 300, isHidden: false, order: 2, isFilterable: true },
	author: { width: 34, isHidden: false, order: 3, isFilterable: true },
	changes: { width: 36, isHidden: false, order: 4, isFilterable: true },
	datetime: { width: 44, isHidden: false, order: 5, isFilterable: true },
	sha: { width: 44, isHidden: false, order: 6, isFilterable: true },
};

export interface DefaultLayoutSeeds {
	/** Value to write to workspace `graph:columns`, or undefined to leave it untouched. */
	columns?: Record<string, StoredGraphColumn>;
	/** Value to write to workspace `graph:state`, or undefined to leave it untouched. */
	state?: StoredGraphState;
}

/** Computes which workspace-storage writes (if any) seed a fresh workspace from the user's saved
 *  default layout. Seed-once: a workspace that already has stored columns keeps them untouched, and
 *  likewise for panels — the saved default only fills a void, it never merges over existing state. */
export function getDefaultLayoutSeeds(
	layout: StoredGraphDefaultLayout | undefined,
	existingColumns: Record<string, StoredGraphColumn> | undefined,
	existingState: StoredGraphState | undefined,
): DefaultLayoutSeeds {
	if (layout == null) return {};

	const seeds: DefaultLayoutSeeds = {};
	if (layout.columns != null && existingColumns == null) {
		seeds.columns = layout.columns;
	}

	if (layout.panels != null && existingState?.panels == null) {
		seeds.state = { ...existingState, panels: layout.panels };
	}

	return seeds;
}

/** Snapshots the workspace's current layout for `graph:defaultLayout`. Copies the raw stored records
 *  (partial is fine — built-in defaults fill gaps at read time). `details.maximized` may linger in
 *  mementos written before it was dropped from the persisted shape; strip it so it never round-trips
 *  through the saved default. */
export function createDefaultLayoutSnapshot(
	columns: Record<string, StoredGraphColumn> | undefined,
	state: StoredGraphState | undefined,
): StoredGraphDefaultLayout {
	const snapshot: StoredGraphDefaultLayout = {};
	if (columns != null) {
		snapshot.columns = columns;
	}

	const panels = state?.panels;
	if (panels != null) {
		if (panels.details != null) {
			const { maximized: _leakedMaximized, ...details } = panels.details as NonNullable<typeof panels.details> &
				Record<'maximized', boolean | undefined>;
			snapshot.panels = { ...panels, details: details };
		} else {
			snapshot.panels = panels;
		}
	}

	return snapshot;
}

/**
 * Scale the per-page row limit with how deep the graph is already loaded. `git log --skip=N` re-walks
 * N commits for each page, so page cost grows with depth; fetching larger pages deeper in history
 * amortizes that re-walk (fewer, slightly-larger requests — the deflated wire cost per page stays
 * modest). The configured `pageItemLimit` is the base; the multiple grows in bands and is capped.
 *
 * @param loadedRows Rows already loaded (paging depth).
 * @param baseLimit Configured `pageItemLimit` (0 means the user opted into an uncapped walk).
 */
export function computeAdaptivePageLimit(loadedRows: number, baseLimit: number): number {
	// 0 = "no limit" (uncapped walk) — never scale or cap it.
	if (baseLimit <= 0) return baseLimit;

	let multiplier;
	if (loadedRows < 2000) {
		multiplier = 1;
	} else if (loadedRows < 5000) {
		multiplier = 2;
	} else if (loadedRows < 10000) {
		multiplier = 4;
	} else {
		multiplier = 5;
	}
	// Cap the scaled size, but never below the configured base (a large custom base keeps its size).
	return Math.max(baseLimit, Math.min(maxAdaptivePageLimit, baseLimit * multiplier));
}

/**
 * Whether `repoPath` is in the `gitlens:repos:withHostingIntegrationsConnected` context set (which
 * carries both a repo's `uri.toString()` and its `path`). The context is re-published with a FRESHLY
 * allocated array on every `updateContext()` (repo add/remove/open/close, integration connection
 * changes), and `setContext` dedupes by reference identity — so its change event fires even when the
 * connected-repo set is UNCHANGED. Callers compare this boolean against the last observed value and
 * only react to a real flip; blindly resetting refsMetadata on every fire wipes the pills' upstream
 * ahead/behind (integration-independent local git data) until it re-fetches — the "upstream stats
 * flicker in and out" bug.
 */
export function isRepoHostingIntegrationConnected(
	connectedRepos: readonly string[] | undefined,
	repoPath: string | undefined,
): boolean {
	if (connectedRepos == null || repoPath == null) return false;

	return connectedRepos.includes(repoPath);
}

export async function formatRepositories(repositories: GlRepository[]): Promise<GraphRepository[]> {
	if (!repositories.length) return [];

	const result = await Promise.allSettled(
		repositories.map<Promise<GraphRepository>>(async repo => {
			let shape: GraphRepository;
			try {
				const remotes = await repo.git.remotes.getBestRemotesWithProviders();
				const remote = remotes.find(r => remoteSupportsIntegration(r)) ?? remotes[0];

				shape = await toRepositoryShapeWithProvider(repo, remote);
			} catch {
				shape = toRepositoryShape(repo);
			}

			const unrecognizedRemotes = await getGraphUnrecognizedRemotes(repo);
			return unrecognizedRemotes != null ? { ...shape, unrecognizedRemotes: unrecognizedRemotes } : shape;
		}),
	);
	return result.map(r => getSettledValue(r)).filter(r => r != null);
}

async function getGraphUnrecognizedRemotes(repo: GlRepository): Promise<GraphUnrecognizedRemote[] | undefined> {
	let unrecognized;
	try {
		unrecognized = await getUnrecognizedRemotes(repo);
	} catch {
		return undefined;
	}
	if (!unrecognized.length) return undefined;

	return unrecognized.map(r => ({ name: r.remote.name, domain: r.domain, primary: r.primary }));
}

/**
 * Builds the `gitlens:branch...` `webviewItem` context string — the single source shared by the sidebar
 * branches panel and the Overview panel's branch cards (`GraphPanelsService.buildBranchContext`) and the
 * WIP header's branch kebab (`GraphWipService`), so their menus can't drift.
 *
 * The `+worktree` token always derives from the branch's own worktree info, marking only NON-default
 * worktrees — the worktree-aware derivation `GraphPanelsService` owns. Callers whose surface notion of
 * "checked out" differs from "has a worktree" (the WIP header also counts its non-primary repo rows)
 * supply it via `options.isCheckedOut`, which only feeds the `+checkedout` token.
 *
 * `+remotes` marks that the branch's REPOSITORY has a remote (per repo, unlike the workspace-wide
 * `gitlens:repos:withRemotes`) so the Publish Branch / Publish Repository menus pick the right action; it
 * never collides with `+remote` (this IS a remote branch), which every `when` clause matches as `\+remote\b`.
 */
export function buildBranchContextSuffix(
	branch: GitBranch,
	options: {
		/** Whether this surface considers the branch checked out — drives `+checkedout`. */
		isCheckedOut: boolean;
		pinnedRefId?: string;
		hiddenIds?: ReadonlySet<string>;
		hiddenByRemote?: boolean;
		/** Whether the branch's repository has any remotes — drives `+remotes`. */
		hasRemotes?: boolean;
	},
): string {
	return `gitlens:branch${branch.remote ? '+remote' : ''}${branch.current ? '+current' : ''}${
		branch.upstream != null && !branch.upstream.missing ? '+tracking' : ''
	}${
		branch.worktree != null && branch.worktree !== false && !branch.worktree.isDefault ? '+worktree' : ''
	}${branch.current || options.isCheckedOut ? '+checkedout' : ''}${branch.starred ? '+starred' : ''}${
		branch.upstream?.state.ahead ? '+ahead' : ''
	}${branch.upstream?.state.behind ? '+behind' : ''}${
		options.pinnedRefId != null && branch.id === options.pinnedRefId ? '+pinned' : ''
	}${!branch.current && options.hiddenIds?.has(branch.id) ? '+hidden' : ''}${
		options.hiddenByRemote ? '+hiddenbyremote' : ''
	}${options.hasRemotes ? '+remotes' : ''}`;
}

/**
 * Builds the `gitlens:pullrequest...` `webviewItem` context string — shared by the graph row pills'
 * producer (`GraphProducersService`) and the sidebar pull requests panel
 * (`GraphPanelsService.toSidebarPullRequest`), so the two surfaces can't drift.
 *
 * Every suffix names a precondition some handler actually checks, because a suffix that merely says
 * "a refs object exists" gates nothing: the providers-api path always builds `refs`, filling a gone head
 * with empty strings. So — `+head` for an actionable head (branch and url both non-empty, what
 * switch/worktree need), `+shas` for a diffable pair (changes/comparison), `+closed`, `+fork`. `+head`
 * isn't fork-gated: those commands work for a fork off its own url, since the deep link adds the remote.
 * `+current` withholds switch-style actions from the branch you're already on: without it the current
 * branch's own pull request offers a Switch the deep link turns into "show WIP" and an Open in Worktree
 * that opens the folder you're already in.
 *
 * Callers resolve that currency themselves (`isCurrent`): the graph rows compare a possibly-remote
 * branch's name against the current branch's, while the panel compares the PR's head branch name.
 */
export function buildPullRequestContextSuffix(pr: PullRequest, isCurrent: boolean): string {
	return `gitlens:pullrequest${
		pr.refs?.head?.branch && pr.refs.head.url ? '+head' : ''
	}${pr.refs?.base?.sha && pr.refs.head?.sha ? '+shas' : ''}${
		pr.state !== 'opened' ? '+closed' : ''
	}${pr.refs?.isCrossRepository === true ? '+fork' : ''}${isCurrent ? '+current' : ''}`;
}

function isGraphItemContext(item: unknown): item is GraphItemContext {
	if (item == null) return false;

	return isWebviewItemContext(item) && (item.webview === 'gitlens.graph' || item.webview === 'gitlens.views.graph');
}

function isGraphItemGroupContext(item: unknown): item is GraphItemGroupContext {
	if (item == null) return false;

	return (
		isWebviewItemGroupContext(item) && (item.webview === 'gitlens.graph' || item.webview === 'gitlens.views.graph')
	);
}

export function isGraphItemTypedContext(
	item: unknown,
	type: 'contributor',
): item is GraphItemTypedContext<GraphContributorContextValue>;
export function isGraphItemTypedContext(
	item: unknown,
	type: 'pullrequest',
): item is GraphItemTypedContext<GraphPullRequestContextValue>;
export function isGraphItemTypedContext(
	item: unknown,
	type: 'upstreamStatus',
): item is GraphItemTypedContext<GraphUpstreamStatusContextValue>;
export function isGraphItemTypedContext(
	item: unknown,
	type: 'issue',
): item is GraphItemTypedContext<GraphIssueContextValue>;
export function isGraphItemTypedContext(
	item: unknown,
	type: 'remote',
): item is GraphItemTypedContext<GraphRemoteContextValue>;
export function isGraphItemTypedContext(
	item: unknown,
	type: GraphItemTypedContextValue['type'],
): item is GraphItemTypedContext {
	if (item == null) return false;

	return isGraphItemContext(item) && typeof item.webviewItemValue === 'object' && item.webviewItemValue.type === type;
}

export function isGraphItemRefGroupContext(item: unknown): item is GraphItemRefGroupContext {
	if (item == null) return false;

	return (
		isGraphItemGroupContext(item) &&
		typeof item.webviewItemGroupValue === 'object' &&
		item.webviewItemGroupValue.type === 'refGroup'
	);
}

export function isGraphItemRefContext(item: unknown): item is GraphItemRefContext;
export function isGraphItemRefContext(
	item: unknown,
	refType: 'branch',
): item is GraphItemRefContext<GraphBranchContextValue>;
export function isGraphItemRefContext(
	item: unknown,
	refType: 'revision',
): item is GraphItemRefContext<GraphCommitContextValue>;
export function isGraphItemRefContext(
	item: unknown,
	refType: 'stash',
): item is GraphItemRefContext<GraphStashContextValue>;
export function isGraphItemRefContext(item: unknown, refType: 'tag'): item is GraphItemRefContext<GraphTagContextValue>;
export function isGraphItemRefContext(item: unknown, refType?: GitReference['refType']): item is GraphItemRefContext {
	if (item == null) return false;

	return (
		isGraphItemContext(item) &&
		typeof item.webviewItemValue === 'object' &&
		'ref' in item.webviewItemValue &&
		(refType == null || item.webviewItemValue.ref.refType === refType)
	);
}

export function hasGitReference(o: unknown): o is { ref: GitReference } {
	if (o == null || typeof o !== 'object') return false;
	if (!('ref' in o)) return false;

	return isGitReference(o.ref);
}

/** Maps the ids common to BOTH hosting-service and issue-tracker contexts. Shared by
 *  `toGraphHostingServiceType` and `toGraphIssueTrackerType` so the alias lists can't drift apart —
 *  each function still owns any cases specific to its own union (e.g. `bitbucketServer` is
 *  hosting-only; `jiraCloud`/`linear` are issue-tracker-only). */
function toGraphCommonServiceType(id: string): GraphHostingServiceType | undefined {
	switch (id) {
		case 'github' satisfies RemoteProviderId:
		case 'github' satisfies Unbrand<GkProviderId>:
		case GitCloudHostIntegrationId.GitHub:
			return 'github';

		case 'cloud-github-enterprise' satisfies RemoteProviderId:
		case 'githubEnterprise' satisfies Unbrand<GkProviderId>:
		case GitSelfManagedHostIntegrationId.CloudGitHubEnterprise:
			return 'githubEnterprise';

		case 'gitlab' satisfies RemoteProviderId:
		case 'gitlab' satisfies Unbrand<GkProviderId>:
		case GitCloudHostIntegrationId.GitLab:
			return 'gitlab';

		case 'cloud-gitlab-self-hosted' satisfies RemoteProviderId:
		case 'gitlabSelfHosted' satisfies Unbrand<GkProviderId>:
		case GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted:
			return 'gitlabSelfHosted';

		case 'azure-devops' satisfies RemoteProviderId:
		case 'azureDevops' satisfies Unbrand<GkProviderId>:
		case 'azure':
		case GitCloudHostIntegrationId.AzureDevOps:
		case GitSelfManagedHostIntegrationId.AzureDevOpsServer:
			return 'azureDevops';

		case 'bitbucket' satisfies RemoteProviderId:
		case 'bitbucket' satisfies Unbrand<GkProviderId>:
		case GitCloudHostIntegrationId.Bitbucket:
			return 'bitbucket';

		default:
			return undefined;
	}
}

export function toGraphHostingServiceType(id: string): GraphHostingServiceType | undefined {
	switch (id) {
		case 'bitbucket-server' satisfies RemoteProviderId:
		case 'bitbucketServer' satisfies Unbrand<GkProviderId>:
		case GitSelfManagedHostIntegrationId.BitbucketServer:
			return 'bitbucketServer';

		default:
			return toGraphCommonServiceType(id);
	}
}

export function toGraphIssueTrackerType(id: string): GraphIssueTrackerType | undefined {
	switch (id) {
		case IssuesCloudHostIntegrationId.Jira:
			return 'jiraCloud';
		case IssuesCloudHostIntegrationId.Linear:
			return 'linear';

		// case 'bitbucket-server' satisfies RemoteProviderId:
		// case 'bitbucketServer' satisfies Unbrand<GkProviderId>:
		// case SelfHostedIntegrationId.BitbucketServer:
		// 	return 'bitbucketServer';

		case IssuesCloudHostIntegrationId.Trello:
			return 'trello';
		case IssuesCloudHostIntegrationId.Asana:
			return 'asana';

		// case IssueIntegrationId.JiraServer:
		// 	return 'jiraServer';

		default:
			return toGraphCommonServiceType(id);
	}
}

/** Resolves a {@link GraphActivityDecay} setting value (e.g. `'5m'`) to its corresponding
 *  millisecond duration. Drives the Treemap Activity-mode decay window. Falls back to 5 minutes
 *  for unknown values (forward-compat against future enum additions). */
export function activityDecayToMs(decay: GraphActivityDecay): number {
	switch (decay) {
		case '30s':
			return 30 * 1000;
		case '1m':
			return 60 * 1000;
		case '2m':
			return 2 * 60 * 1000;
		case '5m':
			return 5 * 60 * 1000;
		case '10m':
			return 10 * 60 * 1000;
		case '30m':
			return 30 * 60 * 1000;
		default:
			return 5 * 60 * 1000;
	}
}

/**
 * Copy-on-write strip of integration-derived enrichment from a refsMetadata map: returns a fresh map where
 * each entry drops ONLY the `drop` types (e.g. `pullRequest`/`issue`) while preserving everything else —
 * notably `upstream` (local-git ahead/behind, integration-independent). Used on a hosting/issue integration
 * connect/disconnect so pills keep their tracking counts instead of blanking; the dropped keys' ABSENCE is
 * what lets the webview re-request just those types for visible rows.
 *
 * An entry is re-created (fresh object) only when it actually carried a dropped type — untouched entries and
 * `null` entries keep their reference. Dropping is keyed on key PRESENCE (`type in value`), so an already-null
 * enrichment (`pullRequest: null`) is removed too, forcing a re-resolve after the flip.
 */
export function stripRefsMetadataTypes(
	metadata: ReadonlyMap<string, GraphRefMetadata>,
	drop: readonly GraphRefMetadataType[],
): Map<string, GraphRefMetadata> {
	const dropSet = new Set<string>(drop);
	const result = new Map<string, GraphRefMetadata>();
	for (const [id, value] of metadata) {
		if (value == null) {
			result.set(id, value);
			continue;
		}

		// Copy-on-write: rebuild the entry keeping every key EXCEPT the dropped integration-owned types, so an
		// UNCHANGED entry keeps its reference (nothing dropped) and a changed one is a fresh object.
		const kept = Object.entries(value).filter(([key]) => !dropSet.has(key));
		result.set(id, kept.length === Object.keys(value).length ? value : Object.fromEntries(kept));
	}
	return result;
}

/** Formats one host log line per invalid entry in `gitlens.graph.shortcuts.overrides`. */
export function formatShortcutOverrideWarnings(overrides: Readonly<Record<string, unknown>>): string[] {
	return getShortcutOverrideProblems(overrides).map(
		p =>
			`[Graph Shortcuts] Ignored '${p.id}' in gitlens.graph.shortcuts.overrides: ${p.problem}; the default shortcut${
				p.wildcard ? 's are' : ' is'
			} kept`,
	);
}
