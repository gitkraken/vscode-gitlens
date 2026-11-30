import type { IntegrationIds } from '../constants.js';
import type { ProjectIssuesRecovery } from '../models/issueReads.js';
import type {
	IssueFilter,
	IssueSearchCapabilities,
	IssueSorting,
	PullRequestFilter,
	PullRequestSearchCapabilities,
	PullRequestSorting,
} from '../providerFilters.js';
import { providersMetadata } from '../providers/metadata.js';
import type {
	ProviderWarning,
	ProviderWarningOmissionRecovery,
	ProviderWarningOmissionScope,
	ProviderWarningSelector,
} from '../results.js';
import { pullRequestEtagIncludes } from './etag.js';
import type { IssueSearchCriteriaRejection, PullRequestSearchCriteriaRejection } from './filters.js';
import type { UnmergeableIssueSort, UnsupportedIssueSortRejection } from './ordering.js';

/**
 * The warnings the provider facade raises on its OWN terms, as opposed to the ones derived from a caught
 * provider error ({@link toProviderWarning}) or from SDK collection metadata (`collectionMetadata.ts`).
 *
 * These are pure message builders, kept together and out of the service so a read method reads as the decision
 * it makes ("this surface doesn't apply, refuse it") rather than as the wording of the refusal, and so the same
 * refusal can't be phrased two ways in two reads.
 */

/**
 * The single builder for a provider-neutral, non-auth `kind: 'other'` warning: a contradictory or malformed
 * request the caller fixes itself, or a read that couldn't confirm completeness. A refusal for a capability the
 * provider lacks goes through {@link unsupportedWarning} instead, so a consumer can tell the two apart without
 * reading `message`. Every `'other'` or `'unsupported'` warning the facade raises on its own terms goes through
 * one of the two (directly, or via a named builder below that pins a recurring message), so the discriminant is
 * assigned in one place. The warnings mapped from SDK collection metadata are the documented exception —
 * `collectionMetadata.ts` builds those from the structured failure/omission it is given.
 *
 * The kinds that carry a programmatic remedy — `auth`, `rate-limit`, `not-found`, `no-connection` — are derived
 * from the caught error's type or built by their own builders ({@link noConnectionWarning},
 * {@link unmatchedSelectorWarning}), never by this one; see `ProviderWarningKind`.
 */
export function otherWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	message: string,
): ProviderWarning {
	return {
		providerId: id,
		domain: domain,
		connectionId: connectionId,
		message: message,
		kind: 'other',
		isAuth: false,
	};
}

export function unknownPullRequestEtagIncludeWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	include: string,
): ProviderWarning {
	return otherWarning(
		id,
		domain,
		connectionId,
		`Unknown pull request etag include '${include}'; expected one of ${pullRequestEtagIncludes.map(i => `'${i}'`).join(', ')}.`,
	);
}

/**
 * Builds a `kind: 'unsupported'` warning: the provider — or this integration of it — lacks the capability the
 * request asked for: a surface (issues on Bitbucket, pull requests on an issue tracker, a batch read, org/repo
 * discovery, current-account lookup, project-scoped or account-wide issue reads), or a filter, sort, state,
 * search criterion or option combination it cannot express. Retrying the same request never succeeds; a
 * different provider, scope or request may.
 *
 * NOT for malformed or contradictory caller input the caller fixes in the request itself (a duplicate batch key,
 * invalid target numbers, an empty owner, an unusable scope), nor for incompleteness warnings; those are
 * {@link otherWarning}.
 */
export function unsupportedWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	message: string,
): ProviderWarning {
	return {
		providerId: id,
		domain: domain,
		connectionId: connectionId,
		message: message,
		kind: 'unsupported',
		isAuth: false,
	};
}

/**
 * Builds a `no-connection` warning for a per-connection read that resolved neither a session nor an error: the
 * requested `connectionId` no longer resolves (deleted, or its authentication is invalid). Consumers use this
 * to tell a truly empty account apart from a broken connection.
 */
export function noConnectionWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId?: string,
): ProviderWarning {
	return {
		providerId: id,
		domain: domain,
		connectionId: connectionId,
		message:
			connectionId != null
				? `Connection '${connectionId}' for '${id}' could not be resolved (deleted or invalid authentication).`
				: `No active connection for '${id}' could be resolved.`,
		kind: 'no-connection',
		isAuth: false,
	};
}

