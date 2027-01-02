import { GraphqlResponseError } from '@octokit/graphql';
import { RequestError } from '@octokit/request-error';
import type { RequestParameters } from '@octokit/types';
import { RequestRateLimitError } from '@gitlens/git/errors.js';
import type { GitHubIssueCloneMetadata, GitHubIssueCloneSelection, ReadIssueClone } from './issueClone.js';
import { resolveIssueClone, verifyCloneMetadata } from './issueClone.js';
import type { GitHubIssueTemplateSelection } from './issueTemplates.js';
import { readGitHubIssueTemplates } from './issueTemplates.js';

type GitHubIssueWriteTarget = { owner: string; repo: string };

export type GitHubIssueAddress = GitHubIssueWriteTarget & { number: number; expectedNodeId?: string };
export type GitHubIssueDelete = GitHubIssueAddress & { expectedNodeId: string };

export type GitHubIssueWrite =
	| (GitHubIssueWriteTarget & { action: 'create'; body?: string } & (
				| { title: string; template?: undefined; clone?: undefined }
				| { title?: string; template: GitHubIssueTemplateSelection; clone?: undefined }
				| { title?: string; template?: undefined; clone: GitHubIssueCloneSelection }
			))
	| (GitHubIssueDelete &
			(
				| { action: 'edit'; title?: string; body?: string }
				| { action: 'set-state'; state: 'open' }
				| { action: 'set-state'; state: 'closed'; reason: 'completed' | 'not_planned' }
			));

export type IssueWriteResult =
	| {
			ok: true;
			issue: {
				owner: string;
				repo: string;
				number: number;
				nodeId: string;
				url: string;
				title: string;
				body: string;
				state: 'open' | 'closed';
			};
			metadata?: GitHubIssueCloneMetadata[];
			deletedFromDifferentRepository?: true;
	  }
	| {
			ok: false;
			reason:
				| 'unsupported'
				| 'no-connection'
				| 'forbidden'
				| 'not-found'
				| 'invalid-input'
				| 'rate-limit'
				| 'unknown';
			/** An unconfirmed result that failed before the mutation could be sent. */
			mutationDispatched?: false;
	  };

export type GitHubIssueMutation =
	| GitHubIssueWrite
	| (GitHubIssueDelete & { action: 'delete' })
	| (GitHubIssueDelete & { action: 'resolve'; intent?: 'delete' });
type GraphqlRequest = <T>(query: string, variables: RequestParameters, intent?: 'mutation') => Promise<T | undefined>;

const issueFields = `
	id number url title body state
	repository { id owner { login } name }
`;

type IssueNode = {
	id: string;
	number: number;
	url: string;
	title: string;
	body: string;
	state: 'OPEN' | 'CLOSED';
	repository: { id: string; owner: { login: string }; name: string };
};

type RepositoryNode = {
	id: string;
	hasIssuesEnabled: boolean;
	isArchived: boolean;
};

type LabelNode = { id: string; name: string; repository: { id: string } };

type WriteTarget = {
	repository: RepositoryNode | null;
	node?:
		| (IssueNode & {
				__typename: string;
				viewerCanDelete?: boolean;
				viewerCanAssign?: boolean;
				triageRepository?: { viewerPermission: string | null };
				viewerCanType?: boolean;
				fieldRepository?: { viewerPermission: string | null; owner: { __typename: string; id: string } };
				issueType?: { id: string; name: string } | null;
				viewerCanLabel?: boolean;
				labels?: {
					totalCount: number;
					nodes: LabelNode[];
					pageInfo: { hasNextPage: boolean; endCursor: string | null };
				};
				assignees?: { nodes: { id: string; login: string }[]; totalCount: number };
		  })
		| null;
};

export function isGitHubIssueRepository(input: GitHubIssueWriteTarget): boolean {
	return (
		typeof input.owner === 'string' &&
		/^[a-z\d_-]+$/i.test(input.owner) &&
		typeof input.repo === 'string' &&
		/^[a-z\d._-]+$/i.test(input.repo) &&
		input.repo !== '.' &&
		input.repo !== '..'
	);
}

