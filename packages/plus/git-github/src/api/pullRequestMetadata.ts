import type { GitHubIssueMilestone, IssueWriteResult, MilestoneNode } from './issueWrites.js';
import { canTriage, toMilestone, validLabel, validMilestone } from './issueWrites.js';
import type { GitHubPullRequestWriteTarget, PullRequestNode, RepositoryNode } from './pullRequestWrites.js';
import { isCanonicalPullRequest, repositoryFields } from './pullRequestWrites.js';

type Assignee = { nodeId: string; login: string };
type Label = { nodeId: string; name: string };
export type PullRequestMetadata = {
	pullRequest: { nodeId: string; number: number; url: string; title: string; owner: string; repo: string };
	repositoryNodeId: string;
	assignees: Assignee[];
	otherAssigneeIds: string[];
	labels: Label[];
	milestone: GitHubIssueMilestone | null;
};

export type PullRequestMetadataChange =
	| { field: 'assignees'; action: 'add' | 'remove'; assignees: Assignee[] }
	| { field: 'labels'; action: 'add' | 'remove'; labels: Label[] }
	| { field: 'milestone'; milestone: GitHubIssueMilestone | null; previous: GitHubIssueMilestone | null };

type MetadataNode = Pick<PullRequestNode, 'id' | 'number' | 'url' | 'repository' | 'title'> & {
	__typename: string;
	viewerCanAssign?: boolean;
	viewerCanLabel: boolean;
	assignedActors: { totalCount: number; nodes: { __typename: string; id: string; login: string }[] };
	labels: {
		totalCount: number;
		nodes: { id: string; name: string; repository: { id: string } }[];
		pageInfo: { endCursor: string | null; hasNextPage: boolean };
	};
	milestone: MilestoneNode | null;
};

type Query = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
export type PullRequestMetadataApi = {
	read: (
		input: GitHubPullRequestWriteTarget,
		ids: string[],
		field?: PullRequestMetadataChange['field'],
	) => Promise<Result>;
	write: (id: string, change: PullRequestMetadataChange) => Promise<void>;
};
type Result =
	| Extract<IssueWriteResult, { ok: false }>
	| ({ ok: true; milestones: GitHubIssueMilestone[] } & PullRequestMetadata);

function canChange(
	repository: RepositoryNode,
	pr: MetadataNode,
	field: PullRequestMetadataChange['field'],
	enterprise: boolean,
): boolean | undefined {
	if (repository.isArchived !== false || repository.isLocked !== false || repository.isDisabled !== false) {
		return false;
	}

	if (field === 'assignees' && !enterprise) return pr.viewerCanAssign === true;
	if (field === 'labels') return pr.viewerCanLabel === true;

	return canTriage(repository.viewerPermission);
}

