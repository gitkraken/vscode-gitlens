import type {
	AsanaTaskAssignee,
	AsanaTaskCreateOptions,
	AsanaTaskCreateOptionsResult,
	AsanaTaskDeleteOptions,
	AsanaTaskDeleteResult,
	AsanaTaskMembership,
	AsanaTaskMutationTarget,
	AsanaTaskReceipt,
	AsanaTaskWriteAccount,
	AsanaTaskWriteCapability,
	AsanaTaskWriteOptions,
	AsanaTaskWriteOptionsResult,
	AsanaTaskWriteProject,
	AsanaTaskWriteResult,
	AsanaTaskWriteScope,
	AsanaTaskWriteSection,
	AsanaTaskWriteTargetOptions,
	AsanaTaskWriteWorkspace,
} from '../models/asanaTaskWrites.js';
import { AsanaTaskWriteError, toAsanaTaskWriteFailure } from './asanaTaskWriteTransport.js';
import type { AsanaTaskWriteTransport } from './asanaTaskWriteTransport.js';

const taskFields = [
	'name',
	'notes',
	'permalink_url',
	'completed',
	'modified_at',
	'workspace.name',
	'memberships.project.name',
	'memberships.section.name',
	'effective_memberships.project.name',
	'assignee.name',
	'assignee.photo.image_60x60',
].join(',');
const projectFields = 'name,archived,permalink_url,workspace';
const maxPages = 20;

type Compact = { gid: string; name: string };
type ApiTask = {
	gid: string;
	name: string;
	notes: string;
	permalink_url: string;
	completed: boolean;
	modified_at: string;
	workspace: Compact;
	memberships: { project?: Compact | null; section?: Compact | null }[];
	effective_memberships?: { project?: Compact | null }[];
	assignee?: ApiUser | null;
};
type ApiUser = { gid: string; name?: string | null; photo?: { image_60x60?: string | null } | null };
type ApiProject = Compact & { archived: boolean; permalink_url: string; workspace: { gid: string } };
type Context = Awaited<ReturnType<AsanaTaskWriter['getContext']>>;
type ResolvedTarget = Extract<AsanaTaskWriteOptionsResult, { ok: true }>;
type MutationTarget = ResolvedTarget & { project: AsanaTaskWriteProject; membership: AsanaTaskMembership };
type TaskReference = { taskId: string; workspaceId?: string; projectId?: string };

function isGid(value: unknown): value is string {
	return typeof value === 'string' && /^\d{1,64}$/.test(value);
}

function isGidSet(value: unknown): value is readonly string[] {
	return (
		Array.isArray(value) &&
		value.length !== 0 &&
		// KEEP: spreading turns holes into undefined; every() on a sparse array skips them
		[...value].every(isGid) &&
		new Set(value).size === value.length
	);
}

function hasText(task: AsanaTaskReceipt, name: string | undefined, notes: string | undefined): boolean {
	return (name === undefined || task.name === name) && (notes === undefined || task.notes === notes);
}

function isCompact(value: Compact | null | undefined): value is Compact {
	return isGid(value?.gid) && typeof value.name === 'string';
}

export function isAsanaTaskWriteScope(scope: AsanaTaskWriteScope, mutation: boolean): boolean {
	return (
		typeof scope.connectionId === 'string' &&
		scope.connectionId.trim() !== '' &&
		((!mutation && scope.expectedAccountId === undefined) || isGid(scope.expectedAccountId))
	);
}

