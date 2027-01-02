import { formatDate, fromNow } from '@gitlens/utils/date.js';
import { loggable } from '@gitlens/utils/decorators/log.js';
import { serializable } from '@gitlens/utils/decorators/serializable.js';
import type { RequireSome, RequireSomeWithProps } from '@gitlens/utils/types.js';
import type { IssueLabel, IssueProject, IssueRepository } from './issue.js';
import type {
	IssueMilestone,
	IssueOrPullRequest,
	IssueOrPullRequestState as PullRequestState,
} from './issueOrPullRequest.js';
import type { ProviderReference } from './remoteProvider.js';
import type { RepositoryIdentityDescriptor } from './repositoryIdentities.js';

export type { PullRequestState };

/**
 * The read that produced a pull request row, as a key for `getPullRequestFieldPresence` (`@gitlens/integrations`). It
 * names a READ, not a field set: the same tag can carry different fields on different providers.
 */
export type PullRequestProjection =
	/** A single-item read: by number, for a branch, or for a commit. */
	| 'point'
	/** The filtered search with the full projection, and the host's "my pull requests" search. */
	| 'search'
	/** The filtered search with `summary`. */
	| 'search-summary'
	/** The free-text search (`searchPullRequests`). */
	| 'text-search'
	/** An account-wide sweep with the full projection (`includeReviews`). */
	| 'account'
	/** An account-wide list or sweep with the lightweight projection. */
	| 'account-summary'
	/** A repository-scoped list or sweep. */
	| 'repos'
	/** A repository-scoped list with `summary`. */
	| 'repos-summary'
	/** The coordinate and branch batch reads. */
	| 'batch';