export function isValidGitHubIssueAddress(input: GitHubIssueAddress): boolean {
	return (
		isGitHubIssueRepository(input) &&
		Number.isInteger(input.number) &&
		input.number > 0 &&
		input.number <= 2147483647 &&
		(input.expectedNodeId === undefined ||
			(typeof input.expectedNodeId === 'string' && input.expectedNodeId.trim().length > 0))
	);
}

export function isValidGitHubIssueMutation(input: GitHubIssueMutation): boolean {
	if (
		input.action === 'create'
			? !isGitHubIssueRepository(input)
			: input.expectedNodeId === undefined || !isValidGitHubIssueAddress(input)
	) {
		return false;
	}

	switch (input.action) {
		case 'create':
			if (input.clone !== undefined) {
				return (
					input.template === undefined &&
					input.clone?.prefill?.ok === true &&
					isIssueTitle(input.title ?? input.clone.prefill.source?.title) &&
					(input.title === undefined || isIssueTitle(input.title)) &&
					(input.body === undefined || typeof input.body === 'string')
				);
			}

			return (
				(input.body === undefined || typeof input.body === 'string') &&
				(input.template === undefined
					? isIssueTitle(input.title)
					: typeof input.template?.id === 'string' &&
						/^[a-f0-9]{64}$/.test(input.template.id) &&
						(input.template.expectedViewerId === undefined ||
							(typeof input.template.expectedViewerId === 'string' &&
								input.template.expectedViewerId.trim().length > 0)) &&
						isIssueTitle(input.template.reviewedTitle) &&
						typeof input.template.reviewedBody === 'string' &&
						(input.title === undefined || isIssueTitle(input.title)))
			);
		case 'edit':
			return (
				(input.title !== undefined || input.body !== undefined) &&
				(input.title === undefined || isIssueTitle(input.title)) &&
				(input.body === undefined || typeof input.body === 'string')
			);
		case 'set-state':
			return (
				input.state === 'open' ||
				(input.state === 'closed' && (input.reason === 'completed' || input.reason === 'not_planned'))
			);
		case 'delete':
			return true;
		case 'resolve':
			return input.intent === undefined || input.intent === 'delete';
		default:
			return false;
	}
}

function isIssueTitle(title: unknown): title is string {
	return typeof title === 'string' && title.trim().length > 0;
}

export function hasPartialMutationError(ex: unknown): boolean {
	return ex instanceof GraphqlResponseError && ex.errors?.some(error => (error.path?.length ?? 0) > 1) === true;
}

export function issueWriteFailure(ex: unknown): Extract<IssueWriteResult, { ok: false }> {
	if (RequestRateLimitError.is(ex)) return { ok: false, reason: 'rate-limit' };

	if (ex instanceof GraphqlResponseError) {
		if (ex.errors?.some(error => error.type === 'RATE_LIMIT' || error.type === 'RATE_LIMITED')) {
			return { ok: false, reason: 'rate-limit' };
		}

		switch (ex.errors?.[0]?.type) {
			case 'NOT_FOUND':
				return { ok: false, reason: 'not-found' };
			case 'FORBIDDEN':
			case 'INSUFFICIENT_SCOPES':
				return { ok: false, reason: 'forbidden' };
			case 'BAD_USER_INPUT':
			case 'UNPROCESSABLE':
				return { ok: false, reason: 'invalid-input' };
		}
	}

	if (ex instanceof RequestError) {
		switch (ex.status) {
			case 400:
			case 422:
				return { ok: false, reason: 'invalid-input' };
			case 401:
				return { ok: false, reason: 'no-connection' };
			case 403:
				return {
					ok: false,
					reason:
						ex.response?.headers['retry-after'] != null || ex.message.toLowerCase().includes('rate limit')
							? 'rate-limit'
							: 'forbidden',
				};
			case 404:
			case 410:
				return { ok: false, reason: 'not-found' };
			case 429:
				return { ok: false, reason: 'rate-limit' };
		}
	}

	return { ok: false, reason: 'unknown' };
}

