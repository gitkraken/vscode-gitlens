import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { TrelloCardWriteFailure } from '../models/trelloCardWrites.js';
import type { ProviderRequestFunction, ProviderRequestResponse } from './models.js';
import { getProviderResponseBodyMessage } from './providerErrors.js';
import { getTrelloAuthHeaders, trelloBaseUrl } from './trelloApi.js';
import type { PinnedWriteConnection, ProviderErrorLike, WriteDispatch } from './utils/writeTransport.js';
import {
	getWriteErrorStatus,
	getWriteStatusReason,
	isPinnedWriteConnectionCurrent,
	sendPinnedWriteRequest,
} from './utils/writeTransport.js';

type FailureReason = TrelloCardWriteFailure['reason'];

export class TrelloCardWriteError extends Error {
	readonly failure: TrelloCardWriteFailure;

	static is(ex: unknown): ex is TrelloCardWriteError {
		return ex instanceof TrelloCardWriteError;
	}

	constructor(reason: FailureReason, dispatch: Exclude<WriteDispatch, 'applied'> = 'none') {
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

export type TrelloCardWriteConnection = PinnedWriteConnection & {
	appKey: string;
	accessToken: string;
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
		if (!(await isPinnedWriteConnectionCurrent(this.connection))) throw new TrelloCardWriteError('no-connection');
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
		return response.body;
	}

	private send<T>(
		method: 'GET' | 'POST' | 'PUT' | 'DELETE',
		path: string,
		body?: string,
	): Promise<ProviderRequestResponse<T>> {
		return sendPinnedWriteRequest<T, TrelloCardWriteError>(
			this.request,
			this.connection,
			{
				url: `${trelloBaseUrl}/1/${path}`,
				method: method,
				headers: this.headers,
				body: body,
				okStatuses: method === 'DELETE' ? [200, 204] : [200],
			},
			toDispatchError,
			dispatch => new TrelloCardWriteError('no-connection', dispatch === 'applied' ? 'uncertain' : dispatch),
		);
	}
}

function toDispatchError(ex: unknown, dispatch: WriteDispatch): TrelloCardWriteError {
	if (dispatch === 'applied') return new TrelloCardWriteError(toTrelloCardWriteFailure(ex).reason, 'uncertain');

	const reason = ex == null ? 'unknown' : getFailureReason(ex);
	return new TrelloCardWriteError(reason, dispatch === 'rejected' && reason === 'unknown' ? 'uncertain' : dispatch);
}

function getFailureReason(ex: unknown): FailureReason {
	const status = getWriteErrorStatus(ex);
	if (status === 401 || status === 403) {
		const error = ex as ProviderErrorLike;
		const reason = getProviderResponseBodyMessage(error?.response?.body) ?? '';
		const challenge = error?.response?.headers?.['www-authenticate'] ?? '';
		if (/\binsufficient[_ -]scope\b/i.test(challenge)) return 'insufficient-scope';
		if (status === 403 || /\bunauthorized (?:board |card |list )?permission requested\b/i.test(reason)) {
			return 'forbidden';
		}

		return 'no-connection';
	}

	return getWriteStatusReason(ex) ?? 'unknown';
}
