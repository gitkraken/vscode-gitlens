import { hasText, isIssuePin, isObject } from './issueInput.js';

const reasons = new Set<unknown>(['off-topic', 'too heated', 'resolved', 'spam']);

export function isIssueConversationRead(input: unknown): boolean {
	return (
		isObject(input) &&
		hasText(input.connectionId) &&
		isIssuePin(input.issue, false) &&
		(input.expectedLogin === undefined || hasText(input.expectedLogin)) &&
		(input.expectedConnectionProof === undefined || hasText(input.expectedConnectionProof))
	);
}

export function isIssueConversationPrepare(input: unknown): boolean {
	if (!isObject(input) || !isIssueConversationRead(input) || !hasText(input.expectedLogin)) return false;

	const { action, lockReason } = input;
	if (action === 'lock') return lockReason === undefined || reasons.has(lockReason);

	return (action === 'unlock' || action === 'pin' || action === 'unpin') && lockReason === undefined;
}

export function isIssueConversationWrite(input: unknown): boolean {
	return (
		isObject(input) &&
		isIssueConversationPrepare(input) &&
		isIssuePin(input.issue, true) &&
		hasText(input.expectedConnectionProof) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId)
	);
}
