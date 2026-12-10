import * as l10n from '@vscode/l10n';
import { isGitLabDecimalId } from '../../models/gitlabIssueWrites.js';
import type {
	GitLabMergeBlocker,
	GitLabMergeExecution,
	GitLabMergeMethod,
	GitLabMergeRequestCreateOptions,
	GitLabMergeRequestCreateOptionsResult,
	GitLabMergeRequestDeleteOptions,
	GitLabMergeRequestMergeCapability,
	GitLabMergeRequestProject,
	GitLabMergeRequestReceipt,
	GitLabMergeRequestWriteAddress,
	GitLabMergeRequestWriteCapability,
	GitLabMergeRequestWriteContext,
	GitLabMergeRequestWriteFailure,
	GitLabMergeRequestWriteField,
	GitLabMergeRequestWriteOptions,
	GitLabMergeRequestWriteOptionsResult,
	GitLabMergeRequestWriteResult,
	GitLabMergeRequestWriteTargetOptions,
	GitLabMergeRequestWriteTargetResult,
	GitLabMergeSquash,
} from '../../models/gitlabMergeRequestWrites.js';
import { isGitBranchName } from '../utils/writeInputs.js';
import { changedMergeRequestRef, readMergeRequestPermissions } from './mergeRequestPermissions.js';
import { GitLabWriteError, gitLabWriteFailure, validateGitLabWriteFields } from './writeErrors.js';
import type { GitLabRestProject, GitLabWriteAccount, GitLabWriteTransport } from './writeTransport.js';
import { gitLabWriteUrlKey, isGitLabProjectRef, isGitLabSha, isGitLabUrl, restId } from './writeTransport.js';

const mergeRequestGidPrefix = 'gid://gitlab/MergeRequest/';
// SEE: https://docs.gitlab.com/api/members/ (Owner is access level 50, the role GitLab lets delete merge requests)
const ownerAccessLevel = 50;
// SEE: https://docs.gitlab.com/user/project/merge_requests/drafts/ (the title prefixes that mark a draft)
const draftTitlePattern = /^\s*(?:\[draft\]|\(draft\)|draft:)/i;
const timestampPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const mergeStatusPattern = /^[a-z][a-z_]{0,63}$/;
const mergeMethods: readonly unknown[] = ['merge', 'rebase_merge', 'ff'] satisfies GitLabMergeMethod[];
const mergeExecutions: readonly unknown[] = ['merge', 'train'] satisfies GitLabMergeExecution[];
const states: readonly unknown[] = [
	'opened',
	'closed',
	'merged',
	'locked',
] satisfies GitLabMergeRequestReceipt['state'][];
// SEE: https://docs.gitlab.com/api/merge_requests/#merge-status (`detailed_merge_status` values)
const mergeBlockers = new Map<string, GitLabMergeBlocker>([
	['conflict', 'conflicts'],
	['ci_must_pass', 'pipeline'],
	['ci_still_running', 'pipeline'],
	['security_policy_pipeline_check', 'pipeline'],
	['not_approved', 'approvals'],
	['approvals_syncing', 'approvals'],
	['requested_changes', 'approvals'],
	['discussions_not_resolved', 'discussions'],
	['draft_status', 'draft'],
	['need_rebase', 'rebase'],
	['status_checks_must_pass', 'status-checks'],
	['unchecked', 'checking'],
	['checking', 'checking'],
	['preparing', 'checking'],
]);
const createFields = [
	{ id: 'title', required: true },
	{ id: 'description', required: false },
] as const satisfies readonly GitLabMergeRequestWriteField[];
const editFields = [
	{ id: 'title', required: false },
	{ id: 'description', required: false },
] as const satisfies readonly GitLabMergeRequestWriteField[];

const createPermissionsQuery = `query MergeRequestCreatePermissions($target: ID!, $source: ID!) {
	target: project(fullPath: $target) { id userPermissions { createMergeRequestIn } }
	source: project(fullPath: $source) { id userPermissions { createMergeRequestFrom } }
}`;
type Failure = GitLabMergeRequestWriteFailure;
type Capability = GitLabMergeRequestWriteCapability;
type Context = GitLabMergeRequestWriteContext;
type Project = GitLabMergeRequestProject;
type Receipt = GitLabMergeRequestReceipt;
type Capabilities = Extract<GitLabMergeRequestWriteOptionsResult, { ok: true }>['capabilities'];
type CreateOptions = Extract<GitLabMergeRequestWriteOptions, { action: 'create' }>;
type ExistingOptions = Exclude<GitLabMergeRequestWriteOptions, CreateOptions>;
type MergeOptions = Extract<GitLabMergeRequestWriteOptions, { action: 'merge' }>;
type RestProject = GitLabRestProject & {
	default_branch?: string | null;
	merge_method?: unknown;
	merge_requests_access_level?: string;
	merge_requests_enabled?: boolean;
	merge_trains_enabled?: boolean;
	squash_option?: unknown;
};
type RestMergeRequest = {
	id: unknown;
	iid: unknown;
	project_id: unknown;
	target_project_id: unknown;
	source_project_id: unknown;
	web_url: unknown;
	title: unknown;
	description: unknown;
	state: unknown;
	draft: unknown;
	source_branch: unknown;
	target_branch: unknown;
	sha: unknown;
	detailed_merge_status?: unknown;
	squash_commit_sha?: unknown;
	should_remove_source_branch?: unknown;
	force_remove_source_branch?: unknown;
	updated_at?: unknown;
	lock_version?: unknown;
};
type RestTrainCar = {
	merge_request?: { id?: unknown; iid?: unknown; project_id?: unknown; state?: unknown } | null;
	target_branch?: unknown;
};
type CreatePermissions = {
	target?: { id?: string; userPermissions?: { createMergeRequestIn?: unknown } };
	source?: { id?: string; userPermissions?: { createMergeRequestFrom?: unknown } };
};
type MergeRequestRead = {
	context: Context;
	mergeRequest: Receipt;
	capabilities: Capabilities;
	lockVersion: number | undefined;
};

