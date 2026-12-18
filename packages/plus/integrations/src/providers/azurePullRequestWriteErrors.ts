import type { AzurePullRequestWriteFailure } from '../models/azurePullRequestWrites.js';
import {
	AnonymousResponseError,
	getProviderResponseBodyMessage,
	UnexpectedHtmlResponseError,
} from './providerErrors.js';

export class AzurePullRequestWriteError extends Error {
	static is(ex: unknown): ex is AzurePullRequestWriteError {
		return ex instanceof AzurePullRequestWriteError;
	}

	constructor(
		readonly reason: AzurePullRequestWriteFailure['reason'],
		readonly messages?: AzurePullRequestWriteFailure['messages'],
		readonly policy?: AzurePullRequestWriteFailure['policy'],
	) {
		super(reason);
	}
}

export function toAzurePullRequestWriteFailure(
	ex: unknown,
	dispatched?: { complete: boolean },
	sensitiveValues?: readonly string[],
): AzurePullRequestWriteFailure {
	if (AzurePullRequestWriteError.is(ex)) {
		return {
			ok: false,
			reason: ex.reason,
			...(ex.messages && { messages: ex.messages }),
			...(ex.policy && { policy: ex.policy }),
		};
	}

	const response = (
		ex as { response?: { status?: number; body?: unknown; headers?: Record<string, string> } } | undefined
	)?.response;
	const status = response?.status;
	const ambiguous = dispatched == null ? 'unknown' : 'outcome-unknown';
	if (UnexpectedHtmlResponseError.is(ex) || AnonymousResponseError.is(ex)) {
		return { ok: false, reason: dispatched == null ? 'no-connection' : ambiguous };
	}

	const body = response?.body;
	const type = (body as { typeKey?: unknown } | undefined)?.typeKey;
	const message = getProviderResponseBodyMessage(body) ?? '';
	const messages = sensitiveValues == null ? undefined : getValidationMessages(body, sensitiveValues);
	const details = messages?.length ? { messages: messages } : {};
	if (status === 401 || status === 403) {
		const challenge =
			Object.entries(response?.headers ?? {}).find(([name]) => name.toLowerCase() === 'www-authenticate')?.[1] ??
			'';
		if (
			/\binsufficient[_ -]scope\b|scope does not match|does not have (?:the )?required scope/i.test(
				`${challenge} ${message}`,
			)
		) {
			return { ok: false, reason: 'insufficient-scope' };
		}
	}
	if (status === 400 || status === 403 || status === 409 || status === 422) {
		if (
			dispatched?.complete &&
			(/(?:branch policies|policy requirements|required reviewers?|required approvals?) (?:have not been|are not|are still not) (?:met|satisfied|approved)|TF402455\b/i.test(
				message,
			) ||
				/needs to be approved by all required reviewers|needs a minimum number of approvals|requires an explicit override to bypass policies/i.test(
					message,
				) ||
				(typeof type === 'string' && /^(?:Git)?PullRequest.*Policy.*Exception$/.test(type)))
		) {
			return toAzurePullRequestPolicyFailure(body, sensitiveValues);
		}

		if (dispatched?.complete && /\bsource branch (?:has changed|was updated)\b/i.test(message)) {
			return { ok: false, reason: 'source-changed' };
		}

		if (
			type === 'GitPullRequestExistsException' ||
			type === 'GitPullRequestNotEditableException' ||
			/\bTF401179\b/.test(message)
		) {
			return { ok: false, reason: 'conflict' };
		}
	}

	let reason: AzurePullRequestWriteFailure['reason'];
	switch (status) {
		case 400:
		case 413:
		case 422:
			reason = 'invalid-input';
			break;
		case 401:
			reason = dispatched == null ? 'no-connection' : 'forbidden';
			break;
		case 403:
			reason = 'forbidden';
			break;
		case 404:
			reason = 'not-found';
			break;
		case 409:
		case 412:
			reason = 'conflict';
			break;
		case 429:
			reason = 'rate-limit';
			break;
		default:
			reason = ambiguous;
	}

	return { ok: false, reason: reason, ...(reason === 'invalid-input' && details) };
}

export function toAzurePullRequestPolicyFailure(
	body: unknown,
	sensitiveValues?: readonly string[],
): AzurePullRequestWriteFailure {
	const message = getProviderResponseBodyMessage(body) ?? '';
	const messages = sensitiveValues == null ? undefined : getValidationMessages(body, sensitiveValues);
	return {
		ok: false,
		reason: 'policy-blocked',
		...(messages?.length && { messages: messages }),
		...(/required reviewers? (?:have not been|are not|are still not) (?:met|satisfied|approved)|needs to be approved by all required reviewers/i.test(
			message,
		) && {
			policy: 'required-reviewers' as const,
		}),
	};
}

function getValidationMessages(body: unknown, sensitiveValues: readonly string[]): string[] | undefined {
	if (body == null || typeof body !== 'object') return undefined;

	const { message } = body as { message?: unknown };
	if (typeof message !== 'string' || !message.trim() || message.length > 2000 || /<[a-z][^>]*>/i.test(message)) {
		return undefined;
	}

	let sanitized = message;
	for (const value of sensitiveValues.filter(Boolean).sort((a, b) => b.length - a.length)) {
		for (const variant of [value, encodeURIComponent(value)]) {
			sanitized = sanitized.replaceAll(variant, '[redacted]');
		}
	}
	return [
		sanitized
			.replace(/\b(?:Bearer|Basic)\s+[a-z0-9._~+/=-]+/gi, '[redacted]')
			.replace(/\b[^\s@'"<>]+@[^\s@'"<>]+\b/g, '[redacted]')
			.replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, '[redacted]')
			.replace(/\b(identity|user|account)\s+(['"])[\s\S]*?\2/gi, '$1 [redacted]')
			.trim()
			.slice(0, 500),
	];
}
