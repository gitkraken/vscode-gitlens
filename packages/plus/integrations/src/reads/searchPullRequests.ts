import type { PullRequestSearchCriteria, PullRequestShape } from '@gitlens/git/models/pullRequest.js';
import { effectivePullRequestSearchSort } from '@gitlens/git/utils/pullRequest.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { mergeAssessmentInto } from '../collectionMetadata.js';
import type { IntegrationIds } from '../constants.js';
import { isGitHostIntegration } from '../models/publicIntegration.js';
import type { ProviderReposInput } from '../providers/models.js';
import type { ProviderPullRequestSearchResult, ProviderWarning } from '../results.js';
import { isIssuesHostIntegrationId, warnOnMissingSessionForDomain } from '../utils/integration.utils.js';
import type { ProviderReadContext } from './context.js';
import { runCaptured } from './drains.js';
import { resolvePullRequestSearchCriteria, resolvePullRequestSearchScope } from './filters.js';
import {
	drainFlatPagesToRequestedPage,
	refusedPage,
	resolveContinuation,
	resolveCurrentPage,
	usableCursor,
} from './paging.js';
import {
	gitHostOnlySurfaceWarning,
	otherWarning,
	pullRequestSearchCapResultWarning,
	truncationWarning,
	unsupportedPullRequestSearchCriteriaWarning,
	unusableSearchScopeMessage,
} from './warnings.js';

/**
 * Pull requests matching structured criteria over a repository/organization or current-user relationship scope.
 *
 * The read is deliberately separate from `listPullRequestsPage`: the list has provider-specific "my PRs"
 * semantics and no text channel, while this method promises a sanitized query, an ordering the caller chooses
 * (`criteria.sort`, defaulting to most-recently-updated-first) and that is applied to the merged page as a whole,
 * one upstream request per cursor-threaded page, and a quantified omission at the provider's result ceiling that
 * names the order the reachable window was selected under.
 */
