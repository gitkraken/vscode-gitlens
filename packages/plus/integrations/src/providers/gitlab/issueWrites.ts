import * as l10n from '@vscode/l10n';
import type { ProviderAuthenticationSession } from '../../authentication/models.js';
import { sessionExpiry } from '../../authentication/models.js';
import type {
	GitLabIssueCreateOptions,
	GitLabIssueCreateOptionsResult,
	GitLabIssueDeleteOptions,
	GitLabIssueReceipt,
	GitLabIssueWriteAddress,
	GitLabIssueWriteCapability,
	GitLabIssueWriteContext,
	GitLabIssueWriteFailure,
	GitLabIssueWriteField,
	GitLabIssueWriteOptions,
	GitLabIssueWriteOptionsResult,
	GitLabIssueWriteResult,
	GitLabIssueWriteScope,
	GitLabIssueWriteTargetOptions,
} from '../../models/gitlabIssueWrites.js';
import { gitLabIssueWriteBaseUrl, isGitLabDecimalId } from '../../models/gitlabIssueWrites.js';
import type { ProviderApiConfig } from '../apiConfig.js';
import { GitLabIssueWriteError, gitLabIssueWriteFailure, toGitLabIssueHttpFailure } from './issueWriteErrors.js';

const projectPathPattern = /^[\w.-]+(?:\/[\w.-]+)+$/;
const projectGidPrefix = 'gid://gitlab/Project/';
const issueGidPrefix = 'gid://gitlab/Issue/';
const workItemGidPrefix = 'gid://gitlab/WorkItem/';
const createFields = [
	{ id: 'title', required: true },
	{ id: 'description', required: false },
] as const satisfies readonly GitLabIssueWriteField[];
const editFields = [
	{ id: 'title', required: false },
	{ id: 'description', required: false },
] as const satisfies readonly GitLabIssueWriteField[];

const createPermissionsQuery = `query IssueCreatePermissions($path: ID!) {
	project(fullPath: $path) { id userPermissions { createIssue } }
}`;
const issuePermissionsQuery = `query IssueWritePermissions($path: ID!, $iid: String!, $id: WorkItemID!) {
	project(fullPath: $path) {
		id
		issue(iid: $iid) { id userPermissions { updateIssue reopenIssue } }
	}
	workItem(id: $id) { id userPermissions { deleteWorkItem } }
}`;

type Project = GitLabIssueWriteContext['project'];
type RestProject = {
	id: unknown;
	path_with_namespace: string;
	web_url: string;
	archived: boolean;
	issues_access_level?: string;
	issues_enabled?: boolean;
	marked_for_deletion_on?: string | null;
};
type RestIssue = {
	id: unknown;
	project_id: unknown;
	iid: unknown;
	web_url: string;
	title: string;
	description: string | null;
	state: GitLabIssueReceipt['state'];
	issue_type: string;
};
type Account = { id: string; canWrite: boolean };
type Permissions = {
	project?: {
		id?: string;
		userPermissions?: { createIssue?: boolean };
		issue?: { id?: string; userPermissions?: { updateIssue?: boolean; reopenIssue?: boolean } };
	};
	workItem?: { id?: string; userPermissions?: { deleteWorkItem?: boolean } };
};
type IssueOptionsSuccess = Extract<GitLabIssueWriteOptionsResult, { ok: true }>;

function restId(value: unknown): string | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
}

function isProjectPath(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		projectPathPattern.test(value) &&
		value.split('/').every(segment => segment !== '.' && segment !== '..')
	);
}

function isGitLabUrl(url: unknown): url is string {
	if (typeof url !== 'string') return false;

	const parsed = URL.parse(url);
	return parsed?.origin === gitLabIssueWriteBaseUrl && !parsed.username && !parsed.password;
}

function issueReceipt(raw: RestIssue, project: Project, iid?: string, expectedId?: string): GitLabIssueReceipt {
	const id = restId(raw?.id);
	const actualIid = restId(raw?.iid);
	if (
		id == null ||
		actualIid == null ||
		!isGitLabUrl(raw.web_url) ||
		typeof raw.title !== 'string' ||
		(raw.description !== null && typeof raw.description !== 'string') ||
		(raw.state !== 'opened' && raw.state !== 'closed')
	) {
		throw new GitLabIssueWriteError('unknown');
	}
	if (
		restId(raw.project_id) !== project.id ||
		(iid != null && iid !== actualIid) ||
		(expectedId != null && expectedId !== id)
	) {
		throw new GitLabIssueWriteError('conflict');
	}
	if (typeof raw.issue_type !== 'string') throw new GitLabIssueWriteError('unknown');
	if (raw.issue_type !== 'issue') throw new GitLabIssueWriteError('unsupported');

	return {
		id: id,
		iid: actualIid,
		url: raw.web_url,
		title: raw.title,
		description: raw.description ?? '',
		state: raw.state,
	};
}

