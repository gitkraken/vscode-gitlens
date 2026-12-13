import { GraphqlResponseError } from '@octokit/graphql';
import { RequestError } from '@octokit/request-error';
import type { RequestParameters } from '@octokit/types';
import { getAliasErrorVerdict } from './aliasedQuery.js';
import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';
import { isGitHubWriteUrlOnInstallation } from './issueWrites.js';
import { decodeOpaqueCursor, encodeOpaqueCursor } from './opaqueCursor.js';
import type {
	GitHubPullRequestWriteTarget,
	PullRequestNode,
	PullRequestWriteFailure,
	PullRequestWriteSnapshot,
	RepositoryNode,
} from './pullRequestWrites.js';
import {
	canRequestReviews,
	isCanonicalPullRequest,
	isRepositoryWritable,
	isValidTarget,
	pullRequestFields,
	pullRequestWriteFailure,
	repositoryFields,
	toSnapshot,
} from './pullRequestWrites.js';

export type PullRequestReviewUser = { kind: 'user'; id: string; login: string; name?: string; avatarUrl?: string };
export type PullRequestReviewTeam = { kind: 'team'; id: string; slug: string; organization: string; name: string };

export type PullRequestReviewRequests = {
	users: (PullRequestReviewUser & { asCodeOwner: boolean })[];
	teams: (PullRequestReviewTeam & { asCodeOwner: boolean })[];
	/** Pending requests this API does not manage: bots, mannequins, enterprise teams, or reviewers the viewer cannot see. */
	others: number;
};

export type PullRequestReviewRecipientRejection =
	| { kind: 'user'; login: string; reason: 'not-found' | 'author' | 'not-collaborator' | 'not-reviewer' }
	| { kind: 'team'; slug: string; reason: 'not-found' | 'not-collaborator' };

export type PullRequestReviewRequestFailure =
	| { ok: false; reason: PullRequestWriteFailure['reason'] | 'account-mismatch' }
	| {
			ok: false;
			reason: 'invalid-recipient';
			/** The refused recipients; absent when GitHub refuses several without naming them. */
			recipients?: PullRequestReviewRecipientRejection[];
	  };

export type PullRequestReviewRequestsResult =
	| {
			ok: true;
			pullRequest: PullRequestWriteSnapshot;
			reviewRequests: PullRequestReviewRequests;
			/** `undefined` when GitHub does not report the viewer's permission. */
			canRequestReviews: boolean | undefined;
			requestReviewsUnavailable?: 'unsupported' | 'forbidden';
	  }
	| PullRequestReviewRequestFailure;

export type GitHubPullRequestReviewRequestOptionsQuery = GitHubPullRequestWriteTarget & {
	kind: 'user' | 'team';
	query?: string;
	/** From 1 to 100; defaults to 30. */
	limit?: number;
	/** Only valid for the same pull request, connection, kind and query that returned it. */
	cursor?: string;
};

export type PullRequestReviewRequestOptionsResult =
	| {
			ok: true;
			kind: 'user';
			pullRequest: PullRequestWriteSnapshot;
			users: PullRequestReviewUser[];
			/** Present only when another page exists. */
			cursor?: string;
			/** `assignable-users` omits read-only outside collaborators GitHub would still accept. */
			coverage: 'collaborators' | 'assignable-users';
	  }
	| {
			ok: true;
			kind: 'team';
			pullRequest: PullRequestWriteSnapshot;
			teams: PullRequestReviewTeam[];
			/** Present only when another page exists. */
			cursor?: string;
			/** `repository-teams` lists only the teams with repository access the viewer can see. */
			coverage: 'repository-teams' | 'not-applicable';
	  }
	| PullRequestReviewRequestFailure;

export type GitHubPullRequestReviewRequestWrite = GitHubPullRequestWriteTarget & {
	action: 'request' | 'remove' | 're-request';
	/** User logins. */
	users?: string[];
	/** Team slugs in the repository's organization. */
	teams?: string[];
};

export type PullRequestReviewRequestWriteResult =
	| {
			ok: true;
			status: 'requested' | 'removed' | 're-requested';
			/** GitHub's pending requests from an independent read after the write; absent unless that read shows the change. */
			snapshot?: { pullRequest: PullRequestWriteSnapshot; reviewRequests: PullRequestReviewRequests };
			credentialChanged?: never;
	  }
	| {
			ok: true;
			status: 'requested' | 'removed' | 're-requested';
			snapshot?: never;
			/** The write is confirmed by its receipt or the read-back, but the selected credential changed afterwards. */
			credentialChanged: true;
	  }
	| PullRequestReviewRequestFailure;

export type ReviewRequestTransport = {
	origin?: string;
	graphql: <T>(query: string, variables: RequestParameters, intent?: 'mutation') => Promise<T | undefined>;
	/** A read that must not report the credential as rejected after a confirmed write. */
	readBack: GraphqlRequest;
	/** Sends every route but `GET` as a single mutation attempt. */
	rest: <T>(
		route: string,
		params: Record<string, unknown>,
	) => Promise<{ data: T; headers: Record<string, string | number | undefined> }>;
	isSessionCurrent: () => Promise<boolean>;
};

