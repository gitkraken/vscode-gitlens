import * as l10n from '@vscode/l10n';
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
	GitLabIssueWriteTargetOptions,
} from '../../models/gitlabIssueWrites.js';
import { isGitLabDecimalId } from '../../models/gitlabIssueWrites.js';
import { GitLabWriteError, gitLabWriteFailure, validateGitLabWriteFields } from './writeErrors.js';
import type {
	GitLabRestProject,
	GitLabWriteAccount,
	GitLabWriteProject,
	GitLabWriteTransport,
} from './writeTransport.js';
import { isGitLabProjectRef, restId } from './writeTransport.js';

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
const issuePermissionsFields = `
	project(fullPath: $path) {
		id
		issue(iid: $iid) { id userPermissions { updateIssue reopenIssue } }
	}
`;
const workItemPermissionFields = `
	${issuePermissionsFields}
	workItem(id: $id) { id userPermissions { deleteWorkItem } }
`;
const issuePermissionsQuery = `query IssueWritePermissions($path: ID!, $iid: String!, $id: WorkItemID!) {
	${workItemPermissionFields}
}`;
const selfManagedIssuePermissionsQuery = `query IssueWritePermissions($path: ID!, $iid: String!, $id: WorkItemID!) {
	${workItemPermissionFields}
	deletePayload: __type(name: "WorkItemDeletePayload") { name }
}`;
const editPermissionsQuery = `query IssueEditPermissions($path: ID!, $iid: String!) { ${issuePermissionsFields} }`;
const deleteIssueMutation = `mutation DeleteIssue($id: WorkItemID!) {
	workItemDelete(input: { id: $id }) { errors namespace { fullPath } }
}`;

type Project = GitLabWriteProject;
type RestProject = GitLabRestProject & { issues_access_level?: string; issues_enabled?: boolean };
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
type Account = GitLabWriteAccount;
type Permissions = {
	project?: {
		id?: string;
		userPermissions?: { createIssue?: boolean };
		issue?: { id?: string; userPermissions?: { updateIssue?: boolean; reopenIssue?: boolean } };
	};
	workItem?: { id?: string; userPermissions?: { deleteWorkItem?: boolean } };
	deletePayload?: { id?: never; name?: string } | null;
};
type IssueOptionsSuccess = Extract<GitLabIssueWriteOptionsResult, { ok: true }>;
type DeleteIssueReply = {
	data?: { workItemDelete?: { errors?: unknown; namespace?: { fullPath?: string } } };
	errors?: unknown[];
};

function issueReceipt(raw: RestIssue, project: Project, iid?: string, expectedId?: string): GitLabIssueReceipt {
	const id = restId(raw?.id);
	const actualIid = restId(raw?.iid);
	if (
		id == null ||
		actualIid == null ||
		typeof raw.web_url !== 'string' ||
		typeof raw.title !== 'string' ||
		(raw.description !== null && typeof raw.description !== 'string') ||
		(raw.state !== 'opened' && raw.state !== 'closed')
	) {
		throw new GitLabWriteError('unknown');
	}
	if (
		restId(raw.project_id) !== project.id ||
		(iid != null && iid !== actualIid) ||
		(expectedId != null && expectedId !== id)
	) {
		throw new GitLabWriteError('conflict');
	}
	if (typeof raw.issue_type !== 'string') throw new GitLabWriteError('unknown');
	if (raw.issue_type !== 'issue') throw new GitLabWriteError('unsupported');

	const issueUrl = URL.parse(raw.web_url)?.href.replace(/\/$/, '');
	const projectUrl = project.url.replace(/\/$/, '');
	if (issueUrl !== `${projectUrl}/-/issues/${actualIid}` && issueUrl !== `${projectUrl}/-/work_items/${actualIid}`) {
		throw new GitLabWriteError('conflict');
	}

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
	return validateGitLabWriteFields(
		action,
		title,
		description,
		l10n.t('GitLab quick actions are unavailable in issue descriptions.'),
	);
}

export class GitLabIssueWriter {
	constructor(private readonly transport: GitLabWriteTransport) {}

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
			if (typeof create !== 'boolean') throw new GitLabWriteError('unknown');