function sameSha(actual: string | undefined, expected: string): boolean {
	return actual?.toLowerCase() === expected.toLowerCase();
}

function isMergeMethod(value: unknown): value is GitLabMergeMethod {
	return mergeMethods.includes(value);
}

function isTimestamp(value: unknown): value is string {
	return typeof value === 'string' && timestampPattern.test(value) && !Number.isNaN(Date.parse(value));
}

// SEE: GitLab's `destroy_conditionally!` answers 412 when `updated_at` is after `If-Unmodified-Since`; REST cuts the
// stored microseconds to milliseconds, so the fence is the last microsecond the reported value can stand for.
function deleteFence(updatedAt: string | undefined): string | undefined {
	const match = updatedAt == null ? undefined : timestampPattern.exec(updatedAt);
	const fraction = match?.[2];
	return match == null || fraction == null || fraction.length < 3
		? undefined
		: `${match[1]}.${fraction.padEnd(6, '9')}${match[3]}`;
}

function mergeStatusOf(raw: RestMergeRequest): string | undefined {
	const status = raw.detailed_merge_status;
	return typeof status === 'string' && mergeStatusPattern.test(status) ? status : undefined;
}

function isApprovedMerge(mergeRequest: Receipt, input: MergeOptions): boolean {
	return (
		mergeRequest.sourceProjectId === input.expectedSourceProjectId &&
		mergeRequest.sourceBranch === input.expectedSourceBranch &&
		mergeRequest.targetBranch === input.expectedTargetBranch &&
		sameSha(mergeRequest.sourceSha, input.expectedSourceSha)
	);
}

function reachedApprovedSquash(raw: RestMergeRequest, input: MergeOptions): boolean {
	return input.squash ? isGitLabSha(raw.squash_commit_sha) : raw.squash_commit_sha === null;
}

function isApprovedTrainCar(car: RestTrainCar | undefined, project: Project, input: MergeOptions): boolean {
	const queued = car?.merge_request;
	return (
		restId(queued?.id) === input.expectedMergeRequestId &&
		restId(queued?.iid) === input.iid &&
		restId(queued?.project_id) === project.id &&
		queued?.state === 'opened' &&
		car?.target_branch === input.expectedTargetBranch
	);
}

function mergeRequestReceipt(raw: RestMergeRequest, context: Context, iid?: string, expectedId?: string): Receipt {
	const { project } = context;
	const id = restId(raw?.id);
	const actualIid = restId(raw?.iid);
	const targetProjectId = restId(raw?.target_project_id);
	const state = raw?.state as Receipt['state'];
	if (
		id == null ||
		actualIid == null ||
		targetProjectId == null ||
		typeof raw.web_url !== 'string' ||
		(context.providerId === 'gitlab' && !isGitLabUrl(raw.web_url)) ||
		typeof raw.title !== 'string' ||
		(raw.description !== null && typeof raw.description !== 'string') ||
		!states.includes(state) ||
		typeof raw.draft !== 'boolean' ||
		typeof raw.source_branch !== 'string' ||
		typeof raw.target_branch !== 'string' ||
		(raw.sha != null && !isGitLabSha(raw.sha))
	) {
		throw new GitLabWriteError('unknown');
	}
	if (
		targetProjectId !== project.id ||
		restId(raw.project_id) !== project.id ||
		(iid != null && iid !== actualIid) ||
		(expectedId != null && expectedId !== id)
	) {
		throw new GitLabWriteError('conflict');
	}
	if (context.providerId !== 'gitlab') {
		const projectUrl = gitLabWriteUrlKey(project.url);
		if (projectUrl == null || gitLabWriteUrlKey(raw.web_url) !== `${projectUrl}/-/merge_requests/${actualIid}`) {
			throw new GitLabWriteError('conflict');
		}
	}

	const sourceProjectId = restId(raw.source_project_id);
	return {
		id: id,
		iid: actualIid,
		url: raw.web_url,
		title: raw.title,
		description: raw.description ?? '',
		state: state,
		draft: raw.draft,
		targetProjectId: targetProjectId,
		...(sourceProjectId != null && { sourceProjectId: sourceProjectId }),
		sourceBranch: raw.source_branch,
		targetBranch: raw.target_branch,
		...(raw.sha != null && { sourceSha: raw.sha }),
		...(isTimestamp(raw.updated_at) && { updatedAt: raw.updated_at }),
	};
}

