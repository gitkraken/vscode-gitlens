import { GraphqlResponseError } from '@octokit/graphql';
import { RequestError } from '@octokit/request-error';
import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';
import type { ReviewSchema } from './enterpriseReviewSchema.js';
import { idSelection, readWithReviewSchema, threadSelection } from './enterpriseReviewSchema.js';
import { isGitHubWriteUrlOnInstallation } from './issueWrites.js';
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
import { reviewComparison, validateReviewAnchors } from './reviewAnchors.js';

export type PullRequestReviewInlineComment = {
	path: string;
	line: number;
	side: 'LEFT' | 'RIGHT';
	startLine?: number;
	startSide?: 'LEFT' | 'RIGHT';
	body: string;
};
export type GitHubPullRequestReviewWrite = GitHubPullRequestWriteTarget &
	(
		| {
				action: 'submit';
				event: 'approve' | 'request-changes' | 'comment';
				expectedHeadSha: string;
				body?: string;
				comments?: PullRequestReviewInlineComment[];
		  }
		| { action: 'reply'; threadId: string; body: string }
		| { action: 'resolve' | 'unresolve'; threadId: string }
		| { action: 'dismiss'; reviewId: string; message: string }
	);
export type PullRequestReviewFailure =
	| { ok: false; reason: PullRequestWriteFailure['reason'] | 'account-mismatch' | 'pending-review' }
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
};
export type PullRequestReviewThreadComment = {
	id: string;
	reviewId: string | null;
	url: string;
	author: string | null;
	body: string;
	publishedAt: string;
};
export type PullRequestReviewThread = {
	id: string;
	isResolved: boolean;
	isOutdated: boolean;
	viewerCanResolve: boolean;
	viewerCanUnresolve: boolean;
	viewerCanReply: boolean;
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
	pullRequest: PullRequestWriteSnapshot;
	reviews: PullRequestSubmittedReview[];
	threads: PullRequestReviewThread[];
	viewerHasPendingReview: boolean;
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
	capabilities: { approve: boolean; requestChanges: boolean; comment: boolean };
};
export type PullRequestReviewsResult = ({ ok: true } & PullRequestReviewsSnapshot) | PullRequestReviewFailure;
export type PullRequestReviewWriteResult =
	| PullRequestReviewFailure
	| ({ ok: true; snapshot?: PullRequestReviewsSnapshot; credentialChanged?: true } & (
			| { status: 'submitted'; reviewId: string; commitSha: string; headChanged?: boolean }
			| { status: 'replied'; threadId: string; commentId: string }
			| { status: 'resolved' | 'unresolved'; threadId: string }
			| { status: 'dismissed'; reviewId: string }
	  ));

type ReviewNode = {
	id: string;
	state: string;
	url: string;
	author: { login: string } | null;
	body: string;
	commit: { oid: string } | null;
	submittedAt: string;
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
};
type ThreadNode = Pick<PullRequestReviewThread, 'id' | 'path' | 'isResolved'> &
	Partial<Omit<PullRequestReviewThread, 'comments' | 'side' | 'startSide'>> & {
		diffSide?: PullRequestReviewThread['side'];
		startDiffSide?: PullRequestReviewThread['startSide'];
		comments: Page<CommentNode>;
	};
type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type TargetNode = PullRequestNode & {
	__typename: string;
	baseRefOid: string;
	viewerDidAuthor: boolean;
	pending: { nodes: { viewerDidAuthor: boolean }[] };
};
type Target = {
	ok: true;
	repository: RepositoryNode & { fullDatabaseId?: string; databaseId?: number };
	node: TargetNode;
	pending: boolean;
	writable: boolean;
	entity?: (ThreadNode | ReviewNode) & { __typename: string; pullRequest: { id: string } };
};

const reviewFields = 'id state url author {login} body commit {oid} submittedAt';
const unknownOutcome = Object.freeze({ ok: false, reason: 'outcome-unknown' } as const);
const pageFields = 'pageInfo { hasNextPage endCursor }';

