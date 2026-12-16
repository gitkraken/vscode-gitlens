import type { ReviewRequestTransport } from './pullRequestReviewRequests.js';
import type { GitHubPullRequestReviewWrite, PullRequestReviewWriteResult } from './pullRequestReviews.js';

type DraftWrite = Extract<
	GitHubPullRequestReviewWrite,
	{
		action:
			| 'start-pending'
			| 'update-pending'
			| 'add-pending-comment'
			| 'reply-pending'
			| 'edit-pending-comment'
			| 'delete-pending-comment';
	}
>;
type SavedComment = {
	id: string;
	state: string;
	body: string;
	replyTo: { id: string } | null;
	pullRequestReview: { id: string; state: string };
};

const commentFields = 'id state body replyTo { id } pullRequestReview { id state }';
const unknownOutcome = Object.freeze({ ok: false, reason: 'outcome-unknown' } as const);

export async function savePendingReview(
	input: DraftWrite,
	graphql: ReviewRequestTransport['graphql'],
	rootId?: string,
): Promise<PullRequestReviewWriteResult> {
	if (input.action === 'start-pending' || input.action === 'update-pending') {
		const start = input.action === 'start-pending';
		const data = await graphql<{
			change: {
				pullRequestReview: {
					id: string;
					state: string;
					body: string;
					commit: { oid: string };
					pullRequest: { id: string };
				};
			};
		}>(
			`mutation SaveReview($input: ${start ? 'Add' : 'Update'}PullRequestReviewInput!) {
				change: ${start ? 'add' : 'update'}PullRequestReview(input: $input) {
					pullRequestReview { id state body commit { oid } pullRequest { id } }
				}
			}`,
			{
				input: start
					? { pullRequestId: input.expectedNodeId, commitOID: input.expectedHeadSha, body: input.body }
					: { pullRequestReviewId: input.expectedPendingReview.id, body: input.body },
			},
			'mutation',
		);
		const review = data?.change?.pullRequestReview;
		if (
			!review?.id ||
			(!start && review.id !== input.expectedPendingReview.id) ||
			review.state !== 'PENDING' ||
			review.body !== (input.body ?? '') ||
			review.commit?.oid !== input.expectedHeadSha ||
			review.pullRequest?.id !== input.expectedNodeId
		) {
			return unknownOutcome;
		}

		return { ok: true, status: 'saved', reviewId: review.id };
	}

	const reviewId = input.expectedPendingReview.id;
	if (input.action === 'delete-pending-comment') {
		const data = await graphql<{
			deletePullRequestReviewComment: {
				pullRequestReview: { id: string; state: string };
				pullRequestReviewComment: { id: string };
			};
		}>(
			`
				mutation DeleteDraftComment($input: DeletePullRequestReviewCommentInput!) {
					deletePullRequestReviewComment(input: $input) {
						pullRequestReview {
							id
							state
						}
						pullRequestReviewComment {
							id
						}
					}
				}
			`,
			{ input: { id: input.commentId } },
			'mutation',
		);
		const result = data?.deletePullRequestReviewComment;
		if (
			result?.pullRequestReview?.id !== reviewId ||
			result.pullRequestReview.state !== 'PENDING' ||
			result.pullRequestReviewComment?.id !== input.commentId
		) {
			return unknownOutcome;
		}

		return { ok: true, status: 'saved', reviewId: reviewId, commentId: input.commentId };
	}

	let comment: SavedComment | undefined;
	if (input.action === 'add-pending-comment') {
		const { path, line, side, startLine, startSide, body } = input.comment;
		const data = await graphql<{
			addPullRequestReviewThread: { thread: { comments: { nodes: SavedComment[] } } };
		}>(
			`mutation AddDraftThread($input: AddPullRequestReviewThreadInput!) {
				addPullRequestReviewThread(input: $input) { thread { comments(first: 1) { nodes { ${commentFields} } } } }
			}`,
			{
				input: {
					pullRequestReviewId: reviewId,
					path: path,
					line: line,
					side: side,
					startLine: startLine,
					startSide: startSide,
					body: body,
				},
			},
			'mutation',
		);
		comment = data?.addPullRequestReviewThread?.thread?.comments?.nodes?.[0];
		if (comment?.replyTo !== null) return unknownOutcome;
	} else if (input.action === 'reply-pending') {
		const data = await graphql<{ addPullRequestReviewThreadReply: { comment: SavedComment } }>(
			`mutation AddDraftReply($input: AddPullRequestReviewThreadReplyInput!) {
				addPullRequestReviewThreadReply(input: $input) { comment { ${commentFields} } }
			}`,
			{ input: { pullRequestReviewId: reviewId, pullRequestReviewThreadId: input.threadId, body: input.body } },
			'mutation',
		);
		comment = data?.addPullRequestReviewThreadReply?.comment;
		if (!rootId || comment?.replyTo?.id !== rootId) return unknownOutcome;
	} else {
		const data = await graphql<{ updatePullRequestReviewComment: { pullRequestReviewComment: SavedComment } }>(
			`mutation EditDraftComment($input: UpdatePullRequestReviewCommentInput!) {
				updatePullRequestReviewComment(input: $input) { pullRequestReviewComment { ${commentFields} } }
			}`,
			{ input: { pullRequestReviewCommentId: input.commentId, body: input.body } },
			'mutation',
		);
		comment = data?.updatePullRequestReviewComment?.pullRequestReviewComment;
		if (comment?.id !== input.commentId) return unknownOutcome;
	}

	if (
		!comment?.id ||
		comment.state !== 'PENDING' ||
		comment.pullRequestReview?.id !== reviewId ||
		comment.pullRequestReview.state !== 'PENDING' ||
		comment.body !== (input.action === 'add-pending-comment' ? input.comment.body : input.body)
	) {
		return unknownOutcome;
	}

	return { ok: true, status: 'saved', reviewId: reviewId, commentId: comment.id };
}