async function readIssueTarget(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	extraFields: string,
	labelCursor?: string,
) {
	const { owner, repo, expectedNodeId } = input;
	const fields = `__typename ... on Issue { ${issueFields} ${extraFields} }`;
	if (expectedNodeId === undefined) {
		const result = await graphql<{ repository: (RepositoryNode & { issue: WriteTarget['node'] }) | null }>(
			`query IssueByNumber($owner: String!, $repo: String!, $number: Int!) {
				repository(owner: $owner, name: $repo, followRenames: false) {
					id hasIssuesEnabled isArchived
					issue(number: $number) { ${fields} }
				}
			}`,
			{ owner: owner, repo: repo, number: input.number },
		);
		return { repository: result?.repository ?? null, node: result?.repository?.issue };
	}

	return graphql<WriteTarget>(
		`query IssueWriteTarget($owner: String!, $repo: String!, $expectedNodeId: ID!${labelCursor == null ? '' : ', $labelCursor: String!'}) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				id hasIssuesEnabled isArchived
			}
			node(id: $expectedNodeId) { ${fields} }
		}`,
		{
			owner: owner,
			repo: repo,
			expectedNodeId: expectedNodeId,
			...(labelCursor != null && { labelCursor: labelCursor }),
		},
	);
}

function matchIssue(target: WriteTarget | undefined, input: GitHubIssueAddress, origin?: string) {
	const { owner, repo } = input;
	const issue = target?.node;
	const repository = target?.repository;
	if (
		repository == null ||
		issue?.__typename !== 'Issue' ||
		!isGitHubWriteUrlOnInstallation(issue.url, origin) ||
		issue.number !== input.number ||
		issue.repository.id !== repository.id ||
		issue.repository.owner.login.toLowerCase() !== owner.toLowerCase() ||
		issue.repository.name.toLowerCase() !== repo.toLowerCase()
	) {
		return undefined;
	}

	return issue;
}

export function canTriage(permission: string | null | undefined): boolean | undefined {
	if (permission === undefined) return undefined;

	return ['TRIAGE', 'MODERATE', 'WRITE', 'MAINTAIN', 'ADMIN'].includes(permission ?? '');
}

function checkIssueTarget(target: WriteTarget | undefined, input: GitHubIssueAddress, origin = 'https://github.com') {
	const issue = matchIssue(target, input, origin);
	if (
		issue == null ||
		(input.expectedNodeId != null && input.expectedNodeId !== issue.id) ||
		target?.repository == null ||
		issue.url.toLowerCase() !== `${origin}/${input.owner}/${input.repo}/issues/${input.number}`.toLowerCase()
	) {
		return { ok: false, reason: 'not-found' } as const;
	}

	if (target.repository.isArchived) return { ok: false, reason: 'forbidden' } as const;
	if (!target.repository.hasIssuesEnabled) return { ok: false, reason: 'unsupported' } as const;

	return { ok: true, issue: issue } as const;
}

export type GitHubIssueAssigneeTarget =
	| {
			ok: true;
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			repositoryNodeId: string;
			assignees: { login: string; nodeId: string }[];
	  }
	| Extract<IssueWriteResult, { ok: false }>;

export async function readGitHubIssueAssignees(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	checkPermission: boolean,
	origin?: string,
): Promise<GitHubIssueAssigneeTarget> {
	const target = await readIssueTarget(
		graphql,
		input,
		`${checkPermission ? (origin == null ? 'viewerCanAssign' : 'triageRepository: repository { viewerPermission }') : ''} assignees(first: 10) { totalCount nodes { id login } }`,
	);
	const checked = checkIssueTarget(target, input, origin);
	if (!checked.ok) return checked;

	const { issue } = checked;
	const permitted = origin == null ? issue.viewerCanAssign : canTriage(issue.triageRepository?.viewerPermission);
	if (checkPermission && permitted !== true) {
		return { ok: false, reason: permitted === false ? 'forbidden' : 'unknown' };
	}

	const current = issue.assignees;
	if (
		typeof issue.id !== 'string' ||
		!issue.id.trim() ||
		typeof issue.repository.id !== 'string' ||
		!issue.repository.id.trim() ||
		!Array.isArray(current?.nodes) ||
		current.nodes.length !== current.totalCount ||
		current.nodes.some(
			user =>
				typeof user?.id !== 'string' || !user.id.trim() || typeof user.login !== 'string' || !user.login.trim(),
		) ||
		new Set(current.nodes.map(user => user.id)).size !== current.totalCount ||
		new Set(current.nodes.map(user => user.login.toLowerCase())).size !== current.totalCount
	) {
		return { ok: false, reason: 'unknown' };
	}

	return {
		ok: true,
		issue: toIssueWriteResult(issue).issue,
		repositoryNodeId: issue.repository.id,
		assignees: current.nodes.map(user => ({ login: user.login, nodeId: user.id })),
	};
}

