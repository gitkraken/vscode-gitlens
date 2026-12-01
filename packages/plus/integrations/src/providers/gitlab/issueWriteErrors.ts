import { isRateLimitResponse, RequestRateLimitError } from '../../errors.js';
import type { GitLabIssueWriteFailure } from '../../models/gitlabIssueWrites.js';
import { getProviderResponseBodyMessage } from '../providerErrors.js';

export function gitLabIssueWriteFailure(
	reason: GitLabIssueWriteFailure['reason'],
	fieldErrors?: GitLabIssueWriteFailure['fieldErrors'],
): GitLabIssueWriteFailure {
	return { ok: false, reason: reason, mutationDispatched: false, ...(fieldErrors && { fieldErrors: fieldErrors }) };
}

export class GitLabIssueWriteError extends Error {
	constructor(readonly reason: GitLabIssueWriteFailure['reason']) {
		super(reason);
	}
}

export function toGitLabIssuePreflightFailure(ex: unknown): GitLabIssueWriteFailure {
	if (ex instanceof GitLabIssueWriteError) return gitLabIssueWriteFailure(ex.reason);
	return gitLabIssueWriteFailure(RequestRateLimitError.is(ex) ? 'rate-limit' : 'unknown');
}

export async function toGitLabIssueHttpFailure(
	response: Response,
	dispatched: boolean,
): Promise<GitLabIssueWriteFailure> {
	const body = (await response.json().catch(() => undefined)) as
		| { message?: unknown; error?: unknown; needs_captcha_response?: boolean }
		| undefined;
	const message = getProviderResponseBodyMessage(body);
	const status = response.status;
	let reason: GitLabIssueWriteFailure['reason'] = 'unknown';

	if (status === 409 && body?.needs_captcha_response === true) {
		reason = 'provider-policy';
	} else if (status === 401 || status === 403) {
		const challenge = response.headers.get('www-authenticate');
		if (body?.error === 'insufficient_scope' || /\binsufficient_scope\b/i.test(challenge ?? '')) {
			reason = 'insufficient-scope';
		} else if (status === 403 && isRateLimitResponse({ status: status, message: message })) {
			reason = 'rate-limit';
		} else {
			reason = status === 401 ? 'no-connection' : 'forbidden';
		}
	} else if (status === 400 || status === 413 || status === 422) {
		reason = 'invalid-input';
	} else if (status === 404 || status === 410) {
		reason = 'not-found';
	} else if (status === 409 || status === 412) {
		reason = 'conflict';
	} else if (status === 429) {
		reason = 'rate-limit';
	}

	const failure: GitLabIssueWriteFailure = { ok: false, reason: reason };
	if (!dispatched) {
		failure.mutationDispatched = false;
	} else if (reason === 'unknown') {
		failure.applied = 'maybe';
	}

	if (reason === 'invalid-input') {
		const fieldErrors = readFieldErrors(body?.message);
		if (Object.keys(fieldErrors).length !== 0) {
			failure.fieldErrors = fieldErrors;
		}
		if (typeof body?.message === 'string') {
			failure.messages = [body.message];
		} else if (body?.message != null && typeof body.message === 'object') {
			const details = body.message as { base?: unknown; error?: unknown };
			const messages = [details.base, details.error]
				.flat()
				.filter((value): value is string => typeof value === 'string');
			if (messages.length !== 0) {
				failure.messages = messages;
			}
		}
	}

	return failure;
}

function readFieldErrors(value: unknown): Record<string, string> {
	const fields: Record<string, string> = {};
	if (typeof value !== 'object' || value == null) return fields;

	for (const field of ['title', 'description'] as const) {
		const message = (value as Record<string, unknown>)[field];
		if (typeof message === 'string') {
			fields[field] = message;
		} else if (Array.isArray(message) && message.every(s => typeof s === 'string')) {
			fields[field] = message.join(' ');
		}
	}

	return fields;
}
