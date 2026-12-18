import type { IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import { effectiveIssueSort } from '@gitlens/git/utils/issue.utils.js';
import { mergeAssessmentInto } from '../collectionMetadata.js';
import type { IntegrationIds } from '../constants.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { isGitHostIntegration, isIssuesIntegration } from '../models/publicIntegration.js';
import type { ProviderReposInput } from '../providers/models.js';
import { mergeCollectionMetadata } from '../providers/utils/providerPaging.js';
import type { ProviderPagedResult, ProviderWarning } from '../results.js';
import { isIssuesHostIntegrationId, warnOnMissingSessionForDomain } from '../utils/integration.utils.js';
import type { ProviderReadContext } from './context.js';
import { linearProjectIds } from './cursors.js';
import { runCaptured } from './drains.js';
import { resolveIssueSearchCriteria, resolveIssueSearchScope, supportsFilteredIssueSearch } from './filters.js';
import {
	drainFlatPagesToRequestedPage,
	refusedPage,
	resolveContinuation,
	resolveCurrentPage,
	usableCursor,
} from './paging.js';
import {
	gitHostOnlySurfaceWarning,
	issueSearchCapResultWarning,
	issuesUnsupportedWarning,
	otherWarning,
	truncationWarning,
	unsupportedIssueSearchCriteriaWarning,
	unsupportedWarning,
	unusableSearchScopeMessage,
} from './warnings.js';

/**
 * The FILTERED issue search: issues matching structured criteria over a repository/org scope, with no forced
 * relationship to the current user.
 *
 * A sibling of `listIssuesPage` rather than a mode of it, deliberately. That read is already two divergent
 * branches (a cursor-composite account-wide path and a page-draining repo-scoped one) around a documented
 * contract where `filters` REPLACES the provider's definition of "my issues". This search answers a different
 * question — its relationships include two that are not about the user at all — and routes around the SDK's
 * repo-scoped read entirely, whose over-limit recovery walk can spend up to 128 requests and still return an
 * incomplete set. Folding the two together would multiply that branch matrix and put every existing consumer of
 * `listIssuesPage` at risk; keeping them siblings shares the primitives below without sharing the branch space,
 * for the same reason `broaden.ts`, `sweeps.ts` and `issueTracker.ts` are separate files.
 *
 * Contract details worth knowing before calling:
 * - Ordering is `criteria.sort`, most-recently-updated-first by default, and validated like every other criterion
 *   against `getSupportedFilters().issueSearch.sorts`. SOME order is always requested — a "show the N most recent"
 *   policy at the provider's result ceiling is only correct under a guaranteed one, and the ceiling warning names
 *   the key it selected the window under. A key the provider can't express refuses the read rather than serving a
 *   differently-ordered result; do not change it mid-pagination (a cursor is bound to the order it was made under,
 *   and threading it under a different key is refused with a warning + `fetchFailed` — drop the cursor and read
 *   from the first page instead).
 * - Paging is cursor-only. `page` alone walks 1..N internally (O(N) requests); a page past the last one is an
 *   empty page N, never page N−1 relabeled.
 * - At the provider's result ceiling the read SUCCEEDS and reports an omission carrying the total match count,
 *   so a consumer can say how many were withheld. It never falls back to a per-repository recovery walk.
 */
export async function searchIssuesPage(
	ctx: ProviderReadContext,
	options: {
		providerId: IntegrationIds;
		/** Repositories to search. Combines with `org`; both become scope constraints on the same query. */
		repos?: ProviderReposInput;
		/** Organization/account to search. Combines with `repos`. */
		org?: string;
		/**
		 * What to narrow on, validated against `getSupportedFilters().issueSearch` before the read runs. A
		 * criterion the provider can't express server-side refuses the whole read (warning + `fetchFailed`)
		 * rather than serving a list that was never narrowed.
		 */
		criteria?: IssueSearchCriteria;
		/** Linear Project ids to narrow a Linear search to, ANDed with its teams. Refused on any other provider. */
		linearProjects?: string[];
		page?: number;
		cursor?: string;
		/** Per relationship, not per page; see {@link IntegrationManager.searchIssuesPage}. */
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		/**
		 * Explicit self-managed host domain. Used only when the requested connection has no configured domain;
		 * it must come from the trusted authentication configuration, not repository or remote data.
		 */
		domain?: string;
	},
): Promise<ProviderPagedResult<IssueShape>> {
	const page = Math.max(1, Math.trunc(options.page ?? 1));
	// Cursor-only, so a refusal can't claim the requested position — it reports page 1, per
	// ProviderPageInfo.currentPage.
	const refused = (warning: ProviderWarning) => refusedPage<IssueShape>(1, [warning], true);

	const tracker = isIssuesHostIntegrationId(options.providerId);
	if (tracker && !supportsFilteredIssueSearch(options.providerId)) {
		return refused(
			gitHostOnlySurfaceWarning(options.providerId, undefined, options.connectionId, 'Filtered issue search'),
		);
	}

	if (options.linearProjects != null) {
		if (
			!Array.isArray(options.linearProjects) ||
			options.linearProjects.some(id => typeof id !== 'string' || id.length === 0)
		) {
			return refused(
				otherWarning(
					options.providerId,
					undefined,
					options.connectionId,
					'Linear Projects must be a list of non-empty ids.',
				),
			);
		}
		if (options.linearProjects.length > 0 && options.providerId !== IssuesCloudHostIntegrationId.Linear) {
			return refused(
				unsupportedWarning(
					options.providerId,
					undefined,
					options.connectionId,
					`Narrowing by Linear Project is not supported by '${options.providerId}'.`,
				),
			);
		}
	}

	const integration = await ctx.getIntegrationForRead(options.providerId, options.connectionId, options.domain);
	if (integration == null) {
		// A supplied connection or domain that no longer resolves is a broken target, not an empty account —
		// surface a no-connection warning + fetchFailed rather than a silent empty page.
		const early = ctx.earlyReturnConnectionWarnings(options.providerId, options.connectionId, options.domain);
		return refusedPage(1, early.warnings, early.fetchFailed);
	}

	const searchable = tracker
		? isIssuesIntegration(integration)
			? integration
			: undefined
		: isGitHostIntegration(integration)
			? integration
			: undefined;
	if (searchable == null) {
		return refused(
			gitHostOnlySurfaceWarning(options.providerId, undefined, options.connectionId, 'Filtered issue search'),
		);
	}

	await ctx.forceRefreshIfRequested(integration, options.forceSync, options.connectionId);

	const domain = ctx.domainForRead(integration, options.providerId, options.connectionId, options.domain);
	const warnOnMissingSession = warnOnMissingSessionForDomain(options.providerId, options.domain);

	if (isGitHostIntegration(searchable) && !searchable.supportsIssues) {
		return refused(issuesUnsupportedWarning(options.providerId, domain, options.connectionId));
	}

	const resolved = resolveIssueSearchCriteria(options.providerId, options.criteria);
	if (resolved.rejection != null) {
		return refused(
			unsupportedIssueSearchCriteriaWarning(options.providerId, domain, options.connectionId, resolved.rejection),
		);
	}

	// AFTER the criteria check, which is what reports a provider with no filtered issue search at all: that is
	// the more fundamental refusal, and answering "your scope name is malformed" to a caller whose provider has
	// no such search names the wrong defect. Matches the pull-request twin, which probes existence first.
	const scope = resolveIssueSearchScope(options.providerId, options.repos, options.org, options.criteria);
	switch (scope.rejection?.reason) {
		// KEEP: a tracker is bounded by its connection's visible projects, so no scope is not a whole-host search.
		case 'unscoped':
			if (tracker) break;

			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					'A filtered issue search must be scoped: pass `repos`, `org`, or a relationship to the current user (`authored`/`assigned`/`mentioned`). `any-assignee` and `unassigned` are not scopes — either one alone matches every such issue on the host.',
				),
			);
		case 'repo-ids':
			// A search query names repositories by PATH, so repository ids can't be expressed as a scope. Refusing
			// is the only honest answer: dropping them would search the whole org (or the whole host) as if the
			// caller had asked for that.
			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					'A filtered issue search cannot be scoped by repository id; pass repository descriptors (namespace + name) instead.',
				),
			);
		// A scope the query cannot spell, refused rather than sanitized — see `isUsableSearchScopeName`.
		case 'unusable-scope':
			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					unusableSearchScopeMessage('issue search scopes', scope.rejection.scopes),
				),
			);
	}

	const readPage = (cursor: string | undefined) =>
		runCaptured(
			options.providerId,
			domain,
			options.connectionId,
			() =>
				searchable.searchIssuesPageResult(
					{
						repos: scope.repos,
						org: options.org,
						criteria: options.criteria,
						cursor: cursor,
						pageSize: options.itemsPerPage,
						linearProjects: linearProjectIds(options.linearProjects),
					},
					undefined,
					options.connectionId,
				),
			{ warnOnMissingSession: warnOnMissingSession },
		);

	const first = await readPage(options.cursor);
	const warnings = first.warning != null ? [first.warning] : [];
	let metadata = first.value?.metadata;
	let totalCount = first.value?.totalCount;
	let limitReached = first.value?.limitReached === true;
	const drained = await drainFlatPagesToRequestedPage(first, {
		requestedPage: page,
		suppliedCursor: options.cursor,
		warnings: warnings,
		readPage: readPage,
		fold: p => {
			metadata = mergeCollectionMetadata(metadata, p.metadata);
			if (p.totalCount != null) {
				totalCount = Math.max(totalCount ?? 0, p.totalCount);
			}
			limitReached ||= p.limitReached === true;
		},
	});
	const { value, currentPage, requestedPageMissing } = drained;
	const assessed = mergeAssessmentInto(warnings, options.providerId, domain, options.connectionId, metadata);
	const pageFetchFailed = drained.fetchFailed || assessed.fetchFailed;

	// A provider that doesn't implement the search hook returns `undefined` with no error. Surface that as an
	// explicit unsupported warning + fetchFailed rather than a silent empty success, so a caller isn't left
	// unable to tell it apart from an account with no matching issues. `getSupportedFilters().issueSearch`
	// declares this ahead of the read, so a consumer that checks it never reaches here.
	if (value == null && warnings.length === 0) {
		return refused(
			unsupportedIssueSearchCriteriaWarning(options.providerId, domain, options.connectionId, {
				reason: 'unsupported-search',
			}),
		);
	}

	const items = requestedPageMissing ? [] : (value?.values ?? []);
	// Cursor-only: `hasMore` without a real cursor is a dead end, so report it as terminal-but-incomplete rather
	// than inviting the caller to page forever.
	const continuation = resolveContinuation(
		{
			hasMore: requestedPageMissing ? false : (value?.hasMore ?? false),
			cursor: requestedPageMissing ? undefined : usableCursor(value?.cursor),
			truncated: drained.truncated || assessed.truncated,
		},
		undefined,
	);
	const truncated = continuation.truncated;
	// Only reachable when nothing else already explained the incompleteness — and a failed page always warns
	// first, so a read that gets here SUCCEEDED. That is why the cause below is unconditionally `exhausted` and
	// `fetchFailed` is never set from here.
	if (truncated && warnings.length === 0) {
		// The result ceiling is the one truncation cause this read can EXPLAIN with a number, so it gets its own
		// warning carrying the total. Anything else truncated (an unusable continuation, a provider that stopped
		// advancing) falls back to the generic wording.
		warnings.push(
			issueSearchCapResultWarning(
				options.providerId,
				domain,
				options.connectionId,
				totalCount,
				effectiveIssueSort(options.criteria?.sort),
				limitReached,
			) ??
				truncationWarning(
					options.providerId,
					domain,
					options.connectionId,
					'Issue search',
					// `exhausted`: this read exposes no budget the caller could raise, so nothing it could call
					// would return the withheld items.
					'exhausted',
				),
		);
	}

	return {
		items: items,
		warnings: warnings,
		page: {
			// Positional, per ProviderPageInfo.currentPage. A requested page past the terminal cursor is reported
			// as that empty page N; otherwise this read is cursor-only, so a `page` the caller didn't pair with a
			// cursor is never echoed.
			currentPage: requestedPageMissing
				? page
				: resolveCurrentPage({
						providerPage: currentPage,
						requestedPage: page,
						suppliedCursor: options.cursor,
						pageAdvanceable: false,
					}),
			itemsPerPage: items.length,
			truncated: truncated || undefined,
		},
		hasMore: continuation.hasMore,
		cursor: continuation.cursor,
		fetchFailed: pageFetchFailed || undefined,
	};
}