export interface PullRequestShape extends IssueOrPullRequest {
	readonly state: PullRequestState;
	readonly author: PullRequestMember;
	/**
	 * Canonical base-repository identity returned by the provider. Some providers
	 * scope pull-request ids to a repository, so consumers must not have to infer
	 * identity from optional refs or URLs.
	 */
	readonly repository?: IssueRepository;
	readonly mergedDate?: Date;
	readonly refs?: PullRequestRefs;
	readonly isDraft?: boolean;
	readonly additions?: number;
	readonly deletions?: number;
	readonly filesChanged?: number;
	readonly body?: string;
	readonly mergeableState?: PullRequestMergeableState;
	readonly reviewDecision?: PullRequestReviewDecision;
	readonly reviewRequests?: PullRequestReviewer[];
	/**
	 * Reviews already submitted, as opposed to the still-pending {@link reviewRequests}. Absent means the read
	 * didn't fetch reviews; empty means nobody has reviewed — but only where the read actually fetched them, which
	 * is provider- and read-dependent: ask `getPullRequestFieldPresence` (`@gitlens/integrations`) for the row's
	 * `reviews` group rather than trusting an empty array.
	 * {@link PullRequestReviewer.commitOid} is the narrower promise: only the full GitHub/GHE projection has it.
	 */
	readonly latestReviews?: PullRequestReviewer[];
	readonly assignees?: PullRequestMember[];
	/** `undefined` means not read; ask `getPullRequestFieldPresence` (`@gitlens/integrations`) for the row's `labels` group. */
	readonly labels?: IssueLabel[];
	readonly project?: IssueProject;
	readonly stack?: PullRequestStackInfo;
	/**
	 * The pull request's place in its base branch's merge queue. Absent means either not queued or not fetched — ask
	 * `getPullRequestFieldPresence` (`@gitlens/integrations`) for the row's `mergeQueue` group to tell them apart.
	 * Only GitHub.com reports one.
	 */
	readonly mergeQueue?: PullRequestMergeQueueEntry;
	/**
	 * Whether the base branch accepts this pull request only through a merge queue, so merging it means adding it to
	 * the queue. `undefined` means not read; read wherever `mergeQueue` is (the same `mergeQueue` field group).
	 */
	readonly mergeQueueRequired?: boolean;
	/**
	 * The pull request's latest removal from its merge queue, set only while that removal is its latest merge-queue
	 * event (it hasn't rejoined since) and the removal didn't merge it. It stays set however much later the pull
	 * request changes, so ask `isPullRequestMergeQueueRemovalCurrent` whether it still describes the pull request.
	 * Read wherever `mergeQueue` is (the same `mergeQueue` field group); absent there means no such removal.
	 */
	readonly mergeQueueRemoval?: PullRequestMergeQueueRemoval;
	/**
	 * The head commit's individual check results. `undefined` means not read; empty means read and the head has no
	 * checks. Only GitHub and GitHub Enterprise read them, and only for a read that asks (`checkRuns`); ask
	 * `getPullRequestFieldPresence` (`@gitlens/integrations`) for the row's `checkRuns` group.
	 */
	readonly checkRuns?: readonly PullRequestCheckRun[];
	/** Set when the head has more checks than {@link checkRuns} holds. Read wherever `checkRuns` is. */
	readonly checkRunsTruncated?: true;
	readonly number?: number;
	readonly authoredByMe?: boolean;
	/**
	 * The current account as this pull request's members identify it: the identity its people were matched against,
	 * present whenever it was resolved (see {@link viewerUnresolved} for an Azure DevOps row it couldn't be for). {@link authoredByMe} is matched against it too, and stays `undefined` when the
	 * row has no author, though its reviewers or assignees still get this. A consumer matching {@link reviewRequests}
	 * or {@link latestReviews} entries to the current user compares against this, not the account `getCurrentAccount`
	 * returns: Azure DevOps can know one person by another id in each organization (Azure DevOps Server: collection)
	 * than the account's, and the members carry the organization's. Core matches `username` too only on GitHub and
	 * GitHub Enterprise, whose rows key people by login.
	 */
	readonly viewer?: { readonly id: string; readonly username?: string };
	/**
	 * Set, and only ever `true`, on an Azure DevOps row that names someone (its author, a reviewer or an assignee)
	 * whose organization's (Azure DevOps Server: collection's) identity the read tried and failed to resolve: its
	 * `ConnectionData` failed, answered without an identity, or didn't answer within 10 seconds. Such a row has neither
	 * {@link viewer} nor {@link authoredByMe}, and neither the account `getCurrentAccount` returns nor anyone else can
	 * be matched against its people: whether it is the current user's, or asks for their review, is unknown, not "no".
	 * Absent everywhere else, so a row with neither field is still one whose identity wasn't resolved for another
	 * reason (a read that doesn't resolve it, or a failed account read), as before.
	 */
	readonly viewerUnresolved?: true;
	/** The read that produced this row. Absent means unknown: a legacy row, or a provider or read not yet tagged. */
	readonly projection?: PullRequestProjection;
	/**
	 * The change stamp `getPullRequestsBatch` (`@gitlens/integrations`) would give this row. Set only by a sweep asked
	 * for `etagIncludes`, and only on a row as complete as that batch read's.
	 */
	readonly etag?: string;
}

@loggable(i => i.id)
@serializable
export class PullRequest implements PullRequestShape {
	declare readonly capturedAt?: number;
	declare readonly captureId?: string;
	declare readonly etag?: string;
	readonly type = 'pullrequest';

