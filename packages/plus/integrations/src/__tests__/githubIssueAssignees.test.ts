import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { readGitHubIssueAssignees } from '@gitlens/git-github/api/issueWrites.js';
import { Emitter } from '@gitlens/utils/event.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { IntegrationAuthenticationProvider } from '../authentication/integrationAuthenticationProvider.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { GitHubIssueAssignee, GitHubIssueAssigneesWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { GitHubIssueAssignees } from '../providers/github/issueAssignees.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	owner: 'org',
	repo: 'repo',
};
const issue = { ...scope, expectedNodeId: 'I_42', number: 42 };
const pin = { expectedRepositoryNodeId: 'R_12', expectedConnectionProof: 'proof' };
const alice = { login: 'Alice', nodeId: 'U_1' };
const bob = { login: 'Bob', nodeId: 'U_2' };
const add = { ...issue, ...pin, action: 'add', assignees: [alice] } as const satisfies GitHubIssueAssigneesWriteOptions;

function fixture(current: GitHubIssueAssignee[] = [bob]) {
	const state = {
		current: current,
		session: true,
		repositoryNodeId: 'R_12',
		pageRepository: 'R_12',
		typename: 'Issue',
		url: 'https://github.com/Org/Repo/issues/42',
		count: undefined as number | undefined,
		candidates: [alice],
		endless: false,
		dispatches: [] as { action: string; id: string; ids: string[] }[],
		queries: [] as { query?: string; cursor?: string }[],
		after: [alice, bob],
	};
	const api = new GitHubIssueAssignees(
		'proof',
		async () => state.session,
		async (input, checkPermission) =>
			readGitHubIssueAssignees(
				async <T>(query: string) => {
					assert.equal(query.includes('viewerCanAssign'), checkPermission);
					assert.match(query, /followRenames: false/);
					assert.match(query, /assignees\(first: 10\)/);
					const response = {
						repository: { id: state.repositoryNodeId, isArchived: false, hasIssuesEnabled: true },
						node: {
							__typename: state.typename,
							viewerCanAssign: true,
							id: 'I_42',
							number: 42,
							url: state.url,
							title: 'Task',
							body: 'Body',
							state: 'OPEN',
							repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
							assignees: {
								totalCount: state.count ?? state.current.length,
								nodes: state.current.map(user => ({ id: user.nodeId, login: user.login })),
							},
						},
					};
					return response as T;
				},
				input,
				checkPermission,
			),
		async options => {
			state.queries.push({ query: options.query, cursor: options.cursor });
			return {
				repositoryNodeId: state.pageRepository,
				users: options.cursor == null ? [{ login: 'AliceOther', nodeId: 'U_3' }] : state.candidates,
				nextCursor: state.endless ? String(state.queries.length) : options.cursor == null ? 'more' : undefined,
			};
		},
		async (action, id, ids) => {
			state.dispatches.push({ action: action, id: id, ids: ids });
			state.current = state.after;
		},
	);
	return { api: api, state: state };
}

