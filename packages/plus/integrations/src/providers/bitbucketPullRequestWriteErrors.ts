import { getResponseHeader, isRateLimitResponse } from '../errors.js';
import type { BitbucketPullRequestWriteFailure } from '../models/bitbucketPullRequestWrites.js';
import {
	AnonymousResponseError,
	getProviderResponseBodyMessage,
	UnexpectedHtmlResponseError,
} from './providerErrors.js';

type FailureReason = BitbucketPullRequestWriteFailure['reason'];

export class BitbucketPullRequestWriteError extends Error {
	constructor(readonly reason: FailureReason) {
		super(reason);
	}
}

export function toBitbucketPullRequestWriteFailure(
	ex: unknown,
	dispatched?: { action: 'create' | 'edit' | 'decline' | 'merge' },
): BitbucketPullRequestWriteFailure {
	if (ex instanceof BitbucketPullRequestWriteError) return { ok: false, reason: ex.reason };
	if (UnexpectedHtmlResponseError.is(ex) || AnonymousResponseError.is(ex)) {
		return { ok: false, reason: dispatched == null ? 'no-connection' : 'outcome-unknown' };
	}

	const { status, message, headers } = getErrorResponse(ex);
	let reason: FailureReason;
	switch (status) {
		case 400:
			reason = dispatched == null ? 'invalid-input' : getDispatchRefusal(dispatched.action, message);
			break;
		case 401:
			reason = dispatched == null ? 'no-connection' : 'forbidden';
			break;
		case 403:
			reason =
				isRateLimitResponse({ status: status, message: message }) ||
				(message.length === 0 && getResponseHeader(headers, 'retry-after') != null)
					? 'rate-limit'
					: 'forbidden';
			break;
		case 404:
		case 410:
			reason = 'not-found';
			break;
		case 409:
			reason = 'conflict';
			break;
		case 413:
		case 422:
			reason = 'invalid-input';
			break;
		case 429:
			reason = 'rate-limit';
			break;
		default:
			reason = dispatched == null ? 'unknown' : 'outcome-unknown';
	}

	return { ok: false, reason: reason };
}

export function getBitbucketMergeRefusal(ex: unknown): FailureReason | undefined {
	if (
		ex instanceof BitbucketPullRequestWriteError ||
		UnexpectedHtmlResponseError.is(ex) ||
		AnonymousResponseError.is(ex)
	) {
		return undefined;
	}

	const { status, message } = getErrorResponse(ex);
	if (status === 409) return 'conflict';
	if (status !== 400) return undefined;
	if (/\bdoes not relate\b/i.test(message)) return 'invalid-input';
	if (/\b(?:unable|failed|could not|cannot|error)\b/i.test(message)) return 'outcome-unknown';
	if (/\b(?:pull request|branch(?:es)?) (?:has|have) (?:merge )?conflicts\b/i.test(message)) return 'conflict';
	if (/\bleft the merge queue without merging\b/i.test(message)) return 'policy-blocked';

	return 'outcome-unknown';
}

/** Whether the transport proves the request never left: name resolution or the connection itself failed. */
export function isUndispatchedRequestError(ex: unknown): boolean {
	return ex instanceof TypeError && isUndispatchedCause(ex.cause, new Set());
}

function isUndispatchedCause(cause: unknown, seen: Set<unknown>): boolean {
	if (cause == null || typeof cause !== 'object' || seen.has(cause)) return false;

	seen.add(cause);

	const { code, syscall, errors } = cause as { code?: unknown; syscall?: unknown; errors?: unknown };
	// SEE: Node's fetch (undici) rejects with TypeError('fetch failed') whose cause is the DNS or socket error.
	// https://nodejs.org/api/errors.html#common-system-errors
	if (cause instanceof AggregateError || Array.isArray(errors)) {
		const list = cause instanceof AggregateError ? cause.errors : (errors as unknown[]);
		return list.length > 0 && list.every(error => isUndispatchedCause(error, seen));
	}
	return code === 'UND_ERR_CONNECT_TIMEOUT' || syscall === 'getaddrinfo' || syscall === 'connect';
}

function getErrorResponse(ex: unknown): {
	status: number | undefined;
	message: string;
	headers: Record<string, unknown> | undefined;
} {
	const error = ex as
		| { statusCode?: unknown; response?: { status?: unknown; body?: unknown; headers?: Record<string, unknown> } }
		| undefined;
	const response = error?.response;
	let status: number | undefined;
	if (typeof response?.status === 'number') {
		status = response.status;
	} else if (typeof error?.statusCode === 'number') {
		status = error.statusCode;
	}

	return {
		status: status,
		message: getProviderResponseBodyMessage(response?.body) ?? '',
		headers: response?.headers,
	};
}

function getDispatchRefusal(action: 'create' | 'edit' | 'decline' | 'merge', message: string): FailureReason {
	if (action === 'merge') return /\bconflicts?\b/i.test(message) ? 'conflict' : 'policy-blocked';
	if (/\bprivileges?\b/i.test(message)) return 'forbidden';
	if (action !== 'create' && /\bopen pull requests?\b/i.test(message)) return 'conflict';

	return 'invalid-input';
}
