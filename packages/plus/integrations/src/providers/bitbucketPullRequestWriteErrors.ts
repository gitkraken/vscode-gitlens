import { isRateLimitResponse } from '../errors.js';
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
	dispatched?: { merge: boolean },
): BitbucketPullRequestWriteFailure {
	if (ex instanceof BitbucketPullRequestWriteError) return { ok: false, reason: ex.reason };
	if (UnexpectedHtmlResponseError.is(ex) || AnonymousResponseError.is(ex)) {
		return { ok: false, reason: dispatched == null ? 'no-connection' : 'outcome-unknown' };
	}

	const response = (ex as { response?: { status?: unknown; body?: unknown } } | undefined)?.response;
	const status = typeof response?.status === 'number' ? response.status : undefined;
	const message = getProviderResponseBodyMessage(response?.body) ?? '';
	let reason: FailureReason;
	switch (status) {
		case 400:
			if (/\b(?:privileges?|permissions?)\b/i.test(message)) {
				reason = 'forbidden';
			} else {
				reason = dispatched?.merge ? getMergeRefusal(message) : 'invalid-input';
			}
			break;
		case 401:
			reason = dispatched == null ? 'no-connection' : 'forbidden';
			break;
		case 403:
			reason = isRateLimitResponse({ status: status, message: message }) ? 'rate-limit' : 'forbidden';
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

function getMergeRefusal(message: string): FailureReason {
	return /\bconflicts?\b/i.test(message) ? 'conflict' : 'policy-blocked';
}