function allowed(value: boolean): GitLabIssueWriteCapability {
	return value ? { allowed: true } : { allowed: false, reason: 'forbidden' };
}

function transition(
	permission: GitLabIssueWriteCapability,
	currentState: GitLabIssueReceipt['state'],
	requiredState: GitLabIssueReceipt['state'],
): GitLabIssueWriteCapability {
	return permission.allowed && currentState !== requiredState
		? { allowed: false, reason: 'transition-unavailable' }
		: permission;
}

function validateFields(
	action: 'create' | 'edit',
	title: string | undefined,
	description: string | undefined,
): GitLabIssueWriteFailure | undefined {
	if ((action === 'create' || title !== undefined) && (typeof title !== 'string' || !title.trim())) {
		return gitLabIssueWriteFailure('invalid-input', { title: l10n.t('Title is required') });
	}
	if (
		(description !== undefined && typeof description !== 'string') ||
		(title === undefined && description === undefined)
	) {
		return gitLabIssueWriteFailure('invalid-input');
	}
	// SEE: GitLab REST interprets slash commands in issue descriptions, including commands that modify other fields.
	if (description != null && /^\/[\w+-]+(?=\s|$)/m.test(description.replaceAll('\r', ''))) {
		return gitLabIssueWriteFailure('provider-policy', {
			description: l10n.t('GitLab quick actions are unavailable in issue descriptions.'),
		});
	}

	return undefined;
}

export class GitLabIssueWriter {
	constructor(
		private readonly config: Pick<ProviderApiConfig, 'fetch'>,
		private readonly scope: GitLabIssueWriteScope,
		private readonly session: ProviderAuthenticationSession,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly isRetired: () => boolean,
	) {}

	async getCreateOptions(
		options: GitLabIssueCreateOptions,
	): Promise<Extract<GitLabIssueCreateOptionsResult, { ok: true }>> {
		const { context, account, policyAllowsWrites } = await this.readProject(options.project);
		const unavailable = this.getWriteRefusal(account, policyAllowsWrites);
		let capability: GitLabIssueWriteCapability;
		if (unavailable != null) {
			capability = unavailable;
		} else {
			const data = await this.readPermissions(
				createPermissionsQuery,
				{ path: context.project.fullPath },
				context.project,
			);
			const create = data.project?.userPermissions?.createIssue;
			if (typeof create !== 'boolean') throw new GitLabIssueWriteError('unknown');

			capability = allowed(create);
		}

		return { ...context, ok: true, fields: capability.allowed ? createFields : [], createCapability: capability };
	}

	async getIssueOptions(options: GitLabIssueWriteAddress): Promise<IssueOptionsSuccess> {
		const { project, iid, expectedIssueId } = options;
		if (!isGitLabDecimalId(iid) || (expectedIssueId !== undefined && !isGitLabDecimalId(expectedIssueId))) {
			throw new GitLabIssueWriteError('invalid-input');
		}

		const { context, account, policyAllowsWrites } = await this.readProject(project);
		const raw = await this.read<RestIssue>(`/api/v4/projects/${context.project.id}/issues/${iid}`);
		const issue = issueReceipt(raw, context.project, iid, expectedIssueId);
		const capabilities = await this.getIssueCapabilities(
			context.project,
			issue,
			this.getWriteRefusal(account, policyAllowsWrites),
		);
		return {
			...context,
			ok: true,
			issue: issue,
			fields: capabilities.edit.allowed ? editFields : [],
			capabilities: capabilities,
		};
	}

	async resolveTarget(options: GitLabIssueWriteTargetOptions): Promise<GitLabIssueWriteResult> {
		if (options.intent !== undefined && options.intent !== 'delete') {
			return gitLabIssueWriteFailure('invalid-input');
		}

		const { fields: _fields, capabilities, ...target } = await this.getIssueOptions(options);
		return options.intent === 'delete' && !capabilities.delete.allowed
			? gitLabIssueWriteFailure(capabilities.delete.reason)
			: target;
	}