function allowed(value: boolean): Capability {
	return value ? { allowed: true } : { allowed: false, reason: 'forbidden' };
}

function selfManagedSquash(project: RestProject, squashOnMerge: boolean): GitLabMergeSquash | undefined {
	switch (project.squash_option) {
		case 'always':
			return squashOnMerge ? 'required' : undefined;
		case 'never':
			return squashOnMerge ? undefined : 'unavailable';
		case 'default_on':
		case 'default_off':
			return squashOnMerge ? 'required' : 'optional';
		default:
			return undefined;
	}
}

function transition(permission: Capability, available: boolean): Capability {
	return permission.allowed && !available ? { allowed: false, reason: 'transition-unavailable' } : permission;
}

function unavailableMerge(
	reason: Failure['reason'],
	mergeStatus: string | undefined,
	blocker?: GitLabMergeBlocker,
): Extract<GitLabMergeRequestMergeCapability, { kind: 'unavailable' }> {
	return {
		kind: 'unavailable',
		reason: reason,
		...(blocker != null && { blocker: blocker }),
		...(mergeStatus != null && { mergeStatus: mergeStatus }),
	};
}

function blockedMerge(
	mergeStatus: string | undefined,
	fallback: GitLabMergeBlocker,
): Extract<GitLabMergeRequestMergeCapability, { kind: 'unavailable' }> {
	return unavailableMerge('policy-blocked', mergeStatus, mergeBlockers.get(mergeStatus ?? '') ?? fallback);
}

function mergeFailure(
	{ kind: _kind, ...refusal }: Extract<GitLabMergeRequestMergeCapability, { kind: 'unavailable' }>,
	dispatched: boolean,
): Failure {
	return { ok: false, ...(!dispatched && { mutationDispatched: false }), ...refusal };
}

function isValidMerge(input: MergeOptions): boolean {
	return (
		typeof input.squash === 'boolean' &&
		mergeExecutions.includes(input.expectedExecution) &&
		isMergeMethod(input.expectedMergeMethod) &&
		typeof input.expectedRemovesSourceBranch === 'boolean' &&
		isGitLabDecimalId(input.expectedSourceProjectId) &&
		isGitBranchName(input.expectedSourceBranch) &&
		isGitBranchName(input.expectedTargetBranch) &&
		isGitLabSha(input.expectedSourceSha) &&
		isGitLabSha(input.expectedTargetSha)
	);
}

function validateFields(
	action: 'create' | 'edit',
	title: string | undefined,
	description: string | undefined,
): Failure | undefined {
	return validateGitLabWriteFields(
		action,
		title,
		description,
		l10n.t('GitLab quick actions are unavailable in merge request descriptions.'),
	);
}

function draftTitleRefusal(): Failure {
	return gitLabWriteFailure('invalid-input', {
		title: l10n.t('A draft marker in the title would change the draft status.'),
	});
}

function movedProject(
	input: Pick<GitLabMergeRequestDeleteOptions, 'expectedProjectPath'>,
	project: Project,
): Failure | undefined {
	return input.expectedProjectPath !== undefined &&
		input.expectedProjectPath.toLowerCase() !== project.fullPath.toLowerCase()
		? gitLabWriteFailure('conflict')
		: undefined;
}

export class GitLabMergeRequestWriter {
	constructor(private readonly transport: GitLabWriteTransport) {}

	async getCreateOptions(
		options: GitLabMergeRequestCreateOptions,
	): Promise<Extract<GitLabMergeRequestCreateOptionsResult, { ok: true }>> {
		const { context, sourceProject, defaultBranch, capability } = await this.readCreateTarget(
			options.project,
			options.sourceProject,
		);
		return {
			...context,
			ok: true,
			sourceProject: sourceProject,
			...(defaultBranch != null && { defaultBranch: defaultBranch }),
			fields: capability.allowed ? createFields : [],
			draft: true,
			createCapability: capability,
		};
	}

	async getMergeRequestOptions(
		options: GitLabMergeRequestWriteAddress,
	): Promise<Extract<GitLabMergeRequestWriteOptionsResult, { ok: true }>> {
		const { context, mergeRequest, capabilities } = await this.readMergeRequest(options);
		return {
			...context,
			ok: true,
			mergeRequest: mergeRequest,
			fields: capabilities.edit.allowed ? editFields : [],
			capabilities: capabilities,
		};
	}