async function resolveCreateTarget(graphql: GraphqlRequest, input: Extract<GitHubIssueWrite, { action: 'create' }>) {
	const { owner, repo, template } = input;
	if (template === undefined) {
		const target = await graphql<WriteTarget>(
			`
				query IssueCreateTarget($owner: String!, $repo: String!) {
					repository(owner: $owner, name: $repo, followRenames: false) {
						id
						hasIssuesEnabled
						isArchived
					}
				}
			`,
			{ owner: owner, repo: repo },
		);
		const repository = target?.repository;
		if (repository == null) return { ok: false, reason: 'not-found' } as const;
		if (repository.isArchived) return { ok: false, reason: 'forbidden' } as const;
		if (!repository.hasIssuesEnabled) return { ok: false, reason: 'unsupported' } as const;

		return { ok: true, variables: { repositoryId: repository.id, title: input.title, body: input.body } } as const;
	}

	const result = await readGitHubIssueTemplates(graphql, input);
	if (!result.ok) return { ...result, mutationDispatched: false as const };
	if (template.expectedViewerId !== undefined && template.expectedViewerId !== result.viewerId) {
		return { ok: false, reason: 'no-connection', mutationDispatched: false } as const;
	}

	const current = result.templates.find(t => t.kind === 'markdown' && t.id === template.id);
	if (current?.kind !== 'markdown') return { ok: false, reason: 'not-found', mutationDispatched: false } as const;

	const title = input.title ?? current.title;
	const body = input.body ?? current.body ?? '';
	if (!isIssueTitle(title) || title !== template.reviewedTitle || body !== template.reviewedBody) {
		return { ok: false, reason: 'invalid-input', mutationDispatched: false } as const;
	}

	return { ok: true, variables: { repositoryId: result.repositoryId, title: title, body: body } } as const;
}

