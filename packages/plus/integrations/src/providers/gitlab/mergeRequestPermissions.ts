import type { GitLabMergeRequestReceipt } from '../../models/gitlabMergeRequestWrites.js';
import type { GitLabWriteProject, GitLabWriteTransport } from './writeTransport.js';

type MergeRequestPermissionFields = {
	id?: string;
	autoMergeEnabled?: unknown;
	availableAutoMergeStrategies?: unknown;
	squashOnMerge?: unknown;
	squashReadOnly?: unknown;
	sourceProject?: { id?: unknown } | null;
	targetProject?: { id?: unknown } | null;
	sourceBranch?: unknown;
	targetBranch?: unknown;
	diffHeadSha?: unknown;
	userPermissions?: { updateMergeRequest?: unknown; canMerge?: unknown };
};

type MergeRequestPermissions = {
	project?: {
		id?: string;
		maxAccessLevel?: { integerValue?: unknown };
		mergeRequest?: MergeRequestPermissionFields | null;
	};
};
function permissionsQuery(fields: string): string {
	return `query MergeRequestWritePermissions($path: ID!, $iid: String!) {
	project(fullPath: $path) {
		id
		maxAccessLevel { integerValue }
		mergeRequest(iid: $iid) {
			id
			autoMergeEnabled
			availableAutoMergeStrategies
			squashOnMerge
			${fields}
			userPermissions { updateMergeRequest canMerge }
		}
	}
}`;
}

export function readMergeRequestPermissions(
	transport: GitLabWriteTransport,
	project: GitLabWriteProject,
	iid: string,
	checkRefs: boolean,
): Promise<MergeRequestPermissions> {
	const refs = checkRefs ? 'sourceProject { id } targetProject { id } sourceBranch targetBranch diffHeadSha' : '';
	return transport.readGraphQL<MergeRequestPermissions>(
		permissionsQuery(`squashReadOnly ${refs}`),
		{ path: project.fullPath, iid: iid },
		{ project: project },
		transport.selfManaged
			? {
					query: permissionsQuery(refs),
					typeName: 'MergeRequest',
					fieldName: 'squashReadOnly',
				}
			: undefined,
	);
}

export function changedMergeRequestRef(
	permissions: MergeRequestPermissionFields,
	mergeRequest: GitLabMergeRequestReceipt,
): 'source-changed' | 'target-changed' | undefined {
	if (
		mergeRequest.sourceProjectId == null ||
		permissions.sourceProject?.id !== `gid://gitlab/Project/${mergeRequest.sourceProjectId}` ||
		permissions.sourceBranch !== mergeRequest.sourceBranch ||
		typeof permissions.diffHeadSha !== 'string' ||
		permissions.diffHeadSha.toLowerCase() !== mergeRequest.sourceSha?.toLowerCase()
	) {
		return 'source-changed';
	}

	return permissions.targetProject?.id !== `gid://gitlab/Project/${mergeRequest.targetProjectId}` ||
		permissions.targetBranch !== mergeRequest.targetBranch
		? 'target-changed'
		: undefined;
}
