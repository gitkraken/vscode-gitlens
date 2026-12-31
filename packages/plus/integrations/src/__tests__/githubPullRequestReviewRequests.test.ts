import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { PullRequestReviewRequestWriteOptions } from '../index.js';
import { createIntegrationService } from '../integrationService.js';
import { createFakeRuntime } from './fakeRuntime.js';

const target = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'Selected-Login',
	owner: 'org',
	repo: 'repo',
	number: 42,
	expectedNodeId: 'legacy-pr-id',
};
const enterprise = {
	...target,
	providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	connectionId: 'enterprise-selected',
	domain: 'https://ghe.example.test',
};

const headSha = 'd'.repeat(40);
const repositoryIdentity = { id: 'R_10', owner: { login: 'Org' }, name: 'Repo' };
const url = 'https://github.com/Org/Repo/pull/42';
const snapshot = {
	owner: 'Org',
	repo: 'Repo',
	number: 42,
	nodeId: 'PR_42',
	url: url,
	title: 'Proposed change',
	body: 'Description',
	state: 'open',
	draft: false,
	updatedAt: '2026-12-12T09:00:00Z',
	headSha: headSha,
	baseRef: 'main',
	repositoryId: repositoryIdentity.id,
};

type User = { id: string; login: string; name?: string };
type Team = { id: string; slug: string; name: string };
const people: Record<string, User> = {
	ada: { id: 'U_ada', login: 'Ada', name: 'Ada Lovelace' },
	grace: { id: 'U_grace', login: 'grace' },
	linus: { id: 'U_linus', login: 'linus' },
	author: { id: 'U_author', login: 'Author' },
	mona: { id: 'U_mona', login: 'mona_acme' },
};
const groups: Record<string, Team> = {
	core: { id: 'T_core', slug: 'core', name: 'Core' },
	docs: { id: 'T_docs', slug: 'docs', name: 'Docs' },
};

type Call = {
	url: URL;
	method: string;
	authorization: string | null;
	query: string;
	variables: Record<string, unknown>;
	redirect?: RequestInit['redirect'];
	intent?: string;
};

type Fake = {
	enterprise?: boolean;
	fullDatabaseId?: string;
	viewer: string;
	permission: string | null;
	ownerType: 'Organization' | 'User';
	state: 'OPEN' | 'CLOSED' | 'MERGED';
	pending: { users: string[]; teams: string[]; others: number; codeOwners?: string[] };
	reviewed: string[];
	drafted: string[];
	collaborators: string[];
	repositoryTeams: Team[];
	nodeNumber: number;
	requestPageSize: number;
	override?: (call: Call) => Response | object | undefined | Promise<Response | object | undefined>;
};

function json(status: number, body: object, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status: status,
		headers: { 'content-type': 'application/json', ...headers },
	});
}

function userNode(login: string) {
	const user = Object.values(people).find(person => person.login.toLowerCase() === login.toLowerCase());
	return user == null ? null : { id: user.id, login: user.login, name: user.name ?? null, avatarUrl: null };
}

function pullRequestNode(fake: Fake) {
	return {
		__typename: 'PullRequest',
		id: 'PR_42',
		number: fake.nodeNumber,
		url: fake.enterprise ? url.replace('https://github.com', enterprise.domain) : url,
		title: snapshot.title,
		body: snapshot.body,
		state: fake.state,
		closedAt: null,
		mergedAt: null,
		updatedAt: snapshot.updatedAt,
		headRefOid: headSha,
		baseRefName: 'main',
		isDraft: false,
		repository: repositoryIdentity,
	};
}

function requestNodes(fake: Fake) {
	const codeOwners = new Set(fake.pending.codeOwners ?? []);
	return [
		...fake.pending.users.map(login => ({
			asCodeOwner: codeOwners.has(login),
			requestedReviewer: { __typename: 'User', ...userNode(login) },
		})),
		...fake.pending.teams.map(slug => ({
			asCodeOwner: codeOwners.has(slug),
			requestedReviewer: {
				__typename: 'Team',
				...Object.values(groups).find(team => team.slug === slug),
				organization: { login: 'Org' },
			},
		})),
		...Array.from({ length: fake.pending.others }, () => ({
			asCodeOwner: false,
			requestedReviewer: { __typename: 'Bot' },
		})),
	];
}

function respond(fake: Fake, call: Call): Response | object {
	const { query, variables } = call;
	if (query.startsWith('query WriteViewer')) return { data: { viewer: { login: fake.viewer } } };

	if (query.startsWith('query PullRequestReviewTeamRepository')) {
		assert.equal(variables.id, repositoryIdentity.id);
		return fake.fullDatabaseId == null
			? {
					errors: [
						{
							message: "Field 'fullDatabaseId' doesn't exist on type 'Repository'",
							extensions: { code: 'undefinedField', typeName: 'Repository', fieldName: 'fullDatabaseId' },
						},
					],
				}
			: { data: { node: { id: repositoryIdentity.id, fullDatabaseId: fake.fullDatabaseId } } };
	}
	if (query.startsWith('query PullRequestDraftSchema')) {
		const fields = (...names: string[]) => names.map(name => ({ name: name }));
		return {
			data: {
				repository: { fields: fields('fullDatabaseId') },
				mutation: { fields: fields('rerequestReviews') },
				input: { inputFields: fields('pullRequestId', 'userIds', 'teamIds') },
				pr: { fields: fields('reviewRequests') },
				create: null,
				ready: null,
				plan: null,
				convert: null,
			},
		};
	}
	if (query === 'GET /repositories/1010/pulls/42/requested_reviewers') {
		return json(200, { users: [], teams: [] }, { allow: 'GET, POST, DELETE' });
	}

	if (query.startsWith('query PullRequestWriteTarget')) {
		return {
			data: {
				repository: {
					...repositoryIdentity,
					isArchived: false,
					isDisabled: false,
					isLocked: false,
					viewerPermission: fake.permission,
					mergeCommitAllowed: true,
					squashMergeAllowed: true,
					rebaseMergeAllowed: true,
					viewerDefaultMergeMethod: 'MERGE',
				},
				node: {
					...pullRequestNode(fake),
					viewerCanUpdate: true,
					viewerCanClose: true,
					viewerCanReopen: false,
					baseRef: { id: 'REF_main' },
					viewerDidAuthor: false,
					isInMergeQueue: false,
					isMergeQueueEnabled: false,
					stack: null,
				},
			},
		};
	}

	if (query.startsWith('query PullRequestReviewRequestTarget')) {
		const owner: Record<string, unknown> = { __typename: fake.ownerType, login: 'Org' };
		const data: Record<string, unknown> = {};
		const errors: object[] = [];
		const node: Record<string, unknown> = { ...pullRequestNode(fake), author: { login: 'author' } };
		for (const [name, value] of Object.entries(variables)) {
			if (/^t\d+$/.test(name)) {
				if (fake.ownerType === 'Organization') {
					const team = groups[String(value)];
					owner[name] = team == null ? null : { id: team.id, slug: team.slug };
				}
			} else if (/^u\d+$/.test(name)) {
				const user = userNode(String(value));
				data[name] = user == null ? null : { id: user.id, login: user.login };
				if (user == null) {
					errors.push({ type: 'NOT_FOUND', path: [name], message: `Could not resolve '${String(value)}'` });
				}
				const submittedOnly = query.includes('states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED]');
				const login = String(value).toLowerCase();
				node[`r${name.slice(1)}`] = {
					totalCount:
						fake.reviewed.includes(login) || (!submittedOnly && fake.drafted.includes(login)) ? 1 : 0,
				};
			}
		}

		return {
			data: {
				...data,
				repository: {
					...repositoryIdentity,
					...(query.includes('fullDatabaseId') && { fullDatabaseId: '1010' }),
					owner: owner,
					isArchived: false,
					isDisabled: false,
					isLocked: false,
					viewerPermission: fake.permission,
				},
				node: node,
			},
			...(errors.length ? { errors: errors } : {}),
		};
	}

	if (query.startsWith('query PullRequestReviewRequests')) {
		const nodes = requestNodes(fake);
		const start = variables.cursor == null ? 0 : Number(variables.cursor);
		const end = start + fake.requestPageSize;
		return {
			data: {
				node: {
					...pullRequestNode(fake),
					reviewRequests: {
						nodes: nodes.slice(start, end),
						pageInfo: {
							hasNextPage: end < nodes.length,
							endCursor: end < nodes.length ? String(end) : null,
						},
					},
				},
			},
		};
	}

	if (query.startsWith('query PullRequestReviewUserOptions')) {
		const source = query.includes('collaborators(') ? 'collaborators' : 'assignableUsers';
		const needle = (typeof variables.search === 'string' ? variables.search : '').toLowerCase();
		const all = fake.collaborators.filter(login => login.toLowerCase().includes(needle));
		const start = typeof variables.after === 'string' ? Number(variables.after.slice(1)) : 0;
		const end = start + Number(variables.first);
		return {
			data: {
				repository: {
					id: repositoryIdentity.id,
					[source]: {
						nodes: all.slice(start, end).map(userNode),
						pageInfo: { hasNextPage: end < all.length, endCursor: end < all.length ? `c${end}` : null },
					},
				},
			},
		};
	}

	if (query.startsWith('mutation RerequestPullRequestReviews')) {
		const input = variables.input as { userIds: string[]; teamIds: string[] };
		for (const id of input.userIds) {
			const user = Object.values(people).find(person => person.id === id);
			if (user != null && !fake.pending.users.includes(user.login)) {
				fake.pending.users.push(user.login);
			}
		}
		for (const id of input.teamIds) {
			const team = Object.values(groups).find(group => group.id === id);
			if (team != null && !fake.pending.teams.includes(team.slug)) {
				fake.pending.teams.push(team.slug);
			}
		}
		return {
			data: {
				change: {
					pullRequest: {
						id: 'PR_42',
						number: 42,
						repository: { id: repositoryIdentity.id },
						reviewRequests: {
							nodes: requestNodes(fake),
							pageInfo: { hasNextPage: false, endCursor: null },
						},
					},
				},
			},
		};
	}

	if (query === 'GET /repositories/1010/teams') {
		const page = Number(call.url.searchParams.get('page'));
		const size = Number(call.url.searchParams.get('per_page'));
		const teams = fake.repositoryTeams.slice((page - 1) * size, page * size);
		const next = page * size < fake.repositoryTeams.length;
		return json(
			200,
			teams.map(team => ({ node_id: team.id, slug: team.slug, name: team.name })),
			next ? { link: `<https://api.github.com/repositories/1010/teams?page=${page + 1}>; rel="next"` } : {},
		);
	}

	if (query.endsWith(' /repositories/1010/pulls/42/requested_reviewers')) {
		const { reviewers = [], team_reviewers = [] } = variables as {
			reviewers?: string[];
			team_reviewers?: string[];
		};
		const add = call.query.startsWith('POST /');
		const update = (list: string[], values: string[]) =>
			add
				? [...list, ...values.filter(value => !list.some(item => item.toLowerCase() === value.toLowerCase()))]
				: list.filter(item => !values.some(value => value.toLowerCase() === item.toLowerCase()));
		fake.pending.users = update(fake.pending.users, reviewers);
		fake.pending.teams = update(fake.pending.teams, team_reviewers);
		return json(add ? 201 : 200, {
			node_id: 'PR_42',
			number: 42,
			base: { repo: { node_id: repositoryIdentity.id } },
			requested_reviewers: fake.pending.users.map(login => ({ login: login })),
			requested_teams: fake.pending.teams.map(slug => ({ slug: slug })),
		});
	}

	throw new Error(`Unexpected request: ${query}`);
}

