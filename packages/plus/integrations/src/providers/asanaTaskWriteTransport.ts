import { Asana } from '@gitkraken/provider-apis';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { AsanaTaskWriteFailure } from '../models/asanaTaskWrites.js';
import type { ProviderRequestFunction, ProviderRequestOptions, ProviderRequestResponse } from './models.js';
import { getProviderGraphQLErrors, getProviderResponseBodyMessage } from './providerErrors.js';
import type { PinnedWriteConnection, ProviderErrorLike, WriteDispatch } from './utils/writeTransport.js';
import {
	getWriteErrorStatus,
	getWriteStatusReason,
	isPinnedWriteConnectionCurrent,
	sendPinnedWriteRequest,
} from './utils/writeTransport.js';

const asanaApiUrl = 'https://app.asana.com/api/1.0';

type FailureReason = AsanaTaskWriteFailure['reason'];

export class AsanaTaskWriteError extends Error {
	readonly failure: AsanaTaskWriteFailure;

	static is(ex: unknown): ex is AsanaTaskWriteError {
		return ex instanceof AsanaTaskWriteError;
	}

	constructor(
		reason: FailureReason,
		dispatch: WriteDispatch = 'none',
		details?: { messages?: readonly string[]; taskId?: string },
	) {
		super(reason);
		this.failure = {
			ok: false,
			reason: reason,
			...(dispatch === 'none' && { mutationDispatched: false }),
			...(dispatch === 'uncertain' && { applied: 'maybe' }),
			...(dispatch === 'applied' && { applied: 'yes' }),
			...(details?.messages?.length && { messages: details.messages }),
			...(dispatch === 'applied' && details?.taskId != null && { taskId: details.taskId }),
		};
	}
}

export function toAsanaTaskWriteFailure(ex: unknown): AsanaTaskWriteFailure {
	if (AsanaTaskWriteError.is(ex)) return ex.failure;

	return new AsanaTaskWriteError(isCancellationError(ex) ? 'no-connection' : getFailureReason(ex)).failure;
}

export type AsanaTaskWriteConnection = PinnedWriteConnection & {
	accessToken: string;
	scopes: readonly string[];
};

type Envelope<T> = { data: T; next_page?: { offset?: string } | null };

export class AsanaTaskWriteTransport {
	private readonly headers: Record<string, string>;
	private _sdk: Asana | undefined;

	constructor(
		private readonly request: ProviderRequestFunction,
		private readonly connection: AsanaTaskWriteConnection,
	) {
		this.headers = { Accept: 'application/json', Authorization: `Bearer ${connection.accessToken}` };
	}

	get scopes(): readonly string[] {
		return this.connection.scopes;
	}

	get sdk(): Asana {
		return (this._sdk ??= new Asana({
			request: <T>(options: ProviderRequestOptions) => this.send<T>(options),
			token: this.connection.accessToken,
		}));
	}

	async verify(): Promise<void> {
		if (!(await isPinnedWriteConnectionCurrent(this.connection))) throw new AsanaTaskWriteError('no-connection');
	}

	async read<T>(path: string, params?: Record<string, string>): Promise<Envelope<T>> {
		const response = await this.send<Envelope<T>>({ url: toUrl(path, params), method: 'GET' });
		if (response.body == null || typeof response.body !== 'object') throw new AsanaTaskWriteError('unknown');

		return response.body;
	}

	async mutate<T>(
		method: 'POST' | 'PUT' | 'DELETE',
		path: string,
		data?: Record<string, unknown>,
		params?: Record<string, string>,
	): Promise<T | undefined> {
		const response = await this.send<Envelope<T>>({
			url: toUrl(path, params),
			method: method,
			...(data != null && { body: JSON.stringify({ data: data }) }),
		});
		return response.body?.data;
	}

	private async send<T>(options: ProviderRequestOptions): Promise<ProviderRequestResponse<T>> {
		if (!options.url.startsWith(`${asanaApiUrl}/`)) throw new AsanaTaskWriteError('invalid-input');

		return sendPinnedWriteRequest<T, AsanaTaskWriteError>(
			this.request,
			this.connection,
			{
				url: options.url,
				method: (options.method ?? 'GET').toUpperCase(),
				headers: this.headers,
				body: options.body,
				okStatuses: [200, 201],
				isEvidence: isEnvelope,
			},
			toDispatchError,
			(dispatch, response) =>
				new AsanaTaskWriteError('no-connection', dispatch, { taskId: getResponseTaskId(response) }),
		);
	}
}

function isEnvelope(body: unknown): boolean {
	const data: unknown = (body as { data?: unknown } | null | undefined)?.data;
	return data != null && typeof data === 'object' && !Array.isArray(data);
}

function getResponseTaskId(response: ProviderRequestResponse<unknown> | undefined): string | undefined {
	const gid = (response?.body as Envelope<{ gid?: unknown }> | null | undefined)?.data?.gid;
	return typeof gid === 'string' && /^\d{1,64}$/.test(gid) ? gid : undefined;
}

function toDispatchError(
	ex: unknown,
	dispatch: WriteDispatch,
	response?: ProviderRequestResponse<unknown>,
): AsanaTaskWriteError {
	if (dispatch === 'applied') {
		return new AsanaTaskWriteError(toAsanaTaskWriteFailure(ex).reason, dispatch, {
			taskId: getResponseTaskId(response),
		});
	}

	const reason = ex == null ? 'unknown' : getFailureReason(ex);
	return new AsanaTaskWriteError(
		reason,
		dispatch === 'rejected' && reason === 'unknown' ? 'uncertain' : dispatch,
		reason === 'invalid-input' ? { messages: getProviderMessages(ex) } : undefined,
	);
}

function toUrl(path: string, params?: Record<string, string>): string {
	const url = new URL(`${asanaApiUrl}/${path}`);
	for (const [key, value] of Object.entries(params ?? {})) {
		url.searchParams.set(key, value);
	}

	return url.toString();
}

function getProviderMessages(ex: unknown): string[] {
	const body = (ex as ProviderErrorLike)?.response?.body;
	return getProviderGraphQLErrors(body)
		.map(error => error.message)
		.filter((message): message is string => typeof message === 'string' && message.length !== 0);
}

function getFailureReason(ex: unknown): FailureReason {
	const reason = getWriteStatusReason(ex);
	if (reason != null) return reason;

	switch (getWriteErrorStatus(ex)) {
		case 401:
			return 'no-connection';
		case 402:
			return 'payment-required';
		case 403: {
			const error = ex as ProviderErrorLike;
			const challenge = error?.response?.headers?.['www-authenticate'] ?? '';
			const message = getProviderResponseBodyMessage(error?.response?.body) ?? '';
			return /\binsufficient[_ -]scope\b/i.test(challenge) ||
				/\b(?:missing|requires?|required|insufficient)\b[^.]*\bscopes?\b|\bscopes?\b[^.]*\b(?:missing|required|must be present)\b/i.test(
					message,
				)
				? 'insufficient-scope'
				: 'forbidden';
		}
		case 451:
			return 'legal-block';
		default:
			return 'unknown';
	}
}