	async resolveTarget(options: GitLabMergeRequestWriteTargetOptions): Promise<GitLabMergeRequestWriteTargetResult> {
		const { intent } = options;
		if (intent !== undefined && intent !== 'merge' && intent !== 'delete') {
			return gitLabWriteFailure('invalid-input');
		}

		const { context, mergeRequest, capabilities } = await this.readMergeRequest(options);
		const target = { ...context, ok: true as const, mergeRequest: mergeRequest };
		if (intent === 'delete') {
			return capabilities.delete.allowed ? target : gitLabWriteFailure(capabilities.delete.reason);
		}
		if (intent === 'merge') {
			const { merge } = capabilities;
			return merge.kind === 'unavailable' ? mergeFailure(merge, false) : { ...target, merge: merge };
		}

		return target;
	}

	async write(input: GitLabMergeRequestWriteOptions): Promise<GitLabMergeRequestWriteResult> {
		if (
			!isGitLabDecimalId(input.projectId) ||
			!isGitLabDecimalId(input.expectedAccountId) ||
			(input.expectedProjectPath !== undefined && typeof input.expectedProjectPath !== 'string')
		) {
			return gitLabWriteFailure('invalid-input');
		}
		if (input.action === 'create') return this.create(input);

		const { action } = input;
		if (action !== 'edit' && action !== 'close' && action !== 'reopen' && action !== 'merge') {
			return gitLabWriteFailure('invalid-input');
		}
		if (!isGitLabDecimalId(input.iid) || !isGitLabDecimalId(input.expectedMergeRequestId)) {
			return gitLabWriteFailure('invalid-input');
		}

		return this.writeExisting(input);
	}

	async delete(input: GitLabMergeRequestDeleteOptions): Promise<GitLabMergeRequestWriteResult> {
		if (
			!isGitLabDecimalId(input.projectId) ||
			!isGitLabDecimalId(input.expectedAccountId) ||
			!isGitLabDecimalId(input.expectedMergeRequestId) ||
			(input.expectedProjectPath !== undefined && typeof input.expectedProjectPath !== 'string') ||
			(input.expectedState !== undefined && !states.includes(input.expectedState))
		) {
			return gitLabWriteFailure('invalid-input');
		}

		const { context, mergeRequest, capabilities } = await this.readMergeRequest({
			...input,
			project: input.projectId,
		});
		const moved = movedProject(input, context.project);
		if (moved != null) return moved;
		if (input.expectedState !== undefined && input.expectedState !== mergeRequest.state) {
			return gitLabWriteFailure('conflict');
		}
		if (!capabilities.delete.allowed) return gitLabWriteFailure(capabilities.delete.reason);

		const unmodifiedSince = deleteFence(mergeRequest.updatedAt);
		if (unmodifiedSince == null) return gitLabWriteFailure('unknown');

		return this.transport.mutate<GitLabMergeRequestWriteResult>(
			'DELETE',
			this.mergeRequestPath(context.project, mergeRequest),
			undefined,
			204,
			() => ({
				...context,
				ok: true,
				status: 'deleted',
				mergeRequest: mergeRequest,
			}),
			{
				refusal: this.transport.selfManaged
					? response => (response.status === 405 ? { ok: false, reason: 'unsupported' } : undefined)
					: undefined,
				headers: { 'If-Unmodified-Since': unmodifiedSince },
			},
		);
	}

	private async create(input: CreateOptions): Promise<GitLabMergeRequestWriteResult> {
		const { title, description, sourceBranch, targetBranch, sourceProjectId, draft } = input;
		const invalid = validateFields('create', title, description);
		if (invalid != null) return invalid;
		if (
			!isGitBranchName(sourceBranch) ||
			!isGitBranchName(targetBranch) ||
			(sourceProjectId !== undefined && !isGitLabDecimalId(sourceProjectId)) ||
			(draft !== undefined && typeof draft !== 'boolean')
		) {
			return gitLabWriteFailure('invalid-input');
		}

		const marked = draftTitlePattern.test(title);
		if (marked && draft !== true) return draftTitleRefusal();

		const { context, sourceProject, capability } = await this.readCreateTarget(input.projectId, sourceProjectId);
		const { project } = context;
		const moved = movedProject(input, project);
		if (moved != null) return moved;
		if (!capability.allowed) return gitLabWriteFailure(capability.reason);
		if (sourceProject.id === project.id && sourceBranch === targetBranch) {
			return gitLabWriteFailure('invalid-input');
		}

		if ((await this.transport.readBranchTip(sourceProject, sourceBranch)) == null) {
			return gitLabWriteFailure('not-found', { sourceBranch: l10n.t("Branch '{0}' not found", sourceBranch) });
		}
		if ((await this.transport.readBranchTip(project, targetBranch)) == null) {
			return gitLabWriteFailure('not-found', { targetBranch: l10n.t("Branch '{0}' not found", targetBranch) });
		}

		const existing = await this.findOpenMergeRequest(context, sourceProject, sourceBranch, targetBranch);
		if (existing != null) return { ...gitLabWriteFailure('conflict'), mergeRequest: existing };

		return this.transport.mutate<GitLabMergeRequestWriteResult>(
			'POST',
			`/api/v4/projects/${sourceProject.id}/merge_requests`,
			{
				source_branch: sourceBranch,
				target_branch: targetBranch,
				target_project_id: Number(project.id),
				title: draft === true && !marked ? `Draft: ${title}` : title,
				description: description,
			},
			201,
			async response => {
				const created = mergeRequestReceipt((await response.json()) as RestMergeRequest, context);
				return created.state === 'opened' &&
					created.sourceProjectId === sourceProject.id &&
					created.sourceBranch === sourceBranch &&
					created.targetBranch === targetBranch
					? { ...context, ok: true, status: 'created', mergeRequest: created }
					: { ok: false, reason: 'unknown', applied: 'maybe' };
			},
		);
	}

