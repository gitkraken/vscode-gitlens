import type { ReviewRequestTransport } from './pullRequestReviewRequests.js';
import type {
	GitHubPullRequestReviewWrite,
	PullRequestReviewsSnapshot,
	PullRequestReviewWriteResult,
} from './pullRequestReviews.js';

export type PublishedReviewEdit = Extract<
	GitHubPullRequestReviewWrite,
	{ action: 'edit-review' | 'edit-comment' | 'delete-comment' }
>;
type Receipt = Extract<
	PullRequestReviewWriteResult,
	{ status: 'review-edited' | 'comment-edited' | 'comment-deleted' }
>;
type ChangedComment = { id: string; state: string; body: string; pullRequest: { id: string } };

const changedFields = 'id state body pullRequest { id }';
const unknownOutcome = Object.freeze({ ok: false, reason: 'outcome-unknown' } as const);

export function isPublishedReviewEdit(input: GitHubPullRequestReviewWrite): input is PublishedReviewEdit {
	return input.action === 'edit-review' || input.action === 'edit-comment' || input.action === 'delete-comment';
}

export async function editPublishedReview(
	input: PublishedReviewEdit,
	graphql: ReviewRequestTransport['graphql'],
): Promise<PullRequestReviewWriteResult> {
	if (input.action === 'edit-review') {
		const data = await graphql<{
			updatePullRequestReview: {
				pullRequestReview: { id: string; state: string; body: string; pullRequest: { id: string } };
			};
		}>(
			`mutation EditReview($input: UpdatePullRequestReviewInput!) {
				updatePullRequestReview(input: $input) { pullRequestReview { ${changedFields} } }
			}`,
			{ input: { pullRequestReviewId: input.reviewId, body: input.body } },
			'mutation',
		);
		const review = data?.updatePullRequestReview?.pullRequestReview;
		if (
			review?.id !== input.reviewId ||
			!review.state ||
			review.state === 'PENDING' ||
			review.body !== input.body ||
			review.pullRequest?.id !== input.expectedNodeId
		) {
			return unknownOutcome;
		}

		return { ok: true, status: 'review-edited', reviewId: review.id };
	}

	let comment: ChangedComment | undefined;
	if (input.action === 'edit-comment') {
		const data = await graphql<{ updatePullRequestReviewComment: { pullRequestReviewComment: ChangedComment } }>(
			`mutation EditComment($input: UpdatePullRequestReviewCommentInput!) {
				updatePullRequestReviewComment(input: $input) { pullRequestReviewComment { ${changedFields} } }
			}`,
			{ input: { pullRequestReviewCommentId: input.commentId, body: input.body } },
			'mutation',
		);
		comment = data?.updatePullRequestReviewComment?.pullRequestReviewComment;
	} else {
		const data = await graphql<{ deletePullRequestReviewComment: { pullRequestReviewComment: ChangedComment } }>(
			`mutation DeleteComment($input: DeletePullRequestReviewCommentInput!) {
				deletePullRequestReviewComment(input: $input) { pullRequestReviewComment { ${changedFields} } }
			}`,
			{ input: { id: input.commentId } },
			'mutation',
		);
		comment = data?.deletePullRequestReviewComment?.pullRequestReviewComment;
	}

	if (
		comment?.id !== input.commentId ||
		comment.state !== 'SUBMITTED' ||
		comment.body !== (input.action === 'edit-comment' ? input.body : input.expectedBody) ||
		comment.pullRequest?.id !== input.expectedNodeId
	) {
		return unknownOutcome;
	}

	return {
		ok: true,
		status: input.action === 'edit-comment' ? 'comment-edited' : 'comment-deleted',
		threadId: input.threadId,
		commentId: comment.id,
	};
}

export function confirmsPublishedReviewEdit(
	input: GitHubPullRequestReviewWrite,
	receipt: Receipt,
	after: PullRequestReviewsSnapshot,
): boolean {
	if (receipt.status === 'review-edited') {
		return (
			input.action === 'edit-review' &&
			after.reviews.some(review => review.id === receipt.reviewId && review.body === input.body)
		);
	}
	if (receipt.status === 'comment-deleted') {
		return !after.threads.some(thread => thread.comments.some(comment => comment.id === receipt.commentId));
	}

	return (
		input.action === 'edit-comment' &&
		after.threads.some(
			thread =>
				thread.id === receipt.threadId &&
				thread.comments.some(comment => comment.id === receipt.commentId && comment.body === input.body),
		)
	);
}