type Recipients = { users: string[]; teams: string[] };
type ResolvedRecipients = Recipients & { userIds: string[]; teamIds: string[] };
type ReviewOwner = { __typename: string; login: string } & Record<string, unknown>;
type ReviewTarget = {
	ok: true;
	repository: RepositoryNode & { owner: ReviewOwner };
	node: PullRequestNode;
	repositoryDatabaseId: string | undefined;
	canRerequest: boolean;
	author: string | null;
	users: ({ id: string; login: string } | null)[];
	teams: ({ id: string; slug: string } | null)[];
	reviewCounts: number[];
};
type PageInfo = { hasNextPage: false } | { hasNextPage: true; endCursor: string };
type ReviewRequestItem =
	| ((PullRequestReviewUser | PullRequestReviewTeam) & { asCodeOwner: boolean })
	| { kind: 'other' };
type Receipt = { nodeId: string; number: number; repositoryId: string; users: Set<string>; teams: Set<string> };

const maxRecipients = 100;
const maxRequestPages = 10;
const maxTeamPagesPerCall = 5;
const loginPattern = /^[a-z\d][a-z\d_-]{0,99}$/i;
const slugPattern = /^[a-z\d][a-z\d._-]{0,254}$/i;
const databaseIdPattern = /^[1-9]\d{0,19}$/;
const statuses = { request: 'requested', remove: 'removed', 're-request': 're-requested' } as const;
const submittedReviewStates = 'APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED';
const reviewerFields = `
	__typename
	... on User { id login name avatarUrl }
	... on Team { id slug name organization { login } }
`;

function normalizeRecipients(input: GitHubPullRequestReviewRequestWrite): Recipients | undefined {
	const normalize = (values: unknown, pattern: RegExp): string[] | undefined => {
		if (values === undefined) return [];
		if (!Array.isArray(values) || values.length > maxRecipients) return undefined;

		const seen = new Map<string, string>();
		for (const value of values) {
			if (typeof value !== 'string' || !pattern.test(value)) return undefined;

			seen.set(value.toLowerCase(), seen.get(value.toLowerCase()) ?? value);
		}
		return [...seen.values()];
	};

	const users = normalize(input.users, loginPattern);
	const teams = normalize(input.teams, slugPattern);
	if (users == null || teams == null || users.length + teams.length === 0) return undefined;

	return { users: users, teams: teams };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value != null && !Array.isArray(value);
}

function isOptionalString(value: unknown): value is string | null | undefined {
	return value == null || typeof value === 'string';
}

function parsePage<T>(
	value: unknown,
	parseItem: (item: unknown) => T | undefined,
): { items: T[]; pageInfo: PageInfo } | undefined {
	if (!isRecord(value) || !Array.isArray(value.nodes) || !isRecord(value.pageInfo)) return undefined;

	const { hasNextPage, endCursor } = value.pageInfo;
	let pageInfo: PageInfo;
	if (hasNextPage === false) {
		pageInfo = { hasNextPage: false };
	} else if (hasNextPage === true && typeof endCursor === 'string' && endCursor.length > 0) {
		pageInfo = { hasNextPage: true, endCursor: endCursor };
	} else {
		return undefined;
	}

	const items: T[] = [];
	for (const node of value.nodes) {
		const item = parseItem(node);
		if (item == null) return undefined;

		items.push(item);
	}
	return { items: items, pageInfo: pageInfo };
}

function parseUser(value: unknown): PullRequestReviewUser | undefined {
	if (!isRecord(value)) return undefined;

	const { id, login, name, avatarUrl } = value;
	if (
		typeof id !== 'string' ||
		typeof login !== 'string' ||
		!isOptionalString(name) ||
		!isOptionalString(avatarUrl)
	) {
		return undefined;
	}

	return {
		kind: 'user',
		id: id,
		login: login,
		...(name ? { name: name } : {}),
		...(avatarUrl ? { avatarUrl: avatarUrl } : {}),
	};
}

function parseTeam(
	id: unknown,
	slug: unknown,
	name: unknown,
	organization: unknown,
): PullRequestReviewTeam | undefined {
	return typeof id === 'string' &&
		typeof slug === 'string' &&
		typeof name === 'string' &&
		typeof organization === 'string'
		? { kind: 'team', id: id, slug: slug, organization: organization, name: name }
		: undefined;
}

function parseReviewRequest(value: unknown): ReviewRequestItem | undefined {
	if (!isRecord(value)) return undefined;

	const { asCodeOwner, requestedReviewer: reviewer } = value;
	if (typeof asCodeOwner !== 'boolean') return undefined;
	if (reviewer === null) return { kind: 'other' };
	if (!isRecord(reviewer) || typeof reviewer.__typename !== 'string') return undefined;

	if (reviewer.__typename === 'User') {
		const user = parseUser(reviewer);
		return user && { ...user, asCodeOwner: asCodeOwner };
	}

	if (reviewer.__typename === 'Team') {
		const organization = isRecord(reviewer.organization) ? reviewer.organization.login : undefined;
		const team = parseTeam(reviewer.id, reviewer.slug, reviewer.name, organization);
		return team && { ...team, asCodeOwner: asCodeOwner };
	}

	return { kind: 'other' };
}