async function withFake(
	setup: Partial<Fake>,
	run: (fixture: {
		manager: ReturnType<typeof createIntegrationService>;
		calls: Call[];
		fake: Fake;
		runtime: ReturnType<typeof createFakeRuntime>;
		storeSelected: (token: string) => Promise<boolean>;
	}) => Promise<void>,
	options?: { enterprise?: boolean; fetchMutation?: boolean },
) {
	const fake: Fake = {
		enterprise: options?.enterprise,
		viewer: 'selected-login',
		permission: 'WRITE',
		ownerType: 'Organization',
		state: 'OPEN',
		pending: { users: [], teams: [], others: 0 },
		reviewed: [],
		drafted: [],
		collaborators: [],
		repositoryTeams: [],
		nodeNumber: 42,
		requestPageSize: 100,
		...setup,
	};
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const storeSession = (id: string, token: string, enterprise = false) =>
		configured.storeSession(
			enterprise ? GitSelfManagedHostIntegrationId.CloudGitHubEnterprise : GitCloudHostIntegrationId.GitHub,
			{
				id: id,
				accessToken: token,
				account: { id: id, label: id },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: enterprise ? 'https://ghe.example.test' : 'github.com',
			},
		);
	await storeSession('primary', 'token-primary');
	await storeSession('selected', 'token-selected');
	if (options?.enterprise) {
		await storeSession('enterprise-selected', 'token-selected', true);
	}

	const calls: Call[] = [];
	const handle = async (input: string | URL, init: RequestInit | undefined, intent?: string) => {
		const requestUrl = new URL(String(input));
		const method = init?.method ?? 'GET';
		const parsed = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
		const isGraphql = requestUrl.pathname.endsWith('/graphql');
		const call: Call = {
			url: requestUrl,
			method: method,
			authorization: new Headers(init?.headers).get('authorization'),
			redirect: init?.redirect,
			query: isGraphql
				? String(parsed?.query).trim()
				: `${method} ${requestUrl.pathname.replace(/^\/api\/v3\//, '/')}`,
			variables: (isGraphql ? (parsed?.variables as Record<string, unknown>) : parsed) ?? {},
			...(intent != null && { intent: intent }),
		};
		calls.push(call);
		const result = (await fake.override?.(call)) ?? respond(fake, call);
		return result instanceof Response ? result : Response.json(result);
	};
	runtime.http.fetch = (input, init) => handle(input, init);
	if (options?.fetchMutation) {
		runtime.http.fetchMutation = (input, init, intent) => handle(input, init, intent);
	}
	const manager = createIntegrationService(runtime);
	try {
		await run({
			manager: manager,
			calls: calls,
			fake: fake,
			runtime: runtime,
			storeSelected: token =>
				options?.enterprise
					? storeSession('enterprise-selected', token, true)
					: storeSession('selected', token),
		});
	} finally {
		manager.dispose();
		configured.dispose();
	}
}

const writes = (calls: Call[]) =>
	calls.filter(call => call.method !== 'GET' && !call.query.startsWith('query') && call.query !== 'GET');