export function parseAsanaTaskReference(value: unknown): TaskReference | undefined {
	if (isGid(value)) return { taskId: value };
	if (typeof value !== 'string') return undefined;

	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (
		url.protocol !== 'https:' ||
		url.hostname !== 'app.asana.com' ||
		url.port !== '' ||
		url.username !== '' ||
		url.password !== ''
	) {
		return undefined;
	}

	const segments = url.pathname.split('/').slice(1);
	if (segments.at(-1) === 'f' || segments.at(-1) === '') {
		segments.pop();
	}

	const [version, ...path] = segments;
	if (version === '0') {
		const [context, taskId, ...rest] = path;
		return rest.length === 0 && (context === '0' || isGid(context)) && isGid(taskId)
			? { taskId: taskId }
			: undefined;
	}
	if (version !== '1') return undefined;

	if (path.length === 3 && isGid(path[0]) && path[1] === 'task' && isGid(path[2])) {
		return { taskId: path[2], workspaceId: path[0] };
	}
	if (
		path.length === 5 &&
		isGid(path[0]) &&
		path[1] === 'project' &&
		isGid(path[2]) &&
		path[3] === 'task' &&
		isGid(path[4])
	) {
		return { taskId: path[4], workspaceId: path[0], projectId: path[2] };
	}

	return undefined;
}

function isTask(task: ApiTask | null | undefined): task is ApiTask {
	return (
		isGid(task?.gid) &&
		typeof task.name === 'string' &&
		typeof task.notes === 'string' &&
		typeof task.permalink_url === 'string' &&
		task.permalink_url.length !== 0 &&
		typeof task.completed === 'boolean' &&
		typeof task.modified_at === 'string' &&
		Number.isFinite(Date.parse(task.modified_at)) &&
		isCompact(task.workspace) &&
		(task.assignee == null || isGid(task.assignee.gid)) &&
		Array.isArray(task.memberships) &&
		task.memberships.every(
			m =>
				m != null && (m.project == null || isCompact(m.project)) && (m.section == null || isCompact(m.section)),
		) &&
		(task.effective_memberships === undefined ||
			(Array.isArray(task.effective_memberships) &&
				task.effective_memberships.every(m => m != null && (m.project == null || isCompact(m.project)))))
	);
}

function isProject(project: ApiProject | null | undefined): project is ApiProject {
	return (
		isCompact(project) &&
		typeof project.archived === 'boolean' &&
		typeof project.permalink_url === 'string' &&
		isGid(project.workspace?.gid)
	);
}

function toCompact({ gid, name }: Compact): { id: string; name: string } {
	return { id: gid, name: name };
}

const partialMembershipReceipts = new WeakSet<AsanaTaskReceipt>();

function toReceipt(task: ApiTask): AsanaTaskReceipt {
	const receipt: AsanaTaskReceipt = {
		id: task.gid,
		name: task.name,
		notes: task.notes,
		url: task.permalink_url,
		completed: task.completed,
		modifiedAt: task.modified_at,
		workspaceId: task.workspace.gid,
		memberships: task.memberships.flatMap(m =>
			m.project == null
				? []
				: [{ project: toCompact(m.project), section: m.section == null ? null : toCompact(m.section) }],
		),
		...(task.assignee !== undefined && { assignee: toAssignee(task.assignee) }),
	};
	if (task.effective_memberships !== undefined) {
		const direct = new Set(receipt.memberships.map(m => m.project.id));
		const inherited = new Map<string, { id: string; name: string }>();
		for (const { project } of task.effective_memberships) {
			if (project != null && !direct.has(project.gid)) {
				inherited.set(project.gid, toCompact(project));
			}
		}
		receipt.inheritedProjects = [...inherited.values()];
	}
	if (task.memberships.some(m => m.project == null) || task.effective_memberships?.some(m => m.project == null)) {
		partialMembershipReceipts.add(receipt);
	}

	return receipt;
}

function toAssignee(user: ApiUser | null): AsanaTaskAssignee | null {
	if (user == null) return null;

	return {
		id: user.gid,
		name: typeof user.name === 'string' ? user.name : null,
		avatarUrl: typeof user.photo?.image_60x60 === 'string' ? user.photo.image_60x60 : null,
	};
}

function toProject(project: ApiProject, sections?: readonly AsanaTaskWriteSection[]): AsanaTaskWriteProject {
	return {
		id: project.gid,
		name: project.name,
		archived: project.archived,
		url: project.permalink_url,
		workspaceId: project.workspace.gid,
		...(sections != null && { sections: sections }),
	};
}

