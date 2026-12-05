import { RequestRateLimitError } from '@gitlens/git/errors.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { TrelloCardWriteFailure } from '../models/trelloCardWrites.js';
import type { ProviderRequestFunction, ProviderRequestResponse } from './models.js';
import { getProviderResponseBodyMessage } from './providerErrors.js';
import { getTrelloAuthHeaders, trelloBaseUrl } from './trelloApi.js';

type FailureReason = TrelloCardWriteFailure['reason'];

export class TrelloCardWriteError extends Error {
	readonly failure: TrelloCardWriteFailure;

	static is(ex: unknown): ex is TrelloCardWriteError {
		return ex instanceof TrelloCardWriteError;
	}

	constructor(reason: FailureReason, dispatch: 'none' | 'rejected' | 'uncertain' = 'none') {
		super(reason);
		this.failure = {
			ok: false,
			reason: reason,
			...(dispatch === 'none' && { mutationDispatched: false }),
			...(dispatch === 'uncertain' && { applied: 'maybe' }),
		};
	}
}

export function toTrelloCardWriteFailure(ex: unknown): TrelloCardWriteFailure {
	if (TrelloCardWriteError.is(ex)) return ex.failure;

	return new TrelloCardWriteError(isCancellationError(ex) ? 'no-connection' : getFailureReason(ex)).failure;
}

export type TrelloCardWriteConnection = {
	appKey: string;
	accessToken: string;
	isCurrent: () => Promise<boolean>;
	isRetired: () => boolean;
};

export class TrelloCardWriteTransport {
	private readonly headers: Record<string, string>;

	constructor(
		private readonly request: ProviderRequestFunction,
		private readonly connection: TrelloCardWriteConnection,
	) {
		this.headers = getTrelloAuthHeaders(connection.appKey, connection.accessToken);
	}

	async verify(): Promise<void> {
		if (this.connection.isRetired() || !(await this.connection.isCurrent()) || this.connection.isRetired()) {
			throw new TrelloCardWriteError('no-connection');
		}
	}

	async read<T>(path: string): Promise<T> {
		return (await this.send<T>('GET', path)).body;
	}

	async mutate<T>(
		method: 'POST' | 'PUT' | 'DELETE',
		path: string,
		data?: Record<string, string | boolean | undefined>,
	): Promise<T> {
		const response = await this.send<T>(method, path, data == null ? undefined : JSON.stringify(data));
		if (response.status !== 200 && (method !== 'DELETE' || response.status !== 204)) {
			throw new TrelloCardWriteError('unknown', 'uncertain');
		}

		try {
			await this.verify();
		} catch (ex) {
			throw new TrelloCardWriteError(toTrelloCardWriteFailure(ex).reason, 'uncertain');
		}

		return response.body;
	}

	private async send<T>(
		method: 'GET' | 'POST' | 'PUT' | 'DELETE',
		path: string,
		body?: string,
	): Promise<ProviderRequestResponse<T>> {
		await this.verify();
		if (this.connection.isRetired()) throw new TrelloCardWriteError('no-connection');

		const mutation = method !== 'GET';
		try {
			return await this.request<T>({
				url: `${trelloBaseUrl}/1/${path}`,
				method: method,
				redirect: 'error',
				credentials: 'omit',
				signal: AbortSignal.timeout(30_000),
				headers: body == null ? this.headers : { ...this.headers, 'Content-Type': 'application/json' },
				body: body,
			});
		} catch (ex) {
			const reason = getFailureReason(ex);
			throw new TrelloCardWriteError(
				reason,
				mutation ? (reason === 'unknown' ? 'uncertain' : 'rejected') : 'none',
			);
		}
	}
}

function getFailureReason(ex: unknown): FailureReason {
	if (RequestRateLimitError.is(ex)) return 'rate-limit';

	const error = ex as {
		statusCode?: number;
		response?: { status?: number; body?: unknown; headers?: Record<string, string> };
	} | null;
	const status = error?.response?.status ?? error?.statusCode;
	if (status === 401 || status === 403) {
		const reason = getProviderResponseBodyMessage(error?.response?.body) ?? '';
		const challenge = error?.response?.headers?.['www-authenticate'] ?? '';
		if (/\binsufficient[_ -]scope\b/i.test(challenge)) return 'insufficient-scope';
		if (status === 403 || /\bunauthorized (?:board |card |list )?permission requested\b/i.test(reason)) {
			return 'forbidden';
		}

		return 'no-connection';
	}
	if (status === 404) return 'not-found';
	if (status === 400 || status === 413 || status === 414 || status === 415 || status === 422) return 'invalid-input';
	if (status === 405) return 'unsupported';
	if (status === 409) return 'conflict';
	if (status === 429) return 'rate-limit';

	return 'unknown';
}
