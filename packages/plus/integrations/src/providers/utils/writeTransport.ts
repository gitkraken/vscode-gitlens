import { RequestRateLimitError } from '@gitlens/git/errors.js';
import type { ProviderRequestFunction, ProviderRequestResponse } from '../models.js';

export type WriteDispatch = 'none' | 'rejected' | 'uncertain' | 'applied';

export type PinnedWriteConnection = {
	isCurrent: () => Promise<boolean>;
	isRetired: () => boolean;
};

export type ProviderErrorLike = {
	statusCode?: number;
	response?: { status?: number; body?: unknown; headers?: Record<string, string> };
} | null;

export function getWriteErrorStatus(ex: unknown): number | undefined {
	const error = ex as ProviderErrorLike;
	return error?.response?.status ?? error?.statusCode;
}

export function getWriteStatusReason(
	ex: unknown,
): 'invalid-input' | 'not-found' | 'unsupported' | 'conflict' | 'rate-limit' | 'unknown' | undefined {
	if (RequestRateLimitError.is(ex)) return 'rate-limit';

	switch (getWriteErrorStatus(ex)) {
		case 400:
		case 413:
		case 414:
		case 415:
		case 422:
			return 'invalid-input';
		case 404:
			return 'not-found';
		case 405:
			return 'unsupported';
		case 409:
			return 'conflict';
		case 429:
			return 'rate-limit';
		default:
			return undefined;
	}
}

export async function isPinnedWriteConnectionCurrent(connection: PinnedWriteConnection): Promise<boolean> {
	return !connection.isRetired() && (await connection.isCurrent()) && !connection.isRetired();
}

export async function sendPinnedWriteRequest<T, E extends Error>(
	request: ProviderRequestFunction,
	connection: PinnedWriteConnection,
	options: {
		url: string;
		method: string;
		headers: Record<string, string>;
		body?: string;
		okStatuses: readonly number[];
		isEvidence?: (body: T) => boolean;
	},
	toError: (ex: unknown, dispatch: WriteDispatch, response?: ProviderRequestResponse<T>) => E,
	noConnection: (dispatch: WriteDispatch, response?: ProviderRequestResponse<T>) => E,
): Promise<ProviderRequestResponse<T>> {
	if (!(await isPinnedWriteConnectionCurrent(connection))) throw noConnection('none');
	// KEEP: re-check synchronously; the awaited check above resumes a microtask after its last isRetired()
	if (connection.isRetired()) throw noConnection('none');

	const mutation = options.method !== 'GET';
	let response: ProviderRequestResponse<T>;
	try {
		response = await request<T>(
			{
				url: options.url,
				method: options.method,
				redirect: 'error',
				credentials: 'omit',
				signal: AbortSignal.timeout(30_000),
				headers:
					options.body == null ? options.headers : { ...options.headers, 'Content-Type': 'application/json' },
				body: options.body,
			},
			mutation ? 'mutation' : undefined,
		);
	} catch (ex) {
		throw toError(ex, mutation ? 'rejected' : 'none');
	}
	if (!mutation) return response;

	if (!options.okStatuses.includes(response.status) || options.isEvidence?.(response.body) === false) {
		throw toError(undefined, 'uncertain');
	}

	let current: boolean;
	try {
		current = await isPinnedWriteConnectionCurrent(connection);
	} catch (ex) {
		throw toError(ex, 'applied', response);
	}
	if (!current) throw noConnection('applied', response);

	return response;
}