/**
 * Builds the `not-found` warning for an issue-tracker project read whose `org` or `project` selector matched
 * nothing a complete discovery returned; see {@link ProviderWarning.selector}. A `project` miss under an `org` names
 * the project, since the org matched.
 */
export function unmatchedSelectorWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	selector: ProviderWarningSelector,
	org?: string,
): ProviderWarning {
	return {
		providerId: id,
		domain: domain,
		connectionId: connectionId,
		message:
			selector.kind === 'org'
				? `No organization matches '${selector.value}' for '${id}'; it was removed or this connection can no longer see it.`
				: selector.kind === 'linearProject'
					? `No Linear Project matches '${selector.value}' for '${id}'; it was removed or this connection can no longer see it.`
					: `No project matches '${selector.value}'${org != null ? ` in '${org}'` : ''} for '${id}'; it was removed, renamed or this connection can no longer see it.`,
		kind: 'not-found',
		isAuth: false,
		selector: selector,
	};
}

/** Warning for an issue-tracker provider asked for a surface only a git host serves (repos, PRs, sweeps). */
export function gitHostOnlySurfaceWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	surface: string,
): ProviderWarning {
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		`${surface} is not supported by '${id}'; use a git-host integration instead.`,
	);
}

/** Warning for a git host asked for a surface only an issue tracker serves (resource → project issue reads). */
export function issueTrackerOnlySurfaceWarning(
	id: IntegrationIds,
	connectionId: string | undefined,
	surface: string,
): ProviderWarning {
	return unsupportedWarning(
		id,
		undefined,
		connectionId,
		`${surface} is not supported by '${id}'; use an issue-tracker integration instead.`,
	);
}

/** Why a facade-driven read returned fewer results than requested. */
export type IncompleteReadCause = 'interrupted' | 'page-budget' | 'exhausted' | 'scope-too-large';

function recoveryForIncompleteReadCause(cause: IncompleteReadCause): ProviderWarningOmissionRecovery {
	switch (cause) {
		case 'page-budget':
			return 'page-budget';
		case 'scope-too-large':
			return 'narrow-scope';
		case 'interrupted':
		case 'exhausted':
			return 'none';
		default:
			cause satisfies never;
			return 'none';
	}
}

/**
 * Builds the warning for a read that returned less than everything, carrying the two facts a consumer cannot
 * recover on its own: did the request succeed, and would anything fetch the rest?
 *
 * Every incompleteness warning the facade raises on its own terms goes through here, so no read can drift
 * into claiming success on a failure or offering a "load more" that cannot deliver. The omission it attaches
 * is the same shape `assessCollectionMetadata` derives from SDK metadata, so a consumer never has to care
 * which layer noticed the gap.
 *
 * `scope` names the one project (or repository) the gap is confined to, as an SDK-attributed omission does; without it
 * the warning applies to the whole read, so a consumer acting on `recovery` re-runs the read itself.
 */
export function incompleteReadWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	message: string,
	cause: IncompleteReadCause,
	scope?: ProviderWarningOmissionScope,
): ProviderWarning {
	const warning = otherWarning(id, domain, connectionId, message);
	if (cause === 'interrupted') return warning;

	return {
		...warning,
		omission: {
			kind: 'pagination-incomplete',
			recovery: recoveryForIncompleteReadCause(cause),
			...(scope != null ? { scope: { ...scope } } : {}),
		},
	};
}

/**
 * {@link incompleteReadWarning} for one project of a tracker read that stopped short with nothing in its metadata to say
 * why: a drain cut by its page backstop (`narrow-scope`) or otherwise left incomplete (`none`). Confined to `scope`,
 * which names the project the way the provider's own failures do.
 */
export function projectCutWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	project: string,
	recovery: ProjectIssuesRecovery,
	scope: ProviderWarningOmissionScope,
): ProviderWarning {
	const [message, cause]: [string, IncompleteReadCause] =
		recovery === 'narrow-scope'
			? [
					`Project '${project}' holds more issues than one read can return; narrow the scope to read the rest.`,
					'scope-too-large',
				]
			: [
					`Some issues of project '${project}' were omitted; the provider returned an incomplete result.`,
					'exhausted',
				];
	return incompleteReadWarning(id, domain, connectionId, message, cause, scope);
}