suite('GitHub issue assignee selection', () => {
	test('pins continuation pages to the repository and keeps login distinct from node ID', async () => {
		const { api, state } = fixture();
		const first = await api.list({ ...scope, limit: 1 });
		assert.ok(first.ok && first.nextCursor);
		const continuation = {
			...scope,
			limit: 1,
			cursor: first.nextCursor,
			expectedRepositoryNodeId: first.repositoryNodeId,
			expectedConnectionProof: first.connectionProof,
		};
		const next = await api.list(continuation);
		assert.ok(next.ok);
		assert.deepEqual(next.users, [alice]);
		assert.equal(next.nextCursor, undefined);
		state.pageRepository = 'R_replacement';
		assert.deepEqual(await api.list(continuation), { ok: false, reason: 'not-found', mutationDispatched: false });
	});

	test('resolves login across pages, sends only missing node IDs and returns concurrent additions', async () => {
		const { api, state } = fixture();
		state.candidates.push(bob);
		state.after.push({ login: 'New', nodeId: 'U_4' });
		const result = await api.write({ ...add, assignees: [{ ...alice, login: 'alice' }, bob] });
		assert.ok(result.ok);
		assert.deepEqual(result.assignees, state.after);
		assert.deepEqual(result.selected, [alice, bob]);
		assert.deepEqual(state.queries.slice(0, 2), [
			{ query: 'alice', cursor: undefined },
			{ query: 'alice', cursor: 'more' },
		]);
		assert.deepEqual(state.dispatches, [{ action: 'add', id: 'I_42', ids: ['U_1'] }]);
	});

	test('reads and removes a current assignee with no candidate lookup', async () => {
		const { api, state } = fixture([alice, bob]);
		state.after = [alice];
		const read = await api.resolve(issue);
		assert.ok(read.ok);
		assert.deepEqual(read.assignees, [alice, bob]);
		assert.deepEqual(read.selected, []);
		const result = await api.write({ ...add, action: 'remove', assignees: [bob] });
		assert.ok(result.ok);
		assert.deepEqual(result.assignees, [alice]);
		assert.deepEqual(state.queries, []);
		assert.deepEqual(state.dispatches, [{ action: 'remove', id: 'I_42', ids: ['U_2'] }]);
	});

	test('never writes against a different repository, issue, account, or an incomplete snapshot', async () => {
		const { api, state } = fixture();
		const check = async (reason: string, changes: Partial<GitHubIssueAssigneesWriteOptions> = {}) => {
			assert.deepEqual(await api.write({ ...add, ...changes }), {
				ok: false,
				reason: reason,
				mutationDispatched: false,
			});
		};
		await check('not-found', { number: 7 });
		await check('not-found', { expectedNodeId: 'I_7' });
		await check('not-found', { expectedRepositoryNodeId: 'R_7' });
		await check('invalid-input', { assignees: [alice, { ...alice, login: 'alice' }] });
		await check('invalid-input', { assignees: [] });
		await check('not-assigned', { action: 'remove' });
		await check('not-assignable', { assignees: [{ ...alice, nodeId: 'U_moved' }] });
		state.url = 'https://github.com/Org/Other/issues/42';
		await check('not-found');
		state.url = 'https://github.com/Org/Repo/issues/42';
		state.count = 2;
		await check('unknown');
		state.count = undefined;
		state.current = [bob, { ...bob, nodeId: 'U_duplicate' }];
		await check('unknown');
		state.current = [bob];
		state.typename = 'PullRequest';
		await check('not-found');
		state.typename = 'Issue';
		state.repositoryNodeId = 'R_other';
		await check('not-found');
		state.repositoryNodeId = 'R_12';
		state.pageRepository = 'R_other';
		await check('not-found');
		state.pageRepository = 'R_12';
		state.candidates = [];
		await check('not-assignable');
		state.session = false;
		await check('no-connection');
		assert.deepEqual(state.dispatches, []);
	});

	test('stops an unbounded candidate search without ruling out the requested login', async () => {
		const { api, state } = fixture();
		state.candidates = [bob];
		state.endless = true;
		assert.deepEqual(await api.write(add), { ok: false, reason: 'unknown', mutationDispatched: false });
		assert.equal(state.queries.length, 10);
		assert.deepEqual(state.dispatches, []);
	});

	test('rejects holes in logins and selected accounts before lookup', async () => {
		const { api, state } = fixture();
		const logins: string[] = [];
		logins[1] = 'Alice';
		const assignees: GitHubIssueAssignee[] = [];
		assignees[1] = alice;
		const invalid = { ok: false, reason: 'invalid-input', mutationDispatched: false };
		assert.deepEqual(await api.resolve({ ...issue, action: 'add', logins: logins }), invalid);
		assert.deepEqual(await api.write({ ...add, assignees: assignees }), invalid);
		assert.deepEqual(state.queries, []);
		assert.deepEqual(state.dispatches, []);
	});

	test('requires assignability even for an already satisfied addition', async () => {
		const { api, state } = fixture([alice]);
		state.candidates = [];
		assert.deepEqual(await api.write(add), { ok: false, reason: 'not-assignable', mutationDispatched: false });
		assert.deepEqual(state.dispatches, []);
	});

	test('counts distinct resulting assignees and skips an already satisfied add', async () => {
		const { api, state } = fixture(
			Array.from({ length: 10 }, (_, i) => ({ login: `user${i}`, nodeId: `U_a${i}` })),
		);
		assert.deepEqual(await api.write(add), { ok: false, reason: 'invalid-input', mutationDispatched: false });
		state.current[0] = alice;
		assert.ok((await api.write(add)).ok);
		assert.deepEqual(state.dispatches, []);
	});

	for (const after of [[bob], [alice]]) {
		test(`does not confirm or repeat a mutation when only ${after[0].login} remains`, async () => {
			const { api, state } = fixture();
			state.after = after;
			assert.deepEqual(await api.write(add), { ok: false, reason: 'unknown' });
			assert.equal(state.dispatches.length, 1);
		});
	}
});

