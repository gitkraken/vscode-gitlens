import { hasText, isIssuePin, isObject } from './issueInput.js';

function hasSelection(input: unknown): input is Record<string, unknown> {
	return (
		isObject(input) &&
		hasText(input.connectionId) &&
		hasText(input.expectedLogin) &&
		(input.expectedConnectionProof === undefined || hasText(input.expectedConnectionProof))
	);
}

export function isIssueNotificationsPage(input: unknown): boolean {
	if (!hasSelection(input)) return false;

	const { filter, limit, page = 1, expectedViewerId } = input;
	return (
		(filter === undefined || filter === 'inbox' || filter === 'unread' || filter === 'done') &&
		(limit === undefined || (typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= 30)) &&
		typeof page === 'number' &&
		Number.isInteger(page) &&
		page >= 1 &&
		page <= 2_147_483_647 &&
		(expectedViewerId === undefined || hasText(expectedViewerId)) &&
		(page === 1 || (hasText(expectedViewerId) && hasText(input.expectedConnectionProof)))
	);
}

export function isIssueNotificationChange(input: unknown, write: boolean): boolean {
	return (
		hasSelection(input) &&
		(!write || hasText(input.expectedConnectionProof)) &&
		(input.action === 'read' || input.action === 'done') &&
		typeof input.threadId === 'string' &&
		/^[1-9]\d{0,18}$/.test(input.threadId) &&
		isIssuePin(input.issue, true) &&
		hasText(input.issueRepositoryId) &&
		hasText(input.viewerId) &&
		typeof input.updatedAt === 'string' &&
		/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(input.updatedAt) &&
		Number.isFinite(Date.parse(input.updatedAt))
	);
}

export function isPullRequestNotification(input: unknown, write = false): boolean {
	return (
		hasSelection(input) &&
		isIssuePin(input.pullRequest, write) &&
		(!write ||
			(hasText(input.expectedConnectionProof) &&
				hasText(input.viewerLogin) &&
				input.viewerLogin.toLowerCase() === String(input.expectedLogin).toLowerCase()))
	);
}
