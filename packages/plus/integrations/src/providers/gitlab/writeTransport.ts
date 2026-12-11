import type { ProviderAuthenticationSession } from '../../authentication/models.js';
import { sessionExpiry } from '../../authentication/models.js';
import type {
	GitLabIssueWriteContext,
	GitLabIssueWriteFailure,
	GitLabIssueWriteScope,
} from '../../models/gitlabIssueWrites.js';
import { gitLabIssueWriteBaseUrl, isGitLabDecimalId } from '../../models/gitlabIssueWrites.js';
import type { ProviderApiConfig } from '../apiConfig.js';
import { GitLabWriteError, gitLabWriteFailure, toGitLabHttpFailure } from './writeErrors.js';

const projectPathPattern = /^[\w.-]+(?:\/[\w.-]+)+$/;
const projectGidPrefix = 'gid://gitlab/Project/';
const shaPattern = /^[\da-f]{40}(?:[\da-f]{24})?$/i;

export type GitLabWriteAccount = { id: string; canWrite: boolean };
export type GitLabWriteProject = GitLabIssueWriteContext['project'];
export type GitLabRestProject = {
	id: unknown;
	path_with_namespace: string;
	web_url: string;
	archived: boolean;
	marked_for_deletion_on?: string | null;
};

type WriteRequest = { method?: string; body?: string; headers?: Record<string, string> };
export type GitLabGraphQLError = {
	message: string;
	path?: readonly (string | number)[];
	extensions?: Record<string, unknown>;
};

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isGraphQLError(value: unknown): value is GitLabGraphQLError {
	return (
		isJsonObject(value) &&
		typeof value.message === 'string' &&
		(value.path === undefined ||
			(Array.isArray(value.path) &&
				value.path.every(segment => typeof segment === 'string' || typeof segment === 'number'))) &&
		(value.extensions === undefined || isJsonObject(value.extensions))
	);
}

export function readGitLabGraphQLEnvelope<T>(
	value: unknown,
): { data: T | null | undefined; errors: readonly GitLabGraphQLError[] } | undefined {
	if (!isJsonObject(value)) return undefined;

	const { data, errors } = value;
	if (data != null && !isJsonObject(data)) return undefined;
	if (errors !== undefined && (!Array.isArray(errors) || !errors.every(isGraphQLError))) return undefined;

	return { data: data as T | null | undefined, errors: errors ?? [] };
}

function unconfirmed(): GitLabIssueWriteFailure {
	return { ok: false, reason: 'unknown', applied: 'maybe' };
}

export function restId(value: unknown): string | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
}

export function isGitLabSha(value: unknown): value is string {
	return typeof value === 'string' && shaPattern.test(value);
}

export function isGitLabUrl(url: unknown): url is string {
	if (typeof url !== 'string') return false;

	const parsed = URL.parse(url);
	return parsed?.origin === gitLabIssueWriteBaseUrl && !parsed.username && !parsed.password;
}

export function gitLabWriteUrlKey(value: string): string | undefined {
	const url = URL.parse(value);
	if (
		(url?.protocol !== 'https:' && url?.protocol !== 'http:') ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		return undefined;
	}

	const path = url.pathname.replace(/\/$/, '').replace(/%[\da-f]{2}/gi, escaped => {
		const character = String.fromCharCode(Number.parseInt(escaped.slice(1), 16));
		return /[\w.~-]/.test(character) ? character : escaped;
	});
	return `${url.origin}${path}`;
}

function isProjectPath(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		projectPathPattern.test(value) &&
		value.split('/').every(segment => segment !== '.' && segment !== '..')
	);
}

export function isGitLabProjectRef(value: unknown): value is string {
	return isGitLabDecimalId(value) || isProjectPath(value);
}

export class GitLabWriteTransport {
	constructor(
		private readonly config: Pick<ProviderApiConfig, 'fetch' | 'fetchMutation'>,
		private readonly scope: GitLabIssueWriteScope,
		private readonly session: ProviderAuthenticationSession,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly isRetired: () => boolean,
	) {}

	get selfManaged(): boolean {
		return this.scope.providerId !== 'gitlab';
	}

	context(account: GitLabWriteAccount, project: GitLabWriteProject): GitLabIssueWriteContext {
		const { providerId, baseUrl, connectionId } = this.scope;
		const context = { connectionId: connectionId, accountId: account.id, project: project };
		return providerId === 'gitlab'
			? { ...context, providerId: providerId, baseUrl: gitLabIssueWriteBaseUrl }
			: { ...context, providerId: providerId, baseUrl: baseUrl };
	}

	async readAccount(): Promise<GitLabWriteAccount> {
		const personal = this.session.type === 'pat';
		const raw = await this.read<{
			resource_owner_id?: unknown;
			user_id?: unknown;
			scope?: unknown;
			scopes?: unknown;
		}>(personal ? '/api/v4/personal_access_tokens/self' : '/oauth/token/info');
		const id = restId(personal ? raw?.user_id : raw?.resource_owner_id);
		const scopes = personal ? raw?.scopes : raw?.scope;
		if (id == null || !Array.isArray(scopes) || !scopes.every(s => typeof s === 'string')) {
			throw new GitLabWriteError('unknown');
		}
		if (this.scope.expectedAccountId !== undefined && this.scope.expectedAccountId !== id) {
			throw new GitLabWriteError('no-connection');
		}

		return { id: id, canWrite: scopes.includes('api') };
	}