function addReviewRequests(items: ReviewRequestItem[], into: PullRequestReviewRequests): void {
	for (const item of items) {
		if (item.kind === 'user') {
			into.users.push(item);
		} else if (item.kind === 'team') {
			into.teams.push(item);
		} else {
			into.others++;
		}
	}
}

function isComplete<T>(values: (T | undefined)[]): values is T[] {
	return values.every(value => value !== undefined);
}

async function readReviewSchema(graphql: GraphqlRequest) {
	type Field = { name: string };
	const schema = await graphql<{
		repository?: { fields?: Field[] };
		mutation?: { fields?: Field[] };
		input?: { inputFields?: Field[] };
	}>(
		`
			query PullRequestReviewSchema {
				repository: __type(name: "Repository") {
					fields {
						name
					}
				}
				mutation: __type(name: "Mutation") {
					fields {
						name
					}
				}
				input: __type(name: "RerequestReviewsInput") {
					inputFields {
						name
					}
				}
			}
		`,
		{},
	);
	return {
		databaseId: schema?.repository?.fields?.some(field => field.name === 'fullDatabaseId') === true,
		rerequest:
			schema?.mutation?.fields?.some(field => field.name === 'rerequestReviews') === true &&
			['pullRequestId', 'userIds', 'teamIds'].every(name =>
				schema?.input?.inputFields?.some(field => field.name === name),
			),
	};
}

function missingRoute(ex: unknown): boolean {
	return (
		pullRequestWriteFailure(ex).reason === 'not-found' ||
		(ex instanceof RequestError && (ex.status === 405 || ex.status === 501))
	);
}

async function enterpriseReviewRefusal(
	target: ReviewTarget,
	transport: ReviewRequestTransport,
): Promise<'unsupported' | 'forbidden' | undefined> {
	if (target.repository.viewerPermission === 'READ') return 'forbidden';
	if (!target.canRerequest || target.repositoryDatabaseId == null) return 'unsupported';
	if (!['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE'].includes(target.repository.viewerPermission ?? '')) {
		return 'forbidden';
	}

	try {
		const { headers, data } = await transport.rest<unknown>(
			'GET /repositories/{repository_id}/pulls/{pull_number}/requested_reviewers',
			{ repository_id: target.repositoryDatabaseId, pull_number: target.node.number },
		);
		const allow = typeof headers.allow === 'string' ? headers.allow.split(',').map(method => method.trim()) : [];
		if (
			!isRecord(data) ||
			!Array.isArray(data.users) ||
			!Array.isArray(data.teams) ||
			!allow.includes('POST') ||
			!allow.includes('DELETE')
		) {
			return 'unsupported';
		}

		if (target.repository.owner.__typename === 'Organization') {
			const teams = await transport.rest<unknown>('GET /repositories/{repository_id}/teams', {
				repository_id: target.repositoryDatabaseId,
				per_page: 1,
				page: 1,
			});
			if (!Array.isArray(teams.data)) return 'unsupported';
		}
		return undefined;
	} catch (ex) {
		if (missingRoute(ex)) return 'unsupported';
		if (pullRequestWriteFailure(ex).reason === 'forbidden') return 'forbidden';

		throw ex;
	}
}