export async function mutateGitHubIssue(
	input: GitHubIssueMutation,
	graphql: GraphqlRequest,
	{
		origin,
		isSessionCurrent,
		readClone,
	}: { origin?: string; isSessionCurrent?: () => Promise<boolean>; readClone?: ReadIssueClone },
): Promise<IssueWriteResult> {
	let dispatched = false;
	const mutate: GraphqlRequest = (query, variables) => {
		dispatched = true;
		return graphql(query, variables, 'mutation');
	};
	try {
		if (input.action === 'create') {
			const target =
				input.clone !== undefined
					? await resolveIssueClone(input, readClone)
					: await resolveCreateTarget(graphql, input);
			if (!target.ok) return target;

			if (isSessionCurrent != null && !(await isSessionCurrent())) {
				return {
					ok: false,
					reason: 'no-connection',
					...((input.template ?? input.clone) && { mutationDispatched: false as const }),
				};
			}

			const result = await writeIssue(
				mutate,
				'createIssue',
				'CreateIssueInput',
				target.variables,
				origin,
				(input.template ?? input.clone) ? input : undefined,
			);
			if (!result.ok || !input.clone) return result;

			const source = input.clone.prefill.source;
			if (result.issue.nodeId === source.nodeId || result.issue.url.toLowerCase() === source.url.toLowerCase()) {
				return { ok: false, reason: 'unknown' };
			}

			return {
				...result,
				metadata: await verifyCloneMetadata(input.clone, result.issue, graphql, isSessionCurrent),
			};
		}

		const checkDelete = input.action === 'delete' || (input.action === 'resolve' && input.intent === 'delete');
		const target = await readIssueTarget(graphql, input, checkDelete ? 'viewerCanDelete' : '');
		const repository = target?.repository;
		if (repository == null) return { ok: false, reason: 'not-found' };
		if (repository.isArchived) return { ok: false, reason: 'forbidden' };
		if (!repository.hasIssuesEnabled) return { ok: false, reason: 'unsupported' };

		const issue = matchIssue(target, input, origin);
		if (issue == null) return { ok: false, reason: 'not-found' };

		if (checkDelete && issue.viewerCanDelete !== true) return { ok: false, reason: 'forbidden' };

		if (input.action === 'resolve') return toIssueWriteResult(issue);

		if (isSessionCurrent != null && !(await isSessionCurrent())) {
			return { ok: false, reason: 'no-connection' };
		}

		switch (input.action) {
			case 'edit':
				return await writeIssue(
					mutate,
					'updateIssue',
					'UpdateIssueInput',
					{
						id: issue.id,
						title: input.title,
						body: input.body,
					},
					origin,
				);
			case 'set-state':
				return input.state === 'open'
					? await writeIssue(mutate, 'reopenIssue', 'ReopenIssueInput', { issueId: issue.id }, origin)
					: await writeIssue(
							mutate,
							'closeIssue',
							'CloseIssueInput',
							{
								issueId: issue.id,
								stateReason: input.reason === 'completed' ? 'COMPLETED' : 'NOT_PLANNED',
							},
							origin,
						);
			case 'delete': {
				const result = await mutate<{ deleteIssue: { repository: { id: string } | null } | null }>(
					`
						mutation DeleteIssue($issueId: ID!) {
							deleteIssue(input: { issueId: $issueId }) {
								repository {
									id
								}
							}
						}
					`,
					{ issueId: issue.id },
				);
				const deletedRepositoryId = result?.deleteIssue?.repository?.id;
				return typeof deletedRepositoryId === 'string' && deletedRepositoryId.length > 0
					? toIssueWriteResult(issue, deletedRepositoryId !== repository.id)
					: { ok: false, reason: 'unknown' };
			}
		}
	} catch (ex) {
		if (
			origin != null &&
			ex instanceof GraphqlResponseError &&
			ex.data == null &&
			ex.errors?.some(error => {
				const code: unknown = error.extensions?.code;
				return (
					code === 'undefinedField' || code === 'argumentNotAccepted' || code === 'variableRequiresValidType'
				);
			})
		) {
			return { ok: false, reason: 'unsupported' };
		}

		if (dispatched && hasPartialMutationError(ex)) {
			return { ok: false, reason: 'unknown' };
		}

		const failure = issueWriteFailure(ex);
		return !dispatched &&
			((origin != null && failure.reason === 'unknown') ||
				(input.action === 'create' && (input.template !== undefined || input.clone !== undefined)))
			? { ...failure, mutationDispatched: false }
			: failure;
	}
}

async function writeIssue(
	graphql: GraphqlRequest,
	mutation: 'createIssue' | 'updateIssue' | 'closeIssue' | 'reopenIssue',
	inputType: string,
	input: Record<string, string | string[] | undefined>,
	origin: string | undefined,
	createTarget?: GitHubIssueWriteTarget,
): Promise<IssueWriteResult> {
	const result = await graphql<{ change: { issue: IssueNode | null } | null }>(
		`mutation WriteIssue($input: ${inputType}!) {
			change: ${mutation}(input: $input) { issue { ${issueFields} } }
		}`,
		{ input: input },
	);
	const issue = result?.change?.issue;
	if (
		createTarget !== undefined &&
		(issue?.repository?.id !== input.repositoryId ||
			issue?.repository?.owner?.login?.toLowerCase() !== createTarget.owner.toLowerCase() ||
			issue.repository.name?.toLowerCase() !== createTarget.repo.toLowerCase() ||
			typeof issue?.id !== 'string' ||
			!issue.id.trim() ||
			!Number.isSafeInteger(issue.number) ||
			issue.number <= 0 ||
			typeof issue.title !== 'string' ||
			typeof issue.body !== 'string' ||
			(issue.state !== 'OPEN' && issue.state !== 'CLOSED') ||
			issue.url !==
				`https://github.com/${issue.repository.owner.login}/${issue.repository.name}/issues/${issue.number}`)
	) {
		return { ok: false, reason: 'unknown' };
	}

	return issue != null && isGitHubWriteUrlOnInstallation(issue.url, origin)
		? toIssueWriteResult(issue)
		: { ok: false, reason: 'unknown' };
}