	constructor(
		public readonly provider: ProviderReference,
		public readonly author: PullRequestMember,
		public readonly id: string,
		public readonly nodeId: string | undefined,
		public readonly title: string,
		public readonly url: string,
		public readonly repository: IssueRepository,
		public readonly state: PullRequestState,
		public readonly createdDate: Date,
		public readonly updatedDate: Date,
		public readonly closedDate?: Date,
		public readonly mergedDate?: Date,
		public readonly mergeableState?: PullRequestMergeableState,
		public readonly viewerCanUpdate?: boolean,
		public readonly refs?: PullRequestRefs,
		public readonly isDraft?: boolean,
		public readonly additions?: number,
		public readonly deletions?: number,
		public readonly commentsCount?: number,
		public readonly thumbsUpCount?: number,
		public readonly reviewDecision?: PullRequestReviewDecision,
		public readonly reviewRequests?: PullRequestReviewer[],
		public readonly latestReviews?: PullRequestReviewer[],
		public readonly assignees?: PullRequestMember[],
		public readonly statusCheckRollupState?: PullRequestStatusCheckRollupState,
		public readonly project?: IssueProject,
		public readonly version?: number,
		public readonly commitCount?: number,
		public readonly stack?: PullRequestStackInfo,
		public readonly filesChanged?: number,
		/** The pull request's description, as markdown. */
		public readonly body?: string,
		public readonly number?: number,
		public readonly authoredByMe?: boolean,
		public readonly projection?: PullRequestProjection,
		public readonly viewer?: { readonly id: string; readonly username?: string },
		public readonly viewerUnresolved?: true,
		public readonly milestone?: IssueMilestone | null,
		public readonly mergeQueue?: PullRequestMergeQueueEntry,
		public readonly mergeQueueRequired?: boolean,
		public readonly mergeQueueRemoval?: PullRequestMergeQueueRemoval,
		public readonly checkRuns?: readonly PullRequestCheckRun[],
		public readonly checkRunsTruncated?: true,
		public readonly labels?: IssueLabel[],
	) {}

	get closed(): boolean {
		return this.state === 'closed';
	}

	static is(pr: unknown): pr is PullRequest {
		return pr instanceof PullRequest;
	}

	static formatDate(pr: PullRequestShape, format?: string | null): string {
		return formatDate(pr.mergedDate ?? pr.closedDate ?? pr.updatedDate, format ?? 'MMMM Do, YYYY h:mma');
	}

	static formatDateFromNow(pr: PullRequestShape): string {
		return fromNow(pr.mergedDate ?? pr.closedDate ?? pr.updatedDate);
	}

	static formatDateWithStyle(
		pr: PullRequestShape,
		formatting: { dateStyle: string; dateFormat: string | null },
	): string {
		return formatting.dateStyle === 'absolute'
			? PullRequest.formatDate(pr, formatting.dateFormat)
			: PullRequest.formatDateFromNow(pr);
	}
}

export const enum PullRequestReviewDecision {
	Approved = 'Approved',
	ChangesRequested = 'ChangesRequested',
	ReviewRequired = 'ReviewRequired',
}

export const enum PullRequestMergeableState {
	Unknown = 'Unknown',
	Mergeable = 'Mergeable',
	Conflicting = 'Conflicting',
	FailingChecks = 'FailingChecks',
	BlockedByPolicy = 'BlockedByPolicy',
}

/** Where a queued pull request stands in its merge queue. Mirrors GitHub's `MergeQueueEntryState`. */
export const enum PullRequestMergeQueueState {
	Queued = 'Queued',
	/** Waiting for its required checks to pass. */
	AwaitingChecks = 'AwaitingChecks',
	Mergeable = 'Mergeable',
	Unmergeable = 'Unmergeable',
	Locked = 'Locked',
}

export const enum PullRequestStatusCheckRollupState {
	Success = 'success',
	Pending = 'pending',
	Failed = 'failed',
}

export const enum PullRequestMergeMethod {
	Merge = 'merge',
	Squash = 'squash',
	Rebase = 'rebase',
}

export const enum PullRequestReviewState {
	Approved = 'APPROVED',
	ChangesRequested = 'CHANGES_REQUESTED',
	Commented = 'COMMENTED',
	Dismissed = 'DISMISSED',
	Pending = 'PENDING',
	ReviewRequested = 'REVIEW_REQUESTED',
}

export interface PullRequestComparisonRefs {
	repoPath: string;
	base: { ref: string; label: string };
	head: { ref: string; label: string };
}

export interface PullRequestMember {
	id: string;
	/**
	 * Absent when the provider exposes no display name for the member — same contract as `IssueMember.name`: a
	 * fallback invented here can't be told apart from a real name downstream, so each consumer picks its own
	 * presentation.
	 */
	name?: string;
	/** The provider's handle for this person, when it has one — GitHub's login, Azure's `uniqueName` (a UPN,
	 *  so an email), Bitbucket's mutable `nickname`. Display/labelling only: it is neither guaranteed present
	 *  (GitLab's native mapper has none) nor a stable identity, so never key a match off it. */
	username?: string;
	avatarUrl?: string;
	url?: string;
}