/**
 * The read surfaces {@link truncationWarning} phrases for. `'Account-wide issue search'` names the composite
 * read that spans several provider searches rather than one surface.
 *
 * Deliberately not exported: every caller passes a literal, and publishing it would invite a consumer to switch
 * on a set that exists only to word a message.
 */
type TruncatedReadKind =
	| 'Pull request'
	| 'Issue'
	| 'Repository'
	| 'Organization'
	| 'Project'
	| 'Account-wide issue search'
	| 'Issue search'
	| 'Pull request search';

/** {@link incompleteReadWarning} for a paged or drained read, phrased per surface. */
export function truncationWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	readKind: TruncatedReadKind,
	/**
	 * Deliberately REQUIRED and not defaulted: a default would make one of these the silent fallback at any
	 * call site that forgot it, and both of the claims it carries — "the request succeeded" and "more can be
	 * fetched" — are ones this warning must never make by accident.
	 */
	cause: IncompleteReadCause,
): ProviderWarning {
	return incompleteReadWarning(id, domain, connectionId, truncationMessage(id, readKind, cause), cause);
}

/**
 * The part of a drain that paging could not reach, when that drain ALSO stopped at its page budget with a usable
 * cursor — one facet of a composite read reaching the provider's ceiling while a sibling can still page. Reported
 * beside the `page-budget` {@link truncationWarning}, never in place of it: raising the budget returns more of the
 * rest, and nothing returns this part, so each warning speaks only for its own.
 *
 * The message names no mechanism. The fact behind it is `paging.truncated`, which a provider cap sets but so does
 * `hasMore` with no usable cursor (GitHub's `structuralIncompleteness`) and any per-repository truncation on the
 * repo-scoped path, so "capped by the provider" would name a cause we cannot confirm.
 */
export function cappedBesideBudgetWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	readKind: TruncatedReadKind,
): ProviderWarning {
	return incompleteReadWarning(
		id,
		domain,
		connectionId,
		`${readKind} read for '${id}' could not reach part of its results by paging; raising the page budget will not return those.`,
		'exhausted',
	);
}

function truncationMessage(id: IntegrationIds, readKind: TruncatedReadKind, cause: IncompleteReadCause): string {
	switch (cause) {
		case 'interrupted':
			// Deliberately does not name a mechanism. This fires both when a page was lost mid-drain and when a
			// drain that latched an earlier scope failure later stopped for its own reasons; "was interrupted"
			// would be false in the second. What is true in both is that something failed and results are gone.
			return `${readKind} read for '${id}' did not complete; some results are missing and the read reported a failure.`;
		case 'page-budget':
			return `${readKind} read for '${id}' stopped at its page budget; more results can be read by raising it.`;
		case 'exhausted':
			return `${readKind} read for '${id}' was truncated and cannot be continued; results may be incomplete.`;
		case 'scope-too-large':
			// Says what is true — the scope is larger than a read of it — rather than blaming the provider for a
			// ceiling that is ours, and names the remedy that exists, since no retry or budget has one.
			return `${readKind} read for '${id}' covers more than one read can return; narrow the scope to read the rest.`;
	}
	// No `default`: `IncompleteReadCause` is declared in this file, so `noImplicitReturns` already fails the
	// build here if a cause is added without its own wording. (`collectionOmissionMessage`'s `satisfies never`
	// is not the same case — that union is the SDK's, and can widen under a dependency bump.)
}

/**
 * The one sentence every "you asked for a narrowing this provider can't express" refusal uses.
 *
 * Shared because the three callers below differ only in a noun: the wording is consumer-visible, and three
 * hand-written copies drift three ways — including the `(supported: …)` clause, which exists to avoid emitting an
 * empty parenthetical and has to be the same guard in all of them.
 */
function unsupportedNarrowingMessage(id: IntegrationIds, noun: string, requested: string, supported: string): string {
	return `The requested ${noun} (${requested}) are not supported by '${id}'${supported.length > 0 ? ` (supported: ${supported})` : ''}; skipped to avoid returning a wider result than requested.`;
}

/** Warning for an account-wide issue read whose requested filters the provider can't express server-side. */
export function unsupportedAccountWideIssueFiltersWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	filters: IssueFilter[],
): ProviderWarning {
	const supported = providersMetadata[id]?.supportedAccountWideIssueFilters ?? [];
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		unsupportedNarrowingMessage(id, 'account-wide issue filters', filters.join(', '), supported.join(', ')),
	);
}

