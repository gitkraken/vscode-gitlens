import { isIssueConversationRead } from './issueConversation.js';
import { hasText, isIssuePin, isObject } from './issueInput.js';

function isDestination(destination: unknown, requireNodeId: boolean): boolean {
	return (
		isObject(destination) &&
		isIssuePin({ ...destination, number: 1 }, false) &&
		(requireNodeId || destination.expectedNodeId !== undefined ? hasText(destination.expectedNodeId) : true)
	);
}

export function isIssueTransferRead(input: unknown): boolean {
	return isObject(input) && isIssueConversationRead(input) && isDestination(input.destination, false);
}

export function isIssueTransferPrepare(input: unknown): boolean {
	return isIssueTransferRead(input) && isObject(input) && hasText(input.expectedLogin);
}

export function isIssueTransferWrite(input: unknown): boolean {
	return (
		isObject(input) &&
		isIssueTransferPrepare(input) &&
		isIssuePin(input.issue, true) &&
		isDestination(input.destination, true) &&
		hasText(input.expectedConnectionProof) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId)
	);
}
