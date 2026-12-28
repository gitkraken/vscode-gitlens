import { GraphqlResponseError } from '@octokit/graphql';
import { RequestError } from '@octokit/request-error';
import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';
import type { ReviewSchema } from './enterpriseReviewSchema.js';
import { idSelection, readWithReviewSchema, threadSelection } from './enterpriseReviewSchema.js';
import { isGitHubWriteUrlOnInstallation } from './issueWrites.js';
import type { PublishedReviewEdit } from './publishedReviewEdits.js';
import { confirmsPublishedReviewEdit, editPublishedReview, isPublishedReviewEdit } from './publishedReviewEdits.js';
import { fromGitHubReviewState } from './pullRequestActivity.js';
import type { ReviewRequestTransport } from './pullRequestReviewRequests.js';
import type {
	GitHubPullRequestWriteTarget,
	PullRequestNode,
	PullRequestWriteFailure,
	PullRequestWriteSnapshot,
	RepositoryNode,
} from './pullRequestWrites.js';
import {
	hasWritePermission,
	isCanonicalPullRequest,
	isRepositoryWritable,
	isValidTarget,
	pullRequestFields,
	pullRequestWriteFailure,
	repositoryFields,
	toSnapshot,
} from './pullRequestWrites.js';
import { comparisonFileLimit, parseReviewFile, reviewComparison, validateReviewAnchors } from './reviewAnchors.js';
import { savePendingReview } from './savePendingReview.js';

const fullShaRegex = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export type PullRequestReviewFileComment = {
	subjectType: 'FILE';
	path: string;
	body: string;
	line?: never;
	side?: never;
	startLine?: never;
	startSide?: never;
};
export type PullRequestReviewInlineComment = {
	subjectType?: 'LINE';
	path: string;
	line: number;
	side: 'LEFT' | 'RIGHT';
	startLine?: number;
	startSide?: 'LEFT' | 'RIGHT';
	body: string;
};
type ReviewAnchor = Pick<
	PullRequestReviewThread,
	| 'subjectType'
	| 'path'
	| 'line'
	| 'side'
	| 'startLine'
	| 'startSide'
	| 'originalLine'
	| 'originalStartLine'
	| 'isOutdated'
>;
export type PullRequestPendingReviewComment = ReviewAnchor & {
	id: string;
	body: string;
	threadId?: string;
	replyToId?: string | null;
};
export type PullRequestPendingReview = {
	id: string;
	body: string;
	commitSha: string | null;
	comments: PullRequestPendingReviewComment[];
};
type DraftChange =
	| { action: 'update-pending'; body: string }
	| { action: 'add-pending-comment'; comment: PullRequestReviewInlineComment }
	| { action: 'reply-pending'; threadId: string; expectedAnchor: ReviewAnchor; body: string }
	| { action: 'edit-pending-comment'; commentId: string; body: string }
	| { action: 'delete-pending-comment'; commentId: string };
type PendingWrite = {
	expectedHeadSha: string;
	expectedPendingReview: PullRequestPendingReview;
} & (
	| { action: 'submit-pending'; event: 'approve' | 'request-changes' | 'comment'; body?: string }
	| DraftChange
	| { action: 'discard-pending' }
);
export type GitHubPullRequestReviewWrite = GitHubPullRequestWriteTarget &
	(
		| {
				action: 'submit';
				expectedBaseSha?: string;
				event: 'approve' | 'request-changes' | 'comment';
				expectedHeadSha: string;
				body?: string;
				comments?: (PullRequestReviewInlineComment | PullRequestReviewFileComment)[];
		  }
		| { action: 'start-pending'; expectedHeadSha: string; body?: string }
		| PendingWrite
		| { action: 'reply'; threadId: string; body: string }
		| { action: 'resolve' | 'unresolve'; threadId: string }
		| { action: 'dismiss'; reviewId: string; message: string }
		| { action: 'edit-review'; reviewId: string; expectedBody: string; body: string }
		| ({
				commentId: string;
				threadId: string;
				expectedAnchor: ReviewAnchor;
				expectedReplyToId: string | null;
				expectedBody: string;
		  } & ({ action: 'edit-comment'; body: string } | { action: 'delete-comment' }))
	);
export type PullRequestReviewFailure =
	| {
			ok: false;
			reason:
				| PullRequestWriteFailure['reason']
				| 'account-mismatch'
				| 'pending-review'
				| 'pending-review-changed'
				| 'target-changed';
	  }
	| { ok: false; reason: 'invalid-anchor'; commentIndex: number; unverifiable?: true };
export type PullRequestSubmittedReview = {
	id: string;
	url: string;
	author: string | null;
	body: string;
	state: 'approved' | 'changes-requested' | 'commented' | 'dismissed';
	commitSha: string | null;
	submittedAt: string;
	viewerCanDismiss: boolean | undefined;
	viewerCanUpdate?: boolean;
};
export type PullRequestReviewThreadComment = {
	id: string;
	reviewId: string | null;
	url: string;
	author: string | null;
	body: string;
	publishedAt: string;
	replyToId?: string | null;
	viewerCanUpdate?: boolean;
	viewerCanDelete?: boolean;
};
export type PullRequestReviewThread = {
	id: string;
	isResolved: boolean;
	isOutdated: boolean;
	viewerCanResolve: boolean;
	viewerCanUnresolve: boolean;
	viewerCanReply: boolean;
	viewerCanReplyPending?: boolean;
	subjectType?: 'FILE' | 'LINE';
	path: string;
	line: number | null;
	side: 'LEFT' | 'RIGHT';
	startLine: number | null;
	startSide: 'LEFT' | 'RIGHT' | null;
	originalLine: number | null;
	originalStartLine: number | null;
	comments: PullRequestReviewThreadComment[];
};
export type PullRequestReviewsSnapshot = {
	baseSha?: string;
	pullRequest: PullRequestWriteSnapshot;
	reviews: PullRequestSubmittedReview[];
	threads: PullRequestReviewThread[];
	viewerHasPendingReview: boolean;
	pendingReview?: PullRequestPendingReview;
	supportedActions?: {
		comment: boolean;
		approve: boolean;
		requestChanges: boolean;
		inline: boolean;
		reply: boolean;
		resolve: boolean;
		unresolve: boolean;
		dismiss: boolean;
	};
	capabilities: { approve: boolean; requestChanges: boolean; comment: boolean; fileComment?: boolean };
};
export type PullRequestReviewsResult = ({ ok: true } & PullRequestReviewsSnapshot) | PullRequestReviewFailure;
export type PullRequestReviewWriteResult =
	| PullRequestReviewFailure
	| ({ ok: true; snapshot?: PullRequestReviewsSnapshot; credentialChanged?: true } & (
			| { status: 'submitted'; reviewId: string; commitSha: string; headChanged?: boolean }
			| { status: 'replied'; threadId: string; commentId: string }
			| { status: 'resolved' | 'unresolved'; threadId: string }
			| { status: 'saved'; reviewId: string; commentId?: string }
			| { status: 'discarded'; reviewId: string }
			| { status: 'dismissed'; reviewId: string }
			| { status: 'review-edited'; reviewId: string }
			| { status: 'comment-edited' | 'comment-deleted'; threadId: string; commentId: string }
	  ));

type ReviewNode = {
	id: string;
	state: string;
	url: string;
	author: { login: string } | null;
	body: string;
	commit: { oid: string } | null;
	submittedAt: string;
	viewerCanUpdate?: boolean;
};
type CommentNode = {
	id: string;
	fullDatabaseId?: string;
	databaseId?: number;
	url: string;
	author: { login: string } | null;
	body: string;
	state: string;
	publishedAt: string | null;
	pullRequestReview: { id: string } | null;
	replyTo?: { id: string } | null;
	viewerCanUpdate?: boolean;
	viewerCanDelete?: boolean;
};
type ThreadNode = Pick<PullRequestReviewThread, 'id' | 'path' | 'isResolved'> &
	Partial<Omit<PullRequestReviewThread, 'comments' | 'side' | 'startSide'>> & {
		diffSide?: PullRequestReviewThread['side'];
		startDiffSide?: PullRequestReviewThread['startSide'];
		comments: Page<CommentNode>;
	};