/** Provider-neutral relationship facets shared by PR listings and filtered PR search. */
export enum PullRequestFilter {
	Author = 'author',
	Assignee = 'assignee',
	ReviewRequested = 'review-requested',
	/**
	 * PRs the user has already reviewed (GitHub `reviewed-by:@me`), as opposed to `ReviewRequested` (a
	 * still-pending request). Distinguishes "waiting on the author after my review" from "waiting for my
	 * review". Not expressible on the repo-scoped listing — no provider SDK exposes a reviewed-by axis there —
	 * so it is advertised for the account-wide read and for the filtered search (which can still bound itself
	 * to repositories or an org), never under `supportedPullRequestFilters`.
	 */
	Reviewed = 'reviewed-by',
	Mention = 'mention',
}

/** Selects which pull request states a read should include. `all` covers open + closed + merged. */
export type PullRequestStateFilter = 'open' | 'closed' | 'merged' | 'all';

/**
 * A field a pull-request read can be ordered by, provider-neutral.
 *
 * Only two, and deliberately so — unlike {@link IssueSortField} this is the INTERSECTION of what GitHub's PR
 * search can order by server-side and what a {@link PullRequestShape} carries, because the filtered PR search
 * always merges its relationship × state facets in the facade and so must re-order the union itself (see
 * `getPullRequestComparator`). `created` and `updated` are both. A field GitHub cannot order PRs by, or one a
 * merged page can't reproduce, is left out rather than advertised and then approximated: relevance is unstable
 * and has no comparable value on a merge, and priority is not a pull-request concept on any provider that has PRs.
 */
export type PullRequestSortField =
	/** Creation date. */
	| 'created'
	/** Last activity. */
	| 'updated';

/**
 * How a pull-request read is ordered, as `field:direction` — the same serializable shape {@link IssueSorting}
 * and `BranchSorting` use, so a consumer can persist it, compare it, or bind it straight to a setting or dropdown.
 */
export type PullRequestSorting = `${PullRequestSortField}:asc` | `${PullRequestSortField}:desc`;

/**
 * The order the filtered pull-request search applies when the caller asks for none: most recently updated first,
 * which is what it served before ordering was an option. Named once rather than per layer — the criteria model
 * documents it, the GitHub query emits it, and the result-ceiling warning quotes it — so the three cannot
 * disagree about what "the default" is.
 */
export const defaultPullRequestSort: PullRequestSorting = 'updated:desc';

/**
 * What the filtered pull-request search narrows on.
 *
 * Structured rather than a provider query string so callers can send free text without giving it a qualifier
 * channel, and can check {@link PullRequestSearchCapabilities} before issuing a read. Every requested criterion
 * is validated all-or-nothing before the provider runs; unsupported criteria never fall through to a wider
 * result set whose paging would no longer describe the returned items.
 *
 * Relationships are OR-ed, as are states. Omitting `relationships` removes the current-user constraint, which is
 * only safe when the manager call supplies a repository or organization scope. Omitting `states` reads open PRs.
 */
export interface PullRequestSearchCriteria {
	/**
	 * Free text matched by the provider's own relevance rules. Tokens that look like provider qualifiers are
	 * removed before the query is built, so text cannot change the search's scope or state.
	 */
	text?: string;
	/** Current-user relationship facets to union. Empty/omitted means no relationship constraint. */
	relationships?: PullRequestFilter[];
	/** Pull request states to union. Empty/omitted reads open PRs; `all` subsumes every other member. */
	states?: PullRequestStateFilter[];
	/** ISO date (`YYYY-MM-DD`). The most effective narrowing criterion by far on a large scope. */
	updatedAfter?: string;
	/** ISO date (`YYYY-MM-DD`). */
	createdAfter?: string;
	/** Includes PRs from archived repositories. They are excluded by default. */
	includeArchived?: boolean;
	/**
	 * Narrows on draft state: `true` returns only drafts, `false` only ready-for-review PRs. Omitted places no
	 * constraint. A boolean rather than a truthy flag because `false` is a distinct request, not the absence of one.
	 */
	draft?: boolean;
	/**
	 * How to order the results. Omitted means `updated:desc`, which is what this search has always served.
	 *
	 * Validated all-or-nothing against {@link PullRequestSearchCapabilities.sorts} like every other criterion: a
	 * key the provider can't express server-side refuses the WHOLE read rather than falling back to the default,
	 * because combined with the provider's result ceiling another order returns a different subset than was asked
	 * for and the paging that comes with it describes that other subset. Do not change it mid-pagination — a
	 * cursor carries the sort it was produced under; drop the cursor instead of threading it under a new key.
	 */
	sort?: PullRequestSorting;
	/**
	 * UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`). Returns pull requests in every state updated at or after it, oldest
	 * update first, and the result's `openCount`. Requires `states` omitted or `['all']`, `sort` omitted or
	 * `updated:asc`, and at most one relationship; anything else is refused.
	 */
	changedSince?: string;
}

