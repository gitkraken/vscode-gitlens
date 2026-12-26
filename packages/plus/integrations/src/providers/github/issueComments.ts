import type { IssueCommentFailure } from '../../models/issueRelationships.js';
import { hasText, isCommentRef, isIssuePin, isObject } from './issueInput.js';

// SEE: @gitkraken/provider-apis README, "GitHub.com issue comments": GitHub.com accepted 262,144 UTF-8 bytes.
const maxBodyBytes = 262_144;
const maxPageSize = 100;
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function invalid(detail?: IssueCommentFailure['detail']): IssueCommentFailure {
	return detail == null
		? { ok: false, reason: 'invalid-input' }
		: { ok: false, reason: 'invalid-input', detail: detail };
}

function isCommentPin(comment: unknown): boolean {
	if (!isObject(comment)) return false;

	const { nodeId, databaseId, body, lastEditedAt } = comment;
	return (
		hasText(nodeId) &&
		hasText(databaseId) &&
		typeof body === 'string' &&
		(lastEditedAt === null || hasText(lastEditedAt))
	);
}

function invalidBody(body: unknown): IssueCommentFailure | undefined {
	if (typeof body !== 'string') return invalid();
	if (!body.trim()) return invalid('body-blank');
	if (loneSurrogate.test(body)) return invalid('body-malformed');
	if (new TextEncoder().encode(body).length > maxBodyBytes) return invalid('body-too-long');

	return undefined;
}

export function invalidIssueCommentsRead(input: unknown): IssueCommentFailure | undefined {
	if (!isObject(input) || !isIssuePin(input.issue, false)) return invalid();

	const { cursor, limit } = input;
	if (cursor !== undefined && !hasText(cursor)) return invalid();
	if (limit !== undefined && !(Number.isInteger(limit) && Number(limit) >= 1 && Number(limit) <= maxPageSize)) {
		return invalid();
	}

	return undefined;
}

export function invalidIssueCommentRead(input: unknown): IssueCommentFailure | undefined {
	return isObject(input) && isIssuePin(input.issue, false) && isCommentRef(input) ? undefined : invalid();
}

export function invalidIssueCommentPrepare(input: unknown): IssueCommentFailure | undefined {
	if (!isObject(input) || typeof input.expectedLogin !== 'string' || !isIssuePin(input.issue, false)) {
		return invalid();
	}

	switch (input.action) {
		case 'create':
			return invalidBody(input.body);
		case 'edit':
			return isCommentRef(input) ? invalidBody(input.body) : invalid();
		case 'delete':
			return isCommentRef(input) ? undefined : invalid();
		default:
			return invalid();
	}
}

export function invalidIssueCommentWrite(input: unknown): IssueCommentFailure | undefined {
	if (
		!isObject(input) ||
		typeof input.expectedLogin !== 'string' ||
		!hasText(input.expectedConnectionProof) ||
		!isIssuePin(input.issue, true) ||
		!hasText(input.issueRepositoryId)
	) {
		return invalid();
	}

	switch (input.action) {
		case 'create':
			return invalidBody(input.body);
		case 'edit':
			return isCommentPin(input.comment) ? invalidBody(input.body) : invalid();
		case 'delete':
			return isCommentPin(input.comment) ? undefined : invalid();
		default:
			return invalid();
	}
}