function commentFields(schema?: ReviewSchema): string {
	return `id ${idSelection(schema?.comment)} url author {login} body state publishedAt pullRequestReview {id} ${!schema || schema.comment.has('replyTo') ? 'replyTo {id}' : ''}`;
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
	schema?: ReviewSchema,
	action?: GitHubPullRequestReviewWrite,
): Promise<Target | PullRequestReviewFailure> {
	const entityId =
		action == null || action.action === 'submit'
			? undefined
			: action.action === 'dismiss'
				? action.reviewId
				: action.threadId;
	const fragment =
		action?.action === 'dismiss'
			? `PullRequestReview {pullRequest{id} ${reviewFields}}`
			: `PullRequestReviewThread {pullRequest{id} ${threadFields(schema)}}`;
	const repositorySelection =
		schema && !schema.repository.has('viewerPermission')
			? repositoryFields.replace('viewerPermission', '')
			: repositoryFields;
	const result = await graphql<{ repository: Target['repository']; node: TargetNode; entity?: Target['entity'] }>(
		`query ReviewTarget($owner: String!, $repo: String!, $expectedNodeId: ID!${entityId ? ', $entityId: ID!' : ''}) {
			repository(owner: $owner, name: $repo, followRenames: false) { ${repositorySelection} ${idSelection(schema?.repository)} }
			node(id: $expectedNodeId) {
				__typename
				... on PullRequest {
					${pullRequestFields}
					${!schema || schema.pr.has('baseRefOid') ? 'baseRefOid' : ''} ${!schema || schema.pr.has('viewerDidAuthor') ? 'viewerDidAuthor' : ''}
					pending: reviews(first: 1, states: [PENDING]) { nodes { viewerDidAuthor } }
				}
			}
			${entityId ? `entity: node(id: $entityId) { __typename ... on ${fragment} }` : ''}
		}`,
		{
			owner: input.owner,
			repo: input.repo,
			expectedNodeId: input.expectedNodeId,
			...(entityId && { entityId: entityId }),
		},
	);
	if (!result) return { ok: false, reason: 'unknown' };

	const { repository, node, entity } = result;
	if (
		!repository ||
		!isCanonicalPullRequest(input, repository, node, schema?.origin) ||
		(schema && (!repository.id || node.id !== input.expectedNodeId)) ||
		(entityId && (entity?.id !== entityId || entity.pullRequest?.id !== node.id))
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

	return {
		ok: true,
		repository: repository,
		node: node,
		entity: entity,
		pending: node.pending.nodes.some(r => r.viewerDidAuthor),
		writable: isRepositoryWritable(repository),
	};
}

async function collect<T>(
	graphql: GraphqlRequest,
	id: string,
	kind: 'PullRequest' | 'PullRequestReviewThread',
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

async function readThread(
	thread: ThreadNode,
	graphql: GraphqlRequest,
	target: Target,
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
	const comments: PullRequestReviewThreadComment[] = [];
	for (const comment of nodes) {
		if (comment.state === 'PENDING') continue;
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
		});
	}

	if (!comments.length) return undefined;

	const { diffSide, startDiffSide, ...rest } = thread;
	const startSide = diffSide == null ? null : (startDiffSide ?? null);
	const published = target.writable && nodes[0]?.state === 'SUBMITTED';
	return {
		...rest,
		side: diffSide ?? 'RIGHT',
		line: diffSide == null ? null : (thread.line ?? null),
		originalLine: diffSide == null ? null : (thread.originalLine ?? null),
		isOutdated: thread.isOutdated ?? true,
		startSide: startSide,
		startLine: startSide == null ? null : (thread.startLine ?? null),
		originalStartLine: startSide == null ? null : (thread.originalStartLine ?? null),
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

export async function getGitHubPullRequestReviews(
	input: GitHubPullRequestWriteTarget,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewsResult> {
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	try {
		const { graphql, origin } = transport;
		return await readWithReviewSchema<PullRequestReviewsResult>(graphql, origin, async schema => {
			const target = await readTarget(input, graphql, schema);
			if (!target.ok) return target;

			const { node, pending, writable } = target;
			const reviews: PullRequestSubmittedReview[] = [];
			for (const review of await collect<ReviewNode>(graphql, node.id, 'PullRequest', 'reviews', reviewFields)) {
				if (review.state === 'PENDING') continue;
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
				});
			}

			const threads: PullRequestReviewThread[] = [];
			for (const thread of await collect<ThreadNode>(
				graphql,
				node.id,
				'PullRequest',
				'reviewThreads',
				threadFields(schema),
			)) {
				const row = await readThread(thread, graphql, target, schema);
				if (row) {
					threads.push(row);
				}
			}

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
				...(supported && { supportedActions: supported }),
				reviews: reviews,
				threads: threads,
				viewerHasPendingReview: pending,
				capabilities: {
					approve: supported?.approve !== false && comment && !node.viewerDidAuthor,
					requestChanges: supported?.requestChanges !== false && comment && !node.viewerDidAuthor,
					comment: supported?.comment !== false && comment,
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

function validWrite(input: GitHubPullRequestReviewWrite): boolean {
	if (!isValidTarget(input)) return false;

	switch (input.action) {
		case 'submit':
			return (
				typeof input.event === 'string' &&
				Object.hasOwn(events, input.event) &&
				typeof input.expectedHeadSha === 'string' &&
				/^[a-f0-9]{40}$/.test(input.expectedHeadSha) &&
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
		default:
			return false;
	}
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
	if ((input.action === 'submit' || input.action === 'reply') && target.pending) {
		return { ok: false, reason: 'pending-review' };
	}

	if (input.action === 'submit') {
		if (node.headRefOid !== input.expectedHeadSha) return { ok: false, reason: 'head-changed' };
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
	if (input.action !== 'submit') return schema.actions[input.action];
	return (
		schema.actions[input.event === 'request-changes' ? 'requestChanges' : input.event] &&
		(!input.comments?.length || schema.actions.inline)
	);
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

			let target = await readTarget(input, transport.graphql, schema, input);
			if (!target.ok) return target;

			const refusal = checkTarget(input, target, transport.origin);
			if (refusal) return refusal;
			if ((input.action === 'submit' && input.comments?.length) || (schema && input.action === 'reply')) {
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

				target = await readTarget(input, transport.graphql, schema, input);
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
	input: Submission,
	nodeId: string,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewWriteResult> {
	const threads = !input.comments?.length
		? undefined
		: input.comments.map(({ path, line, side, startLine, startSide, body }) => ({
				path: path,
				line: line,
				side: side,
				startLine: startLine,
				startSide: startSide,
				body: body,
			}));
	const data = await transport.graphql<{
		addPullRequestReview: {
			pullRequestReview: Pick<ReviewNode, 'id' | 'state' | 'commit'> & {
				pullRequest: { id: string; headRefOid: string };
				comments: { totalCount: number };
			};
		};
	}>(
		`mutation SubmitReview($input: AddPullRequestReviewInput!) {
			addPullRequestReview(input: $input) {
				pullRequestReview {
					id state commit { oid } pullRequest { id headRefOid }
					comments(first: 1) { totalCount }
				}
			}
		}`,
		{
			input: {
				pullRequestId: nodeId,
				event: events[input.event],
				commitOID: input.expectedHeadSha,
				body: input.body,
				threads: threads,
			},
		},
		'mutation',
	);
	const review = data?.addPullRequestReview?.pullRequestReview;
	if (
		!review?.id ||
		review.state !== states[input.event] ||
		review.pullRequest?.id !== nodeId ||
		review.commit?.oid !== input.expectedHeadSha ||
		review.comments?.totalCount !== (threads?.length ?? 0)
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
	if (input.action === 'submit') return submit(input, node.id, transport);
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

function confirms(input: GitHubPullRequestReviewWrite, receipt: Receipt, after: PullRequestReviewsSnapshot): boolean {
	switch (receipt.status) {
		case 'submitted': {
			if (input.action !== 'submit') return false;

			const expectedState = fromGitHubReviewState(states[input.event]);
			return (
				after.reviews.some(
					review =>
						review.id === receipt.reviewId &&
						review.commitSha === receipt.commitSha &&
						review.state === expectedState,
				) &&
				after.threads.filter(thread => thread.comments[0]?.reviewId === receipt.reviewId).length ===
					(input.comments?.length ?? 0)
			);
		}
		case 'dismissed':
			return after.reviews.some(review => review.id === receipt.reviewId && review.state === 'dismissed');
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