			capability = allowed(create);
		}

		return { ...context, ok: true, fields: capability.allowed ? createFields : [], createCapability: capability };
	}

	async getIssueOptions(options: GitLabIssueWriteAddress): Promise<IssueOptionsSuccess> {
		const { project, iid, expectedIssueId } = options;
		if (!isGitLabDecimalId(iid) || (expectedIssueId !== undefined && !isGitLabDecimalId(expectedIssueId))) {
			throw new GitLabWriteError('invalid-input');
		}

		const { context, account, policyAllowsWrites } = await this.readProject(project);
		const raw = await this.transport.read<RestIssue>(`/api/v4/projects/${context.project.id}/issues/${iid}`);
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
			return gitLabWriteFailure('invalid-input');
		}

		const { fields: _fields, capabilities, ...target } = await this.getIssueOptions(options);
		return options.intent === 'delete' && !capabilities.delete.allowed
			? gitLabWriteFailure(capabilities.delete.reason)
			: target;
	}

	async write(input: GitLabIssueWriteOptions): Promise<GitLabIssueWriteResult> {
		if (!isGitLabDecimalId(input.projectId) || !isGitLabDecimalId(input.expectedAccountId)) {
			return gitLabWriteFailure('invalid-input');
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
			if (input.expectedProjectPath != null && target.project.fullPath !== input.expectedProjectPath) {
				return gitLabWriteFailure('conflict');
			}
			if (!createCapability.allowed) return gitLabWriteFailure(createCapability.reason);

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
			return gitLabWriteFailure('invalid-input');
		}
		if (!isGitLabDecimalId(input.expectedIssueId)) return gitLabWriteFailure('invalid-input');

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
		if (input.expectedProjectPath != null && target.project.fullPath !== input.expectedProjectPath) {
			return gitLabWriteFailure('conflict');
		}
		const capability = capabilities[action];
		if (!capability.allowed) return gitLabWriteFailure(capability.reason);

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
			return gitLabWriteFailure('invalid-input');
		}

		const result = await this.resolveTarget({ ...input, project: input.projectId, intent: 'delete' });
		if (!result.ok) return result;
		if (input.expectedProjectPath != null && result.project.fullPath !== input.expectedProjectPath) {
			return gitLabWriteFailure('conflict');
		}

		if (this.transport.selfManaged) {
			return this.transport.mutate<GitLabIssueWriteResult>(
				'POST',
				'/api/graphql',
				{ query: deleteIssueMutation, variables: { id: `${workItemGidPrefix}${result.issue.id}` } },
				200,
				async response => {
					const reply = (await response.json()) as DeleteIssueReply;
					const payload = reply?.data?.workItemDelete;
					if (reply?.errors?.length || !Array.isArray(payload?.errors)) {
						return { ok: false, reason: 'unknown', applied: 'maybe' };
					}
					if (payload.errors.length) return { ok: false, reason: 'provider-policy' };
					if (payload.namespace?.fullPath !== result.project.fullPath) {
						return { ok: false, reason: 'unknown', applied: 'maybe' };
					}

					return result;
				},
			);
		}

		return this.mutate('DELETE', result.project, result.issue.iid, undefined, () => result);
	}

	private async readProject(
		project: string,
	): Promise<{ context: GitLabIssueWriteContext; account: Account; policyAllowsWrites: boolean }> {
		if (!isGitLabProjectRef(project)) throw new GitLabWriteError('invalid-input');

		const account = await this.transport.readAccount();
		const read = await this.transport.readProject<RestProject>(project);
		const { raw } = read;
		return {
			account: account,
			context: this.transport.context(account, read.project),
			policyAllowsWrites:
				!raw.archived &&
				!raw.marked_for_deletion_on &&
				raw.issues_enabled !== false &&
				raw.issues_access_level !== 'disabled',
		};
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
		const variables = { path: project.fullPath, iid: issue.iid };
		let data: Permissions;
		let deletePermission: GitLabIssueWriteCapability;
		try {
			data = await this.transport.readGraphQL<Permissions>(
				this.transport.selfManaged ? selfManagedIssuePermissionsQuery : issuePermissionsQuery,
				{ ...variables, id: id },
				{ project: project },
				this.transport.selfManaged ? ['workItem', 'deleteWorkItem', 'WorkItemID'] : undefined,
			);
			if (data.workItem?.id !== id) throw new GitLabWriteError('conflict');

			const canDelete = data.workItem.userPermissions?.deleteWorkItem;
			if (typeof canDelete !== 'boolean') throw new GitLabWriteError('unknown');

			deletePermission =
				this.transport.selfManaged && data.deletePayload?.name !== 'WorkItemDeletePayload'
					? { allowed: false, reason: 'unsupported' }
					: allowed(canDelete);
		} catch (ex) {
			if (!(ex instanceof GitLabWriteError) || ex.reason !== 'unsupported') throw ex;

			data = await this.readPermissions(editPermissionsQuery, variables, project);
			deletePermission = { allowed: false, reason: 'unsupported' };
		}
		if (data.project?.issue?.id !== `${issueGidPrefix}${issue.id}`) {
			throw new GitLabWriteError('conflict');
		}

		const { updateIssue, reopenIssue } = data.project.issue.userPermissions ?? {};
		if (typeof updateIssue !== 'boolean' || typeof reopenIssue !== 'boolean') {
			throw new GitLabWriteError('unknown');
		}

		const edit = allowed(updateIssue);
		return {
			edit: edit,
			close: transition(edit, issue.state, 'opened'),
			reopen: transition(allowed(updateIssue && reopenIssue), issue.state, 'closed'),
			delete: deletePermission,
		};
	}

	private readPermissions(query: string, variables: Record<string, string>, project: Project): Promise<Permissions> {
		return this.transport.readGraphQL<Permissions>(query, variables, { project: project });
	}

	private mutate(
		method: 'POST' | 'PUT' | 'DELETE',
		project: Project,
		iid: string | undefined,
		body: Record<string, unknown> | undefined,
		receipt: (response: Response) => GitLabIssueWriteResult | Promise<GitLabIssueWriteResult>,
	): Promise<GitLabIssueWriteResult> {
		return this.transport.mutate(
			method,
			`/api/v4/projects/${project.id}/issues${iid == null ? '' : `/${iid}`}`,
			body,
			method === 'POST' ? 201 : method === 'PUT' ? 200 : 204,
			receipt,
		);
	}
}