type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type DraftCommentNode = Pick<CommentNode, 'id' | 'state' | 'body'> & {
	viewerDidAuthor: boolean;
	viewerCanUpdate: boolean;
	viewerCanDelete: boolean;
};
type PendingNode = Pick<ReviewNode, 'id' | 'state' | 'body' | 'commit'> & {
	viewerDidAuthor: boolean;
	viewerCanUpdate: boolean;
	comments: Page<DraftCommentNode> & { totalCount: number };
};
type TargetNode = PullRequestNode & {
	changedFiles?: number;
	baseRef?: { target: { oid: string } | null } | null;
	headRef?: { target: { oid: string } | null } | null;
	__typename: string;
	baseRefOid: string;
	viewerDidAuthor: boolean;
	pending: { nodes: PendingNode[] };
};
type Target = {
	ok: true;
	baseSha?: string;
	repository: RepositoryNode & { fullDatabaseId?: string; databaseId?: number };
	node: TargetNode;
	pending: boolean;
	writable: boolean;
	entity?: (ThreadNode | ReviewNode) & { __typename: string; pullRequest: { id: string } };
	comment?: CommentNode & { __typename: string; pullRequest: { id: string } };
};

const draftCommentFields = 'id state body viewerDidAuthor viewerCanUpdate viewerCanDelete';
const pendingChanged = Object.freeze({ ok: false, reason: 'pending-review-changed' } as const);
const targetChanged = Object.freeze({ ok: false, reason: 'target-changed' } as const);
const unknownOutcome = Object.freeze({ ok: false, reason: 'outcome-unknown' } as const);
const pageFields = 'pageInfo { hasNextPage endCursor }';

function reviewFields(schema?: ReviewSchema): string {
	return `id state url author {login} body commit {oid} submittedAt ${schema ? '' : 'viewerCanUpdate'}`;
}

function commentFields(schema?: ReviewSchema): string {
	return `id ${idSelection(schema?.comment)} url author {login} body state publishedAt pullRequestReview {id} ${!schema || schema.comment.has('replyTo') ? 'replyTo {id}' : ''} ${schema ? '' : 'viewerCanUpdate viewerCanDelete'}`;
}

function threadFields(schema?: ReviewSchema): string {
	return `id path isResolved ${threadSelection(schema)}
		comments(first: 20) { nodes { ${commentFields(schema)} } ${pageFields} }`;
}

function databaseId(node: { fullDatabaseId?: string; databaseId?: number }): string {
	if (typeof node.fullDatabaseId === 'string' && /^[1-9]\d*$/.test(node.fullDatabaseId)) return node.fullDatabaseId;

	return node.databaseId != null && Number.isSafeInteger(node.databaseId) && node.databaseId > 0
		? String(node.databaseId)
		: '';
}

async function readTarget(
	input: GitHubPullRequestWriteTarget,
	graphql: GraphqlRequest,
	{
		schema,
		action,
		draftCursor,
		diff,
	}: { schema?: ReviewSchema; action?: GitHubPullRequestReviewWrite; draftCursor?: string; diff?: boolean } = {},
): Promise<Target | PullRequestReviewFailure> {
	const onReview = action?.action === 'dismiss' || action?.action === 'edit-review';
	const entityId = onReview ? action.reviewId : action && 'threadId' in action ? action.threadId : undefined;
	const commentId =
		action?.action === 'edit-comment' || action?.action === 'delete-comment' ? action.commentId : undefined;
	const pendingFields =
		diff || schema || (action && !isPendingWrite(action))
			? 'viewerDidAuthor'
			: `viewerDidAuthor viewerCanUpdate id state body commit {oid}
			comments(first: 100${draftCursor ? ', after: $draftCursor' : ''}) { totalCount nodes { ${draftCommentFields} } ${pageFields} }`;
	const fragment = onReview
		? `PullRequestReview {pullRequest{id} ${reviewFields(schema)}}`
		: `PullRequestReviewThread {pullRequest{id} ${threadFields(schema)}}`;
	const repositorySelection =
		schema && !schema.repository.has('viewerPermission')
			? repositoryFields.replace('viewerPermission', '')
			: repositoryFields;
	const result = await graphql<{
		repository: Target['repository'];
		node: TargetNode;
		entity?: Target['entity'];
		comment?: Target['comment'];
	}>(
		`query ReviewTarget($owner: String!, $repo: String!, $expectedNodeId: ID!${entityId ? ', $entityId: ID!' : ''}${commentId ? ', $commentId: ID!' : ''}${draftCursor ? ', $draftCursor: String!' : ''}) {
			repository(owner: $owner, name: $repo, followRenames: false) { ${repositorySelection} ${idSelection(schema?.repository)} }
			node(id: $expectedNodeId) {
				__typename
				... on PullRequest {
					${pullRequestFields} ${diff ? 'changedFiles' : ''}
					${schema ? '' : 'baseRef { target { oid } } headRef { target { oid } }'}
					${!schema || schema.pr.has('baseRefOid') ? 'baseRefOid' : ''} ${!schema || schema.pr.has('viewerDidAuthor') ? 'viewerDidAuthor' : ''}
					pending: reviews(first: 1, states: [PENDING]) { nodes { ${pendingFields} } }
				}
			}
			${entityId ? `entity: node(id: $entityId) { __typename ... on ${fragment} }` : ''}
			${commentId ? `comment: node(id: $commentId) { __typename ... on PullRequestReviewComment {pullRequest{id} ${commentFields(schema)}} }` : ''}
		}`,
		{
			owner: input.owner,
			repo: input.repo,
			expectedNodeId: input.expectedNodeId,
			...(entityId && { entityId: entityId }),
			...(commentId && { commentId: commentId }),
			...(draftCursor && { draftCursor: draftCursor }),
		},
	);
	if (!result) return { ok: false, reason: 'unknown' };

	const { repository, node, entity, comment } = result;
	if (
		!repository ||
		!isCanonicalPullRequest(input, repository, node, schema?.origin) ||
		!repository.id ||
		node.id !== input.expectedNodeId ||
		(entityId && (entity?.id !== entityId || entity.pullRequest?.id !== node.id)) ||
		(commentId && (comment?.id !== commentId || comment.pullRequest?.id !== node.id))
	) {
		return { ok: false, reason: 'not-found' };
	}
	if (
		((!schema || schema.pr.has('viewerDidAuthor')) && typeof node.viewerDidAuthor !== 'boolean') ||
		!Array.isArray(node.pending?.nodes) ||
		node.pending.nodes.some(review => typeof review?.viewerDidAuthor !== 'boolean') ||
		typeof repository.isArchived !== 'boolean' ||
		typeof repository.isLocked !== 'boolean' ||
		typeof repository.isDisabled !== 'boolean' ||
		!node.headRefOid ||
		((!schema || schema.pr.has('baseRefOid')) && !node.baseRefOid) ||
		!node.id
	) {
		return { ok: false, reason: 'unknown' };
	}

	const live = !schema && node.state === 'OPEN';
	const base = live ? node.baseRef?.target?.oid : node.baseRefOid;
	const currentHead = !live || node.headRef?.target?.oid === node.headRefOid;
	if (live) {
		if (
			action?.action === 'add-pending-comment' ||
			(action?.action === 'submit' && (action.comments?.length || action.expectedBaseSha !== undefined))
		) {
			if (!currentHead) return { ok: false, reason: 'head-changed' };
			if (!base) return { ok: false, reason: 'base-changed' };
		}
	}

	return {
		ok: true,
		repository: repository,
		node: base && base !== node.baseRefOid ? { ...node, baseRefOid: base } : node,
		baseSha: currentHead ? base : undefined,
		entity: entity,
		comment: comment,
		pending: node.pending.nodes.some(r => r.viewerDidAuthor),
		writable: isRepositoryWritable(repository),
	};
}

