import type { IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import { issueWriteFailure } from '@gitlens/git-github/api/issueWrites.js';
import type { ResponseHeaders } from '../../errors.js';
import { getResponseHeader, isRateLimitResponse } from '../../errors.js';
import { AnonymousResponseError, getProviderResponseBodyMessage } from '../providerErrors.js';

export function validId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

export function pinned(options: { expectedConnectionProof?: string; expectedRepositoryNodeId?: string }): boolean {
	return validId(options.expectedConnectionProof) && validId(options.expectedRepositoryNodeId);
}

export function toIssueSelectionFailure(
	ex: unknown,
	dispatched: boolean,
	onUnauthorized: () => void,
): Extract<IssueWriteResult, { ok: false }> {
	const error = ex as
		| {
				response?: { status?: number; headers?: ResponseHeaders; body?: unknown };
				graphQLErrors?: { type?: string; path?: unknown[] }[];
		  }
		| undefined;
	const response = error?.response;
	const status = response?.status;
	const errors = Array.isArray(error?.graphQLErrors) ? error.graphQLErrors : [];
	let reason = issueWriteFailure(ex).reason;
	if (dispatched && errors.some(item => item?.path != null && item.path.length > 1)) {
		return { ok: false, reason: 'unknown' };
	}

	if (status === 401) {
		onUnauthorized();
	}

	if (status === 401 || AnonymousResponseError.is(ex)) {
		reason = 'no-connection';
	} else if (
		status === 429 ||
		errors.some(item => item?.type === 'RATE_LIMITED' || item?.type === 'RATE_LIMIT') ||
		(status === 403 &&
			(getResponseHeader(response?.headers, 'retry-after') != null ||
				getResponseHeader(response?.headers, 'x-ratelimit-remaining') === '0' ||
				isRateLimitResponse({ status: status, message: getProviderResponseBodyMessage(response?.body) })))
	) {
		reason = 'rate-limit';
	} else if (status === 403 || errors[0]?.type === 'FORBIDDEN' || errors[0]?.type === 'INSUFFICIENT_SCOPES') {
		reason = 'forbidden';
	} else if (status === 404 || status === 410 || errors[0]?.type === 'NOT_FOUND') {
		reason = 'not-found';
	} else if (
		status === 400 ||
		status === 422 ||
		errors[0]?.type === 'BAD_USER_INPUT' ||
		errors[0]?.type === 'UNPROCESSABLE'
	) {
		reason = 'invalid-input';
	}

	return dispatched ? { ok: false, reason: reason } : { ok: false, reason: reason, mutationDispatched: false };
}