async function resolveReviewTarget(
	input: GitHubPullRequestWriteTarget,
	{ graphql, origin }: Pick<ReviewRequestTransport, 'graphql' | 'origin'>,
	recipients?: Recipients & { reviews: boolean },
	userOptions = false,
): Promise<ReviewTarget | PullRequestWriteFailure> {
	const schema =
		origin == null
			? { databaseId: true, rerequest: true }
			: userOptions
				? { databaseId: false, rerequest: false }
				: await readReviewSchema(graphql).catch((ex: unknown) => {
						const failure = pullRequestWriteFailure(ex);
						if (failure.reason === 'rate-limit' || failure.reason === 'no-connection') throw ex;

						return { databaseId: false, rerequest: false };
					});
	const users = recipients?.users ?? [];
	const teams = recipients?.teams ?? [];
	const variables: Record<string, string> = {
		owner: input.owner,
		repo: input.repo,
		expectedNodeId: input.expectedNodeId,
	};
	const declarations: string[] = [];
	for (const [index, login] of users.entries()) {
		variables[`u${index}`] = login;
		declarations.push(`$u${index}: String!`);
	}
	for (const [index, slug] of teams.entries()) {
		variables[`t${index}`] = slug;
		declarations.push(`$t${index}: String!`);
	}

	const teamFields = teams.map((_, index) => `t${index}: team(slug: $t${index}) { id slug }`).join(' ');
	const reviewFields = recipients?.reviews
		? users
				.map(
					(_, index) =>
						`r${index}: reviews(author: $u${index}, states: [${submittedReviewStates}], first: 1) { totalCount }`,
				)
				.join(' ')
		: '';
	const query = `query PullRequestReviewRequestTarget($owner: String!, $repo: String!, $expectedNodeId: ID!${declarations.map(d => `, ${d}`).join('')}) {
		repository(owner: $owner, name: $repo, followRenames: false) {
			${repositoryFields} ${schema.databaseId ? 'fullDatabaseId' : ''}
			owner { __typename login ${teamFields ? `... on Organization { ${teamFields} }` : ''} }
		}
		node(id: $expectedNodeId) {
			__typename
			... on PullRequest { ${pullRequestFields} author { login } ${reviewFields} }
		}
		${users.map((_, index) => `u${index}: user(login: $u${index}) { id login }`).join(' ')}
	}`;

	type Response = {
		repository: (ReviewTarget['repository'] & { fullDatabaseId?: unknown }) | null;
		node: (PullRequestNode & { __typename: string } & Record<string, unknown>) | null;
	} & Record<string, unknown>;
	let result: Response | undefined;
	const absent = new Set<string>();
	try {
		result = await graphql<Response>(query, variables);
	} catch (ex) {
		// KEEP: GitHub answers an unknown login with a NOT_FOUND error beside the rest of the data.
		if (
			!(ex instanceof GraphqlResponseError) ||
			!ex.errors?.length ||
			!ex.errors.every(e => e.path?.length === 1 && users.some((_, index) => e.path[0] === `u${index}`))
		) {
			throw ex;
		}

		const errors = ex.errors;
		const data = ex.data as Response | undefined;
		if (!isRecord(data)) return { ok: false, reason: 'unknown' };

		for (const [index] of users.entries()) {
			const verdict = getAliasErrorVerdict(errors, `u${index}`, data[`u${index}`]);
			if (verdict === 'absent') {
				absent.add(`u${index}`);
			} else if (verdict != null) {
				throw ex;
			}
		}

		result = data;
	}

	const repository = result?.repository;
	const node = result?.node;
	if (repository == null || !isCanonicalPullRequest(input, repository, node, origin)) {
		return { ok: false, reason: 'not-found' };
	}

	const owner = repository.owner;
	if ((owner.__typename !== 'Organization' && owner.__typename !== 'User') || typeof owner.login !== 'string') {
		return { ok: false, reason: 'unknown' };
	}

	const author = node.author === null ? null : isRecord(node.author) ? node.author.login : undefined;
	const resolvedUsers = users.map((_, index) => {
		const alias = result?.[`u${index}`];
		if (alias == null) return absent.has(`u${index}`) ? null : undefined;

		const user = parseUser(alias);
		return user && { id: user.id, login: user.login };
	});
	const resolvedTeams = teams.map((_, index) => {
		const alias = owner[`t${index}`];
		if (owner.__typename !== 'Organization' || alias === null) return null;

		return isRecord(alias) && typeof alias.id === 'string' && typeof alias.slug === 'string'
			? { id: alias.id, slug: alias.slug }
			: undefined;
	});
	const reviewCounts = recipients?.reviews
		? users.map((_, index) => {
				const reviews = node[`r${index}`];
				return isRecord(reviews) && typeof reviews.totalCount === 'number' ? reviews.totalCount : undefined;
			})
		: [];
	if (
		(author !== null && typeof author !== 'string') ||
		!isComplete(resolvedUsers) ||
		!isComplete(resolvedTeams) ||
		!isComplete(reviewCounts)
	) {
		return { ok: false, reason: 'unknown' };
	}

	const { fullDatabaseId } = repository;
	return {
		ok: true,
		repository: repository,
		node: node,
		canRerequest: schema.rerequest,
		repositoryDatabaseId:
			schema.databaseId && typeof fullDatabaseId === 'string' && databaseIdPattern.test(fullDatabaseId)
				? fullDatabaseId
				: undefined,
		author: author,
		users: resolvedUsers,
		teams: resolvedTeams,
		reviewCounts: reviewCounts,
	};
}

function getRecipientRejections(
	target: ReviewTarget,
	recipients: Recipients,
	action: GitHubPullRequestReviewRequestWrite['action'],
): { resolved: ResolvedRecipients; rejected: PullRequestReviewRecipientRejection[] } {
	const author = target.author?.toLowerCase();
	const resolved: ResolvedRecipients = { users: [], teams: [], userIds: [], teamIds: [] };
	const rejected: PullRequestReviewRecipientRejection[] = [];
	for (const [index, login] of recipients.users.entries()) {
		const user = target.users[index];
		if (user == null || user.login.toLowerCase() !== login.toLowerCase()) {
			rejected.push({ kind: 'user', login: login, reason: 'not-found' });
		} else if (action !== 'remove' && user.login.toLowerCase() === author) {
			rejected.push({ kind: 'user', login: user.login, reason: 'author' });
		} else if (action === 're-request' && target.reviewCounts[index] === 0) {
			rejected.push({ kind: 'user', login: user.login, reason: 'not-reviewer' });
		} else {
			resolved.users.push(user.login);
			resolved.userIds.push(user.id);
		}
	}

	for (const [index, slug] of recipients.teams.entries()) {
		const team = target.teams[index];
		if (team == null || team.slug.toLowerCase() !== slug.toLowerCase()) {
			rejected.push({ kind: 'team', slug: slug, reason: 'not-found' });
		} else {
			resolved.teams.push(team.slug);
			resolved.teamIds.push(team.id);
		}
	}

	return { resolved: resolved, rejected: rejected };
}