function getMembership(task: AsanaTaskReceipt, projectId: string): AsanaTaskMembership | undefined {
	const memberships = task.memberships.filter(m => m.project.id === projectId);
	return memberships.length === 1 ? memberships[0] : undefined;
}

function ensureAvailable(capability: AsanaTaskWriteCapability): void {
	if (capability.status === 'unavailable') throw new AsanaTaskWriteError(capability.reason);
}

function deleteCapability(scopes: readonly string[]): AsanaTaskWriteCapability {
	const asanaScopes = scopes.filter(scope => /^[a-z_.]+:(?:read|write|delete)$/.test(scope));
	if (asanaScopes.length === 0 || scopes.includes('default') || scopes.includes('tasks:delete')) {
		return { status: 'unknown' };
	}

	return { status: 'unavailable', reason: 'insufficient-scope' };
}

function validateText(name: string | undefined, notes: string | undefined, requireName: boolean): void {
	if (
		(requireName && name === undefined) ||
		(name === undefined && notes === undefined) ||
		(name !== undefined && (typeof name !== 'string' || name.trim() === '')) ||
		(notes !== undefined && typeof notes !== 'string')
	) {
		throw new AsanaTaskWriteError('invalid-input');
	}
}

function validateMutationTarget(options: AsanaTaskMutationTarget): void {
	if (
		!isGid(options.workspaceId) ||
		!isGid(options.projectId) ||
		!isGid(options.taskId) ||
		(options.sectionId != null && !isGid(options.sectionId))
	) {
		throw new AsanaTaskWriteError('invalid-input');
	}
}

function validateUpdate(options: Exclude<AsanaTaskWriteOptions, { action: 'create' }>): void {
	validateMutationTarget(options);
	switch (options.action) {
		case 'edit':
			validateText(options.name, options.notes, false);
			break;
		case 'move':
			if (
				options.sectionId === undefined ||
				!isGid(options.destinationSectionId) ||
				options.destinationSectionId === options.sectionId
			) {
				throw new AsanaTaskWriteError('invalid-input');
			}
			break;
		case 'complete':
		case 'reopen':
			break;
		default:
			throw new AsanaTaskWriteError('invalid-input');
	}
}

export class AsanaTaskWriter {
	constructor(
		private readonly transport: AsanaTaskWriteTransport,
		private readonly activeWrites: Set<string>,
	) {}

	verify(): Promise<void> {
		return this.transport.verify();
	}

	getAccount(options: AsanaTaskWriteScope): Promise<Context> {
		return this.getContext(options);
	}

