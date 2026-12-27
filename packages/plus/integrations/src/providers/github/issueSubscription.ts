import { hasText, isIssuePin, isObject } from './issueInput.js';

const states = new Set<unknown>(['subscribed', 'unsubscribed', 'ignored']);

export function isExpectedViewer(viewer: { login: string }, expectedLogin: string | undefined): boolean {
	return expectedLogin === undefined || viewer.login.toLowerCase() === expectedLogin.toLowerCase();
}

export function isIssueSubscriptionRead(input: unknown): boolean {
	return (
		isObject(input) &&
		isIssuePin(input.issue, false) &&
		(input.expectedConnectionProof === undefined || hasText(input.expectedConnectionProof))
	);
}

export function isIssueSubscriptionPrepare(input: unknown): boolean {
	return isObject(input) && isIssueSubscriptionRead(input) && hasText(input.expectedLogin) && states.has(input.state);
}

export function isIssueSubscriptionWrite(input: unknown): boolean {
	return (
		isObject(input) &&
		isIssueSubscriptionPrepare(input) &&
		isIssuePin(input.issue, true) &&
		hasText(input.expectedConnectionProof) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId)
	);
}