	private async writeExisting(input: ExistingOptions): Promise<GitLabMergeRequestWriteResult> {
		const { action } = input;
		if (action === 'edit') {
			const invalid = validateFields(action, input.title, input.description);
			if (invalid != null) return invalid;
		} else if (action === 'merge' && !isValidMerge(input)) {
			return gitLabWriteFailure('invalid-input');
		}

		const selfManagedMerge = action === 'merge' && this.transport.selfManaged ? input : undefined;
		if (selfManagedMerge != null) {
			const stale = await this.checkLiveMergeRefs(selfManagedMerge);
			if (stale != null) return stale;
		}

		const read = await this.readMergeRequest(
			{ ...input, project: input.projectId },
			selfManagedMerge?.expectedTargetSha,
		);
		const { context, mergeRequest, capabilities, lockVersion } = read;
		const moved = movedProject(input, context.project);
		if (moved != null) return moved;
		if (action === 'merge') return this.merge(input, read);

		const capability = capabilities[action];
		if (!capability.allowed) return gitLabWriteFailure(capability.reason);

		let fields: Record<string, unknown> = { state_event: action };
		if (action === 'edit') {
			const { title, description } = input;
			const marked = title !== undefined && draftTitlePattern.test(title);
			if (marked && !mergeRequest.draft) return draftTitleRefusal();

			// SEE: https://docs.gitlab.com/api/merge_requests/#update-a-merge-request (`lock_version`, GitLab 19.7)
			fields = {
				title: title !== undefined && mergeRequest.draft && !marked ? `Draft: ${title}` : title,
				description: description,
				...(lockVersion != null && { lock_version: lockVersion }),
			};
		}

		const { project } = context;
		return this.transport.mutate<GitLabMergeRequestWriteResult>(
			'PUT',
			this.mergeRequestPath(project, mergeRequest),
			fields,
			200,
			async response => {
				const updated = mergeRequestReceipt(
					(await response.json()) as RestMergeRequest,
					context,
					mergeRequest.iid,
					mergeRequest.id,
				);
				if (action === 'edit') return { ...context, ok: true, status: 'updated', mergeRequest: updated };

				const state = action === 'close' ? 'closed' : 'opened';
				return updated.state === state
					? {
							...context,
							ok: true,
							status: action === 'close' ? 'closed' : 'reopened',
							mergeRequest: updated,
						}
					: { ok: false, reason: 'unknown', applied: 'maybe' };
			},
		);
	}

	private async checkLiveMergeRefs(input: MergeOptions): Promise<Failure | undefined> {
		const account = await this.transport.readAccount();
		const target = await this.transport.readProject<RestProject>(input.projectId);
		const moved = movedProject(input, target.project);
		if (moved != null) return moved;

		const unavailable = this.getWriteRefusal(account, target.raw);
		if (unavailable != null) return gitLabWriteFailure(unavailable.reason);

		const source =
			input.expectedSourceProjectId === target.project.id
				? target.project
				: (await this.transport.readProject(input.expectedSourceProjectId)).project;
		const sourceSha = await this.transport.readBranchTip(source, input.expectedSourceBranch);
		if (!sameSha(sourceSha, input.expectedSourceSha)) {
			return { ok: false, reason: 'source-changed', mutationDispatched: false };
		}

		const targetSha = await this.transport.readBranchTip(target.project, input.expectedTargetBranch);
		if (!sameSha(targetSha, input.expectedTargetSha)) {
			return { ok: false, reason: 'target-changed', mutationDispatched: false };
		}

		return undefined;
	}