/**
 * Which {@link PullRequestSearchCriteria} fields and manager-level scopes a provider can express server-side.
 * An empty `relationships` means the provider has no filtered PR search at all.
 */
export interface PullRequestSearchCapabilities {
	/** Current-user relationship facets the provider can union. Empty means the search itself is unsupported. */
	relationships: PullRequestFilter[];
	/** Individual state values the provider can union in one logical search. */
	states: PullRequestStateFilter[];
	text: boolean;
	updatedAfter: boolean;
	createdAfter: boolean;
	includeArchived: boolean;
	/** Whether the provider can constrain the search by draft state server-side. */
	draft: boolean;
	/** Whether the manager's repository-descriptor scope is supported. */
	repositoryScope: boolean;
	/** Whether the manager's organization scope is supported. */
	organizationScope: boolean;
	/**
	 * Sort keys the search can express server-side. Always contains at least `updated:desc` — the historical
	 * default — when the search exists at all, so it is never empty for a usable surface; a provider without a
	 * filtered PR search reports an empty `relationships`, which is already the signal there is no surface to order.
	 */
	sorts: PullRequestSorting[];
	/** Whether {@link PullRequestSearchCriteria.changedSince} and the open count it returns are supported. */
	changedSince: boolean;
}

export interface PullRequestRef {
	/**
	 * `undefined` when the ref's repository was deleted (a removed fork): GitHub's rows say so, with `exists` false.
	 * provider-apis' converters fill `''` instead, so test for a value rather than for `undefined`.
	 */
	owner: string | undefined;
	/**
	 * The repository's name, never a path: a GitLab nested group is all {@link owner}. `undefined` (or `''`) when the
	 * ref's repository was deleted, as {@link owner}.
	 */
	repo: string | undefined;
	branch: string;
	sha: string;
	exists: boolean;
	/**
	 * Web URL of the ref's repository. `undefined` when the provider cannot resolve it — Azure DevOps embeds an
	 * abbreviated repository reference in a pull request, so a fork's URL may need a lookup that can fail.
	 */
	url: string | undefined;
	/** HTTPS clone URL of the ref's repository, when the provider exposes it. */
	cloneHttps?: string;
	/** SSH clone URL of the ref's repository, when the provider exposes it. */
	cloneSsh?: string;
	/** Best-effort flag: whether the ref's repository is a fork. `undefined` when the provider can't tell. */
	isFork?: boolean;
}

export interface PullRequestRefs {
	base: PullRequestRef & { url: string };
	head: PullRequestRef;
	isCrossRepository: boolean;
}

/**
 * A pull request's membership in a stack — an ordered chain of dependent pull requests where each
 * targets the branch of the one below it.
 *
 * `baseRef` is the stack's ultimate target (its trunk) and is NOT the same as `refs.base`, which for
 * anything above the bottom layer names the layer below. Use `refs.base` to diff a single layer; use
 * `baseRef` to answer where the work ultimately lands.
 */