export async function searchPullRequestsPage(
	ctx: ProviderReadContext,
	options: {
		providerId: IntegrationIds;
		repos?: ProviderReposInput;
		org?: string;
		criteria?: PullRequestSearchCriteria;
		page?: number;
		cursor?: string;
		/** Per relationship × state facet, not per page; see {@link IntegrationManager.searchPullRequestsPage}. */
		itemsPerPage?: number;
		forceSync?: boolean;
		connectionId?: string;
		domain?: string;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		summary?: boolean;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		mergeQueue?: boolean;
		/** See {@link IntegrationManager.searchPullRequestsPage}. */
		cancellation?: AbortSignal;
	},
): Promise<ProviderPullRequestSearchResult> {
	const cancellation = options.cancellation;
	if (cancellation?.aborted) throw new CancellationError();

	const page = Math.max(1, Math.trunc(options.page ?? 1));
	const refused = (warning: ProviderWarning) => refusedPage<PullRequestShape>(1, [warning], true);

	if (isIssuesHostIntegrationId(options.providerId)) {
		return refused(
			gitHostOnlySurfaceWarning(
				options.providerId,
				undefined,
				options.connectionId,
				'Filtered pull request search',
			),
		);
	}

	const integration = await ctx.getIntegrationForRead(options.providerId, options.connectionId, options.domain);
	// Every refusal below resolves as a failed page, which a cancelled caller must never receive.
	if (cancellation?.aborted) throw new CancellationError();
	if (integration == null) {
		const early = ctx.earlyReturnConnectionWarnings(options.providerId, options.connectionId, options.domain);
		return refusedPage(1, early.warnings, early.fetchFailed);
	}
	if (!isGitHostIntegration(integration)) {
		return refused(
			gitHostOnlySurfaceWarning(
				options.providerId,
				undefined,
				options.connectionId,
				'Filtered pull request search',
			),
		);
	}

	await ctx.forceRefreshIfRequested(integration, options.forceSync, options.connectionId);
	if (cancellation?.aborted) throw new CancellationError();

	const domain = ctx.domainForRead(integration, options.providerId, options.connectionId, options.domain);
	const warnOnMissingSession = warnOnMissingSessionForDomain(options.providerId, options.domain);

	const resolved = resolvePullRequestSearchCriteria(options.providerId, options.criteria);
	if (resolved.rejection != null) {
		return refused(
			unsupportedPullRequestSearchCriteriaWarning(
				options.providerId,
				domain,
				options.connectionId,
				resolved.rejection,
			),
		);
	}

	const scope = resolvePullRequestSearchScope(options.providerId, options.repos, options.org, options.criteria);
	switch (scope.rejection?.reason) {
		case 'unscoped':
			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					'A filtered pull request search must be scoped: pass `repos`, `org`, or at least one current-user relationship.',
				),
			);
		case 'repo-ids':
			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					'A filtered pull request search cannot be scoped by repository id; pass repository descriptors (namespace + name) instead.',
				),
			);
		case 'unsupported-repository-scope':
		case 'unsupported-organization-scope':
			return refused(
				unsupportedPullRequestSearchCriteriaWarning(options.providerId, domain, options.connectionId, {
					reason: 'unsupported-criteria',
					criteria: [
						scope.rejection.reason === 'unsupported-repository-scope'
							? 'repositoryScope'
							: 'organizationScope',
					],
				}),
			);
		// A scope the query cannot spell, refused rather than sanitized — see `isUsableSearchScopeName`.
		case 'unusable-scope':
			return refused(
				otherWarning(
					options.providerId,
					domain,
					options.connectionId,
					unusableSearchScopeMessage('pull request search scopes', scope.rejection.scopes),
				),
			);
	}

	const readPage = async (cursor: string | undefined) => {
		const read = await runCaptured(
			options.providerId,
			domain,
			options.connectionId,
			() =>
				integration.searchPullRequestsPageResult(
					{
						repos: scope.repos,
						org: options.org,
						criteria: options.criteria,
						cursor: cursor,
						pageSize: options.itemsPerPage,
						summary: options.summary,
						mergeQueue: options.mergeQueue,
					},
					cancellation,
					options.connectionId,
				),
			{ warnOnMissingSession: warnOnMissingSession },
		);
		// The aborted request comes back as a failed read; a cancelled caller is owed the cancellation instead, and
		// a drain walking to a page number must stop here rather than read its next page.
		if (cancellation?.aborted) throw new CancellationError();

		return read;
	};

	const first = await readPage(options.cursor);
	const warnings = first.warning != null ? [first.warning] : [];
	let totalCount = first.value?.totalCount;
	// Facets whose rows are missing while their siblings answered. A page reports the walk's completeness so far, not
	// just its own requests: a failure dropped for good repeats on every later page, while one that recovered on a
	// retry drops out because its rows came back. So the latest page read is the one to assess, including when a later
	// page fails the walk outright — never union the pages, which would bring a recovered failure back.
	let lastMetadata = first.value?.metadata;
	let limitReached = first.value?.limitReached === true;
	const drained = await drainFlatPagesToRequestedPage(first, {
		requestedPage: page,
		suppliedCursor: options.cursor,
		warnings: warnings,
		readPage: readPage,
		fold: p => {
			if (p.totalCount != null) {
				totalCount = Math.max(totalCount ?? 0, p.totalCount);
			}
			lastMetadata = p.metadata;
			limitReached ||= p.limitReached === true;
		},
	});
	const { value, currentPage, requestedPageMissing } = drained;
	const assessment = mergeAssessmentInto(warnings, options.providerId, domain, options.connectionId, lastMetadata);

	if (value == null && warnings.length === 0) {
		return refused(
			unsupportedPullRequestSearchCriteriaWarning(options.providerId, domain, options.connectionId, {
				reason: 'unsupported-search',
			}),
		);
	}

	const items = requestedPageMissing ? [] : (value?.values ?? []);
	const continuation = resolveContinuation(
		{
			hasMore: requestedPageMissing ? false : (value?.hasMore ?? false),
			cursor: requestedPageMissing ? undefined : usableCursor(value?.cursor),
			truncated: drained.truncated,
		},
		undefined,
	);
	// A facet that failed while its siblings answered leaves the result incomplete, as `listPullRequestsPage` reports
	// it; its warning is already in `warnings`, so it adds no generic one below.
	const truncated = continuation.truncated || assessment.truncated;
	if (truncated && warnings.length === 0) {
		warnings.push(
			pullRequestSearchCapResultWarning(
				options.providerId,
				domain,
				options.connectionId,
				totalCount,
				effectivePullRequestSearchSort(options.criteria),
				limitReached,
			) ??
				truncationWarning(options.providerId, domain, options.connectionId, 'Pull request search', 'exhausted'),
		);
	}

	return {
		items: items,
		warnings: warnings,
		page: {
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
		fetchFailed: drained.fetchFailed || assessment.fetchFailed || undefined,
		openCount: requestedPageMissing ? undefined : value?.openCount,
	};
}