	async getCreateOptions(options: AsanaTaskCreateOptions): Promise<AsanaTaskCreateOptionsResult> {
		const { workspaceId, projectIds } = options;
		if (
			(workspaceId !== undefined && !isGid(workspaceId)) ||
			(projectIds !== undefined && (workspaceId === undefined || !isGidSet(projectIds)))
		) {
			throw new AsanaTaskWriteError('invalid-input');
		}

		const context = await this.getContext(options);
		let workspaces: AsanaTaskWriteWorkspace[];
		let workspacesComplete = true;
		if (workspaceId !== undefined) {
			workspaces = [await this.getWorkspace(workspaceId)];
		} else {
			const { values, complete } = await this.readAll<Compact>('workspaces', { opt_fields: 'name' });
			if (!values.every(isCompact)) throw new AsanaTaskWriteError('unknown');

			workspaces = values.map(toCompact);
			workspacesComplete = complete;
		}

		type Entry = Extract<AsanaTaskCreateOptionsResult, { ok: true }>['workspaces'][number];
		const result: Entry[] = [];
		const failures: NonNullable<AsanaTaskCreateOptionsResult['projectFailures']>[number][] = [];
		const record = async (ex: unknown, failure: Omit<(typeof failures)[number], 'reason'>) => {
			const { reason } = toAsanaTaskWriteFailure(ex);
			if (reason === 'no-connection') {
				await this.transport.verify();
			}

			failures.push({ ...failure, reason: reason });
		};

		if (projectIds !== undefined) {
			const workspace = workspaces[0];
			const projects: AsanaTaskWriteProject[] = [];
			for (const projectId of projectIds) {
				try {
					const [project, sections] = await Promise.all([
						this.getProject(projectId, workspace.id),
						this.getSections(projectId),
					]);
					projects.push(toProject(project, sections));
				} catch (ex) {
					await record(ex, { workspaceId: workspace.id, projectId: projectId });
				}
			}
			if (projects.length !== 0) {
				result.push({ ...workspace, projects: projects, projectsComplete: failures.length === 0 });
			}
		} else {
			for (const workspace of workspaces) {
				try {
					const { values, complete } = await this.readAll<ApiProject>('projects', {
						workspace: workspace.id,
						archived: 'false',
						opt_fields: projectFields,
					});
					if (!values.every(project => isProject(project) && project.workspace.gid === workspace.id)) {
						throw new AsanaTaskWriteError('unknown');
					}

					result.push({ ...workspace, projects: values.map(p => toProject(p)), projectsComplete: complete });
				} catch (ex) {
					await record(ex, { workspaceId: workspace.id });
				}
			}
		}

		if (result.length === 0 && failures.length !== 0) {
			return { ok: false, reason: failures[0].reason, mutationDispatched: false, projectFailures: failures };
		}

		return {
			...context,
			workspacesComplete: workspacesComplete,
			workspaces: result,
			...(failures.length !== 0 && { projectFailures: failures }),
		};
	}

	resolveTarget(options: AsanaTaskWriteTargetOptions): Promise<ResolvedTarget> {
		return this.resolve(options, true);
	}

	private async resolve(options: AsanaTaskWriteTargetOptions, withSections: boolean): Promise<ResolvedTarget> {
		const reference = parseAsanaTaskReference(options.task);
		if (
			reference == null ||
			(options.workspaceId !== undefined && !isGid(options.workspaceId)) ||
			(options.projectId !== undefined && !isGid(options.projectId)) ||
			(reference.workspaceId !== undefined &&
				options.workspaceId !== undefined &&
				reference.workspaceId !== options.workspaceId) ||
			(reference.projectId !== undefined &&
				options.projectId !== undefined &&
				reference.projectId !== options.projectId)
		) {
			throw new AsanaTaskWriteError('invalid-input');
		}

		const workspaceId = options.workspaceId ?? reference.workspaceId;
		const projectId = options.projectId ?? reference.projectId;
		const context = await this.getContext(options);
		const [apiProject, sections] =
			projectId === undefined
				? []
				: await Promise.all([
						this.getProject(projectId, workspaceId),
						withSections ? this.getSections(projectId) : undefined,
					]);
		const { task, workspace } = await this.getTask(reference.taskId);
		if (
			(workspaceId !== undefined && task.workspaceId !== workspaceId) ||
			(apiProject != null && apiProject.workspace.gid !== task.workspaceId)
		) {
			throw new AsanaTaskWriteError('conflict');
		}

		const target = { ...context, task: task, workspace: workspace };
		if (apiProject == null) return { ...target, capabilities: allUnavailable('project-required') };

		const project = toProject(apiProject, sections);
		const membership = getMembership(task, apiProject.gid);
		if (membership == null) {
			return { ...target, project: project, capabilities: allUnavailable('not-in-project') };
		}

		const unknown = { status: 'unknown' } as const;
		return {
			...target,
			project: project,
			membership: membership,
			capabilities: {
				edit: unknown,
				complete: task.completed ? { status: 'unavailable', reason: 'task-completed' } : unknown,
				reopen: task.completed ? unknown : { status: 'unavailable', reason: 'task-open' },
				move:
					sections?.some(section => section.id !== membership.section?.id) !== false
						? unknown
						: { status: 'unavailable', reason: 'section-unavailable' },
				delete: deleteCapability(this.transport.scopes),
			},
		};
	}