export interface PullRequestStackInfo {
	/**
	 * Opaque, and NOT comparable across read paths: GitHub's GraphQL selection returns a node id
	 * (`PRS_kwDO…`) while its REST stacks endpoint returns a numeric id (`1347135`) that we stringify —
	 * both verified against the same live stack. Use {@link number} to identify a stack; two views of one
	 * stack agree there and will not agree here.
	 */
	id: string;
	/** Identifies the stack within its repository. */
	number: number;
	/** Total pull requests in the stack. */
	size: number;
	/** This pull request's layer, 1-based, where 1 is closest to `baseRef`. */
	position: number;
	/** The branch the bottom of the stack targets. */
	baseRef: string;
	/** How many of the stack's layers have merged; they stay counted in {@link size} and `position`.
	 *  `undefined` when the read didn't fetch it. */
	mergedLayers?: number;
}

/**
 * One layer of a stack — the pull request occupying it, and the head ref a rebase or push needs to act
 * on. Unlike {@link PullRequestStackInfo}, which locates a single pull request within a stack, this is
 * the per-layer detail a caller walking the whole stack needs, e.g. to cascade a rebase bottom to top.
 */
export interface PullRequestStackLayer {
	/** The pull request's number. */
	number: number;
	/** The pull request's head branch name, without a remote prefix. */
	headRef: string;
	/** The head branch's tip when the stack was read. */
	headSha: string;
	/** `true` once this layer has landed. */
	merged: boolean;
	/** `true` while this layer is still a draft. */
	draft: boolean;
}

/**
 * A stack's layers, ordered bottom to top. `baseRef` is the stack's ultimate target (its trunk), the
 * same distinction drawn on {@link PullRequestStackInfo} — it is NOT the base of any individual layer
 * above the bottom, which targets the layer below it instead.
 */
export interface PullRequestStackLayers {
	/** Opaque and not comparable across read paths — see {@link PullRequestStackInfo.id}. */
	id: string;
	number: number;
	/** The branch the bottom of the stack targets. */
	baseRef: string;
	/** The stack's layers, ordered bottom (closest to {@link baseRef}) to top. */
	layers: PullRequestStackLayer[];
}

/** A pull request's entry in its base branch's merge queue. */
export interface PullRequestMergeQueueEntry {
	state: PullRequestMergeQueueState;
	/** When the pull request joined the queue. */
	enqueuedAt: Date;
	/**
	 * When the provider expects it to merge: its estimate of the time remaining, fixed to a date when the entry was
	 * read, so it counts down while the entry is held rather than restarting at each render. Absent when the provider
	 * gives none; may already be past on an entry held a while.
	 */
	estimatedMergeAt?: Date;
	/** The merge queue's web URL. */
	url?: string;
	/**
	 * The entry's 1-based place in the queue, in enqueue order. Absent when the provider gives none. It moves as the
	 * entries ahead of it merge or leave, so it is never an etag input: an `unchanged` row's position can be stale.
	 */
	position?: number;
}

/** A pull request's removal from its base branch's merge queue, other than by merging. */
export interface PullRequestMergeQueueRemoval {
	/**
	 * The provider's own reason, passed through as given — GitHub's include `failed_checks` and `manual`, and others
	 * are undocumented. Empty when the provider gives none. Classify it with `getPullRequestMergeQueueRemovalKind`.
	 */
	reason: string;
	/** When the pull request was removed. */
	removedAt: Date;
}

/** One check on a pull request's head commit: a check run, or a commit status. */
export interface PullRequestCheckRun {
	/** Opaque: compare for equality or hand back to core, never parse. */
	readonly id: string;
	readonly kind: 'check-run' | 'status';
	/** A check run's name, or a commit status's context. */
	readonly name: string;
	/** The workflow an Actions check run belongs to. */
	readonly workflowName?: string;
	readonly status: PullRequestCheckRunStatus;
	/** Set once `status` is `completed`. */
	readonly conclusion?: PullRequestCheckRunConclusion;
	readonly url?: string;
	/** Whether the base branch requires it to pass. `undefined` means not read (only GitHub.com reads it). */
	readonly required?: boolean;
	readonly startedAt?: Date;
	readonly completedAt?: Date;
	/** Whether the check has output or a job log to read. */
	readonly hasLog: boolean;
}

