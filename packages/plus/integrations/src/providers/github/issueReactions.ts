import { hasText, isCommentRef, isIssuePin, isObject } from './issueInput.js';

const reactions = new Set(['+1', '-1', 'laugh', 'hooray', 'confused', 'heart', 'rocket', 'eyes']);

export function isIssueReactionsRead(input: unknown): boolean {
	if (!isObject(input) || !isIssuePin(input.issue, false)) return false;

	const { comment, expectedConnectionProof } = input;
	return (
		(expectedConnectionProof === undefined || hasText(expectedConnectionProof)) &&
		(comment === null || (isObject(comment) && isCommentRef(comment)))
	);
}

function hasReactionAction(input: Record<string, unknown>): boolean {
	return (
		hasText(input.expectedLogin) &&
		(input.action === 'add' || input.action === 'remove') &&
		typeof input.content === 'string' &&
		reactions.has(input.content)
	);
}

export function isIssueReactionPrepare(input: unknown): boolean {
	return isObject(input) && isIssueReactionsRead(input) && hasReactionAction(input);
}

export function isIssueReactionWrite(input: unknown): boolean {
	if (!isObject(input) || !hasReactionAction(input) || !isIssuePin(input.issue, true)) return false;

	const { comment } = input;
	return (
		hasText(input.expectedConnectionProof) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId) &&
		(comment === null ||
			(isObject(comment) &&
				hasText(comment.nodeId) &&
				typeof comment.databaseId === 'string' &&
				/^[1-9]\d{0,18}$/.test(comment.databaseId)))
	);
}