export function isGitHubWriteUrlOnInstallation(value: unknown, origin: string | undefined): boolean {
	if (origin == null) return true;

	const url = typeof value === 'string' ? URL.parse(value) : null;
	return (
		url?.origin === origin &&
		(url.protocol === 'https:' || url.protocol === 'http:') &&
		!url.username &&
		!url.password
	);
}

function toIssueWriteResult(
	issue: IssueNode,
	deletedFromDifferentRepository = false,
): Extract<IssueWriteResult, { ok: true }> {
	return {
		ok: true,
		...(deletedFromDifferentRepository && { deletedFromDifferentRepository: true }),
		issue: {
			owner: issue.repository.owner.login,
			repo: issue.repository.name,
			number: issue.number,
			nodeId: issue.id,
			url: issue.url,
			title: issue.title,
			body: issue.body,
			state: issue.state === 'CLOSED' ? 'closed' : 'open',
		},
	};
}

type IssueLabel = { name: string; nodeId: string };
type Failure = Extract<IssueWriteResult, { ok: false }>;

export type GitHubRepositoryLabels = { ok: true; repositoryNodeId: string; labels: IssueLabel[] } | Failure;

export type GitHubIssueLabelTarget =
	| (Extract<GitHubRepositoryLabels, { ok: true }> & { issue: Extract<IssueWriteResult, { ok: true }>['issue'] })
	| Failure;

export function validLabel(label: LabelNode, repositoryId: string): boolean {
	return Boolean(
		label?.repository?.id === repositoryId &&
		typeof label.id === 'string' &&
		label.id.trim() &&
		typeof label.name === 'string' &&
		label.name.trim(),
	);
}

export async function readGitHubRepositoryLabels(
	graphql: GraphqlRequest,
	{ owner, repo }: GitHubIssueWriteTarget,
	ids: string[],
): Promise<GitHubRepositoryLabels> {
	const result = await graphql<{ repository: { id: string } | null; nodes: LabelNode[] }>(
		`
			query RepositoryLabelsById($owner: String!, $repo: String!, $ids: [ID!]!) {
				repository(owner: $owner, name: $repo, followRenames: false) {
					id
				}
				nodes(ids: $ids) {
					... on Label {
						id
						name
						repository {
							id
						}
					}
				}
			}
		`,
		{ owner: owner, repo: repo, ids: ids },
	);
	const id = result?.repository?.id;
	if (!id) return { ok: false, reason: 'not-found' };
	if (!Array.isArray(result.nodes) || result.nodes.length !== ids.length) return { ok: false, reason: 'unknown' };
	if (result.nodes.some((label, i) => !validLabel(label, id) || label.id !== ids[i])) {
		return { ok: false, reason: 'not-found' };
	}

	return {
		ok: true,
		repositoryNodeId: id,
		labels: result.nodes.map(label => ({ name: label.name, nodeId: label.id })),
	};
}