	async write(input: GitLabIssueWriteOptions): Promise<GitLabIssueWriteResult> {
		if (!isGitLabDecimalId(input.projectId) || !isGitLabDecimalId(input.expectedAccountId)) {
			return gitLabIssueWriteFailure('invalid-input');
		}

		if (input.action === 'create') {
			const { title, description } = input;
			const invalid = validateFields('create', title, description);
			if (invalid != null) return invalid;

			const {
				fields: _fields,
				createCapability,
				...target
			} = await this.getCreateOptions({ ...input, project: input.projectId });
			if (!createCapability.allowed) return gitLabIssueWriteFailure(createCapability.reason);

			return this.mutate(
				'POST',
				target.project,
				undefined,
				{ title: title, description: description },
				async response => ({
					...target,
					issue: issueReceipt((await response.json()) as RestIssue, target.project),
				}),
			);
		}

		const action = input.action;
		if (action !== 'edit' && action !== 'close' && action !== 'reopen') {
			return gitLabIssueWriteFailure('invalid-input');
		}
		if (!isGitLabDecimalId(input.expectedIssueId)) return gitLabIssueWriteFailure('invalid-input');

		let fields: Record<string, unknown>;
		if (action === 'edit') {
			const { title, description } = input;
			const invalid = validateFields(action, title, description);
			if (invalid != null) return invalid;

			fields = { title: title, description: description };
		} else {
			fields = { state_event: action };
		}

		const {
			fields: _fields,
			capabilities,
			...target
		} = await this.getIssueOptions({ ...input, project: input.projectId });
		const capability = capabilities[action];
		if (!capability.allowed) return gitLabIssueWriteFailure(capability.reason);

		const { issue, project } = target;
		return this.mutate('PUT', project, issue.iid, fields, async response => {
			const updated = issueReceipt((await response.json()) as RestIssue, project, issue.iid, issue.id);
			if (
				(action === 'close' && updated.state !== 'closed') ||
				(action === 'reopen' && updated.state !== 'opened')
			) {
				return { ok: false, reason: 'unknown', applied: 'maybe' };
			}

			return { ...target, issue: updated };
		});
	}

	async delete(input: GitLabIssueDeleteOptions): Promise<GitLabIssueWriteResult> {
		if (
			!isGitLabDecimalId(input.projectId) ||
			!isGitLabDecimalId(input.expectedAccountId) ||
			!isGitLabDecimalId(input.expectedIssueId)
		) {
			return gitLabIssueWriteFailure('invalid-input');
		}

		const result = await this.resolveTarget({ ...input, project: input.projectId, intent: 'delete' });
		if (!result.ok) return result;

		return this.mutate('DELETE', result.project, result.issue.iid, undefined, () => result);
	}

	private async readProject(
		project: string,
	): Promise<{ context: GitLabIssueWriteContext; account: Account; policyAllowsWrites: boolean }> {
		if (!isGitLabDecimalId(project) && !isProjectPath(project)) throw new GitLabIssueWriteError('invalid-input');

		const account = await this.readAccount();
		const raw = await this.read<RestProject>(`/api/v4/projects/${encodeURIComponent(project)}`);
		const id = restId(raw?.id);
		if (
			id == null ||
			!isProjectPath(raw.path_with_namespace) ||
			!isGitLabUrl(raw.web_url) ||
			typeof raw.archived !== 'boolean'
		) {
			throw new GitLabIssueWriteError('unknown');
		}
		if (
			isGitLabDecimalId(project)
				? id !== project
				: raw.path_with_namespace.toLowerCase() !== project.toLowerCase()
		) {
			throw new GitLabIssueWriteError('conflict');
		}

		const { providerId, connectionId, baseUrl } = this.scope;
		return {
			account: account,
			context: {
				providerId: providerId,
				connectionId: connectionId,
				baseUrl: baseUrl,
				accountId: account.id,
				project: { id: id, fullPath: raw.path_with_namespace, url: raw.web_url },
			},
			policyAllowsWrites:
				!raw.archived &&
				!raw.marked_for_deletion_on &&
				raw.issues_enabled !== false &&
				raw.issues_access_level !== 'disabled',
		};
	}

	private async readAccount(): Promise<Account> {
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
			throw new GitLabIssueWriteError('unknown');
		}
		if (this.scope.expectedAccountId !== undefined && this.scope.expectedAccountId !== id) {
			throw new GitLabIssueWriteError('no-connection');
		}

