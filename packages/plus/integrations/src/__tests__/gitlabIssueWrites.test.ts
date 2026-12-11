import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { GitLabIssueWriteOptions, GitLabIssueWriteScope } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { assertRestWriteIntents, graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitLab,
	connectionId: 'selected',
	baseUrl: 'https://gitlab.com',
	expectedAccountId: '17',
} as const satisfies GitLabIssueWriteScope;
const root = { id: 101, path: 'group/repo' };
const nested = { id: 202, path: 'group/subgroup/repo' };
const iid = '7';
const existing = { ...scope, projectId: '202', iid: iid, expectedIssueId: '2007' };
const address = { ...scope, project: nested.path, iid: iid, expectedIssueId: existing.expectedIssueId };
const create = { ...scope, action: 'create', projectId: '202', title: 'New issue' } as const;
const edit = { ...existing, action: 'edit', description: '' } as const;
const selfManaged = {
	providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
	connectionId: 'selected',
	baseUrl: 'https://gitlab.example.test:8443/services/gitlab',
	expectedAccountId: '17',
} as const satisfies GitLabIssueWriteScope;
const otherInstallation = {
	...selfManaged,
	connectionId: 'primary',
	baseUrl: 'https://gitlab.example.test:8443/other',
	expectedAccountId: '18',
} as const;

type Call = { method: string; path: string; body: Record<string, unknown>; baseUrl?: string };