	private merge(
		input: MergeOptions,
		{ context, mergeRequest, capabilities }: MergeRequestRead,
	): GitLabMergeRequestWriteResult | Promise<GitLabMergeRequestWriteResult> {
		const { merge } = capabilities;
		if (merge.kind === 'unavailable') return mergeFailure(merge, false);
		if (
			mergeRequest.sourceProjectId !== input.expectedSourceProjectId ||
			mergeRequest.sourceBranch !== input.expectedSourceBranch ||
			!sameSha(mergeRequest.sourceSha, input.expectedSourceSha)
		) {
			return { ok: false, reason: 'source-changed', mutationDispatched: false };
		}
		if (
			mergeRequest.targetBranch !== input.expectedTargetBranch ||
			!sameSha(mergeRequest.targetSha, input.expectedTargetSha)
		) {
			return { ok: false, reason: 'target-changed', mutationDispatched: false };
		}
		if (
			merge.execution !== input.expectedExecution ||
			merge.method !== input.expectedMergeMethod ||
			merge.removesSourceBranch !== input.expectedRemovesSourceBranch ||
			merge.squash === (input.squash ? 'unavailable' : 'required')
		) {
			return gitLabWriteFailure('conflict');
		}

		const { project } = context;
		// SEE: GitLab's merge endpoints persist `squash` only when it is true, so it is never sent to turn squashing off.
		const body = { sha: mergeRequest.sourceSha, ...(input.squash && { squash: true }) };
		const refusal = (response: Response) => this.toMergeRefusal(response, merge.execution, context, input);
		if (merge.execution === 'train') {
			const trainPath = `/api/v4/projects/${project.id}/merge_trains/merge_requests/${mergeRequest.iid}`;
			// SEE: https://docs.gitlab.com/api/merge_trains/#add-a-merge-request-to-a-merge-train (201 is on the train,
			// answered with a page of the train the merge request joined; its `pipeline.sha` is not the source commit)
			return this.transport.mutate<GitLabMergeRequestWriteResult>(
				'POST',
				trainPath,
				{ ...body, auto_merge: false },
				201,
				async response => {
					const cars: unknown = await response.json();
					const car =
						(Array.isArray(cars) ? (cars as RestTrainCar[]) : []).find(
							c => restId(c?.merge_request?.id) === mergeRequest.id,
						) ?? (await this.transport.read<RestTrainCar>(trainPath));
					return isApprovedTrainCar(car, project, input)
						? { ...context, ok: true, status: 'queued', mergeRequest: mergeRequest }
						: { ok: false, reason: 'unknown', applied: 'maybe' };
				},
				{ refusal: refusal },
			);
		}

		return this.transport.mutate<GitLabMergeRequestWriteResult>(
			'PUT',
			`${this.mergeRequestPath(project, mergeRequest)}/merge`,
			this.transport.selfManaged
				? { ...body, should_remove_source_branch: input.expectedRemovesSourceBranch }
				: body,
			200,
			async response => {
				const raw = (await response.json()) as RestMergeRequest;
				const merged = mergeRequestReceipt(raw, context, mergeRequest.iid, mergeRequest.id);
				return merged.state === 'merged' &&
					isApprovedMerge(merged, input) &&
					(!this.transport.selfManaged || reachedApprovedSquash(raw, input))
					? { ...context, ok: true, status: 'merged', mergeRequest: merged }
					: { ok: false, reason: 'unknown', applied: 'maybe' };
			},
			{ refusal: refusal },
		);
	}

	// SEE: https://docs.gitlab.com/api/merge_requests/#merge-a-merge-request (401 cannot accept, 405 cannot merge,
	// 409 stale `sha`, 422 failed to merge); a train answers 400 for 405, and 409 for auto-merge as well as a stale `sha`.
	private async toMergeRefusal(
		response: Response,
		execution: GitLabMergeExecution,
		context: Context,
		input: MergeOptions,
	): Promise<GitLabMergeRequestWriteResult | undefined> {
		const { status } = response;
		if (status === 409) return { ok: false, reason: execution === 'train' ? 'conflict' : 'source-changed' };
		if (status === 401) {
			return /\binvalid_token\b/i.test(response.headers.get('www-authenticate') ?? '')
				? undefined
				: { ok: false, reason: 'forbidden' };
		}

		const refused = status === (execution === 'train' ? 400 : 405);
		if (!refused && (execution === 'train' || status !== 422)) return undefined;

		let current: Receipt | undefined;
		let mergeStatus: string | undefined;
		let matchedSquash = false;
		try {
			const raw = await this.transport.read<RestMergeRequest>(this.mergeRequestPath(context.project, input));
			current = mergeRequestReceipt(raw, context, input.iid, input.expectedMergeRequestId);
			mergeStatus = mergeStatusOf(raw);
			matchedSquash = !this.transport.selfManaged || reachedApprovedSquash(raw, input);
		} catch {
			current = undefined;
		}

		if (!refused) {
			if (current == null || !isApprovedMerge(current, input)) {
				return { ok: false, reason: 'unknown', applied: 'maybe' };
			}
			if (current.state === 'merged' && matchedSquash) {
				return { ...context, ok: true, status: 'merged', mergeRequest: current };
			}
			if (current.state !== 'opened' || (this.transport.selfManaged && input.squash)) {
				return { ok: false, reason: 'unknown', applied: 'maybe' };
			}
		}

		return mergeFailure(blockedMerge(mergeStatus, 'other'), true);
	}

