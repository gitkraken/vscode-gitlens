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

type GraphQLValidationError = {
	message?: string;
	path?: string[];
	extensions?: { code?: string; fieldName?: string; typeName?: string };
};
const resourceAccessError =
	"The resource that you are attempting to access does not exist or you don't have permission to perform this action";
type DeletePermissionReply = {
	data?: {
		workItem?: { id?: string; userPermissions?: { deleteWorkItem?: boolean } } | null;
		input?: { inputFields?: { name?: string }[] };
		payload?: { fields?: { name?: string }[] };
	};
	errors?: GraphQLValidationError[];
};
type DeleteIssueReply = {
	data?: { workItemDelete?: { errors?: unknown; project?: { id?: string } } };
	errors?: GraphQLValidationError[];
};

function unsupportedDeleteSchema(errors: GraphQLValidationError[] | undefined): boolean {
	return (
		Array.isArray(errors) &&
		errors.length > 0 &&
		errors.every(error => {
			const details = error?.extensions;
			return (
				(details?.code === 'undefinedField' &&
					['workItem', 'deleteWorkItem', 'workItemDelete', 'project', 'id', 'errors'].includes(
						details.fieldName ?? '',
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
	let reply: DeletePermissionReply;
	try {
		reply = await transport.read<DeletePermissionReply>('/api/graphql', {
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

	if (unsupportedDeleteSchema(reply?.errors)) return { allowed: false, reason: 'unsupported' };
	if (reply?.data == null || reply.errors?.length) return { allowed: false, reason: 'unknown' };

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
	if (workItem == null) return { allowed: false, reason: 'forbidden' };
	if (workItem.id !== id) throw new GitLabWriteError('conflict');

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
			const reply = (await response.json()) as DeleteIssueReply;
			const payload = reply?.data?.workItemDelete;
			if (payload == null && unsupportedDeleteSchema(reply?.errors)) {
				return { ok: false, reason: 'unsupported' };
			}

			const [error] = Array.isArray(reply?.errors) ? reply.errors : [];
			if (
				payload == null &&
				reply?.errors?.length === 1 &&
				error?.path?.length === 1 &&
				error.path[0] === 'workItemDelete' &&
				error.message === resourceAccessError
			) {
				return { ok: false, reason: 'not-found' };
			}
			if (reply?.errors?.length || !Array.isArray(payload?.errors)) {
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
