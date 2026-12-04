import type { ProviderAuthenticationSession } from '../../authentication/models.js';
import { sessionExpiry } from '../../authentication/models.js';
import { GitSelfManagedHostIntegrationId } from '../../constants.js';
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

function unconfirmed(): GitLabIssueWriteFailure {
	return { ok: false, reason: 'unknown', applied: 'maybe' };
}

export function restId(value: unknown): string | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
}

export function isGitLabUrl(url: unknown): url is string {
	if (typeof url !== 'string') return false;

	const parsed = URL.parse(url);
	return parsed?.origin === gitLabIssueWriteBaseUrl && !parsed.username && !parsed.password;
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

export class GitLabWriteTransport<S extends GitLabIssueWriteScope = GitLabIssueWriteScope> {
	constructor(
		private readonly config: Pick<ProviderApiConfig, 'fetch'>,
		private readonly scope: S,
		private readonly session: ProviderAuthenticationSession,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly isRetired: () => boolean,
	) {}

	get selfManaged(): boolean {
		return this.scope.providerId === GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted;
	}

	context(
		account: GitLabWriteAccount,
		project: GitLabWriteProject,
	): Pick<S, 'providerId' | 'connectionId' | 'baseUrl'> & Pick<GitLabIssueWriteContext, 'accountId' | 'project'> {
		const { providerId, connectionId, baseUrl } = this.scope;
		return {
			providerId: providerId,
			connectionId: connectionId,
			baseUrl: baseUrl,
			accountId: account.id,
			project: project,
		};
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
			!isGitLabProjectUrl(raw.web_url, this.scope.baseUrl, raw.path_with_namespace) ||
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
		optionalFields?: readonly string[],
	): Promise<T> {
		const reply = await this.read<{
			data?: T;
			errors?: { extensions?: { code?: string; fieldName?: string; typeName?: string } }[];
		}>('/api/graphql', {
			method: 'POST',
			body: JSON.stringify({ query: query, variables: variables }),
		});
		if (
			optionalFields != null &&
			Array.isArray(reply?.errors) &&
			reply.errors.length &&
			reply.errors.every(
				error =>
					(error?.extensions?.code === 'undefinedField' &&
						optionalFields.includes(error.extensions.fieldName ?? '')) ||
					(error?.extensions?.code === 'variableRequiresValidType' &&
						optionalFields.includes(error.extensions.typeName ?? '')),
			)
		) {
			throw new GitLabWriteError('unsupported');
		}
		if (reply?.data == null || reply.errors?.length) throw new GitLabWriteError('unknown');

		for (const [alias, project] of Object.entries(projects) as [keyof T, GitLabWriteProject][]) {
			if (reply.data[alias]?.id !== `${projectGidPrefix}${project.id}`) throw new GitLabWriteError('conflict');
		}

		return reply.data;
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
		refusal?: (response: Response) => T | undefined | Promise<T | undefined>,
		headers?: Record<string, string>,
	): Promise<T | GitLabIssueWriteFailure> {
		if (!(await this.isCurrent()) || !this.canUseSession()) return gitLabWriteFailure('no-connection');

		try {
			const response = await this.request(path, {
				method: method,
				body: body == null ? undefined : JSON.stringify(body),
				headers: headers,
			});
			if (!response.ok) {
				return (
					(await refusal?.(response)) ??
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

	private request(path: string, init?: WriteRequest): Promise<Response> {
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
		return this.config.fetch(`${this.scope.baseUrl}${path}`, request);
	}
}

function isGitLabProjectUrl(value: unknown, baseUrl: string, fullPath: string): value is string {
	if (typeof value !== 'string') return false;

	const url = URL.parse(value);
	return url != null && url.href.replace(/\/$/, '') === `${baseUrl}/${fullPath}`;
}
