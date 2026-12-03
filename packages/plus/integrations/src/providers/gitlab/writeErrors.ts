import * as l10n from '@vscode/l10n';
import { isRateLimitResponse, RequestRateLimitError } from '../../errors.js';
import type { GitLabIssueWriteFailure } from '../../models/gitlabIssueWrites.js';
import { getProviderResponseBodyMessage } from '../providerErrors.js';

const maxProviderMessages = 3;
const maxProviderMessageLength = 300;
const redacted = '[redacted]';

export function gitLabWriteFailure(
	reason: GitLabIssueWriteFailure['reason'],
	fieldErrors?: GitLabIssueWriteFailure['fieldErrors'],
): GitLabIssueWriteFailure {
	return { ok: false, reason: reason, mutationDispatched: false, ...(fieldErrors && { fieldErrors: fieldErrors }) };
}

export function validateGitLabWriteFields(
	action: 'create' | 'edit',
	title: string | undefined,
	description: string | undefined,
	quickActionsRefusal: string,
): GitLabIssueWriteFailure | undefined {
	if ((action === 'create' || title !== undefined) && (typeof title !== 'string' || !title.trim())) {
		return gitLabWriteFailure('invalid-input', { title: l10n.t('Title is required') });
	}
	if (
		(description !== undefined && typeof description !== 'string') ||
		(title === undefined && description === undefined)
	) {
		return gitLabWriteFailure('invalid-input');
	}
	// SEE: GitLab REST interprets slash commands in descriptions, including commands that modify other fields or merge.
	if (description != null && /^\/[\w+-]+(?=\s|$)/m.test(description.replaceAll('\r', ''))) {
		return gitLabWriteFailure('provider-policy', { description: quickActionsRefusal });
	}

	return undefined;
}

export class GitLabWriteError extends Error {
	constructor(readonly reason: GitLabIssueWriteFailure['reason']) {
		super(reason);
	}
}

export function toGitLabPreflightFailure(ex: unknown): GitLabIssueWriteFailure {
	if (ex instanceof GitLabWriteError) return gitLabWriteFailure(ex.reason);
	return gitLabWriteFailure(RequestRateLimitError.is(ex) ? 'rate-limit' : 'unknown');
}

export async function toGitLabHttpFailure(
	response: Response,
	dispatched: boolean,
	secrets: readonly string[],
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
		const fieldErrors = readFieldErrors(body?.message, secrets);
		if (Object.keys(fieldErrors).length !== 0) {
			failure.fieldErrors = fieldErrors;
		}

		let details: unknown[] = [];
		if (typeof body?.message === 'string') {
			details = [body.message];
		} else if (body?.message != null && typeof body.message === 'object') {
			const { base, error } = body.message as { base?: unknown; error?: unknown };
			details = [base, error].flat();
		}

		const messages: string[] = [];
		for (const detail of details) {
			const message = typeof detail === 'string' ? toSafeProviderText(detail, secrets) : undefined;
			if (message == null) continue;

			messages.push(message);
			if (messages.length === maxProviderMessages) break;
		}
		if (messages.length !== 0) {
			failure.messages = messages;
		}
	}

	return failure;
}

function readFieldErrors(value: unknown, secrets: readonly string[]): Record<string, string> {
	const fields: Record<string, string> = {};
	if (typeof value !== 'object' || value == null) return fields;

	for (const field of ['title', 'description'] as const) {
		const raw = (value as Record<string, unknown>)[field];
		const message = Array.isArray(raw) && raw.every(s => typeof s === 'string') ? raw.join(' ') : raw;
		const text = typeof message === 'string' ? toSafeProviderText(message, secrets) : undefined;
		if (text != null) {
			fields[field] = text;
		}
	}

	return fields;
}

function toSafeProviderText(value: string, secrets: readonly string[]): string | undefined {
	let text = value;
	for (const secret of secrets) {
		if (!secret) continue;

		text = text.replaceAll(secret, redacted).replaceAll(encodeURIComponent(secret), redacted);
	}

	text = text
		.replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+/gi, redacted)
		.replace(/\bgl[a-z]{2,8}-[\w.-]{10,}/g, redacted)
		.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
		.trim();
	if (!text || /<[a-z!/][^>]*>/i.test(text)) return undefined;

	return text.slice(0, maxProviderMessageLength).replace(/[\uD800-\uDBFF]$/, '');
}
