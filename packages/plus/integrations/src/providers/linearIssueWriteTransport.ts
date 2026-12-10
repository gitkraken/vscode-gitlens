import type { ProviderAuthenticationSession } from '../authentication/models.js';
import type { IssueTrackerWriteFailure } from '../models/issueTrackerWrites.js';
import type { ProviderRequestFunction, ProviderRequestResponse } from './models.js';
import { getProviderGraphQLErrors, isLinearRateLimitedBody } from './providerErrors.js';

const linearGraphQLUrl = 'https://api.linear.app/graphql';

type FailureReason = IssueTrackerWriteFailure['reason'];

export class LinearIssueWriteError extends Error {
	readonly failure: IssueTrackerWriteFailure;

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

export function toLinearIssueWriteFailure(ex: unknown): IssueTrackerWriteFailure {
	return ex instanceof LinearIssueWriteError ? ex.failure : new LinearIssueWriteError('unknown').failure;
}

type GraphQLBody<T> = { data?: T | null; errors?: unknown };

export type LinearIssueWriteConnection = {
	session: ProviderAuthenticationSession;
	isCurrent: () => Promise<boolean>;
	isRetired: () => boolean;
};

export class LinearIssueWriteTransport {
	private readonly authorization: string;

	constructor(
		private readonly request: ProviderRequestFunction,
		private readonly connection: LinearIssueWriteConnection,
	) {
		const { accessToken, type } = connection.session;
		this.authorization =
			type === 'oauth' && !/^Bearer\s/i.test(accessToken) ? `Bearer ${accessToken}` : accessToken;
	}

	async verify(): Promise<void> {
		if (
			this.connection.isRetired() ||
			!(await this.connection.isCurrent().catch(() => false)) ||
			this.connection.isRetired()
		) {
			throw new LinearIssueWriteError('no-connection');
		}
	}

	async query<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
		await this.verify();
		return this.send<T>(query, variables, false);
	}

	async mutate<T>(query: string, variables: Record<string, unknown>): Promise<T> {
		await this.verify();
		const data = await this.send<T>(query, variables, true);
		try {
			await this.verify();
		} catch {
			throw new LinearIssueWriteError('no-connection', 'uncertain');
		}

		return data;
	}

	private async send<T>(
		query: string,
		variables: Record<string, unknown> | undefined,
		mutation: boolean,
	): Promise<T> {
		if (this.connection.isRetired()) throw new LinearIssueWriteError('no-connection');

		let response: ProviderRequestResponse<GraphQLBody<T>>;
		try {
			response = await this.request<GraphQLBody<T>>(
				{
					url: linearGraphQLUrl,
					method: 'POST',
					redirect: 'error',
					credentials: 'omit',
					headers: { Authorization: this.authorization, 'Content-Type': 'application/json' },
					body: JSON.stringify({ query: query, variables: variables }),
				},
				mutation ? 'mutation' : undefined,
			);
		} catch (ex) {
			throw responseFailure(
				mutation,
				ex as {
					statusCode?: number;
					response?: { status?: number; body?: unknown; headers?: Record<string, string> };
				},
			);
		}

		const body = response.body;
		if ((body?.errors != null && (!Array.isArray(body.errors) || body.errors.length !== 0)) || body?.data == null) {
			throw responseFailure(mutation, { response: response });
		}

		return body.data;
	}
}

function responseFailure(
	mutation: boolean,
	ex: {
		statusCode?: number;
		response?: { status?: number; body?: unknown; headers?: Record<string, string> };
	} | null,
): LinearIssueWriteError {
	const status = ex?.response?.status ?? ex?.statusCode;
	const body = ex?.response?.body;
	const errors = getProviderGraphQLErrors(body);
	const hasData = (body as GraphQLBody<unknown> | null | undefined)?.data != null;
	const reason = errorReason(status, errors, body, ex?.response?.headers?.['www-authenticate']);
	if (!mutation) return new LinearIssueWriteError(reason);
	if (
		reason === 'unknown' ||
		(status != null && status >= 500) ||
		hasData ||
		errors.some(error => Array.isArray(error.path) && error.path.length > 1)
	) {
		return new LinearIssueWriteError(reason, 'uncertain');
	}

	return new LinearIssueWriteError(reason, 'rejected');
}

const insufficientScope =
	/\binsufficient[_ -]scope\b|\b(?:missing|required) (?:oauth )?scope\b|\bscope does not match\b|\bdoes not have (?:the )?required scope\b/i;

function errorReason(
	status: number | undefined,
	errors: ReturnType<typeof getProviderGraphQLErrors>,
	body: unknown,
	authenticate: string | undefined,
): FailureReason {
	if (status === 429 || isLinearRateLimitedBody(body)) return 'rate-limit';
	if (authenticate && insufficientScope.test(authenticate)) return 'insufficient-scope';
	if (errors.length !== 0) {
		const reasons = new Set(errors.map(providerErrorReason));
		return reasons.size === 1 ? (reasons.values().next().value ?? 'unknown') : 'unknown';
	}
	if (status === 401) return 'no-connection';
	if (status === 403) return 'forbidden';
	if (status === 409) return 'conflict';

	return 'unknown';
}

function providerErrorReason(error: ReturnType<typeof getProviderGraphQLErrors>[number]): FailureReason {
	const message = typeof error.message === 'string' ? error.message : '';
	const code = error.extensions?.code;
	const type = error.extensions?.type;
	if (code === 'INSUFFICIENT_SCOPE' || insufficientScope.test(message)) return 'insufficient-scope';
	if (code === 'UNAUTHENTICATED' || type === 'authentication error') return 'no-connection';
	if (code === 'FORBIDDEN' || type === 'forbidden' || type === 'feature not accessible') return 'forbidden';
	if (code === 'NOT_FOUND' || /^Entity not found: (?:Issue|Team)$/.test(message)) return 'not-found';
	if (code === 'INPUT_ERROR' || code === 'INVALID_INPUT' || type === 'invalid input') return 'invalid-input';
	if (code === 'CONFLICT' || type === 'lock timeout') return 'conflict';

	return 'unknown';
}
