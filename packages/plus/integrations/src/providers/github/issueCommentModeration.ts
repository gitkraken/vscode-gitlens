import { isCommentPin } from './issueComments.js';
import { isIssueConversationRead } from './issueConversation.js';
import { hasText, isCommentRef, isIssuePin, isObject } from './issueInput.js';

const reasons = new Set<unknown>(['abuse', 'duplicate', 'low-quality', 'off-topic', 'outdated', 'resolved', 'spam']);

export function isIssueCommentModerationRead(input: unknown): boolean {
	return isObject(input) && isIssueConversationRead(input) && isCommentRef(input);
}

function isChange(input: Record<string, unknown>): boolean {
	const { action, reason } = input;
	if (action === 'minimize') return reasons.has(reason);

	return (action === 'unminimize' || action === 'pin' || action === 'unpin') && reason === undefined;
}

export function isIssueCommentModerationPrepare(input: unknown): boolean {
	return isObject(input) && isIssueCommentModerationRead(input) && hasText(input.expectedLogin) && isChange(input);
}

export function isIssueCommentModerationWrite(input: unknown): boolean {
	return (
		isObject(input) &&
		isIssueConversationRead(input) &&
		hasText(input.expectedLogin) &&
		hasText(input.expectedConnectionProof) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId) &&
		isIssuePin(input.issue, true) &&
		isCommentPin(input.comment) &&
		(input.expectedReason === null || reasons.has(input.expectedReason)) &&
		(input.expectedPinId === null || hasText(input.expectedPinId)) &&
		isChange(input)
	);
}