export async function readPullRequestMetadata(
	query: Query,
	input: GitHubPullRequestWriteTarget,
	milestoneIds: string[],
	field?: PullRequestMetadataChange['field'],
	installationOrigin?: string,
): Promise<Result> {
	const origin = installationOrigin ?? 'https://github.com';
	const { owner, repo, number, expectedNodeId } = input;
	const labels: Label[] = [];
	const cursors = new Set<string>();
	let cursor: string | null = null;
	let total: number | undefined;
	let repositoryId: string | undefined;
	const unknown = { ok: false, reason: 'unknown' } as const;
	const missing = { ok: false, reason: 'not-found' } as const;
	const milestoneFields = 'id number title repository { id }';
	for (;;) {
		const data: {
			repository: (RepositoryNode & { pullRequest: MetadataNode | null }) | null;
			nodes: MilestoneNode[];
		} = await query(
			`query PullRequestMetadata($owner:String!, $repo:String!, $number:Int!, $ids:[ID!]!, $cursor:String) {
				repository(owner:$owner, name:$repo, followRenames:false) {
					${repositoryFields}
					pullRequest(number:$number) {
						__typename id number url title repository { id owner { login } name }
						${
							installationOrigin == null
								? 'viewerCanAssign viewerCanLabel assignedActors(first:10) { totalCount nodes { __typename ... on Node { id } ... on User { login } } }'
								: 'viewerCanLabel assignedActors: assignees(first:10) { totalCount nodes { __typename id login } }'
						}
						labels(first:100, after:$cursor) { totalCount nodes { id name repository { id } } pageInfo { hasNextPage endCursor } }
						milestone { ${milestoneFields} }
					}
				}
				nodes(ids:$ids) { ... on Milestone { ${milestoneFields} } }
			}`,
			{ owner: owner, repo: repo, number: number, ids: milestoneIds, cursor: cursor },
		);
		const repository = data?.repository;
		const pr = repository?.pullRequest;
		if (
			!repository?.id ||
			!isCanonicalPullRequest(input, repository, pr, origin) ||
			pr.id !== expectedNodeId ||
			pr.url.toLowerCase() !== `${origin}/${owner}/${repo}/pull/${number}`.toLowerCase() ||
			(repositoryId !== undefined && repository.id !== repositoryId)
		) {
			return missing;
		}

		repositoryId = repository.id;
		if (field != null) {
			const permitted = canChange(repository, pr, field, installationOrigin != null);
			if (permitted === undefined && installationOrigin != null) return unknown;
			if (!permitted) return { ok: false, reason: 'forbidden' };
		}

		const page = pr.labels;
		total ??= page?.totalCount;
		if (
			!Array.isArray(page?.nodes) ||
			page.totalCount !== total ||
			!Number.isSafeInteger(total) ||
			typeof page.pageInfo?.hasNextPage !== 'boolean'
		) {
			return unknown;
		}

		for (const label of page.nodes) {
			if (!validLabel(label, repository.id)) return unknown;

			labels.push({ nodeId: label.id, name: label.name });
		}
		if (!page.pageInfo.hasNextPage) {
			if (labels.length !== total || new Set(labels.map(l => l.nodeId)).size !== total) return unknown;

			const actors = pr.assignedActors?.nodes;
			if (
				!Array.isArray(actors) ||
				actors.length !== pr.assignedActors.totalCount ||
				actors.some(actor => !actor?.id?.trim() || !actor.__typename) ||
				new Set(actors.map(actor => actor.id)).size !== actors.length
			) {
				return unknown;
			}

			const users = actors.filter(actor => actor.__typename === 'User');
			if (
				users.some(user => !user.login?.trim()) ||
				new Set(users.map(u => u.login.toLowerCase())).size !== users.length ||
				(pr.milestone !== null && !validMilestone(pr.milestone, repository.id))
			) {
				return unknown;
			}
			if (
				!Array.isArray(data.nodes) ||
				data.nodes.length !== milestoneIds.length ||
				data.nodes.some((node, i) => !validMilestone(node, repository.id) || node.id !== milestoneIds[i])
			) {
				return missing;
			}

			return {
				ok: true,
				repositoryNodeId: repository.id,
				pullRequest: {
					nodeId: pr.id,
					owner: repository.owner.login,
					repo: repository.name,
					number: number,
					url: pr.url,
					title: pr.title,
				},
				labels: labels,
				assignees: users.map(user => ({ login: user.login, nodeId: user.id })),
				otherAssigneeIds: actors.filter(actor => actor.__typename !== 'User').map(actor => actor.id),
				milestone: pr.milestone === null ? null : toMilestone(pr.milestone),
				milestones: data.nodes.map(toMilestone),
			};
		}

		cursor = page.pageInfo.endCursor;
		if (!cursor || cursors.has(cursor) || !page.nodes.length || labels.length >= total) return unknown;

		cursors.add(cursor);
	}
}

export async function changePullRequestMetadata(
	mutate: Query,
	id: string,
	change: PullRequestMetadataChange,
): Promise<void> {
	if (change.field === 'milestone') {
		await mutate(
			`mutation SetPullRequestMilestone($id:ID!, $milestone:ID) {
			updatePullRequest(input:{pullRequestId:$id, milestoneId:$milestone}) { pullRequest { id } }
		}`,
			{ id: id, milestone: change.milestone?.nodeId ?? null },
		);
		return;
	}

	const add = change.action === 'add';
	const labels = change.field === 'labels';
	const operation = labels
		? add
			? 'addLabelsToLabelable'
			: 'removeLabelsFromLabelable'
		: add
			? 'addAssigneesToAssignable'
			: 'removeAssigneesFromAssignable';
	const target = labels ? 'labelable' : 'assignable';
	const ids = labels ? 'labelIds' : 'assigneeIds';
	await mutate(
		`mutation ChangePullRequestMetadata($id:ID!, $ids:[ID!]!) {
		${operation}(input:{${target}Id:$id, ${ids}:$ids}) { ${target} { ... on PullRequest { id } } }
	}`,
		{ id: id, ids: (labels ? change.labels : change.assignees).map(item => item.nodeId) },
	);
}