async function setup(host?: IntegrationAuthenticationProvider, origin?: string) {
	const providerId = origin == null ? scope.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = async (id: string, token: string) =>
		configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: origin == null ? 'github.com' : new URL(origin).host,
			baseUrl: origin,
		});
	await store('primary', 'primary-token');
	await store(scope.connectionId, 'selected-token');
	const node = {
		__typename: 'Issue',
		triageRepository: { viewerPermission: 'WRITE' as string | undefined },
		viewerCanAssign: true,
		id: issue.expectedNodeId,
		number: issue.number,
		url: `${origin ?? 'https://github.com'}/Org/Repo/issues/42`,
		title: 'Title',
		body: 'Body',
		state: 'OPEN',
		repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
		assignees: { totalCount: 1, nodes: [{ id: bob.nodeId, login: bob.login }] },
	};
	const repository = { id: 'R_12', isArchived: false, hasIssuesEnabled: true };
	const state = {
		login: 'Viewer',
		targetResponse: undefined as Response | undefined,
		node: node,
		respond: (_query: string, _variables: unknown): Response => Response.json({}, { status: 500 }),
	};
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as { query: string; variables: unknown };
		if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: { login: state.login } } });
		if (query.includes('query IssueByNumber')) {
			return Response.json({ data: { repository: { ...repository, issue: state.node } } });
		}
		if (query.includes('query IssueWriteTarget')) {
			if (state.targetResponse != null) return state.targetResponse;

			return Response.json({ data: { repository: repository, node: state.node } });
		}

		return state.respond(query, variables);
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager({
		...runtime,
		hooks: { ...runtime.hooks, createAuthenticationProvider: async () => host },
	});
	return {
		manager: manager,
		state: state,
		requests: requests,
		store: store,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

function candidates(next = false) {
	return Response.json({
		data: {
			repository: {
				id: pin.expectedRepositoryNodeId,
				nameWithOwner: 'Org/Repo',
				assignableUsers: {
					nodes: [
						{
							__typename: 'User',
							databaseId: 123,
							id: alice.nodeId,
							login: alice.login,
							name: null,
							url: 'https://github.com/Alice',
							avatarUrl: 'https://avatars.githubusercontent.com/u/123',
						},
					],
					pageInfo: { hasNextPage: next, endCursor: next ? 'more' : null },
				},
			},
		},
	});
}

suite('IntegrationManager GitHub issue assignees', () => {
	test('reads current assignees but refuses selection and dispatch when the viewer cannot assign', async () => {
		const ctx = await setup();
		try {
			ctx.state.node.viewerCanAssign = false;
			const current = await ctx.manager.resolveGitHubIssueAssignees(issue);
			assert.ok(current.ok);
			assert.deepEqual(current.assignees, [bob]);
			const denied = { ok: false, reason: 'forbidden', mutationDispatched: false };
			const selection = await ctx.manager.resolveGitHubIssueAssignees({
				...issue,
				action: 'add',
				logins: ['alice'],
			});
			assert.deepEqual(selection, denied);
			const write = await ctx.manager.writeGitHubIssueAssignees({
				...issue,
				action: 'remove',
				assignees: [bob],
				expectedRepositoryNodeId: current.repositoryNodeId,
				expectedConnectionProof: current.connectionProof,
			});
			assert.deepEqual(write, denied);
			assert.ok(ctx.requests.every(request => request.intent == null));
			assert.equal(
				ctx.requests.filter(request => graphqlOperation(request).includes('viewerCanAssign')).length,
				2,
			);
		} finally {
			ctx.dispose();
		}
	});

	for (const source of ['list', 'write']) {
		test(`recovers an SDK ${source} 401 only on the next operation and rejects the previous approval`, async () => {
			const changes = new Emitter<void>();
			let refreshes = 0;
			const ctx = await setup({
				onDidChange: changes.event,
				getSession: async (_descriptor, options) => {
					if (options?.refreshRejectedToken) {
						refreshes++;
						changes.fire();
					}
					return {
						id: scope.connectionId,
						accessToken: refreshes ? 'renewed' : 'selected-token',
						domain: 'github.com',
						account: { id: 'viewer', label: 'viewer' },
						scopes: ['repo'],
						cloud: true,
						type: 'oauth',
					};
				},
				deleteSession: async () => {},
				deleteAllSessions: async () => {},
				dispose: () => changes.dispose(),
			});
			try {
				const selected = await ctx.manager.resolveGitHubIssueAssignees(issue);
				assert.ok(selected.ok);
				const removal: GitHubIssueAssigneesWriteOptions = {
					...issue,
					action: 'remove',
					assignees: [bob],
					expectedRepositoryNodeId: selected.repositoryNodeId,
					expectedConnectionProof: selected.connectionProof,
				};
				ctx.state.respond = () => Response.json({}, { status: 401 });
				const result =
					source === 'write'
						? await ctx.manager.writeGitHubIssueAssignees(removal)
						: await ctx.manager.listGitHubIssueAssignableUsers(scope);
				assert.deepEqual(result, {
					ok: false,
					reason: 'no-connection',
					...(source === 'list' && { mutationDispatched: false }),
				});
				assert.equal(refreshes, 0);
				assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(removal), {
					ok: false,
					reason: 'no-connection',
					mutationDispatched: false,
				});
				assert.equal(refreshes, 1);
				const next = await ctx.manager.resolveGitHubIssueAssignees(issue);
				assert.ok(next.ok && next.connectionProof !== selected.connectionProof);
				assert.equal(new Headers(ctx.requests.at(-1)?.init?.headers).get('authorization'), 'token renewed');
				assert.equal(
					ctx.requests.filter(request => request.intent === 'mutation').length,
					source === 'write' ? 1 : 0,
				);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('lists and edits through the selected SDK transport with one read-confirmed dispatch per change', async () => {
		const ctx = await setup();
		const variables: unknown[] = [];
		try {
			ctx.state.respond = (query, input) => {
				variables.push(input);
				if (query.includes('GetAssignableUsersForRepo')) return candidates(variables.length === 1);

				const assigned = query.includes('addAssigneesToAssignable') ? [bob, alice] : [bob];
				ctx.state.node.assignees = {
					totalCount: assigned.length,
					nodes: assigned.map(user => ({ id: user.nodeId, login: user.login })),
				};
				return Response.json({ data: { change: { assignable: { id: issue.expectedNodeId } } } });
			};
			const page = await ctx.manager.listGitHubIssueAssignableUsers({ ...scope, limit: 1, query: 'Ali' });
			assert.ok(page.ok && page.nextCursor);
			assert.deepEqual(page.users, [alice]);
			const pins = {
				expectedRepositoryNodeId: page.repositoryNodeId,
				expectedConnectionProof: page.connectionProof,
			};
			const more = await ctx.manager.listGitHubIssueAssignableUsers({
				...scope,
				...pins,
				limit: 1,
				query: 'Ali',
				cursor: page.nextCursor,
			});
			assert.ok(more.ok && !more.nextCursor);
			assert.deepEqual(variables[1], { owner: 'org', name: 'repo', query: 'Ali', cursor: 'more', first: 1 });
			for (const action of ['add', 'remove'] as const) {
				const selected = await ctx.manager.resolveGitHubIssueAssignees({
					...issue,
					...pins,
					action: action,
					logins: ['alice'],
				});
				assert.ok(selected.ok);
				const result = await ctx.manager.writeGitHubIssueAssignees({
					...issue,
					...pins,
					action: action,
					assignees: selected.selected,
				});
				assert.ok(result.ok);
				assert.deepEqual(result.assignees, action === 'add' ? [bob, alice] : [bob]);
				assert.deepEqual(variables.at(-1), {
					issueGraphQLId: issue.expectedNodeId,
					assigneeGraphQLIds: [alice.nodeId],
				});
				assert.match(graphqlOperation(ctx.requests.at(-1)!), /IssueWriteTarget/);
			}

			const mutations = ctx.requests.filter(request => request.intent === 'mutation');
			assert.equal(mutations.length, 2);
			assert.match(graphqlOperation(mutations[0]), /addAssigneesToAssignable/);
			assert.match(graphqlOperation(mutations[1]), /removeAssigneesFromAssignable/);
			assert.ok(mutations.every(request => request.init?.redirect === 'error'));
			for (const request of ctx.requests) {
				assert.equal(request.url, 'https://api.github.com/graphql');
				const headers = new Headers(request.init?.headers);
				assert.ok(headers.get('authorization')?.endsWith(' selected-token'));
				assert.equal(headers.get('x-github-next-global-id'), '1');
			}
		} finally {
			ctx.dispose();
		}
	});

	for (const [error, reason] of [
		[() => Response.json({ message: 'denied' }, { status: 403 }), 'forbidden'],
		[() => Response.json({ message: 'limited' }, { status: 403, headers: { 'retry-after': '5' } }), 'rate-limit'],
		[() => Response.json({ errors: [{ type: 'NOT_FOUND', message: 'missing' }] }), 'not-found'],
		[
			() =>
				Response.json({ errors: [{ type: 'FORBIDDEN', path: ['change', 'assignable'], message: 'partial' }] }),
			'unknown',
		],
		[() => Response.json({ message: 'unavailable' }, { status: 502 }), 'unknown'],
		[
			() => {
				throw new Error('lost response');
			},
			'unknown',
		],
	] as const) {
		test(`reports ${reason} after an SDK mutation error without replay`, async () => {
			const ctx = await setup();
			try {
				const selected = await ctx.manager.resolveGitHubIssueAssignees(issue);
				assert.ok(selected.ok);
				ctx.state.respond = error;
				const result = await ctx.manager.writeGitHubIssueAssignees({
					...issue,
					action: 'remove',
					assignees: [bob],
					expectedRepositoryNodeId: selected.repositoryNodeId,
					expectedConnectionProof: selected.connectionProof,
				});
				assert.deepEqual(result, { ok: false, reason: reason });
				assert.equal(ctx.requests.filter(request => request.intent === 'mutation').length, 1);
			} finally {
				ctx.dispose();
			}
		});
	}

	for (const [response, reason] of [
		[Response.json({ errors: [{ type: 'FORBIDDEN', message: 'denied' }] }), 'forbidden'],
		[Response.json({ errors: [{ type: 'NOT_FOUND', message: 'missing' }] }), 'not-found'],
		[Response.json({ errors: [{ type: 'RATE_LIMITED', message: 'limit' }] }), 'rate-limit'],
		[Response.json({ errors: [{ type: 'INTERNAL', message: 'internal' }] }), 'unknown'],
	] as const) {
		test(`reports ${reason} without dispatching on a failed issue preflight`, async () => {
			const ctx = await setup();
			try {
				const result = await ctx.manager.resolveGitHubIssueAssignees(issue);
				assert.ok(result.ok);
				ctx.state.targetResponse = response;
				const failure = await ctx.manager.writeGitHubIssueAssignees({
					...issue,
					action: 'remove',
					assignees: [bob],
					expectedRepositoryNodeId: result.repositoryNodeId,
					expectedConnectionProof: result.connectionProof,
				});
				assert.deepEqual(failure, { ok: false, reason: reason, mutationDispatched: false });
				assert.ok(ctx.requests.every(request => request.intent == null));
			} finally {
				ctx.dispose();
			}
		});
	}

	test('resolves a number with the selected credential and retires its proof before a stale removal', async () => {
		const ctx = await setup();
		try {
			let current: (() => boolean) | undefined;
			const result = await ctx.manager.resolveGitHubIssueAssignees(
				{ ...scope, number: issue.number, action: 'remove', logins: ['BOB'] },
				undefined,
				guard => {
					current = guard;
				},
			);
			assert.ok(result.ok && current?.());
			assert.equal(result.issue.nodeId, issue.expectedNodeId);
			assert.deepEqual(result.selected, [bob]);
			assert.equal(ctx.requests.length, 2);
			assert.ok(
				ctx.requests.every(
					request => new Headers(request.init?.headers).get('authorization') === 'token selected-token',
				),
			);
			const remove = {
				...issue,
				action: 'remove',
				assignees: result.selected,
				expectedRepositoryNodeId: result.repositoryNodeId,
				expectedConnectionProof: result.connectionProof,
			} as const;
			const disconnected = { ok: false, reason: 'no-connection', mutationDispatched: false };
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(remove, () => false), disconnected);
			ctx.state.login = 'other';
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(remove), disconnected);
			ctx.state.login = 'viewer';
			await ctx.store(scope.connectionId, 'replacement');
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(remove), disconnected);
			assert.equal(current?.(), false);
			assert.ok(ctx.requests.every(request => request.intent == null));
		} finally {
			ctx.dispose();
		}
	});

	test('rejects unknown connections, enterprise and invalid targets without a mutation', async () => {
		const ctx = await setup();
		try {
			for (const [options, reason] of [
				[{ ...scope, connectionId: 'missing' }, 'no-connection'],
				[{ ...scope, domain: 'example.com' }, 'invalid-input'],
				[{ ...scope, providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ ...scope, expectedLogin: '' }, 'invalid-input'],
				[{ ...scope, limit: 101 }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await ctx.manager.listGitHubIssueAssignableUsers(options), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}

			const target = await ctx.manager.resolveGitHubIssueAssignees(issue);
			assert.ok(target.ok);
			const invalid = await ctx.manager.writeGitHubIssueAssignees({
				...issue,
				number: 44,
				action: 'remove',
				assignees: [bob],
				expectedRepositoryNodeId: target.repositoryNodeId,
				expectedConnectionProof: target.connectionProof,
			});
			assert.deepEqual(invalid, { ok: false, reason: 'not-found', mutationDispatched: false });
			assert.ok(ctx.requests.every(request => request.intent == null));
		} finally {
			ctx.dispose();
		}
	});
});

suite('GitHub Enterprise Server issue assignees', () => {
	test('uses repository permission and distinguishes an unassignable user from a forbidden write', async () => {
		const origin = 'https://ghes.example.org';
		const ctx = await setup(undefined, origin);
		try {
			const target = {
				...issue,
				providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
				domain: origin,
			};
			ctx.state.respond = query =>
				query.includes('GetAssignableUsersForRepo')
					? candidates()
					: Response.json({ message: 'denied' }, { status: 403 });
			const selection = { ...target, action: 'add' } as const;
			const invalid = await ctx.manager.resolveGitHubIssueAssignees({ ...selection, logins: ['other'] });
			assert.deepEqual(invalid, { ok: false, reason: 'not-assignable', mutationDispatched: false });
			const valid = await ctx.manager.resolveGitHubIssueAssignees({ ...selection, logins: [alice.login] });
			assert.ok(valid.ok);
			const write = {
				...target,
				installationOrigin: valid.installationOrigin,
				expectedConnectionProof: valid.connectionProof,
				expectedRepositoryNodeId: valid.repositoryNodeId,
				assignees: valid.selected,
				action: 'add',
			} as const;
			ctx.state.node.triageRepository.viewerPermission = undefined;
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(write), {
				ok: false,
				reason: 'unknown',
				mutationDispatched: false,
			});
			ctx.state.node.triageRepository.viewerPermission = 'READ';
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(write), {
				ok: false,
				reason: 'forbidden',
				mutationDispatched: false,
			});
			ctx.state.node.triageRepository.viewerPermission = 'WRITE';
			assert.deepEqual(await ctx.manager.writeGitHubIssueAssignees(write), { ok: false, reason: 'forbidden' });
			assert.equal(ctx.requests.filter(r => r.intent === 'mutation').length, 1);
			assert.ok(
				ctx.requests.every(
					r => r.url === `${origin}/api/graphql` && !graphqlOperation(r).includes('viewerCanAssign'),
				),
			);
		} finally {
			ctx.dispose();
		}
	});
});