	async readProject<T extends GitLabRestProject>(project: string): Promise<{ project: GitLabWriteProject; raw: T }> {
		if (!isGitLabProjectRef(project)) throw new GitLabWriteError('invalid-input');

		const raw = await this.read<T>(`/api/v4/projects/${encodeURIComponent(project)}`);
		const id = restId(raw?.id);
		if (
			id == null ||
			!isProjectPath(raw.path_with_namespace) ||
			!(this.selfManaged
				? isGitLabProjectUrl(raw.web_url, this.scope.baseUrl, raw.path_with_namespace)
				: isGitLabUrl(raw.web_url)) ||
			typeof raw.archived !== 'boolean'
		) {
			throw new GitLabWriteError('unknown');
		}
		if (
			isGitLabDecimalId(project)
				? id !== project
				: raw.path_with_namespace.toLowerCase() !== project.toLowerCase()
		) {
			throw new GitLabWriteError('conflict');
		}

		return { project: { id: id, fullPath: raw.path_with_namespace, url: raw.web_url }, raw: raw };
	}

	async readGraphQL<T extends Record<string, { id?: string } | null | undefined>>(
		query: string,
		variables: Record<string, string>,
		projects: Readonly<Partial<Record<keyof T, GitLabWriteProject>>>,
		fallback?: { query: string; typeName: string; fieldName: string },
	): Promise<T> {
		const reply = readGitLabGraphQLEnvelope<T>(
			await this.read<unknown>('/api/graphql', {
				method: 'POST',
				body: JSON.stringify({ query: query, variables: variables }),
			}),
		);
		const errors = reply?.errors;
		const extension = errors?.[0]?.extensions;
		if (
			fallback != null &&
			reply?.data == null &&
			errors?.length === 1 &&
			extension?.code === 'undefinedField' &&
			extension.typeName === fallback.typeName &&
			extension.fieldName === fallback.fieldName
		) {
			return this.readGraphQL<T>(fallback.query, variables, projects);
		}

		if (reply?.data == null || reply.errors.length) throw new GitLabWriteError('unknown');

		for (const [alias, project] of Object.entries(projects) as [keyof T, GitLabWriteProject][]) {
			if (reply.data[alias]?.id !== `${projectGidPrefix}${project.id}`) throw new GitLabWriteError('conflict');
		}

		return reply.data;
	}

	async readBranchTip(project: GitLabWriteProject, branch: string): Promise<string | undefined> {
		let raw;
		try {
			raw = await this.read<{ name?: unknown; commit?: { id?: unknown } | null }>(
				`/api/v4/projects/${project.id}/repository/branches/${encodeURIComponent(branch)}`,
			);
		} catch (ex) {
			if (ex instanceof GitLabWriteError && ex.reason === 'not-found') return undefined;

			throw ex;
		}

		const sha = raw?.commit?.id;
		if (raw?.name !== branch || !isGitLabSha(sha)) throw new GitLabWriteError('unknown');

		return sha;
	}

	async read<T>(path: string, init?: WriteRequest): Promise<T> {
		if (!this.canUseSession()) throw new GitLabWriteError('no-connection');

		const response = await this.request(path, init);
		if (!response.ok) {
			const failure = await toGitLabHttpFailure(response, false, [this.session.accessToken]);
			throw new GitLabWriteError(failure.reason);
		}

		return (await response.json()) as T;
	}

	async mutate<T>(
		method: 'POST' | 'PUT' | 'DELETE',
		path: string,
		body: Record<string, unknown> | undefined,
		status: number,
		receipt: (response: Response) => T | Promise<T>,
		options?: {
			intent?: 'mutation';
			refusal?: (response: Response) => T | undefined | Promise<T | undefined>;
			headers?: Record<string, string>;
		},
	): Promise<T | GitLabIssueWriteFailure> {
		if (!(await this.isCurrent()) || !this.canUseSession()) return gitLabWriteFailure('no-connection');

		try {
			const response = await this.request(
				path,
				{
					method: method,
					body: body == null ? undefined : JSON.stringify(body),
					headers: options?.headers,
				},
				options?.intent,
			);
			if (!response.ok) {
				return (
					(await options?.refusal?.(response)) ??
					(await toGitLabHttpFailure(response, true, [this.session.accessToken]))
				);
			}
			if (response.status === status) return await receipt(response);
		} catch {
			return unconfirmed();
		}

		return unconfirmed();
	}

	private canUseSession(): boolean {
		return !this.isRetired() && sessionExpiry(this.session.expiresAt) > Date.now();
	}

	private request(path: string, init?: WriteRequest, intent?: 'mutation'): Promise<Response> {
		const request: RequestInit & { cache: 'no-store' } = {
			...init,
			headers: {
				...init?.headers,
				Authorization: `Bearer ${this.session.accessToken}`,
				...(init?.body != null && { 'Content-Type': 'application/json' }),
			},
			redirect: 'error',
			credentials: 'omit',
			cache: 'no-store',
		};
		const url = `${this.scope.baseUrl}${path}`;
		return intent != null && this.config.fetchMutation != null
			? this.config.fetchMutation(url, request, intent)
			: this.config.fetch(url, request);
	}
}

function isGitLabProjectUrl(value: unknown, baseUrl: string, fullPath: string): value is string {
	if (typeof value !== 'string') return false;

	const expected = gitLabWriteUrlKey(`${baseUrl}/${fullPath}`);
	return expected != null && gitLabWriteUrlKey(value) === expected;
}