	async write(options: AsanaTaskWriteOptions): Promise<AsanaTaskWriteResult> {
		if (options.action === 'create') return this.create(options);

		validateUpdate(options);
		return this.withTaskMutation(options.taskId, async () => {
			const target = await this.resolveMutationTarget(options, options.action === 'move');
			const { action } = options;
			ensureAvailable(target.capabilities[action]);
			const taskId = target.task.id;
			const destination =
				action === 'move'
					? target.project.sections?.find(s => s.id === options.destinationSectionId)
					: undefined;
			if (action === 'move' && destination == null) throw new AsanaTaskWriteError('section-unavailable');

			await dispatch(taskId, () => {
				switch (action) {
					case 'edit':
						return this.transport.mutate(
							'PUT',
							`tasks/${taskId}`,
							{
								...(options.name !== undefined && { name: options.name }),
								...(options.notes !== undefined && { notes: options.notes }),
							},
							{ opt_fields: 'gid' },
						);
					case 'complete':
						return this.transport.sdk.closeIssue({ issue: toSdkIssue(taskId) });
					case 'reopen':
						return this.transport.sdk.reOpenIssue({ issue: toSdkIssue(taskId) });
					case 'move':
						return this.transport.sdk.setIssueStatus({
							issue: toSdkIssue(taskId),
							status: { id: destination!.id, name: destination!.name },
						});
				}
			});

			const receipt = await this.readBack(target, target.project, taskId, (task, membership) => {
				switch (action) {
					case 'complete':
						return task.completed;
					case 'reopen':
						return !task.completed;
					case 'move':
						return membership.section?.id === destination?.id;
					case 'edit':
						return hasText(task, options.name, options.notes);
					default:
						return true;
				}
			});
			return action === 'move'
				? {
						...receipt,
						action: action,
						sourceSection: target.membership.section,
						destinationSection: destination!,
					}
				: { ...receipt, action: action };
		});
	}

	async delete(options: AsanaTaskDeleteOptions): Promise<AsanaTaskDeleteResult> {
		if (options.confirmed !== true) throw new AsanaTaskWriteError('confirmation-required');
		if (
			options.sectionId === undefined ||
			typeof options.completed !== 'boolean' ||
			typeof options.modifiedAt !== 'string' ||
			!Number.isFinite(Date.parse(options.modifiedAt)) ||
			!isGidSet(options.membershipProjectIds) ||
			!options.membershipProjectIds.includes(options.projectId)
		) {
			throw new AsanaTaskWriteError('invalid-input');
		}

		validateMutationTarget(options);
		return this.withTaskMutation(options.taskId, async () => {
			const { capabilities, ...target } = await this.resolveMutationTarget(options, false);
			const { inheritedProjects } = target.task;
			if (inheritedProjects == null || partialMembershipReceipts.has(target.task)) {
				throw new AsanaTaskWriteError('unknown');
			}

			const projectIds = new Set([
				...target.task.memberships.map(m => m.project.id),
				...inheritedProjects.map(p => p.id),
			]);
			if (
				target.task.completed !== options.completed ||
				Date.parse(target.task.modifiedAt) !== Date.parse(options.modifiedAt) ||
				projectIds.size !== options.membershipProjectIds.length ||
				!options.membershipProjectIds.every(id => projectIds.has(id))
			) {
				throw new AsanaTaskWriteError('conflict');
			}

			ensureAvailable(capabilities.delete);
			await dispatch(target.task.id, () => this.transport.mutate('DELETE', `tasks/${target.task.id}`));
			return { ...target, deletion: { trashed: true } };
		});
	}