async function setup(
	sessionOverrides?: Partial<ProviderAuthenticationSession>,
	installation: GitLabIssueWriteScope = scope,
) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const hosted = installation.providerId === selfManaged.providerId;
	const session: ProviderAuthenticationSession = {
		id: installation.connectionId,
		domain: new URL(installation.baseUrl).host,
		...(hosted && { baseUrl: installation.baseUrl }),
		cloud: true,
		type: hosted ? 'pat' : 'oauth',
		accessToken: 'selected-token',
		account: { id: 'opaque-backend-account-id', label: 'Selected' },
		scopes: ['api'],
		...sessionOverrides,
	};
	await configured.storeSession(installation.providerId, session);
	await configured.storeSession(installation.providerId, {
		...session,
		id: 'primary',
		accessToken: 'primary-token',
		...(hosted && { baseUrl: otherInstallation.baseUrl }),
	});
	await configured.setPrimaryConnection(installation.providerId, 'primary');
	runtime.account.fetchGkApi = async (path, init) => {
		assert.equal(path, 'v1/provider-tokens/tokens/selected');
		assert.equal(init?.method, 'DELETE');
		return new Response(null, { status: 204 });
	};
	const manager = createIntegrationManager(runtime);
	const calls: Call[] = [];
	const fixture = {
		manager: manager,
		configured: configured,
		session: session,
		calls: calls,
		recordRequests: () => recordHttpRequests(runtime.http),
		mutations: () =>
			calls.filter(
				c => c.method !== 'GET' && (c.path !== '/api/graphql' || String(c.body.query).startsWith('mutation ')),
			),
		permissions: { createIssue: true, updateIssue: true, reopenIssue: true, deleteWorkItem: true as unknown },
		scopes: ['api', 'read_user'],
		accountId: 17,
		projectSettings: { archived: false, issues_access_level: 'enabled' },
		webBaseUrl: undefined as string | undefined,
		state: 'opened',
		alternateState: 'opened',
		respond: undefined as ((call: Call) => Response | undefined | Promise<Response | undefined>) | undefined,
	};
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		assert.equal(url.origin, new URL(installation.baseUrl).origin);
		assert.equal(init?.redirect, 'error');
		assert.equal(init?.credentials, 'omit');
		const alternate = hosted && url.href.startsWith(`${otherInstallation.baseUrl}/`);
		const baseUrl = alternate ? otherInstallation.baseUrl : installation.baseUrl;
		assert.ok(url.href.startsWith(`${baseUrl}/`));
		const path = url.href.slice(baseUrl.length);
		assert.equal(
			new Headers(init?.headers).get('authorization'),
			alternate ? 'Bearer primary-token' : 'Bearer selected-token',
		);
		const call = {
			method: init?.method ?? 'GET',
			path: path,
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
			...(hosted && { baseUrl: baseUrl }),
		};
		calls.push(call);
		const overridden = await fixture.respond?.(call);
		if (overridden != null) return overridden;

		if (path === '/oauth/token/info') {
			return Response.json({ resource_owner_id: fixture.accountId, scope: fixture.scopes });
		}
		if (path === '/api/v4/personal_access_tokens/self') {
			return Response.json({ user_id: alternate ? 18 : fixture.accountId, scopes: fixture.scopes });
		}
		if (path === '/api/graphql') {
			const query = String(call.body.query);
			if (query.startsWith('mutation ')) {
				assert.deepEqual(call.body.variables, { id: 'gid://gitlab/WorkItem/2007' });
				return Response.json({
					data: { workItemDelete: { errors: [], project: { id: 'gid://gitlab/Project/202' } } },
				});
			}
			if (query.startsWith('query IssueDeletePermission')) {
				assert.match(query, /input: __type/);
				assert.match(query, /payload: __type/);
				assert.deepEqual(call.body.variables, { id: 'gid://gitlab/WorkItem/2007' });
				return Response.json({
					data: {
						input: { inputFields: [{ name: 'id' }] },
						payload: {
							fields: [
								{ name: 'errors' },
								{ name: 'namespace' },
								...(query.includes('fields(includeDeprecated: true)') ? [{ name: 'project' }] : []),
							],
						},
						workItem: {
							id: 'gid://gitlab/WorkItem/2007',
							userPermissions: { deleteWorkItem: fixture.permissions.deleteWorkItem },
						},
					},
				});
			}

			const variables = call.body.variables as { path: string; iid?: string; id?: string };
			const project = variables.path === nested.path ? nested : root;
			assert.equal(variables.path, project.path);
			assert.match(String(call.body.query), /^query /);
			assert.match(String(call.body.query), /userPermissions/);
			const issueId = project === nested ? 2007 : 1007;
			if (variables.id != null) {
				assert.equal(variables.iid, iid);
				assert.equal(variables.id, `gid://gitlab/WorkItem/${issueId}`);
			}

			return Response.json({
				data: {
					project: {
						id: `gid://gitlab/Project/${project.id}`,
						userPermissions: { createIssue: fixture.permissions.createIssue },
						...(variables.iid != null && {
							issue: {
								id: `gid://gitlab/Issue/${issueId}`,
								userPermissions: {
									updateIssue: fixture.permissions.updateIssue,
									reopenIssue: fixture.permissions.reopenIssue,
								},
							},
						}),
					},
					...(variables.id != null && {
						workItem: {
							id: `gid://gitlab/WorkItem/${issueId}`,
							userPermissions: { deleteWorkItem: fixture.permissions.deleteWorkItem },
						},
					}),
				},
			});
		}

		const match = /^\/api\/v4\/projects\/([^/]+)(\/issues(?:\/([0-9]+))?)?$/.exec(path);
		assert.ok(match, `Unexpected request to ${url.pathname}`);
		const ref = decodeURIComponent(match[1]);
		const project = [root, nested].find(p => String(p.id) === ref || p.path === ref);
		if (project == null) return new Response(null, { status: 404 });

		const webUrl = `${alternate ? baseUrl : (fixture.webBaseUrl ?? baseUrl)}/${project.path}`;
		if (match[2] == null) {
			return Response.json({
				id: project.id,
				path_with_namespace: project.path,
				web_url: webUrl,
				...fixture.projectSettings,
				permissions: { project_access: { access_level: 10 } },
			});
		}
		if (call.method === 'DELETE') return new Response(null, { status: 204 });

		const stateKey = alternate ? 'alternateState' : 'state';
		if (call.body.state_event === 'close') {
			fixture[stateKey] = 'closed';
		} else if (call.body.state_event === 'reopen') {
			fixture[stateKey] = 'opened';
		}

		return Response.json(
			{
				id: project === nested ? 2007 : 1007,
				project_id: project.id,
				iid: Number(iid),
				title: call.body.title ?? 'Existing title',
				description: call.body.description ?? null,
				state: fixture[stateKey],
				web_url: `${webUrl}/-/issues/${iid}`,
				issue_type: 'issue',
			},
			{ status: call.method === 'POST' ? 201 : 200 },
		);
	};

	return fixture;
}