function getStateRefusal(target: ReviewTarget): PullRequestWriteFailure['reason'] | undefined {
	const { repository, node } = target;
	if (!isRepositoryWritable(repository) || node.state !== 'OPEN') return 'blocked';
	if (repository.viewerPermission === 'READ') return 'forbidden';

	return undefined;
}

async function readReviewRequests(
	target: { nodeId: string; repositoryId: string; number: number },
	graphql: GraphqlRequest,
	origin?: string,
): Promise<{ node: PullRequestNode; reviewRequests: PullRequestReviewRequests } | undefined> {
	type Response = { node: (PullRequestNode & { __typename: string; reviewRequests?: unknown }) | null };
	const reviewRequests: PullRequestReviewRequests = { users: [], teams: [], others: 0 };
	const seen = new Set<string>();
	let first: PullRequestNode | undefined;
	let cursor: string | undefined;
	for (let page = 0; page < maxRequestPages; page++) {
		const result = await graphql<Response>(
			`query PullRequestReviewRequests($id: ID!, $cursor: String) {
				node(id: $id) {
					__typename
					... on PullRequest {
						${pullRequestFields}
						reviewRequests(first: 100, after: $cursor) {
							nodes { asCodeOwner requestedReviewer { ${reviewerFields} } }
							pageInfo { hasNextPage endCursor }
						}
					}
				}
			}`,
			{ id: target.nodeId, cursor: cursor },
		);
		const node = result?.node;
		const requests = node == null ? undefined : parsePage(node.reviewRequests, parseReviewRequest);
		if (
			node?.__typename !== 'PullRequest' ||
			node.id !== target.nodeId ||
			node.number !== target.number ||
			node.repository?.id !== target.repositoryId ||
			!isGitHubWriteUrlOnInstallation(node.url, origin) ||
			requests == null
		) {
			return undefined;
		}

		addReviewRequests(requests.items, reviewRequests);
		first ??= node;
		if (!requests.pageInfo.hasNextPage) return { node: first, reviewRequests: reviewRequests };

		const next = requests.pageInfo.endCursor;
		if (seen.has(next)) return undefined;

		seen.add(next);
		cursor = next;
	}

	return undefined;
}

