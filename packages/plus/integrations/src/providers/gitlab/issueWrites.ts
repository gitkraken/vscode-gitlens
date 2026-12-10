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
import { deleteSelfManagedIssue, readSelfManagedDeleteCapability, workItemGidPrefix } from './issueDelete.js';
import { GitLabWriteError, gitLabWriteFailure, validateGitLabWriteFields } from './writeErrors.js';
import type {
	GitLabRestProject,
	GitLabWriteAccount,
	GitLabWriteProject,
	GitLabWriteTransport,
} from './writeTransport.js';
import { gitLabWriteUrlKey, isGitLabProjectRef, isGitLabUrl, restId } from './writeTransport.js';

const issueGidPrefix = 'gid://gitlab/Issue/';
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
const issuePermissionsQuery = `query IssueWritePermissions($path: ID!, $iid: String!, $id: WorkItemID!) {
	${issuePermissionsFields}
	workItem(id: $id) { id userPermissions { deleteWorkItem } }
}`;
const editPermissionsQuery = `query IssueEditPermissions($path: ID!, $iid: String!) { ${issuePermissionsFields} }`;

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
};
type IssueOptionsSuccess = Extract<GitLabIssueWriteOptionsResult, { ok: true }>;
type IssueTarget = Extract<GitLabIssueWriteResult, { ok: true }>;
type IssueEditCapabilities = Omit<IssueOptionsSuccess['capabilities'], 'delete'>;

function issueReceipt(
	raw: RestIssue,
	project: Project,
	selfManaged: boolean,
	iid?: string,
	expectedId?: string,
): GitLabIssueReceipt {
	const id = restId(raw?.id);
	const actualIid = restId(raw?.iid);
	if (
		id == null ||
		actualIid == null ||
		!(selfManaged ? typeof raw.web_url === 'string' : isGitLabUrl(raw.web_url)) ||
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

	if (selfManaged) {
		const issueUrl = gitLabWriteUrlKey(raw.web_url);
		const projectUrl = gitLabWriteUrlKey(project.url);
		if (
			projectUrl == null ||
			(issueUrl !== `${projectUrl}/-/issues/${actualIid}` &&
				issueUrl !== `${projectUrl}/-/work_items/${actualIid}`)
		) {
			throw new GitLabWriteError('conflict');
		}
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
		const { target, unavailable } = await this.readIssue(options);
		let capabilities: IssueOptionsSuccess['capabilities'];
		if (unavailable != null) {
			capabilities = { edit: unavailable, close: unavailable, reopen: unavailable, delete: unavailable };
		} else {
			const { changes, cloudDelete } = await this.readIssuePermissions(target);
			capabilities = {
				...changes,
				delete: cloudDelete ?? (await readSelfManagedDeleteCapability(this.transport, target.issue.id)),
			};
		}

		return { ...target, fields: capabilities.edit.allowed ? editFields : [], capabilities: capabilities };
	}

	async resolveTarget(options: GitLabIssueWriteTargetOptions): Promise<GitLabIssueWriteResult> {
		if (options.intent !== undefined && options.intent !== 'delete') {
			return gitLabWriteFailure('invalid-input');
		}

		if (this.transport.selfManaged) {
			const { target, unavailable } = await this.readIssue(options);
			if (options.intent !== 'delete') return target;

			const capability = unavailable ?? (await readSelfManagedDeleteCapability(this.transport, target.issue.id));
			return capability.allowed ? target : gitLabWriteFailure(capability.reason);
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
					issue: issueReceipt(
						(await response.json()) as RestIssue,
						target.project,
						this.transport.selfManaged,
					),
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

		const { target, unavailable } = await this.readIssue({ ...input, project: input.projectId });
		if (input.expectedProjectPath != null && target.project.fullPath !== input.expectedProjectPath) {
			return gitLabWriteFailure('conflict');
		}

		const capability = unavailable ?? (await this.readIssuePermissions(target)).changes[action];
		if (!capability.allowed) return gitLabWriteFailure(capability.reason);

		const { issue, project } = target;
		return this.mutate('PUT', project, issue.iid, fields, async response => {
			const updated = issueReceipt(
				(await response.json()) as RestIssue,
				project,
				this.transport.selfManaged,
				issue.iid,
				issue.id,
			);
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

		return this.transport.selfManaged
			? deleteSelfManagedIssue(this.transport, result)
			: this.mutate('DELETE', result.project, result.issue.iid, undefined, () => result);
	}

	private async readIssue(
		options: GitLabIssueWriteAddress,
	): Promise<{ target: IssueTarget; unavailable: GitLabIssueWriteCapability | undefined }> {
		const { project, iid, expectedIssueId } = options;
		if (!isGitLabDecimalId(iid) || (expectedIssueId !== undefined && !isGitLabDecimalId(expectedIssueId))) {
			throw new GitLabWriteError('invalid-input');
		}

		const { context, account, policyAllowsWrites } = await this.readProject(project);
		const raw = await this.transport.read<RestIssue>(`/api/v4/projects/${context.project.id}/issues/${iid}`);
		const issue = issueReceipt(raw, context.project, this.transport.selfManaged, iid, expectedIssueId);
		return {
			target: { ...context, ok: true, issue: issue },
			unavailable: this.getWriteRefusal(account, policyAllowsWrites),
		};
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

	private async readIssuePermissions(
		target: IssueTarget,
	): Promise<{ changes: IssueEditCapabilities; cloudDelete?: GitLabIssueWriteCapability }> {
		const { project, issue } = target;
		const variables = { path: project.fullPath, iid: issue.iid };
		const id = `${workItemGidPrefix}${issue.id}`;
		const data = this.transport.selfManaged
			? await this.readPermissions(editPermissionsQuery, variables, project)
			: await this.readPermissions(issuePermissionsQuery, { ...variables, id: id }, project);
		if (data.project?.issue?.id !== `${issueGidPrefix}${issue.id}`) {
			throw new GitLabWriteError('conflict');
		}

		const { updateIssue, reopenIssue } = data.project.issue.userPermissions ?? {};
		if (typeof updateIssue !== 'boolean' || typeof reopenIssue !== 'boolean') {
			throw new GitLabWriteError('unknown');
		}

		const edit = allowed(updateIssue);
		const changes = {
			edit: edit,
			close: transition(edit, issue.state, 'opened'),
			reopen: transition(allowed(updateIssue && reopenIssue), issue.state, 'closed'),
		};
		if (this.transport.selfManaged) return { changes: changes };
		if (data.workItem?.id !== id) throw new GitLabWriteError('conflict');

		const canDelete = data.workItem.userPermissions?.deleteWorkItem;
		if (typeof canDelete !== 'boolean') throw new GitLabWriteError('unknown');

		return { changes: changes, cloudDelete: allowed(canDelete) };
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
			{ intent: 'mutation' },
		);
	}
}