		return { id: id, canWrite: scopes.includes('api') };
	}

	private getWriteRefusal(
		account: Account,
		policyAllowsWrites: boolean,
	): Extract<GitLabIssueWriteCapability, { allowed: false }> | undefined {
		if (!account.canWrite) return { allowed: false, reason: 'insufficient-scope' };
		if (!policyAllowsWrites) return { allowed: false, reason: 'provider-policy' };

		return undefined;
	}

	private async getIssueCapabilities(
		project: Project,
		issue: GitLabIssueReceipt,
		unavailable: GitLabIssueWriteCapability | undefined,
	): Promise<IssueOptionsSuccess['capabilities']> {
		if (unavailable != null) {
			return { edit: unavailable, close: unavailable, reopen: unavailable, delete: unavailable };
		}

		const id = `${workItemGidPrefix}${issue.id}`;
		const data = await this.readPermissions(
			issuePermissionsQuery,
			{ path: project.fullPath, iid: issue.iid, id: id },
			project,
		);
		if (data.project?.issue?.id !== `${issueGidPrefix}${issue.id}` || data.workItem?.id !== id) {
			throw new GitLabIssueWriteError('conflict');
		}

		const { updateIssue, reopenIssue } = data.project.issue.userPermissions ?? {};
		const canDelete = data.workItem.userPermissions?.deleteWorkItem;
		if (typeof updateIssue !== 'boolean' || typeof reopenIssue !== 'boolean' || typeof canDelete !== 'boolean') {
			throw new GitLabIssueWriteError('unknown');
		}

		const edit = allowed(updateIssue);
		return {
			edit: edit,
			close: transition(edit, issue.state, 'opened'),
			reopen: transition(allowed(updateIssue && reopenIssue), issue.state, 'closed'),
			delete: allowed(canDelete),
		};
	}

	private async readPermissions(
		query: string,
		variables: Record<string, string>,
		project: Project,
	): Promise<Permissions> {
		const reply = await this.read<{ data?: Permissions; errors?: readonly unknown[] }>('/api/graphql', {
			method: 'POST',
			body: JSON.stringify({ query: query, variables: variables }),
		});
		if (reply?.data == null || reply.errors?.length) throw new GitLabIssueWriteError('unknown');
		if (reply.data.project?.id !== `${projectGidPrefix}${project.id}`) throw new GitLabIssueWriteError('conflict');

		return reply.data;
	}

	private async read<T>(path: string, init?: RequestInit): Promise<T> {
		if (!this.canUseSession()) throw new GitLabIssueWriteError('no-connection');

		const response = await this.request(path, init);
		if (!response.ok) {
			const failure = await toGitLabIssueHttpFailure(response, false);
			throw new GitLabIssueWriteError(failure.reason);
		}

		return (await response.json()) as T;
	}

	private async mutate(
		method: 'POST' | 'PUT' | 'DELETE',
		project: Project,
		iid: string | undefined,
		body: Record<string, unknown> | undefined,
		receipt: (response: Response) => GitLabIssueWriteResult | Promise<GitLabIssueWriteResult>,
	): Promise<GitLabIssueWriteResult> {
		if (!(await this.isCurrent()) || !this.canUseSession()) return gitLabIssueWriteFailure('no-connection');

		const path = `/api/v4/projects/${project.id}/issues${iid == null ? '' : `/${iid}`}`;
		const status = method === 'POST' ? 201 : method === 'PUT' ? 200 : 204;
		try {
			const response = await this.request(path, {
				method: method,
				body: body == null ? undefined : JSON.stringify(body),
			});
			if (!response.ok) return await toGitLabIssueHttpFailure(response, true);
			if (response.status === status) return await receipt(response);
		} catch {
			return { ok: false, reason: 'unknown', applied: 'maybe' };
		}

		return { ok: false, reason: 'unknown', applied: 'maybe' };
	}

	private canUseSession(): boolean {
		return !this.isRetired() && sessionExpiry(this.session.expiresAt) > Date.now();
	}

	private request(path: string, init?: RequestInit): Promise<Response> {
		const request: RequestInit & { cache: 'no-store' } = {
			...init,
			headers: {
				Authorization: `Bearer ${this.session.accessToken}`,
				...(init?.body != null && { 'Content-Type': 'application/json' }),
			},
			redirect: 'error',
			credentials: 'omit',
			cache: 'no-store',
		};
		return this.config.fetch(`${gitLabIssueWriteBaseUrl}${path}`, request);
	}
}
