import type {
	GitHubGetIssueClonePrefillInput,
	GitHubIssueClonePrefillResult,
} from '@gitkraken/provider-apis/providers';
import type { RequestParameters } from '@octokit/types';
import { areEqual } from '@gitlens/utils/object.js';
import type { GitHubIssueWrite, IssueWriteResult } from './issueWrites.js';

export type GitHubIssueCloneSelection = {
	prefill: Extract<GitHubIssueClonePrefillResult, { ok: true }>;
	labelIds?: string[];
	assigneeIds?: string[];
	issueTypeId?: string;
	milestoneId?: string;
	projectV2Ids?: string[];
};

export type ReadIssueClone = (input: GitHubGetIssueClonePrefillInput) => Promise<GitHubIssueClonePrefillResult>;

export type GitHubIssueCloneMetadata = {
	field: keyof GitHubIssueCloneSelection['prefill']['eligible'];
	nodeId: string;
	status: 'applied' | 'omitted' | 'unverified';
};

const fields = ['labels', 'assignees', 'types', 'milestones', 'projects'] as const;

function selections(clone: GitHubIssueCloneSelection) {
	return {
		labels: clone.labelIds ?? [],
		assignees: clone.assigneeIds ?? [],
		types: clone.issueTypeId === undefined ? [] : [clone.issueTypeId],
		milestones: clone.milestoneId === undefined ? [] : [clone.milestoneId],
		projects: clone.projectV2Ids ?? [],
	};
}

export async function resolveIssueClone(
	input: Extract<GitHubIssueWrite, { clone: GitHubIssueCloneSelection }>,
	read: ReadIssueClone | undefined,
): Promise<
	{ ok: true; variables: Record<string, string | string[] | undefined> } | Extract<IssueWriteResult, { ok: false }>
> {
	const { clone, owner, repo } = input;
	const { source } = clone.prefill;
	const invalid = { ok: false, reason: 'invalid-input', mutationDispatched: false } as const;
	if (
		!read ||
		!source?.nodeId ||
		!clone.prefill.destination?.repositoryId ||
		clone.labelIds === null ||
		clone.assigneeIds === null ||
		clone.projectV2Ids === null
	) {
		return invalid;
	}

	const current = await read({
		source: { owner: source.owner, repo: source.repo, number: source.number, expectedNodeId: source.nodeId },
		destination: { owner: owner, repo: repo, expectedNodeId: clone.prefill.destination.repositoryId },
	});
	if (!current.ok) {
		return current.reason === 'conflict'
			? invalid
			: { ok: false, reason: current.reason, mutationDispatched: false };
	}

	if (!areEqual(current, clone.prefill)) return invalid;

	const selected = selections(clone);
	for (const field of fields) {
		const ids = selected[field];
		if (
			!Array.isArray(ids) ||
			new Set(ids).size !== ids.length ||
			[...ids].some(id => !current.eligible[field].some(item => item.nodeId === id))
		) {
			return invalid;
		}
	}

	return {
		ok: true,
		variables: {
			repositoryId: current.destination.repositoryId,
			title: input.title ?? current.source.title,
			body: input.body ?? current.source.body,
			labelIds: clone.labelIds,
			assigneeIds: clone.assigneeIds,
			issueTypeId: clone.issueTypeId,
			milestoneId: clone.milestoneId,
			projectV2Ids: clone.projectV2Ids,
		},
	};
}

type Node = { id: string };
type Page<T> = { totalCount: number; nodes: T[] };
type Readback = Node & {
	url: string;
	repository: Node;
	labels?: Page<Node>;
	assignees?: Page<Node>;
	issueType?: Node | null;
	milestone?: Node | null;
	projectItems?: Page<{ project: Node }>;
};

function hasId(node: Node | undefined): node is Node {
	return typeof node?.id === 'string' && node.id.trim().length > 0;
}

function pageIds(page: Page<Node> | undefined): string[] | undefined {
	if (!page || !Array.isArray(page.nodes) || page.totalCount !== page.nodes.length) return undefined;

	const ids = new Set<string>();
	for (const node of page.nodes) {
		if (!hasId(node) || ids.has(node.id)) return undefined;

		ids.add(node.id);
	}
	return [...ids];
}

function singleId(node: Node | null | undefined): string[] | undefined {
	return node === null ? [] : hasId(node) ? [node.id] : undefined;
}

export async function verifyCloneMetadata(
	clone: GitHubIssueCloneSelection,
	issue: Extract<IssueWriteResult, { ok: true }>['issue'],
	graphql: <T>(query: string, variables: RequestParameters) => Promise<T | undefined>,
	isSessionCurrent?: () => Promise<boolean>,
): Promise<GitHubIssueCloneMetadata[]> {
	const selected = selections(clone);
	const metadata: GitHubIssueCloneMetadata[] = [];
	for (const field of fields) {
		for (const nodeId of selected[field]) {
			metadata.push({ field: field, nodeId: nodeId, status: 'unverified' });
		}
	}
	if (!metadata.length) return metadata;

	try {
		if (isSessionCurrent && !(await isSessionCurrent())) return metadata;

		const result = await graphql<{ node: Readback | null }>(
			`query VerifyIssueClone($id: ID!) {
				node(id: $id) { ... on Issue {
					id url repository { id }
					${selected.labels.length ? 'labels(first:100) { totalCount nodes { id } }' : ''}
					${selected.assignees.length ? 'assignees(first:100) { totalCount nodes { id } }' : ''}
					${selected.types.length ? 'issueType { id }' : ''}
					${selected.milestones.length ? 'milestone { id }' : ''}
					${selected.projects.length ? 'projectItems(first:100, includeArchived:true) { totalCount nodes { project { id } } }' : ''}
				} }
			}`,
			{ id: issue.nodeId },
		);
		const node = result?.node;
		if (
			node?.id !== issue.nodeId ||
			node.url !== issue.url ||
			node.repository?.id !== clone.prefill.destination.repositoryId
		) {
			return metadata;
		}

		const actual = {
			labels: pageIds(node.labels),
			assignees: pageIds(node.assignees),
			types: singleId(node.issueType),
			milestones: singleId(node.milestone),
			projects: Array.isArray(node.projectItems?.nodes)
				? pageIds({
						totalCount: node.projectItems.totalCount,
						nodes: node.projectItems.nodes.map(item => item?.project),
					})
				: undefined,
		};
		for (const entry of metadata) {
			const ids = actual[entry.field];
			if (ids) {
				entry.status = ids.includes(entry.nodeId) ? 'applied' : 'omitted';
			}
		}
	} catch {
		return metadata;
	}
	return metadata;
}