/** Warning for an account-wide PR read whose requested relationship union cannot be expressed exactly. */
export function unsupportedAccountWidePullRequestFiltersWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	filters: PullRequestFilter[],
): ProviderWarning {
	const supported = providersMetadata[id]?.supportedAccountWidePullRequestFilters ?? [];
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		unsupportedNarrowingMessage(id, 'account-wide pull request filters', filters.join(', '), supported.join(', ')),
	);
}

/** Warning for a repo-scoped PR read whose requested filters the provider supports none of. */
export function unsupportedFiltersWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
): ProviderWarning {
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		`The requested pull request filters are not supported by '${id}'; skipped to avoid returning unfiltered results.`,
	);
}

/**
 * The one sentence every `unusable-scope` refusal uses — the five surfaces that validate a search scope (both
 * searches, both count probes, and issue broadening) differ only in the noun and in whether they name a count
 * key, so the reason a scope is unusable is written once. `prefix` is what the count probes put in front of it
 * to name their key.
 *
 * NAMES the offending values, because which failure mode applied is not deducible from the value: a quote makes
 * `git"kraken` a request for the real and different org `gitkraken`, a space makes `my org` a search of `my`
 * filtered by the text `org`, and a value of only quotes or whitespace leaves no scope at all. The caller is the
 * only layer that knows which scope it meant.
 *
 * Says how to fix it rather than what was stripped: a consumer cannot mirror this rule (unlike free-text
 * sanitizing, whose rules are published for exactly that), so "pass the scope as the provider names it" is the
 * actionable half.
 */
export function unusableSearchScopeMessage(noun: string, scopes: readonly string[], prefix?: string): string {
	return `${prefix != null ? `${prefix}: ` : ''}The requested ${noun} (${scopes.map(s => JSON.stringify(s)).join(', ')}) cannot be used as given: a scope name cannot contain quotes, or an inner space or control character, which a query would drop or read as a second qualifier — searching a different scope, or none. Pass the scope exactly as the provider names it.`;
}

/** Warning for a filtered pull-request search the provider cannot run as requested. */
export function unsupportedPullRequestSearchCriteriaWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	rejection: PullRequestSearchCriteriaRejection,
): ProviderWarning {
	let message: string;
	switch (rejection.reason) {
		case 'unsupported-search':
			message = `Filtered pull request search is not supported by '${id}'; use \`listPullRequestsPage\` for its own pull request reads.`;
			break;
		case 'unsupported-criteria': {
			const supported = providersMetadata[id]?.supportedPullRequestSearch;
			message = unsupportedNarrowingMessage(
				id,
				'pull request search criteria',
				rejection.criteria.join(', '),
				supported != null ? describePullRequestSearchCapabilities(supported) : '',
			);
			break;
		}
	}

	return unsupportedWarning(id, domain, connectionId, message);
}

function describePullRequestSearchCapabilities(capabilities: PullRequestSearchCapabilities): string {
	return [
		...(capabilities.relationships.length ? [`relationships:${capabilities.relationships.join('|')}`] : []),
		...(capabilities.states.length ? [`states:${capabilities.states.join('|')}`] : []),
		...(capabilities.text ? ['text'] : []),
		...(capabilities.updatedAfter ? ['updatedAfter'] : []),
		...(capabilities.createdAfter ? ['createdAfter'] : []),
		...(capabilities.includeArchived ? ['includeArchived'] : []),
		...(capabilities.draft ? ['draft'] : []),
		...(capabilities.repositoryScope ? ['repository scope'] : []),
		...(capabilities.organizationScope ? ['organization scope'] : []),
		...(capabilities.sorts.length ? [`sorts:${capabilities.sorts.join('|')}`] : []),
		...(capabilities.changedSince ? ['changedSince'] : []),
	].join(', ');
}

/**
 * Warning for a filtered issue search whose criteria the provider can't serve — either it has no such search at
 * all, or it can't express what was asked for, or the set contradicts itself.
 *
 * One builder for all three because they are one decision from the caller's side ("this search can't be run as
 * asked") and the remedy differs only in what the message says. The rejection shape carries which case it is, so
 * the wording can't drift from the check that produced it (see {@link resolveIssueSearchCriteria}). The kind
 * follows the reason: the first two are `'unsupported'` capabilities; a contradictory set is caller input and
 * stays `'other'`.
 */
export function unsupportedIssueSearchCriteriaWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	rejection: IssueSearchCriteriaRejection,
): ProviderWarning {
	let message: string;
	switch (rejection.reason) {
		case 'unsupported-search':
			message = `Filtered issue search is not supported by '${id}'; use \`listIssuesPage\` for its own issue reads.`;
			break;
		case 'unsupported-criteria': {
			const supported = providersMetadata[id]?.supportedIssueSearch;
			message = unsupportedNarrowingMessage(
				id,
				'issue search criteria',
				rejection.criteria.join(', '),
				supported != null ? describeIssueSearchCapabilities(supported) : '',
			);
			break;
		}
		case 'contradictory-relationships':
			// Caller input the caller fixes in the request itself, so `'other'` rather than `'unsupported'`.
			return otherWarning(
				id,
				domain,
				connectionId,
				`The relationships \`any-assignee\` and \`unassigned\` are contradictory — they partition the scope between them, so no issue satisfies both; pass only one.`,
			);
	}
	// No `default`: the union is declared alongside the validator, so `noImplicitReturns` fails the build here if
	// a rejection reason is added without its own wording.

	return unsupportedWarning(id, domain, connectionId, message);
}

/** The criteria a provider CAN express, for the "supported: …" half of a refusal message. */
function describeIssueSearchCapabilities(capabilities: IssueSearchCapabilities): string {
	const flags: [name: string, supported: boolean][] = [
		['text', capabilities.text],
		['labels', capabilities.labels],
		['milestone', capabilities.milestone],
		['updatedAfter', capabilities.updatedAfter],
		['createdAfter', capabilities.createdAfter],
		['withoutLinkedPullRequest', capabilities.withoutLinkedPullRequest],
		['state', capabilities.states],
	];
	return [
		...capabilities.relationships.map(r => `relationships:${r}`),
		...flags.filter(([, supported]) => supported).map(([name]) => name),
		...capabilities.sorts.map(s => `sort:${s}`),
	].join(', ');
}

/**
 * Warning for an issue read asked to order by a key its provider can't express server-side.
 *
 * Separate from {@link unsupportedIssueSearchCriteriaWarning} because it serves the reads that take `sort` as an
 * OPTION rather than as a criterion — repo-scoped, account-wide, and issue-tracker — where there is no criteria
 * set to fold it into. The filtered search keeps reporting it as one more `unsupported-criteria` entry, so a
 * caller there still gets a single refusal listing everything at once.
 *
 * Takes the rejection the check produced rather than a re-read supported list: which of the two tables applies is
 * the caller's own branch (`repos` present or not), so reading it back here — or threading it by hand — would be
 * free to disagree with the check that refused.
 */
export function unsupportedIssueSortWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	rejection: UnsupportedIssueSortRejection,
): ProviderWarning {
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		unsupportedNarrowingMessage(id, 'issue sort', rejection.requested, (rejection.supported ?? []).join(', ')),
	);
}

/**
 * Warning for a merged issue read asked to order by a key that no normalized issue carries.
 *
 * The distinction this exists to make is not about the provider: the provider orders by `priority` perfectly well
 * within ONE project. It is about the read, which fans out over several and merges the results here, where the
 * only fields available are the ones {@link IssueShape} models. Serving the concatenated per-scope runs would look
 * ordered without being so, which is why this refuses instead — and why the message says WHY, since the same key
 * against the same provider succeeds on a single-scope read.
 *
 * What a read fans out OVER differs by read, hence the `scope`: repositories, projects, or — where one query is
 * issued per requested relationship and the runs are unioned within a single project (Jira) — the filters
 * themselves. Naming the wrong one would tell a caller to narrow something that isn't what merged.
 */
export function unmergeableIssueSortWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	unmergeable: UnmergeableIssueSort,
	scope: 'repositories' | 'projects' | 'filters',
): ProviderWarning {
	// Both forms are spelled out rather than depluralized at runtime: the message needs each, and
	// `'repositories'.replace(/s$/, '')` is `'repositorie'`.
	const nouns = {
		repositories: { many: 'repositories', one: 'repository' },
		projects: { many: 'projects', one: 'project' },
		filters: { many: 'issue relationships', one: 'relationship' },
	}[scope];
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		`Cannot order by '${unmergeable.requested}' across several ${nouns.many}: this read merges their results, and a normalized issue carries no such field to merge on. Read one ${nouns.one} at a time, or order by a date, title, comment or reaction count.`,
	);
}