export async function getGitHubPullRequestReviewRequests(
	input: GitHubPullRequestWriteTarget,
	request: GraphqlRequest | ReviewRequestTransport,
): Promise<PullRequestReviewRequestsResult> {
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	const transport = typeof request === 'function' ? undefined : request;
	const graphql = typeof request === 'function' ? request : request.graphql;
	const origin = transport?.origin;
	try {
		const target = await resolveReviewTarget(input, { graphql: graphql, origin: origin });
		if (!target.ok) return target;

		const read = await readReviewRequests(
			{ nodeId: target.node.id, repositoryId: target.repository.id, number: target.node.number },
			graphql,
			origin,
		);
		if (read == null) return { ok: false, reason: 'unknown' };

		const unavailable = transport?.origin == null ? undefined : await enterpriseReviewRefusal(target, transport);
		return {
			ok: true,
			pullRequest: toSnapshot(read.node, origin),
			reviewRequests: read.reviewRequests,
			canRequestReviews: unavailable == null ? canRequestReviews(target.repository, read.node) : false,
			...(unavailable != null && { requestReviewsUnavailable: unavailable }),
		};
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

type UserSource = 'collaborators' | 'assignableUsers';
type OptionsCursor = { v: 1; n: string; a: string; q: string } & (
	| { k: 'user'; s: UserSource; c: string }
	| { k: 'team'; p: number; o: number }
);

function decodeOptionsCursor(cursor: string): OptionsCursor | undefined {
	const parsed = decodeOpaqueCursor(cursor);
	if (
		parsed?.v !== 1 ||
		typeof parsed.n !== 'string' ||
		typeof parsed.a !== 'string' ||
		typeof parsed.q !== 'string'
	) {
		return undefined;
	}

	if (parsed.k === 'user') {
		return (parsed.s === 'collaborators' || parsed.s === 'assignableUsers') && typeof parsed.c === 'string'
			? { v: 1, k: 'user', n: parsed.n, a: parsed.a, q: parsed.q, s: parsed.s, c: parsed.c }
			: undefined;
	}

	if (parsed.k === 'team') {
		const { p, o } = parsed;
		return typeof p === 'number' &&
			Number.isInteger(p) &&
			p >= 1 &&
			typeof o === 'number' &&
			Number.isInteger(o) &&
			o >= 0
			? { v: 1, k: 'team', n: parsed.n, a: parsed.a, q: parsed.q, p: p, o: o }
			: undefined;
	}

	return undefined;
}

function isValidOptionsQuery(input: GitHubPullRequestReviewRequestOptionsQuery): boolean {
	return (
		isValidTarget(input) &&
		(input.kind === 'user' || input.kind === 'team') &&
		(input.query === undefined || (typeof input.query === 'string' && input.query.length <= 256)) &&
		(input.limit === undefined || (Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 100)) &&
		(input.cursor === undefined || typeof input.cursor === 'string')
	);
}

export async function listGitHubPullRequestReviewRequestOptions(
	input: GitHubPullRequestReviewRequestOptionsQuery,
	transport: Pick<ReviewRequestTransport, 'graphql' | 'rest' | 'origin'>,
	account: string,
): Promise<PullRequestReviewRequestOptionsResult> {
	if (!isValidOptionsQuery(input)) return { ok: false, reason: 'invalid-input' };

	const query = input.query?.trim() ?? '';
	const limit = input.limit ?? 30;
	const cursor = input.cursor == null ? undefined : decodeOptionsCursor(input.cursor);
	if (input.cursor != null && cursor == null) return { ok: false, reason: 'invalid-input' };

	try {
		const target = await resolveReviewTarget(input, transport, undefined, input.kind === 'user');
		if (!target.ok) return target;

		const { repository, node } = target;
		if (repository.viewerPermission === 'READ') return { ok: false, reason: 'forbidden' };

		const binding = {
			v: 1,
			n: node.id,
			a: transport.origin == null ? account : JSON.stringify([transport.origin, account]),
			q: query,
		} as const;
		if (
			cursor != null &&
			(cursor.k !== input.kind || cursor.n !== binding.n || cursor.a !== binding.a || cursor.q !== binding.q)
		) {
			return { ok: false, reason: 'invalid-input' };
		}

		const pullRequest = toSnapshot(node, transport.origin);
		if (input.kind === 'user') {
			// SEE: https://docs.github.com/en/rest/collaborators/collaborators#list-repository-collaborators (write access)
			const permission = repository.viewerPermission;
			const source: UserSource =
				permission === 'ADMIN' || permission === 'MAINTAIN' || permission === 'WRITE'
					? 'collaborators'
					: 'assignableUsers';
			if (cursor?.k === 'user' && cursor.s !== source) return { ok: false, reason: 'invalid-input' };

			const page = await listUsers(
				target,
				transport.graphql,
				source,
				query,
				limit,
				cursor?.k === 'user' ? cursor.c : undefined,
			);
			if (page == null) return { ok: false, reason: 'unknown' };

			return {
				ok: true,
				kind: 'user',
				pullRequest: pullRequest,
				users: page.users,
				...(page.after != null && {
					cursor: encodeOpaqueCursor({
						...binding,
						k: 'user',
						s: source,
						c: page.after,
					} satisfies OptionsCursor),
				}),
				coverage: source === 'collaborators' ? 'collaborators' : 'assignable-users',
			};
		}

		if (repository.owner.__typename !== 'Organization') {
			return { ok: true, kind: 'team', pullRequest: pullRequest, teams: [], coverage: 'not-applicable' };
		}

		if (transport.origin != null && target.repositoryDatabaseId == null) {
			return { ok: false, reason: 'unsupported' };
		}

		const page = await listTeams(
			target,
			transport.rest,
			query,
			limit,
			cursor?.k === 'team' ? cursor : undefined,
		).catch((ex: unknown) => {
			if (transport.origin != null && missingRoute(ex)) return null;

			throw ex;
		});
		if (page === null) return { ok: false, reason: 'unsupported' };
		if (page == null) return { ok: false, reason: 'unknown' };

		return {
			ok: true,
			kind: 'team',
			pullRequest: pullRequest,
			teams: page.teams,
			...(page.next != null && {
				cursor: encodeOpaqueCursor({ ...binding, k: 'team', ...page.next } satisfies OptionsCursor),
			}),
			coverage: 'repository-teams',
		};
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

async function listUsers(
	{ repository, author }: ReviewTarget,
	graphql: GraphqlRequest,
	source: UserSource,
	query: string,
	limit: number,
	after: string | undefined,
): Promise<{ users: PullRequestReviewUser[]; after?: string } | undefined> {
	const result = await graphql<{ repository: Record<string, unknown> | null }>(
		`query PullRequestReviewUserOptions($owner: String!, $repo: String!, $first: Int!, $after: String, $search: String) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				id
				${source}(first: $first, after: $after, query: $search${source === 'collaborators' ? ', affiliation: ALL' : ''}) {
					nodes { id login name avatarUrl }
					pageInfo { hasNextPage endCursor }
				}
			}
		}`,
		{
			owner: repository.owner.login,
			repo: repository.name,
			first: limit,
			after: after,
			search: query || undefined,
		},
	);
	const page = parsePage(result?.repository?.[source], parseUser);
	if (
		result?.repository?.id !== repository.id ||
		page == null ||
		(page.pageInfo.hasNextPage && page.pageInfo.endCursor === after)
	) {
		return undefined;
	}

	const authorLogin = author?.toLowerCase();
	return {
		users: page.items.filter(user => user.login.toLowerCase() !== authorLogin),
		...(page.pageInfo.hasNextPage && { after: page.pageInfo.endCursor }),
	};
}

async function listTeams(
	{ repository, repositoryDatabaseId }: ReviewTarget,
	rest: ReviewRequestTransport['rest'],
	query: string,
	limit: number,
	cursor: { p: number; o: number } | undefined,
): Promise<{ teams: PullRequestReviewTeam[]; next?: { p: number; o: number } } | undefined> {
	if (repositoryDatabaseId == null) return undefined;

	const needle = query.toLowerCase();
	const teams: PullRequestReviewTeam[] = [];
	let page = cursor?.p ?? 1;
	let offset = cursor?.o ?? 0;
	for (let scanned = 0; scanned < maxTeamPagesPerCall; scanned++, page++, offset = 0) {
		// SEE: https://docs.github.com/en/rest/repos/repos#list-repository-teams
		const response = await rest<unknown>('GET /repositories/{repository_id}/teams', {
			repository_id: repositoryDatabaseId,
			per_page: 100,
			page: page,
		});
		const items: unknown = response.data;
		if (!Array.isArray(items)) return undefined;

		for (let index = offset; index < items.length; index++) {
			const item: unknown = items[index];
			const team = isRecord(item)
				? parseTeam(item.node_id, item.slug, item.name, repository.owner.login)
				: undefined;
			if (team == null) return undefined;
			if (needle && !team.slug.toLowerCase().includes(needle) && !team.name.toLowerCase().includes(needle)) {
				continue;
			}

			if (teams.length === limit) return { teams: teams, next: { p: page, o: index } };

			teams.push(team);
		}

		if (!String(response.headers.link ?? '').includes('rel="next"')) return { teams: teams };
	}

	return { teams: teams, next: { p: page, o: 0 } };
}

function toLowerCaseSet(items: unknown, key: 'login' | 'slug'): Set<string> | undefined {
	if (!Array.isArray(items)) return undefined;

	const values = new Set<string>();
	for (const item of items as unknown[]) {
		const value = isRecord(item) ? item[key] : undefined;
		if (typeof value !== 'string') return undefined;

		values.add(value.toLowerCase());
	}
	return values;
}

function toReceipt(data: unknown): Receipt | undefined {
	if (!isRecord(data)) return undefined;

	const { node_id: nodeId, number, base } = data;
	const repositoryId = isRecord(base) && isRecord(base.repo) ? base.repo.node_id : undefined;
	const users = toLowerCaseSet(data.requested_reviewers, 'login');
	const teams = toLowerCaseSet(data.requested_teams, 'slug');
	if (
		typeof nodeId !== 'string' ||
		typeof number !== 'number' ||
		typeof repositoryId !== 'string' ||
		users == null ||
		teams == null
	) {
		return undefined;
	}

	return { nodeId: nodeId, number: number, repositoryId: repositoryId, users: users, teams: teams };
}

function toPendingSets({ users, teams }: PullRequestReviewRequests): Pick<Receipt, 'users' | 'teams'> {
	return {
		users: new Set(users.map(user => user.login.toLowerCase())),
		teams: new Set(teams.map(team => team.slug.toLowerCase())),
	};
}

function isConfirmed(
	action: GitHubPullRequestReviewRequestWrite['action'],
	sent: Recipients,
	state: { users: Set<string>; teams: Set<string> },
): boolean {
	const present = action !== 'remove';
	return (
		sent.users.every(login => state.users.has(login.toLowerCase()) === present) &&
		sent.teams.every(slug => state.teams.has(slug.toLowerCase()) === present)
	);
}

function confirmsRecipientIds(
	action: GitHubPullRequestReviewRequestWrite['action'],
	sent: ResolvedRecipients,
	read: PullRequestReviewRequests,
): boolean {
	const present = action !== 'remove';
	return (
		sent.userIds.every(id => read.users.some(user => user.id === id) === present) &&
		sent.teamIds.every(id => read.teams.some(team => team.id === id) === present)
	);
}

function dispatchFailure(ex: unknown, sent: Recipients, author: string | undefined): PullRequestReviewRequestFailure {
	if (ex instanceof RequestError && ex.status === 422) {
		const message = ex.message;
		if (/\bpull request author\b/i.test(message) && author != null) {
			const login = sent.users.find(user => user.toLowerCase() === author.toLowerCase());
			return {
				ok: false,
				reason: 'invalid-recipient',
				...(login != null && { recipients: [{ kind: 'user', login: login, reason: 'author' }] }),
			};
		}

		if (/\bnot a collaborator\b/i.test(message)) {
			const only: PullRequestReviewRecipientRejection | undefined =
				sent.users.length + sent.teams.length !== 1
					? undefined
					: sent.users.length === 1
						? { kind: 'user', login: sent.users[0], reason: 'not-collaborator' }
						: { kind: 'team', slug: sent.teams[0], reason: 'not-collaborator' };
			return { ok: false, reason: 'invalid-recipient', ...(only != null && { recipients: [only] }) };
		}
	}

	if (ex instanceof GraphqlResponseError && (ex.data as { change?: unknown } | undefined)?.change != null) {
		return { ok: false, reason: 'outcome-unknown' };
	}

	return pullRequestWriteFailure(ex, 'write');
}

async function dispatch(
	action: GitHubPullRequestReviewRequestWrite['action'],
	{ node, repositoryDatabaseId }: ReviewTarget,
	sent: ResolvedRecipients,
	transport: ReviewRequestTransport,
): Promise<Receipt | undefined> {
	if (action !== 're-request') {
		// SEE: https://docs.github.com/en/rest/pulls/review-requests
		// KEEP: the immutable repository id route, so a rename after the preflight cannot redirect the write.
		const response = await transport.rest<unknown>(
			`${action === 'request' ? 'POST' : 'DELETE'} /repositories/{repository_id}/pulls/{pull_number}/requested_reviewers`,
			{
				repository_id: repositoryDatabaseId,
				pull_number: node.number,
				reviewers: sent.users,
				team_reviewers: sent.teams,
			},
		);
		return toReceipt(response.data);
	}

	const payload = await transport.graphql<{ change?: unknown }>(
		`mutation RerequestPullRequestReviews($input: RerequestReviewsInput!) {
			change: rerequestReviews(input: $input) {
				pullRequest {
					id number repository { id }
					reviewRequests(first: 100) {
						nodes { asCodeOwner requestedReviewer { ${reviewerFields} } }
						pageInfo { hasNextPage endCursor }
					}
				}
			}
		}`,
		{ input: { pullRequestId: node.id, userIds: sent.userIds, teamIds: sent.teamIds } },
		'mutation',
	);
	const change = payload?.change;
	const pullRequest = isRecord(change) ? change.pullRequest : undefined;
	if (!isRecord(pullRequest)) return undefined;

	const { id, number, repository } = pullRequest;
	const repositoryId = isRecord(repository) ? repository.id : undefined;
	const page = parsePage(pullRequest.reviewRequests, parseReviewRequest);
	if (
		typeof id !== 'string' ||
		typeof number !== 'number' ||
		typeof repositoryId !== 'string' ||
		page == null ||
		page.pageInfo.hasNextPage
	) {
		return undefined;
	}

	const requests: PullRequestReviewRequests = { users: [], teams: [], others: 0 };
	addReviewRequests(page.items, requests);
	return { nodeId: id, number: number, repositoryId: repositoryId, ...toPendingSets(requests) };
}

export async function writeGitHubPullRequestReviewRequests(
	input: GitHubPullRequestReviewRequestWrite,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewRequestWriteResult> {
	const recipients = input == null ? undefined : normalizeRecipients(input);
	if (recipients == null || !isValidTarget(input) || !Object.hasOwn(statuses, input.action)) {
		return { ok: false, reason: 'invalid-input' };
	}

	const { action } = input;
	let target: ReviewTarget | PullRequestWriteFailure;
	let sent: ResolvedRecipients;
	try {
		target = await resolveReviewTarget(input, transport, {
			...recipients,
			reviews: action === 're-request',
		});
		if (!target.ok) return target;

		const refusal = getStateRefusal(target);
		if (refusal != null) return { ok: false, reason: refusal };
		if (transport.origin != null) {
			const unavailable = await enterpriseReviewRefusal(target, transport);
			if (unavailable != null) return { ok: false, reason: unavailable };

			const current = await readReviewRequests(
				{ nodeId: target.node.id, repositoryId: target.repository.id, number: target.node.number },
				transport.graphql,
				transport.origin,
			);
			if (current == null) return { ok: false, reason: 'unknown' };
			if (current.node.state !== 'OPEN') return { ok: false, reason: 'blocked' };
		}

		if (action !== 're-request' && target.repositoryDatabaseId == null) return { ok: false, reason: 'unknown' };

		const { resolved, rejected } = getRecipientRejections(target, recipients, action);
		if (rejected.length) return { ok: false, reason: 'invalid-recipient', recipients: rejected };

		sent = resolved;

		if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}

	let receipt: Receipt | undefined;
	try {
		receipt = await dispatch(action, target, sent, transport);
	} catch (ex) {
		const failure = dispatchFailure(ex, sent, target.author ?? undefined);
		if (transport.origin == null || failure.reason !== 'outcome-unknown') return failure;
	}

	const { node, repository } = target;
	if (
		receipt != null &&
		(receipt.nodeId !== node.id || receipt.number !== node.number || receipt.repositoryId !== repository.id)
	) {
		return { ok: false, reason: 'outcome-unknown' };
	}

	const status = statuses[action];
	// KEEP: team auto-assignment can replace a requested team, and GitHub refuses an invalid REST team with a 422.
	const confirmedByReceipt =
		receipt != null && isConfirmed(action, action === 'request' ? { users: sent.users, teams: [] } : sent, receipt);
	const read = await readReviewRequests(
		{ nodeId: node.id, repositoryId: repository.id, number: node.number },
		transport.readBack,
		transport.origin,
	)
		.then(
			result =>
				result && {
					pullRequest: toSnapshot(result.node, transport.origin),
					reviewRequests: result.reviewRequests,
				},
		)
		.catch(() => undefined);
	const readConfirms =
		read != null &&
		isConfirmed(action, sent, toPendingSets(read.reviewRequests)) &&
		(transport.origin == null || confirmsRecipientIds(action, sent, read.reviewRequests));
	if ((transport.origin != null || !confirmedByReceipt) && !readConfirms) {
		return { ok: false, reason: 'outcome-unknown' };
	}

	return {
		ok: true,
		status: status,
		...(readConfirms && { snapshot: read }),
	};
}