	private async readCreateTarget(
		project: string,
		sourceProject: string | undefined,
	): Promise<{
		context: Context;
		sourceProject: Project;
		defaultBranch: string | undefined;
		capability: Capability;
	}> {
		if (!isGitLabProjectRef(project) || (sourceProject !== undefined && !isGitLabProjectRef(sourceProject))) {
			throw new GitLabWriteError('invalid-input');
		}

		const account = await this.transport.readAccount();
		const target = await this.transport.readProject<RestProject>(project);
		const source =
			sourceProject === undefined ? target : await this.transport.readProject<RestProject>(sourceProject);
		let capability: Capability | undefined = this.getWriteRefusal(account, target.raw);
		if (capability == null) {
			const data = await this.transport.readGraphQL<CreatePermissions>(
				createPermissionsQuery,
				{ target: target.project.fullPath, source: source.project.fullPath },
				{ target: target.project, source: source.project },
			);
			const into = data.target?.userPermissions?.createMergeRequestIn;
			const from = data.source?.userPermissions?.createMergeRequestFrom;
			if (typeof into !== 'boolean' || typeof from !== 'boolean') throw new GitLabWriteError('unknown');

			capability = allowed(into && from);
		}

		return {
			context: this.transport.context(account, target.project),
			sourceProject: source.project,
			defaultBranch: target.raw.default_branch || undefined,
			capability: capability,
		};
	}

	private async readMergeRequest(
		options: GitLabMergeRequestWriteAddress,
		checkedTargetSha?: string,
	): Promise<MergeRequestRead> {
		const { project, iid, expectedMergeRequestId } = options;
		if (
			!isGitLabProjectRef(project) ||
			!isGitLabDecimalId(iid) ||
			(expectedMergeRequestId !== undefined && !isGitLabDecimalId(expectedMergeRequestId))
		) {
			throw new GitLabWriteError('invalid-input');
		}

		const account = await this.transport.readAccount();
		const target = await this.transport.readProject<RestProject>(project);
		const context = this.transport.context(account, target.project);
		const raw = await this.transport.read<RestMergeRequest>(this.mergeRequestPath(target.project, { iid: iid }));
		let mergeRequest = mergeRequestReceipt(raw, context, iid, expectedMergeRequestId);
		if (mergeRequest.state === 'opened') {
			const targetSha =
				checkedTargetSha ?? (await this.transport.readBranchTip(target.project, mergeRequest.targetBranch));
			if (targetSha != null) {
				mergeRequest = { ...mergeRequest, targetSha: targetSha };
			}
		}

		const lockVersion = raw.lock_version;
		return {
			context: context,
			mergeRequest: mergeRequest,
			capabilities: await this.getCapabilities(account, target, raw, mergeRequest, checkedTargetSha != null),
			lockVersion:
				typeof lockVersion === 'number' && Number.isSafeInteger(lockVersion) && lockVersion >= 0
					? lockVersion
					: undefined,
		};
	}

	private getWriteRefusal(
		account: GitLabWriteAccount,
		project: RestProject,
	): Extract<Capability, { allowed: false }> | undefined {
		if (!account.canWrite) return { allowed: false, reason: 'insufficient-scope' };
		if (
			project.archived ||
			project.marked_for_deletion_on ||
			project.merge_requests_enabled === false ||
			project.merge_requests_access_level === 'disabled'
		) {
			return { allowed: false, reason: 'provider-policy' };
		}

		return undefined;
	}