/**
 * The omission for a filtered issue search that hit the provider's RESULT CEILING: more issues matched than the
 * provider will ever serve for one query, however it is paged.
 *
 * Distinct from {@link truncationWarning} because this is the one incompleteness this read can quantify —
 * `totalCount` is how many matched, `limit` how many are reachable — which is what lets a consumer say "19.240
 * matched, showing the 1.000 most recently updated" instead of a bare "results may be incomplete". `recovery:
 * 'none'` because the items past the ceiling are UNREACHABLE, not merely unfetched: no budget, no retry, and no
 * cursor would return them. Narrowing the criteria is the only way through, which is a decision for the caller.
 *
 * The message names the ORDER, and has to now that ordering is an option: the reachable window is the top `limit`
 * under that key, so "the 1.000 most recent" is a true sentence only while the key is the default one. The same
 * value goes on the omission, so a consumer wording its own sentence doesn't have to remember what it asked for.
 *
 * Returns `undefined` when the provider declares no ceiling, so the caller falls back to the generic wording
 * rather than reporting a limit it invented.
 */
export function issueSearchCapResultWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	totalCount: number | undefined,
	sort: IssueSorting,
	/** The provider proved the ceiling was reached without reporting how many matched; see `limitReached`. */
	limitReached?: boolean,
): ProviderWarning | undefined {
	return searchCapResultWarning(
		id,
		domain,
		connectionId,
		'Issue search',
		providersMetadata[id]?.issueSearchResultLimit,
		totalCount,
		sort,
		limitReached,
	);
}

/**
 * The shared body of the two ceiling warnings. Only a ceiling that was actually reached warns: either a reported
 * total above it, or a provider that proved the ceiling was reached but can't count past it — in which case the
 * omission carries the limit and the order but no `totalCount`, since any figure would be invented.
 */
function searchCapResultWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	readKind: 'Issue search' | 'Pull request search',
	limit: number | undefined,
	totalCount: number | undefined,
	sort: IssueSorting | PullRequestSorting,
	limitReached: boolean | undefined,
): ProviderWarning | undefined {
	if (limit == null) return undefined;

	// Below the ceiling this warning would be a false claim; the caller's truncation had another cause.
	const counted = totalCount != null && totalCount > limit;
	if (!counted && limitReached !== true) return undefined;

	const [field, direction] = sort.split(':');
	const matched = counted ? `matched ${totalCount} results` : `matched more than ${limit} results`;
	return {
		...otherWarning(
			id,
			domain,
			connectionId,
			`${readKind} ${matched}, but '${id}' serves at most ${limit}, ordered by ${field} ${direction}ending; narrow the search to read the rest.`,
		),
		omission: {
			kind: 'provider-limit',
			// The items past the ceiling can't be fetched by anything, so never offer a "load more".
			recovery: 'none',
			limit: limit,
			...(counted ? { totalCount: totalCount } : {}),
			sort: sort,
		},
	};
}

/** Quantified omission for a pull-request search that exceeded the provider's reachable result window. */
export function pullRequestSearchCapResultWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
	totalCount: number | undefined,
	sort: PullRequestSorting,
	/** See {@link issueSearchCapResultWarning}. */
	limitReached?: boolean,
): ProviderWarning | undefined {
	// Named order for the same reason as the issue twin: the reachable window is the first `limit` under THIS sort.
	return searchCapResultWarning(
		id,
		domain,
		connectionId,
		'Pull request search',
		providersMetadata[id]?.pullRequestSearchResultLimit,
		totalCount,
		sort,
		limitReached,
	);
}

/** Warning for a git host that doesn't expose issues on this surface (e.g. Bitbucket, deprecated in favor of Jira). */
export function issuesUnsupportedWarning(
	id: IntegrationIds,
	domain: string | undefined,
	connectionId: string | undefined,
): ProviderWarning {
	return unsupportedWarning(
		id,
		domain,
		connectionId,
		`Issues are not supported by '${id}'; use a dedicated issue integration (e.g. Jira) instead.`,
	);
}