export async function readGitHubIssueLabels(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	checkPermission: boolean,
	origin?: string,
): Promise<GitHubIssueLabelTarget> {
	const labels: IssueLabel[] = [];
	const cursors = new Set<string>();
	const unknown = { ok: false, reason: 'unknown' } as const;
	let cursor: string | undefined;
	let total: number | undefined;
	let repositoryId: string | undefined;
	for (;;) {
		const target = await readIssueTarget(
			graphql,
			input,
			`${checkPermission ? 'viewerCanLabel' : ''} labels(first: 100${cursor == null ? '' : ', after: $labelCursor'}) {
				totalCount nodes { id name repository { id } } pageInfo { hasNextPage endCursor }
			}`,
			cursor,
		);
		const checked = checkIssueTarget(target, input, origin);
		if (!checked.ok) return checked;

		const { issue } = checked;
		if (checkPermission && issue.viewerCanLabel !== true) {
			return { ok: false, reason: issue.viewerCanLabel === false ? 'forbidden' : 'unknown' };
		}

		const page = issue.labels;
		if (!issue.id?.trim() || !issue.repository.id?.trim() || !Array.isArray(page?.nodes)) return unknown;

		repositoryId ??= issue.repository.id;
		total ??= page.totalCount;
		if (repositoryId !== issue.repository.id || total !== page.totalCount || !Number.isSafeInteger(total)) {
			return unknown;
		}

		for (const label of page.nodes) {
			if (!validLabel(label, repositoryId)) return unknown;

			labels.push({ name: label.name, nodeId: label.id });
		}

		if (page.pageInfo?.hasNextPage === false) {
			if (labels.length !== total || new Set(labels.map(label => label.nodeId)).size !== total) return unknown;

			return { ok: true, issue: toIssueWriteResult(issue).issue, repositoryNodeId: repositoryId, labels: labels };
		}

		const next = page.pageInfo?.endCursor;
		if (!page.pageInfo?.hasNextPage || !page.nodes.length || labels.length >= total || !next || cursors.has(next)) {
			return unknown;
		}

		cursors.add(next);
		cursor = next;
		input = { ...input, expectedNodeId: issue.id };
	}
}

export type MilestoneNode = { id: string; number: number; title: string; repository: { id: string } };
export type GitHubIssueMilestone = { nodeId: string; number: number; title: string };
export type GitHubIssueMilestoneTarget =
	| {
			ok: true;
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			repositoryNodeId: string;
			current: GitHubIssueMilestone | null;
			milestones: GitHubIssueMilestone[];
	  }
	| Failure;

export function validMilestone(node: MilestoneNode, repositoryId: string): boolean {
	return (
		node?.repository?.id === repositoryId &&
		typeof node.id === 'string' &&
		Boolean(node.id.trim()) &&
		typeof node.title === 'string' &&
		Boolean(node.title.trim()) &&
		Number.isSafeInteger(node.number) &&
		node.number > 0
	);
}

export function toMilestone(node: MilestoneNode): GitHubIssueMilestone {
	return { nodeId: node.id, number: node.number, title: node.title };
}

export async function readGitHubIssueMilestone(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	ids: string[],
	checkPermission: boolean,
	origin?: string,
): Promise<GitHubIssueMilestoneTarget> {
	const fields = 'id number title repository { id }';
	const result = await graphql<{
		repository:
			| (RepositoryNode & {
					issue:
						| (NonNullable<WriteTarget['node']> & {
								milestone: MilestoneNode | null;
								viewerCanSetMilestone?: boolean;
						  })
						| null;
			  })
			| null;
		nodes: MilestoneNode[];
	}>(
		`query IssueMilestone($owner: String!, $repo: String!, $number: Int!, $ids: [ID!]!) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				id hasIssuesEnabled isArchived
				issue(number: $number) {
					__typename ${issueFields}
					${checkPermission ? (origin == null ? 'viewerCanSetMilestone' : 'triageRepository: repository { viewerPermission }') : ''}
					milestone { ${fields} }
				}
			}
			nodes(ids: $ids) { ... on Milestone { ${fields} } }
		}`,
		{ owner: input.owner, repo: input.repo, number: input.number, ids: ids },
	);
	const repository = result?.repository;
	const issue = repository?.issue;
	const checked = checkIssueTarget({ repository: repository ?? null, node: issue }, input, origin);
	if (!checked.ok) return checked;
	if (!repository?.id || !issue?.id || !Array.isArray(result?.nodes) || result.nodes.length !== ids.length) {
		return { ok: false, reason: 'unknown' };
	}

	const permitted =
		origin == null ? issue.viewerCanSetMilestone : canTriage(issue.triageRepository?.viewerPermission);
	if (checkPermission && permitted !== true) {
		return { ok: false, reason: permitted === false ? 'forbidden' : 'unknown' };
	}
	if (issue.milestone !== null && !validMilestone(issue.milestone, repository.id)) {
		return { ok: false, reason: 'unknown' };
	}
	if (result.nodes.some((node, i) => !validMilestone(node, repository.id) || node.id !== ids[i])) {
		return { ok: false, reason: 'not-found' };
	}
	return {
		ok: true,
		issue: toIssueWriteResult(issue).issue,
		repositoryNodeId: repository.id,
		current: issue.milestone === null ? null : toMilestone(issue.milestone),
		milestones: result.nodes.map(toMilestone),
	};
}