export type PullRequestCheckRunStatus = 'queued' | 'in-progress' | 'waiting' | 'pending' | 'requested' | 'completed';

export type PullRequestCheckRunConclusion =
	| 'success'
	| 'failure'
	| 'neutral'
	| 'cancelled'
	| 'skipped'
	| 'timed-out'
	| 'action-required'
	| 'stale'
	| 'startup-failure'
	| 'error';

/** A check's log tail, or why it has none. Exactly one of `log` and `unavailable` is set. */
export type PullRequestCheckLog =
	| { readonly log: PullRequestCheckLogText; readonly unavailable?: never }
	| { readonly unavailable: PullRequestCheckLogUnavailableReason; readonly log?: never };

/** The last lines of a check's log. `truncated` means earlier lines exist that `text` doesn't hold. */
export interface PullRequestCheckLogText {
	readonly text: string;
	readonly lineCount: number;
	readonly truncated: boolean;
	/** An Actions job's log, or another check run's output (its title, summary and text). */
	readonly source: 'actions-job-log' | 'check-run-output';
}

/**
 * `'no-log'`: the check has nothing to read. `'log-not-ready'`: its job is still running. `'log-expired'`: its job
 * finished but the host no longer keeps the log. `'log-too-large'`: the host would only serve the log whole, and it is
 * larger than a read takes, so its last lines can't be told apart from its middle.
 */
export type PullRequestCheckLogUnavailableReason = 'no-log' | 'log-not-ready' | 'log-expired' | 'log-too-large';

/** Why adding a pull request to its merge queue, or removing it, failed. */
export type PullRequestMergeQueueActionFailureReason =
	/** Adding a pull request that is already queued. */
	| 'already-queued'
	/** The pull request's head moved since it was read, so the head it was asked to queue is stale. */
	| 'head-changed'
	/** The host refused the action for the pull request's own state: its base branch has no merge queue, it is a
	 *  draft or closed, or it doesn't meet the queue's requirements. */
	| 'not-allowed'
	/** The account may not add to or remove from this queue. */
	| 'permission'
	/** The host (or this integration) has no merge queue to act on. */
	| 'unsupported'
	/** Anything else, including a failure to reach the host. */
	| 'unknown';

/**
 * What adding a pull request to its merge queue, or removing it, did. A failure says why, with the host's own message
 * when it gave one — for logs and diagnostics, not for display.
 */
export type PullRequestMergeQueueActionResult =
	| {
			readonly status: 'queued';
			/** The new entry, when the host returned one. */
			readonly entry?: PullRequestMergeQueueEntry;
	  }
	| { readonly status: 'dequeued' }
	| {
			readonly status: 'failed';
			readonly reason: PullRequestMergeQueueActionFailureReason;
			readonly message?: string;
	  };

export interface PullRequestReviewer {
	isCodeOwner?: boolean;
	reviewer: PullRequestMember;
	state: PullRequestReviewState;
	/**
	 * The head commit oid this review was submitted against (GitHub). Lets a consumer tell "the PR moved past
	 * my review" (oid !== the PR's current head) from a review still at the tip — without a per-review
	 * timestamp. Only populated where the full GitHub/GHE projection is selected: the filtered search read, and
	 * an account-wide sweep that opts in with `includeReviews`. Undefined elsewhere, including reviews the
	 * repo-scoped read carries natively.
	 */
	commitOid?: string;
	/**
	 * The reviewer is a group the current user is a member of (a team or another group, directly or through a group
	 * nested in it) rather than a person: a request to it is one the user can answer as a member, not one addressed to
	 * them by name. Only the Azure DevOps reads that resolve the user's groups set it; absent elsewhere, including for
	 * groups a read could not tell the user belongs to.
	 */
	isMyGroup?: boolean;
}

export type PullRequestRepositoryIdentityDescriptor = RequireSomeWithProps<
	RequireSome<RepositoryIdentityDescriptor<string>, 'provider'>,
	'provider',
	'id' | 'domain' | 'repoDomain' | 'repoName'
> &
	RequireSomeWithProps<RequireSome<RepositoryIdentityDescriptor<string>, 'remote'>, 'remote', 'domain'>;