	private async create(options: Extract<AsanaTaskWriteOptions, { action: 'create' }>): Promise<AsanaTaskWriteResult> {
		const { workspaceId, projectId, sectionId, name, notes } = options;
		if (!isGid(workspaceId) || !isGid(projectId) || (sectionId !== undefined && !isGid(sectionId))) {
			throw new AsanaTaskWriteError('invalid-input');
		}

		validateText(name, notes, true);
		const context = await this.getContext(options);
		const [apiProject, sections] = await Promise.all([
			this.getProject(projectId, workspaceId),
			sectionId === undefined ? undefined : this.getSections(projectId),
		]);
		const section = sectionId === undefined ? undefined : sections?.find(s => s.id === sectionId);
		if (sectionId !== undefined && section == null) throw new AsanaTaskWriteError('section-unavailable');

		const created = await this.transport.mutate<{ gid?: unknown }>(
			'POST',
			'tasks',
			{
				workspace: workspaceId,
				name: name,
				...(notes !== undefined && { notes: notes }),
				...(section == null
					? { projects: [projectId] }
					: { memberships: [{ project: projectId, section: section.id }] }),
			},
			{ opt_fields: 'gid' },
		);
		if (!isGid(created?.gid)) throw new AsanaTaskWriteError('unknown', 'applied');

		const receipt = await this.readBack(
			{ ...context, workspace: { id: workspaceId } },
			toProject(apiProject, sections),
			created.gid,
			(task, membership) =>
				hasText(task, name, notes) && (section == null || membership.section?.id === section.id),
		);
		return { ...receipt, action: 'create' };
	}

	private async resolveMutationTarget(
		options: AsanaTaskMutationTarget,
		withSections: boolean,
	): Promise<MutationTarget> {
		const target = await this.resolve(
			{
				connectionId: options.connectionId,
				expectedAccountId: options.expectedAccountId,
				workspaceId: options.workspaceId,
				projectId: options.projectId,
				task: options.taskId,
			},
			withSections,
		);
		if (target.task.id !== options.taskId) throw new AsanaTaskWriteError('conflict');
		if (target.project == null) throw new AsanaTaskWriteError('project-required');
		if (target.membership == null) throw new AsanaTaskWriteError('not-in-project');
		if (options.sectionId !== undefined && (target.membership.section?.id ?? null) !== options.sectionId) {
			throw new AsanaTaskWriteError('conflict');
		}

		return { ...target, project: target.project, membership: target.membership };
	}

	private async readBack(
		target: Context & { workspace: { id: string } },
		project: AsanaTaskWriteProject,
		taskId: string,
		matches: (task: AsanaTaskReceipt, membership: AsanaTaskMembership) => boolean,
	): Promise<Omit<MutationTarget, 'capabilities'>> {
		let task: AsanaTaskReceipt;
		let workspace: AsanaTaskWriteWorkspace;
		try {
			({ task, workspace } = await this.getTask(taskId));
			await this.transport.verify();
		} catch (ex) {
			throw new AsanaTaskWriteError(toAsanaTaskWriteFailure(ex).reason, 'applied', { taskId: taskId });
		}

		const membership = getMembership(task, project.id);
		if (
			task.id !== taskId ||
			task.workspaceId !== target.workspace.id ||
			membership == null ||
			!matches(task, membership)
		) {
			throw new AsanaTaskWriteError('conflict', 'applied', { taskId: taskId });
		}

		return {
			ok: true,
			connectionId: target.connectionId,
			accountId: target.accountId,
			account: target.account,
			workspace: workspace,
			project: project,
			membership: membership,
			task: task,
		};
	}

	private async getContext(options: AsanaTaskWriteScope) {
		const { data: user } = await this.transport.read<{ gid: string; name: string; email?: string | null }>(
			'users/me',
			{ opt_fields: 'name,email' },
		);
		if (
			!isGid(user?.gid) ||
			typeof user.name !== 'string' ||
			(user.email != null && typeof user.email !== 'string')
		) {
			throw new AsanaTaskWriteError('unknown');
		}
		if (options.expectedAccountId !== undefined && user.gid !== options.expectedAccountId) {
			throw new AsanaTaskWriteError('forbidden');
		}

		return {
			ok: true as const,
			connectionId: options.connectionId,
			accountId: user.gid,
			account: { id: user.gid, name: user.name, email: user.email ?? null } satisfies AsanaTaskWriteAccount,
		};
	}