suite('GitLab Self-Managed issue writes', () => {
	const selectedIssue = { ...existing, ...selfManaged, expectedProjectPath: nested.path };
	const selectedAddress = { ...address, ...selfManaged };

	test('rejects a project URL under a lookalike installation prefix before reading permissions', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.webBaseUrl = `${selfManaged.baseUrl}-other`;
			assert.deepEqual(await f.manager.writeGitLabIssue({ ...create, ...selfManaged }), {
				ok: false,
				reason: 'unknown',
				mutationDispatched: false,
			});
			assert.deepEqual(
				f.calls.map(call => [call.method, call.path]),
				[
					['GET', '/api/v4/personal_access_tokens/self'],
					['GET', '/api/v4/projects/202'],
				],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('accepts canonical receipt URLs while sending requests to the configured path spelling', async () => {
		const encoded = { ...selfManaged, baseUrl: selfManaged.baseUrl.replace('/services/', '/%73ervices/') };
		const f = await setup(undefined, encoded);
		try {
			f.webBaseUrl = selfManaged.baseUrl;
			const options = await f.manager.getGitLabIssueWriteOptions({ ...selectedAddress, ...encoded });
			assert.ok(options.ok);
			assert.equal(options.baseUrl, encoded.baseUrl);
			assert.equal(options.project.url, `${selfManaged.baseUrl}/${nested.path}`);
			assert.equal(options.issue.url, `${selfManaged.baseUrl}/${nested.path}/-/issues/${iid}`);

			const updated = await f.manager.writeGitLabIssue({
				...selectedIssue,
				...encoded,
				action: 'edit',
				title: 'Edited',
			});
			assert.ok(updated.ok);
			assert.equal(updated.issue.url, options.issue.url);
			assert.deepEqual(f.mutations(), [
				{
					method: 'PUT',
					path: '/api/v4/projects/202/issues/7',
					body: { title: 'Edited' },
					baseUrl: encoded.baseUrl,
				},
			]);
		} finally {
			f.manager.dispose();
		}
	});

	test('keeps canonical project and issue IDs scoped to the selected installation through every operation', async () => {
		const f = await setup(undefined, selfManaged);
		const requests = f.recordRequests();
		try {
			const first = await f.manager.getGitLabIssueWriteOptions(selectedAddress);
			const second = await f.manager.getGitLabIssueWriteOptions({ ...address, ...otherInstallation });
			assert.ok(first.ok && second.ok);
			assert.equal(first.project.id, second.project.id);
			assert.equal(first.issue.id, second.issue.id);
			assert.equal(first.issue.iid, second.issue.iid);
			assert.equal(first.issue.url, `${selfManaged.baseUrl}/${nested.path}/-/issues/${iid}`);
			assert.equal(second.issue.url, `${otherInstallation.baseUrl}/${nested.path}/-/issues/${iid}`);
			assert.equal(first.accountId, '17');
			assert.equal(second.accountId, '18');

			const createOptions = await f.manager.getGitLabIssueCreateOptions({ ...selfManaged, project: nested.path });
			assert.ok(createOptions.ok && createOptions.createCapability.allowed);
			assert.ok((await f.manager.writeGitLabIssue({ ...create, ...selfManaged })).ok);
			assert.ok((await f.manager.writeGitLabIssue({ ...edit, ...otherInstallation })).ok);
			assert.ok((await f.manager.writeGitLabIssue({ ...selectedIssue, action: 'close' })).ok);
			assert.ok((await f.manager.writeGitLabIssue({ ...selectedIssue, action: 'reopen' })).ok);
			assert.ok((await f.manager.resolveGitLabIssueWriteTarget({ ...selectedAddress, intent: 'delete' })).ok);
			assert.ok((await f.manager.deleteGitLabIssue(selectedIssue)).ok);
			assertRestWriteIntents(requests, ['POST', 'PUT', 'PUT', 'PUT', 'POST']);
			const graphql = requests.filter(request => request.url.endsWith('/api/graphql'));
			assert.ok(graphql.some(request => graphqlOperation(request).startsWith('query') && request.intent == null));
			assert.deepEqual(
				graphql
					.filter(request => request.intent != null)
					.map(request => graphqlOperation(request).split('(')[0]),
				['mutation DeleteIssue'],
			);
			assert.deepEqual(
				f.mutations().map(call => [call.baseUrl, call.method, call.path]),
				[
					[selfManaged.baseUrl, 'POST', '/api/v4/projects/202/issues'],
					[otherInstallation.baseUrl, 'PUT', '/api/v4/projects/202/issues/7'],
					[selfManaged.baseUrl, 'PUT', '/api/v4/projects/202/issues/7'],
					[selfManaged.baseUrl, 'PUT', '/api/v4/projects/202/issues/7'],
					[selfManaged.baseUrl, 'POST', '/api/graphql'],
				],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses mismatched installation, account, project and issue before permanent deletion', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			for (const [request, reason] of [
				[{ ...selectedIssue, baseUrl: otherInstallation.baseUrl }, 'no-connection'],
				[{ ...selectedIssue, baseUrl: 'https://other.example.test:8443/services/gitlab' }, 'no-connection'],
				[{ ...selectedIssue, expectedAccountId: '18' }, 'no-connection'],
				[{ ...selectedIssue, expectedProjectPath: 'group/moved/repo' }, 'conflict'],
				[{ ...selectedIssue, expectedIssueId: '9999' }, 'conflict'],
			] as const) {
				assert.deepEqual(await f.manager.deleteGitLabIssue(request), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}
			assert.ok(f.calls.every(call => call.baseUrl === selfManaged.baseUrl));
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('stops a pending write if the connection changes installation', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = async call => {
				if (call.path === '/api/graphql') {
					await f.configured.storeSession(selfManaged.providerId, {
						...f.session,
						baseUrl: otherInstallation.baseUrl,
						accessToken: 'replacement-token',
					});
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('stops a pending write if the same connection changes account', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = async call => {
				if (call.path === '/api/graphql') {
					await f.configured.storeSession(selfManaged.providerId, {
						...f.session,
						account: { id: '18', label: 'Replacement' },
					});
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses deletion when the issue URL names the other installation', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				call.path === '/api/v4/projects/202/issues/7'
					? Response.json({
							id: 2007,
							project_id: 202,
							iid: 7,
							title: 'Same identifiers',
							description: null,
							state: 'opened',
							issue_type: 'issue',
							web_url: `${otherInstallation.baseUrl}/${nested.path}/-/issues/${iid}`,
						})
					: undefined;
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('retains edit and state options if the installation lacks the work item permission field', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('query IssueDeletePermission')
					? Response.json({
							errors: [
								{
									message: 'Field deleteWorkItem is not defined',
									extensions: { code: 'undefinedField', fieldName: 'deleteWorkItem' },
								},
							],
						})
					: undefined;
			const options = await f.manager.getGitLabIssueWriteOptions(selectedAddress);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities.delete, { allowed: false, reason: 'unsupported' });
			assert.deepEqual(options.capabilities.close, { allowed: true });
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'unsupported',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('makes one delete attempt if the GraphQL acknowledgement is lost', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => {
				if (String(call.body.query).startsWith('mutation ')) throw new Error('Connection interrupted');

				return undefined;
			};
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'unknown',
				applied: 'maybe',
			});
			assert.equal(f.mutations().length, 1);
		} finally {
			f.manager.dispose();
		}
	});

	for (const [problem, permission, reason] of [
		['denied', false, 'forbidden'],
		['missing', undefined, 'unknown'],
		['a string', 'true', 'unknown'],
	] as const) {
		test(`refuses to delete when the Work Item permission is ${problem}`, async () => {
			const f = await setup(undefined, selfManaged);
			try {
				f.permissions.deleteWorkItem = permission;
				assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
				assert.ok(f.calls.some(call => String(call.body.query).startsWith('query IssueDeletePermission')));
				assert.deepEqual(f.mutations(), []);
			} finally {
				f.manager.dispose();
			}
		});
	}

	test('reports an acknowledgement naming another project as uncertain without retrying', async () => {
		const f = await setup(undefined, selfManaged);
		const requests = f.recordRequests();
		try {
			f.respond = call =>
				String(call.body.query).startsWith('mutation DeleteIssue')
					? Response.json({
							data: { workItemDelete: { errors: [], project: { id: 'gid://gitlab/Project/101' } } },
						})
					: undefined;
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'unknown',
				applied: 'maybe',
			});
			assertRestWriteIntents(requests, ['POST']);
			assert.deepEqual(
				f.mutations().map(call => [call.method, call.path, call.body.variables]),
				[['POST', '/api/graphql', { id: 'gid://gitlab/WorkItem/2007' }]],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a server without the Work Item delete mutation as unsupported without retrying', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('mutation DeleteIssue')
					? Response.json({
							errors: [
								{
									message: 'Field workItemDelete is not defined',
									extensions: { code: 'undefinedField', fieldName: 'workItemDelete' },
								},
							],
						})
					: undefined;
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), { ok: false, reason: 'unsupported' });
			assert.deepEqual(
				f.mutations().map(call => [call.method, call.path]),
				[['POST', '/api/graphql']],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports deletion as unsupported when the schema has no delete payload type', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('query IssueDeletePermission')
					? Response.json({
							data: {
								input: { inputFields: [{ name: 'id' }] },
								payload: null,
								workItem: {
									id: 'gid://gitlab/WorkItem/2007',
									userPermissions: { deleteWorkItem: true },
								},
							},
						})
					: undefined;
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'unsupported',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	for (const [problem, reply] of [
		['unavailable', () => new Response(null, { status: 503 })],
		['malformed', () => Response.json({ data: { input: { inputFields: true }, payload: { fields: true } } })],
		['partial', () => Response.json({ data: { input: { inputFields: [{ name: 'id' }] } } })],
	] as const) {
		test(`keeps state changes available when delete discovery is ${problem}`, async () => {
			const f = await setup(undefined, selfManaged);
			try {
				f.respond = call =>
					String(call.body.query).startsWith('query IssueDeletePermission') ? reply() : undefined;
				const options = await f.manager.getGitLabIssueWriteOptions(selectedAddress);
				assert.ok(options.ok);
				assert.deepEqual(options.capabilities.delete, { allowed: false, reason: 'unknown' });
				assert.deepEqual(options.capabilities.close, { allowed: true });

				assert.ok((await f.manager.writeGitLabIssue({ ...selectedIssue, action: 'close' })).ok);
				assert.deepEqual(
					f.mutations().map(call => call.method),
					['PUT'],
				);
			} finally {
				f.manager.dispose();
			}
		});
	}

	test('does not advertise deletion without an acknowledgement that identifies the project', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('query IssueDeletePermission')
					? Response.json({
							data: {
								input: { inputFields: [{ name: 'id' }] },
								payload: { fields: [{ name: 'namespace' }, { name: 'errors' }] },
								workItem: {
									id: 'gid://gitlab/WorkItem/2007',
									userPermissions: { deleteWorkItem: true },
								},
							},
						})
					: undefined;
			const options = await f.manager.getGitLabIssueWriteOptions(selectedAddress);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities.delete, { allowed: false, reason: 'unsupported' });
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'unsupported',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a resource access error during delete as a definite refusal', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('mutation ')
					? Response.json({
							data: { workItemDelete: null },
							errors: [
								{
									message:
										"The resource that you are attempting to access does not exist or you don't have permission to perform this action",
									path: ['workItemDelete'],
								},
							],
						})
					: undefined;
			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), { ok: false, reason: 'not-found' });
			assert.equal(f.mutations().length, 1);
		} finally {
			f.manager.dispose();
		}
	});

	test('blocks deletion on a mismatched Work Item ID while retaining state actions', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call =>
				String(call.body.query).startsWith('query IssueDeletePermission')
					? Response.json({
							data: {
								input: { inputFields: [{ name: 'id' }] },
								payload: { fields: [{ name: 'errors' }, { name: 'project' }] },
								workItem: {
									id: 'gid://gitlab/WorkItem/8007',
									userPermissions: { deleteWorkItem: true },
								},
							},
						})
					: undefined;
			const options = await f.manager.getGitLabIssueWriteOptions(selectedAddress);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities.delete, { allowed: false, reason: 'conflict' });
			assert.deepEqual(options.capabilities.close, { allowed: true });

			assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('blocks existing and new issue writes when a permission response has malformed errors', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => {
				if (call.path !== '/api/graphql') return undefined;

				return Response.json({
					errors: { message: 'Unexpected gateway response' },
					data: {
						project: {
							id: 'gid://gitlab/Project/202',
							userPermissions: { createIssue: true },
							issue: {
								id: 'gid://gitlab/Issue/2007',
								userPermissions: { updateIssue: true, reopenIssue: true },
							},
						},
					},
				});
			};
			for (const request of [
				{ ...create, ...selfManaged },
				{ ...selectedIssue, action: 'close' },
			] as const) {
				assert.deepEqual(await f.manager.writeGitLabIssue(request), {
					ok: false,
					reason: 'unknown',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	for (const [problem, reply] of [
		[
			'the envelope contains a malformed error',
			{
				errors: { message: 'Unexpected gateway response' },
				data: { workItemDelete: { errors: [], project: { id: 'gid://gitlab/Project/202' } } },
			},
		],
		['the payload contains a malformed error', { data: { workItemDelete: { errors: [null] } } }],
	] as const) {
		test(`returns an uncertain outcome if ${problem}`, async () => {
			const f = await setup(undefined, selfManaged);
			try {
				f.respond = call =>
					String(call.body.query).startsWith('mutation ') ? Response.json(reply) : undefined;
				assert.deepEqual(await f.manager.deleteGitLabIssue(selectedIssue), {
					ok: false,
					reason: 'unknown',
					applied: 'maybe',
				});
				assert.equal(f.mutations().length, 1);
			} finally {
				f.manager.dispose();
			}
		});
	}
});

suite('GitLab.com issue writes', () => {
	test('discovers and creates in the project selected by full nested path', async () => {
		const f = await setup();
		const requests = f.recordRequests();
		try {
			const options = await f.manager.getGitLabIssueCreateOptions({ ...scope, project: nested.path });
			assert.deepEqual(options, {
				ok: true,
				providerId: scope.providerId,
				connectionId: scope.connectionId,
				accountId: '17',
				baseUrl: scope.baseUrl,
				project: { id: '202', fullPath: nested.path, url: `${scope.baseUrl}/${nested.path}` },
				fields: [
					{ id: 'title', required: true },
					{ id: 'description', required: false },
				],
				createCapability: { allowed: true },
			});
			assert.ok(f.calls.some(c => c.path === '/api/v4/projects/group%2Fsubgroup%2Frepo'));

			const result = await f.manager.writeGitLabIssue(create);
			assert.ok(result.ok);
			assert.equal(result.issue.title, create.title);
			assertRestWriteIntents(requests, ['POST']);
			assert.deepEqual(f.mutations(), [
				{ method: 'POST', path: '/api/v4/projects/202/issues', body: { title: create.title } },
			]);
		} finally {
			f.manager.dispose();
		}
	});

	test('edits, closes, reopens and deletes by canonical project and issue', async () => {
		const f = await setup();
		try {
			const options = await f.manager.getGitLabIssueWriteOptions(address);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities, {
				edit: { allowed: true },
				close: { allowed: true },
				reopen: { allowed: false, reason: 'transition-unavailable' },
				delete: { allowed: true },
			});
			const updated = await f.manager.writeGitLabIssue(edit);
			assert.ok(updated.ok);
			assert.equal(updated.issue.description, '');
			const closed = await f.manager.writeGitLabIssue({ ...existing, action: 'close' });
			assert.ok(closed.ok);
			assert.equal(closed.issue.state, 'closed');
			const reopened = await f.manager.writeGitLabIssue({ ...existing, action: 'reopen' });
			assert.ok(reopened.ok);
			assert.equal(reopened.issue.state, 'opened');
			const approved = await f.manager.resolveGitLabIssueWriteTarget({ ...address, intent: 'delete' });
			assert.ok(approved.ok);
			assert.equal(f.mutations().length, 3);

			const deleted = await f.manager.deleteGitLabIssue(existing);
			assert.deepEqual(deleted, approved);
			assert.deepEqual(
				f.mutations().map(c => [c.method, c.path, c.body]),
				[
					['PUT', '/api/v4/projects/202/issues/7', { description: '' }],
					['PUT', '/api/v4/projects/202/issues/7', { state_event: 'close' }],
					['PUT', '/api/v4/projects/202/issues/7', { state_event: 'reopen' }],
					['DELETE', '/api/v4/projects/202/issues/7', {}],
				],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('rejects another project with the same IID and validates the root project independently', async () => {
		const f = await setup();
		try {
			const result = await f.manager.getGitLabIssueWriteOptions({ ...scope, project: root.path, iid: iid });
			assert.ok(result.ok);
			assert.equal(result.issue.id, '1007');
			assert.equal(result.project.id, '101');
			assert.deepEqual(await f.manager.deleteGitLabIssue({ ...existing, projectId: '101' }), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('separates provider permission, state availability, missing token scope and project policy', async () => {
		const f = await setup();
		try {
			f.permissions = { createIssue: false, updateIssue: true, reopenIssue: false, deleteWorkItem: false };
			f.state = 'closed';
			const options = await f.manager.getGitLabIssueWriteOptions(address);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities, {
				edit: { allowed: true },
				close: { allowed: false, reason: 'transition-unavailable' },
				reopen: { allowed: false, reason: 'forbidden' },
				delete: { allowed: false, reason: 'forbidden' },
			});
			for (const result of [
				await f.manager.writeGitLabIssue(create),
				await f.manager.writeGitLabIssue({ ...existing, action: 'reopen' }),
				await f.manager.resolveGitLabIssueWriteTarget({ ...address, intent: 'delete' }),
				await f.manager.deleteGitLabIssue(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'forbidden', mutationDispatched: false });
			}
			f.scopes = ['read_api'];
			const readOnly = await f.manager.getGitLabIssueWriteOptions(address);
			assert.ok(readOnly.ok);
			assert.deepEqual(readOnly.capabilities.edit, { allowed: false, reason: 'insufficient-scope' });
			assert.deepEqual(await f.manager.writeGitLabIssue(edit), {
				ok: false,
				reason: 'insufficient-scope',
				mutationDispatched: false,
			});
			f.scopes = ['api'];
			for (const settings of [
				{ archived: true, issues_access_level: 'enabled' },
				{ archived: false, issues_access_level: 'disabled' },
			]) {
				f.projectSettings = settings;
				assert.deepEqual(await f.manager.writeGitLabIssue(create), {
					ok: false,
					reason: 'provider-policy',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses the wrong account, connection, installation and provider before writing', async () => {
		const f = await setup();
		try {
			for (const [request, reason] of [
				[{ ...create, connectionId: 'other' }, 'no-connection'],
				[{ ...create, expectedAccountId: '18' }, 'no-connection'],
				[{ ...create, baseUrl: 'https://gitlab.example.com' }, 'invalid-input'],
				[{ ...create, providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted }, 'invalid-input'],
				[{ ...create, projectId: nested.path }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await f.manager.writeGitLabIssue(request as GitLabIssueWriteOptions), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}
			assert.deepEqual(
				f.calls.map(c => c.path),
				['/oauth/token/info'],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('rejects a selected session pointing at a different installation', async () => {
		const f = await setup({ baseUrl: 'https://gitlab.com/other-installation' });
		try {
			assert.deepEqual(await f.manager.deleteGitLabIssue(existing), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(f.calls, []);
		} finally {
			f.manager.dispose();
		}
	});

	test('does not send a mutation after the selected connection is retired during preflight', async () => {
		const f = await setup();
		try {
			f.respond = async call => {
				if (call.path === '/api/graphql') {
					await f.manager.deleteConnection(scope.providerId, scope.connectionId);
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.deleteGitLabIssue(existing), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('reads actual PAT scope on the selected session', async () => {
		const f = await setup({ type: 'pat' });
		try {
			const options = await f.manager.getGitLabIssueCreateOptions({ ...scope, project: nested.path });
			assert.ok(options.ok && options.createCapability.allowed);
			assert.equal(f.calls[0].path, '/api/v4/personal_access_tokens/self');
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses embedded quick actions and empty edit input', async () => {
		const f = await setup();
		try {
			const policy = await f.manager.writeGitLabIssue({ ...create, description: 'Details\r\n/close' });
			assert.ok(!policy.ok && policy.reason === 'provider-policy' && policy.fieldErrors?.description);
			assert.equal(policy.mutationDispatched, false);
			assert.deepEqual(await f.manager.writeGitLabIssue({ ...existing, action: 'edit' }), {
				ok: false,
				reason: 'invalid-input',
				mutationDispatched: false,
			});
			assert.deepEqual(f.calls, []);
		} finally {
			f.manager.dispose();
		}
	});

	test('maps denied and obscured reads without attempting a mutation', async () => {
		const f = await setup();
		try {
			for (const [status, reason] of [
				[403, 'forbidden'],
				[404, 'not-found'],
			] as const) {
				f.respond = call =>
					call.path.includes('/issues/') ? new Response(null, { status: status }) : undefined;
				assert.deepEqual(await f.manager.deleteGitLabIssue(existing), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('maps definite REST denials and validation without mistaking 403 for disconnection', async () => {
		const f = await setup();
		try {
			for (const [status, body, reason] of [
				[403, {}, 'forbidden'],
				[403, { error: 'insufficient_scope' }, 'insufficient-scope'],
				[
					409,
					{ needs_captcha_response: true, spam_log_id: 42, captcha_site_key: 'site-key' },
					'provider-policy',
				],
				[409, {}, 'conflict'],
				[403, { message: 'Rate limit exceeded' }, 'rate-limit'],
				[404, {}, 'not-found'],
				[422, { message: { title: ['is too long'] } }, 'invalid-input'],
			] as const) {
				f.respond = call =>
					call.method === 'POST' && call.path.endsWith('/issues')
						? Response.json(body, { status: status })
						: undefined;
				const result = await f.manager.writeGitLabIssue(create);
				assert.deepEqual(result, {
					ok: false,
					reason: reason,
					...(status === 422 && { fieldErrors: { title: 'is too long' } }),
				});
			}

			f.respond = undefined;
			assert.ok((await f.manager.writeGitLabIssue(create)).ok);
		} finally {
			f.manager.dispose();
		}
	});

	test('preserves non-field REST rejection messages alongside field validation', async () => {
		const f = await setup();
		try {
			const spam = 'Your issue has been recognized as spam. Please, change the content to proceed.';
			for (const message of [{ base: [spam] }, { error: spam }, { base: [spam], title: ['is too long'] }]) {
				f.respond = call =>
					call.method === 'POST' && call.path.endsWith('/issues')
						? Response.json({ message: message }, { status: 400 })
						: undefined;
				assert.deepEqual(await f.manager.writeGitLabIssue(create), {
					ok: false,
					reason: 'invalid-input',
					messages: [spam],
					...('title' in message && { fieldErrors: { title: 'is too long' } }),
				});
			}
			assert.equal(f.mutations().length, 3);
		} finally {
			f.manager.dispose();
		}
	});

	test('bounds and redacts REST rejection text', async () => {
		const f = await setup();
		try {
			f.respond = call =>
				call.method === 'POST' && call.path.endsWith('/issues')
					? Response.json(
							{
								message: {
									title: [`rejected Bearer selected-token\u0000 ${'x'.repeat(5000)}`],
									base: ['<script>alert(1)</script>', 'one', 'two', 'three', 'four'],
								},
							},
							{ status: 400 },
						)
					: undefined;
			assert.deepEqual(await f.manager.writeGitLabIssue(create), {
				ok: false,
				reason: 'invalid-input',
				fieldErrors: { title: `rejected Bearer [redacted] ${'x'.repeat(5000)}`.slice(0, 300) },
				messages: ['one', 'two', 'three'],
			});
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a contradictory transition receipt as uncertain without dispatching again', async () => {
		const f = await setup();
		try {
			f.respond = call =>
				call.method === 'PUT'
					? Response.json({
							id: 2007,
							project_id: nested.id,
							iid: Number(iid),
							title: 'Existing title',
							description: null,
							state: 'opened',
							web_url: `${scope.baseUrl}/${nested.path}/-/issues/${iid}`,
							issue_type: 'issue',
						})
					: undefined;
			assert.deepEqual(await f.manager.writeGitLabIssue({ ...existing, action: 'close' }), {
				ok: false,
				reason: 'unknown',
				applied: 'maybe',
			});
			assert.equal(f.mutations().length, 1);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports uncertain mutations without dispatching again', async () => {
		const f = await setup();
		try {
			const failures = [
				() => {
					throw new TypeError('fetch failed');
				},
				() => new Response(null, { status: 503 }),
				() => new Response('unparseable', { status: 201 }),
				() =>
					Response.json(
						{
							id: 1007,
							project_id: 101,
							iid: 7,
							issue_type: 'issue',
							state: 'opened',
							web_url: 'https://gitlab.com/group/repo/-/issues/7',
							title: 'Issue',
							description: '',
						},
						{ status: 201 },
					),
			];
			for (const [index, fail] of failures.entries()) {
				f.respond = call => (call.method === 'POST' && call.path.endsWith('/issues') ? fail() : undefined);
				assert.deepEqual(await f.manager.writeGitLabIssue(create), {
					ok: false,
					reason: 'unknown',
					applied: 'maybe',
				});
				assert.equal(f.mutations().length, index + 1);
			}
		} finally {
			f.manager.dispose();
		}
	});
});