async function collect<T>(
	graphql: GraphqlRequest,
	id: string,
	kind: 'PullRequest' | 'PullRequestReviewThread' | 'PullRequestReview',
	connection: string,
	fields: string,
	first?: Page<T>,
): Promise<T[]> {
	const nodes: T[] = [];
	const seen = new Set<string>();
	let cursor: string | null = null;
	for (;;) {
		let page: Page<T> | undefined = first;
		first = undefined;
		if (!page) {
			const data: { node: { id: string; items: Page<T> } } | undefined = await graphql(
				`query ReviewPage($id: ID!, $cursor: String) {
					node(id: $id) {
						id
						... on ${kind} {
							items: ${connection}(first: 50, after: $cursor) { nodes { ${fields} } ${pageFields} }
						}
					}
				}`,
				{ id: id, cursor: cursor },
			);
			if (data?.node?.id !== id) throw new Error('Review page target mismatch');

			page = data.node.items;
		}

		if (!Array.isArray(page?.nodes) || page.nodes.some(item => item == null)) {
			throw new Error('Incomplete review page');
		}

		nodes.push(...page.nodes);
		if (page.pageInfo.hasNextPage === false) return nodes;

		cursor = page.pageInfo.endCursor;
		if (!cursor || seen.has(cursor) || page.pageInfo.hasNextPage !== true) throw new Error('Invalid review cursor');

		seen.add(cursor);
	}
}