	private async getTask(taskId: string): Promise<{ task: AsanaTaskReceipt; workspace: AsanaTaskWriteWorkspace }> {
		const { data: task } = await this.transport.read<ApiTask>(`tasks/${taskId}`, { opt_fields: taskFields });
		if (!isTask(task)) throw new AsanaTaskWriteError('unknown');
		if (task.gid !== taskId) throw new AsanaTaskWriteError('conflict');

		return { task: toReceipt(task), workspace: toCompact(task.workspace) };
	}

	private async getWorkspace(workspaceId: string): Promise<AsanaTaskWriteWorkspace> {
		const { data: workspace } = await this.transport.read<Compact>(`workspaces/${workspaceId}`, {
			opt_fields: 'name',
		});
		if (!isCompact(workspace)) throw new AsanaTaskWriteError('unknown');
		if (workspace.gid !== workspaceId) throw new AsanaTaskWriteError('conflict');

		return toCompact(workspace);
	}

	private async getProject(projectId: string, workspaceId: string | undefined): Promise<ApiProject> {
		const { data: project } = await this.transport.read<ApiProject>(`projects/${projectId}`, {
			opt_fields: projectFields,
		});
		if (!isProject(project)) throw new AsanaTaskWriteError('unknown');
		if (project.gid !== projectId || (workspaceId !== undefined && project.workspace.gid !== workspaceId)) {
			throw new AsanaTaskWriteError('conflict');
		}

		return project;
	}

	private async getSections(projectId: string): Promise<AsanaTaskWriteSection[]> {
		const { values, complete } = await this.readAll<Compact>(`projects/${projectId}/sections`, {
			opt_fields: 'name',
		});
		if (!complete || !values.every(isCompact)) throw new AsanaTaskWriteError('unknown');

		return values.map(toCompact);
	}

	private async readAll<T>(
		path: string,
		params: Record<string, string>,
	): Promise<{ values: T[]; complete: boolean }> {
		const values: T[] = [];
		let offset: string | undefined;
		for (let page = 0; page < maxPages; page++) {
			const body = await this.transport.read<T[]>(path, {
				...params,
				limit: '100',
				...(offset != null && { offset: offset }),
			});
			if (!Array.isArray(body.data)) throw new AsanaTaskWriteError('unknown');

			values.push(...body.data);
			offset = body.next_page?.offset || undefined;
			if (offset == null) return { values: values, complete: true };
		}

		return { values: values, complete: false };
	}

	private async withTaskMutation<T>(taskId: string, run: () => Promise<T>): Promise<T> {
		if (this.activeWrites.has(taskId)) throw new AsanaTaskWriteError('conflict');

		this.activeWrites.add(taskId);
		try {
			return await run();
		} finally {
			this.activeWrites.delete(taskId);
		}
	}
}

function allUnavailable(
	reason: 'project-required' | 'not-in-project',
): Extract<AsanaTaskWriteOptionsResult, { ok: true }>['capabilities'] {
	const unavailable = { status: 'unavailable', reason: reason } as const;
	return { edit: unavailable, complete: unavailable, reopen: unavailable, move: unavailable, delete: unavailable };
}

async function dispatch(taskId: string, run: () => Promise<unknown>): Promise<void> {
	try {
		await run();
	} catch (ex) {
		const failure = toAsanaTaskWriteFailure(ex);
		if (failure.applied !== 'yes' || failure.taskId != null) throw ex;

		throw new AsanaTaskWriteError(failure.reason, 'applied', { taskId: taskId, messages: failure.messages });
	}
}

function toSdkIssue(taskId: string): { id: string; number: string; repository: null } {
	return { id: taskId, number: taskId, repository: null };
}
