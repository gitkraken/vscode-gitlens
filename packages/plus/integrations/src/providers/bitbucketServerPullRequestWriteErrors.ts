import { getAuthenticatedUser, getResponseHeader, isRateLimitResponse, RequestRateLimitError } from '../errors.js';
import type {
	BitbucketServerPullRequestVeto,
	BitbucketServerPullRequestWriteFailure,
} from '../models/bitbucketServerPullRequestWrites.js';
import {
	AnonymousResponseError,
	getProviderResponseBodyMessage,
	UnexpectedHtmlResponseError,
} from './providerErrors.js';

type FailureReason = BitbucketServerPullRequestWriteFailure['reason'];
type Action = 'create' | 'edit' | 'decline' | 'reopen' | 'merge' | 'delete';

export type BitbucketServerErrorDetail = {
	status: number | undefined;
	exceptionName: string | undefined;
	message: string;
	vetoes: BitbucketServerPullRequestVeto[];
	existingPullRequest: unknown;
	authenticated: boolean;
	retryAfter: boolean;
};

export class BitbucketServerPullRequestWriteError extends Error {
	constructor(readonly reason: FailureReason) {
		super(reason);
	}
}

export function toBitbucketServerPullRequestWriteFailure(
	ex: unknown,
	dispatched?: Action,
): BitbucketServerPullRequestWriteFailure {
	if (ex instanceof BitbucketServerPullRequestWriteError) return { ok: false, reason: ex.reason };
	if (RequestRateLimitError.is(ex)) return { ok: false, reason: 'rate-limit' };
	if (UnexpectedHtmlResponseError.is(ex) || AnonymousResponseError.is(ex)) {
		return { ok: false, reason: dispatched == null ? 'no-connection' : 'outcome-unknown' };
	}

	return { ok: false, reason: getFailureReason(getBitbucketServerErrorDetail(ex), dispatched) };
}

function getFailureReason(detail: BitbucketServerErrorDetail, dispatched: Action | undefined): FailureReason {
	const { status, message } = detail;
	switch (status) {
		case 400:
		case 413:
		case 422:
			return 'invalid-input';
		case 401:
			return detail.authenticated ? 'forbidden' : 'no-connection';
		case 403:
			return detail.retryAfter || isRateLimitResponse({ status: status, message: message })
				? 'rate-limit'
				: 'forbidden';
		case 404:
		case 410:
			return 'not-found';
		case 409:
			return getConflictReason(detail);
		case 429:
			return 'rate-limit';
		default:
			return dispatched == null ? 'unknown' : 'outcome-unknown';
	}
}

function getConflictReason(detail: BitbucketServerErrorDetail): FailureReason {
	const name = detail.exceptionName ?? '';
	if (name.endsWith('OutOfDateException')) return 'stale-version';
	if (name.endsWith('MergeVetoedException') || detail.vetoes.length) return 'policy-blocked';
	if (/(?:EmptyPullRequest|PullRequestSameRef|InvalidPullRequestReviewers?|InvalidPullRequestTarget)/.test(name)) {
		return 'invalid-input';
	}

	return 'conflict';
}

export function getBitbucketServerErrorDetail(ex: unknown): BitbucketServerErrorDetail {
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

	const first = getFirstError(response?.body);
	return {
		status: status,
		exceptionName: typeof first?.exceptionName === 'string' ? first.exceptionName : undefined,
		message:
			(typeof first?.message === 'string' ? first.message : getProviderResponseBodyMessage(response?.body)) ?? '',
		vetoes: toVetoes(first?.vetoes),
		existingPullRequest: first?.existingPullRequest,
		authenticated: isAuthenticatedUser(getAuthenticatedUser(response?.headers)),
		retryAfter: getResponseHeader(response?.headers, 'retry-after') != null,
	};
}

export function toVetoes(value: unknown): BitbucketServerPullRequestVeto[] {
	if (!Array.isArray(value)) return [];

	return value.flatMap((veto: { summaryMessage?: unknown; detailedMessage?: unknown } | null) => {
		if (veto == null || typeof veto.summaryMessage !== 'string') return [];

		return [
			{
				summary: veto.summaryMessage,
				...(typeof veto.detailedMessage === 'string' &&
					veto.detailedMessage.length > 0 && { detail: veto.detailedMessage }),
			},
		];
	});
}

function getFirstError(
	body: unknown,
): { message?: unknown; exceptionName?: unknown; vetoes?: unknown; existingPullRequest?: unknown } | undefined {
	if (body == null || typeof body !== 'object') return undefined;

	const errors = (body as { errors?: unknown }).errors;
	const first: unknown = Array.isArray(errors) ? errors[0] : body;
	return first != null && typeof first === 'object' ? first : undefined;
}

function isAuthenticatedUser(user: string | undefined): boolean {
	return user != null && user !== 'anonymous';
}