	private async getCapabilities(
		account: GitLabWriteAccount,
		target: { project: Project; raw: RestProject },
		raw: RestMergeRequest,
		mergeRequest: Receipt,
		checkRefs: boolean,
	): Promise<Capabilities> {
		const mergeStatus = mergeStatusOf(raw);
		const unavailable = this.getWriteRefusal(account, target.raw);
		if (unavailable != null) {
			return {
				edit: unavailable,
				close: unavailable,
				reopen: unavailable,
				delete: unavailable,
				merge: unavailableMerge(unavailable.reason, mergeStatus),
			};
		}

		const { project } = await readMergeRequestPermissions(
			this.transport,
			target.project,
			mergeRequest.iid,
			checkRefs && mergeRequest.state === 'opened',
		);
		const permissions = project?.mergeRequest;
		if (permissions?.id !== `${mergeRequestGidPrefix}${mergeRequest.id}`) throw new GitLabWriteError('conflict');

		const { updateMergeRequest, canMerge } = permissions.userPermissions ?? {};
		const {
			autoMergeEnabled,
			availableAutoMergeStrategies: strategies,
			squashOnMerge,
			squashReadOnly,
		} = permissions;
		const accessLevel = project?.maxAccessLevel?.integerValue;
		if (
			typeof updateMergeRequest !== 'boolean' ||
			typeof canMerge !== 'boolean' ||
			typeof autoMergeEnabled !== 'boolean' ||
			typeof squashOnMerge !== 'boolean' ||
			(typeof squashReadOnly !== 'boolean' && !(this.transport.selfManaged && squashReadOnly === undefined)) ||
			typeof accessLevel !== 'number' ||
			(strategies != null && !Array.isArray(strategies))
		) {
			throw new GitLabWriteError('unknown');
		}

		const { state } = mergeRequest;
		const update = allowed(updateMergeRequest);
		const changed = checkRefs && state === 'opened' ? changedMergeRequestRef(permissions, mergeRequest) : undefined;
		const squash =
			squashReadOnly === undefined
				? selfManagedSquash(target.raw, squashOnMerge)
				: squashOnMerge
					? 'required'
					: squashReadOnly
						? 'unavailable'
						: 'optional';
		return {
			edit: transition(update, state === 'opened' || state === 'closed'),
			close: transition(update, state === 'opened'),
			reopen: transition(update, state === 'closed'),
			delete:
				this.transport.selfManaged &&
				accessLevel >= ownerAccessLevel &&
				deleteFence(mergeRequest.updatedAt) == null
					? { allowed: false, reason: 'unsupported' }
					: allowed(accessLevel >= ownerAccessLevel),
			merge:
				changed == null
					? this.getMergeCapability(target.raw, raw, mergeRequest, {
							canMerge: canMerge,
							autoMergeEnabled: autoMergeEnabled,
							strategies: (strategies as unknown[] | null | undefined) ?? [],
							squash: squash,
						})
					: unavailableMerge(changed, mergeStatus),
		};
	}

	private getMergeCapability(
		project: RestProject,
		raw: RestMergeRequest,
		mergeRequest: Receipt,
		policy: {
			canMerge: boolean;
			autoMergeEnabled: boolean;
			strategies: unknown[];
			squash: GitLabMergeSquash | undefined;
		},
	): GitLabMergeRequestMergeCapability {
		const mergeStatus = mergeStatusOf(raw);
		if (mergeRequest.state !== 'opened') return unavailableMerge('transition-unavailable', mergeStatus);
		if (!policy.canMerge) return unavailableMerge('forbidden', mergeStatus);

		const method = project.merge_method;
		if (!isMergeMethod(method)) return unavailableMerge('unsupported', mergeStatus);
		if (policy.autoMergeEnabled) return unavailableMerge('policy-blocked', mergeStatus, 'auto-merge');
		if (mergeRequest.sourceSha == null) return unavailableMerge('policy-blocked', mergeStatus, 'checking');
		if (mergeRequest.targetSha == null) return blockedMerge(mergeStatus, 'other');

		// SEE: https://docs.gitlab.com/ci/pipelines/merge_trains/ (a direct merge on a train project skips the train)
		const hasTrain =
			project.merge_trains_enabled === true ||
			policy.strategies.includes('merge_train') ||
			policy.strategies.includes('add_to_merge_train_when_checks_pass') ||
			(this.transport.selfManaged && policy.strategies.includes('add_to_merge_train_when_pipeline_succeeds'));
		if (hasTrain) {
			if (this.transport.selfManaged) return unavailableMerge('unsupported', mergeStatus, 'merge-train');
			if (!policy.strategies.includes('merge_train')) return blockedMerge(mergeStatus, 'merge-train');
		} else if (mergeStatus !== 'mergeable') {
			return blockedMerge(mergeStatus, 'other');
		}
		if (policy.squash == null) return unavailableMerge('unsupported', mergeStatus);

		return {
			kind: 'available',
			execution: hasTrain ? 'train' : 'merge',
			method: method,
			squash: policy.squash,
			removesSourceBranch: raw.should_remove_source_branch === true || raw.force_remove_source_branch === true,
		};
	}

	private async findOpenMergeRequest(
		context: Context,
		sourceProject: Project,
		sourceBranch: string,
		targetBranch: string,
	): Promise<Receipt | undefined> {
		const query = new URLSearchParams({
			state: 'opened',
			source_branch: sourceBranch,
			target_branch: targetBranch,
			per_page: '100',
		});
		const found = await this.transport.read<RestMergeRequest[]>(
			`/api/v4/projects/${context.project.id}/merge_requests?${query.toString()}`,
		);
		if (!Array.isArray(found)) throw new GitLabWriteError('unknown');

		const existing = found.find(
			raw =>
				restId(raw?.source_project_id) === sourceProject.id &&
				raw.source_branch === sourceBranch &&
				raw.target_branch === targetBranch &&
				raw.state === 'opened',
		);
		return existing && mergeRequestReceipt(existing, context);
	}

	private mergeRequestPath(project: Project, mergeRequest: Pick<Receipt, 'iid'>): string {
		return `/api/v4/projects/${project.id}/merge_requests/${mergeRequest.iid}`;
	}
}