export type GitHubIssueType = { nodeId: string; name: string };
export type GitHubIssueTypeTarget =
	| {
			ok: true;
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			repositoryNodeId: string;
			current: GitHubIssueType | null;
	  }
	| Failure;

export async function readGitHubIssueType(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	checkPermission: boolean,
): Promise<GitHubIssueTypeTarget> {
	const checked = checkIssueTarget(
		await readIssueTarget(graphql, input, `${checkPermission ? 'viewerCanType' : ''} issueType { id name }`),
		input,
	);
	if (!checked.ok) return checked;

	const { issue } = checked;
	if (checkPermission && issue.viewerCanType !== true) {
		return { ok: false, reason: issue.viewerCanType === false ? 'forbidden' : 'unknown' };
	}

	const current = issue.issueType;
	if (
		typeof issue.id !== 'string' ||
		!issue.id.trim() ||
		typeof issue.repository.id !== 'string' ||
		!issue.repository.id.trim() ||
		(current !== null &&
			(typeof current?.id !== 'string' ||
				!current.id.trim() ||
				typeof current.name !== 'string' ||
				!current.name.trim()))
	) {
		return { ok: false, reason: 'unknown' };
	}
	return {
		ok: true,
		issue: toIssueWriteResult(issue).issue,
		repositoryNodeId: issue.repository.id,
		current: current === null ? null : { nodeId: current.id, name: current.name },
	};
}

export type GitHubIssueProjectTarget =
	| { ok: true; issue: Extract<IssueWriteResult, { ok: true }>['issue']; repositoryNodeId: string }
	| Failure;

export async function readGitHubIssueProjectTarget(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
	origin?: string,
): Promise<GitHubIssueProjectTarget> {
	const checked = checkIssueTarget(await readIssueTarget(graphql, input, ''), input, origin);
	if (!checked.ok) return checked;

	const { issue } = checked;
	if (!issue.id?.trim() || !issue.repository.id?.trim()) return { ok: false, reason: 'unknown' };

	return { ok: true, issue: toIssueWriteResult(issue).issue, repositoryNodeId: issue.repository.id };
}

export type GitHubIssueFieldTarget =
	| {
			ok: true;
			issue: Extract<IssueWriteResult, { ok: true }>['issue'];
			repositoryNodeId: string;
			organizationNodeId: string;
			canWrite: boolean;
	  }
	| Failure;

export async function readGitHubIssueFieldTarget(
	graphql: GraphqlRequest,
	input: GitHubIssueAddress,
): Promise<GitHubIssueFieldTarget> {
	const checked = checkIssueTarget(
		await readIssueTarget(
			graphql,
			input,
			'fieldRepository: repository { viewerPermission owner { __typename id } }',
		),
		input,
	);
	if (!checked.ok) return checked;

	const { issue } = checked;
	const repo = issue.fieldRepository;
	if (!repo?.owner?.id?.trim() || !issue.repository.id?.trim() || !issue.id?.trim()) {
		return { ok: false, reason: 'unknown' };
	}
	if (repo.owner.__typename !== 'Organization') return { ok: false, reason: 'unsupported' };
	return {
		ok: true,
		issue: toIssueWriteResult(issue).issue,
		repositoryNodeId: issue.repository.id,
		organizationNodeId: repo.owner.id,
		canWrite:
			repo.viewerPermission === 'ADMIN' ||
			repo.viewerPermission === 'MAINTAIN' ||
			repo.viewerPermission === 'WRITE',
	};
}
