import type {
	GitLabIssueReceipt,
	GitLabIssueWriteCapability,
	GitLabIssueWriteContext,
	GitLabIssueWriteResult,
} from '../../models/gitlabIssueWrites.js';
import { GitLabWriteError } from './writeErrors.js';
import type { GitLabWriteTransport } from './writeTransport.js';

export const workItemGidPrefix = 'gid://gitlab/WorkItem/';
const deletePermissionQuery = `query IssueDeletePermission($id: WorkItemID!) {
	workItem(id: $id) { id userPermissions { deleteWorkItem } }
	input: __type(name: "WorkItemDeleteInput") { inputFields { name } }
	payload: __type(name: "WorkItemDeletePayload") { fields { name } }
}`;
const deleteIssueMutation = `mutation DeleteIssue($id: WorkItemID!) {
	workItemDelete(input: { id: $id }) { errors project { id } }
}`;

type GraphQLIssueError = {
	message: string;
	path?: readonly (string | number)[];
	extensions?: Record<string, unknown>;
};
const resourceAccessError =
	"The resource that you are attempting to access does not exist or you don't have permission to perform this action";
type DeletePermissionData = {
	workItem?: { id?: string; userPermissions?: { deleteWorkItem?: boolean } } | null;
	input?: { inputFields?: { name?: string }[] };
	payload?: { fields?: { name?: string }[] };
};
type DeleteIssueData = {
	workItemDelete?: { errors?: unknown; project?: { id?: string } } | null;
};

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isIssueError(value: unknown): value is GraphQLIssueError {
	return (
		isJsonObject(value) &&
		typeof value.message === 'string' &&
		(value.path === undefined ||
			(Array.isArray(value.path) &&
				value.path.every(segment => typeof segment === 'string' || typeof segment === 'number'))) &&
		(value.extensions === undefined || isJsonObject(value.extensions))
	);
}

function readEnvelope<T>(
	value: unknown,
): { data: T | null | undefined; errors: readonly GraphQLIssueError[] } | undefined {
	if (!isJsonObject(value)) return undefined;

	const { data, errors } = value;
	if (data != null && !isJsonObject(data)) return undefined;
	if (errors !== undefined && (!Array.isArray(errors) || !errors.every(isIssueError))) return undefined;

	return { data: data as T | null | undefined, errors: errors ?? [] };
}

function unsupportedDeleteSchema(errors: readonly GraphQLIssueError[]): boolean {
	return (
		errors.length > 0 &&
		errors.every(error => {
			const details = error.extensions;
			return (
				(details?.code === 'undefinedField' &&
					typeof details.fieldName === 'string' &&
					['workItem', 'deleteWorkItem', 'workItemDelete', 'project', 'id', 'errors'].includes(
						details.fieldName,
					)) ||
				(details?.code === 'variableRequiresValidType' && details.typeName === 'WorkItemID')
			);
		})
	);
}

export async function readSelfManagedDeleteCapability(
	transport: GitLabWriteTransport,
	issueId: string,
): Promise<GitLabIssueWriteCapability> {
	const id = `${workItemGidPrefix}${issueId}`;
	let response: unknown;
	try {
		response = await transport.read<unknown>('/api/graphql', {
			method: 'POST',
			body: JSON.stringify({ query: deletePermissionQuery, variables: { id: id } }),
		});
	} catch (ex) {
		const reason = ex instanceof GitLabWriteError ? ex.reason : 'unknown';
		if (reason === 'no-connection') throw ex;

		return {
			allowed: false,
			reason:
				reason === 'forbidden' || reason === 'insufficient-scope' || reason === 'rate-limit'
					? reason
					: 'unknown',
		};
	}

	const reply = readEnvelope<DeletePermissionData>(response);
	if (reply == null) return { allowed: false, reason: 'unknown' };
	if (reply.data == null && unsupportedDeleteSchema(reply.errors)) return { allowed: false, reason: 'unsupported' };
	if (reply.data == null || reply.errors.length) return { allowed: false, reason: 'unknown' };

	const { workItem, input, payload } = reply.data;
	if (input == null || payload == null) return { allowed: false, reason: 'unsupported' };
	if (!Array.isArray(input.inputFields) || !Array.isArray(payload.fields)) {
		return { allowed: false, reason: 'unknown' };
	}

	const fields = payload.fields.map(field => field?.name);
	if (
		!input.inputFields.some(field => field?.name === 'id') ||
		!fields.includes('errors') ||
		!fields.includes('project')
	) {
		return { allowed: false, reason: 'unsupported' };
	}
	if (workItem === null) return { allowed: false, reason: 'forbidden' };
	if (!isJsonObject(workItem) || typeof workItem.id !== 'string') return { allowed: false, reason: 'unknown' };
	if (workItem.id !== id) return { allowed: false, reason: 'conflict' };

	const permission = workItem.userPermissions?.deleteWorkItem;
	return permission === true
		? { allowed: true }
		: { allowed: false, reason: permission === false ? 'forbidden' : 'unknown' };
}

export function deleteSelfManagedIssue(
	transport: GitLabWriteTransport,
	target: GitLabIssueWriteContext & { ok: true; issue: GitLabIssueReceipt },
): Promise<GitLabIssueWriteResult> {
	return transport.mutate<GitLabIssueWriteResult>(
		'POST',
		'/api/graphql',
		{ query: deleteIssueMutation, variables: { id: `${workItemGidPrefix}${target.issue.id}` } },
		200,
		async response => {
			const reply = readEnvelope<DeleteIssueData>(await response.json());
			if (reply == null) return { ok: false, reason: 'unknown', applied: 'maybe' };

			const payload = reply.data?.workItemDelete;
			if (reply.data == null && unsupportedDeleteSchema(reply.errors)) {
				return { ok: false, reason: 'unsupported' };
			}

			const [error] = reply.errors;
			if (
				payload === null &&
				reply.errors.length === 1 &&
				error?.path?.length === 1 &&
				error.path[0] === 'workItemDelete' &&
				error.message === resourceAccessError
			) {
				return { ok: false, reason: 'not-found' };
			}
			if (
				reply.errors.length ||
				!Array.isArray(payload?.errors) ||
				!payload.errors.every(error => typeof error === 'string' && error.trim().length > 0)
			) {
				return { ok: false, reason: 'unknown', applied: 'maybe' };
			}
			if (payload.errors.length) {
				const forbidden = payload.errors.includes('User not authorized to delete work item');
				return { ok: false, reason: forbidden ? 'forbidden' : 'provider-policy' };
			}
			if (payload.project?.id !== `gid://gitlab/Project/${target.project.id}`) {
				return { ok: false, reason: 'unknown', applied: 'maybe' };
			}

			return target;
		},
	);
}