suite('IntegrationManager GitHub pull request review requests', () => {
	test('reads pending users and teams across pages with their identity and the capability', async () => {
		await withFake(
			{
				pending: { users: ['Ada', 'grace'], teams: ['core'], others: 1, codeOwners: ['core'] },
				requestPageSize: 2,
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.getPullRequestReviewRequests(target), {
					ok: true,
					pullRequest: snapshot,
					reviewRequests: {
						users: [
							{ kind: 'user', id: 'U_ada', login: 'Ada', name: 'Ada Lovelace', asCodeOwner: false },
							{ kind: 'user', id: 'U_grace', login: 'grace', asCodeOwner: false },
						],
						teams: [
							{
								kind: 'team',
								id: 'T_core',
								slug: 'core',
								organization: 'Org',
								name: 'Core',
								asCodeOwner: true,
							},
						],
						others: 1,
					},
					canRequestReviews: true,
				});
				assert.equal(calls.filter(call => call.query.startsWith('query PullRequestReviewRequests(')).length, 2);
				assert.ok(calls.every(call => call.authorization === 'token token-selected'));
			},
		);
	});

	test('reports a confirmed empty set apart from an unreadable one', async () => {
		await withFake({}, async ({ manager }) => {
			const empty = await manager.getPullRequestReviewRequests(target);
			assert.ok(empty.ok);
			assert.deepEqual(empty.reviewRequests, { users: [], teams: [], others: 0 });
		});
		await withFake(
			{
				override: call =>
					call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode({ nodeNumber: 42, state: 'OPEN' } as Fake),
										reviewRequests: null,
									},
								},
							}
						: undefined,
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.getPullRequestReviewRequests(target), { ok: false, reason: 'unknown' });
			},
		);
	});

	test('reports a page without nodes or without its next cursor as unknown', async () => {
		const pages = [
			{ nodes: null, pageInfo: { hasNextPage: false, endCursor: null } },
			{ nodes: [], pageInfo: { hasNextPage: true, endCursor: null } },
			{ nodes: [], pageInfo: null },
		];
		for (const page of pages) {
			await withFake(
				{
					override: call =>
						call.query.startsWith('query PullRequestReviewRequests(')
							? {
									data: {
										node: {
											...pullRequestNode({ nodeNumber: 42, state: 'OPEN' } as Fake),
											reviewRequests: page,
										},
									},
								}
							: undefined,
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.getPullRequestReviewRequests(target), {
						ok: false,
						reason: 'unknown',
					});
				},
			);
		}
	});

	test('counts a request for a reviewer the viewer cannot see in others', async () => {
		await withFake(
			{
				override: call =>
					call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode({ nodeNumber: 42, state: 'OPEN' } as Fake),
										reviewRequests: {
											nodes: [{ asCodeOwner: false, requestedReviewer: null }],
											pageInfo: { hasNextPage: false, endCursor: null },
										},
									},
								},
							}
						: undefined,
			},
			async ({ manager }) => {
				const result = await manager.getPullRequestReviewRequests(target);
				assert.ok(result.ok);
				assert.deepEqual(result.reviewRequests, { users: [], teams: [], others: 1 });
			},
		);
	});

	test('stops on a repeated page cursor', async () => {
		await withFake(
			{
				override: call =>
					call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode({ nodeNumber: 42, state: 'OPEN' } as Fake),
										reviewRequests: {
											nodes: [],
											pageInfo: { hasNextPage: true, endCursor: 'same' },
										},
									},
								},
							}
						: undefined,
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.getPullRequestReviewRequests(target), { ok: false, reason: 'unknown' });
				assert.equal(calls.filter(call => call.query.startsWith('query PullRequestReviewRequests(')).length, 2);
			},
		);
	});

	test('reports no capability for a reader or a closed pull request', async () => {
		await withFake({ permission: 'READ' }, async ({ manager }) => {
			const result = await manager.getPullRequestReviewRequests(target);
			assert.ok(result.ok && !result.canRequestReviews);
			const write = await manager.resolvePullRequestWriteTarget(target);
			assert.ok(write.ok);
			assert.equal(write.capabilities.requestReviews, false);
		});
		await withFake({ state: 'CLOSED', permission: 'TRIAGE' }, async ({ manager }) => {
			const result = await manager.getPullRequestReviewRequests(target);
			assert.ok(result.ok && result.canRequestReviews === false);
			const write = await manager.resolvePullRequestWriteTarget(target);
			assert.ok(write.ok);
			assert.equal(write.capabilities.requestReviews, false);
		});
		await withFake({ permission: 'TRIAGE' }, async ({ manager }) => {
			const write = await manager.resolvePullRequestWriteTarget(target);
			assert.ok(write.ok);
			assert.equal(write.capabilities.requestReviews, true);
		});
		await withFake({ permission: null }, async ({ manager }) => {
			const result = await manager.getPullRequestReviewRequests(target);
			assert.ok(result.ok);
			assert.equal(result.canRequestReviews, undefined);
			const write = await manager.resolvePullRequestWriteTarget(target);
			assert.ok(write.ok);
			assert.equal(write.capabilities.requestReviews, undefined);
		});
	});

	test('rejects another login and a stale node without writing', async () => {
		await withFake({ viewer: 'someone-else' }, async ({ manager, calls }) => {
			assert.deepEqual(
				await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
				{ ok: false, reason: 'account-mismatch' },
			);
			assert.deepEqual(await manager.getPullRequestReviewRequests(target), {
				ok: false,
				reason: 'account-mismatch',
			});
			assert.equal(writes(calls).length, 0);
		});
		await withFake({}, async ({ manager, calls, fake, storeSelected }) => {
			fake.override = async call => {
				if (!call.query.startsWith('query WriteViewer')) return undefined;

				await storeSelected('token-rotated');
				return { data: { viewer: { login: 'someone-else' } } };
			};
			assert.deepEqual(
				await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(writes(calls).length, 0);
		});
		await withFake({}, async ({ manager, calls, fake }) => {
			fake.override = call =>
				call.query.startsWith('query WriteViewer') ? { data: { viewer: null } } : undefined;
			assert.deepEqual(
				await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(writes(calls).length, 0);
		});
		await withFake({ nodeNumber: 7 }, async ({ manager, calls }) => {
			assert.deepEqual(
				await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
				{ ok: false, reason: 'not-found' },
			);
			assert.equal(writes(calls).length, 0);
		});
	});

	test('GHES reads pending requests and user pages without the write schema', async () => {
		await withFake(
			{ collaborators: ['Ada', 'grace'], pending: { users: ['Ada'], teams: ['core'], others: 0 } },
			async ({ manager, calls, fake }) => {
				const read = await manager.getPullRequestReviewRequests(enterprise);
				assert.ok(read.ok, JSON.stringify(read));
				assert.equal(read.pullRequest.domain, enterprise.domain);
				assert.equal(read.canRequestReviews, false);
				assert.equal(read.requestReviewsUnavailable, 'unsupported');
				assert.equal(read.reviewRequests.teams[0].slug, 'core');
				const page = await manager.listPullRequestReviewRequestOptions({
					...enterprise,
					kind: 'user',
					limit: 1,
				});
				assert.ok(page.ok && page.kind === 'user' && page.cursor);
				assert.ok(
					(
						await manager.listPullRequestReviewRequestOptions({
							...enterprise,
							kind: 'user',
							cursor: page.cursor,
						})
					).ok,
				);
				assert.ok(
					calls.every(
						call =>
							!call.query.includes('__type(') &&
							!call.query.includes('fullDatabaseId') &&
							call.url.pathname === '/api/graphql',
					),
				);
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.equal(calls.filter(call => call.method === 'GET').length, 0);
				fake.ownerType = 'User';
				const personal = await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' });
				assert.ok(personal.ok && personal.coverage === 'not-applicable');
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true },
		);
	});

	test('GHES refuses all writes before transport even with a complete schema and repository routes', async () => {
		await withFake(
			{ fullDatabaseId: '1010', permission: 'ADMIN', reviewed: ['ada'], repositoryTeams: [groups.core] },
			async ({ manager, calls }) => {
				const resolved = await manager.resolvePullRequestWriteTarget(enterprise);
				assert.ok(resolved.ok && resolved.capabilities.requestReviews === false);
				const read = await manager.getPullRequestReviewRequests(enterprise);
				assert.ok(
					read.ok && read.canRequestReviews === false && read.requestReviewsUnavailable === 'unsupported',
				);
				assert.ok((await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' })).ok);
				assert.ok(!calls.some(call => call.url.pathname.endsWith('/requested_reviewers')));
				const before = calls.length;
				for (const action of ['request', 'remove', 're-request'] as const) {
					for (const recipients of [
						{ users: ['Ada'] },
						{ teams: ['core'] },
						{ users: ['Ada'], teams: ['core'] },
					]) {
						assert.deepEqual(
							await manager.writePullRequestReviewRequests({
								...enterprise,
								...recipients,
								action: action,
							}),
							{ ok: false, reason: 'unsupported' },
						);
					}
				}
				assert.equal(calls.length, before);
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true, fetchMutation: true },
		);
	});

	test('GHES checks the selected host, account and canonical PR on reads', async () => {
		await withFake(
			{},
			async ({ manager, calls, fake }) => {
				assert.deepEqual(
					await manager.getPullRequestReviewRequests({ ...enterprise, domain: 'https://other.example.test' }),
					{ ok: false, reason: 'no-connection' },
				);
				assert.deepEqual(await manager.getPullRequestReviewRequests({ ...enterprise, domain: undefined }), {
					ok: false,
					reason: 'invalid-input',
				});
				assert.equal(calls.length, 0);
				assert.deepEqual(
					await manager.listPullRequestReviewRequestOptions({
						...enterprise,
						kind: 'user',
						expectedLogin: 'another',
					}),
					{ ok: false, reason: 'account-mismatch' },
				);
				fake.nodeNumber = 1;
				assert.deepEqual(await manager.getPullRequestReviewRequests(enterprise), {
					ok: false,
					reason: 'not-found',
				});
				fake.nodeNumber = 42;
				fake.enterprise = false;
				assert.deepEqual(await manager.getPullRequestReviewRequests(enterprise), {
					ok: false,
					reason: 'not-found',
				});
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true },
		);
	});

	test('GHES reports forbidden only for a known reader and preserves resource failures', async () => {
		await withFake(
			{ permission: 'READ', fullDatabaseId: '1010' },
			async ({ manager, fake, calls }) => {
				const read = await manager.getPullRequestReviewRequests(enterprise);
				assert.ok(read.ok && !read.canRequestReviews && read.requestReviewsUnavailable === 'forbidden');
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'user' }), {
					ok: false,
					reason: 'forbidden',
				});
				fake.permission = null;
				const unknown = await manager.getPullRequestReviewRequests(enterprise);
				assert.ok(
					unknown.ok && !unknown.canRequestReviews && unknown.requestReviewsUnavailable === 'unsupported',
				);
				fake.permission = 'WRITE';
				fake.override = call => (call.method === 'GET' ? json(404, { message: 'Not Found' }) : undefined);
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' }), {
					ok: false,
					reason: 'unsupported',
				});
				fake.override = call =>
					call.method === 'GET'
						? json(403, { message: 'You have exceeded a secondary rate limit' }, { 'retry-after': '60' })
						: undefined;
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' }), {
					ok: false,
					reason: 'rate-limit',
				});
				fake.override = call => (call.method === 'GET' ? json(403, { message: 'Forbidden' }) : undefined);
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' }), {
					ok: false,
					reason: 'forbidden',
				});
				fake.override = call =>
					call.query.startsWith('query PullRequestReviewRequests(')
						? json(403, { message: 'Forbidden' })
						: undefined;
				assert.deepEqual(await manager.getPullRequestReviewRequests(enterprise), {
					ok: false,
					reason: 'forbidden',
				});
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true },
		);
	});

	test('GHES discards a read when the selected credential rotates', async () => {
		await withFake(
			{},
			async ({ manager, fake, calls, storeSelected }) => {
				fake.override = async call => {
					if (call.query.startsWith('query PullRequestReviewRequests(')) {
						await storeSelected('token-rotated');
					}
					return undefined;
				};
				assert.deepEqual(await manager.getPullRequestReviewRequests(enterprise), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true },
		);
	});

	test('GHES pages teams only by verified repository ID on the selected installation', async () => {
		await withFake(
			{ fullDatabaseId: '1010', repositoryTeams: [groups.core, groups.docs] },
			async ({ manager, calls, fake }) => {
				const teams = await manager.listPullRequestReviewRequestOptions({
					...enterprise,
					kind: 'team',
					limit: 1,
				});
				assert.ok(teams.ok && teams.cursor && teams.pullRequest.domain === enterprise.domain);
				const next = await manager.listPullRequestReviewRequestOptions({
					...enterprise,
					kind: 'team',
					limit: 1,
					cursor: teams.cursor,
				});
				assert.ok(next.ok && next.kind === 'team' && next.teams[0].slug === 'docs');
				assert.ok(
					calls.every(
						call =>
							call.url.origin === enterprise.domain &&
							call.authorization === 'token token-selected' &&
							call.redirect === 'error' &&
							(call.url.pathname === '/api/graphql' ||
								call.url.pathname === '/api/v3/repositories/1010/teams'),
					),
				);
				fake.override = call =>
					call.query.startsWith('query PullRequestReviewTeamRepository')
						? { data: { node: { id: 'another', fullDatabaseId: '1010' } } }
						: undefined;
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...enterprise, kind: 'team' }), {
					ok: false,
					reason: 'not-found',
				});
				assert.equal(calls.filter(call => call.method === 'GET').length, 2);
				assert.equal(writes(calls).length, 0);
			},
			{ enterprise: true },
		);
	});

	suite('options', () => {
		test('pages collaborators for a writer, excludes the author and binds the cursor', async () => {
			await withFake({ collaborators: ['Author', 'Ada', 'grace', 'linus'] }, async ({ manager }) => {
				const first = await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user', limit: 2 });
				assert.ok(first.ok && first.kind === 'user');
				assert.equal(first.coverage, 'collaborators');
				assert.deepEqual(
					first.users.map(user => user.login),
					['Ada'],
				);
				assert.ok(first.cursor);

				const second = await manager.listPullRequestReviewRequestOptions({
					...target,
					kind: 'user',
					limit: 2,
					cursor: first.cursor,
				});
				assert.ok(second.ok && second.kind === 'user');
				assert.deepEqual(
					second.users.map(user => user.login),
					['grace', 'linus'],
				);
				assert.equal(second.cursor, undefined);

				for (const other of [
					{ ...target, kind: 'team' as const, cursor: first.cursor },
					{ ...target, kind: 'user' as const, query: 'gr', cursor: first.cursor },
					{ ...target, kind: 'user' as const, connectionId: 'primary', cursor: first.cursor },
					{ ...target, kind: 'user' as const, cursor: 'not-a-cursor!' },
				]) {
					assert.deepEqual(await manager.listPullRequestReviewRequestOptions(other), {
						ok: false,
						reason: 'invalid-input',
					});
				}
			});
		});

		test('reports a user page whose cursor does not advance as unknown', async () => {
			await withFake({ collaborators: ['Ada', 'grace', 'linus'] }, async ({ manager, fake }) => {
				fake.override = call =>
					call.query.startsWith('query PullRequestReviewUserOptions')
						? {
								data: {
									repository: {
										id: repositoryIdentity.id,
										collaborators: {
											nodes: [],
											pageInfo: { hasNextPage: true, endCursor: 'c1' },
										},
									},
								},
							}
						: undefined;
				const first = await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user', limit: 1 });
				assert.ok(first.ok && first.kind === 'user' && first.cursor != null);

				assert.deepEqual(
					await manager.listPullRequestReviewRequestOptions({
						...target,
						kind: 'user',
						limit: 1,
						cursor: first.cursor,
					}),
					{ ok: false, reason: 'unknown' },
				);
			});
		});

		test('rejects a cursor for another login or pull request', async () => {
			await withFake({ collaborators: ['Ada', 'grace', 'linus'] }, async ({ manager, fake }) => {
				const first = await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user', limit: 1 });
				assert.ok(first.ok && first.cursor);

				fake.viewer = 'other-login';
				assert.deepEqual(
					await manager.listPullRequestReviewRequestOptions({
						...target,
						expectedLogin: 'Other-Login',
						kind: 'user',
						limit: 1,
						cursor: first.cursor,
					}),
					{ ok: false, reason: 'invalid-input' },
				);

				fake.viewer = 'selected-login';
				fake.override = call =>
					call.query.startsWith('query PullRequestReviewRequestTarget')
						? (() => {
								fake.override = undefined;
								const response = respond(fake, call) as { data: { node: { id: string } } };
								response.data.node.id = 'PR_43';
								return response;
							})()
						: undefined;
				assert.deepEqual(
					await manager.listPullRequestReviewRequestOptions({
						...target,
						expectedNodeId: 'PR_43',
						kind: 'user',
						limit: 1,
						cursor: first.cursor,
					}),
					{ ok: false, reason: 'invalid-input' },
				);
			});
		});

		test('reports an unreadable option page as unknown, not as bad input', async () => {
			await withFake(
				{
					override: call =>
						call.query.startsWith('query PullRequestReviewUserOptions')
							? { data: { repository: { id: 'R_other', collaborators: null } } }
							: undefined,
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user' }), {
						ok: false,
						reason: 'unknown',
					});
				},
			);
		});

		test('reports a user page with a null node or without its next cursor as unknown', async () => {
			const connections = [
				{ nodes: [null], pageInfo: { hasNextPage: false, endCursor: null } },
				{ nodes: null, pageInfo: { hasNextPage: false, endCursor: null } },
				{ nodes: [], pageInfo: { hasNextPage: true, endCursor: null } },
			];
			for (const connection of connections) {
				await withFake(
					{
						override: call =>
							call.query.startsWith('query PullRequestReviewUserOptions')
								? { data: { repository: { id: repositoryIdentity.id, collaborators: connection } } }
								: undefined,
					},
					async ({ manager }) => {
						assert.deepEqual(
							await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user' }),
							{ ok: false, reason: 'unknown' },
						);
					},
				);
			}
		});

		test('reports a user option with a malformed name as unknown', async () => {
			await withFake(
				{
					override: call =>
						call.query.startsWith('query PullRequestReviewUserOptions')
							? {
									data: {
										repository: {
											id: repositoryIdentity.id,
											collaborators: {
												nodes: [{ id: 'U_ada', login: 'Ada', name: 5, avatarUrl: null }],
												pageInfo: { hasNextPage: false, endCursor: null },
											},
										},
									},
								}
							: undefined,
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user' }), {
						ok: false,
						reason: 'unknown',
					});
				},
			);
		});

		test('does not list teams without the repository id', async () => {
			await withFake({ repositoryTeams: [groups.core] }, async ({ manager, calls, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('query PullRequestReviewRequestTarget')) return undefined;

					const response = respond(fake, call) as { data: { repository: Record<string, unknown> } };
					delete response.data.repository.fullDatabaseId;
					return response;
				};
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'team' }), {
					ok: false,
					reason: 'unknown',
				});
				assert.ok(calls.every(call => !call.query.startsWith('GET /repositories/')));
			});
		});

		test('reports a malformed team as unknown instead of dropping it', async () => {
			await withFake(
				{
					override: call =>
						call.query === 'GET /repositories/1010/teams'
							? json(200, [{ node_id: 'T_core', slug: 'core', name: 'Core' }, { slug: 'docs' }])
							: undefined,
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'team' }), {
						ok: false,
						reason: 'unknown',
					});
				},
			);
		});

		test('falls back to assignable users for triage and refuses a reader', async () => {
			await withFake({ permission: 'TRIAGE', collaborators: ['Ada'] }, async ({ manager, calls }) => {
				const result = await manager.listPullRequestReviewRequestOptions({
					...target,
					kind: 'user',
					query: 'a',
				});
				assert.ok(result.ok && result.kind === 'user');
				assert.equal(result.coverage, 'assignable-users');
				assert.ok(calls.some(call => call.query.includes('assignableUsers(')));
			});
			await withFake({ permission: 'READ' }, async ({ manager }) => {
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'user' }), {
					ok: false,
					reason: 'forbidden',
				});
			});
		});

		test('searches repository teams across REST pages and resumes inside a page', async () => {
			const repositoryTeams = Array.from({ length: 150 }, (_, index) => ({
				id: `T_${index}`,
				slug: index % 50 === 7 ? `platform-${index}` : `team-${index}`,
				name: `Team ${index}`,
			}));
			await withFake({ repositoryTeams: repositoryTeams }, async ({ manager, calls }) => {
				const first = await manager.listPullRequestReviewRequestOptions({
					...target,
					kind: 'team',
					query: 'platform',
					limit: 2,
				});
				assert.ok(first.ok && first.kind === 'team');
				assert.equal(first.coverage, 'repository-teams');
				assert.deepEqual(
					first.teams.map(team => team.slug),
					['platform-7', 'platform-57'],
				);
				assert.ok(first.cursor);

				const second = await manager.listPullRequestReviewRequestOptions({
					...target,
					kind: 'team',
					query: 'platform',
					limit: 2,
					cursor: first.cursor,
				});
				assert.ok(second.ok && second.kind === 'team');
				assert.deepEqual(second.teams, [
					{ kind: 'team', id: 'T_107', slug: 'platform-107', organization: 'Org', name: 'Team 107' },
				]);
				assert.equal(second.cursor, undefined);
				assert.ok(
					calls
						.filter(call => call.query === 'GET /repositories/1010/teams')
						.every(call => call.url.searchParams.get('per_page') === '100'),
				);
			});
		});

		test('reports teams as not applicable on a personal repository', async () => {
			await withFake({ ownerType: 'User' }, async ({ manager, calls }) => {
				assert.deepEqual(await manager.listPullRequestReviewRequestOptions({ ...target, kind: 'team' }), {
					ok: true,
					kind: 'team',
					pullRequest: snapshot,
					teams: [],
					coverage: 'not-applicable',
				});
				assert.ok(!calls.some(call => call.query.startsWith('GET ')));
			});
		});
	});

	suite('writes', () => {
		test('requests users and teams with one POST, keeps other requests and confirms with a read-back', async () => {
			await withFake(
				{ pending: { users: ['linus'], teams: ['docs'], others: 0 } },
				async ({ manager, calls, runtime }) => {
					const result = await manager.writePullRequestReviewRequests({
						...target,
						action: 'request',
						users: ['ada', 'ADA'],
						teams: ['core'],
					});
					assert.ok(result.ok);
					assert.equal(result.status, 'requested');
					assert.deepEqual(
						result.snapshot?.reviewRequests.users.map(user => user.login),
						['linus', 'Ada'],
					);
					assert.deepEqual(
						result.snapshot?.reviewRequests.teams.map(team => team.slug),
						['docs', 'core'],
					);
					const [write, ...rest] = writes(calls);
					assert.equal(rest.length, 0);
					assert.equal(write.query, 'POST /repositories/1010/pulls/42/requested_reviewers');
					assert.deepEqual(write.variables, { reviewers: ['Ada'], team_reviewers: ['core'] });
					assert.equal(write.redirect, 'error');
					assert.equal(runtime.deletePullRequestsCalls, 1);
				},
			);
		});

		test('removes only the named recipient with one DELETE', async () => {
			await withFake(
				{ pending: { users: ['Ada', 'grace'], teams: ['core'], others: 0 } },
				async ({ manager, calls }) => {
					const result = await manager.writePullRequestReviewRequests({
						...target,
						action: 'remove',
						users: ['ada'],
					});
					assert.ok(result.ok && result.status === 'removed');
					assert.deepEqual(
						result.snapshot?.reviewRequests.users.map(user => user.login),
						['grace'],
					);
					assert.equal(result.snapshot?.reviewRequests.teams.length, 1);
					const [write, ...rest] = writes(calls);
					assert.equal(rest.length, 0);
					assert.equal(write.query, 'DELETE /repositories/1010/pulls/42/requested_reviewers');
					assert.deepEqual(write.variables, { reviewers: ['Ada'], team_reviewers: [] });
				},
			);
		});

		test('re-requests a reviewer through rerequestReviews with canonical node ids', async () => {
			await withFake({ reviewed: ['grace'] }, async ({ manager, calls }) => {
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 're-request',
					users: ['grace'],
					teams: ['core'],
				});
				assert.ok(result.ok && result.status === 're-requested');
				const [write, ...rest] = writes(calls);
				assert.equal(rest.length, 0);
				assert.match(write.query, /^mutation RerequestPullRequestReviews/);
				assert.deepEqual(write.variables, {
					input: { pullRequestId: 'PR_42', userIds: ['U_grace'], teamIds: ['T_core'] },
				});
			});
		});

		test('writes to the preflight repository id after its name moves to another repository', async () => {
			await withFake({}, async ({ manager, calls, fake }) => {
				fake.override = call =>
					call.url.pathname === '/repos/Org/Repo/pulls/42/requested_reviewers'
						? json(201, {
								node_id: 'PR_other',
								number: 42,
								base: { repo: { node_id: 'R_other' } },
								requested_reviewers: [{ login: 'Ada' }],
								requested_teams: [],
							})
						: undefined;
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					users: ['Ada'],
				});
				assert.ok(result.ok && result.status === 'requested');
				assert.deepEqual(
					writes(calls).map(call => call.query),
					['POST /repositories/1010/pulls/42/requested_reviewers'],
				);
			});
		});

		test('does not write when the preflight is incomplete', async () => {
			type Data = {
				repository: Record<string, unknown> & { owner: Record<string, unknown> };
				node: Record<string, unknown>;
			} & Record<string, unknown>;
			type Case = {
				name: string;
				input: Pick<PullRequestReviewRequestWriteOptions, 'action' | 'users' | 'teams'>;
				setup?: Partial<Fake>;
				mutate: (data: Data) => void;
			};
			const cases: Case[] = [
				...[undefined, null, '0', '-1', '1.5', '10/../11', 1010].map((id): Case => ({
					name: `repository id ${String(id)}`,
					input: { action: 'remove', users: ['Ada'] },
					mutate: (data: Data) => {
						data.repository.fullDatabaseId = id;
					},
				})),
				{
					name: 'unreadable reviews',
					input: { action: 're-request', users: ['grace'] },
					setup: { reviewed: ['grace'] },
					mutate: data => {
						data.node.r0 = null;
					},
				},
				{
					name: 'a user missing without an error',
					input: { action: 'request', users: ['Ada'] },
					mutate: data => {
						data.u0 = null;
					},
				},
				{
					name: 'a malformed user',
					input: { action: 'request', users: ['Ada'] },
					mutate: data => {
						data.u0 = { id: 5, login: 'Ada' };
					},
				},
				{
					name: 'a malformed team',
					input: { action: 'request', teams: ['core'] },
					mutate: data => {
						data.repository.owner.t0 = { id: 'T_core' };
					},
				},
				{
					name: 'an unknown owner type',
					input: { action: 'request', teams: ['core'] },
					mutate: data => {
						data.repository.owner.__typename = 'Enterprise';
					},
				},
				{
					name: 'a malformed owner login',
					input: { action: 'request', users: ['Ada'] },
					mutate: data => {
						data.repository.owner.login = 7;
					},
				},
				{
					name: 'a malformed author',
					input: { action: 'request', users: ['Ada'] },
					mutate: data => {
						data.node.author = { login: 7 };
					},
				},
			];
			for (const { name, input, setup, mutate } of cases) {
				await withFake(setup ?? {}, async ({ manager, calls, fake }) => {
					fake.override = call => {
						if (!call.query.startsWith('query PullRequestReviewRequestTarget')) return undefined;

						const response = respond(fake, call) as { data: Data };
						mutate(response.data);
						return response;
					};
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({ ...target, ...input }),
						{ ok: false, reason: 'unknown' },
						name,
					);
					assert.equal(writes(calls).length, 0, name);
				});
			}
		});

		test('does not confirm a team remove from a receipt with a malformed team', async () => {
			await withFake({ pending: { users: [], teams: ['core'], others: 0 } }, async ({ manager, fake }) => {
				fake.override = call => {
					if (call.query.startsWith('DELETE /')) {
						return json(200, {
							node_id: 'PR_42',
							number: 42,
							base: { repo: { node_id: repositoryIdentity.id } },
							requested_reviewers: [],
							requested_teams: [{}],
						});
					}

					return call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode(fake),
										reviewRequests: {
											nodes: null,
											pageInfo: { hasNextPage: false, endCursor: null },
										},
									},
								},
							}
						: undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'remove', teams: ['core'] }),
					{ ok: false, reason: 'outcome-unknown' },
				);
			});
		});

		test('re-requests only a reviewer with a submitted review', async () => {
			await withFake({ drafted: ['grace'] }, async ({ manager, calls }) => {
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 're-request', users: ['grace'] }),
					{
						ok: false,
						reason: 'invalid-recipient',
						recipients: [{ kind: 'user', login: 'grace', reason: 'not-reviewer' }],
					},
				);
				assert.equal(writes(calls).length, 0);
			});
		});

		test('requests a review on a pull request whose author was deleted', async () => {
			await withFake({}, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('query PullRequestReviewRequestTarget')) return undefined;

					const response = respond(fake, call) as { data: { node: Record<string, unknown> } };
					response.data.node.author = null;
					return response;
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					users: ['Ada'],
				});
				assert.ok(result.ok && result.status === 'requested');
			});
		});

		test('does not tolerate a preflight error outside a login lookup or without data', async () => {
			const cases = [
				{
					toResponse: (data: object) => ({
						data: data,
						errors: [
							{ type: 'NOT_FOUND', path: ['u0'], message: 'Could not resolve' },
							{ type: 'FORBIDDEN', path: ['repository'], message: 'Forbidden' },
						],
					}),
					reason: 'not-found',
				},
				{
					toResponse: () => ({
						data: null,
						errors: [{ type: 'NOT_FOUND', path: ['u0'], message: 'Could not resolve' }],
					}),
					reason: 'unknown',
				},
			];
			for (const { toResponse, reason } of cases) {
				await withFake({}, async ({ manager, calls, fake }) => {
					fake.override = call => {
						if (!call.query.startsWith('query PullRequestReviewRequestTarget')) return undefined;

						return toResponse((respond(fake, call) as { data: object }).data);
					};
					const result = await manager.writePullRequestReviewRequests({
						...target,
						action: 'request',
						users: ['ghost-user'],
					});
					assert.deepEqual(result, { ok: false, reason: reason });
					assert.equal(writes(calls).length, 0);
				});
			}
		});

		test('falls back to the read-back when a re-request receipt has no repository', async () => {
			await withFake({ reviewed: ['grace'] }, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('mutation RerequestPullRequestReviews')) return undefined;

					const response = respond(fake, call) as {
						data: { change: { pullRequest: Record<string, unknown> } };
					};
					response.data.change.pullRequest.repository = null;
					return response;
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 're-request',
					users: ['grace'],
				});
				assert.ok(result.ok && result.status === 're-requested');
				assert.deepEqual(
					result.snapshot?.reviewRequests.users.map(user => user.login),
					['grace'],
				);
			});
		});

		test('does not confirm a remove from an unreadable receipt and read-back', async () => {
			await withFake({ pending: { users: ['Ada'], teams: [], others: 0 } }, async ({ manager, fake }) => {
				fake.override = call => {
					if (call.query.startsWith('DELETE /')) {
						return json(200, {
							node_id: 'PR_42',
							number: 42,
							base: { repo: { node_id: repositoryIdentity.id } },
							requested_reviewers: [{ login: null }],
							requested_teams: [],
						});
					}

					return call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode(fake),
										reviewRequests: {
											nodes: null,
											pageInfo: { hasNextPage: false, endCursor: null },
										},
									},
								},
							}
						: undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'remove', users: ['Ada'] }),
					{ ok: false, reason: 'outcome-unknown' },
				);
			});
		});

		test('does not confirm a re-request from a truncated receipt and an unreadable read-back', async () => {
			await withFake({ reviewed: ['grace'] }, async ({ manager, fake }) => {
				fake.override = call => {
					if (call.query.startsWith('mutation RerequestPullRequestReviews')) {
						const response = respond(fake, call) as {
							data: { change: { pullRequest: { reviewRequests: { pageInfo: object } } } };
						};
						response.data.change.pullRequest.reviewRequests.pageInfo = {
							hasNextPage: true,
							endCursor: 'c1',
						};
						return response;
					}

					return call.query.startsWith('query PullRequestReviewRequests(')
						? {
								data: {
									node: {
										...pullRequestNode(fake),
										reviewRequests: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } },
									},
								},
							}
						: undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 're-request', users: ['grace'] }),
					{ ok: false, reason: 'outcome-unknown' },
				);
			});
		});

		const rejections: {
			name: string;
			setup?: Partial<Fake>;
			input: Partial<PullRequestReviewRequestWriteOptions>;
			recipients: object[];
		}[] = [
			{
				name: 'an unknown login',
				input: { action: 'request', users: ['ghost-user', 'Ada'] },
				recipients: [{ kind: 'user', login: 'ghost-user', reason: 'not-found' }],
			},
			{
				name: 'the author',
				input: { action: 'request', users: ['author'] },
				recipients: [{ kind: 'user', login: 'Author', reason: 'author' }],
			},
			{
				name: 'an unknown team',
				input: { action: 'request', teams: ['missing'] },
				recipients: [{ kind: 'team', slug: 'missing', reason: 'not-found' }],
			},
			{
				name: 'a team on a personal repository',
				setup: { ownerType: 'User' },
				input: { action: 'request', teams: ['core'] },
				recipients: [{ kind: 'team', slug: 'core', reason: 'not-found' }],
			},
			{
				name: 're-requesting someone who never reviewed',
				input: { action: 're-request', users: ['linus'] },
				recipients: [{ kind: 'user', login: 'linus', reason: 'not-reviewer' }],
			},
		];
		for (const { name, setup, input, recipients } of rejections) {
			test(`refuses ${name} as an invalid recipient without writing`, async () => {
				await withFake(setup ?? {}, async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({
							...target,
							...input,
						} as PullRequestReviewRequestWriteOptions),
						{ ok: false, reason: 'invalid-recipient', recipients: recipients },
					);
					assert.equal(writes(calls).length, 0);
				});
			});
		}

		test('attributes a non-collaborator refusal only when GitHub names one recipient', async () => {
			const notCollaborator = (call: Call) =>
				call.query.startsWith('POST /')
					? json(422, {
							message:
								'Reviews may only be requested from collaborators. One or more ... is not a collaborator of the repository.',
						})
					: undefined;
			await withFake({ override: notCollaborator }, async ({ manager, calls }) => {
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['linus'] }),
					{
						ok: false,
						reason: 'invalid-recipient',
						recipients: [{ kind: 'user', login: 'linus', reason: 'not-collaborator' }],
					},
				);
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({
						...target,
						action: 'request',
						users: ['linus'],
						teams: ['core'],
					}),
					{ ok: false, reason: 'invalid-recipient' },
				);
				assert.equal(writes(calls).length, 2);
			});
		});

		const failures: { name: string; response: () => Response; reason: string }[] = [
			{
				name: 'a denied write',
				response: () => json(403, { message: 'Resource not accessible' }),
				reason: 'forbidden',
			},
			{
				name: 'a secondary rate limit',
				response: () =>
					json(403, { message: 'You have exceeded a secondary rate limit' }, { 'retry-after': '60' }),
				reason: 'rate-limit',
			},
			{
				name: 'a vanished pull request',
				response: () => json(404, { message: 'Not Found' }),
				reason: 'not-found',
			},
			{
				name: 'a generic validation error',
				response: () => json(422, { message: 'Validation Failed' }),
				reason: 'invalid-input',
			},
			{
				name: 'a gateway timeout',
				response: () => json(504, { message: 'Gateway Timeout' }),
				reason: 'outcome-unknown',
			},
		];
		for (const { name, response, reason } of failures) {
			test(`maps ${name} to ${reason} and sends the write once`, async () => {
				await withFake(
					{ override: call => (call.query.startsWith('POST /') ? response() : undefined) },
					async ({ manager, calls }) => {
						assert.deepEqual(
							await manager.writePullRequestReviewRequests({
								...target,
								action: 'request',
								users: ['Ada'],
							}),
							{ ok: false, reason: reason },
						);
						assert.equal(writes(calls).length, 1);
					},
				);
			});
		}

		test('reports a lost reply as uncertain without sending it again', async () => {
			await withFake(
				{
					override: call => {
						if (call.query.startsWith('DELETE /')) throw new TypeError('socket hang up');
						return undefined;
					},
				},
				async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({ ...target, action: 'remove', teams: ['core'] }),
						{ ok: false, reason: 'outcome-unknown' },
					);
					assert.equal(writes(calls).length, 1);
				},
			);
		});

		test('returns a confirmed write without a snapshot when the read-back fails', async () => {
			let wrote = false;
			await withFake(
				{
					override: call => {
						if (call.query.startsWith('POST /')) {
							wrote = true;
						} else if (wrote && call.query.startsWith('query PullRequestReviewRequests(')) {
							return json(502, { message: 'Bad Gateway' });
						}
						return undefined;
					},
				},
				async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
						{ ok: true, status: 'requested' },
					);
					assert.equal(writes(calls).length, 1);
				},
			);
		});

		test('confirms a team request by its receipt without a snapshot after GitHub reassigns it', async () => {
			await withFake({}, async ({ manager, fake }) => {
				fake.override = call => {
					if (
						call.query.startsWith('query PullRequestReviewRequests(') &&
						fake.pending.teams.includes('core')
					) {
						fake.pending = { users: ['linus'], teams: [], others: 0 };
					}
					return undefined;
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					teams: ['core'],
				});
				assert.deepEqual(result, { ok: true, status: 'requested' });
			});
		});

		test('reports uncertainty when neither the receipt nor the read-back shows the change', async () => {
			await withFake(
				{
					reviewed: ['grace'],
					override: call =>
						call.query.startsWith('mutation RerequestPullRequestReviews')
							? {
									data: {
										change: {
											pullRequest: {
												id: 'PR_42',
												number: 42,
												repository: { id: repositoryIdentity.id },
												reviewRequests: {
													nodes: [],
													pageInfo: { hasNextPage: false, endCursor: null },
												},
											},
										},
									},
								}
							: undefined,
				},
				async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({
							...target,
							action: 're-request',
							users: ['grace'],
						}),
						{ ok: false, reason: 'outcome-unknown' },
					);
					assert.equal(writes(calls).length, 1);
				},
			);
		});

		const rerequestFailures: { name: string; response: () => Response | object }[] = [
			{
				name: 'a lost reply',
				response: () => {
					throw new TypeError('socket hang up');
				},
			},
			{ name: 'a server error', response: () => json(502, { message: 'Bad Gateway' }) },
			{
				name: 'an error beside the change',
				response: () => ({
					data: { change: { pullRequest: null } },
					errors: [{ type: 'INTERNAL', message: 'Something went wrong' }],
				}),
			},
		];
		for (const { name, response } of rerequestFailures) {
			test(`reports ${name} to a re-request as uncertain and sends it once`, async () => {
				await withFake(
					{
						reviewed: ['grace'],
						override: call =>
							call.query.startsWith('mutation RerequestPullRequestReviews') ? response() : undefined,
					},
					async ({ manager, calls }) => {
						assert.deepEqual(
							await manager.writePullRequestReviewRequests({
								...target,
								action: 're-request',
								users: ['grace'],
							}),
							{ ok: false, reason: 'outcome-unknown' },
						);
						assert.equal(writes(calls).length, 1);
					},
				);
			});
		}

		test('confirms a re-request with the read-back when its receipt is malformed', async () => {
			await withFake({ reviewed: ['grace'] }, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('mutation RerequestPullRequestReviews')) return undefined;

					respond(fake, call);
					return {
						data: {
							change: {
								pullRequest: {
									id: 'PR_42',
									number: 42,
									repository: { id: repositoryIdentity.id },
									reviewRequests: {
										nodes: [
											{
												asCodeOwner: false,
												requestedReviewer: {
													__typename: 'Team',
													id: 'T_x',
													slug: 'x',
													organization: null,
												},
											},
										],
										pageInfo: { hasNextPage: false, endCursor: null },
									},
								},
							},
						},
					};
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 're-request',
					users: ['grace'],
				});
				assert.ok(result.ok && result.status === 're-requested');
				assert.deepEqual(
					result.snapshot?.reviewRequests.users.map(user => user.login),
					['grace'],
				);
			});
		});

		test('confirms a team request whose receipt already lists members instead of the team', async () => {
			await withFake({}, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('POST /')) return undefined;

					fake.override = undefined;
					fake.pending = { users: ['linus'], teams: [], others: 0 };
					return json(201, {
						node_id: 'PR_42',
						number: 42,
						base: { repo: { node_id: repositoryIdentity.id } },
						requested_reviewers: [{ login: 'linus' }],
						requested_teams: [],
					});
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', teams: ['core'] }),
					{ ok: true, status: 'requested' },
				);
			});
		});

		test('does not tolerate a resolved login that also carries an error', async () => {
			await withFake({}, async ({ manager, calls, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('query PullRequestReviewRequestTarget')) return undefined;

					return {
						...respond(fake, call),
						errors: [{ type: 'NOT_FOUND', path: ['u0'], message: 'Could not resolve' }],
					};
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					users: ['Ada'],
				});
				assert.deepEqual(result, { ok: false, reason: 'not-found' });
				assert.equal(writes(calls).length, 0);
			});
		});

		test('reports a remove whose receipt still lists the reviewer as uncertain', async () => {
			await withFake({ pending: { users: ['Ada'], teams: [], others: 0 } }, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('DELETE /')) return undefined;

					fake.override = undefined;
					return json(200, {
						node_id: 'PR_42',
						number: 42,
						base: { repo: { node_id: repositoryIdentity.id } },
						requested_reviewers: [{ login: 'Ada' }],
						requested_teams: [],
					});
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'remove', users: ['Ada'] }),
					{ ok: false, reason: 'outcome-unknown' },
				);
			});
		});

		test('confirms with the read-back when the receipt is unreadable', async () => {
			await withFake({}, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('POST /')) return undefined;

					fake.override = undefined;
					respond(fake, call);
					return json(201, { message: 'Created' });
				};
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					users: ['Ada'],
				});
				assert.ok(result.ok && result.status === 'requested');
				assert.deepEqual(
					result.snapshot?.reviewRequests.users.map(user => user.login),
					['Ada'],
				);
			});
		});

		test('omits a snapshot that still shows a removed reviewer', async () => {
			await withFake({ pending: { users: ['Ada'], teams: [], others: 0 } }, async ({ manager, fake }) => {
				fake.override = call => {
					if (!call.query.startsWith('DELETE /')) return undefined;

					const receipt = respond(fake, call);
					fake.pending.users = ['Ada'];
					return receipt;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'remove', users: ['Ada'] }),
					{ ok: true, status: 'removed' },
				);
			});
		});

		test('resolves recipients before a remove', async () => {
			await withFake({ pending: { users: ['Ada'], teams: [], others: 0 } }, async ({ manager, calls }) => {
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'remove', users: ['Adaa'] }),
					{
						ok: false,
						reason: 'invalid-recipient',
						recipients: [{ kind: 'user', login: 'Adaa', reason: 'not-found' }],
					},
				);
				assert.equal(writes(calls).length, 0);
			});
		});

		test('accepts an Enterprise Managed User login', async () => {
			await withFake({}, async ({ manager, calls }) => {
				const result = await manager.writePullRequestReviewRequests({
					...target,
					action: 'request',
					users: ['mona_acme'],
				});
				assert.ok(result.ok && result.status === 'requested');
				assert.deepEqual(writes(calls)[0].variables, { reviewers: ['mona_acme'], team_reviewers: [] });
			});
		});

		test('sends writes through the host mutation transport', async () => {
			await withFake(
				{ reviewed: ['grace'] },
				async ({ manager, calls }) => {
					assert.ok(
						(await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }))
							.ok,
					);
					assert.ok(
						(
							await manager.writePullRequestReviewRequests({
								...target,
								action: 're-request',
								users: ['grace'],
							})
						).ok,
					);
					const sent = writes(calls);
					assert.equal(sent.length, 2);
					for (const write of sent) {
						assert.equal(write.intent, 'mutation');
						assert.equal(write.redirect, 'error');
					}
					assert.ok(calls.filter(call => !sent.includes(call)).every(call => call.intent == null));
				},
				{ fetchMutation: true },
			);
		});

		test('does not write after the selected credential changes during preflight', async () => {
			await withFake({}, async ({ manager, calls, fake, storeSelected }) => {
				fake.override = async call => {
					if (call.query.startsWith('query PullRequestReviewRequestTarget')) {
						await storeSelected('token-rotated');
					}
					return undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
					{ ok: false, reason: 'no-connection' },
				);
				assert.equal(writes(calls).length, 0);
			});
		});

		test('returns a confirmed write without a snapshot when the credential changes during the write', async () => {
			await withFake({}, async ({ manager, calls, fake, storeSelected }) => {
				fake.override = async call => {
					if (call.query.startsWith('POST /')) {
						await storeSelected('token-rotated');
					}
					return undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
					{ ok: true, status: 'requested', credentialChanged: true },
				);
				assert.equal(writes(calls).length, 1);
				assert.ok(calls.every(call => call.authorization === 'token token-selected'));
			});
		});

		test('drops the snapshot when the credential changes during the read-back', async () => {
			await withFake({}, async ({ manager, fake, storeSelected }) => {
				let wrote = false;
				fake.override = async call => {
					if (call.query.startsWith('POST /')) {
						wrote = true;
					} else if (wrote && call.query.startsWith('query PullRequestReviewRequests(')) {
						await storeSelected('token-rotated');
					}
					return undefined;
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
					{ ok: true, status: 'requested', credentialChanged: true },
				);
			});
		});

		test('drops the snapshot when the credential changes after the write settles', async () => {
			await withFake({}, async ({ manager, calls, fake, runtime }) => {
				let armed = false;
				let rotated = false;
				fake.override = call => {
					if (
						call.query.startsWith('query PullRequestReviewRequests(') &&
						calls.some(c => c.query.startsWith('POST /'))
					) {
						armed = true;
					}
					return undefined;
				};
				const getSecret = runtime.storage.getSecret.bind(runtime.storage);
				runtime.storage.getSecret = async key => {
					const value = await getSecret(key);
					if (!armed || !value?.includes('token-selected')) return value;

					rotated = true;
					return value.replaceAll('token-selected', 'token-rotated');
				};
				assert.deepEqual(
					await manager.writePullRequestReviewRequests({ ...target, action: 'request', users: ['Ada'] }),
					{ ok: true, status: 'requested', credentialChanged: true },
				);
				assert.ok(rotated);
			});
		});

		const refusals: { name: string; setup: Partial<Fake>; reason: string }[] = [
			{ name: 'a reader', setup: { permission: 'READ' }, reason: 'forbidden' },
			{ name: 'a closed pull request', setup: { state: 'CLOSED' }, reason: 'blocked' },
			{ name: 'a merged pull request', setup: { state: 'MERGED' }, reason: 'blocked' },
		];
		for (const { name, setup, reason } of refusals) {
			test(`refuses ${name} as ${reason} without writing`, async () => {
				await withFake(setup, async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({ ...target, action: 'remove', users: ['Ada'] }),
						{ ok: false, reason: reason },
					);
					assert.equal(writes(calls).length, 0);
				});
			});
		}

		test('rejects malformed input before contacting GitHub', async () => {
			await withFake({}, async ({ manager, calls }) => {
				const invalid: Partial<PullRequestReviewRequestWriteOptions>[] = [
					{ action: 'request' },
					{ action: 'request', users: [], teams: [] },
					{ action: 'request', users: ['-bad'] },
					{ action: 'request', teams: ['org/core'] },
					{ action: 'replace' as 'request', users: ['Ada'] },
					{ action: 'request', users: ['Ada'], expectedLogin: '' },
				];
				for (const input of invalid) {
					assert.deepEqual(
						await manager.writePullRequestReviewRequests({
							...target,
							...input,
						} as PullRequestReviewRequestWriteOptions),
						{ ok: false, reason: 'invalid-input' },
					);
				}
				assert.equal(writes(calls).length, 0);
			});
		});
	});
});
