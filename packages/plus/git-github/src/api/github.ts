import { captureReadNodes, copyReadProvenance, createReadCapture } from '@gitkraken/provider-apis/read-provenance';
import { graphql, GraphqlResponseError } from '@octokit/graphql';
import { request } from '@octokit/request';
import { RequestError } from '@octokit/request-error';
import type { Endpoints, RequestParameters } from '@octokit/types';
import * as l10n from '@vscode/l10n';
import {
	AuthenticationError,
	AuthenticationErrorReason,
	reportRequestFailure,
	RequestClientError,
	RequestNotFoundError,
	RequestRateLimitError,
} from '@gitlens/git/errors.js';
import type { Account, UnidentifiedAuthor } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type {
	Issue,
	IssueProjection,
	IssueSearchCriteria,
	IssueShape,
	IssueSorting,
} from '@gitlens/git/models/issue.js';
import { defaultIssueSort } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type {
	PullRequest,
	PullRequestCheckLog,
	PullRequestMergeQueueActionFailureReason,
	PullRequestMergeQueueActionResult,
	PullRequestMergeQueueEntry,
	PullRequestSearchCriteria,
	PullRequestShape,
	PullRequestState,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import { PullRequestMergeMethod } from '@gitlens/git/models/pullRequest.js';
import type { PullRequestActivityPage } from '@gitlens/git/models/pullRequestActivity.js';
import type { Provider } from '@gitlens/git/models/remoteProvider.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import type { GitRevisionRange } from '@gitlens/git/models/revision.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import type { RepositoryVisibility } from '@gitlens/git/providers/types.js';
import { getGitHubNoReplyAddressParts } from '@gitlens/git/remotes/github.js';
import { effectiveIssueSort, getIssueComparator } from '@gitlens/git/utils/issue.utils.js';
import { effectivePullRequestSearchSort, getPullRequestComparator } from '@gitlens/git/utils/pullRequest.utils.js';
import {
	createRevisionRange,
	getRevisionRangeParts,
	isRevisionRange,
	isSha,
	isUncommitted,
} from '@gitlens/git/utils/revision.utils.js';
import { chunk } from '@gitlens/utils/array.js';
import { base64 } from '@gitlens/utils/base64.js';
import { CancellationError, isCancellationError } from '@gitlens/utils/cancellation.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import { uniqueBy } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import { maybeStopWatch } from '@gitlens/utils/stopwatch.js';
import { parseUri } from '@gitlens/utils/uri.js';
import type { Version } from '@gitlens/utils/version.js';
import { fromString, satisfies } from '@gitlens/utils/version.js';
import type {
	GitHubBlame,
	GitHubBlameRange,
	GitHubBranch,
	GitHubCheckContextsRead,
	GitHubCheckRunRef,
	GitHubCommit,
	GitHubCommitRef,
	GitHubContributor,
	GitHubIssue,
	GitHubIssueEtagInclude,
	GitHubIssueEtagNode,
	GitHubIssueOrPullRequest,
	GitHubMergeQueueEntry,
	GitHubPagedResult,
	GitHubPageInfo,
	GitHubPullRequest,
	GitHubPullRequestEtagInclude,
	GitHubPullRequestEtagNode,
	GitHubPullRequestLite,
	GitHubPullRequestState,
	GitHubSshSigningKey,
	GitHubTag,
} from '../models.js';
import {
	fromGitHubIssue,
	fromGitHubIssueOrPullRequestState,
	fromGitHubMergeQueueEntry,
	fromGitHubPullRequest,
	fromGitHubPullRequestLite,
} from '../models.js';
import type { AliasedGraphql, GraphqlAliasError } from './aliasedQuery.js';
import { getAliasErrorVerdict } from './aliasedQuery.js';
import { toCancellationError } from './cancellation.js';
import type { GitHubActionsJob } from './checkRunLogs.js';
import { readGitHubCheckRunLogs } from './checkRunLogs.js';
import type { CheckContextsFragment } from './checkRuns.js';
import {
	etagCheckContextsFragment,
	gqlPullRequestCheckRunsFragment,
	isCheckContextsError,
	readCheckContexts,
} from './checkRuns.js';
import type { GitHubApiConfig } from './config.js';
import { githubSearchResultLimit } from './config.js';
import { readEnterpriseDraftSchema } from './enterprisePullRequestDraftSchema.js';
import type { EnterprisePullRequestWriteOptions } from './enterprisePullRequestMergePolicy.js';
import type { ReadIssueClone } from './issueClone.js';
import {
	gitHubIssueSearchRelationships,
	toGitHubIssueSearchQualifiers,
	toGitHubIssueSearchScopeQualifiers,
	toGitHubIssueSearchSlideQualifier,
	toGitHubIssueSortQualifier,
} from './issueSearchQuery.js';
import type { GitHubIssueTemplatesResult } from './issueTemplates.js';
import { readGitHubIssueTemplates } from './issueTemplates.js';
import type {
	GitHubIssueAddress,
	GitHubIssueAssigneeTarget,
	GitHubIssueFieldTarget,
	GitHubIssueLabelTarget,
	GitHubIssueMilestoneTarget,
	GitHubIssueMutation,
	GitHubIssueProjectTarget,
	GitHubIssueTypeTarget,
	GitHubRepositoryLabels,
	IssueWriteResult,
} from './issueWrites.js';
import {
	mutateGitHubIssue,
	readGitHubIssueAssignees,
	readGitHubIssueFieldTarget,
	readGitHubIssueLabels,
	readGitHubIssueMilestone,
	readGitHubIssueProjectTarget,
	readGitHubIssueType,
	readGitHubRepositoryLabels,
} from './issueWrites.js';
import type { GitHubPullRequestActivityTarget } from './pullRequestActivity.js';
import { readGitHubPullRequestActivity } from './pullRequestActivity.js';
import type { PullRequestMetadataApi, PullRequestMetadataChange } from './pullRequestMetadata.js';
import { changePullRequestMetadata, readPullRequestMetadata } from './pullRequestMetadata.js';
import type { GitHubPullRequestProjectTarget } from './pullRequestProjects.js';
import { readGitHubPullRequestProjectTarget } from './pullRequestProjects.js';
import type {
	GitHubPullRequestReviewRequestOptionsQuery,
	GitHubPullRequestReviewRequestWrite,
	PullRequestReviewRequestOptionsResult,
	PullRequestReviewRequestsResult,
	PullRequestReviewRequestWriteResult,
	ReviewRequestTransport,
} from './pullRequestReviewRequests.js';
import {
	getGitHubPullRequestReviewRequests,
	listGitHubPullRequestReviewRequestOptions,
	writeGitHubPullRequestReviewRequests,
} from './pullRequestReviewRequests.js';
import type {
	GitHubPullRequestDiff,
	GitHubPullRequestReviewWrite,
	PullRequestDiffResult,
	PullRequestReviewsResult,
	PullRequestReviewWriteResult,
} from './pullRequestReviews.js';
import {
	getGitHubPullRequestDiff,
	getGitHubPullRequestReviews,
	writeGitHubPullRequestReview,
} from './pullRequestReviews.js';
import { toGitHubPullRequestOpenCountQualifiers, toGitHubPullRequestSearchFacets } from './pullRequestSearchQuery.js';
import type {
	GitHubPullRequestCreateTarget,
	GitHubPullRequestWrite,
	GitHubPullRequestWriteTarget,
	GitHubPullRequestWriteTargetQuery,
	PullRequestCreateCapabilityResult,
	PullRequestWriteResult,
	PullRequestWriteTargetResult,
} from './pullRequestWrites.js';
import {
	getGitHubPullRequestCreateCapability,
	resolveGitHubPullRequestWriteTarget,
	writeGitHubPullRequest,
} from './pullRequestWrites.js';
import type { GitHubTokenInfo } from './token.js';

const emptyPagedResult: PagedResult<any> = Object.freeze({ values: [] });
type DequeuePullRequestResponse = {
	dequeuePullRequest: { mergeQueueEntry: { id: string } | null } | null;
};
const dequeuePullRequestMutation = `mutation dequeuePullRequest($id: ID!) {
	dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { id } }
}`;
type EnqueuePullRequestResponse = {
	enqueuePullRequest: { mergeQueueEntry: GitHubMergeQueueEntry | null } | null;
};
/**
 * What an issue-search cursor records when the caller asked for no ordering at all.
 *
 * A sentinel rather than an omitted field, because omitted already means something else and more important: a
 * cursor persisted before ordering existed. Distinguishing the two is what lets an old cursor keep resuming while
 * a genuine change from unordered to ordered is still refused. Not an `IssueSorting`, so it can never collide
 * with one.
 */
const unsortedCursorSort = 'unsorted' as const;
const emptyBlameResult: GitHubBlame = Object.freeze({ ranges: [] });

// Transient gateway/network failures (e.g. an upstream `502 Bad Gateway`) are worth a few quick
// retries before surfacing to the caller. octokit provides no built-in retry for the standalone
// `request`/`graphql` functions we use (its retry/throttle plugins only attach to the `Octokit`
// class), so we retry here — but only for idempotent reads (REST GET/HEAD, GraphQL queries),
// never for mutations.
const maxRequestRetries = 2;
const requestRetryBaseDelay = 300; // ms
const requestRetryMaxDelay = 2000; // ms

/** How many email->login user searches to alias into a single GraphQL request (keeps query cost within limits). */
const accountResolveBatchSize = 25;

// The account-wide "my pull requests" search (`searchMyPullRequestsPage`) selects the full PR
// fragment (reviews, requests, refs, commits, etc.), which makes GitHub reject broad 100-node
// searches with `Resource limits for this query exceeded` on large repositories. Thirty keeps
// its page within that GraphQL cost budget; the 100-node maximum the connection accepts is for
// the lite shape, whose per-node cost is a fraction of it. The filtered search is bounded by
// time rather than cost, per document; see `fullPullRequestSearchPageBudget`.
const defaultPullRequestSearchPageSize = 30;
const maxPullRequestSearchPageSize = 100;
// How many pull requests one page of the filtered search (`searchPullRequestsPage`) may select, across ALL of its
// relationship × state facets, since they travel in one document. What bounds that page is time, not GraphQL cost:
// GitHub gives up on a request after ~11s and answers 502/504 with an HTML gateway page, and the time grows with the
// nodes a document selects (and swings by ~2s from run to run). Measured against `org:microsoft is:pr is:open` on
// 2026-11-10: 20 full nodes took 5.0–7.2s, 25 up to 8.8s, 30 up to 10.5s with failures, 40 and 50 failed in most
// runs, and two facets of 30 failed every time; 100 lite nodes took 3.7–4.2s and three facets of 100 lite 7.3–8.5s.
const fullPullRequestSearchPageBudget = 20;
const summaryPullRequestSearchPageBudget = maxPullRequestSearchPageSize;
// Pages `searchMyPullRequests` drains for a caller that wants a whole list rather than a page.
// Four reduced pages cover more than the single 100-node page this read served before it paged,
// so the smaller page costs coverage nowhere; it bounds an unbounded drain on a read whose
// consumers (Launchpad, the Graph pull-request panel) block on it.
const maxMyPullRequestSearchPages = 4;

function isRetryableTransientError(ex: unknown): ex is RequestError {
	// An aborted request is rethrown as the original `AbortError` (not a `RequestError`), so it is
	// excluded here. octokit maps a fetch/network failure to a `RequestError` with status 500 and
	// no response — those, along with real gateway statuses, are transient and safe to retry.
	if (!(ex instanceof RequestError)) return false;

	switch (ex.status) {
		case 502: // Bad Gateway
		case 503: // Service Unavailable
		case 504: // Gateway Timeout
			return true;
		case 500: // Internal Server Error — only the network-failure variant (no response)
			return ex.response == null;
		default:
			return false;
	}
}

/** A gateway that gave up waiting for GitHub to build the response, which an identical request mostly repeats. */
function isGatewayTimeoutError(ex: unknown): ex is RequestError {
	return ex instanceof RequestError && (ex.status === 502 || ex.status === 504);
}

/**
 * When a rate-limited request may be retried, as a UTC epoch in seconds, or `undefined` when the response says
 * nothing useful. Header precedence follows GitHub's own guidance
 * (docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api): `retry-after` wins when present —
 * it is the only one a secondary limit reliably sets — and `x-ratelimit-reset` covers the primary limit.
 */
function rateLimitResetAt(ex: RequestError): number | undefined {
	const headers = ex.response?.headers;
	if (headers == null) return undefined;

	// `retry-after` is a delay in seconds, not an epoch, so it has to be added to now to compare with `resetAt`.
	const retryAfter = toPositiveInt(headers['retry-after']);
	if (retryAfter != null) return Math.floor(Date.now() / 1000) + retryAfter;

	return toPositiveInt(headers['x-ratelimit-reset']);
}

function toPositiveInt(value: string | number | undefined): number | undefined {
	if (value == null) return undefined;

	const parsed = typeof value === 'number' ? value : parseInt(value, 10);
	// Rejects NaN and a nonsensical negative/zero, either of which would present as an already-elapsed reset.
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getRequestRetryDelay(attempt: number): number {
	// Exponential backoff with equal jitter, capped — spreads retries so a brief upstream blip
	// isn't hammered by every in-flight request landing on the same schedule.
	const backoff = Math.min(requestRetryMaxDelay, requestRetryBaseDelay * 2 ** (attempt - 1));
	return Math.round(backoff / 2 + Math.random() * (backoff / 2));
}

/** One aliased `search` field in a multi-search issue request; see {@link GitHubApi.searchIssuesByAlias}. */
interface AliasedIssueSearch {
	/** GraphQL alias, also the key this search's cursor is stored under. Must not be `page` or `truncated`. */
	alias: string;
	/** The fully-composed GitHub search query, qualifiers included. */
	query: string;
}

/**
 * The sort value of the last item on a page, which is the boundary a ceiling slide continues from.
 *
 * Reads the DATE off the issue rather than taking a caller-supplied position, so the boundary can only ever be a
 * point this walk actually reached. Returns `undefined` for an empty page or a key carrying no date, which is the
 * signal to report the ceiling instead of sliding.
 */
function lastSortBoundary(issues: readonly IssueShape[], sort: IssueSorting): Date | undefined {
	const last = issues.at(-1);
	if (last == null) return undefined;

	const value = sort.startsWith('created:')
		? last.createdDate
		: sort.startsWith('updated:')
			? last.updatedDate
			: undefined;
	return value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined;
}

/**
 * The per-alias ceiling-slide state, read defensively off a composite cursor.
 *
 * Keys are `<field>:<alias>`. The colon is what makes them collision-proof: a GraphQL alias is a name (a letter
 * or underscore followed by letters, digits or underscores) and so can never contain one, which is why these need
 * no entry in the reserved-alias check and that list does not have to grow with every field added here.
 *
 * Everything is validated to the shape this module emits, because a cursor is caller-supplied data on a round
 * trip: an unrecognized value restarts the walk instead of reaching the query, which is the difference between a
 * repeated page and an attacker-chosen qualifier re-scoping someone's search.
 */
function cursorString(cursor: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = cursor?.[key];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function cursorNumber(cursor: Record<string, unknown> | undefined, key: string): number | undefined {
	const value = cursor?.[key];
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The urls a prior page already served at this alias's inclusive slide boundary. */
function slideSeenFor(cursor: Record<string, unknown> | undefined, alias: string): Set<string> | undefined {
	const value = cursorString(cursor, `slideSeen:${alias}`);
	return value != null ? new Set(value.split(' ')) : undefined;
}

/** One page of a multi-search issue request, with its composite cursor across every alias. */
export interface AliasedIssueSearchResult {
	values: IssueShape[];
	/** Opaque composite cursor; absent when every alias is exhausted. */
	cursor?: string;
	hasMore: boolean;
	page: number;
	/** True when the read cannot return everything — GitHub's search ceiling, or an unusable continuation. */
	truncated: boolean;
	/**
	 * The largest `issueCount` any single alias reported, which is what {@link githubSearchResultLimit} applies
	 * to (the ceiling is per search, not per request). Absent when no request was made — every alias was already
	 * exhausted — so `undefined` means "not reported", never zero matches.
	 */
	totalCount?: number;
}

/** One page of the filtered pull-request search. */
export interface PullRequestSearchResult {
	values: PullRequestShape[];
	/** Opaque cursor carrying each active facet continuation plus the positional page. */
	cursor?: string;
	hasMore: boolean;
	page: number;
	/** True at GitHub's search ceiling or when GitHub advertises a page without a usable cursor. */
	truncated: boolean;
	/**
	 * The largest pre-ceiling `issueCount` any relationship × state facet reported, which is what
	 * {@link githubSearchResultLimit} applies to. Never the number of rows reachable after that ceiling.
	 */
	totalCount?: number;
	/** With `criteria.changedSince`, the open pull requests the scope holds, ignoring `changedSince`; absent if unread. */
	openCount?: number;
}

// Matches a GraphQL document whose operation is definitely a read query — the `query` keyword as
// the first significant token, after any leading whitespace or `#` comment lines. We retry only
// when this matches; a mutation (even one prefixed by a comment), a subscription, or anything we
// can't classify is left non-retryable so a transient failure can never re-run a mutation.
const graphqlReadQueryRegex = /^(?:\s|#[^\n]*\n?)*query\b/;

const gqlIssueOrPullRequestFragment = `
closed
closedAt
createdAt
id
number
state
title
updatedAt
url
`;
/**
 * Stacked-pull-request selections, appended to a pull request's selection set rather than baked into
 * the fragments below: GitHub Enterprise Server schemas lag github.com, and selecting `stack` there
 * fails the entire query with "Field 'stack' doesn't exist on type 'PullRequest'" — which would take
 * every PR feature down with it, not just stacks. Always add these via `gqlPullRequestStackFragmentFor`.
 */
const gqlPullRequestStackFragment = `
stack {
	id
	number
	size
	baseRefName
}
stackEntry {
	position
}
`;

function gqlPullRequestStackFragmentFor(options?: { baseUrl?: string }): string {
	return isGitHubDotCom(options) ? gqlPullRequestStackFragment : '';
}

const gqlPullRequestStackMergedLayersFragment = `
stack {
	entries(first: 100) {
		nodes {
			pullRequest {
				merged
			}
		}
	}
}
`;

function gqlPullRequestStackMergedLayersFragmentFor(
	options: { baseUrl?: string } | undefined,
	config: Pick<GitHubApiConfig, 'getPullRequestReadOptions'>,
): string {
	return isGitHubDotCom(options) && config.getPullRequestReadOptions?.()?.stackMergedLayers === true
		? gqlPullRequestStackMergedLayersFragment
		: '';
}

/** A `MergeQueueEntry`'s selection, shared by the per-pull-request fragment and the per-branch queue read so both
 *  answer the one `GitHubMergeQueueEntry` shape `fromGitHubMergeQueueEntry` maps. */
const gqlMergeQueueEntryFields = `
state
enqueuedAt
estimatedTimeToMerge
mergeQueue {
	url
}
position
`;

/**
 * The pull request's latest merge-queue event, which `fromGitHubMergeQueueRemoval` reads for a removal that hasn't
 * been followed by a rejoin. Shared by the full read and the etag's cheap check so both derive the same removal.
 * Aliased so it can never collide with another `timelineItems` selection. One extra connection per pull request:
 * against GitHub's rate-limit formula (a request per connection per parent node, summed, divided by 100) that adds
 * a point per 100 pull requests a document reads — see the `mergeQueue` cost note in core's integrations docs. That
 * cost is why the selection it belongs to is made only for a read that asks for it or a host that opts in
 * (`getPullRequestReadOptions`).
 */
const gqlPullRequestMergeQueueEventsFragment = `
mergeQueueEvents: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT]) {
	nodes {
		__typename
		... on RemovedFromMergeQueueEvent {
			createdAt
			reason
		}
	}
}
`;

/**
 * Merge-queue selection, appended alongside the stack one and for the same reason: GitHub Enterprise Server's schema
 * isn't verified to have `mergeQueueEntry`, and an unknown field fails the whole query rather than the field. It is
 * also selected only when the read asks for it (`mergeQueue`) or, when it doesn't say, the host opts in with
 * `GitHubApiConfig.getPullRequestReadOptions`, as it costs a rate-limit request per pull request read. Always add it
 * via `gqlPullRequestMergeQueueFragmentFor`, at every site that adds the stack selection.
 */
const gqlPullRequestMergeQueueFragment = `
mergeQueueEntry {
	${gqlMergeQueueEntryFields}
}
isMergeQueueEnabled
${gqlPullRequestMergeQueueEventsFragment}
`;

function gqlPullRequestMergeQueueFragmentFor(
	options: { baseUrl?: string; mergeQueue?: boolean } | undefined,
	config: Pick<GitHubApiConfig, 'getPullRequestReadOptions'>,
): string {
	return readsMergeQueue(options, config) ? gqlPullRequestMergeQueueFragment : '';
}

/**
 * Whether a pull request read selects merge-queue data: github.com only, and only when the read asks for it
 * (`options.mergeQueue`) or, when it doesn't say, the host opts in (`GitHubApiConfig.getPullRequestReadOptions`).
 */
function readsMergeQueue(
	options: { baseUrl?: string; mergeQueue?: boolean } | undefined,
	config: Pick<GitHubApiConfig, 'getPullRequestReadOptions'>,
): boolean {
	return (
		isGitHubDotCom(options) && (options?.mergeQueue ?? config.getPullRequestReadOptions?.()?.mergeQueue) === true
	);
}

/** One layer of a stack, as returned by the stacks REST API. Ordered bottom to top. */
export interface GitHubStackLayer {
	number: number;
	state: string;
	draft?: boolean;
	merged_at?: string | null;
	head: { ref: string; sha: string };
}

export interface GitHubStackResource {
	/** Numeric on the wire — verified against a live stack, where it came back as `1347135`, unquoted.
	 *  The models carry stack ids as strings, so callers stringify at the boundary. */
	id: number;
	number: number;
	/** The stack's trunk — what the bottom member targets. */
	base: { ref: string; sha?: string };
	/** False once every member has merged; such a stack can no longer be extended. */
	open?: boolean;
	/** Members ordered bottom to top. */
	pull_requests: GitHubStackLayer[];
}

/** Result of the asynchronous merge used for stacked pull requests. */
interface GitHubAsyncMergeResult {
	status: 'pending' | 'merged' | 'enqueued' | 'failed';
	/** Everything but `status` is nested here — flattening it silently loses the poll ticket. */
	details?: {
		/** Always present; on `failed` it is the only explanation of why. */
		message?: string;
		/** Only while `pending` — the ticket to poll. */
		uuid?: string;
		/** Only once `merged`. */
		sha?: string;
		merge_method?: string;
		merge_action?: string;
		expected_head_sha?: string;
	};
}

/**
 * A 409 means a merge request is already in flight and carries its ticket, so it resumes rather than fails.
 *
 * The body has to be dug out of `original`: `requestCore` routes every 4xx through `handleRequestError`,
 * which re-wraps octokit's `RequestError` in a `RequestClientError` carrying only `message` and `original`.
 */
function getAsyncMergeUuidFromConflict(ex: unknown): string | undefined {
	const err = (RequestClientError.is(ex) ? ex.original : ex) as
		| { status?: number; response?: { data?: GitHubAsyncMergeResult } }
		| undefined;
	if (err?.status !== 409) return undefined;

	return err.response?.data?.details?.uuid;
}

const asyncMergePollIntervalMs = 2000;
/** A stack merges one layer at a time and GitHub only promises "a few minutes", so the ceiling is
 *  generous — giving up early would report a failure for a merge still in progress. */
const maxAsyncMergePolls = 300;

/**
 * Appended to the issue and pull request fragments rather than to {@link gqlIssueOrPullRequestFragment}, which also
 * feeds the autolink lookups that don't need it. Assigning or clearing a milestone moves the item's `updatedAt`, so the
 * etag fragments don't select it. Editing the milestone itself (its title, due date or state) moves no item's.
 */
const gqlMilestoneFragment = `
milestone {
	id
	title
	state
	dueOn
	url
}
`;

const gqlPullRequestLiteFragment = `
${gqlIssueOrPullRequestFragment}
${gqlMilestoneFragment}
author {
	login
	avatarUrl(size: $avatarSize)
	url
}
body
baseRefName
baseRefOid
headRefName
headRefOid
headRepository {
	isFork
	name
	owner {
		login
	}
	sshUrl
	url
}
isCrossRepository
isDraft
mergedAt
permalink
repository {
	isFork
	name
	owner {
		login
	}
	sshUrl
	url
	viewerPermission
}
`;
/**
 * One review's fields, shared by `latestReviews` and `viewerLatestReview`. The two selections must stay
 * identical: `fromGitHubPullRequest` merges the viewer's review into the capped `latestReviews` window and
 * dedups by `id`, so a field present in only one of them would produce rows that differ by where they came
 * from rather than by what they are.
 */
const gqlPullRequestReviewFragment = `
id
author {
	login
	avatarUrl(size: $avatarSize)
	url
}
state
commit {
	oid
}
`;
const gqlPullRequestFragment = `
${gqlPullRequestLiteFragment}
additions
assignees(first: 25) {
	nodes {
		login
		avatarUrl(size: $avatarSize)
		url
	}
}
changedFiles
checksUrl
deletions
labels(first: 50) {
	nodes {
		color
		name
	}
}
mergeable
mergedBy {
	login
}
reviewDecision
latestReviews(first: 25) {
	nodes {
		${gqlPullRequestReviewFragment}
	}
}
viewerLatestReview {
	${gqlPullRequestReviewFragment}
}
reviewRequests(first: 25) {
	nodes {
		asCodeOwner
		id
		requestedReviewer {
			... on User {
				login
				avatarUrl(size: $avatarSize)
				url
			}
		}
	}
}
commits(last: 1) {
	totalCount
	nodes {
		commit {
			statusCheckRollup {
				state
			}
		}
	}
}
totalCommentsCount
viewerCanUpdate
`;

const gqIssueFragment = `
${gqlIssueOrPullRequestFragment}
${gqlMilestoneFragment}
assignees(first: 100) {
	nodes {
		login
		url
		avatarUrl(size: $avatarSize)
	}
}
author {
	login
	avatarUrl
	url
}
comments {
	totalCount
}
labels(first: 50) {
	nodes {
		color
		name
	}
}
reactions(content: THUMBS_UP) {
	totalCount
}
repository {
	name
	owner {
		login
	}
	viewerPermission
	url
}
`;

/**
 * The change state a pull request's etag reads (see {@link GitHubPullRequestEtagNode}). Every selection is copied
 * from {@link gqlPullRequestFragment} — same arguments, same nesting — so the cheap read sees exactly the values
 * the full read maps; only a requested reviewer drops its avatar and URL, since its nullness is all the etag reads.
 * `merged` is not needed: `state` already reads `MERGED`. The merge-queue entry's state is added by
 * {@link gqlPullRequestEtagMergeQueueFragmentFor} exactly when the full read adds its entry: against github.com,
 * for a read that selects merge-queue data.
 */
const gqlPullRequestEtagFragment = `
id
number
state
isDraft
updatedAt
headRefOid
`;

/**
 * The slice of {@link gqlPullRequestMergeQueueFragment} a pull request's etag reads: whether it's queued, in which
 * state, and since when (so leaving and rejoining the queue between checks still reads as a change), and its latest
 * merge-queue event, so a pull request that joined and was removed between two checks (neither of which moves the
 * update time) still reads as a change. Not the estimate, which GitHub recomputes as the queue moves and would fail
 * every check of a queued pull request, nor the position, which moves as the entries ahead of it merge. It also
 * selects `isMergeQueueEnabled`, which only a change to the base branch's rules moves and so is never an etag input:
 * its presence on the node is what tells the etag the read selected merge-queue data (see
 * `PullRequestEtagFields.mergeQueueRead`).
 */
const gqlPullRequestEtagMergeQueueFragment = `
mergeQueueEntry {
	state
	enqueuedAt
}
isMergeQueueEnabled
${gqlPullRequestMergeQueueEventsFragment}
`;

function gqlPullRequestEtagMergeQueueFragmentFor(
	options: { baseUrl?: string; mergeQueue?: boolean } | undefined,
	config: Pick<GitHubApiConfig, 'getPullRequestReadOptions'>,
): string {
	return readsMergeQueue(options, config) ? gqlPullRequestEtagMergeQueueFragment : '';
}

/**
 * The selection each {@link GitHubPullRequestEtagInclude} adds to {@link gqlPullRequestEtagFragment}, copied from
 * {@link gqlPullRequestFragment} like it.
 */
const gqlPullRequestEtagIncludeFragments: Record<GitHubPullRequestEtagInclude, string> = {
	mergeable: `
mergeable
`,
	reviewDecision: `
reviewDecision
`,
	checks: `
commits(last: 1) {
	nodes {
		commit {
			statusCheckRollup {
				state
			}
		}
	}
}
`,
};

/** The change state an issue's etag reads (see {@link GitHubIssueEtagNode}). */
const gqlIssueEtagFragment = `
id
number
state
updatedAt
`;

/**
 * The selection each {@link GitHubIssueEtagInclude} adds to {@link gqlIssueEtagFragment}, copied from
 * {@link gqIssueFragment} like it.
 */
const gqlIssueEtagIncludeFragments: Record<GitHubIssueEtagInclude, string> = {
	reactions: `
reactions(content: THUMBS_UP) {
	totalCount
}
`,
};

/**
 * {@link GitHubApi.graphql}'s `'aliased'`-mode result: the (possibly partial) `data` alongside any field-level
 * errors GitHub attached to a specific alias. Used by the coordinate batch reads ({@link GitHubApi.getIssuesBatch},
 * {@link GitHubApi.getPullRequestsBatch}) to isolate one alias's failure — e.g. FORBIDDEN from an org enforcing
 * SAML SSO the token isn't authorized for — from the rest of the request.
 */
type AliasedGraphqlResult<T> = { data: T; errors: readonly GraphqlAliasError[] };

function isByteStream(value: unknown): value is ReadableStream<Uint8Array> {
	return typeof value === 'object' && value != null && 'getReader' in value && typeof value.getReader === 'function';
}

function gqlCommitAssociatedPullRequests(
	options: { baseUrl?: string; mergeQueue?: boolean } | undefined,
	config: Pick<GitHubApiConfig, 'getPullRequestReadOptions'>,
): string {
	return `associatedPullRequests(first: 2, orderBy: {field: UPDATED_AT, direction: DESC}) {
					nodes {
						${gqlPullRequestLiteFragment}
						${gqlPullRequestStackFragmentFor(options)}
						${gqlPullRequestStackMergedLayersFragmentFor(options, config)}
						${gqlPullRequestMergeQueueFragmentFor(options, config)}
					}
				}`;
}

function selectCommitPullRequest(
	nodes: readonly (GitHubPullRequestLite | null)[] | undefined,
	owner: string,
): GitHubPullRequestLite | undefined {
	const ownerKey = owner.toLowerCase();
	const isOwners = (pr: GitHubPullRequestLite): boolean => pr.repository.owner.login.toLowerCase() === ownerKey;
	const prs = nodes?.filter(
		(pr): pr is GitHubPullRequestLite => pr != null && (!pr.repository.isFork || isOwners(pr)),
	);
	if (prs == null || prs.length === 0) return undefined;

	if (prs.length > 1) {
		prs.sort(
			(a, b) =>
				(isOwners(a) ? -1 : 1) - (isOwners(b) ? -1 : 1) ||
				(a.state === 'MERGED' ? -1 : 1) - (b.state === 'MERGED' ? -1 : 1) ||
				new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
		);
	}

	return prs[0];
}

export class GitHubApi {
	private readonly _onDidReauthenticate = new Emitter<void>();
	get onDidReauthenticate(): Event<void> {
		return this._onDidReauthenticate.event;
	}

	private readonly _disposables: { dispose(): void }[] = [];

	constructor(readonly config: GitHubApiConfig) {
		this._disposables.push(this._onDidReauthenticate);
		if (config.onConfigChanged != null) {
			this._disposables.push(
				config.onConfigChanged(() => {
					this.resetCaches();
				}),
			);
		}
	}

	dispose(): void {
		for (const d of this._disposables) {
			d.dispose();
		}
		this._disposables.length = 0;
	}

	private resetCaches(): void {
		this._defaults.clear();
		this._enterpriseVersions.clear();
	}

	async getCurrentAccount(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			silent?: boolean;
		},
	): Promise<Account | undefined> {
		const scope = getScopedLogger();
		const { silent, ...variables } = options ?? {};

		interface QueryResult {
			viewer: {
				databaseId: number | null;
				name: string | null;
				email: string | null;
				login: string | null;
				avatarUrl: string | null;
			};
		}

		try {
			const query = `query getCurrentAccount($avatarSize: Int) {
	viewer {
		databaseId
		name
		email
		login
		avatarUrl(size: $avatarSize)
	}
}`;

			const rsp = await this.graphql<QueryResult>(provider, token, query, variables, scope);
			if (rsp?.viewer?.login == null) return undefined;

			return {
				provider: provider,
				// `id` is the provider's own id, as it is for every other provider, and `username` the handle
				// filters and viewer matching key on. Falls back to the login only when GitHub omits the
				// database id, which leaves the two equal rather than leaving `id` empty.
				id: rsp.viewer.databaseId != null ? String(rsp.viewer.databaseId) : rsp.viewer.login,
				name: rsp.viewer.name ?? undefined,
				email: rsp.viewer.email ?? undefined,
				// If we are GitHub Enterprise, we may need to convert the avatar URL since it might require authentication
				avatarUrl:
					!rsp.viewer.avatarUrl || isGitHubDotCom(options)
						? (rsp.viewer.avatarUrl ?? undefined)
						: rsp.viewer.email && options?.baseUrl != null
							? await this.createEnterpriseAvatarUrl(
									provider,
									token,
									options.baseUrl,
									rsp.viewer.email,
									options.avatarSize,
								)
							: undefined,
				username: rsp.viewer.login ?? undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope, silent);
		}
	}

	@trace({
		args: (provider, token, owner, repo, rev) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			rev: rev,
		}),
	})
	async getAccountForCommit(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		rev: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
		},
	): Promise<Account | UnidentifiedAuthor | undefined> {
		const scope = getScopedLogger();

		// GitHub's `GitObjectID` scalar rejects anything but a full sha, so don't spend a request on one
		if (!isSha(rev) || isUncommitted(rev)) return undefined;

		interface QueryResult {
			repository:
				| {
						object:
							| {
									author?: {
										name: string | null;
										email: string | null;
										avatarUrl: string;
										user: {
											login: string | null;
										} | null;
									};
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getAccountForCommit(
	$owner: String!
	$repo: String!
	$rev: GitObjectID!
	$avatarSize: Int
) {
	repository(name: $repo, owner: $owner) {
		object(oid: $rev) {
			... on Commit {
				author {
					name
					email
					avatarUrl(size: $avatarSize)
					user {
						login
					}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					rev: rev,
				},
				scope,
			);

			const author = rsp?.repository?.object?.author;
			if (author == null) return undefined;

			return {
				provider: provider,
				...(author?.user?.login != null
					? {
							id: author.user.login,
							username: author.user.login,
						}
					: {
							id: undefined,
							username: undefined,
						}),
				name: author.name ?? undefined,
				email: author.email ?? undefined,
				// If we are GitHub Enterprise, we may need to convert the avatar URL since it might require authentication
				avatarUrl:
					!author.avatarUrl || isGitHubDotCom(options)
						? (author.avatarUrl ?? undefined)
						: author.email && options?.baseUrl != null
							? await this.createEnterpriseAvatarUrl(
									provider,
									token,
									options.baseUrl,
									author.email,
									options.avatarSize,
								)
							: undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, email) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			email: email,
		}),
	})
	async getAccountForEmail(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		email: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			search:
				| {
						nodes:
							| {
									name: string | null;
									email: string | null;
									avatarUrl: string;
									login: string | null;
							  }[]
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getAccountForEmail(
	$emailQuery: String!
	$avatarSize: Int
) {
	search(type: USER, query: $emailQuery, first: 1) {
		nodes {
			... on User {
				name
				email
				avatarUrl(size: $avatarSize)
				login
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					emailQuery: `in:email ${email}`,
				},
				scope,
			);

			const author = rsp?.search?.nodes?.[0];
			if (author?.login == null) return undefined;

			return {
				provider: provider,
				id: author.login,
				name: author.name ?? undefined,
				email: author.email ?? undefined,
				// If we are GitHub Enterprise, we may need to convert the avatar URL since it might require authentication
				avatarUrl:
					!author.avatarUrl || isGitHubDotCom(options)
						? (author.avatarUrl ?? undefined)
						: author.email && options?.baseUrl != null
							? await this.createEnterpriseAvatarUrl(
									provider,
									token,
									options.baseUrl,
									author.email,
									options.avatarSize,
								)
							: undefined,
				username: author.login ?? undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({ args: (provider, token) => ({ provider: provider?.name, token: `<token:${token.microHash}>` }) })
	async getAccountsForEmails(
		provider: Provider,
		token: GitHubTokenInfo,
		emails: string[],
		options?: { baseUrl?: string },
	): Promise<Map<string, string>> {
		const scope = getScopedLogger();

		// Resolves email -> login for many emails in one request via field aliasing, chunked to keep query cost within
		// GitHub's limits. Each email is passed as a GraphQL variable (never interpolated into the query string) so an
		// attacker-controllable commit email can't inject query structure. Keyed by lowercased email.
		//
		// This is intentionally best-effort: user-by-email search only matches accounts whose email is public, and the
		// search API is subject to GitHub's separate search/secondary rate limits, so misses and per-batch failures are
		// expected and tolerated. GitHub noreply addresses (the common case) are decoded locally by the caller without
		// hitting this at all.
		const result = new Map<string, string>();
		if (emails.length === 0) return result;

		interface QueryResult {
			[alias: string]: { nodes?: ({ login: string | null } | null)[] | null } | null | undefined;
		}

		for (const batch of chunk(emails, accountResolveBatchSize)) {
			const declarations = batch.map((_, i) => `$q${i}: String!`).join(', ');
			const fields = batch
				.map((_, i) => `e${i}: search(type: USER, query: $q${i}, first: 1) { nodes { ... on User { login } } }`)
				.join('\n\t');
			const query = `query getAccountsForEmails(${declarations}) {\n\t${fields}\n}`;

			const variables: RequestParameters = { ...options };
			batch.forEach((email, i) => {
				variables[`q${i}`] = `in:email ${email}`;
			});

			try {
				const rsp = await this.graphql<QueryResult>(provider, token, query, variables, scope);
				if (rsp == null) continue;

				batch.forEach((email, i) => {
					const login = rsp[`e${i}`]?.nodes?.[0]?.login;
					if (login) {
						result.set(email.toLowerCase(), login);
					}
				});
			} catch (ex) {
				// Best-effort enrichment — a failed batch (e.g. query cost) shouldn't abort the others.
				scope?.error(ex);
			}
		}

		return result;
	}

	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getDefaultBranch(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: {
			baseUrl?: string;
		},
	): Promise<DefaultBranch | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						defaultBranchRef: { name: string } | null | undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getDefaultBranch(
	$owner: String!
	$repo: String!
) {
	repository(name: $repo, owner: $owner) {
		defaultBranchRef {
			name
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
				},
				scope,
			);

			const defaultBranch = rsp?.repository?.defaultBranchRef?.name ?? undefined;
			if (defaultBranch == null) return undefined;

			return {
				provider: provider,
				name: defaultBranch,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, number) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			number: number,
		}),
	})
	async getIssueOrPullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		number: number,
		options?: {
			baseUrl?: string;
		},
	): Promise<IssueOrPullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository?: { issueOrPullRequest?: GitHubIssueOrPullRequest };
		}

		try {
			const query = `query getIssueOrPullRequest(
	$owner: String!
	$repo: String!
	$number: Int!
) {
	repository(name: $repo, owner: $owner) {
		issueOrPullRequest(number: $number) {
			__typename
			... on Issue {
				${gqlIssueOrPullRequestFragment}
			}
			... on PullRequest {
				${gqlIssueOrPullRequestFragment}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					number: number,
				},
				scope,
			);

			const issue = rsp?.repository?.issueOrPullRequest;
			if (issue == null) return undefined;

			const result: IssueOrPullRequest = {
				provider: provider,
				type: issue.__typename === 'PullRequest' ? 'pullrequest' : 'issue',
				id: String(issue.number),
				nodeId: issue.id,
				createdDate: new Date(issue.createdAt),
				updatedDate: new Date(issue.updatedAt),
				title: issue.title,
				closed: issue.closed,
				closedDate: issue.closedAt == null ? undefined : new Date(issue.closedAt),
				url: issue.url,
				state: fromGitHubIssueOrPullRequestState(issue.state),
			};
			return copyReadProvenance(result, issue);
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, number) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			number: number,
		}),
	})
	async getIssue(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		number: number,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			includeBody?: boolean;
		},
	): Promise<Issue | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						issue: GitHubIssue | null | undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getIssue(
			$owner: String!
			$repo: String!
			$number: Int!
			$avatarSize: Int
		) {
			repository(name: $repo, owner: $owner) {
				issue(number: $number) {
					${gqIssueFragment}${
						options?.includeBody
							? `
						body
						`
							: ''
					}
				}
			}
		}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					number: number,
				},
				scope,
			);

			if (rsp?.repository?.issue == null) return undefined;

			return fromGitHubIssue(rsp.repository.issue, provider, issueProjection('point', options));
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, number) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			number: number,
		}),
	})
	async getPullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		number: number,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						pullRequest: GitHubPullRequestLite | null | undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getPullRequest(
	$owner: String!
	$repo: String!
	$number: Int!
	$avatarSize: Int
) {
	repository(name: $repo, owner: $owner) {
		pullRequest(number: $number) {
			${gqlPullRequestLiteFragment}
			${gqlPullRequestStackFragmentFor(options)}
			${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}
			${gqlPullRequestMergeQueueFragmentFor(options, this.config)}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					number: number,
				},
				scope,
			);

			if (rsp?.repository?.pullRequest == null) return undefined;

			return fromGitHubPullRequestLite(rsp.repository.pullRequest, provider, 'point');
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, branch) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branch: branch,
		}),
	})
	async getPullRequestForBranch(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		branch: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			include?: GitHubPullRequestState[];
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						ref:
							| {
									associatedPullRequests?: {
										nodes?: GitHubPullRequestLite[];
									};
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getPullRequestForBranch(
	$owner: String!
	$repo: String!
	$branch: String!
	$limit: Int!
	$include: [PullRequestState!]
	$avatarSize: Int
) {
	repository(name: $repo, owner: $owner) {
		ref(qualifiedName: $branch) {
			associatedPullRequests(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: $include) {
				nodes {
					${gqlPullRequestLiteFragment}
					${gqlPullRequestStackFragmentFor(options)}
					${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}
					${gqlPullRequestMergeQueueFragmentFor(options, this.config)}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					branch: `refs/heads/${branch}`,
					// Since GitHub sort doesn't seem to really work, look for a max of 10 PRs and then sort them ourselves
					limit: 10,
				},
				scope,
			);

			// If the pr is not from a fork, keep it e.g. show root pr's on forks, otherwise, ensure the repo owners match
			const prs = rsp?.repository?.ref?.associatedPullRequests?.nodes?.filter(
				pr => pr != null && (!pr.repository.isFork || pr.repository.owner.login === owner),
			);
			if (prs == null || prs.length === 0) return undefined;

			if (prs.length > 1) {
				prs.sort(
					(a, b) =>
						(a.repository.owner.login === owner ? -1 : 1) - (b.repository.owner.login === owner ? -1 : 1) ||
						(a.state === 'OPEN' ? -1 : 1) - (b.state === 'OPEN' ? -1 : 1) ||
						new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
				);
			}

			return fromGitHubPullRequestLite(prs[0], provider, 'point');
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, owner, repo, rev) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			rev: rev,
		}),
	})
	async getPullRequestForCommit(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		rev: string,
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest | undefined> {
		const scope = getScopedLogger();

		if (!isSha(rev) || isUncommitted(rev)) return undefined;

		interface QueryResult {
			repository:
				| {
						object?: {
							associatedPullRequests?: {
								nodes?: GitHubPullRequestLite[];
							};
						};
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getPullRequestForCommit(
	$owner: String!
	$repo: String!
	$rev: GitObjectID!
	$avatarSize: Int
) {
	repository(name: $repo, owner: $owner) {
		object(oid: $rev) {
			... on Commit {
				${gqlCommitAssociatedPullRequests(options, this.config)}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
					rev: rev,
				},
				scope,
				cancellation,
			);

			const pr = selectCommitPullRequest(rsp?.repository?.object?.associatedPullRequests?.nodes, owner);
			return pr != null ? fromGitHubPullRequestLite(pr, provider, 'point') : undefined;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getPullRequestsForCommits(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		shas: readonly string[],
		options?: { baseUrl?: string; avatarSize?: number; mergeQueue?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequest | undefined>[]> {
		const scope = getScopedLogger();

		const slots = shas.map((): PromiseSettledResult<PullRequest | undefined> => ({
			status: 'fulfilled',
			value: undefined,
		}));
		if (shas.length === 0) return slots;

		const asked = shas.map((sha, index) => ({ sha: sha, index: index }));

		const params = asked.map((_, i) => `$sha${i}: GitObjectID!`).join('\n\t');
		const fields = asked
			.map(
				(_, i) => `c${i}: object(oid: $sha${i}) {
			... on Commit {
				${gqlCommitAssociatedPullRequests(options, this.config)}
			}
		}`,
			)
			.join('\n\t\t');
		const query = `query getPullRequestsForCommits(
	$owner: String!
	$repo: String!
	${params}
	$avatarSize: Int
) {
	repository(name: $repo, owner: $owner) {
		${fields}
	}
}`;

		const variables: Record<string, unknown> = {
			baseUrl: options?.baseUrl,
			avatarSize: options?.avatarSize,
			owner: owner,
			repo: repo,
		};
		asked.forEach((a, i) => {
			variables[`sha${i}`] = a.sha;
		});

		try {
			const rsp = await this.graphql<
				Record<
					string,
					| Record<
							string,
							{ associatedPullRequests?: { nodes?: GitHubPullRequestLite[] } } | null | undefined
					  >
					| null
					| undefined
				>
			>(provider, token, query, variables, scope, cancellation, 'aliased');
			// KEEP: no data proves nothing about any slot, so it must never read as a batch of nones.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the pull requests by commit');

			const repository = rsp.data.repository;
			if (repository == null) {
				const forbidden = rsp.errors.find(e => e.path?.[0] === 'repository' && e.type === 'FORBIDDEN');
				if (forbidden != null) {
					const { accessToken: _accessToken, ...tokenInfo } = token;
					throw new AuthenticationError(
						tokenInfo,
						AuthenticationErrorReason.Forbidden,
						new Error(forbidden.message),
					);
				}

				const verdict = getAliasErrorVerdict(rsp.errors, 'repository', repository);
				if (verdict != null && verdict !== 'absent') {
					for (const a of asked) {
						slots[a.index] = verdict;
					}
				}
				return slots;
			}

			asked.forEach((a, i) => {
				const alias = `c${i}`;
				const node = repository[alias];

				const verdict = getAliasErrorVerdict(rsp.errors, alias, node, 'repository');
				if (verdict != null && verdict !== 'absent') {
					slots[a.index] = verdict;
					return;
				}

				try {
					const pr = selectCommitPullRequest(node?.associatedPullRequests?.nodes, owner);
					slots[a.index] = {
						status: 'fulfilled',
						value: pr != null ? fromGitHubPullRequestLite(pr, provider, 'point') : undefined,
					};
				} catch (ex) {
					// KEEP: reject, never `undefined`, which the consumer caches as a commit without a pull request.
					scope?.warn(`failed to map pull request; ${owner}/${repo}@${a.sha}, ex=${ex}`);
					slots[a.index] = { status: 'rejected', reason: ex };
				}
			});
			return slots;
		} catch (ex) {
			throw this.handleException(ex, provider, scope, true);
		}
	}

	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getRepositoryMetadata(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: {
			baseUrl?: string;
		},
		cancellation?: AbortSignal,
	): Promise<RepositoryMetadata | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						owner: {
							login: string;
						};
						name: string;
						parent:
							| {
									owner: {
										login: string;
									};
									name: string;
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getRepositoryMetadata(
	$owner: String!
	$repo: String!
) {
	repository(name: $repo, owner: $owner) {
		owner {
			login
		}
		name
		parent {
			owner {
				login
			}
			name
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					...options,
					owner: owner,
					repo: repo,
				},
				scope,
				cancellation,
			);

			const r = rsp?.repository ?? undefined;
			if (r == null) return undefined;

			return {
				provider: provider,
				owner: r.owner.login,
				name: r.name,
				isFork: r.parent != null,
				parent:
					r.parent != null
						? {
								owner: r.parent.owner.login,
								name: r.parent.name,
							}
						: undefined,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref, path) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			path: path,
		}),
	})
	async getBlame(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		path: string,
	): Promise<GitHubBlame> {
		const scope = getScopedLogger();

		interface QueryResult {
			viewer: { name: string };
			repository:
				| {
						object: {
							blame: {
								ranges: GitHubBlameRange[];
							};
						};
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getBlameRanges(
	$owner: String!
	$repo: String!
	$ref: String!
	$path: String!
) {
	viewer { name }
	repository(owner: $owner, name: $repo) {
		object(expression: $ref) {
			...on Commit {
				blame(path: $path) {
					ranges {
						startingLine
						endingLine
						commit {
							oid
							parents(first: 8) { nodes { oid } }
							message
							additions
							changedFiles
							deletions
							author {
								avatarUrl
								date
								email
								name
							}
							committer {
								date
								email
								name
							}
						}
					}
				}
			}
		}
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
					path: path,
				},
				scope,
			);
			if (rsp == null) return emptyBlameResult;

			const ranges = rsp.repository?.object?.blame?.ranges;
			if (ranges == null || ranges.length === 0) return { ranges: [], viewer: rsp.viewer?.name };

			return { ranges: ranges, viewer: rsp.viewer?.name };
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyBlameResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getBranches(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: { query?: string; cursor?: string; limit?: number },
	): Promise<PagedResult<GitHubBranch>> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						refs: {
							pageInfo: {
								endCursor: string;
								hasNextPage: boolean;
							};
							nodes: GitHubBranch[];
						};
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getBranches(
	$owner: String!
	$repo: String!
	$branchQuery: String
	$cursor: String
	$limit: Int = 100
) {
	repository(owner: $owner, name: $repo) {
		refs(query: $branchQuery, refPrefix: "refs/heads/", first: $limit, after: $cursor) {
			pageInfo {
				endCursor
				hasNextPage
			}
			nodes {
				name
				target {
					oid
					...on Commit {
						authoredDate
						committedDate
					}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					branchQuery: options?.query,
					cursor: options?.cursor,
					limit: Math.min(100, options?.limit ?? 100),
				},
				scope,
			);
			if (rsp == null) return emptyPagedResult;

			const refs = rsp.repository?.refs;
			if (refs == null) return emptyPagedResult;

			return {
				paging: {
					cursor: refs.pageInfo.endCursor,
					more: refs.pageInfo.hasNextPage,
				},
				values: refs.nodes,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
		}),
	})
	async getCommit(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
	): Promise<(GitHubCommit & { viewer?: string }) | undefined> {
		const scope = getScopedLogger();

		try {
			const rsp = await this.request(
				undefined,
				token,
				'GET /repos/{owner}/{repo}/commits/{ref}',
				{
					owner: owner,
					repo: repo,
					ref: ref,
				},
				scope,
			);

			const result = rsp?.data;
			if (result == null) return undefined;

			const { commit } = result;
			return {
				oid: result.sha,
				parents: { nodes: result.parents.map(p => ({ oid: p.sha })) },
				message: commit.message,
				additions: result.stats?.additions,
				changedFiles: result.files?.length,
				deletions: result.stats?.deletions,
				author: {
					avatarUrl: result.author?.avatar_url ?? undefined,
					date: commit.author?.date ?? new Date().toString(),
					email: commit.author?.email ?? undefined,
					name: commit.author?.name ?? '',
				},
				committer: {
					date: commit.committer?.date ?? new Date().toString(),
					email: commit.committer?.email ?? undefined,
					name: commit.committer?.name ?? '',
				},
				files: result.files,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}

		// const results = await this.getCommits(token, owner, repo, ref, { limit: 1 });
		// if (results.values.length === 0) return undefined;

		// return { ...results.values[0], viewer: results.viewer };
	}

	@trace({
		args: (token, owner, repo, ref, path) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			path: path,
		}),
	})
	async getCommitForFile(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		path: string,
	): Promise<(GitHubCommit & { viewer?: string }) | undefined> {
		if (isSha(ref)) return this.getCommit(token, owner, repo, ref);

		// TODO: optimize this -- only need to get the sha for the ref
		const results = await this.getCommits(token, owner, repo, ref, { limit: 1, path: path });
		if (results.values.length === 0) return undefined;

		const commit = await this.getCommit(token, owner, repo, results.values[0].oid);
		return { ...(commit ?? results.values[0]), viewer: results.viewer };
	}

	@trace({
		args: (token, owner, repo, refs, mode, date) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			refs: refs,
			mode: mode,
			date: date,
		}),
	})
	async getBranchesWithCommits(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		refs: string[],
		mode: 'contains' | 'pointsAt',
		date?: Date,
	): Promise<string[]> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository: {
				refs: {
					nodes: {
						name: string;
						target: {
							history: {
								nodes: { oid: string }[];
							};
						};
					}[];
				};
			};
		}

		const limit = mode === 'contains' ? 10 : 1;

		try {
			const query = `query getBranchesWithCommits(
	$owner: String!
	$repo: String!
	$since: GitTimestamp!
	$until: GitTimestamp!
) {
	repository(owner: $owner, name: $repo) {
		refs(first: 100, refPrefix: "refs/heads/") {
			nodes {
				name
				target {
					... on Commit {
						history(first: ${limit}, since: $since until: $until) {
							nodes { oid }
						}
					}
				}
			}
		}
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					since: date?.toISOString(),
					until: date?.toISOString(),
				},
				scope,
			);

			const nodes = rsp?.repository?.refs?.nodes;
			if (nodes == null) return [];

			const branches = [];

			for (const branch of nodes) {
				for (const commit of branch.target.history.nodes) {
					if (refs.includes(commit.oid)) {
						branches.push(branch.name);
						break;
					}
				}
			}

			return branches;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
		}),
	})
	async getCommitCount(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
	): Promise<number | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository: {
				ref: {
					target: {
						history: { totalCount: number };
					};
				};
			};
		}

		try {
			const query = `query getCommitCount(
	$owner: String!
	$repo: String!
	$ref: String!
) {
	repository(owner: $owner, name: $repo) {
		ref(qualifiedName: $ref) {
			target {
				... on Commit {
					history(first: 1) {
						totalCount
					}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
				},
				scope,
			);

			const count = rsp?.repository?.ref?.target.history.totalCount;
			return count;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, branch, refs, mode, date) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branch: branch,
			refs: refs,
			mode: mode,
			date: date,
		}),
	})
	async getBranchWithCommit(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		branch: string,
		refs: string[],
		mode: 'contains' | 'pointsAt',
		date?: Date,
	): Promise<string[]> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository: {
				ref: {
					target: {
						history: {
							nodes: { oid: string }[];
						};
					};
				};
			};
		}

		const limit = mode === 'contains' ? 100 : 1;

		try {
			const query = `query getBranchWithCommit(
	$owner: String!
	$repo: String!
	$ref: String!
	$since: GitTimestamp!
	$until: GitTimestamp!
) {
	repository(owner: $owner, name: $repo) {
		ref(qualifiedName: $ref) {
			target {
				... on Commit {
					history(first: ${limit}, since: $since until: $until) {
						nodes { oid }
					}
				}
			}
		}
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: `refs/heads/${branch}`,
					since: date?.toISOString(),
					until: date?.toISOString(),
				},
				scope,
			);

			const nodes = rsp?.repository?.ref?.target?.history?.nodes;
			if (nodes == null) return [];

			const branches = [];

			for (const commit of nodes) {
				if (refs.includes(commit.oid)) {
					branches.push(branch);
					break;
				}
			}

			return branches;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
		}),
	})
	async getCommits(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		options?: {
			after?: string;
			all?: boolean;
			authors?: GitUser[];
			before?: string;
			limit?: number;
			path?: string;
			since?: string | Date;
			until?: string | Date;
		},
	): Promise<PagedResult<GitHubCommit> & { viewer?: string }> {
		const scope = getScopedLogger();

		if (options?.limit === 1 && options?.path == null) {
			return this.getCommitsCoreSingle(token, owner, repo, ref);
		}

		if (isRevisionRange(ref)) {
			return this.getCommitsCoreRange(token, owner, repo, ref);
		}

		interface QueryResult {
			viewer: { name: string };
			repository:
				| {
						object:
							| {
									history: {
										pageInfo: GitHubPageInfo;
										nodes: GitHubCommit[];
									};
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getCommits(
	$owner: String!
	$repo: String!
	$ref: String!
	$path: String
	$author: CommitAuthor
	$after: String
	$before: String
	$limit: Int = 100
	$since: GitTimestamp
	$until: GitTimestamp
) {
	viewer { name }
	repository(name: $repo, owner: $owner) {
		object(expression: $ref) {
			... on Commit {
				history(first: $limit, author: $author, path: $path, after: $after, before: $before, since: $since, until: $until) {
					pageInfo {
						startCursor
						endCursor
						hasNextPage
						hasPreviousPage
					}
					nodes {
						... on Commit {
							oid
							message
							parents(first: 8) { nodes { oid } }
							additions
							changedFiles
							deletions
							author {
								avatarUrl
								date
								email
								name
							}
							committer {
								 date
								 email
								 name
							 }
						}
					}
				}
			}
		}
	}
}`;

			let authors: { id?: string; emails?: string[] } | undefined;
			if (options?.authors != null) {
				if (options.authors.length === 1) {
					const [author] = options.authors;
					authors = {
						id: author.id,
						emails: author.email ? [author.email] : undefined,
					};
				} else {
					const emails = options.authors.filter(a => a.email).map(a => a.email!);
					authors = emails.length ? { emails: emails } : undefined;
				}
			}

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
					after: options?.after,
					before: options?.before,
					path: options?.path,
					author: authors,
					limit: Math.min(100, options?.limit ?? 100),
					since: typeof options?.since === 'string' ? options?.since : options?.since?.toISOString(),
					until: typeof options?.until === 'string' ? options?.until : options?.until?.toISOString(),
				},
				scope,
			);
			const history = rsp?.repository?.object?.history;
			if (history == null) return emptyPagedResult;

			return {
				paging:
					history.pageInfo.endCursor != null
						? {
								cursor: history.pageInfo.endCursor ?? undefined,
								more: history.pageInfo.hasNextPage,
							}
						: undefined,
				values: history.nodes,
				viewer: rsp?.viewer.name,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
		}),
	})
	async getCommitShas(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		options?: {
			after?: string;
			before?: string;
			limit?: number;
			path?: string;
			since?: string | Date;
			until?: string | Date;
		},
	): Promise<PagedResult<string>> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						object:
							| {
									history: {
										pageInfo: GitHubPageInfo;
										nodes: { oid: string }[];
									};
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getCommitShas(
	$owner: String!
	$repo: String!
	$ref: String!
	$path: String
	$after: String
	$before: String
	$limit: Int = 100
	$since: GitTimestamp
	$until: GitTimestamp
) {
	repository(name: $repo, owner: $owner) {
		object(expression: $ref) {
			... on Commit {
				history(first: $limit, path: $path, after: $after, before: $before, since: $since, until: $until) {
					pageInfo {
						startCursor
						endCursor
						hasNextPage
						hasPreviousPage
					}
					nodes {
						... on Commit { oid }
					}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
					after: options?.after,
					before: options?.before,
					path: options?.path,
					limit: Math.min(100, options?.limit ?? 100),
					since: typeof options?.since === 'string' ? options?.since : options?.since?.toISOString(),
					until: typeof options?.until === 'string' ? options?.until : options?.until?.toISOString(),
				},
				scope,
			);
			const history = rsp?.repository?.object?.history;
			if (history == null) return emptyPagedResult;

			return {
				paging:
					history.pageInfo.endCursor != null
						? {
								cursor: history.pageInfo.endCursor ?? undefined,
								more: history.pageInfo.hasNextPage,
							}
						: undefined,
				values: history.nodes.map(n => n.oid),
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	private async getCommitsCoreRange(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		range: GitRevisionRange,
	): Promise<PagedResult<GitHubCommit> & { viewer?: string }> {
		const scope = getScopedLogger();

		try {
			const result = await this.getComparison(token, owner, repo, range);
			if (result == null) return emptyPagedResult;

			return {
				values: result.commits
					?.map<GitHubCommit>(r => ({
						oid: r.sha,
						parents: { nodes: r.parents.map(p => ({ oid: p.sha })) },
						message: r.commit.message,
						author: {
							avatarUrl: r.author?.avatar_url ?? undefined,
							date: r.commit.author?.date ?? r.commit.committer?.date ?? new Date().toString(),
							email: r.author?.email ?? r.commit.author?.email ?? undefined,
							name: r.author?.name ?? r.commit.author?.name ?? '',
						},
						committer: {
							date: r.commit.committer?.date ?? new Date().toString(),
							email: r.committer?.email ?? r.commit.committer?.email ?? undefined,
							name: r.committer?.name ?? r.commit.committer?.name ?? '',
						},
					}))
					.reverse(),
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	private async getCommitsCoreSingle(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
	): Promise<PagedResult<GitHubCommit> & { viewer?: string }> {
		const scope = getScopedLogger();

		interface QueryResult {
			viewer: { name: string };
			repository: { object: GitHubCommit } | null | undefined;
		}

		try {
			const query = `query getCommit(
	$owner: String!
	$repo: String!
	$ref: String!
) {
	viewer { name }
	repository(name: $repo owner: $owner) {
		object(expression: $ref) {
			...on Commit {
				oid
				parents(first: 8) { nodes { oid } }
				message
				additions
				changedFiles
				deletions
				author {
					avatarUrl
					date
					email
					name
				}
				committer {
					date
					email
					name
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
				},
				scope,
			);
			if (rsp == null) return emptyPagedResult;

			const commit = rsp.repository?.object;
			return commit != null ? { values: [commit], viewer: rsp.viewer.name } : emptyPagedResult;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
		}),
	})
	async getCommitRefs(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		options?: {
			after?: string;
			before?: string;
			first?: number;
			last?: number;
			path?: string;
			since?: string;
			until?: string;
		},
	): Promise<GitHubPagedResult<GitHubCommitRef> | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						object:
							| {
									history: {
										pageInfo: GitHubPageInfo;
										totalCount: number;
										nodes: GitHubCommitRef[];
									};
							  }
							| null
							| undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getCommitRefs(
	$owner: String!
	$repo: String!
	$ref: String!
	$after: String
	$before: String
	$first: Int
	$last: Int
	$path: String
	$since: GitTimestamp
	$until: GitTimestamp
) {
	repository(name: $repo, owner: $owner) {
		object(expression: $ref) {
			... on Commit {
				history(first: $first, last: $last, path: $path, since: $since, until: $until, after: $after, before: $before) {
					pageInfo { startCursor, endCursor, hasNextPage, hasPreviousPage }
					totalCount
					nodes { oid }
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
					path: options?.path,
					first: options?.first,
					last: options?.last,
					after: options?.after,
					before: options?.before,
					since: options?.since,
					until: options?.until,
				},
				scope,
			);
			const history = rsp?.repository?.object?.history;
			if (history == null) return undefined;

			return {
				pageInfo: history.pageInfo,
				totalCount: history.totalCount,
				values: history.nodes,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref, date) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			date: date,
		}),
	})
	async getTagsWithCommit(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		date: Date,
	): Promise<string[]> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository: {
				refs: {
					nodes: {
						name: string;
						target: {
							history: {
								nodes: { oid: string }[];
							};
						};
					}[];
				};
			};
		}

		try {
			const query = `query getTagsWithCommit(
	$owner: String!
	$repo: String!
	$since: GitTimestamp!
	$until: GitTimestamp!
) {
	repository(owner: $owner, name: $repo) {
		refs(first: 100, refPrefix: "refs/tags/") {
			nodes {
				name
				target {
					... on Commit {
						history(first: 10, since: $since until: $until) {
							nodes { oid }
						}
					}
				}
			}
		}
	}
}`;
			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					since: date.toISOString(),
					until: date.toISOString(),
				},
				scope,
			);

			const nodes = rsp?.repository?.refs?.nodes;
			if (nodes == null) return [];

			const tags = [];

			for (const tag of nodes) {
				for (const commit of tag.target.history.nodes) {
					if (commit.oid === ref) {
						tags.push(tag.name);
						break;
					}
				}
			}

			return tags;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref, path, sha) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			path: path,
			sha: sha,
		}),
	})
	async getNextCommitRefs(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		path: string,
		sha: string,
	): Promise<string[]> {
		// Get the commit date of the current commit
		const commitDate = await this.getCommitDate(token, owner, repo, sha);
		if (commitDate == null) return [];

		// Get a resultset (just need the cursor and totals), to get the page info we need to construct a cursor to page backwards
		let result = await this.getCommitRefs(token, owner, repo, ref, { path: path, first: 1, since: commitDate });
		if (result == null) return [];

		// Construct a cursor to allow use to walk backwards in time (starting at the tip going back in time until the commit date)
		const cursor = `${result.pageInfo.startCursor!.split(' ', 1)[0]} ${result.totalCount}`;

		let last;
		[, last] = cursor.split(' ', 2);
		// We can't ask for more commits than are left in the cursor (but try to get more to be safe, since the date isn't exact enough)
		last = Math.min(parseInt(last, 10), 5);

		// Get the set of refs before the cursor
		result = await this.getCommitRefs(token, owner, repo, ref, { path: path, last: last, before: cursor });
		if (result == null) return [];

		const nexts: string[] = [];

		for (const { oid } of result.values) {
			if (oid === sha) break;

			nexts.push(oid);
		}

		return nexts.reverse();
	}

	private async getCommitDate(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		sha: string,
	): Promise<string | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						object: { committer: { date: string } } | null | undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getCommitDate(
	$owner: String!
	$repo: String!
	$sha: GitObjectID!
) {
	repository(name: $repo, owner: $owner) {
		object(oid: $sha) {
			... on Commit { committer { date } }
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					sha: sha,
				},
				scope,
			);
			const date = rsp?.repository?.object?.committer.date;
			return date;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	/**
	 * Whether this credential can read the repository, asked of REST rather than GraphQL. GraphQL answers a
	 * repository hidden by its organization's OAuth App access restrictions exactly as it answers one that does not
	 * exist (`NOT_FOUND`), while REST answers `403` and says why, so this is how a GraphQL miss is told apart from
	 * one. Resolves `false` on a `404`; a refusal throws `AuthenticationError` carrying GitHub's response.
	 *
	 * Silent: the refusal it exists to surface is one organization's policy, which reauthenticating cannot fix, so it
	 * must not raise the reauthentication prompt a failed read otherwise raises.
	 */
	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider?.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getRepositoryAccess(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: { baseUrl?: string },
	): Promise<boolean> {
		const scope = getScopedLogger();

		try {
			await this.request(
				provider,
				token,
				'GET /repos/{owner}/{repo}',
				{ owner: owner, repo: repo, ...options },
				scope,
				undefined,
				true,
			);
			return true;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return false;

			throw this.handleException(ex, provider, scope, true);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getContributors(token: GitHubTokenInfo, owner: string, repo: string): Promise<GitHubContributor[]> {
		const scope = getScopedLogger();

		// TODO@eamodio implement pagination

		try {
			const rsp = await this.request(
				undefined,
				token,
				'GET /repos/{owner}/{repo}/contributors',
				{
					owner: owner,
					repo: repo,
					per_page: 100,
				},
				scope,
			);

			const result = rsp?.data;
			if (result == null) return [];

			return rsp.data;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (provider, token, username) => ({
			provider: provider?.name,
			token: `<token:${token.microHash}>`,
			username: username,
		}),
	})
	async getUserSshSigningKeys(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		username: string,
		options?: { baseUrl?: string },
	): Promise<GitHubSshSigningKey[]> {
		const scope = getScopedLogger();

		// SSH signing keys are public, so this works for any user with the current token (no extra scope needed).
		// TODO@eamodio implement pagination
		try {
			const rsp = await this.request(
				provider,
				token,
				'GET /users/{username}/ssh_signing_keys',
				{ username: username, per_page: 100, ...options },
				scope,
			);
			return rsp?.data ?? [];
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({ args: (provider, token) => ({ provider: provider?.name, token: `<token:${token.microHash}>` }) })
	async getCurrentUserSshSigningKeys(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		options?: { baseUrl?: string },
	): Promise<GitHubSshSigningKey[]> {
		const scope = getScopedLogger();

		// TODO@eamodio implement pagination
		try {
			const rsp = await this.request(
				provider,
				token,
				'GET /user/ssh_signing_keys',
				{ per_page: 100, ...options },
				scope,
			);
			return rsp?.data ?? [];
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return [];

			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getDefaultBranchName(token: GitHubTokenInfo, owner: string, repo: string): Promise<string | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						defaultBranchRef: { name: string } | null | undefined;
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getDefaultBranch(
	$owner: String!
	$repo: String!
) {
	repository(owner: $owner, name: $repo) {
		defaultBranchRef {
			name
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
				},
				scope,
			);
			if (rsp == null) return undefined;

			return rsp.repository?.defaultBranchRef?.name ?? undefined;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getCurrentUser(token: GitHubTokenInfo, owner: string, repo: string): Promise<GitUser | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			viewer: {
				name: string;
				email: string;
				login: string;
				id: string;
			};
			repository: { viewerPermission: string } | null | undefined;
		}

		try {
			const query = `query getCurrentUser(
	$owner: String!
	$repo: String!
) {
	viewer { name, email, login, id }
	repository(owner: $owner, name: $repo) { viewerPermission }
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
				},
				scope,
			);
			if (rsp == null) return undefined;

			return {
				name: rsp.viewer?.name,
				email: rsp.viewer?.email,
				username: rsp.viewer?.login,
				id: rsp.viewer?.id,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, range) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			range: range,
		}),
	})
	async getComparison(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		range: GitRevisionRange,
	): Promise<Endpoints['GET /repos/{owner}/{repo}/compare/{basehead}']['response']['data'] | undefined> {
		const scope = getScopedLogger();

		if (!isRevisionRange(range, 'qualified-triple-dot')) {
			// GitHub doesn't support the `..` range notation, so convert it to `...` since it will work for many of our usages
			const parts = getRevisionRangeParts(range);
			range = createRevisionRange(parts?.left || 'HEAD', parts?.right || 'HEAD', '...');
		}

		try {
			const rsp = await this.request(
				undefined,
				token,
				'GET /repos/{owner}/{repo}/compare/{basehead}',
				{
					owner: owner,
					repo: repo,
					basehead: range,
				},
				scope,
			);

			const result = rsp?.data;
			if (result == null) return undefined;

			return result;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getRepositoryVisibility(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
	): Promise<RepositoryVisibility | undefined> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						visibility: 'PUBLIC' | 'PRIVATE' | 'INTERNAL';
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getRepositoryVisibility(
	$owner: String!
	$repo: String!
) {
	repository(owner: $owner, name: $repo) {
		visibility
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
				},
				scope,
			);
			if (rsp?.repository?.visibility == null) return undefined;

			return rsp.repository.visibility === 'PUBLIC' ? 'public' : 'private';
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, owner, repo) => ({ token: `<token:${token.microHash}>`, owner: owner, repo: repo }) })
	async getTags(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: { query?: string; cursor?: string; limit?: number },
	): Promise<PagedResult<GitHubTag>> {
		const scope = getScopedLogger();

		interface QueryResult {
			repository:
				| {
						refs: {
							pageInfo: {
								endCursor: string;
								hasNextPage: boolean;
							};
							nodes: GitHubTag[];
						};
				  }
				| null
				| undefined;
		}

		try {
			const query = `query getTags(
	$owner: String!
	$repo: String!
	$tagQuery: String
	$cursor: String
	$limit: Int = 100
) {
	repository(owner: $owner, name: $repo) {
		refs(query: $tagQuery, refPrefix: "refs/tags/", first: $limit, after: $cursor, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
			pageInfo {
				endCursor
				hasNextPage
			}
			nodes {
				name
				target {
					oid
					...on Tag {
						message
						tagger { date }
						target {
					...on Commit {
								oid
						authoredDate
						committedDate
						message
					}
						}
					}
				}
			}
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					tagQuery: options?.query,
					cursor: options?.cursor,
					limit: Math.min(100, options?.limit ?? 100),
				},
				scope,
			);
			if (rsp == null) return emptyPagedResult;

			const refs = rsp.repository?.refs;
			if (refs == null) return emptyPagedResult;

			return {
				paging: {
					cursor: refs.pageInfo.endCursor,
					more: refs.pageInfo.hasNextPage,
				},
				values: refs.nodes,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return emptyPagedResult;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref, path) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			path: path,
		}),
	})
	async resolveReference(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		path?: string,
	): Promise<string | undefined> {
		const scope = getScopedLogger();

		// `path` stays for API compatibility; `resolveReferenceForPath` also reports whether the file exists at `ref`
		if (path) return (await this.resolveReferenceForPath(token, owner, repo, ref, path))?.sha;

		try {
			interface QueryResult {
				repository: { object: GitHubCommitRef } | null | undefined;
			}

			const query = `query resolveReference(
	$owner: String!
	$repo: String!
	$ref: String!
) {
	repository(owner: $owner, name: $repo) {
		object(expression: $ref) {
			oid
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
				},
				scope,
			);
			return rsp?.repository?.object?.oid ?? undefined;
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({
		args: (token, owner, repo, ref, path) => ({
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			ref: ref,
			path: path,
		}),
	})
	async resolveReferenceForPath(
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		ref: string,
		path: string,
	): Promise<{ sha: string; exists: boolean } | undefined> {
		const scope = getScopedLogger();

		try {
			interface QueryResult {
				repository:
					| {
							object: {
								history: {
									nodes: GitHubCommitRef[];
								};
							};
							file: { oid: string } | null | undefined;
					  }
					| null
					| undefined;
			}

			const query = `query resolveReferenceForPath(
	$owner: String!
	$repo: String!
	$ref: String!
	$path: String!
	$refPath: String!
) {
	repository(owner: $owner, name: $repo) {
		object(expression: $ref) {
			... on Commit {
				history(first: 1, path: $path) {
					nodes { oid }
				}
			}
		}
		file: object(expression: $refPath) {
			oid
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				undefined,
				token,
				query,
				{
					owner: owner,
					repo: repo,
					ref: ref,
					path: path,
					refPath: `${ref}:${path}`,
				},
				scope,
			);

			const sha = rsp?.repository?.object?.history.nodes?.[0]?.oid;
			if (sha == null) return undefined;

			return { sha: sha, exists: rsp?.repository?.file != null };
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, query) => ({ token: `<token:${token.microHash}>`, query: query }) })
	async searchCommits(
		token: GitHubTokenInfo,
		query: string,
		options?: {
			cursor?: string;
			limit?: number;
			order?: 'asc' | 'desc' | undefined;
			sort?: 'author-date' | 'committer-date' | undefined;
		},
	): Promise<GitHubPagedResult<GitHubCommit> | undefined> {
		const scope = getScopedLogger();

		const limit = Math.min(100, options?.limit ?? 100);

		let page;
		let pageSize;
		let previousCount;
		if (options?.cursor != null) {
			[page, pageSize, previousCount] = options.cursor.split(' ', 3);
			page = parseInt(page, 10);
			// TODO@eamodio need to figure out how allow different page sizes if the limit changes
			pageSize = parseInt(pageSize, 10);
			previousCount = parseInt(previousCount, 10);
		} else {
			page = 1;
			pageSize = limit;
			previousCount = 0;
		}

		try {
			const rsp = await this.request(
				undefined,
				token,
				'GET /search/commits',
				{
					q: query,
					sort: options?.sort,
					order: options?.order,
					per_page: pageSize,
					page: page,
				},
				scope,
			);

			const data = rsp?.data;
			if (data == null || data.items.length === 0) return undefined;

			const commits = data.items.map<GitHubCommit>(result => ({
				oid: result.sha,
				parents: { nodes: result.parents.map(p => ({ oid: p.sha! })) },
				message: result.commit.message,
				author: {
					avatarUrl: result.author?.avatar_url ?? undefined,
					date: result.commit.author?.date ?? result.commit.committer?.date ?? new Date().toString(),
					email: result.author?.email ?? result.commit.author?.email ?? undefined,
					name: result.author?.name ?? result.commit.author?.name ?? '',
				},
				committer: {
					date: result.commit.committer?.date ?? result.committer?.date ?? new Date().toString(),
					email: result.committer?.email ?? result.commit.committer?.email ?? undefined,
					name: result.committer?.name ?? result.commit.committer?.name ?? '',
				},
			}));

			const count = previousCount + data.items.length;
			const hasMore = data.incomplete_results || data.total_count > count;

			return {
				pageInfo: {
					startCursor: `${page} ${pageSize} ${previousCount}`,
					endCursor: hasMore ? `${page + 1} ${pageSize} ${count}` : undefined,
					hasPreviousPage: data.total_count > 0 && page > 1,
					hasNextPage: hasMore,
				},
				totalCount: data.total_count,
				values: commits,
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	@trace({ args: (token, query) => ({ token: `<token:${token.microHash}>`, query: query }) })
	async searchCommitShas(
		token: GitHubTokenInfo,
		query: string,
		options?: {
			cursor?: string;
			limit?: number;
			order?: 'asc' | 'desc' | undefined;
			sort?: 'author-date' | 'committer-date' | undefined;
		},
	): Promise<GitHubPagedResult<{ sha: string; authorDate: number; committerDate: number }> | undefined> {
		const scope = getScopedLogger();

		const limit = Math.min(100, options?.limit ?? 100);

		let page;
		let pageSize;
		let previousCount;
		if (options?.cursor != null) {
			[page, pageSize, previousCount] = options.cursor.split(' ', 3);
			page = parseInt(page, 10);
			// TODO@eamodio need to figure out how allow different page sizes if the limit changes
			pageSize = parseInt(pageSize, 10);
			previousCount = parseInt(previousCount, 10);
		} else {
			page = 1;
			pageSize = limit;
			previousCount = 0;
		}

		try {
			const rsp = await this.request(
				undefined,
				token,
				'GET /search/commits',
				{
					q: query,
					sort: options?.sort,
					order: options?.order,
					per_page: pageSize,
					page: page,
				},
				scope,
			);

			const data = rsp?.data;
			if (data == null || data.items.length === 0) return undefined;

			const count = previousCount + data.items.length;
			const hasMore = data.incomplete_results || data.total_count > count;

			return {
				pageInfo: {
					startCursor: `${page} ${pageSize} ${previousCount}`,
					endCursor: hasMore ? `${page + 1} ${pageSize} ${count}` : undefined,
					hasPreviousPage: data.total_count > 0 && page > 1,
					hasNextPage: hasMore,
				},
				totalCount: data.total_count,
				values: data.items.map(r => ({
					sha: r.sha,
					authorDate: new Date(r.commit.author.date).getTime(),
					committerDate: new Date(r.commit.committer?.date ?? r.commit.author.date).getTime(),
				})),
			};
		} catch (ex) {
			if (ex instanceof RequestNotFoundError) return undefined;

			throw this.handleException(ex, undefined, scope);
		}
	}

	private _enterpriseVersions = new Map<string, Version | null>();

	@trace({ args: (provider, token) => ({ provider: provider?.name, token: `<token:${token.microHash}>` }) })
	private async getEnterpriseVersion(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		options?: { baseUrl?: string },
	): Promise<Version | undefined> {
		const { accessToken } = token;
		let version = this._enterpriseVersions.get(accessToken);
		if (version != null) return version;
		if (version === null) return undefined;

		const scope = getScopedLogger();

		try {
			const rsp = await this.request(provider, token, 'GET /meta', options, scope);
			const v = (rsp?.data as unknown as { installed_version: string | null | undefined })?.installed_version;
			version = v ? fromString(v) : null;
		} catch (_ex) {
			debugger;
			version = null;
		}

		this._enterpriseVersions.set(accessToken, version);
		return version ?? undefined;
	}

	// Runs `execute`, retrying transient gateway/network failures with backoff. `retryable` gates
	// retries to idempotent reads; `signal` lets an in-flight cancellation abort the backoff wait.
	// `noGatewayRetry` fails a 502/504 at once, for a read that answers it with a cheaper request
	// rather than the same one again (see `searchPullRequestsPage`).
	private async requestWithRetries<T>(
		execute: () => Promise<T>,
		retryable: boolean,
		signal: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
		noGatewayRetry?: boolean,
	): Promise<T> {
		let attempt = 0;
		while (true) {
			try {
				return await execute();
			} catch (ex) {
				// A server failure that lands after the caller gave up reports the cancellation, not the failure: classified
				// as a server error it would spend a strike against the connection and notify for a read nobody wants.
				if (signal?.aborted && isRetryableTransientError(ex)) throw new CancellationError(ex);
				if (!retryable || attempt >= maxRequestRetries || !isRetryableTransientError(ex)) throw ex;
				if (noGatewayRetry && isGatewayTimeoutError(ex)) throw ex;

				attempt++;
				const delay = getRequestRetryDelay(attempt);
				scope?.warn(
					`Transient request failure (status ${ex.status}); retrying ${attempt}/${maxRequestRetries} in ${delay}ms`,
				);
				await this.delayWithAbort(delay, signal);
				// Bail rather than retry if we were cancelled while waiting
				if (signal?.aborted) throw new CancellationError();
			}
		}
	}

	private delayWithAbort(ms: number, signal: AbortSignal | undefined): Promise<void> {
		return new Promise<void>(resolve => {
			if (signal?.aborted) {
				resolve();
				return;
			}

			let timer: ReturnType<typeof setTimeout>;
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			timer = setTimeout(() => {
				signal?.removeEventListener('abort', onAbort);
				resolve();
			}, ms);
			signal?.addEventListener('abort', onAbort, { once: true });
		});
	}

	getIssueAssignees(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		checkPermission: boolean,
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubIssueAssigneeTarget> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubIssueAssignees(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			checkPermission,
			origin,
		);
	}

	getIssueFieldTarget(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		onUnauthorized: () => void,
	): Promise<GitHubIssueFieldTarget> {
		return readGitHubIssueFieldTarget(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized),
			input,
		);
	}

	getIssueProjectTarget(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubIssueProjectTarget> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubIssueProjectTarget(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			origin,
		);
	}

	getPullRequestProjectTarget(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestWriteTarget,
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubPullRequestProjectTarget> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubPullRequestProjectTarget(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			origin,
		);
	}

	getIssueType(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		checkPermission: boolean,
		onUnauthorized: () => void,
	): Promise<GitHubIssueTypeTarget> {
		return readGitHubIssueType(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized),
			input,
			checkPermission,
		);
	}

	getIssueLabels(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		checkPermission: boolean,
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubIssueLabelTarget> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubIssueLabels(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			checkPermission,
			origin,
		);
	}

	getIssueMilestone(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueAddress,
		ids: string[],
		checkPermission: boolean,
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubIssueMilestoneTarget> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubIssueMilestone(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			ids,
			checkPermission,
			origin,
		);
	}

	getRepositoryLabels(
		provider: Provider,
		token: GitHubTokenInfo,
		input: Pick<GitHubIssueAddress, 'owner' | 'repo'>,
		ids: string[],
		onUnauthorized: () => void,
		origin?: string,
	): Promise<GitHubRepositoryLabels> {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return readGitHubRepositoryLabels(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			input,
			ids,
		);
	}

	async getIssueTemplates(
		provider: Provider,
		token: GitHubTokenInfo,
		input: { owner: string; repo: string },
		onUnauthorized: () => void,
	): Promise<GitHubIssueTemplatesResult> {
		return readGitHubIssueTemplates(
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized),
			input,
		);
	}

	async mutateIssue(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubIssueMutation,
		options: {
			readClone?: ReadIssueClone;
			baseUrl?: string;
			isSessionCurrent?: () => Promise<boolean>;
			onUnauthorized?: () => void;
		},
	): Promise<IssueWriteResult> {
		const { baseUrl, isSessionCurrent, onUnauthorized, readClone } = options;
		return mutateGitHubIssue(
			input,
			(query, variables, intent) =>
				this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl, intent),
			{
				origin: baseUrl == null ? undefined : new URL(baseUrl).origin,
				isSessionCurrent: isSessionCurrent,
				readClone: readClone,
			},
		);
	}

	async getIssueWriteViewer(
		provider: Provider,
		token: GitHubTokenInfo,
		baseUrl: string | undefined,
		onUnauthorized: () => void,
	): Promise<string | undefined> {
		return this.getWriteViewer(provider, token, baseUrl, onUnauthorized);
	}

	async getWriteViewer(
		provider: Provider,
		token: GitHubTokenInfo,
		baseUrl: string | undefined,
		onUnauthorized: () => void,
		captureAccountId?: (id: string) => void,
	): Promise<string | undefined> {
		const result = await this.writeGraphql<{ viewer?: { id?: string; login: string } }>(
			provider,
			token,
			captureAccountId == null
				? 'query WriteViewer { viewer { login } }'
				: 'query WriteViewer { viewer { id login } }',
			{},
			onUnauthorized,
			baseUrl,
		);
		if (captureAccountId != null) {
			const id = result?.viewer?.id;
			if (typeof id !== 'string' || !id.trim() || id !== id.trim()) return undefined;

			captureAccountId(id);
		}
		return result?.viewer?.login;
	}

	getPullRequestMetadataApi(
		provider: Provider,
		token: GitHubTokenInfo,
		onUnauthorized: () => void,
		beforeDispatch: () => boolean,
		origin?: string,
	): PullRequestMetadataApi {
		const baseUrl = origin == null ? undefined : `${origin}/api/v3`;
		return {
			read: (input: GitHubPullRequestWriteTarget, ids: string[], field?: PullRequestMetadataChange['field']) =>
				readPullRequestMetadata(
					(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
					input,
					ids,
					field,
					origin,
				),
			write: (id: string, change: PullRequestMetadataChange) =>
				changePullRequestMetadata(
					(query, variables) => {
						if (!beforeDispatch()) throw new Error('GitHub pull request selection expired');

						return this.writeGraphql(
							provider,
							token,
							query,
							variables,
							onUnauthorized,
							baseUrl,
							'mutation',
						);
					},
					id,
					change,
				),
		};
	}

	async resolvePullRequestWriteTarget(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestWriteTargetQuery,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestWriteTargetResult> {
		return resolveGitHubPullRequestWriteTarget(
			input,
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			this.enterprisePullRequestWriteOptions(provider, token, baseUrl, onUnauthorized),
		);
	}

	async getPullRequestCreateCapability(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestCreateTarget,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestCreateCapabilityResult> {
		return getGitHubPullRequestCreateCapability(
			input,
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			this.enterprisePullRequestWriteOptions(provider, token, baseUrl, onUnauthorized),
		);
	}

	async writePullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestWrite,
		isSessionCurrent: () => Promise<boolean>,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestWriteResult> {
		const request = <T>(query: string, variables: RequestParameters) =>
			this.writeGraphql<T>(provider, token, query, variables, onUnauthorized, baseUrl);
		return writeGitHubPullRequest(input, {
			graphql: request,
			readBack: (query, variables) => this.writeGraphql(provider, token, query, variables, undefined, baseUrl),
			enterprise: this.enterprisePullRequestWriteOptions(provider, token, baseUrl, onUnauthorized),
			isSessionCurrent: isSessionCurrent,
			enqueue: (nodeId, headSha) => this.enqueuePullRequestForWrite(nodeId, headSha, request),
			dequeue: async nodeId => {
				const result = await this.writeGraphql<DequeuePullRequestResponse>(
					provider,
					token,
					dequeuePullRequestMutation,
					{ id: nodeId },
					onUnauthorized,
					baseUrl,
					'mutation',
				);
				return result?.dequeuePullRequest?.mergeQueueEntry?.id;
			},
		});
	}

	async getPullRequestDiff(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestDiff,
		isSessionCurrent: () => Promise<boolean>,
		onUnauthorized: () => void,
	): Promise<PullRequestDiffResult> {
		if (provider.id !== 'github') return { ok: false, reason: 'unsupported' };

		return getGitHubPullRequestDiff(
			input,
			this.reviewRequestTransport(provider, token, onUnauthorized, isSessionCurrent),
		);
	}

	async getPullRequestReviews(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestWriteTarget,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestReviewsResult> {
		if (provider.id !== 'github' && baseUrl == null) return { ok: false, reason: 'no-connection' };

		return getGitHubPullRequestReviews(
			input,
			this.reviewRequestTransport(provider, token, onUnauthorized, () => Promise.resolve(true), baseUrl),
		);
	}

	async writePullRequestReview(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestReviewWrite,
		isSessionCurrent: () => Promise<boolean>,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestReviewWriteResult> {
		if (provider.id !== 'github' && baseUrl == null) return { ok: false, reason: 'no-connection' };

		return writeGitHubPullRequestReview(
			input,
			this.reviewRequestTransport(provider, token, onUnauthorized, isSessionCurrent, baseUrl),
		);
	}

	async getPullRequestReviewRequests(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestWriteTarget,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestReviewRequestsResult> {
		if (provider.id !== 'github' && baseUrl == null) return { ok: false, reason: 'no-connection' };

		return getGitHubPullRequestReviewRequests(
			input,
			(query, variables) => this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
			baseUrl == null ? undefined : new URL(baseUrl).origin,
		);
	}

	async listPullRequestReviewRequestOptions(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestReviewRequestOptionsQuery,
		account: string,
		onUnauthorized: () => void,
		baseUrl?: string,
	): Promise<PullRequestReviewRequestOptionsResult> {
		if (provider.id !== 'github' && baseUrl == null) return { ok: false, reason: 'no-connection' };

		return listGitHubPullRequestReviewRequestOptions(
			input,
			this.reviewRequestTransport(provider, token, onUnauthorized, () => Promise.resolve(true), baseUrl),
			account,
			baseUrl == null ? undefined : new URL(baseUrl).origin,
		);
	}

	async writePullRequestReviewRequests(
		provider: Provider,
		token: GitHubTokenInfo,
		input: GitHubPullRequestReviewRequestWrite,
		isSessionCurrent: () => Promise<boolean>,
		onUnauthorized: () => void,
	): Promise<PullRequestReviewRequestWriteResult> {
		if (provider.id !== 'github') return { ok: false, reason: 'unsupported' };

		return writeGitHubPullRequestReviewRequests(
			input,
			this.reviewRequestTransport(provider, token, onUnauthorized, isSessionCurrent),
		);
	}

	private reviewRequestTransport(
		provider: Provider,
		token: GitHubTokenInfo,
		onUnauthorized: () => void,
		isSessionCurrent: () => Promise<boolean>,
		baseUrl?: string,
	): ReviewRequestTransport {
		const rest =
			(unauthorized?: () => void): ReviewRequestTransport['rest'] =>
			async (route, params) => {
				const read = route.startsWith('GET ');
				const fetch =
					!read && this.config.fetchMutation != null ? this.wrapFetch(this.config.fetchMutation) : undefined;
				const response = await this.writeRequest(
					provider,
					() =>
						this.getDefaults(token.accessToken, request)(route, {
							...params,
							...(baseUrl == null
								? { headers: { 'x-github-next-global-id': '1' } }
								: { baseUrl: baseUrl }),
							request: { redirect: 'error', ...(fetch != null && { fetch: fetch }) },
						}),
					read,
					unauthorized,
				);
				return { data: response.data as never, headers: response.headers };
			};
		return {
			graphql: (query, variables, intent) =>
				this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl, intent),
			origin: baseUrl == null ? undefined : new URL(baseUrl).origin,
			readBack: (query, variables) => this.writeGraphql(provider, token, query, variables, undefined, baseUrl),
			rest: rest(onUnauthorized),
			readBackRest: rest(),
			isSessionCurrent: isSessionCurrent,
		};
	}

	private enterprisePullRequestWriteOptions(
		provider: Provider,
		token: GitHubTokenInfo,
		baseUrl: string | undefined,
		onUnauthorized: () => void,
	): EnterprisePullRequestWriteOptions | undefined {
		if (baseUrl == null) return undefined;

		const origin = new URL(baseUrl).origin;
		return {
			origin: origin,
			readDraftSchema: () =>
				readEnterpriseDraftSchema((query, variables) =>
					this.writeGraphql(provider, token, query, variables, onUnauthorized, baseUrl),
				),
			readBranchRules: async ({ owner, repo }, branch) => {
				const rules: unknown[] = [];
				for (let page = 1; page <= 100; page++) {
					const response = await this.writeRequest(
						provider,
						() =>
							this.getDefaults(token.accessToken, request)(
								'GET /repos/{owner}/{repo}/rules/branches/{branch}',
								{
									baseUrl: baseUrl,
									owner: owner,
									repo: repo,
									branch: branch,
									page: page,
									per_page: 100,
									request: { redirect: 'error' },
								},
							),
						true,
						onUnauthorized,
					);
					if (!Array.isArray(response.data)) return undefined;

					rules.push(...response.data);
					if (!response.headers.link?.includes('rel="next"')) return rules;
				}

				return undefined;
			},
		};
	}

	private async writeGraphql<T>(
		provider: Provider,
		token: GitHubTokenInfo,
		query: string,
		variables: RequestParameters,
		onUnauthorized?: () => void,
		baseUrl?: string,
		intent?: 'mutation',
	): Promise<T> {
		const fetch =
			intent === 'mutation' && this.config.fetchMutation != null
				? this.wrapFetch(this.config.fetchMutation)
				: undefined;
		return this.writeRequest(
			provider,
			() =>
				this.getDefaults(token.accessToken, graphql)<T>(query, {
					...variables,
					...(baseUrl == null ? { headers: { 'x-github-next-global-id': '1' } } : { baseUrl: baseUrl }),
					...((baseUrl != null || intent === 'mutation') && {
						request: {
							redirect: 'error',
							...(fetch != null && { fetch: fetch }),
						},
					}),
				}),
			intent !== 'mutation' && graphqlReadQueryRegex.test(query),
			onUnauthorized,
		);
	}

	private wrapFetch(fetch: typeof this.config.fetch): typeof this.config.fetch {
		if (!this.config.isWeb) return fetch;

		return (url: string, options: { headers?: Record<string, string> }) => {
			if (options.headers != null) {
				const { 'user-agent': userAgent, ...headers } = options.headers;
				if (userAgent) {
					options.headers = headers;
				}
			}
			return fetch(url, options);
		};
	}

	private async writeRequest<T>(
		provider: Provider,
		run: () => Promise<T>,
		retryable: boolean,
		onUnauthorized: (() => void) | undefined,
	): Promise<T> {
		try {
			return await this.requestWithRetries(
				() => this.config.wrapForForcedInsecureSSL(provider.getIgnoreSSLErrors(), run),
				retryable,
				undefined,
				undefined,
			);
		} catch (ex) {
			if (ex instanceof RequestError && ex.status === 401) {
				onUnauthorized?.();
			}
			throw ex;
		}
	}

	// Inflight dedupe: identical concurrent GraphQL requests share a single promise
	// to cut redundant traffic during graph/details enrichment bursts.
	private readonly _pendingGraphQL = new Map<string, Promise<unknown>>();

	private async graphql<T>(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		query: string,
		variables: RequestParameters,
		scope: ScopedLogger | undefined,
		cancellation: AbortSignal | undefined,
		allowPartialNotFound: 'aliased',
	): Promise<AliasedGraphqlResult<T> | undefined>;
	private async graphql<T>(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		query: string,
		variables: RequestParameters,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal | undefined,
		allowPartialNotFound?: undefined,
		gatewayFailures?: 'caller' | 'final',
		optionalAliases?: readonly string[],
	): Promise<T | undefined>;
	private async graphql<T>(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		query: string,
		variables: RequestParameters,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal | undefined,
		/**
		 * Opt in to the ALIASED batch shape: on a response whose failures aren't total, returns the PARTIAL
		 * `data` together with the response's `errors` instead of throwing, so the caller can isolate one
		 * alias's failure — e.g. FORBIDDEN from an org enforcing SAML SSO the token isn't authorized for —
		 * instead of failing every alias in the request over one that refused on its own.
		 *
		 * Narrow on purpose: an error whose `path[0]` doesn't name a top-level key in the response's `data` (no
		 * `path` at all, or a global failure) still throws, classified exactly as without this flag — so auth,
		 * rate-limit and query-cost failures keep their existing handling.
		 *
		 * Only the batch reads alias, so this also leaves a server error's strike and notice to the batch, which
		 * counts them once for the whole call (see `reportRequestFailure`).
		 */
		allowPartialNotFound?: 'aliased',
		/**
		 * Fails a 502/504 at once instead of retrying it unchanged, for a read that answers it with a cheaper request.
		 * `'caller'` also leaves it unclassified (no strike, no notice), since the caller may yet recover; `'final'`
		 * classifies it like any failure, for the request the caller gives up after. Classified here rather than by
		 * the caller, so identical concurrent requests sharing this one report its failure once. Every other failure is
		 * retried and classified as usual.
		 */
		gatewayFailures?: 'caller' | 'final',
		optionalAliases?: readonly string[],
	): Promise<T | AliasedGraphqlResult<T> | undefined> {
		const { accessToken, ...tokenInfo } = token;
		const readQuery = graphqlReadQueryRegex.test(query);
		const dedupable = readQuery && cancellation == null && variables?.request == null;
		let dedupeKey: string | undefined;
		if (dedupable) {
			try {
				// The modes are part of the key: `'aliased'` resolves to a different shape than a plain read, and a read
				// that fails its gateway failures at once rejects where another would retry.
				dedupeKey = JSON.stringify([
					accessToken,
					token.connectionId,
					provider?.id,
					allowPartialNotFound,
					gatewayFailures,
					optionalAliases,
					query,
					variables,
				]);
			} catch {
				// Non-serializable variable (BigInt, function, circular ref) — fall through to direct exec.
				dedupeKey = undefined;
			}
			if (dedupeKey != null) {
				const inflight = this._pendingGraphQL.get(dedupeKey);
				if (inflight != null) return inflight as Promise<T | AliasedGraphqlResult<T> | undefined>;
			}
		}

		const run = async (): Promise<T | AliasedGraphqlResult<T> | undefined> => {
			try {
				if (cancellation != null) {
					if (cancellation.aborted) throw new CancellationError();

					variables = {
						...variables,
						request: { ...variables?.request, signal: cancellation },
					};
				}

				const data = await this.requestWithRetries<T>(
					() =>
						this.config.wrapForForcedInsecureSSL(provider?.getIgnoreSSLErrors() ?? false, async () => {
							const capture = createReadCapture();
							try {
								return captureReadNodes(
									await this.getDefaults(accessToken, graphql)(query, variables),
									capture,
								);
							} catch (ex) {
								if (ex instanceof GraphqlResponseError) {
									captureReadNodes(ex.data, capture);
								}
								throw ex;
							}
						}),
					readQuery,
					cancellation,
					scope,
					gatewayFailures != null,
				);

				// `'aliased'` always returns the {data, errors} shape, even on a clean response with no errors,
				// so the caller has one shape to branch on instead of a separate success case.
				return allowPartialNotFound === 'aliased' ? { data: data, errors: [] } : data;
			} catch (ex) {
				if (ex instanceof GraphqlResponseError) {
					// Throttling is a fact about the whole request, so it wins over whichever error happens to be first,
					// and over an alias it happens to name. GitHub answers 200 + `RATE_LIMIT` (code `graphql_rate_limit`)
					// when the primary limit is exhausted.
					if (ex.errors?.some(e => e.type === 'RATE_LIMIT' || e.type === 'RATE_LIMITED')) {
						let resetAt: number | undefined;

						const reset = ex.headers?.['x-ratelimit-reset'];
						if (reset != null) {
							resetAt = parseInt(reset, 10);
							if (Number.isNaN(resetAt)) {
								resetAt = undefined;
							}
						}

						throw new RequestRateLimitError(ex, accessToken, resetAt);
					}

					if (
						optionalAliases?.length &&
						ex.data != null &&
						ex.errors?.length &&
						ex.errors.every(e => e.path?.[0] != null && optionalAliases.includes(e.path[0]))
					) {
						return ex.data as T;
					}

					if (
						allowPartialNotFound === 'aliased' &&
						ex.data != null &&
						ex.errors != null &&
						ex.errors.length > 0
					) {
						// Every alias-scoped error's `path[0]` names a top-level key in `ex.data` — these queries
						// have no other top-level fields. An error with no `path`, or naming something outside
						// `data` (bad credentials, query-cost errors), isn't alias-scoped and falls through to the
						// whole-request classification below, unchanged.
						const aliasScoped = ex.errors.every(
							e => e.path != null && e.path.length > 0 && e.path[0] in (ex.data as object),
						);
						if (aliasScoped) return { data: ex.data as T, errors: ex.errors };
					}

					switch (ex.errors?.[0]?.type) {
						case 'NOT_FOUND':
							throw new RequestNotFoundError(ex);
						case 'FORBIDDEN':
							throw new AuthenticationError(tokenInfo, AuthenticationErrorReason.Forbidden, ex);
					}

					if (Logger.isDebugging) {
						this.config.onDebugError?.(`GitHub request failed: ${ex.errors?.[0]?.message ?? ex.message}`);
					}
				} else if (gatewayFailures === 'caller' && isGatewayTimeoutError(ex)) {
					// The caller's to answer; classified here, it would count against the connection and notify for a
					// failure the caller may yet recover from.
				} else if (ex instanceof RequestError || ex.name === 'AbortError') {
					this.handleRequestError(provider, token, ex, scope, allowPartialNotFound === 'aliased');
				} else if (Logger.isDebugging) {
					this.config.onDebugError?.(`GitHub request failed: ${ex.message}`);
				}

				throw ex;
			}
		};

		if (dedupeKey == null) return run();

		const promise = run();
		this._pendingGraphQL.set(dedupeKey, promise);
		// Clear from the inflight map once the promise settles — successes and failures both
		// clear, so failed requests don't poison subsequent retries. Use `then(cleanup, cleanup)`
		// rather than `finally` so a rejected request doesn't spawn an orphaned (unhandled) promise;
		// the real caller still receives the rejection via the returned `promise`.
		const cleanup = () => {
			if (this._pendingGraphQL.get(dedupeKey) === promise) {
				this._pendingGraphQL.delete(dedupeKey);
			}
		};
		promise.then(cleanup, cleanup);
		return promise;
	}

	private async request<R extends keyof Endpoints>(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		route: R,
		options: (Endpoints[R]['parameters'] & RequestParameters) | undefined,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal | undefined,
		deferFailure?: boolean,
	): Promise<Endpoints[R]['response']> {
		return (await this.requestCore(
			provider,
			token,
			route,
			options,
			scope,
			cancellation,
			deferFailure,
		)) as Endpoints[R]['response'];
	}

	/**
	 * REST call for routes `@octokit/types` doesn't describe yet — currently the stacked-pull-request
	 * merge APIs, which are in public preview and absent from the generated endpoint map. Prefer
	 * `request` for anything typed.
	 */
	private async requestPreview<T>(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		route: string,
		options: RequestParameters | undefined,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal | undefined,
	): Promise<T> {
		return (await this.requestCore(provider, token, route, options, scope, cancellation)) as T;
	}

	private async requestCore(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		route: string,
		options: RequestParameters | undefined,
		scope: ScopedLogger | undefined,
		cancellation?: AbortSignal | undefined,
		deferFailure?: boolean,
	): Promise<unknown> {
		const { accessToken } = token;
		try {
			let signal: AbortSignal | undefined;
			if (cancellation != null) {
				if (cancellation.aborted) throw new CancellationError();

				signal = cancellation;
				options = { ...options, request: { ...options?.request, signal: signal } };
			}

			// Retry transient gateway/network failures on idempotent reads only
			const method = route.split(' ', 1)[0].toUpperCase();
			const retryable = method === 'GET' || method === 'HEAD';
			return await this.requestWithRetries(
				() =>
					this.config.wrapForForcedInsecureSSL(provider?.getIgnoreSSLErrors() ?? false, () =>
						this.getDefaults(accessToken, request)(route, options),
					),
				retryable,
				signal,
				scope,
			);
		} catch (ex) {
			if (ex instanceof RequestError || ex.name === 'AbortError') {
				this.handleRequestError(provider, token, ex, scope, deferFailure);
			} else if (Logger.isDebugging) {
				this.config.onDebugError?.(`GitHub request failed: ${ex.message}`);
			}

			throw ex;
		}
	}

	private _defaults = new Map<typeof request | typeof graphql, Map<string, typeof request | typeof graphql>>();
	private getDefaults(token: string, rqst: typeof request): typeof request;
	private getDefaults(token: string, gql: typeof graphql): typeof graphql;
	private getDefaults(
		token: string,
		requestOrGraphQL: typeof request | typeof graphql,
	): typeof request | typeof graphql {
		let map = this._defaults.get(requestOrGraphQL);
		if (map == null) {
			map = new Map();
			this._defaults.set(requestOrGraphQL, map);
		}

		let defaults = map.get(token);
		if (defaults == null) {
			defaults = requestOrGraphQL.defaults({
				headers: {
					authorization: `token ${token}`,
				},
				request: {
					fetch: this.wrapFetch(this.config.fetch),
					hook:
						Logger.enabled('trace') || Logger.isDebugging
							? async (rqst: typeof request, options: any) => {
									const sw = maybeStopWatch(`[GITHUB] ${options.method} ${options.url}`, {
										log: { onlyExit: true },
									});
									try {
										return await rqst(options);
									} finally {
										let message;
										try {
											if (typeof options.query === 'string') {
												const match = /(^[^({\n]+)/.exec(options.query);
												message = ` ${match?.[1].trim() ?? options.query}`;
											}
										} catch {}
										sw?.stop({ message: message });
									}
								}
							: undefined,
				},
			});
			map.set(token, defaults);
		}

		return defaults;
	}

	private handleRequestError(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		ex: RequestError | (Error & { name: 'AbortError' }),
		scope: ScopedLogger | undefined,
		deferFailure: boolean | undefined,
	): void {
		if (ex.name === 'AbortError') throw toCancellationError(ex);

		const { accessToken, ...tokenInfo } = token;
		switch (ex.status) {
			case 404: // Not found
			case 410: // Gone
			case 422: // Unprocessable Entity
				throw new RequestNotFoundError(ex);
			case 429: // Too Many Requests
				// GitHub returns "a `403` or `429` response" for BOTH its primary and secondary rate limits
				// (docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). 429 is unambiguous —
				// unlike 403, it is never a permission failure — so it needs no message check.
				throw new RequestRateLimitError(ex, accessToken, rateLimitResetAt(ex));
			case 401: // Unauthorized
				throw new AuthenticationError(tokenInfo, AuthenticationErrorReason.Unauthorized, ex);
			case 403: // Forbidden
				// The other status the rate limits arrive on, but 403 is also a plain permission failure, so here
				// the message is the discriminant.
				if (ex.message.includes('rate limit')) {
					throw new RequestRateLimitError(ex, accessToken, rateLimitResetAt(ex));
				}
				throw new AuthenticationError(tokenInfo, AuthenticationErrorReason.Forbidden, ex);
			case 500: // Internal Server Error
				scope?.error(ex);
				if (ex.response != null) {
					reportRequestFailure(
						provider,
						ex,
						() =>
							this.config.onRequestError?.(
								provider,
								provider == null || provider.id === 'github'
									? l10n.t(
											'{0} failed to respond and might be experiencing issues. Please visit the [GitHub status page](https://githubstatus.com) for more information.',
											provider?.name ?? 'GitHub',
										)
									: l10n.t('{0} failed to respond and might be experiencing issues.', provider.name),
							),
						deferFailure,
						token.connectionId,
					);
				}
				return;
			case 502: // Bad Gateway
				scope?.error(ex);
				// GitHub seems to return this status code for timeouts
				if (ex.message.includes('timeout')) {
					reportRequestFailure(
						provider,
						ex,
						() => this.config.onRequestError?.(provider, `${provider?.name ?? 'GitHub'} request timed out`),
						deferFailure,
						token.connectionId,
					);
					return;
				}
				break;
			case 503: // Service Unavailable
				scope?.error(ex);
				reportRequestFailure(
					provider,
					ex,
					() =>
						this.config.onRequestError?.(
							provider,
							provider == null || provider.id === 'github'
								? l10n.t(
										'{0} failed to respond and might be experiencing issues. Please visit the [GitHub status page](https://githubstatus.com) for more information.',
										provider?.name ?? 'GitHub',
									)
								: l10n.t('{0} failed to respond and might be experiencing issues.', provider.name),
						),
					deferFailure,
					token.connectionId,
				);
				return;
			default:
				if (ex.status >= 400 && ex.status < 500) throw new RequestClientError(ex);
				break;
		}

		scope?.error(ex);
		if (Logger.isDebugging) {
			this.config.onDebugError?.(
				`GitHub request failed: ${(ex.response as any)?.errors?.[0]?.message ?? ex.message}`,
			);
		}
	}

	private handleException(
		ex: Error,
		provider: Provider | undefined,
		scope: ScopedLogger | undefined,
		silent?: boolean,
	): Error {
		scope?.error(ex);
		// debugger;

		if (ex instanceof AuthenticationError && !silent) {
			void this.showAuthenticationErrorMessage(ex, provider);
		}
		return ex;
	}

	private async showAuthenticationErrorMessage(ex: AuthenticationError, provider: Provider | undefined) {
		if (ex.reason === AuthenticationErrorReason.Unauthorized || ex.reason === AuthenticationErrorReason.Forbidden) {
			const reauthenticated = await this.config.onAuthenticationFailure?.(ex, provider);
			if (reauthenticated) {
				this.resetCaches();
				this._onDidReauthenticate.fire();
			}
		}
	}

	private async createEnterpriseAvatarUrl(
		provider: Provider | undefined,
		token: GitHubTokenInfo,
		baseUrl: string,
		email: string,
		avatarSize: number | undefined,
	): Promise<string | undefined> {
		avatarSize = avatarSize ?? 16;
		const { accessToken } = token;

		const version = await this.getEnterpriseVersion(provider, token, { baseUrl: baseUrl });
		if (satisfies(version, '>= 3.0.0')) {
			let url: string | undefined;

			const parts = getGitHubNoReplyAddressParts(email);
			if (parts != null) {
				if (parseUri(baseUrl).authority === parts.authority) {
					if (parts.userId != null) {
						url = `${baseUrl}/enterprise/avatars/u/${encodeURIComponent(parts.userId)}?s=${avatarSize}`;
					} else if (parts.login != null) {
						url = `${baseUrl}/enterprise/avatars/${encodeURIComponent(parts.login)}?s=${avatarSize}`;
					}
				}
			}

			url ??= `${baseUrl}/enterprise/avatars/u/e?email=${encodeURIComponent(email)}&s=${avatarSize}`;

			const configFetch = this.config.fetch;
			const rsp = await this.config.wrapForForcedInsecureSSL(provider?.getIgnoreSSLErrors() ?? false, () =>
				configFetch(url, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }),
			);

			if (rsp.ok) {
				const data = base64(new Uint8Array(await rsp.arrayBuffer()));
				const mimeType = rsp.headers.get('content-type');
				return `data:${mimeType};base64,${data}`;
			}
		}

		// The /u/e endpoint automatically falls back to gravatar if not found
		return `https://avatars.githubusercontent.com/u/e?email=${encodeURIComponent(email)}&s=${avatarSize}`;
	}

	/**
	 * One page of the current user's pull requests, filtered by state and optionally by an explicit
	 * relationship qualifier. Backs the PR sweeps, which drain it page by page.
	 *
	 * Ordering is part of the contract, not an option: always `sort:updated` (most recently updated first), which is
	 * {@link searchPullRequestsPage}'s DEFAULT rather than its only order — that read takes a `criteria.sort`, this
	 * one does not, because a sweep's recency window is what its page budget is defined against. A caller that stops
	 * before `hasMore` clears — every sweep with a
	 * page budget — therefore retains a well-defined recency window instead of an arbitrary slice of GitHub's
	 * relevance ranking.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchMyPullRequestsPage(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			search?: string;
			user?: string;
			repos?: string[];
			baseUrl?: string;
			avatarSize?: number;
			silent?: boolean;
			state?: PullRequestStateFilter;
			cursor?: string;
			/**
			 * Uses the lightweight PR fragment while retaining identity, body, author, repository, and branch refs.
			 * Intended for aggregate/list surfaces that do not consume review, check, or diff statistics.
			 */
			summary?: boolean;
			/**
			 * Adds GitHub's provider-native `involves:@me` relationship. Disable when `search` already carries
			 * an explicit relationship qualifier such as `author:@me` or `review-requested:@me`.
			 */
			includeDefaultInvolvement?: boolean;
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<{ values: PullRequest[]; cursor?: string; hasMore: boolean; truncated: boolean; totalCount?: number }> {
		const scope = getScopedLogger();
		// The page follows the projection rather than being a separate decision: the full fragment is what GitHub
		// rejects at 100 nodes (see `defaultPullRequestSearchPageSize`), so every read that selects it pages at the
		// reduced size, and only the lite shape asks for the maximum. A caller that wants a whole list pages for it
		// — see `searchMyPullRequests`.
		const configuredLimit = this.config.getLaunchpadQueryLimit?.() ?? maxPullRequestSearchPageSize;
		const limit = Math.min(
			options?.summary === true ? maxPullRequestSearchPageSize : defaultPullRequestSearchPageSize,
			configuredLimit,
		);

		try {
			interface SearchResult {
				search: {
					issueCount: number;
					pageInfo: {
						endCursor?: string | null;
						hasNextPage: boolean;
					};
					nodes: GitHubPullRequest[];
				};
			}

			const query = `query searchMyPullRequests(
		$search: String!
		$cursor: String
		$avatarSize: Int
	) {
		search(first: ${limit}, after: $cursor, query: $search, type: ISSUE) {
			issueCount
			pageInfo {
				endCursor
				hasNextPage
			}
			nodes {
				...on PullRequest {
					${options?.summary ? gqlPullRequestLiteFragment : gqlPullRequestFragment}
					${gqlPullRequestStackFragmentFor(options)}
					${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}
					${gqlPullRequestMergeQueueFragmentFor(options, this.config)}
				}
			}
		}
	}`;

			let search = options?.search?.trim() ?? '';

			if (options?.user) {
				search += ` user:${options.user}`;
			}

			if (options?.repos?.length) {
				search += ` repo:${options.repos.join(' repo:')}`;
			}

			const ignoredRepos = this.config.getLaunchpadIgnoredRepositories?.() ?? [];
			if (ignoredRepos.length) {
				search += ` -repo:${ignoredRepos.join(' -repo:')}`;
			}

			const enabledOrgs = this.config.getLaunchpadIncludedOrganizations?.() ?? [];
			if (enabledOrgs.length) {
				search += ` org:${enabledOrgs.join(' org:')}`;
			} else {
				const ignoredOrgs = this.config.getLaunchpadIgnoredOrganizations?.() ?? [];
				if (ignoredOrgs.length) {
					search += ` -org:${ignoredOrgs.join(' -org:')}`;
				}
			}

			const stateQualifier =
				options?.state === 'closed'
					? 'is:closed is:unmerged'
					: options?.state === 'merged'
						? 'is:merged'
						: options?.state === 'all'
							? ''
							: 'is:open';

			const relationshipQualifier =
				options?.includeDefaultInvolvement === false
					? 'is:pr archived:false'
					: 'is:pr involves:@me archived:false';
			// Ordering is part of the contract, not an option — same as `searchPullRequestsPage`. Without it
			// GitHub answers in `best-match` (relevance) order, so any result set the caller stops short of
			// draining is an arbitrary sample rather than "the N most recent": which rows land inside a page
			// budget can then shift with GitHub's ranking even when nothing changed upstream. Consumers that
			// cap the walk depend on this to make their window deterministic and time-bounded.
			const rsp = await this.graphql<SearchResult>(
				provider,
				token,
				query,
				{
					search: [stateQualifier, relationshipQualifier, search, 'sort:updated']
						.filter(Boolean)
						.join(' ')
						.trim(),
					cursor: options?.cursor,
					baseUrl: options?.baseUrl,
					avatarSize: options?.avatarSize,
				},
				scope,
				cancellation,
			);
			if (rsp == null) return { values: [], hasMore: false, truncated: false };

			const results: PullRequest[] = rsp.search.nodes.map(pr =>
				options?.summary
					? fromGitHubPullRequestLite(pr, provider, 'search-summary')
					: fromGitHubPullRequest(pr, provider, 'search'),
			);
			return {
				values: results,
				cursor: rsp.search.pageInfo.endCursor ?? undefined,
				hasMore: rsp.search.pageInfo.hasNextPage,
				truncated: rsp.search.issueCount > githubSearchResultLimit && !rsp.search.pageInfo.hasNextPage,
				totalCount: rsp.search.issueCount,
			};
		} catch (ex) {
			throw this.handleException(ex, provider, scope, options?.silent);
		}
	}

	/**
	 * The whole list rather than a page: this read has no cursor to hand back (its `IntegrationResult<T[]>` return
	 * has no paging channel at all), so it drains up to {@link maxMyPullRequestSearchPages} pages itself.
	 *
	 * Draining instead of taking one page is what lets the full projection page at the reduced size everywhere
	 * (see the `limit` in {@link searchMyPullRequestsPage}): a single page would otherwise have to ask for 100
	 * nodes of the selection GitHub rejects at that size, purely because this caller cannot resume. Ordering is
	 * `sort:updated`, so the pages compose into a defined window rather than a shifting relevance ranking, and the
	 * drain stops as soon as GitHub reports no next page.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchMyPullRequests(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			search?: string;
			user?: string;
			repos?: string[];
			baseUrl?: string;
			avatarSize?: number;
			silent?: boolean;
			state?: PullRequestStateFilter;
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest[]> {
		const values: PullRequest[] = [];
		// The searches behind one page can overlap (a PR can be authored by and review-requested from the same
		// user), and a later page can repeat a row an earlier one already served if the PR was updated mid-drain.
		const seen = new Set<string>();
		let cursor: string | undefined;

		for (let page = 0; page < maxMyPullRequestSearchPages; page++) {
			const result = await this.searchMyPullRequestsPage(
				provider,
				token,
				{ ...options, cursor: cursor },
				cancellation,
			);
			for (const pr of result.values) {
				if (seen.has(pr.url)) continue;

				seen.add(pr.url);
				values.push(pr);
			}

			// A missing or repeated cursor with `hasMore` would loop on the same page forever.
			if (!result.hasMore || result.cursor == null || result.cursor === cursor) break;

			cursor = result.cursor;
		}

		return values;
	}

	/**
	 * The current user's issues: authored ∪ assigned ∪ mentioned, each its own aliased search behind one composite
	 * cursor. Bound to `@me` by construction, unlike {@link searchIssuesPage}.
	 *
	 * Ordering is OPT-IN here, and that asymmetry with {@link searchIssuesPage} is deliberate: this read has never
	 * requested a sort, so GitHub has always answered it in relevance order. Emitting a default would change which
	 * issues its already-shipped consumers see, so an omitted `sort` still emits no `sort:` qualifier at all and
	 * keeps today's result. Pass one to get a defined order — which is also what makes a page budget meaningful,
	 * since relevance ranking can shift under an unchanged upstream.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchMyIssues(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			search?: string;
			user?: string;
			repos?: string[];
			baseUrl?: string;
			avatarSize?: number;
			includeBody?: boolean;
			includeAllAssignees?: boolean;
			cursor?: string;
			/** Per aliased search, not per page: a full union page holds up to `3 × pageSize` nodes. Capped at 100. */
			pageSize?: number;
			/** Requested order. Omitted leaves GitHub's relevance order, which is what this read has always served. */
			sort?: IssueSorting;
			/**
			 * Which of the three "my issues" searches to run. Omitted runs all three (GitHub's own definition of
			 * "mine": authored ∪ assigned ∪ mentioned). Supplied, only the `true` ones run — so a caller wanting
			 * `assignee:@me` parity asks for `{ assigned: true }` instead of filtering the union client-side (which
			 * can't work: the dropped items still counted toward this page, so `hasMore`/`cursor` would describe a
			 * different result set than `values`).
			 *
			 * At least one must be `true`; an all-`false` set reads nothing rather than silently widening back to
			 * the union. The facade never sends one (an empty filter set means "unfiltered" there).
			 */
			categories?: { authored?: boolean; assigned?: boolean; mentioned?: boolean };
		},
		cancellation?: AbortSignal,
	): Promise<AliasedIssueSearchResult | undefined> {
		let search = options?.search?.trim() ?? '';

		if (options?.user) {
			search += ` user:${options.user}`;
		}

		if (options?.repos != null && options.repos.length > 0) {
			const repo = '  repo:';
			search += `${repo}${options.repos.join(repo)}`;
		}

		// A requested sort goes through the same table `searchIssuesPage` uses, so the two GitHub issue reads can't
		// diverge the first time a key is added. Omitted appends nothing — see this method's contract above.
		const sortQualifier = toGitHubIssueSortQualifier(options?.sort);
		const baseFilters = ['type:issue is:open archived:false', sortQualifier].filter(Boolean).join(' ');
		// `includeAllAssignees` broadens the assigned category from "assigned to me" to "assigned to anyone"
		// (`assignee:*` is GitHub's has-any-assignee qualifier). Authored/mentioned stay bound to `@me` — they're
		// user-relative by definition, so an all-assignees read still only surfaces the current user's authored
		// and mentioned issues plus every assigned-to-anyone issue.
		//
		// NOTE: `assignee:*` requires a SCOPE to be meaningful, but any scope will do — one repository, several,
		// or an org (measured: `repo:a repo:b … assignee:*` returns exactly the sum of the two per-repo counts).
		// It is only the UNSCOPED form that is meaningless, matching millions of issues across all of GitHub, so
		// callers must supply `repos` (or an org qualifier via `search`); the facade refuses the unscoped case.
		const assignedQualifier = options?.includeAllAssignees ? 'assignee:*' : 'assignee:@me';

		// A category is read when the caller asked for it AND it hasn't been exhausted (a `null` cursor slot,
		// which `searchIssuesByAlias` maintains). An excluded category needs no cursor bookkeeping: a missing
		// response category reads back as `null`, so it stays excluded across continuations on its own.
		const categories = options?.categories;
		const requested = {
			authored: categories?.authored ?? categories == null,
			assigned: categories?.assigned ?? categories == null,
			mentioned: categories?.mentioned ?? categories == null,
		};

		// Two things are fixed here rather than incidental:
		// - the alias names are this read's persisted cursor keys, so they can't be renamed;
		// - the ORDER is assigned → mentioned → authored, which is the order the union is emitted in and, because
		//   the dedupe keeps the first occurrence of a url, also the precedence between the three. An issue that
		//   is both assigned to and authored by the user surfaces as the assigned one.
		// The per-alias ceiling-slide bound a prior page sealed. Applied HERE because this method owns its query
		// text: without it the bound would be recorded and never honoured, so the continuation would re-issue the
		// unbounded query, serve the same first 1.000, and have every one of them filtered out as already-seen —
		// a page of nothing, repeated until the walk gave up (measured: 20 requests to do 10 requests' work).
		const bound = this.parseSlidesFromCursor(options?.cursor);
		const searches: AliasedIssueSearch[] = [];
		if (requested.assigned) {
			searches.push({
				alias: 'assigned',
				query: `${search} ${baseFilters} ${assignedQualifier} ${bound('assigned') ?? ''}`.trim(),
			});
		}
		if (requested.mentioned) {
			searches.push({
				alias: 'mentioned',
				query: `${search} ${baseFilters} mentions:@me ${bound('mentioned') ?? ''}`.trim(),
			});
		}
		if (requested.authored) {
			searches.push({
				alias: 'authored',
				query: `${search} ${baseFilters} author:@me ${bound('authored') ?? ''}`.trim(),
			});
		}

		// Field by field, like `searchIssuesPage`: `options` also carries `repos`/`includeAllAssignees`/`categories`,
		// already folded into `searches[].query` above and undeclared by the callee.
		return this.searchIssuesByAlias(
			provider,
			token,
			searches,
			{
				baseUrl: options?.baseUrl,
				avatarSize: options?.avatarSize,
				includeBody: options?.includeBody,
				cursor: options?.cursor,
				pageSize: options?.pageSize,
				sort: options?.sort,
				// This read emitted no `sort:` qualifier at all before ordering existed, so a cursor with no
				// recorded key came out of a relevance-ordered walk.
				legacySort: unsortedCursorSort,
				projection: 'account',
			},
			cancellation,
		);
	}

	/**
	 * The filtered issue search: issues matching structured criteria over a repository/org scope, with no forced
	 * relationship to the current user. The issue counterpart of {@link searchMyPullRequestsPage}, and distinct
	 * from {@link searchMyIssues}, which is permanently bound to `@me`.
	 *
	 * Ordering is `criteria.sort`, defaulting to most-recently-updated-first — the order this read served before
	 * ordering was an option, so an omitted `sort` emits the identical query. What is NOT optional is that SOME
	 * order is always requested: without one GitHub answers in relevance order, and at the result ceiling that
	 * makes which rows are reachable a function of GitHub's ranking rather than of the request. A key GitHub can't
	 * express (`closed`, `priority`, …) is refused by the facade before the request, not silently downgraded.
	 *
	 * With more than one relationship the page is a UNION of several searches, each ordered by the provider; the
	 * merged page is re-sorted here so the whole page honors the requested key. Across pages the order is still
	 * per-alias — see {@link searchIssuesByAlias}. Note a union can also serve the same issue on two pages when
	 * its relationships OVERLAP (an issue both authored by and assigned to the user sits at different depths in
	 * the two), which predates the ceiling slide and is a property of unioning independent walks: measured at 50
	 * repeats over 450 issues with no ceiling involved. Dedupe by url if that matters to the surface.
	 *
	 * GitHub's per-query result ceiling is NOT terminal here: an alias that runs out of pages while capped
	 * continues bounded to the far side of its own last item, which is a fresh query with a fresh budget. Bounded
	 * per alias, since they exhaust independently. Only a ceiling an alias cannot slide past (a sort key with no
	 * usable range qualifier) is reported as an omission.
	 *
	 * Each requested relationship becomes its own aliased search, unioned and deduped by url; with none, a single
	 * search runs over the scope alone. `criteria.text` and the other free-form values are sanitized so user input
	 * cannot inject a qualifier and re-scope the search — see {@link toGitHubIssueSearchQualifiers}.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchIssuesPage(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			repos?: string[];
			org?: string;
			criteria?: IssueSearchCriteria;
			baseUrl?: string;
			avatarSize?: number;
			includeBody?: boolean;
			cursor?: string;
			pageSize?: number;
		},
		cancellation?: AbortSignal,
	): Promise<AliasedIssueSearchResult | undefined> {
		// Resolved once: the emitted qualifier, the merged page's comparator and the cursor's fingerprint must all
		// be the same key, which is what `effectiveIssueSort` exists to guarantee.
		const sort = effectiveIssueSort(options?.criteria?.sort);
		const base = [
			...toGitHubIssueSearchScopeQualifiers(options?.org, options?.repos),
			...toGitHubIssueSearchQualifiers(options?.criteria, sort),
		].join(' ');
		// A cursor from a walk that already slid past the ceiling carries the bound each alias slid to, and the
		// query has to be rebuilt with it or that alias would restart at the top and re-serve its first 1.000.
		// PER ALIAS, because they slide independently: one bound shared across them would sit below where an
		// early-finishing alias stopped and re-serve everything it had already delivered.
		const bound = this.parseSlidesFromCursor(options?.cursor);

		// One aliased search per relationship, OR-ed by union. They can't be one query: GitHub AND-s qualifiers,
		// so `author:@me assignee:@me` would return the intersection — issues the user both opened and is assigned
		// to — instead of either set. With no relationship the scope + criteria are already the whole query.
		const relationships = options?.criteria?.relationships;
		const searches: AliasedIssueSearch[] = relationships?.length
			? relationships.map(r => {
					const { alias, qualifier } = gitHubIssueSearchRelationships[r];
					return { alias: alias, query: `${base} ${qualifier} ${bound(alias) ?? ''}`.trim() };
				})
			: [{ alias: 'matched', query: `${base} ${bound('matched') ?? ''}`.trim() }];

		// Forwarded field by field rather than spread: `options` also carries `repos`/`org`/`criteria`, which are
		// already baked into `searches[].query` above and which the callee declares nothing about. `sort` is the
		// EFFECTIVE key, since the merged page and the cursor's fingerprint must both use the one the query used.
		return this.searchIssuesByAlias(
			provider,
			token,
			searches,
			{
				baseUrl: options?.baseUrl,
				avatarSize: options?.avatarSize,
				includeBody: options?.includeBody,
				cursor: options?.cursor,
				pageSize: options?.pageSize,
				sort: sort,
				// This read has always emitted `sort:updated`, which is `defaultIssueSort` — so a cursor with no
				// recorded key came out of a walk under exactly that key, and only a caller asking for a
				// different one has to restart.
				legacySort: defaultIssueSort,
				projection: 'search',
			},
			cancellation,
		);
	}

	/**
	 * Reads back the per-alias ceiling-slide bounds a prior page sealed into its cursor.
	 *
	 * Each value is validated against the EXACT shape {@link toGitHubIssueSearchSlideQualifier} emits, not merely
	 * checked for being a string. A cursor is caller-supplied data on a round trip, so an unvalidated value here
	 * would be a qualifier of someone else's choosing appended to the search: `org:evil-corp` in a cursor would
	 * re-scope the read. Anything unrecognized yields no bound, which restarts that alias at the top — a repeated
	 * page, which is the safe failure.
	 */
	private parseSlidesFromCursor(cursor: string | undefined): (alias: string) => string | undefined {
		let parsed: Record<string, unknown> | undefined;
		if (cursor != null) {
			try {
				parsed = JSON.parse(cursor) as Record<string, unknown>;
			} catch {}
		}

		return alias => {
			const slide = parsed?.[`slide:${alias}`];
			return typeof slide === 'string' &&
				/^(?:created|updated):(?:<=|>=)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(slide)
				? slide
				: undefined;
		};
	}

	/**
	 * Counts issues for several scopes in ONE request, transferring no issues at all — each scope is an aliased
	 * `search` selecting only `issueCount`, with `first: 0` so no nodes are fetched.
	 *
	 * This is what makes a "this will fetch ~N issues" preview affordable: measured against the live API, 30
	 * aliased counts cost a single rate-limit point. It is still a network request per chunk, so a caller is
	 * expected to debounce and cache.
	 *
	 * Returns counts positionally — one per input scope, same order — because a caller-supplied key must never
	 * reach the GraphQL document (it would break it); the aliases are generated. `undefined` in a slot means the
	 * response omitted that alias, which the caller reports as "not counted" rather than as zero.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async countIssues(
		provider: Provider,
		token: GitHubTokenInfo,
		scopes: readonly { repos?: string[]; org?: string; criteria?: IssueSearchCriteria }[],
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<(number | undefined)[]> {
		const scope = getScopedLogger();
		if (scopes.length === 0) return [];

		const queries = scopes.map(s => {
			// The same resolved key the search would use, so the count previews the query it previews. Ordering
			// cannot change a total, but emitting a DIFFERENT qualifier string than the search does would break the
			// parity this probe is for.
			const qualifiers = [
				...toGitHubIssueSearchScopeQualifiers(s.org, s.repos),
				...toGitHubIssueSearchQualifiers(s.criteria, effectiveIssueSort(s.criteria?.sort)),
			];

			// A relationship set is OR-ed across searches, which a single count can't express — the facade splits
			// such a scope into one count per relationship before calling, so at most one is present here.
			const relationship = s.criteria?.relationships?.[0];
			if (relationship != null) {
				qualifiers.push(gitHubIssueSearchRelationships[relationship].qualifier);
			}
			return qualifiers.join(' ');
		});

		// Aliases are positional and generated (`s0`, `s1`, …): a caller's key is arbitrary text and would break
		// the document, so the caller maps results back by index.
		const params = queries.map((_, i) => `$q${i}: String!`).join('\n\t\t\t\t');
		// `first: 0` is what makes this cheap — `issueCount` alone, no nodes over the wire.
		const fields = queries
			.map((_, i) => `s${i}: search(query: $q${i}, type: ISSUE, first: 0) { issueCount }`)
			.join('\n\t\t\t\t');
		const query = `query countIssues(
				${params}
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = { baseUrl: options?.baseUrl };
		queries.forEach((q, i) => {
			variables[`q${i}`] = q;
		});

		try {
			const rsp = await this.graphql<Record<string, { issueCount?: number } | undefined>>(
				provider,
				token,
				query,
				variables,
				scope,
				cancellation,
			);
			if (rsp == null) return queries.map(() => undefined);

			return queries.map((_, i) => rsp[`s${i}`]?.issueCount);
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Resolves several issues BY COORDINATE — `(owner, repo, number)` — in one request, via aliased `repository`
	 * fields rather than aliased searches.
	 *
	 * Aliasing the point read rather than {@link searchIssuesByAlias} is the whole design, and each difference
	 * matters to the caller this exists for (correlating a branch name to the issue it references):
	 * - it resolves by EXACT NUMBER, where a search answers a relevance question;
	 * - no result ceiling applies, so there is no partial window to reason about;
	 * - and a null is a PROVEN ABSENCE rather than "not found within a page budget", which is what makes a miss
	 *   cacheable. That last one is the point: a caller that cannot prove absence re-walks its budget forever.
	 *
	 * Returns POSITIONALLY — one slot per input coordinate, in order — for the same reason {@link countIssues}
	 * does: a caller's key is arbitrary text and would break the GraphQL document, so the aliases are generated
	 * and the caller maps back by index. A `fulfilled` slot with `undefined` means the issue does not exist (or
	 * is not visible to this token) — a PROVEN ABSENCE. A `rejected` slot means only THAT target failed — e.g. an
	 * org enforcing SAML SSO the token isn't authorized for — which is not proof the issue is gone, so it must
	 * not be cached as absent. A whole-request failure (bad credentials, rate limit, no data at all) still throws.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getIssuesBatch(
		provider: Provider,
		token: GitHubTokenInfo,
		coordinates: readonly { owner: string; repo: string; number: number }[],
		options?: { baseUrl?: string; avatarSize?: number; includeBody?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<IssueShape | undefined>[]> {
		const scope = getScopedLogger();
		if (coordinates.length === 0) return [];

		const params = coordinates
			.map((_, i) => `$o${i}: String!\n\t\t\t\t$n${i}: String!\n\t\t\t\t$k${i}: Int!`)
			.join('\n\t\t\t\t');
		const fields = coordinates
			.map(
				(_, i) => `i${i}: repository(owner: $o${i}, name: $n${i}) {
					issue(number: $k${i}) {
						${gqIssueFragment}${options?.includeBody ? '\n\t\t\t\t\t\tbody' : ''}
					}
				}`,
			)
			.join('\n\t\t\t\t');
		const query = `query getIssuesBatch(
				${params}
				$avatarSize: Int
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = {
			baseUrl: options?.baseUrl,
			avatarSize: options?.avatarSize,
		};
		coordinates.forEach((c, i) => {
			variables[`o${i}`] = c.owner;
			variables[`n${i}`] = c.repo;
			variables[`k${i}`] = c.number;
		});

		try {
			// `'aliased'`: a coordinate that does not exist, or whose alias fails on its own — e.g. FORBIDDEN
			// from an org enforcing SAML SSO the token isn't authorized for — is this read's ANSWER for that
			// slot, not a failure of the whole batch. GitHub replies 200 with the resolvable aliases populated
			// and one error per problem alias, so without this a single bad coordinate would discard every good
			// result — and a miss is the common outcome for the caller this read exists for.
			const rsp = await this.graphql<Record<string, { issue?: GitHubIssue | null } | null | undefined>>(
				provider,
				token,
				query,
				variables,
				scope,
				cancellation,
				'aliased',
			);
			// No data at all proves nothing about any slot, so it must not read as a batch of absences.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the issue batch');

			// Mapped slot by slot so one bad coordinate can't discard the whole batch, matching the aliased
			// search's node-by-node mapping.
			return coordinates.map((c, i): PromiseSettledResult<IssueShape | undefined> => {
				const alias = `i${i}`;
				const node = rsp.data[alias]?.issue;

				const verdict = getAliasErrorVerdict(rsp.errors, alias, node);
				if (verdict === 'absent') return { status: 'fulfilled', value: undefined };
				if (verdict != null) return verdict;
				if (node == null) return { status: 'fulfilled', value: undefined };

				try {
					return {
						status: 'fulfilled',
						value: fromGitHubIssue(node, provider, issueProjection('batch', options)),
					};
				} catch (ex) {
					// Rejects rather than reading as absent: `undefined` here is a proven absence the consumer
					// caches, so it would publish a live issue as gone.
					scope?.warn(`failed to map issue; ${c.owner}/${c.repo}#${c.number}, ex=${ex}`);
					return { status: 'rejected', reason: ex };
				}
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Resolves several pull requests, in any state (open/closed/merged), BY COORDINATE — `(owner, repo, number)`
	 * — in one request, via aliased `repository` fields rather than aliased searches. The pull-request twin of
	 * {@link getIssuesBatch}; see that method for why aliasing the point read (exact number, no result ceiling,
	 * a proven absence) is the design.
	 *
	 * Selects the FULL {@link gqlPullRequestFragment} — not the lite shape {@link getPullRequest} uses — so a
	 * row from this read carries the same fields (reviews, review requests, checks, diff stats, assignees,
	 * mergeable state) as {@link searchMyPullRequestsPage}'s account-wide rows.
	 *
	 * Returns POSITIONALLY — one slot per input coordinate, in order — for the same reason {@link getIssuesBatch}
	 * does: a caller's key is arbitrary text and would break the GraphQL document, so the aliases are generated
	 * and the caller maps back by index. A `fulfilled` slot with `undefined` means the pull request (or its
	 * repository) does not exist or is not visible to this token — a PROVEN ABSENCE. A `rejected` slot means only
	 * THAT target failed — e.g. an org enforcing SAML SSO the token isn't authorized for — which is not proof the
	 * pull request is gone, so it must not be cached as absent. A whole-request failure still throws.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getPullRequestsBatch(
		provider: Provider,
		token: GitHubTokenInfo,
		coordinates: readonly { owner: string; repo: string; number: number }[],
		options?: {
			baseUrl?: string;
			avatarSize?: number;
			mergeQueue?: boolean;
			checkRuns?: boolean;
			checkRunsRequired?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequest | undefined>[]> {
		const scope = getScopedLogger();
		if (coordinates.length === 0) return [];

		const stackFragment = `${gqlPullRequestStackFragmentFor(options)}${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}`;
		const mergeQueueFragment = gqlPullRequestMergeQueueFragmentFor(options, this.config);
		const checkRuns: CheckContextsFragment | undefined =
			options?.checkRuns === true
				? { kind: 'row', readsRequired: options.checkRunsRequired !== false && isGitHubDotCom(options) }
				: undefined;
		const params = coordinates
			.map((_, i) => `$o${i}: String!\n\t\t\t\t$n${i}: String!\n\t\t\t\t$k${i}: Int!`)
			.join('\n\t\t\t\t');
		const fields = coordinates
			.map(
				(_, i) => `p${i}: repository(owner: $o${i}, name: $n${i}) {
					pullRequest(number: $k${i}) {
						${gqlPullRequestFragment}
						${stackFragment}
						${mergeQueueFragment}${checkRuns != null ? gqlPullRequestCheckRunsFragment(checkRuns, i) : ''}
					}
				}`,
			)
			.join('\n\t\t\t\t');
		const query = `query getPullRequestsBatch(
				${params}
				$avatarSize: Int
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = {
			baseUrl: options?.baseUrl,
			avatarSize: options?.avatarSize,
		};
		coordinates.forEach((c, i) => {
			variables[`o${i}`] = c.owner;
			variables[`n${i}`] = c.repo;
			variables[`k${i}`] = c.number;
		});

		try {
			// `'aliased'`: a coordinate that does not exist, or whose alias fails on its own — e.g. FORBIDDEN
			// from an org enforcing SAML SSO the token isn't authorized for — is this read's ANSWER for that
			// slot, not a failure of the whole batch. GitHub replies 200 with the resolvable aliases populated
			// and one error per problem alias, so without this a single bad coordinate would discard every good
			// result — and a miss is the common outcome for the caller this read exists for.
			const rsp = await this.graphql<
				Record<string, { pullRequest?: GitHubPullRequest | null } | null | undefined>
			>(provider, token, query, variables, scope, cancellation, 'aliased');
			// No data at all proves nothing about any slot, so it must not read as a batch of absences.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the pull request batch');

			const errors = checkRuns != null ? rsp.errors.filter(e => !isCheckContextsError(e)) : rsp.errors;
			const checkContexts =
				checkRuns != null
					? await readCheckContexts(
							this.aliasedGraphql(provider, token, options?.baseUrl, scope, cancellation),
							checkRuns,
							coordinates.map((c, i) => {
								const alias = `p${i}`;
								const node = rsp.data[alias]?.pullRequest;
								return node != null && getAliasErrorVerdict(errors, alias, node) == null
									? { number: c.number, commit: node.commits.nodes?.[0]?.commit, errorPath: [alias] }
									: undefined;
							}),
							rsp.errors,
							scope,
						)
					: undefined;

			return coordinates.map((c, i): PromiseSettledResult<PullRequest | undefined> => {
				const alias = `p${i}`;
				const node = rsp.data[alias]?.pullRequest;

				const verdict = getAliasErrorVerdict(node != null ? errors : rsp.errors, alias, node);
				if (verdict === 'absent') return { status: 'fulfilled', value: undefined };
				if (verdict != null) return verdict;
				if (node == null) return { status: 'fulfilled', value: undefined };

				try {
					return {
						status: 'fulfilled',
						value: fromGitHubPullRequest(node, provider, undefined, checkContexts?.[i]),
					};
				} catch (ex) {
					// An unmappable node rejects its slot rather than reading as absent: `undefined` here is a
					// proven absence the consumer caches, so it would publish a live pull request as gone.
					scope?.warn(`failed to map pull request; ${c.owner}/${c.repo}#${c.number}, ex=${ex}`);
					return { status: 'rejected', reason: ex };
				}
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	private aliasedGraphql(
		provider: Provider,
		token: GitHubTokenInfo,
		baseUrl: string | undefined,
		scope: ScopedLogger | undefined,
		cancellation: AbortSignal | undefined,
	): AliasedGraphql {
		return <T>(query: string, variables: RequestParameters) =>
			this.graphql<T>(provider, token, query, { ...variables, baseUrl: baseUrl }, scope, cancellation, 'aliased');
	}

	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getCheckRunLogs(
		provider: Provider,
		token: GitHubTokenInfo,
		targets: readonly { owner: string; repo: string; ref: GitHubCheckRunRef }[],
		options: { baseUrl?: string; tailLines: number },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestCheckLog>[]> {
		const scope = getScopedLogger();

		const route = (job: GitHubActionsJob) => ({
			owner: job.owner,
			repo: job.repo,
			job_id: job.jobId,
			baseUrl: options.baseUrl,
		});
		const requestJobLog = (job: GitHubActionsJob, request: RequestParameters['request']) =>
			this.request(
				provider,
				token,
				'GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs',
				{ ...route(job), request: request },
				scope,
				cancellation,
				true,
			);
		const configFetch = this.config.fetch;
		return readGitHubCheckRunLogs(
			{
				isWeb: this.config.isWeb,
				graphql: this.aliasedGraphql(provider, token, options.baseUrl, scope, cancellation),
				requestJobLogRedirect: async job => {
					const rsp = await requestJobLog(job, { redirect: 'manual' });
					return { status: rsp.status, location: rsp.headers.location };
				},
				requestJobLogStream: async job => {
					const body: unknown = (await requestJobLog(job, { parseSuccessResponseBody: false })).data;
					if (body == null) return null;
					if (isByteStream(body)) return body;

					throw new Error('GitHub answered the job log without a body stream');
				},
				requestJobStatus: async job => {
					const rsp = await this.request(
						provider,
						token,
						'GET /repos/{owner}/{repo}/actions/jobs/{job_id}',
						route(job),
						scope,
						cancellation,
						true,
					);
					return rsp.data?.status;
				},
				fetchStorage: (url, init) =>
					this.config.wrapForForcedInsecureSSL(provider.getIgnoreSSLErrors(), () =>
						configFetch(url, { method: 'GET', ...init }),
					),
			},
			targets,
			options.tailLines,
			scope,
			cancellation,
		);
	}

	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getPullRequestActivity(
		provider: Provider,
		token: GitHubTokenInfo,
		targets: readonly GitHubPullRequestActivityTarget[],
		options: { baseUrl?: string; limit: number },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestActivityPage | undefined>[]> {
		const scope = getScopedLogger();

		return readGitHubPullRequestActivity(
			this.aliasedGraphql(provider, token, options.baseUrl, scope, cancellation),
			targets,
			options.limit,
			scope,
		);
	}

	/**
	 * The cheap check behind the batch reads' etags: {@link getPullRequestsBatch}'s aliased document, slot rules and
	 * failure handling, selecting only a pull request's change state ({@link gqlPullRequestEtagFragment}) — plus
	 * the selection of each of `etagIncludes` ({@link gqlPullRequestEtagIncludeFragments}). Returns the raw nodes:
	 * the caller maps them through the same conversions a full row takes, so both reads' etags agree.
	 *
	 * Declares no `$avatarSize`: nothing here selects an avatar, and GitHub rejects a document that declares a
	 * variable it never uses.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getPullRequestsEtagFieldsBatch(
		provider: Provider,
		token: GitHubTokenInfo,
		coordinates: readonly { owner: string; repo: string; number: number }[],
		options?: {
			baseUrl?: string;
			etagIncludes?: readonly GitHubPullRequestEtagInclude[];
			mergeQueue?: boolean;
			checkRuns?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<GitHubPullRequestEtagNode | undefined>[]> {
		const scope = getScopedLogger();
		if (coordinates.length === 0) return [];

		const includeFragments = Array.from(
			new Set(options?.etagIncludes),
			include => gqlPullRequestEtagIncludeFragments[include],
		);
		const mergeQueueFragment = gqlPullRequestEtagMergeQueueFragmentFor(options, this.config);
		const stackMergedLayersFragment = gqlPullRequestStackMergedLayersFragmentFor(options, this.config);
		const checkRuns = options?.checkRuns === true;

		const params = coordinates
			.map((_, i) => `$o${i}: String!\n\t\t\t\t$n${i}: String!\n\t\t\t\t$k${i}: Int!`)
			.join('\n\t\t\t\t');
		const fields = coordinates
			.map(
				(_, i) => `p${i}: repository(owner: $o${i}, name: $n${i}) {
					pullRequest(number: $k${i}) {
						${gqlPullRequestEtagFragment}
						${mergeQueueFragment}
						${stackMergedLayersFragment}
						${includeFragments.join('')}${checkRuns ? gqlPullRequestCheckRunsFragment(etagCheckContextsFragment, i) : ''}
					}
				}`,
			)
			.join('\n\t\t\t\t');
		const query = `query getPullRequestsEtagFieldsBatch(
				${params}
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = { baseUrl: options?.baseUrl };
		coordinates.forEach((c, i) => {
			variables[`o${i}`] = c.owner;
			variables[`n${i}`] = c.repo;
			variables[`k${i}`] = c.number;
		});

		try {
			// `'aliased'`, for the same reason as `getPullRequestsBatch`: one coordinate's absence or refusal is
			// its own slot's answer, never the whole batch's.
			const rsp = await this.graphql<
				Record<string, { pullRequest?: GitHubPullRequestEtagNode | null } | null | undefined>
			>(provider, token, query, variables, scope, cancellation, 'aliased');
			// No data at all proves nothing about any slot, so it must not read as a batch of absences.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the pull request etag batch');

			const errors = checkRuns ? rsp.errors.filter(e => !isCheckContextsError(e)) : rsp.errors;
			const checkContexts = checkRuns
				? await readCheckContexts(
						this.aliasedGraphql(provider, token, options?.baseUrl, scope, cancellation),
						etagCheckContextsFragment,
						coordinates.map((c, i) => {
							const alias = `p${i}`;
							const node = rsp.data[alias]?.pullRequest;
							return node != null && getAliasErrorVerdict(errors, alias, node) == null
								? { number: c.number, commit: node.commits?.nodes?.[0]?.commit, errorPath: [alias] }
								: undefined;
						}),
						rsp.errors,
						scope,
					)
				: undefined;

			return coordinates.map((_, i): PromiseSettledResult<GitHubPullRequestEtagNode | undefined> => {
				const alias = `p${i}`;
				const node = rsp.data[alias]?.pullRequest;

				const verdict = getAliasErrorVerdict(node != null ? errors : rsp.errors, alias, node);
				if (verdict === 'absent') return { status: 'fulfilled', value: undefined };
				if (verdict != null) return verdict;
				if (node == null) return { status: 'fulfilled', value: undefined };

				const read = checkContexts?.[i];
				return { status: 'fulfilled', value: read != null ? { ...node, checkRuns: read } : node };
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The issue twin of {@link getPullRequestsEtagFieldsBatch}: {@link getIssuesBatch}'s aliased document, slot
	 * rules and failure handling, selecting only an issue's change state ({@link gqlIssueEtagFragment}) — plus the
	 * selection of each of `etagIncludes` ({@link gqlIssueEtagIncludeFragments}). Returns the raw nodes, and declares
	 * no `$avatarSize`, for the same reasons.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getIssuesEtagFieldsBatch(
		provider: Provider,
		token: GitHubTokenInfo,
		coordinates: readonly { owner: string; repo: string; number: number }[],
		options?: { baseUrl?: string; etagIncludes?: readonly GitHubIssueEtagInclude[] },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<GitHubIssueEtagNode | undefined>[]> {
		const scope = getScopedLogger();
		if (coordinates.length === 0) return [];

		const includeFragments = Array.from(
			new Set(options?.etagIncludes),
			include => gqlIssueEtagIncludeFragments[include],
		);

		const params = coordinates
			.map((_, i) => `$o${i}: String!\n\t\t\t\t$n${i}: String!\n\t\t\t\t$k${i}: Int!`)
			.join('\n\t\t\t\t');
		const fields = coordinates
			.map(
				(_, i) => `i${i}: repository(owner: $o${i}, name: $n${i}) {
					issue(number: $k${i}) {
						${gqlIssueEtagFragment}
						${includeFragments.join('')}
					}
				}`,
			)
			.join('\n\t\t\t\t');
		const query = `query getIssuesEtagFieldsBatch(
				${params}
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = { baseUrl: options?.baseUrl };
		coordinates.forEach((c, i) => {
			variables[`o${i}`] = c.owner;
			variables[`n${i}`] = c.repo;
			variables[`k${i}`] = c.number;
		});

		try {
			// `'aliased'`, for the same reason as `getIssuesBatch`.
			const rsp = await this.graphql<Record<string, { issue?: GitHubIssueEtagNode | null } | null | undefined>>(
				provider,
				token,
				query,
				variables,
				scope,
				cancellation,
				'aliased',
			);
			// No data at all proves nothing about any slot, so it must not read as a batch of absences.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the issue etag batch');

			return coordinates.map((_, i): PromiseSettledResult<GitHubIssueEtagNode | undefined> => {
				const alias = `i${i}`;
				const node = rsp.data[alias]?.issue;

				const verdict = getAliasErrorVerdict(rsp.errors, alias, node);
				if (verdict === 'absent') return { status: 'fulfilled', value: undefined };
				if (verdict != null) return verdict;

				return { status: 'fulfilled', value: node ?? undefined };
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Finds, for several branches in one request, every pull request whose head is that branch — in any state,
	 * most recently updated first, up to `limit` per branch. Each target names the BASE repository the pull
	 * requests are opened against, the head branch's short name and, for a branch that lives in a fork,
	 * `headOwner`, the fork's owner.
	 *
	 * Keyed on the head ref NAME (`repository.pullRequests(headRefName:)`) rather than on the ref itself
	 * (`repository.ref(qualifiedName:).associatedPullRequests`, which {@link getPullRequestForBranch} uses): a
	 * merged pull request's branch is usually deleted afterwards, and the ref lookup then answers "none" for a
	 * pull request that exists.
	 *
	 * `headRefName` matches every fork's branch of that name too, so rows are kept only when their head
	 * repository is the base repository itself (`headOwner` omitted) or a fork owned by `headOwner` — otherwise
	 * a `main` in the base repository would claim every fork's `main`. The fork is matched by
	 * `headRepositoryOwner`, which GitHub keeps after the fork is deleted, so a deleted fork's pull request still
	 * matches its old owner. That filter runs after the server's `limit`, so `truncated` is set whenever the server
	 * matched more rows than it returned, since any of the unfetched ones might have passed it;
	 * {@link getPullRequestNumbersForBranch} settles such a target, though it can't see a deleted fork's pull
	 * request, so its caller keeps the rows matched here as well.
	 *
	 * One alias per query, however many head owners ask it: the owner filter runs on the returned nodes, so
	 * queries that differ only by owner would send identical subqueries. The caller names each query once, with
	 * every owner it wants answered from it (`headOwners`, where `undefined` means the base repository), and
	 * the answer holds one list per owner, in `headOwners` order. The caller must keep queries distinct (same
	 * repository, case-insensitively, and branch), or it pays for the duplicates.
	 *
	 * Returns POSITIONALLY, with the same per-alias rules as {@link getPullRequestsBatch}: a missing base
	 * repository (NOT_FOUND on a null repository) is a PROVEN "none" — an empty list per owner — while any other
	 * error on a query's alias rejects that query (every owner of it), and a whole-request failure still throws.
	 * `truncated` is a property of the query, so it is shared by every owner.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async getPullRequestsForBranches(
		provider: Provider,
		token: GitHubTokenInfo,
		queries: readonly {
			owner: string;
			repo: string;
			branch: string;
			headOwners: readonly (string | undefined)[];
		}[],
		options: { baseUrl?: string; avatarSize?: number; limit: number; mergeQueue?: boolean; checkRuns?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<{ pullRequests: PullRequest[][]; truncated: boolean }>[]> {
		const scope = getScopedLogger();
		if (queries.length === 0) return [];

		interface BranchPullRequest extends GitHubPullRequest {
			headRepositoryOwner: { login: string } | null;
		}

		const stackFragment = `${gqlPullRequestStackFragmentFor(options)}${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}`;
		const mergeQueueFragment = gqlPullRequestMergeQueueFragmentFor(options, this.config);
		const checkRuns: CheckContextsFragment | undefined =
			// KEEP: no pull request number is known before this query answers, so it can't select `isRequired`.
			options.checkRuns === true ? { kind: 'row', readsRequired: false } : undefined;
		const params = queries
			.map((_, i) => `$o${i}: String!\n\t\t\t\t$n${i}: String!\n\t\t\t\t$h${i}: String!`)
			.join('\n\t\t\t\t');
		const fields = queries
			.map(
				(_, i) => `b${i}: repository(owner: $o${i}, name: $n${i}) {
					pullRequests(headRefName: $h${i}, states: [OPEN, CLOSED, MERGED], first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}) {
						totalCount
						nodes {
							${gqlPullRequestFragment}
							${stackFragment}
							${mergeQueueFragment}${checkRuns != null ? gqlPullRequestCheckRunsFragment(checkRuns, i) : ''}
							headRepositoryOwner {
								login
							}
						}
					}
				}`,
			)
			.join('\n\t\t\t\t');
		const query = `query getPullRequestsForBranches(
				${params}
				$limit: Int!
				$avatarSize: Int
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = {
			baseUrl: options.baseUrl,
			avatarSize: options.avatarSize,
			limit: options.limit,
		};
		queries.forEach((t, i) => {
			variables[`o${i}`] = t.owner;
			variables[`n${i}`] = t.repo;
			variables[`h${i}`] = t.branch;
		});

		try {
			// `'aliased'`, for the same reason as `getPullRequestsBatch`: a missing repository, or one target
			// refused on its own (e.g. SAML), must settle only that target.
			const rsp = await this.graphql<
				Record<
					string,
					| { pullRequests?: { totalCount: number; nodes: (BranchPullRequest | null)[] } | null }
					| null
					| undefined
				>
			>(provider, token, query, variables, scope, cancellation, 'aliased');
			// No data at all proves nothing about any slot, so it must not read as a batch of "none"s.
			if (rsp?.data == null) throw new Error('GitHub returned no data for the pull requests by branch');

			const errors = checkRuns != null ? rsp.errors.filter(e => !isCheckContextsError(e)) : rsp.errors;
			const answers = queries.map(
				(
					t,
					i,
				):
					| PromiseSettledResult<{ pullRequests: PullRequest[][]; truncated: boolean }>
					| {
							matches: BranchPullRequest[][];
							truncated: boolean;
							errorPaths: ReadonlyMap<BranchPullRequest, readonly (string | number)[]>;
					  } => {
					const alias = `b${i}`;
					const repository = rsp.data[alias];

					const verdict = getAliasErrorVerdict(repository != null ? errors : rsp.errors, alias, repository);
					if (verdict != null && verdict !== 'absent') return verdict;
					if (repository == null) {
						return {
							status: 'fulfilled',
							value: { pullRequests: t.headOwners.map(() => []), truncated: false },
						};
					}

					const connection = repository.pullRequests;
					if (connection == null) {
						return {
							status: 'rejected',
							reason: new Error(`GitHub returned no pull requests for ${t.owner}/${t.repo}:${t.branch}`),
						};
					}

					const returned: BranchPullRequest[] = [];
					const errorPaths = new Map<BranchPullRequest, readonly (string | number)[]>();
					connection.nodes.forEach((pr, index) => {
						if (pr == null) return;

						returned.push(pr);
						if (checkRuns != null) {
							errorPaths.set(pr, [alias, 'pullRequests', 'nodes', index]);
						}
					});
					const nodes = returned.filter(pr => pr.headRefName === t.branch);
					const matches = t.headOwners.map(owner => {
						const headOwner = owner?.toLowerCase();
						return nodes.filter(pr =>
							headOwner == null
								? !pr.isCrossRepository
								: // `headRepositoryOwner`, not `headRepository`: GitHub keeps a deleted fork's owner
									// here, so its pull request still matches. REST's `head` filter can't see it,
									// which is why the caller unions the two steps rather than trusting REST alone.
									pr.isCrossRepository && pr.headRepositoryOwner?.login.toLowerCase() === headOwner,
						);
					});
					return {
						matches: matches,
						truncated: connection.totalCount > returned.length,
						errorPaths: errorPaths,
					};
				},
			);

			// KEEP: page only rows some owner matched; a row that matches nobody must cost nothing.
			let checkContexts: Map<BranchPullRequest, GitHubCheckContextsRead | undefined> | undefined;
			if (checkRuns != null) {
				const matched = new Map<BranchPullRequest, readonly (string | number)[]>();
				for (const answer of answers) {
					if ('status' in answer) continue;

					for (const pr of answer.matches.flat()) {
						const errorPath = answer.errorPaths.get(pr);
						if (errorPath != null) {
							matched.set(pr, errorPath);
						}
					}
				}
				const rows = [...matched];
				const read = await readCheckContexts(
					this.aliasedGraphql(provider, token, options.baseUrl, scope, cancellation),
					checkRuns,
					rows.map(([pr, errorPath]) => ({
						number: pr.number,
						commit: pr.commits.nodes?.[0]?.commit,
						errorPath: errorPath,
					})),
					rsp.errors,
					scope,
				);
				checkContexts = new Map(rows.map(([pr], i) => [pr, read[i]]));
			}

			return queries.map((t, i): PromiseSettledResult<{ pullRequests: PullRequest[][]; truncated: boolean }> => {
				const answer = answers[i];
				if ('status' in answer) return answer;

				try {
					// Each node is mapped once, however many owners match it, and only if one does: a row that
					// matches nobody must cost nothing even when it can't be mapped.
					const mapped = new Map<BranchPullRequest, PullRequest>();
					const pullRequests = answer.matches.map(matches =>
						matches
							.map(pr => {
								let converted = mapped.get(pr);
								if (converted == null) {
									converted = fromGitHubPullRequest(pr, provider, undefined, checkContexts?.get(pr));
									mapped.set(pr, converted);
								}
								return converted;
							})
							.sort((a, b) => b.updatedDate.getTime() - a.updatedDate.getTime()),
					);
					return {
						status: 'fulfilled',
						value: { pullRequests: pullRequests, truncated: answer.truncated },
					};
				} catch (ex) {
					// Rejects the whole query rather than answering with the rows that did map: a list missing a
					// live pull request would read as a complete answer the consumer caches.
					scope?.warn(`failed to map pull requests; ${t.owner}/${t.repo}:${t.branch}, ex=${ex}`);
					return { status: 'rejected', reason: ex };
				}
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The numbers of the pull requests into `owner/repo` whose head is `branch` in the repository `headOwner` owns
	 * — the base repository's owner when omitted — in any state, most recently updated first, at most `limit`.
	 * Only the numbers, so a caller resolves the rows through the same read as its by-number lookups.
	 *
	 * REST, because its `head` filter matches the head repository's OWNER and the branch on the server, before the
	 * page is cut, where GraphQL's `headRefName` matches the name across every fork: this settles a target
	 * {@link getPullRequestsForBranches} reported `truncated` only because other forks share its branch name.
	 * Keyed on the ref NAME like that read, so a merged pull request whose branch was deleted still matches; one
	 * whose fork was deleted has no head repository and matches nothing, so this can't prove such a pull request
	 * absent.
	 *
	 * Strict: an empty list means GitHub answered, and any failure throws, a 404 included — the caller has already
	 * read the base repository, so a missing one here proves nothing. A server error or timeout is left to the
	 * calling batch to report once (see `reportRequestFailure`), and an authentication failure prompts nothing,
	 * since one target's refusal isn't the credential's.
	 */
	@trace({
		args: (provider, token, owner, repo, branch) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branch: branch,
		}),
	})
	async getPullRequestNumbersForBranch(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		branch: string,
		options: { baseUrl?: string; headOwner?: string; limit: number },
		cancellation?: AbortSignal,
	): Promise<{ numbers: number[]; truncated: boolean }> {
		const scope = getScopedLogger();

		try {
			// One more than `limit`, so a full page says whether more match.
			const rsp = await this.request(
				provider,
				token,
				'GET /repos/{owner}/{repo}/pulls',
				{
					owner: owner,
					repo: repo,
					head: `${options.headOwner ?? owner}:${branch}`,
					state: 'all',
					// The default sorts by creation; the read returns the most recently UPDATED.
					sort: 'updated',
					direction: 'desc',
					per_page: options.limit + 1,
					baseUrl: options.baseUrl,
				},
				scope,
				cancellation,
				true,
			);
			if (rsp?.data == null) throw new Error('GitHub returned no data for the pull requests by head');

			return {
				numbers: rsp.data.slice(0, options.limit).map(pr => pr.number),
				truncated: rsp.data.length > options.limit,
			};
		} catch (ex) {
			throw this.handleException(ex, provider, scope, true);
		}
	}

	/**
	 * The PR twin of {@link countIssues}: counts pull requests for several scopes in ONE request via aliased
	 * `search` fields selecting only `issueCount` with `first: 0`. Same positional/undefined contract as the issue
	 * count.
	 *
	 * The one difference is states. {@link toGitHubPullRequestSearchFacets} fans a scope's states out into one
	 * `search` each, so this reports the count the SAME way {@link searchPullRequestsPage} reports its total — the
	 * LARGEST facet's `issueCount`, not their sum: the result ceiling applies per search, so the max is what
	 * `exceedsProviderLimit` compares against, and summing would claim a total the read never surfaces. Relationships
	 * are OR-ed and can't be a single count; the facade refuses a multi-relationship scope, so at most one is here.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async countPullRequests(
		provider: Provider,
		token: GitHubTokenInfo,
		scopes: readonly { repos?: string[]; org?: string; criteria?: PullRequestSearchCriteria }[],
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<(number | undefined)[]> {
		const scope = getScopedLogger();
		if (scopes.length === 0) return [];

		// Each scope expands to one query string per state facet (all sharing its single relationship, which the
		// facade guarantees). A scope's count is the MAX across its facets — mirroring searchPullRequestsPage's
		// totalCount — so the aliases stay grouped by scope and are reduced after the response.
		const scopeQueries = scopes.map(s => {
			const scopeQualifiers = toGitHubIssueSearchScopeQualifiers(s.org, s.repos);
			return toGitHubPullRequestSearchFacets(s.criteria).map(f =>
				[...scopeQualifiers, ...f.qualifiers].join(' '),
			);
		});

		// Aliases are positional and generated (`s${scope}f${facet}`): a caller's key is arbitrary text and would
		// break the document, so results are reduced back to one count per scope by index.
		const aliased = scopeQueries.flatMap((queries, si) =>
			queries.map((query, fi) => ({ alias: `s${si}f${fi}`, query: query })),
		);
		const params = aliased.map(a => `$${a.alias}: String!`).join('\n\t\t\t\t');
		// `first: 0` is what makes this cheap — `issueCount` alone, no nodes over the wire.
		const fields = aliased
			.map(a => `${a.alias}: search(query: $${a.alias}, type: ISSUE, first: 0) { issueCount }`)
			.join('\n\t\t\t\t');
		const query = `query countPullRequests(
				${params}
			) {
				${fields}
			}`;

		const variables: Record<string, unknown> = { baseUrl: options?.baseUrl };
		for (const a of aliased) {
			variables[a.alias] = a.query;
		}

		try {
			const rsp = await this.graphql<Record<string, { issueCount?: number } | undefined>>(
				provider,
				token,
				query,
				variables,
				scope,
				cancellation,
			);
			if (rsp == null) return scopes.map(() => undefined);

			return scopeQueries.map((queries, si) => {
				let max: number | undefined;
				for (let fi = 0; fi < queries.length; fi++) {
					const count = rsp[`s${si}f${fi}`]?.issueCount;
					if (count != null) {
						max = max == null ? count : Math.max(max, count);
					}
				}
				return max;
			});
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The aliased-search engine behind every GitHub issue search: one GraphQL request carrying N independently
	 * cursored `search` fields, `@include`-gated so an exhausted or unrequested one costs nothing.
	 *
	 * It exists as one implementation because the properties that make it correct are subtle and must not be
	 * reproduced per read: each alias advances on its OWN cursor and is dropped from the request once exhausted
	 * (so a finished search is never re-queried, which would re-emit its first page); results are mapped
	 * node-by-node so one unmappable issue can't discard the page; the union is deduped by `url` rather than by
	 * `IssueShape.id`, which for some providers is a per-repository number; and a provider that claims another
	 * page while withholding its `endCursor` is reported as truncated instead of paged forever.
	 *
	 * {@link searchMyIssues} is one configuration of it (its three `@me` categories), and its alias names are
	 * that read's published cursor keys.
	 *
	 * `searches` must have unique aliases, each a valid GraphQL name that is none of `page`, `truncated` or
	 * `sort` — the composite cursor keys aliases at its top level, alongside those three reserved fields.
	 *
	 * `sort` is the order the caller asked for, which this does two things with. Each alias comes back ordered by
	 * it (the qualifier is already in `searches[].query`), but the UNION of several aliases is not, so the merged
	 * page is re-sorted here; and the key is recorded in the cursor, so a continuation that changed it THROWS
	 * rather than serving a sequence with gaps and repeats. Omitted means the caller asked for no order at all
	 * ({@link searchMyIssues}'s default), which re-sorts nothing and pins nothing.
	 *
	 * `legacySort` is the order the calling read produced BEFORE this field existed, and is what a cursor with no
	 * recorded key is compared against — such a cursor is not of unknown order, it is of that read's old one.
	 */
	private async searchIssuesByAlias(
		provider: Provider,
		token: GitHubTokenInfo,
		searches: readonly AliasedIssueSearch[],
		options: {
			baseUrl?: string;
			avatarSize?: number;
			includeBody?: boolean;
			cursor?: string;
			pageSize?: number;
			sort?: IssueSorting;
			legacySort: IssueSorting | typeof unsortedCursorSort;
			/** The calling read, stamped on every row. */
			projection: IssueProjection;
		},
		cancellation?: AbortSignal,
	): Promise<AliasedIssueSearchResult | undefined> {
		const scope = getScopedLogger();

		type SearchCategory = {
			issueCount: number;
			pageInfo?: { endCursor?: string | null; hasNextPage: boolean };
			nodes: (GitHubIssue | null)[] | null;
		};
		/**
		 * Aliases are keyed at the TOP LEVEL, alongside `page` and `truncated` — the format
		 * {@link searchMyIssues} has always published, so it stays flat rather than nesting the aliases: a
		 * consumer's persisted cursor has to keep resuming where it left off.
		 *
		 * A slot of `null` means exhausted and a missing slot means never requested; both keep that alias out of
		 * the next request.
		 */
		interface SearchCursor {
			page?: number;
			truncated?: boolean;
			/**
			 * Per-alias ceiling-slide state lives under `slide:<alias>`, `slideTs:<alias>` and
			 * `slideSeen:<alias>`, which the index signature below already covers. Keyed with a colon so they
			 * cannot collide with an alias slot, since a GraphQL alias cannot contain one — see the cursor
			 * helpers above.
			 *
			 * `slideSeen:<alias>` is a space-delimited string rather than an array because this object's index
			 * signature holds primitives, and a url cannot contain whitespace, so the separator is unambiguous.
			 */
			/**
			 * The order this cursor's pages were produced under: an `IssueSorting`, or `unsortedCursorSort` when
			 * the caller asked for none. Written as a value rather than left absent in the no-order case
			 * specifically so that ABSENT keeps meaning "cursor from before ordering existed", which is accepted
			 * and sealed instead of refused — a consumer's persisted cursor has to keep working across this change.
			 *
			 * Those three cases are the whole domain, so it is typed as them rather than as `string`: a foreign
			 * cursor carrying something else is caught by the mismatch check either way.
			 */
			sort?: IssueSorting | typeof unsortedCursorSort;
			[alias: string]: string | number | boolean | null | undefined;
		}

		// Enforced, not just documented: aliases share the cursor's top level with `page` and `truncated`, so an
		// alias colliding with either would overwrite it — and the failure would be SILENT, a page number replaced
		// by a cursor string that reads back as page 1, restarting the walk with no error and no truncation flag.
		// Cheap to check, and it fails at the one call that introduced the collision rather than in a consumer's
		// persisted cursor.
		const reserved = searches.filter(s => s.alias === 'page' || s.alias === 'truncated' || s.alias === 'sort');
		if (reserved.length > 0) {
			throw new Error(
				`Issue search alias(es) ${reserved.map(s => `'${s.alias}'`).join(', ')} collide with the composite cursor's reserved keys`,
			);
		}

		// A key GitHub cannot express emits no `sort:` qualifier, so each alias would come back in RELEVANCE order
		// while the union below is sorted by that key and the cursor sealed under it: an arbitrary subset,
		// presented as ordered, resumable only into more of the same. Refused here rather than downgraded, which
		// is the rule the whole feature is built on. Unreachable through the facade — no `supportedIssueSorts`
		// table declares a key without a qualifier — so this guards the direct callers of the two public reads,
		// where `title` is expressible enough to have a comparator and not enough to be a GitHub search qualifier.
		if (options.sort != null && toGitHubIssueSortQualifier(options.sort) == null) {
			throw new Error(`GitHub cannot order an issue search by '${options.sort}'`);
		}

		let cursor: SearchCursor | undefined;
		if (options?.cursor != null) {
			try {
				cursor = JSON.parse(options.cursor) as SearchCursor;
			} catch {}
		}
		// The order this request is being made under, as the cursor records it.
		const requestedSort = options.sort ?? unsortedCursorSort;
		// A cursor produced under a DIFFERENT order can't be resumed: every alias would continue from a position in
		// a differently-ordered result set, so the continuation re-emits rows already seen and skips rows never
		// seen. REFUSED rather than silently restarted from page 1, because a restart cannot be reported honestly
		// from here: this read is cursor-only, so `resolveCurrentPage` has no page of its own to trust and echoes
		// the `page` the caller supplied alongside the cursor — page 1's rows would be published as page N, which
		// is the very confusion the fingerprint exists to prevent. Refusing surfaces a warning + `fetchFailed`, and
		// the remedy ("drop the cursor") is the caller's to apply.
		//
		// A cursor with NO recorded sort predates this field — which is not the same as being of unknown order.
		// Each read produced exactly one order before ordering was an option (`sort:updated` for the filtered
		// search, relevance for `searchMyIssues`), so an absent key reads as THAT one, `legacySort`. Compared
		// rather than waved through: the facade now resolves an omitted key to `defaultIssueSort`, so the
		// account-wide read's query gained a `sort:updated` qualifier it did not have, and resuming a
		// relevance-ordered cursor inside it advances each alias through a re-ordered result set — the gaps and
		// repeats this check exists to prevent, arriving through the very case meant to keep working. A cursor
		// whose implied key matches the request still resumes, and is sealed with the current one.
		const cursorSort = cursor?.sort ?? options.legacySort;
		if (cursor != null && cursorSort !== requestedSort) {
			throw new Error(
				`Issue search cursor was produced under sort '${cursorSort}' but '${requestedSort}' was requested; restart the read without a cursor`,
			);
		}

		const page = Math.max(1, Math.trunc(cursor?.page ?? 1));
		// A slot is a continuation string, `null` (exhausted), or absent. Anything else came from a malformed or
		// foreign cursor, and is read as absent rather than threaded back into the request as a continuation.
		const slotFor = (alias: string): string | null | undefined => {
			const slot = cursor?.[alias];
			return slot === null || typeof slot === 'string' ? slot : undefined;
		};
		// Every requested search is in the document; an exhausted one is switched OFF by its `@include` gate
		// rather than removed, so a continuation's request keeps the shape of the first one and GitHub's
		// query-document cache still recognizes it. `active` is what actually runs.
		const isActive = (s: AliasedIssueSearch) => slotFor(s.alias) !== null;
		const active = searches.filter(isActive);
		// Reading nothing is the honest answer to "every requested search is exhausted (or none was requested)":
		// widening back to the full set would return items the caller excluded, or re-emit a finished page.
		if (active.length === 0) {
			return { values: [], hasMore: false, page: page, truncated: cursor?.truncated === true };
		}

		// GitHub's search caps a page at 100 regardless of what is asked for.
		const pageSize = Math.min(100, Math.max(1, Math.trunc(options?.pageSize ?? 100)));
		// `includeAssigned` etc. — the same variable names the read published before the aliases were made
		// data-driven, so a recorded/asserted request shape stays recognizable.
		const includeVar = (alias: string) => `include${alias.charAt(0).toUpperCase()}${alias.slice(1)}`;
		const params = searches.flatMap(s => [
			`$${s.alias}: String!`,
			`$${s.alias}Cursor: String`,
			`$${includeVar(s.alias)}: Boolean!`,
		]);
		const fields = searches.map(
			s => `${s.alias}: search(first: ${pageSize}, after: $${s.alias}Cursor, query: $${s.alias}, type: ISSUE)
					@include(if: $${includeVar(s.alias)}) {
					issueCount
					pageInfo {
						endCursor
						hasNextPage
					}
					nodes {
						... on Issue {
							${gqIssueFragment}
							${options?.includeBody ? 'body' : ''}
						}
					}
				}`,
		);
		const query = `query searchIssues(
				${params.join('\n\t\t\t\t')}
				$avatarSize: Int
			) {
				${fields.join('\n\t\t\t\t')}
			}`;

		const variables: Record<string, unknown> = {
			baseUrl: options?.baseUrl,
			avatarSize: options?.avatarSize,
		};
		for (const s of searches) {
			variables[s.alias] = s.query;
			variables[`${s.alias}Cursor`] = slotFor(s.alias) ?? undefined;
			variables[includeVar(s.alias)] = isActive(s);
		}

		try {
			const rsp = await this.graphql<Record<string, SearchCategory | undefined>>(
				provider,
				token,
				query,
				variables,
				scope,
				cancellation,
			);
			if (rsp == null) return { values: [], hasMore: false, page: page, truncated: false };

			// Map node-by-node so one unmappable issue can't discard the whole result set. Kept PER ALIAS rather
			// than flattened straight away: a ceiling slide bounds each alias at its OWN last item, so the
			// boundary has to be read off that alias's own page and not off the merged one (see below).
			const issuesByAlias = new Map<string, IssueShape[]>();
			for (const s of active) {
				const mapped: IssueShape[] = [];
				// Drop what a previous page already served at this alias's INCLUSIVE slide boundary. Applied
				// before the merge so the dedupe's precedence rules only ever see genuinely new items.
				const seen = slideSeenFor(cursor, s.alias);
				for (const node of rsp[s.alias]?.nodes ?? []) {
					if (node?.id == null) continue;

					try {
						const issue = fromGitHubIssue(node, provider, issueProjection(options.projection, options));
						if (seen?.has(issue.url) !== true) {
							mapped.push(issue);
						}
					} catch (ex) {
						scope?.warn(`skipped unmappable issue; id=${node.id}, url=${node.url}, ex=${ex}`);
					}
				}
				issuesByAlias.set(s.alias, mapped);
			}
			// Flattened in `active` order, which is `searches` order, so the dedupe's precedence is unchanged.
			const issues = active.flatMap(s => issuesByAlias.get(s.alias) ?? []);

			// Dedupe by `url`, not `IssueShape.id`: for some providers `id` is a per-repository number, so an
			// id-keyed map would collapse distinct issues across repositories.
			const deduped = [
				...uniqueBy(
					issues,
					r => r.url,
					(original, _current) => original,
				),
			];

			// Each alias arrived ordered by the server; their concatenation is not, so the merged page is ordered
			// here. AFTER the dedupe, not before, and that ordering is load-bearing: the alias order is also the
			// dedupe's precedence (an issue both assigned to and authored by the user surfaces as the assigned one,
			// per `searchMyIssues`), and sorting first would hand `uniqueBy` a different first occurrence and
			// silently change which copy wins. The pull-request path sorts BEFORE its dedupe because its facets
			// carry no such precedence — the difference is deliberate, not an inconsistency to tidy up.
			//
			// A comparator is always available for a key GitHub declares (`created`/`updated`/`comments`/
			// `reactions` are all on `IssueShape`), so `undefined` here means the capability table has outrun this
			// read; leave the provider's per-alias order rather than inventing one.
			//
			// Counted over `active`, not `searches`: continuations exhaust aliases one at a time, so a later page of
			// a three-category walk can come from ONE surviving search — already ordered by the server. Re-sorting
			// it could only reproduce that order, while hiding a provider that ignored the qualifier.
			const comparator = options?.sort != null ? getIssueComparator(options.sort) : undefined;
			if (comparator != null && active.length > 1) {
				deduped.sort(comparator);
			}

			// Every alias gets a slot, so an inactive one keeps its `null` and stays out of the next request. A
			// missing slot would be read as "never requested", which for a `searches` set that still lists it
			// would restart it from its first page.
			// The order is pinned on the way out too, so the next round can refuse a changed key (see above).
			const next: SearchCursor = { page: page + 1, sort: requestedSort };
			let hasMore = false;
			let continuationMissing = false;
			let maxIssueCount = 0;
			// Whether ANY alias slid this round. A slide is forward progress, so it makes the read continuable
			// exactly as an ordinary next-cursor does.
			let slid = false;
			// Whether any alias ran out of pages against a capped query WITHOUT being able to slide, which is the
			// only remaining way this read leaves results unreachable.
			let strandedByCeiling = false;
			const sortKey = options.sort;
			for (const s of searches) {
				const category = rsp[s.alias];
				const endCursor =
					category?.pageInfo?.hasNextPage && category.pageInfo.endCursor ? category.pageInfo.endCursor : null;
				if (category?.pageInfo?.hasNextPage === true && category.pageInfo.endCursor == null) {
					continuationMissing = true;
				}
				const issueCount = category?.issueCount ?? 0;
				maxIssueCount = Math.max(maxIssueCount, issueCount);

				// The urls already served at THIS alias's trailing timestamp, which its inclusive slide re-serves.
				// Accumulated across pages while that timestamp holds, and reset when it moves, so it carries one
				// second's worth of urls rather than the walk's — a tied block from a bulk edit can span several
				// pages, and rebuilding this from the last page alone would re-serve the earlier ones.
				const mapped = issuesByAlias.get(s.alias);
				const trailingTs =
					mapped != null ? lastSortBoundary(mapped, sortKey ?? defaultIssueSort)?.getTime() : undefined;
				const trailing = new Set<string>(
					trailingTs != null && cursorNumber(cursor, `slideTs:${s.alias}`) === trailingTs
						? (slideSeenFor(cursor, s.alias) ?? [])
						: [],
				);
				// Accumulated only while this alias is CAPPED, since only a capped alias can reach a slide. Without
				// that test every page of every search would seal its trailing second's urls for a slide that
				// will never happen — a rounding error for an ordinary search, where a second holds one or two
				// issues, but this rides in a cursor `broadenIssues` nests once per org.
				//
				// The carry-forward below is NOT gated the same way: a slid query's remainder is often under the
				// cap, and its first page still needs the filter for the boundary second the inclusive bound
				// deliberately re-serves. Gating both re-served that block (measured: 100 duplicates).
				//
				// Bounded by the reachable window: one second's worth of urls drawn from at most
				// `githubSearchResultLimit` items, so ~45 KB per alias at the very worst, which takes a bulk edit
				// stamping a thousand issues with a single timestamp.
				const carryBoundary = issueCount > githubSearchResultLimit;
				if (trailingTs != null && carryBoundary) {
					for (const issue of mapped ?? []) {
						if (lastSortBoundary([issue], sortKey ?? defaultIssueSort)?.getTime() === trailingTs) {
							trailing.add(issue.url);
						}
					}
					next[`slideTs:${s.alias}`] = trailingTs;
					next[`slideSeen:${s.alias}`] = [...trailing].join(' ');
				} else {
					// A page can come back EMPTY right after a slide: the re-issued query restarts at the top of
					// the bounded range, so its first page can be entirely items this set already filtered out.
					// Dropping the set here would un-filter them on the page after, so carry it forward untouched.
					next[`slideTs:${s.alias}`] = cursorNumber(cursor, `slideTs:${s.alias}`);
					next[`slideSeen:${s.alias}`] = cursorString(cursor, `slideSeen:${s.alias}`);
				}

				// A CEILING SLIDE turns the per-query cap from terminal into continuable: re-issuing THIS alias's
				// search bounded to the far side of its own last item gives its remainder a full budget. Bounded
				// PER ALIAS and not once for the page, because aliases exhaust independently: one bound taken
				// from the merged page would sit below where an early-finishing alias stopped and re-serve
				// everything it had already delivered.
				let aliasSlide: string | undefined;
				// Capped AND out of pages is where the ceiling actually bites. Evaluated on its own rather than
				// inside the slide attempt below: a read that cannot slide at all (no order requested, so no
				// boundary to slide from) must still REPORT the ceiling, and folding the two together silently
				// dropped that for `searchMyIssues`, whose ordering is opt-in.
				const strandedHere = endCursor == null && issueCount > githubSearchResultLimit;
				if (strandedHere && sortKey != null) {
					const boundary = mapped != null ? lastSortBoundary(mapped, sortKey) : undefined;
					aliasSlide = boundary != null ? toGitHubIssueSearchSlideQualifier(sortKey, boundary) : undefined;
					// A bound identical to the one this alias is ALREADY under would re-issue the same query
					// forever. NOT needed for correctness, and that is measured rather than assumed: against a
					// provider that honours the bound there is no walk that reaches it. The nearest case, a tied
					// block larger than the cap, terminates on its own instead — every page inside the block is
					// filtered away by `slideSeen` until the walk ends on an empty page with no boundary to slide
					// from, so the second slide is never computed (verified: 1.200 issues sharing one second serve
					// the reachable 1.000 and report the ceiling, with this guard never firing).
					//
					// It is here purely as defence in depth against a bound that silently does nothing, because
					// that failure mode is an unbounded request loop rather than a wrong answer, and this read
					// walks until a provider tells it to stop. Cheap insurance against the one bug class that
					// cannot be shrugged off.
					if (aliasSlide != null && aliasSlide === cursorString(cursor, `slide:${s.alias}`)) {
						aliasSlide = undefined;
					}
				}
				if (strandedHere && aliasSlide == null) {
					strandedByCeiling = true;
				}

				if (aliasSlide != null) {
					// Restart this alias inside its new bound: a position from the old query is meaningless there.
					next[s.alias] = undefined;
					next[`slide:${s.alias}`] = aliasSlide;
					slid = true;
				} else {
					next[s.alias] = endCursor;
					// Carry the bound this alias is already walking under, or it would restart at the top.
					next[`slide:${s.alias}`] = cursorString(cursor, `slide:${s.alias}`);
					if (endCursor != null) {
						hasMore = true;
					}
				}
			}

			// Only the ceiling an alias could NOT slide past is incompleteness. A capped alias with pages left has
			// nothing to slide past yet, and one that slid has its remainder reachable through the cursor: marking
			// either would seal `truncated: true` and keep it there for the rest of the read, so a completed walk
			// would report results it went on to fetch as omitted.
			const truncated = cursor?.truncated === true || strandedByCeiling || continuationMissing;
			next.truncated = truncated || undefined;
			const continuable = hasMore || slid;
			return {
				values: deduped,
				cursor: continuable ? JSON.stringify(next) : undefined,
				hasMore: continuable,
				page: page,
				truncated: truncated,
				totalCount: maxIssueCount,
			};
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Searches pull requests over a repository/org or current-user relationship scope. One GraphQL document carries
	 * every active relationship × state facet, so one HTTP request serves one page even when the logical search is
	 * a union. The cursor preserves each facet's continuation plus the positional page.
	 *
	 * Ordering is `criteria.sort`, defaulting to most-recently-updated-first — the order this read served before it
	 * was expressible. It is requested of the provider AND re-applied to the merged page, because the page is a
	 * union of facets and no per-facet server order describes it. The sort is part of the cursor fingerprint, so
	 * changing it invalidates a threaded cursor exactly as changing the text or the scope does. User text is
	 * sanitized before it reaches the provider query. See {@link toGitHubPullRequestSearchFacets}.
	 *
	 * A page selects at most {@link fullPullRequestSearchPageBudget} pull requests across its facets with the full
	 * fragment, and {@link summaryPullRequestSearchPageBudget} with the lite one, whatever `pageSize` asks for: past
	 * that GitHub's gateway times out building the page (502/504 after ~11s). When it times out anyway, the page is
	 * requested once more at half its size (unchanged when it is already one row per facet) rather than twice more
	 * unchanged, and a second gateway failure fails the read. A page that recovers is smaller but no facet skips or
	 * repeats a row, since each resumes from the cursor of the last row it served; the halved size is kept in the
	 * cursor for the rest of the walk, so later pages don't time out again first. Other transient failures (503, a
	 * network failure) are retried unchanged on each of those two requests, as on any read.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchPullRequestsPage(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			repos?: string[];
			org?: string;
			criteria?: PullRequestSearchCriteria;
			baseUrl?: string;
			avatarSize?: number;
			cursor?: string;
			/**
			 * Pull requests per facet. Capped so the page stays within its budget (see above); defaults to the
			 * budget split evenly across the active facets.
			 */
			pageSize?: number;
			/**
			 * Uses the lightweight PR fragment, retaining identity, body, author, repository, branch refs, and stack
			 * info while omitting review, check, and diff statistics. Its page budget is five times the full one's.
			 */
			summary?: boolean;
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequestSearchResult | undefined> {
		const scope = getScopedLogger();

		const facets = toGitHubPullRequestSearchFacets(options?.criteria);
		const facetAliases = facets.map(f => f.alias).sort();
		const scopeQualifiers = toGitHubIssueSearchScopeQualifiers(options?.org, options?.repos);
		const facetSearches = new Map(
			facets.map(f => [f.alias, [...scopeQualifiers, ...f.qualifiers].join(' ')] as const),
		);
		const openCountQualifiers = toGitHubPullRequestOpenCountQualifiers(options?.criteria);
		const openCountQuery =
			openCountQualifiers != null ? [...scopeQualifiers, ...openCountQualifiers].join(' ') : undefined;
		// Bind a cursor to every qualifier without publishing the user text/scope inside the opaque cursor. FNV-1a
		// is a compact drift key, not a security primitive: a mismatch only degrades safely to page 1.
		let cursorKeyHash = 0x811c9dc5;
		for (const value of [...facetSearches.entries()].sort(([a], [b]) => a.localeCompare(b)).flat()) {
			for (let i = 0; i < value.length; i++) {
				cursorKeyHash ^= value.charCodeAt(i);
				cursorKeyHash = Math.imul(cursorKeyHash, 0x01000193);
			}
			cursorKeyHash ^= 0;
			cursorKeyHash = Math.imul(cursorKeyHash, 0x01000193);
		}
		const cursorKey = (cursorKeyHash >>> 0).toString(36);

		type SearchCategory = {
			issueCount: number;
			pageInfo?: { endCursor?: string | null; hasNextPage: boolean };
			nodes: (GitHubPullRequest | null)[] | null;
		};
		interface SearchCursor {
			key: string;
			page: number;
			facets: Record<string, string | null>;
			truncated?: boolean;
			totalCount?: number;
			/** The page budget a gateway timeout reduced this walk to; absent until one did. */
			budget?: number;
		}

		let cursor: SearchCursor | undefined;
		if (options?.cursor != null) {
			try {
				const parsed = JSON.parse(options.cursor) as Partial<SearchCursor>;
				const parsedBudget = cursorNumber(parsed, 'budget');
				const parsedFacets = parsed.facets;
				if (parsedFacets != null && typeof parsedFacets === 'object' && !Array.isArray(parsedFacets)) {
					const parsedAliases = Object.keys(parsedFacets).sort();
					const sameFacets =
						parsedAliases.length === facetAliases.length &&
						parsedAliases.every((alias, index) => alias === facetAliases[index]);
					const usableSlots = Object.values(parsedFacets).every(
						slot => slot === null || (typeof slot === 'string' && slot.length > 0),
					);
					if (parsed.key === cursorKey && sameFacets && usableSlots) {
						cursor = {
							key: cursorKey,
							page:
								typeof parsed.page === 'number' && Number.isFinite(parsed.page)
									? Math.max(1, Math.trunc(parsed.page))
									: 1,
							facets: parsedFacets,
							truncated: parsed.truncated === true,
							totalCount:
								typeof parsed.totalCount === 'number' && Number.isFinite(parsed.totalCount)
									? Math.max(0, Math.trunc(parsed.totalCount))
									: undefined,
							budget: parsedBudget != null && parsedBudget >= 1 ? Math.trunc(parsedBudget) : undefined,
						};
					}
				}
			} catch {}
		}
		const page = cursor?.page ?? 1;
		const isActive = (alias: string): boolean => cursor?.facets[alias] !== null;
		const activeFacets = facets.filter(f => isActive(f.alias));
		if (activeFacets.length === 0) {
			return {
				values: [],
				hasMore: false,
				page: page,
				truncated: cursor?.truncated === true,
				totalCount: cursor?.totalCount,
			};
		}

		// Each active facet selects its own page in the same GraphQL document, so the budget is split across them. An
		// explicit size can only lower a facet's share, and so can a budget an earlier page of this walk was reduced to.
		const budget = Math.min(
			options?.summary === true ? summaryPullRequestSearchPageBudget : fullPullRequestSearchPageBudget,
			cursor?.budget ?? Number.POSITIVE_INFINITY,
		);
		const facetBudget = Math.max(1, Math.floor(budget / activeFacets.length));
		const requestedPageSize = Math.min(facetBudget, Math.max(1, Math.trunc(options?.pageSize ?? facetBudget)));

		const includeVar = (alias: string): string => `include${alias.charAt(0).toUpperCase()}${alias.slice(1)}`;
		const stackFragment = `${gqlPullRequestStackFragmentFor(options)}${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}`;
		const mergeQueueFragment = gqlPullRequestMergeQueueFragmentFor(options, this.config);
		const params = facets.flatMap(f => [
			`$${f.alias}Search: String!`,
			`$${f.alias}Cursor: String`,
			`$${includeVar(f.alias)}: Boolean!`,
		]);
		if (openCountQuery != null) {
			params.push('$openCountQuery: String!');
		}
		const toQuery = (size: number): string => {
			const fields = facets.map(
				f => `${f.alias}: search(first: ${size}, after: $${f.alias}Cursor, query: $${f.alias}Search, type: ISSUE)
				@include(if: $${includeVar(f.alias)}) {
				issueCount
				pageInfo {
					endCursor
					hasNextPage
				}
				nodes {
					... on PullRequest {
						${options?.summary ? gqlPullRequestLiteFragment : gqlPullRequestFragment}
						${stackFragment}
						${mergeQueueFragment}
					}
				}
			}`,
			);
			if (openCountQuery != null) {
				fields.push('openCount: search(type: ISSUE, query: $openCountQuery, first: 0) { issueCount }');
			}
			return `query searchPullRequestsPage(
			${params.join('\n\t\t\t')}
			$avatarSize: Int
		) {
			${fields.join('\n\t\t\t')}
		}`;
		};
		const variables: Record<string, unknown> = {
			baseUrl: options?.baseUrl,
			avatarSize: options?.avatarSize,
		};
		for (const facet of facets) {
			variables[`${facet.alias}Search`] = facetSearches.get(facet.alias);
			variables[`${facet.alias}Cursor`] = cursor?.facets[facet.alias] ?? undefined;
			variables[includeVar(facet.alias)] = isActive(facet.alias);
		}
		if (openCountQuery != null) {
			variables.openCountQuery = openCountQuery;
		}

		const read = (size: number, gatewayFailures: 'caller' | 'final') =>
			this.graphql<Record<string, SearchCategory | undefined>>(
				provider,
				token,
				toQuery(size),
				variables,
				scope,
				cancellation,
				undefined,
				gatewayFailures,
				openCountQuery != null ? ['openCount'] : undefined,
			);

		try {
			let pageSize = requestedPageSize;
			let rsp: Record<string, SearchCategory | undefined> | undefined;
			try {
				rsp = await read(pageSize, 'caller');
			} catch (ex) {
				if (!isGatewayTimeoutError(ex)) throw ex;

				// The same page can't be served by asking again: GitHub times out on what the page holds, so an
				// identical retry mostly costs another ~11s to fail the same way (#5978). Ask once for half instead; the
				// facets resume from the last row each served, so the rest comes on the next page. A page already at one
				// row per facet can't shrink, so it gets its one retry unchanged, and that retry's failure is reported.
				pageSize = Math.max(1, Math.floor(pageSize / 2));
				scope?.warn(
					`Gateway failure (status ${ex.status}) building the page; retrying at ${pageSize} per facet`,
				);
				rsp = await read(pageSize, 'final');
			}
			if (rsp == null) return { values: [], hasMore: false, page: page, truncated: false };

			const pullRequests: PullRequestShape[] = [];
			for (const facet of activeFacets) {
				for (const node of rsp[facet.alias]?.nodes ?? []) {
					if (node?.id == null) continue;

					try {
						// Must follow the projection: the lite fragment does not select reviews, checks or diff
						// stats, and the full mapper reads them — mapping a lite node with it would silently
						// report "no reviewers"/"no checks" as FACTS rather than as unselected.
						pullRequests.push(
							options?.summary
								? fromGitHubPullRequestLite(node, provider, 'search-summary')
								: fromGitHubPullRequest(node, provider, 'search'),
						);
					} catch (ex) {
						scope?.warn(`skipped unmappable pull request; id=${node.id}, url=${node.url}, ex=${ex}`);
					}
				}
			}
			// The PR path re-sorts the merged page rather than trusting the per-facet server order — GitHub's
			// server-side PR sort has been unreliable (the per-branch path re-sorts for the same reason), and the
			// union of several facets is unordered regardless. The key was validated against
			// `githubPullRequestSearchCapabilities.sorts` upstream, so its comparator is always defined for a PR
			// shape; the guard only guards the unreachable case rather than inventing an order for it.
			const comparator = getPullRequestComparator(effectivePullRequestSearchSort(options?.criteria));
			if (comparator != null) {
				pullRequests.sort(comparator);
			}
			const values = [
				...uniqueBy(
					pullRequests,
					pr => pr.url,
					(original, _current) => original,
				),
			];

			const nextFacets: Record<string, string | null> = {};
			let hasMore = false;
			let continuationMissing = false;
			let totalCount = cursor?.totalCount ?? 0;
			let providerLimitReached = false;
			for (const facet of facets) {
				if (!isActive(facet.alias)) {
					nextFacets[facet.alias] = null;
					continue;
				}

				const category = rsp[facet.alias];
				const endCursor =
					category?.pageInfo?.hasNextPage === true && category.pageInfo.endCursor
						? category.pageInfo.endCursor
						: null;
				nextFacets[facet.alias] = endCursor;
				if (endCursor != null) {
					hasMore = true;
				}
				if (category?.pageInfo?.hasNextPage === true && category.pageInfo.endCursor == null) {
					continuationMissing = true;
				}
				totalCount = Math.max(totalCount, category?.issueCount ?? 0);
				// Deliberately from the FIRST page, unlike `searchMyPullRequestsPage`, which flags only the page where
				// the ceiling ends the walk: this search has no page budget to mislabel, and its consumer turns the flag
				// into a "narrow the search" warning, which is worth showing before the user pages into the ceiling.
				providerLimitReached ||= (category?.issueCount ?? 0) > githubSearchResultLimit;
			}
			const truncated = cursor?.truncated === true || providerLimitReached || continuationMissing;
			const next: SearchCursor = {
				key: cursorKey,
				page: page + 1,
				facets: nextFacets,
				truncated: truncated || undefined,
				totalCount: totalCount,
				// The document this page was served at, once a gateway failure reduced it below what was asked for.
				budget: pageSize < requestedPageSize ? pageSize * activeFacets.length : cursor?.budget,
			};

			const openCount = openCountQuery != null ? rsp.openCount?.issueCount : undefined;
			if (openCountQuery != null && openCount == null) {
				scope?.warn('The open pull request count failed; returning the page without it');
			}

			return {
				values: values,
				cursor: hasMore ? JSON.stringify(next) : undefined,
				hasMore: hasMore,
				page: page,
				truncated: truncated,
				totalCount: totalCount,
				openCount: openCount,
			};
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * The exact opened + merged state set is ordered newest-created first, overriding unquoted `sort:` qualifiers
	 * in the search text. Other state sets keep GitHub's order, including any caller-supplied sort.
	 */
	@trace({ args: (provider, token) => ({ provider: provider.name, token: `<token:${token.microHash}>` }) })
	async searchPullRequests(
		provider: Provider,
		token: GitHubTokenInfo,
		options?: {
			search?: string;
			user?: string;
			repos?: string[];
			baseUrl?: string;
			avatarSize?: number;
			include?: PullRequestState[];
			/**
			 * Whether this read selects merge-queue data, over the host's `getPullRequestReadOptions`. GitHub.com only.
			 */
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PullRequest[]> {
		const scope = getScopedLogger();
		const pageSize = 10;
		const include = options?.include?.length ? options.include : undefined;
		const splitStates = requiresGitHubPullRequestStateFacets(include);
		const stateSearches = splitStates
			? [
					{ alias: 'opened', qualifier: 'is:open' },
					{ alias: 'merged', qualifier: 'is:merged' },
				]
			: [{ alias: 'search', qualifier: toGitHubSearchStateQualifier(include) }];

		type SearchResult = Record<
			string,
			| {
					nodes: GitHubPullRequest[];
			  }
			| undefined
		>;

		try {
			const stackFragment = `${gqlPullRequestStackFragmentFor(options)}${gqlPullRequestStackMergedLayersFragmentFor(options, this.config)}`;
			const mergeQueueFragment = gqlPullRequestMergeQueueFragmentFor(options, this.config);
			const params = stateSearches.map(({ alias }) =>
				alias === 'search' ? '$searchQuery: String!' : `$${alias}SearchQuery: String!`,
			);
			const fields = stateSearches.map(({ alias }) => {
				const fieldAlias = alias === 'search' ? '' : `${alias}: `;
				const variable = alias === 'search' ? 'searchQuery' : `${alias}SearchQuery`;
				return `${fieldAlias}search(first: ${pageSize}, query: $${variable}, type: ISSUE) {
		nodes {
			...on PullRequest {
				${gqlPullRequestFragment}
				${stackFragment}
				${mergeQueueFragment}
			}
		}
	}`;
			});
			const query = `query searchPullRequests(
	${params.join('\n\t')}
	$avatarSize: Int
) {
	${fields.join('\n\t')}
}`;

			let search = options?.search?.trim() ?? '';
			if (splitStates) {
				// Independent relevance ranks cannot be merged. Both capped facets must select by the same key,
				// overriding unquoted caller sorts while preserving quoted text and other search qualifiers.
				search = search.replace(/"(?:\\.|[^"\\])*"|(?:^|\s)sort:(?:"(?:\\.|[^"\\])*"|[^\s"]*)/gi, match =>
					match.startsWith('"') ? match : '',
				);
				search = `${search.trim()} sort:created-desc`.trim();
			}

			if (options?.user) {
				search += ` user:${options.user}`;
			}

			if (options?.repos != null && options.repos.length > 0) {
				const repo = ' repo:';
				search += `${repo}${options.repos.join(repo)}`;
			}

			const variables: Record<string, unknown> = {
				baseUrl: options?.baseUrl,
				avatarSize: options?.avatarSize,
			};
			for (const { alias, qualifier } of stateSearches) {
				const variable = alias === 'search' ? 'searchQuery' : `${alias}SearchQuery`;
				variables[variable] = ['is:pr', qualifier, 'archived:false', search.trim()].filter(Boolean).join(' ');
			}

			const rsp = await this.graphql<SearchResult>(provider, token, query, variables, scope, cancellation);
			if (rsp == null) return [];

			const results: PullRequest[] = [];
			for (const { alias } of stateSearches) {
				for (const node of rsp[alias]?.nodes ?? []) {
					results.push(fromGitHubPullRequest(node, provider, 'text-search'));
				}
			}

			if (splitStates) {
				results.sort(getPullRequestComparator('created:desc'));
			}

			return [
				...uniqueBy(
					filterPullRequestsBySearchState(results, include),
					pr => pr.url,
					(original, _current) => original,
				),
			].slice(0, pageSize);
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Every stack in the repository, each with its members bottom to top.
	 *
	 * One request regardless of how many pull requests are involved — which is what makes it the right
	 * shape for list surfaces, whose pull requests arrive through the shared providers API and so carry no
	 * stack membership of their own. Callers join the result by pull request number.
	 *
	 * A `404` means the repository isn't enrolled in the stacked-pull-requests preview; that's reported as
	 * `undefined` rather than an error, since "no stacks" and "not available" both mean nothing to show.
	 */
	@trace({
		args: (provider, token, owner, repo) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
		}),
	})
	async getRepositoryStacks(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<GitHubStackResource[] | undefined> {
		const scope = getScopedLogger();

		try {
			const rsp = await this.requestPreview<{ data: GitHubStackResource[] }>(
				provider,
				token,
				'GET /repos/{owner}/{repo}/stacks',
				{ owner: owner, repo: repo, baseUrl: options?.baseUrl },
				scope,
				cancellation,
			);

			return rsp.data;
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			Logger.warn(scope, `Unable to list stacks for ${owner}/${repo}: ${ex}`);
			return undefined;
		}
	}

	/**
	 * The merge-queue entries of the given base branches, keyed by pull request number, in one request — each
	 * branch's queue is an alias on the one `repository` selection. For list surfaces whose pull requests arrive
	 * through provider-apis' repository-scoped read, which selects no `mergeQueueEntry`; callers join by number.
	 *
	 * INTERIM: remove once provider-apis carries the merge-queue entry on its pull requests (goals S6).
	 *
	 * github.com only, like the `mergeQueueEntry` selection: `undefined` on GitHub Enterprise Server, whose schema
	 * isn't verified to have `mergeQueue`, and for a repository GitHub reports not found. A branch without a queue
	 * contributes nothing. At most the first 100 entries of each queue are read.
	 */
	@trace({
		args: (provider, token, owner, repo, branches) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			branches: branches.join(','),
		}),
	})
	async getMergeQueueEntriesForBranches(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		branches: readonly string[],
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<Map<number, PullRequestMergeQueueEntry> | undefined> {
		const scope = getScopedLogger();
		if (!isGitHubDotCom(options)) return undefined;

		const byNumber = new Map<number, PullRequestMergeQueueEntry>();
		if (!branches.length) return byNumber;

		type QueueEntryNode = GitHubMergeQueueEntry & { pullRequest: { number: number } | null };
		interface QueryResult {
			repository:
				| Record<string, { entries: { nodes: (QueueEntryNode | null)[] | null } | null } | null>
				| null
				| undefined;
		}

		const params = branches.map((_, i) => `$b${i}: String!`).join('\n\t');
		const fields = branches
			.map(
				(_, i) => `b${i}: mergeQueue(branch: $b${i}) {
			entries(first: 100) {
				nodes {
					${gqlMergeQueueEntryFields}
					pullRequest {
						number
					}
				}
			}
		}`,
			)
			.join('\n\t\t');

		const query = `query getMergeQueueEntriesForBranches(
	$owner: String!
	$repo: String!
	${params}
) {
	repository(owner: $owner, name: $repo) {
		${fields}
	}
}`;

		const variables: Record<string, unknown> = { baseUrl: options?.baseUrl, owner: owner, repo: repo };
		branches.forEach((branch, i) => {
			variables[`b${i}`] = branch;
		});

		try {
			const rsp = await this.graphql<QueryResult>(provider, token, query, variables, scope, cancellation);
			if (rsp?.repository == null) return undefined;

			for (const queue of Object.values(rsp.repository)) {
				for (const node of queue?.entries?.nodes ?? []) {
					if (node?.pullRequest == null) continue;

					byNumber.set(node.pullRequest.number, fromGitHubMergeQueueEntry(node));
				}
			}

			return byNumber;
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;
			if (ex instanceof RequestNotFoundError) return undefined;

			// Silent: an enrichment of a list that already loaded mustn't prompt for re-authentication on its own.
			throw this.handleException(ex, provider, scope, true);
		}
	}

	/**
	 * Merges a stacked pull request, and with it every layer below it.
	 *
	 * Stacks cannot go through `mergePullRequest` — GitHub rejects stacked pull requests on the legacy
	 * synchronous merge endpoints and mutations. The replacement is asynchronous: submit, then poll a
	 * ticket until it reaches a terminal state.
	 */
	@trace({
		args: (provider, token, owner, repo, pullNumber, expectedSourceSha) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			owner: owner,
			repo: repo,
			pullNumber: pullNumber,
			expectedSourceSha: expectedSourceSha,
		}),
	})
	async mergeStackedPullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		owner: string,
		repo: string,
		pullNumber: number,
		expectedSourceSha: string,
		options?: { mergeMethod?: PullRequestMergeMethod; baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<boolean> {
		const scope = getScopedLogger();

		try {
			let uuid: string | undefined;

			try {
				const submitted = await this.requestPreview<{ data: GitHubAsyncMergeResult }>(
					provider,
					token,
					'PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async',
					{
						owner: owner,
						repo: repo,
						pull_number: pullNumber,
						sha: expectedSourceSha,
						merge_method: options?.mergeMethod,
						baseUrl: options?.baseUrl,
					},
					scope,
					cancellation,
				);

				// Already merged or rejected outright — nothing to poll for. `enqueued` lands via the merge
				// queue, which can take several merge groups to settle, so it's transitional like `pending`.
				if (submitted.data.status !== 'pending' && submitted.data.status !== 'enqueued') {
					if (submitted.data.status === 'failed') {
						Logger.warn(
							scope,
							`Stacked merge refused: ${submitted.data.details?.message ?? 'no reason given'}`,
						);
					}
					return submitted.data.status === 'merged';
				}

				uuid = submitted.data.details?.uuid;
			} catch (ex) {
				// A merge request is already in flight (a retry, or a double-click) — adopt its ticket and
				// poll that instead of reporting a failure for a merge that is actually running.
				uuid = getAsyncMergeUuidFromConflict(ex);
				if (uuid == null) throw ex;
			}

			if (uuid == null) return false;

			// The stack merges server-side one layer at a time, so this can take a while. Poll on a
			// fixed interval and give up rather than hang forever if the ticket never settles.
			for (let attempt = 0; attempt < maxAsyncMergePolls; attempt++) {
				if (cancellation?.aborted) throw new CancellationError();

				await new Promise(resolve => setTimeout(resolve, asyncMergePollIntervalMs));

				const polled = await this.requestPreview<{ data: GitHubAsyncMergeResult }>(
					provider,
					token,
					'GET /repos/{owner}/{repo}/pulls/{pull_number}/merge-async/{uuid}',
					{
						owner: owner,
						repo: repo,
						pull_number: pullNumber,
						uuid: uuid,
						baseUrl: options?.baseUrl,
					},
					scope,
					cancellation,
				);

				if (polled.data.status === 'pending' || polled.data.status === 'enqueued') continue;

				if (polled.data.status === 'failed') {
					Logger.warn(scope, `Stacked merge failed: ${polled.data.details?.message ?? 'no reason given'}`);
				}
				return polled.data.status === 'merged';
			}

			Logger.warn(scope, `Timed out waiting for stacked merge of ${owner}/${repo}#${pullNumber}`);
			return false;
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			Logger.error(ex, scope);
			throw this.handleException(ex, provider, scope);
		}
	}

	@trace({
		args: (provider, token, nodeId, expectedSourceSha) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			nodeId: nodeId,
			expectedSourceSha: expectedSourceSha,
		}),
	})
	async mergePullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		nodeId: string,
		expectedSourceSha: string,
		options?: { mergeMethod?: PullRequestMergeMethod; baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<boolean> {
		const scope = getScopedLogger();
		interface QueryResult {
			mergePullRequest: { pullRequest: { id: string } | null | undefined } | null | undefined;
		}

		let githubMergeStrategy;
		switch (options?.mergeMethod) {
			case PullRequestMergeMethod.Merge: {
				githubMergeStrategy = 'MERGE';
				break;
			}

			case PullRequestMergeMethod.Rebase: {
				githubMergeStrategy = 'REBASE';
				break;
			}

			case PullRequestMergeMethod.Squash: {
				githubMergeStrategy = 'SQUASH';
				break;
			}
		}

		try {
			const query = `mutation mergePullRequest(
	$id: ID!
	$expectedSourceSha: GitObjectID!
	$mergeMethod: PullRequestMergeMethod
) {
	mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $expectedSourceSha, mergeMethod: $mergeMethod }) {
		pullRequest {
			id
		}
	}
}`;

			const rsp = await this.graphql<QueryResult>(
				provider,
				token,
				query,
				{
					id: nodeId,
					expectedSourceSha: expectedSourceSha,
					mergeMethod: githubMergeStrategy,
					baseUrl: options?.baseUrl,
				},
				scope,
				cancellation,
			);

			return rsp?.mergePullRequest?.pullRequest?.id === nodeId;
		} catch (ex) {
			throw this.handleException(ex, provider, scope);
		}
	}

	/**
	 * Adds a pull request to its base branch's merge queue, at the back (no `jump`). GitHub takes no merge method here:
	 * the base branch's ruleset decides it. `expectedHeadSha` makes GitHub refuse a head that moved since it was read.
	 *
	 * GitHub's refusals come back as a `failed` result saying why (see {@link toGitHubMergeQueueActionFailure}),
	 * without prompting to re-authenticate on a FORBIDDEN, which here means the account may not queue, not that the
	 * token is bad. A failure to reach GitHub, a refused credential or a rate limit is thrown as from any other request,
	 * and cancellation throws `CancellationError`. Like every mutation it is never retried. github.com only, like the
	 * merge-queue reads: `unsupported` on GitHub Enterprise Server, whose schema isn't verified to have it.
	 */
	@trace({
		args: (provider, token, nodeId, expectedHeadSha) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			nodeId: nodeId,
			expectedHeadSha: expectedHeadSha,
		}),
	})
	async enqueuePullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		nodeId: string,
		expectedHeadSha: string,
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<PullRequestMergeQueueActionResult> {
		const scope = getScopedLogger();
		if (!isGitHubDotCom(options)) return { status: 'failed', reason: 'unsupported' };

		try {
			return await this.enqueuePullRequestCore(nodeId, expectedHeadSha, (query, variables) =>
				this.graphql<EnqueuePullRequestResponse>(
					provider,
					token,
					query,
					{ ...variables, baseUrl: options?.baseUrl },
					scope,
					cancellation,
				),
			);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			const failure = toGitHubMergeQueueActionFailure(ex);
			if (failure != null) {
				scope?.warn(`GitHub refused to enqueue: ${failure.reason} (${failure.message})`);
				return { status: 'failed', ...failure };
			}

			throw this.handleException(ex, provider, scope);
		}
	}

	private async enqueuePullRequestCore(
		nodeId: string,
		expectedHeadSha: string,
		request: (query: string, variables: RequestParameters) => Promise<EnqueuePullRequestResponse | undefined>,
	): Promise<PullRequestMergeQueueActionResult> {
		const query = `mutation enqueuePullRequest(
	$id: ID!
	$expectedHeadOid: GitObjectID!
) {
	enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $expectedHeadOid }) {
		mergeQueueEntry {
			${gqlMergeQueueEntryFields}
		}
	}
}`;

		const rsp = await request(query, { id: nodeId, expectedHeadOid: expectedHeadSha });

		const entry = rsp?.enqueuePullRequest?.mergeQueueEntry;
		return { status: 'queued', entry: entry != null ? fromGitHubMergeQueueEntry(entry) : undefined };
	}

	private async enqueuePullRequestForWrite(
		nodeId: string,
		expectedHeadSha: string,
		request: (query: string, variables: RequestParameters) => Promise<EnqueuePullRequestResponse | undefined>,
	): Promise<PullRequestMergeQueueActionResult> {
		try {
			return await this.enqueuePullRequestCore(nodeId, expectedHeadSha, request);
		} catch (ex) {
			const graphqlError = getGraphqlResponseError(ex);
			const partial = (graphqlError?.data as EnqueuePullRequestResponse | undefined)?.enqueuePullRequest
				?.mergeQueueEntry;
			if (partial?.state != null && partial.enqueuedAt != null) {
				return { status: 'queued', entry: fromGitHubMergeQueueEntry(partial) };
			}

			if (
				graphqlError?.errors?.some(error => error.path?.[0] === 'enqueuePullRequest' && error.path.length > 1)
			) {
				return { status: 'failed', reason: 'unknown' };
			}

			const failure = toGitHubMergeQueueActionFailure(ex);
			if (failure != null && failure.reason !== 'unknown') {
				return { status: 'failed', ...failure };
			}

			throw ex;
		}
	}

	/**
	 * Removes a pull request from its base branch's merge queue, losing its place there. Fails and throws as
	 * {@link enqueuePullRequest} does, and is github.com only like it.
	 */
	@trace({
		args: (provider, token, nodeId) => ({
			provider: provider.name,
			token: `<token:${token.microHash}>`,
			nodeId: nodeId,
		}),
	})
	async dequeuePullRequest(
		provider: Provider,
		token: GitHubTokenInfo,
		nodeId: string,
		options?: { baseUrl?: string },
		cancellation?: AbortSignal,
	): Promise<PullRequestMergeQueueActionResult> {
		const scope = getScopedLogger();
		if (!isGitHubDotCom(options)) return { status: 'failed', reason: 'unsupported' };

		try {
			await this.graphql<DequeuePullRequestResponse>(
				provider,
				token,
				dequeuePullRequestMutation,
				{ id: nodeId, baseUrl: options?.baseUrl },
				scope,
				cancellation,
			);

			return { status: 'dequeued' };
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			const failure = toGitHubMergeQueueActionFailure(ex);
			if (failure != null) {
				scope?.warn(`GitHub refused to dequeue: ${failure.reason} (${failure.message})`);
				return { status: 'failed', ...failure };
			}

			throw this.handleException(ex, provider, scope);
		}
	}
}

/**
 * The wordings {@link toGitHubMergeQueueActionFailure} recognizes, tried in order against the lowercased message.
 * Each was observed live (2026-11-06) as a GraphQL `UNPROCESSABLE` error, and is matched tightly to GitHub's fixed
 * phrasing: "Pull request is already in the queue" (enqueue of a queued pull request), "Failed to add PR #N: expected
 * head oid does not match the current head oid" (enqueue at a stale head), "Pull request is closed" (enqueue of a
 * merged or closed pull request) and "Pull request is in draft" (enqueue of a draft). Dequeue of a pull request that isn't queued is refused with only the generic
 * `Failed to remove PR #N "<title>"`, which embeds the pull request's title, so it matches nothing here (a title like
 * "Fix merge conflict" must not read as a conflict) and falls through to `unknown`.
 */
const mergeQueueActionFailurePatterns: readonly (readonly [PullRequestMergeQueueActionFailureReason, RegExp])[] = [
	['already-queued', /\bis already in the queue\b/],
	['head-changed', /\bexpected head oid does not match\b/],
	['not-allowed', /^pull request is (?:closed|in draft)\b/],
];

function getGraphqlResponseError(ex: unknown): GraphqlResponseError<unknown> | undefined {
	const original = ex instanceof AuthenticationError || ex instanceof RequestNotFoundError ? ex.original : ex;
	return original instanceof GraphqlResponseError ? original : undefined;
}

/**
 * Why GitHub refused to add a pull request to its merge queue or remove it, from the error its GraphQL answer carried
 * (`errors[]`, which `graphql` throws as a `GraphqlResponseError`, or wraps in an `AuthenticationError` for FORBIDDEN
 * and a `RequestNotFoundError` for NOT_FOUND). `undefined` for anything that isn't GitHub's answer about the action
 * — a failure to reach it, a refused credential (HTTP 401/403), a rate limit — which the caller handles like any
 * other request's failure.
 *
 * Only the wordings observed live (2026-11-06; see {@link mergeQueueActionFailurePatterns}) are recognized. Dequeue's
 * refusal is generic and embeds the pull request's title, so it is never matched by wording and maps to `unknown`.
 * When no message matches, the error's `type` decides (FORBIDDEN is `permission`), and anything else is `unknown`.
 * The message is GitHub's own, for logs, never for display.
 */
export function toGitHubMergeQueueActionFailure(
	ex: unknown,
): { reason: PullRequestMergeQueueActionFailureReason; message: string } | undefined {
	const error = getGraphqlResponseError(ex)?.errors?.[0];
	if (error == null) return undefined;

	const message = error.message ?? '';
	const text = message.toLowerCase();

	const matched = mergeQueueActionFailurePatterns.find(([, pattern]) => pattern.test(text));
	if (matched != null) return { reason: matched[0], message: message };

	// A NOT_FOUND names the pull request's node id, which the caller just read, so it says nothing about the queue:
	// most likely a repository the account can no longer see. `unknown`, like any other unrecognized refusal.
	return { reason: error.type === 'FORBIDDEN' ? 'permission' : 'unknown', message: message };
}

/**
 * Every issue read's presence table assumes the body was selected, so a read without `includeBody` is left
 * untagged (unknown) rather than claiming a description it never fetched.
 */
function issueProjection(
	projection: IssueProjection,
	options: { includeBody?: boolean } | undefined,
): IssueProjection | undefined {
	return options?.includeBody ? projection : undefined;
}

function isGitHubDotCom(options?: { baseUrl?: string }) {
	return options?.baseUrl == null || options.baseUrl === 'https://api.github.com';
}

// Translates the requested PR states into a GitHub search state qualifier. GitHub search treats
// `is:closed` as closed-or-merged, `is:merged` as its subset, and `is:unmerged` as open + closed
// (not-merged), so `closed` and `merged` (distinct in our model) map to `is:closed is:unmerged` and
// `is:merged`. `undefined` preserves the historical open-only default.
export function toGitHubSearchStateQualifier(include: PullRequestState[] | undefined): string {
	if (include == null) return 'is:open';

	const opened = include.includes('opened');
	const closed = include.includes('closed');
	const merged = include.includes('merged');

	if (opened && closed && merged) return ''; // all states -> no qualifier
	if (opened && closed) return 'is:unmerged';
	if (closed && merged) return 'is:closed';
	if (opened && merged) throw new Error('GitHub cannot express opened and merged as one search state qualifier');
	if (opened) return 'is:open';
	if (merged) return 'is:merged';
	if (closed) return 'is:closed is:unmerged';
	return 'is:open'; // empty include -> default
}

export function filterPullRequestsBySearchState<T extends { state: PullRequestState }>(
	pullRequests: T[],
	include: PullRequestState[] | undefined,
): T[] {
	const states = include?.length ? include : (['opened'] satisfies PullRequestState[]);
	const allowedStates = new Set<PullRequestState>(states);
	// There are only 3 possible states, so a full set means every state is allowed; use the deduped set
	// size rather than the raw length so duplicates (e.g. `['opened', 'opened', 'closed']`) don't skip filtering.
	if (allowedStates.size === 3) return pullRequests;

	return pullRequests.filter(pr => allowedStates.has(pr.state));
}

function requiresGitHubPullRequestStateFacets(include: PullRequestState[] | undefined): boolean {
	if (include == null || include.length === 0) return false;

	const uniqueStates = new Set<PullRequestState>(include);
	return uniqueStates.size === 2 && uniqueStates.has('opened') && uniqueStates.has('merged');
}