function canDismiss(review: ReviewNode, target: Target): boolean | undefined {
	return (
		target.writable &&
		target.node.state === 'OPEN' &&
		(review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED') &&
		hasWritePermission(target.repository)
	);
}

function canAddressReply(root: CommentNode | undefined, repositoryId: string): root is CommentNode {
	return (
		root?.replyTo === null && Boolean(root.publishedAt) && Boolean(databaseId(root)) && /^\d+$/.test(repositoryId)
	);
}

function threadAnchor(thread: ThreadNode): ReviewAnchor {
	const { diffSide, startDiffSide } = thread;
	const startSide = diffSide == null ? null : (startDiffSide ?? null);
	return {
		...(thread.subjectType && { subjectType: thread.subjectType }),
		path: thread.path,
		side: diffSide ?? 'RIGHT',
		line: diffSide == null ? null : (thread.line ?? null),
		originalLine: diffSide == null ? null : (thread.originalLine ?? null),
		isOutdated: thread.isOutdated ?? true,
		startSide: startSide,
		startLine: startSide == null ? null : (thread.startLine ?? null),
		originalStartLine: startSide == null ? null : (thread.originalStartLine ?? null),
	};
}

async function readThread(
	thread: ThreadNode,
	graphql: GraphqlRequest,
	target: Target,
	drafts: Map<string, PullRequestPendingReviewComment>,
	schema?: ReviewSchema,
): Promise<PullRequestReviewThread | undefined> {
	const nodes = await collect<CommentNode>(
		graphql,
		thread.id,
		'PullRequestReviewThread',
		'comments',
		commentFields(schema),
		thread.comments,
	);
	const { diffSide, startDiffSide, ...rest } = thread;
	const anchor = threadAnchor(thread);
	const comments: PullRequestReviewThreadComment[] = [];
	for (const comment of nodes) {
		if (comment.state === 'PENDING') {
			if (!schema && target.pending && comment.pullRequestReview?.id === target.node.pending.nodes[0].id) {
				if (
					!thread.id ||
					!thread.diffSide ||
					(comment.replyTo !== null && !comment.replyTo?.id) ||
					typeof thread.isOutdated !== 'boolean' ||
					!thread.path ||
					drafts.has(comment.id)
				) {
					throw new Error('Invalid draft anchor');
				}

				drafts.set(comment.id, {
					...anchor,
					id: comment.id,
					body: comment.body,
					threadId: thread.id,
					replyToId: comment.replyTo?.id ?? null,
				});
			}

			continue;
		}
		if (
			comment.state !== 'SUBMITTED' ||
			!comment.publishedAt ||
			!comment.id ||
			!isGitHubWriteUrlOnInstallation(comment.url, schema?.origin)
		) {
			throw new Error('Incomplete review comment');
		}

		comments.push({
			id: comment.id,
			url: comment.url,
			author: comment.author?.login ?? null,
			body: comment.body,
			publishedAt: comment.publishedAt,
			reviewId: comment.pullRequestReview?.id ?? null,
			...(comment.replyTo !== undefined && { replyToId: comment.replyTo?.id ?? null }),
			...(!schema && {
				viewerCanUpdate: target.writable && comment.viewerCanUpdate === true,
				viewerCanDelete: target.writable && comment.viewerCanDelete === true,
			}),
		});
	}

	if (!comments.length) return undefined;

	const published = target.writable && nodes[0]?.state === 'SUBMITTED';
	return {
		...rest,
		...anchor,
		...(!schema &&
			target.pending && {
				viewerCanReplyPending:
					published &&
					target.node.state === 'OPEN' &&
					thread.viewerCanReply === true &&
					!anchor.isOutdated &&
					anchor.line != null &&
					target.node.pending.nodes[0].commit?.oid === target.node.headRefOid,
			}),
		viewerCanReply:
			published &&
			!target.pending &&
			thread.viewerCanReply === true &&
			canAddressReply(nodes[0], databaseId(target.repository)),
		viewerCanResolve: published && !thread.isResolved && thread.viewerCanResolve === true,
		viewerCanUnresolve: published && thread.isResolved && thread.viewerCanUnresolve === true,
		comments: comments,
	};
}

async function readThreads(graphql: GraphqlRequest, target: Target, schema?: ReviewSchema) {
	const drafts = new Map<string, PullRequestPendingReviewComment>();
	const threads: PullRequestReviewThread[] = [];
	for (const thread of await collect<ThreadNode>(
		graphql,
		target.node.id,
		'PullRequest',
		'reviewThreads',
		threadFields(schema),
	)) {
		const row = await readThread(thread, graphql, target, drafts, schema);
		if (row) {
			threads.push(row);
		}
	}

	return { threads: threads, drafts: drafts };
}

async function readPendingReview(
	graphql: GraphqlRequest,
	target: Target,
	drafts: Map<string, PullRequestPendingReviewComment>,
): Promise<PullRequestPendingReview | undefined> {
	const review = target.node.pending.nodes[0];
	if (
		!review?.viewerDidAuthor ||
		!review.id ||
		review.state !== 'PENDING' ||
		typeof review.body !== 'string' ||
		(review.commit !== null && !review.commit?.oid) ||
		review.comments?.totalCount !== drafts.size
	) {
		return undefined;
	}

	const nodes = await collect(
		graphql,
		review.id,
		'PullRequestReview',
		'comments',
		draftCommentFields,
		review.comments,
	);
	const comments: PullRequestPendingReviewComment[] = [];
	for (const node of nodes) {
		const comment = drafts.get(node.id);
		if (
			!comment ||
			!node.viewerDidAuthor ||
			node.state !== 'PENDING' ||
			typeof node.body !== 'string' ||
			comment.body !== node.body
		) {
			return undefined;
		}

		comments.push(comment);
		drafts.delete(node.id);
	}
	if (drafts.size) return undefined;

	return { id: review.id, body: review.body, commitSha: review.commit?.oid ?? null, comments: comments };
}

export type GitHubPullRequestDiff = GitHubPullRequestWriteTarget & {
	baseSha: string;
	headSha: string;
	page?: number;
	perPage?: number;
};
export type PullRequestDiffFile = {
	path: string;
	previousPath?: string;
	status: string;
	unavailable?: 'missing-patch' | 'invalid-patch';
	hunks: {
		header: string;
		lines: { text: string; kind: 'addition' | 'deletion' | 'context' | 'marker'; left?: number; right?: number }[];
	}[];
};
export type PullRequestDiffResult =
	| PullRequestReviewFailure
	| { ok: false; reason: 'diff-unavailable' | 'stale-diff' }
	| {
			ok: true;
			baseSha: string;
			headSha: string;
			page: number;
			totalFiles: number;
			fileLimit: number;
			nextPage?: number;
			complete: boolean;
			files: PullRequestDiffFile[];
	  };

export async function getGitHubPullRequestDiff(
	input: GitHubPullRequestDiff,
	transport: ReviewRequestTransport,
): Promise<PullRequestDiffResult> {
	if (transport.origin) return { ok: false, reason: 'unsupported' };
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	const { page = 1, perPage = 30, baseSha, headSha } = input;
	if (
		!Number.isSafeInteger(page) ||
		page < 1 ||
		!Number.isInteger(perPage) ||
		perPage < 1 ||
		perPage > 100 ||
		![baseSha, headSha].every(sha => typeof sha === 'string' && fullShaRegex.test(sha))
	) {
		return { ok: false, reason: 'invalid-input' };
	}

	const unavailable = { ok: false, reason: 'diff-unavailable' } as const;
	try {
		const before = await readTarget(input, transport.graphql, { diff: true });
		if (!before.ok) return before;
		if (before.baseSha !== baseSha || before.node.headRefOid !== headSha) {
			return { ok: false, reason: 'stale-diff' };
		}

		const totalFiles = before.node.changedFiles;
		if (totalFiles == null || !Number.isSafeInteger(totalFiles) || totalFiles < 0) return unavailable;

		const files = await reviewComparison(databaseId(before.repository), baseSha, headSha, transport).catch(
			(ex: unknown) => {
				if (ex instanceof RequestError && [404, 406, 409, 422, 500, 502, 503, 504].includes(ex.status)) {
					return undefined;
				}
				throw ex;
			},
		);
		if (
			!files ||
			files.length > Math.min(totalFiles, comparisonFileLimit) ||
			(!files.length && totalFiles) ||
			files.some(
				file =>
					!file?.filename ||
					!file.status ||
					!Number.isInteger(file.additions) ||
					!Number.isInteger(file.deletions),
			) ||
			new Set(files.map(file => file.filename)).size !== files.length
		) {
			return unavailable;
		}

		const after = await readTarget(input, transport.graphql, { diff: true });
		if (!after.ok) return after;
		if (
			after.repository.id !== before.repository.id ||
			databaseId(after.repository) !== databaseId(before.repository) ||
			after.baseSha !== baseSha ||
			after.node.headRefOid !== headSha ||
			after.node.baseRefName !== before.node.baseRefName ||
			after.node.changedFiles !== totalFiles
		) {
			return { ok: false, reason: 'stale-diff' };
		}

		const start = (page - 1) * perPage;
		if (page > 1 && start >= files.length) return { ok: false, reason: 'invalid-input' };

		const parsed = files.map(parseReviewFile);
		return {
			ok: true,
			baseSha: baseSha,
			headSha: headSha,
			page: page,
			totalFiles: totalFiles,
			fileLimit: comparisonFileLimit,
			complete: files.length === totalFiles && parsed.every(file => !file.unavailable),
			files: parsed.slice(start, start + perPage),
			...(start + perPage < files.length && { nextPage: page + 1 }),
		};
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

export async function getGitHubPullRequestReviews(
	input: GitHubPullRequestWriteTarget,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewsResult> {
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	try {
		const { graphql, origin } = transport;
		return await readWithReviewSchema<PullRequestReviewsResult>(graphql, origin, async schema => {
			const target = await readTarget(input, graphql, { schema: schema });
			if (!target.ok) return target;

			const { node, pending, writable } = target;
			const reviews: PullRequestSubmittedReview[] = [];
			for (const review of await collect<ReviewNode>(
				graphql,
				node.id,
				'PullRequest',
				'reviews',
				reviewFields(schema),
			)) {
				if (review.state === 'PENDING') continue;
				if (pending && !schema && review.id === node.pending.nodes[0].id) return pendingChanged;
				if (
					!review.id ||
					!review.submittedAt ||
					!isGitHubWriteUrlOnInstallation(review.url, origin) ||
					!['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'].includes(review.state)
				) {
					return { ok: false, reason: 'unknown' };
				}

				reviews.push({
					id: review.id,
					url: review.url,
					author: review.author?.login ?? null,
					body: review.body,
					state: fromGitHubReviewState(review.state),
					commitSha: review.commit?.oid ?? null,
					submittedAt: review.submittedAt,
					viewerCanDismiss: schema?.actions.dismiss === false ? false : canDismiss(review, target),
					...(!schema && {
						viewerCanUpdate: writable && review.viewerCanUpdate === true && nonempty(review.body),
					}),
				});
			}

			const { threads, drafts } = await readThreads(graphql, target, schema);
			const pendingReview = pending && !schema ? await readPendingReview(graphql, target, drafts) : undefined;
			if (pending && !schema && !pendingReview) return { ok: false, reason: 'pending-review-changed' };

			const supported = schema?.actions;
			if (supported) {
				const [reply, inline] = await Promise.all([
					supported.reply && supportsReply(target, transport).catch(() => false),
					supported.inline &&
						reviewComparison(
							databaseId(target.repository),
							node.baseRefOid,
							node.headRefOid,
							transport,
						).then(Boolean, () => false),
				]);
				supported.reply = reply;
				supported.inline = inline;
				for (const thread of threads) {
					thread.viewerCanReply &&= supported.reply;
					thread.viewerCanResolve &&= supported.resolve;
					thread.viewerCanUnresolve &&= supported.unresolve;
				}
			}
			const comment = writable && node.state === 'OPEN' && !pending;
			return {
				ok: true,
				pullRequest: toSnapshot(node, origin),
				...(!origin && target.baseSha && { baseSha: target.baseSha }),
				...(supported && { supportedActions: supported }),
				reviews: reviews,
				threads: threads,
				viewerHasPendingReview: pending,
				...(pendingReview && { pendingReview: pendingReview }),
				capabilities: {
					approve: supported?.approve !== false && comment && !node.viewerDidAuthor,
					requestChanges: supported?.requestChanges !== false && comment && !node.viewerDidAuthor,
					comment: supported?.comment !== false && comment,
					fileComment: !origin && comment && Boolean(target.baseSha && databaseId(target.repository)),
				},
			};
		});
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

type Submission = Extract<GitHubPullRequestReviewWrite, { action: 'submit' }>;
type Receipt = Extract<PullRequestReviewWriteResult, { ok: true }>;
const events = { approve: 'APPROVE', 'request-changes': 'REQUEST_CHANGES', comment: 'COMMENT' } as const;
const states = { approve: 'APPROVED', 'request-changes': 'CHANGES_REQUESTED', comment: 'COMMENTED' } as const;

function nonempty(text: unknown): text is string {
	return typeof text === 'string' && text.trim().length > 0;
}

function isPendingWrite(input: GitHubPullRequestReviewWrite): input is GitHubPullRequestWriteTarget & PendingWrite {
	switch (input.action) {
		case 'submit-pending':
		case 'discard-pending':
		case 'update-pending':
		case 'add-pending-comment':
		case 'reply-pending':
		case 'edit-pending-comment':
		case 'delete-pending-comment':
			return true;
		default:
			return false;
	}
}

function validPendingWrite(input: PendingWrite): boolean {
	const review = input.expectedPendingReview;
	if (
		!nonempty(review?.id) ||
		typeof review.body !== 'string' ||
		!Array.isArray(review.comments) ||
		!review.comments.every(c => nonempty(c?.id) && nonempty(c.body)) ||
		!nonempty(input.expectedHeadSha) ||
		!fullShaRegex.test(input.expectedHeadSha)
	) {
		return false;
	}

	switch (input.action) {
		case 'discard-pending':
			return true;
		case 'submit-pending':
			return (
				typeof input.event === 'string' &&
				Object.hasOwn(events, input.event) &&
				(input.body === undefined || nonempty(input.body)) &&
				(input.event !== 'comment' || nonempty(input.body ?? review.body) || review.comments.length > 0)
			);
		case 'update-pending':
			return typeof input.body === 'string';
		case 'add-pending-comment':
			return (
				nonempty(input.comment?.body) &&
				(input.comment.subjectType === undefined || input.comment.subjectType === 'LINE')
			);
		case 'reply-pending':
			return nonempty(input.threadId) && nonempty(input.expectedAnchor?.path) && nonempty(input.body);
		case 'edit-pending-comment':
		case 'delete-pending-comment':
			return nonempty(input.commentId) && (input.action === 'delete-pending-comment' || nonempty(input.body));
	}
}

function validWrite(input: GitHubPullRequestReviewWrite): boolean {
	if (!isValidTarget(input)) return false;
	if (isPendingWrite(input)) return validPendingWrite(input);

	switch (input.action) {
		case 'start-pending':
			return (
				nonempty(input.expectedHeadSha) &&
				fullShaRegex.test(input.expectedHeadSha) &&
				(input.body === undefined || typeof input.body === 'string')
			);
		case 'submit':
			return (
				typeof input.event === 'string' &&
				Object.hasOwn(events, input.event) &&
				typeof input.expectedHeadSha === 'string' &&
				fullShaRegex.test(input.expectedHeadSha) &&
				(input.body === undefined || nonempty(input.body)) &&
				(input.comments === undefined ||
					(Array.isArray(input.comments) && input.comments.every(comment => nonempty(comment?.body)))) &&
				(input.event === 'approve' ||
					nonempty(input.body) ||
					(input.event === 'comment' && Boolean(input.comments?.length)))
			);
		case 'reply':
			return nonempty(input.threadId) && nonempty(input.body);
		case 'dismiss':
			return nonempty(input.reviewId) && nonempty(input.message);
		case 'resolve':
		case 'unresolve':
			return nonempty(input.threadId);
		case 'edit-review':
			return (
				nonempty(input.reviewId) &&
				typeof input.expectedBody === 'string' &&
				typeof input.body === 'string' &&
				input.body !== input.expectedBody
			);
		case 'edit-comment':
		case 'delete-comment':
			return (
				nonempty(input.commentId) &&
				nonempty(input.threadId) &&
				nonempty(input.expectedAnchor?.path) &&
				nonempty(input.expectedBody) &&
				(input.expectedReplyToId === null || nonempty(input.expectedReplyToId)) &&
				(input.action === 'delete-comment' || (nonempty(input.body) && input.body !== input.expectedBody))
			);
		default:
			return false;
	}
}

function checkPendingTarget(input: PendingWrite, target: Target): PullRequestReviewFailure | undefined {
	const { node } = target;
	const review = node.pending.nodes[0];
	const expected = input.expectedPendingReview;
	if (node.headRefOid !== input.expectedHeadSha) return { ok: false, reason: 'head-changed' };
	if (
		!review?.viewerDidAuthor ||
		review.state !== 'PENDING' ||
		review.id !== expected.id ||
		review.body !== expected.body ||
		(review.commit !== null && !review.commit?.oid) ||
		(review.commit?.oid ?? null) !== expected.commitSha ||
		review.comments?.totalCount !== expected.comments.length
	) {
		return pendingChanged;
	}

	if (input.action === 'discard-pending') return undefined;
	if (node.state !== 'OPEN') return { ok: false, reason: 'blocked' };
	if (expected.commitSha !== input.expectedHeadSha) return { ok: false, reason: 'head-changed' };
	if (input.action === 'submit-pending' && node.viewerDidAuthor && input.event !== 'comment') {
		return { ok: false, reason: 'forbidden' };
	}
	if (input.action === 'update-pending') {
		if (!nonempty(review.body) || !nonempty(input.body)) return { ok: false, reason: 'unsupported' };
		if (review.viewerCanUpdate !== true) return { ok: false, reason: 'forbidden' };
	}
	if (input.action === 'delete-pending-comment' || input.action === 'edit-pending-comment') {
		const index = expected.comments.findIndex(c => c.id === input.commentId);
		if (index === -1) return pendingChanged;

		const comment = expected.comments[index];
		if (comment.isOutdated || comment.line == null) {
			return { ok: false, reason: 'invalid-anchor', commentIndex: index };
		}
		if (input.action === 'delete-pending-comment' && !nonempty(review.body) && expected.comments.length === 1) {
			return { ok: false, reason: 'unsupported' };
		}
	}
	if (input.action === 'reply-pending') {
		const thread = target.entity;
		if (thread?.__typename !== 'PullRequestReviewThread' || !('comments' in thread)) {
			return { ok: false, reason: 'not-found' };
		}

		const root = thread.comments.nodes[0];
		if (!root?.id || root.state !== 'SUBMITTED' || !root.publishedAt || root.replyTo !== null) {
			return { ok: false, reason: 'blocked' };
		}
		if (thread.viewerCanReply !== true) return { ok: false, reason: 'forbidden' };
		if (
			!thread.diffSide ||
			thread.isOutdated !== false ||
			thread.line == null ||
			!sameAnchor(threadAnchor(thread), input.expectedAnchor)
		) {
			return { ok: false, reason: 'invalid-anchor', commentIndex: 0 };
		}
	}

	return undefined;
}

function sameDraftComment(
	current: PullRequestPendingReviewComment,
	expected: PullRequestPendingReviewComment,
): boolean {
	return (
		current.id === expected.id &&
		current.body === expected.body &&
		(expected.threadId === undefined || current.threadId === expected.threadId) &&
		(expected.replyToId === undefined || current.replyToId === expected.replyToId) &&
		sameAnchor(current, expected)
	);
}

function sameAnchor(current: ReviewAnchor, expected: ReviewAnchor): boolean {
	return (
		(current.subjectType ?? 'LINE') === (expected.subjectType ?? 'LINE') &&
		current.path === expected.path &&
		current.line === expected.line &&
		current.side === expected.side &&
		current.startLine === expected.startLine &&
		current.startSide === expected.startSide &&
		current.originalLine === expected.originalLine &&
		current.originalStartLine === expected.originalStartLine &&
		current.isOutdated === expected.isOutdated
	);
}

function checkPublishedTarget(input: PublishedReviewEdit, target: Target): PullRequestReviewFailure | undefined {
	const { entity, comment } = target;
	if (input.action === 'edit-review') {
		if (entity?.__typename !== 'PullRequestReview' || !('state' in entity)) {
			return { ok: false, reason: 'not-found' };
		}
		if (entity.state === 'PENDING' || !entity.submittedAt) return { ok: false, reason: 'blocked' };
		if (entity.body !== input.expectedBody) return targetChanged;
		if (!nonempty(entity.body) || !nonempty(input.body)) return { ok: false, reason: 'unsupported' };

		return entity.viewerCanUpdate === true ? undefined : { ok: false, reason: 'forbidden' };
	}

	if (
		entity?.__typename !== 'PullRequestReviewThread' ||
		!('comments' in entity) ||
		comment?.__typename !== 'PullRequestReviewComment'
	) {
		return { ok: false, reason: 'not-found' };
	}
	if (comment.state !== 'SUBMITTED' || !comment.publishedAt) return { ok: false, reason: 'blocked' };
	if ((comment.replyTo?.id ?? comment.id) !== entity.comments?.nodes[0]?.id) return targetChanged;
	if (
		comment.body !== input.expectedBody ||
		(comment.replyTo?.id ?? null) !== input.expectedReplyToId ||
		!sameAnchor(threadAnchor(entity), input.expectedAnchor)
	) {
		return targetChanged;
	}

	const allowed = input.action === 'edit-comment' ? comment.viewerCanUpdate : comment.viewerCanDelete;
	return allowed === true ? undefined : { ok: false, reason: 'forbidden' };
}

function checkTarget(
	input: GitHubPullRequestReviewWrite,
	target: Target,
	origin?: string,
): PullRequestReviewFailure | undefined {
	const { entity, node } = target;
	if (!target.writable || ((input.action === 'submit' || input.action === 'dismiss') && node.state !== 'OPEN')) {
		return { ok: false, reason: 'blocked' };
	}
	if (isPendingWrite(input)) return checkPendingTarget(input, target);
	if (isPublishedReviewEdit(input)) return checkPublishedTarget(input, target);
	if (input.action === 'start-pending') {
		if (node.state !== 'OPEN') return { ok: false, reason: 'blocked' };
		if (node.headRefOid !== input.expectedHeadSha) return { ok: false, reason: 'head-changed' };
		return node.pending.nodes.length ? { ok: false, reason: 'pending-review' } : undefined;
	}
	if ((input.action === 'submit' || input.action === 'reply') && target.pending) {
		return { ok: false, reason: 'pending-review' };
	}

	if (input.action === 'submit') {
		if (node.headRefOid !== input.expectedHeadSha) return { ok: false, reason: 'head-changed' };
		if (input.expectedBaseSha !== undefined && input.expectedBaseSha !== node.baseRefOid) {
			return { ok: false, reason: 'base-changed' };
		}
		if (node.viewerDidAuthor && input.event !== 'comment') return { ok: false, reason: 'forbidden' };

		return undefined;
	}

	if (input.action === 'dismiss') {
		if (entity?.__typename !== 'PullRequestReview' || !('state' in entity)) {
			return { ok: false, reason: 'not-found' };
		}
		if (!['APPROVED', 'CHANGES_REQUESTED'].includes(entity.state) || !entity.submittedAt) {
			return { ok: false, reason: 'blocked' };
		}
		if (!isGitHubWriteUrlOnInstallation(entity.url, origin)) return { ok: false, reason: 'not-found' };
		if (canDismiss(entity, target) === false) return { ok: false, reason: 'forbidden' };

		return undefined;
	}

	if (entity?.__typename !== 'PullRequestReviewThread' || !('comments' in entity)) {
		return { ok: false, reason: 'not-found' };
	}
	if (origin && !entity.comments?.nodes[0]?.id) return { ok: false, reason: 'not-found' };
	if (entity.comments?.nodes[0]?.state !== 'SUBMITTED') return { ok: false, reason: 'blocked' };
	if (!isGitHubWriteUrlOnInstallation(entity.comments.nodes[0].url, origin)) {
		return { ok: false, reason: 'not-found' };
	}
	if (typeof entity.isResolved !== 'boolean') return { ok: false, reason: 'unknown' };
	if (input.action !== 'reply' && entity.isResolved === (input.action === 'resolve')) {
		return { ok: false, reason: 'blocked' };
	}

	const allowed =
		input.action === 'reply'
			? entity.viewerCanReply
			: input.action === 'resolve'
				? entity.viewerCanResolve
				: entity.viewerCanUnresolve;
	return allowed === true ? undefined : { ok: false, reason: 'forbidden' };
}

async function supportsReply(target: Target, transport: ReviewRequestTransport, root?: CommentNode): Promise<boolean> {
	const id = databaseId(target.repository);
	if (!id) return false;

	try {
		const repository = await transport.rest<{ node_id: string }>('GET /repositories/{repository_id}', {
			repository_id: id,
		});
		if (repository.data?.node_id !== target.repository.id) return false;
		if (!root) return true;

		const comment = await transport.rest<{ node_id: string }>(
			'GET /repositories/{repository_id}/pulls/comments/{comment_id}',
			{ repository_id: id, comment_id: databaseId(root) },
		);
		return comment.data?.node_id === root.id;
	} catch (ex) {
		if (ex instanceof RequestError && [404, 405, 410, 501].includes(ex.status)) return false;

		throw ex;
	}
}

function supportedAction(input: GitHubPullRequestReviewWrite, schema: ReviewSchema): boolean {
	if (isPendingWrite(input) || input.action === 'start-pending' || isPublishedReviewEdit(input)) return false;
	if (input.action !== 'submit') return schema.actions[input.action];
	return (
		schema.actions[input.event === 'request-changes' ? 'requestChanges' : input.event] &&
		(!input.comments?.length || schema.actions.inline)
	);
}

async function preparePending(
	input: GitHubPullRequestWriteTarget & PendingWrite,
	target: Target,
	graphql: GraphqlRequest,
): Promise<Target | PullRequestReviewFailure> {
	const expected = input.expectedPendingReview.comments;
	const saving = input.action !== 'submit-pending' && input.action !== 'discard-pending';
	if (expected.length) {
		const { drafts } = await readThreads(graphql, target);
		if (drafts.size !== expected.length) return pendingChanged;

		for (const comment of expected) {
			const draft = drafts.get(comment.id);
			if (!draft || !sameDraftComment(draft, comment)) return pendingChanged;
			if (saving && (!comment.threadId || comment.replyToId === undefined)) {
				return pendingChanged;
			}

			drafts.delete(comment.id);
		}
	}

	if (input.action === 'submit-pending') {
		const index = expected.findIndex(comment => comment.isOutdated);
		if (index !== -1) return { ok: false, reason: 'invalid-anchor', commentIndex: index };
	}

	let cursor: string | undefined;
	let index = 0;
	for (;;) {
		const current = await readTarget(input, graphql, { action: input, draftCursor: cursor });
		if (!current.ok) return current;
		if (current.repository.id !== target.repository.id) return { ok: false, reason: 'not-found' };
		if (
			saving &&
			(current.node.baseRefOid !== target.node.baseRefOid || current.node.baseRefName !== target.node.baseRefName)
		) {
			return { ok: false, reason: 'base-changed' };
		}

		const changed = checkTarget(input, current);
		if (changed) return changed;

		const { nodes, pageInfo } = current.node.pending.nodes[0].comments;
		if (!Array.isArray(nodes)) return pendingChanged;

		for (const comment of nodes) {
			const approved = expected[index++];
			if (
				!approved ||
				!comment?.viewerDidAuthor ||
				comment.state !== 'PENDING' ||
				comment.id !== approved.id ||
				comment.body !== approved.body
			) {
				return pendingChanged;
			}
			if (
				input.action === 'edit-pending-comment' &&
				comment.id === input.commentId &&
				comment.viewerCanUpdate !== true
			) {
				return { ok: false, reason: 'forbidden' };
			}
			if (
				input.action === 'delete-pending-comment' &&
				comment.id === input.commentId &&
				comment.viewerCanDelete !== true
			) {
				return { ok: false, reason: 'forbidden' };
			}
		}

		if (pageInfo?.hasNextPage === false) return index === expected.length ? current : pendingChanged;
		if (!pageInfo?.hasNextPage || !pageInfo.endCursor || !nodes.length || index >= expected.length) {
			return pendingChanged;
		}

		cursor = pageInfo.endCursor;
	}
}

async function prepare(
	input: GitHubPullRequestReviewWrite,
	transport: ReviewRequestTransport,
): Promise<Target | PullRequestReviewFailure> {
	return readWithReviewSchema<Target | PullRequestReviewFailure>(
		transport.graphql,
		transport.origin,
		async schema => {
			if (schema && !supportedAction(input, schema)) return { ok: false, reason: 'unsupported' };

			let target = await readTarget(input, transport.graphql, { schema: schema, action: input });
			if (!target.ok) return target;

			const refusal = checkTarget(input, target, transport.origin);
			if (refusal) return refusal;
			if (isPendingWrite(input)) {
				if (input.action === 'add-pending-comment') {
					const invalid = await validateReviewAnchors(
						[input.comment],
						databaseId(target.repository),
						target.node.baseRefOid,
						input.expectedHeadSha,
						transport,
					);
					if (invalid) return invalid;
				}

				target = await preparePending(input, target, transport.graphql);
				if (!target.ok) return target;
			} else if ((input.action === 'submit' && input.comments?.length) || (schema && input.action === 'reply')) {
				const { node, repository, entity } = target;
				const root = entity && 'comments' in entity ? entity.comments.nodes[0] : undefined;
				if (input.action === 'reply') {
					if (
						!canAddressReply(root, databaseId(repository)) ||
						!(await supportsReply(target, transport, root))
					) {
						return { ok: false, reason: 'unsupported' };
					}
				} else if (input.action === 'submit' && input.comments?.length) {
					if (schema && !databaseId(repository)) return { ok: false, reason: 'unsupported' };

					const invalid = await validateReviewAnchors(
						input.comments,
						databaseId(repository),
						node.baseRefOid,
						input.expectedHeadSha,
						transport,
					);
					if (invalid) return invalid;
				}

				target = await readTarget(input, transport.graphql, { schema: schema, action: input });
				if (!target.ok) return target;
				if (
					target.node.id !== node.id ||
					target.repository.id !== repository.id ||
					databaseId(target.repository) !== databaseId(repository)
				) {
					return { ok: false, reason: 'not-found' };
				}
				if (
					input.action === 'submit' &&
					(target.node.baseRefOid !== node.baseRefOid || target.node.baseRefName !== node.baseRefName)
				) {
					return { ok: false, reason: 'base-changed' };
				}

				const changed = checkTarget(input, target, transport.origin);
				if (changed) return changed;
				if (root && target.entity && 'comments' in target.entity) {
					const current = target.entity.comments.nodes[0];
					if (current.id !== root.id || databaseId(current) !== databaseId(root)) {
						return { ok: false, reason: 'not-found' };
					}
				}
			}

			if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

			return target;
		},
	);
}

async function submit(
	input: Submission | Extract<PendingWrite, { action: 'submit-pending' }>,
	nodeId: string,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewWriteResult> {
	const pending = input.action === 'submit-pending' ? input.expectedPendingReview : undefined;
	const threads =
		input.action !== 'submit' || !input.comments?.length
			? undefined
			: input.comments.map(({ subjectType, path, line, side, startLine, startSide, body }) =>
					subjectType === 'FILE'
						? { path: path, body: body }
						: {
								path: path,
								line: line,
								side: side,
								startLine: startLine,
								startSide: startSide,
								body: body,
							},
				);
	const mutation = pending ? 'submitPullRequestReview' : 'addPullRequestReview';
	const data = await transport.graphql<
		Record<
			typeof mutation,
			{
				pullRequestReview: Pick<ReviewNode, 'id' | 'state' | 'commit'> & {
					pullRequest: { id: string; headRefOid: string };
					comments: { totalCount: number };
				};
			}
		>
	>(
		`mutation SubmitReview($input: ${pending ? 'Submit' : 'Add'}PullRequestReviewInput!) {
			${mutation}(input: $input) {
				pullRequestReview {
					id state commit { oid } pullRequest { id headRefOid }
					comments(first: 1) { totalCount }
				}
			}
		}`,
		{
			input: {
				...(pending
					? { pullRequestReviewId: pending.id }
					: { pullRequestId: nodeId, commitOID: input.expectedHeadSha, threads: threads }),
				event: events[input.event],
				body: input.body,
			},
		},
		'mutation',
	);
	const review = data?.[mutation]?.pullRequestReview;
	if (
		!review?.id ||
		(pending && review.id !== pending.id) ||
		review.state !== states[input.event] ||
		review.pullRequest?.id !== nodeId ||
		review.commit?.oid !== input.expectedHeadSha ||
		review.comments?.totalCount !== (pending?.comments.length ?? threads?.length ?? 0)
	) {
		return unknownOutcome;
	}

	return {
		ok: true,
		status: 'submitted',
		reviewId: review.id,
		commitSha: review.commit.oid,
		...(review.pullRequest.headRefOid && { headChanged: review.pullRequest.headRefOid !== input.expectedHeadSha }),
	};
}

async function dispatch(
	input: GitHubPullRequestReviewWrite,
	target: Target,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewWriteResult> {
	const { entity, node, repository } = target;
	if (input.action === 'submit' || input.action === 'submit-pending') return submit(input, node.id, transport);
	if (input.action === 'discard-pending') {
		const data = await transport.graphql<{
			deletePullRequestReview: { pullRequestReview: { id: string; state: string } };
		}>(
			`mutation DiscardReview($input: DeletePullRequestReviewInput!) {
				deletePullRequestReview(input: $input) { pullRequestReview { id state } }
			}`,
			{ input: { pullRequestReviewId: input.expectedPendingReview.id } },
			'mutation',
		);
		const review = data?.deletePullRequestReview?.pullRequestReview;
		return review?.id === input.expectedPendingReview.id && review.state === 'PENDING'
			? { ok: true, status: 'discarded', reviewId: review.id }
			: unknownOutcome;
	}
	if (isPublishedReviewEdit(input)) return editPublishedReview(input, transport.graphql);
	if (input.action === 'start-pending' || isPendingWrite(input)) {
		const rootId = entity && 'comments' in entity ? entity.comments.nodes[0]?.id : undefined;
		return savePendingReview(input, transport.graphql, rootId);
	}
	if (input.action === 'reply') {
		const root = entity && 'comments' in entity ? entity.comments.nodes[0] : undefined;
		if (!canAddressReply(root, databaseId(repository))) {
			return { ok: false, reason: 'blocked' };
		}

		const { data } = await transport.rest<{
			node_id: string;
			in_reply_to_id: number;
			pull_request_review_id: number;
		}>('POST /repositories/{repository_id}/pulls/{pull_number}/comments/{comment_id}/replies', {
			repository_id: databaseId(repository),
			pull_number: node.number,
			comment_id: databaseId(root),
			body: input.body,
		});
		if (!data?.node_id || !data.pull_request_review_id || String(data.in_reply_to_id) !== databaseId(root)) {
			return unknownOutcome;
		}

		return { ok: true, status: 'replied', threadId: input.threadId, commentId: data.node_id };
	}

	if (input.action === 'dismiss') {
		const data = await transport.graphql<{
			dismissPullRequestReview: { pullRequestReview: { id: string; state: string } };
		}>(
			`mutation DismissReview($input: DismissPullRequestReviewInput!) {
				dismissPullRequestReview(input: $input) { pullRequestReview { id state } }
			}`,
			{ input: { pullRequestReviewId: input.reviewId, message: input.message } },
			'mutation',
		);
		const review = data?.dismissPullRequestReview?.pullRequestReview;
		return review?.id === input.reviewId && review.state === 'DISMISSED'
			? { ok: true, status: 'dismissed', reviewId: review.id }
			: unknownOutcome;
	}

	const resolve = input.action === 'resolve';
	const data = await transport.graphql<{ change: { thread: { id: string; isResolved: boolean } } }>(
		`mutation ChangeReviewThread($input: ${resolve ? 'Resolve' : 'Unresolve'}ReviewThreadInput!) {
			change: ${resolve ? 'resolve' : 'unresolve'}ReviewThread(input: $input) { thread { id isResolved } }
		}`,
		{ input: { threadId: input.threadId } },
		'mutation',
	);
	const thread = data?.change?.thread;
	return thread?.id === input.threadId && thread.isResolved === resolve
		? { ok: true, status: resolve ? 'resolved' : 'unresolved', threadId: thread.id }
		: unknownOutcome;
}

function confirmsDraft(
	input: GitHubPullRequestReviewWrite,
	receipt: Extract<Receipt, { status: 'saved' }>,
	after: PullRequestReviewsSnapshot,
): boolean {
	const review = after.pendingReview;
	if (
		!review ||
		review.id !== receipt.reviewId ||
		!after.viewerHasPendingReview ||
		after.threads.some(thread => thread.comments.some(comment => comment.reviewId === receipt.reviewId)) ||
		(input.action !== 'start-pending' && !isPendingWrite(input)) ||
		after.pullRequest.headSha !== input.expectedHeadSha ||
		review.commitSha !== input.expectedHeadSha
	) {
		return false;
	}
	if (input.action === 'start-pending') return review.body === (input.body ?? '') && review.comments.length === 0;

	const before = input.expectedPendingReview;
	if (review.id !== before.id || review.body !== (input.action === 'update-pending' ? input.body : before.body)) {
		return false;
	}

	const remaining = new Map(review.comments.map(c => [c.id, c]));
	for (const expected of before.comments) {
		if (input.action === 'delete-pending-comment' && input.commentId === expected.id) continue;

		const current = remaining.get(expected.id);
		const edited = input.action === 'edit-pending-comment' && input.commentId === expected.id;
		if (!current || !sameDraftComment(current, edited ? { ...expected, body: input.body } : expected)) return false;

		remaining.delete(expected.id);
	}

	if (input.action !== 'reply-pending' && input.action !== 'add-pending-comment') return remaining.size === 0;

	const added = receipt.commentId && remaining.get(receipt.commentId);
	if (!added || added.isOutdated || remaining.size !== 1) return false;
	if (input.action === 'reply-pending') {
		const thread = after.threads.find(t => t.id === input.threadId);
		return (
			added.body === input.body &&
			added.threadId === input.threadId &&
			Boolean(added.replyToId) &&
			added.replyToId === thread?.comments[0]?.id &&
			sameAnchor(added, input.expectedAnchor)
		);
	}

	const { path, line, side, startLine, startSide, body } = input.comment;
	return (
		added.subjectType !== 'FILE' &&
		added.replyToId === null &&
		added.body === body &&
		added.path === path &&
		added.line === line &&
		added.side === side &&
		added.startLine === (startLine ?? null) &&
		added.startSide === (startSide ?? null)
	);
}

function confirms(input: GitHubPullRequestReviewWrite, receipt: Receipt, after: PullRequestReviewsSnapshot): boolean {
	switch (receipt.status) {
		case 'saved':
			return confirmsDraft(input, receipt, after);
		case 'discarded':
			return (
				!after.viewerHasPendingReview &&
				!after.reviews.some(review => review.id === receipt.reviewId) &&
				!after.threads.some(thread => thread.comments.some(c => c.reviewId === receipt.reviewId))
			);
		case 'submitted': {
			if (input.action !== 'submit' && input.action !== 'submit-pending') return false;

			const expectedState = fromGitHubReviewState(states[input.event]);
			const review = after.reviews.find(r => r.id === receipt.reviewId);
			if (!review || review.commitSha !== receipt.commitSha || review.state !== expectedState) return false;

			if (input.action === 'submit-pending') {
				const expected = input.expectedPendingReview;
				const comments = after.threads.flatMap(t => t.comments).filter(c => c.reviewId === receipt.reviewId);
				return (
					!after.viewerHasPendingReview &&
					review.body === (input.body ?? expected.body) &&
					comments.length === expected.comments.length &&
					expected.comments.every(c => comments.some(row => row.id === c.id && row.body === c.body))
				);
			}

			const threads = after.threads.filter(thread => thread.comments[0]?.reviewId === receipt.reviewId);
			const comments = input.comments ?? [];
			if (threads.length !== comments.length) return false;
			if (!comments.some(c => c.subjectType === 'FILE')) return threads.every(t => t.subjectType !== 'FILE');
			if (review.body !== (input.body ?? '')) return false;

			for (const comment of comments) {
				const index = threads.findIndex(
					thread =>
						thread.subjectType === (comment.subjectType ?? 'LINE') &&
						thread.path === comment.path &&
						thread.comments[0].body === comment.body,
				);
				if (index === -1) return false;

				threads.splice(index, 1);
			}

			return true;
		}
		case 'dismissed':
			return after.reviews.some(review => review.id === receipt.reviewId && review.state === 'dismissed');
		case 'review-edited':
		case 'comment-edited':
		case 'comment-deleted':
			return confirmsPublishedReviewEdit(input, receipt, after);
		case 'replied':
			return after.threads.some(
				thread =>
					thread.id === receipt.threadId && thread.comments.some(comment => comment.id === receipt.commentId),
			);
		default:
			return after.threads.some(
				thread => thread.id === receipt.threadId && thread.isResolved === (receipt.status === 'resolved'),
			);
	}
}

function dispatchFailure(ex: unknown): PullRequestReviewFailure {
	if (ex instanceof GraphqlResponseError && ex.data != null && Object.values(ex.data).some(value => value != null)) {
		return unknownOutcome;
	}
	if (
		((ex instanceof RequestError && ex.status === 422) || ex instanceof GraphqlResponseError) &&
		/only have one pending review/i.test(ex.message)
	) {
		return { ok: false, reason: 'pending-review' };
	}
	return pullRequestWriteFailure(ex, 'write');
}

export async function writeGitHubPullRequestReview(
	input: GitHubPullRequestReviewWrite,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewWriteResult> {
	if (!validWrite(input)) return { ok: false, reason: 'invalid-input' };
	if (transport.origin && input.action === 'submit' && input.comments?.some(c => c.subjectType === 'FILE')) {
		return { ok: false, reason: 'unsupported' };
	}

	const target = await prepare(input, transport).catch((ex: unknown) => pullRequestWriteFailure(ex));
	if (!target.ok) return target;

	const receipt = await dispatch(input, target, transport).catch((ex: unknown) => {
		if (
			transport.origin &&
			input.action === 'reply' &&
			ex instanceof RequestError &&
			(ex.status === 405 || ex.status === 501)
		) {
			return { ok: false, reason: 'unsupported' } as const;
		}
		if (
			input.action === 'edit-review' &&
			ex instanceof GraphqlResponseError &&
			ex.data?.updatePullRequestReview == null &&
			/edit a review with a missing body/i.test(ex.message)
		) {
			return targetChanged;
		}

		return dispatchFailure(ex);
	});
	if (!receipt.ok && receipt.reason !== 'outcome-unknown') return receipt;
	if (!(await transport.isSessionCurrent().catch(() => false))) {
		return receipt.ok ? { ...receipt, credentialChanged: true } : receipt;
	}

	const after = await getGitHubPullRequestReviews(input, {
		...transport,
		graphql: transport.readBack,
		rest: transport.readBackRest ?? transport.rest,
	});
	if (!after.ok || after.pullRequest.nodeId !== target.node.id) return receipt;

	const { ok, ...snapshot } = after;
	if (!receipt.ok) {
		if (
			input.action === 'dismiss' &&
			snapshot.reviews.some(r => r.id === input.reviewId && r.state === 'dismissed')
		) {
			return { ok: true, status: 'dismissed', reviewId: input.reviewId, snapshot: snapshot };
		}
		if (
			(input.action === 'resolve' || input.action === 'unresolve') &&
			snapshot.threads.some(t => t.id === input.threadId && t.isResolved === (input.action === 'resolve'))
		) {
			return {
				ok: true,
				status: input.action === 'resolve' ? 'resolved' : 'unresolved',
				threadId: input.threadId,
				snapshot: snapshot,
			};
		}

		return receipt;
	}

	if (receipt.status === 'submitted') {
		receipt.headChanged = receipt.headChanged === true || snapshot.pullRequest.headSha !== receipt.commitSha;
	}

	return confirms(input, receipt, snapshot) ? { ...receipt, snapshot: snapshot } : receipt;
}
