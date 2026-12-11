import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter } from '@gitlens/utils/event.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createExtensionIntegrationManager } from '../extensionManager.js';
import type { GitLabMergeRequestWriteOptions, GitLabMergeRequestWriteScope } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { assertRestWriteIntents, recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitLab,
	connectionId: 'selected',
	baseUrl: 'https://gitlab.com',
	expectedAccountId: '17',
} as const satisfies GitLabMergeRequestWriteScope;
const selfManaged = {
	...scope,
	providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
	baseUrl: 'https://gitlab.example.test:8443/services/gitlab',
} as const satisfies GitLabMergeRequestWriteScope;
const lookalike = `${selfManaged.baseUrl}-other`;
const installationWithUserInfo = selfManaged.baseUrl.replace('://', '://user@');
const root = { id: 101, path: 'group/repo' };
const nested = { id: 202, path: 'group/subgroup/repo' };
const fork = { id: 303, path: 'contributor/repo' };
const projects = [root, nested, fork];
const iid = '7';
const sourceSha = 'a'.repeat(40);
const targetSha = 'b'.repeat(40);
const movedSha = 'c'.repeat(40);
const existing = { ...scope, projectId: '202', iid: iid, expectedMergeRequestId: '2007' };
const address = { ...scope, project: nested.path, iid: iid, expectedMergeRequestId: existing.expectedMergeRequestId };
const create = {
	...scope,
	action: 'create',
	projectId: '202',
	sourceBranch: 'feature',
	targetBranch: 'main',
	title: 'New merge request',
} as const;
const merge = {
	...existing,
	action: 'merge',
	squash: false,
	expectedExecution: 'merge',
	expectedMergeMethod: 'merge',
	expectedRemovesSourceBranch: false,
	expectedSourceProjectId: '202',
	expectedSourceBranch: 'feature',
	expectedTargetBranch: 'main',
	expectedSourceSha: sourceSha,
	expectedTargetSha: targetSha,
} as const;
const mergePath = '/api/v4/projects/202/merge_requests/7/merge';
const trainPath = '/api/v4/projects/202/merge_trains/merge_requests/7';
const unconfirmed = { ok: false, reason: 'unknown', applied: 'maybe' };

type Call = {
	method: string;
	path: string;
	search: string;
	body: Record<string, unknown>;
	ifUnmodifiedSince?: string;
};

async function setup(
	sessionOverrides?: Partial<ProviderAuthenticationSession>,
	installation: GitLabMergeRequestWriteScope = scope,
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
		...(hosted && { baseUrl: 'https://gitlab.example.test:8443/other' }),
	});
	await configured.setPrimaryConnection(installation.providerId, 'primary');
	const manager = createIntegrationManager(runtime);
	const calls: Call[] = [];
	const projectSettings: Record<string, unknown> = {
		archived: false,
		default_branch: 'main',
		merge_requests_access_level: 'enabled',
		merge_method: 'merge',
		squash_option: 'default_off',
	};
	const branches: Record<number, Record<string, string>> = {
		101: { main: targetSha, feature: sourceSha },
		202: { main: targetSha, feature: sourceSha },
		303: { 'fork-feature': sourceSha },
	};
	const permissionIds: Partial<Record<'target' | 'source' | 'project' | 'mergeRequest', string>> = {};
	const fixture = {
		manager: manager,
		calls: calls,
		recordRequests: () => recordHttpRequests(runtime.http),
		mutations: () => calls.filter(c => c.method !== 'GET' && c.path !== '/api/graphql'),
		scopes: ['api', 'read_user'],
		accountId: 17,
		projectSettings: projectSettings,
		branches: branches,
		openMergeRequests: [] as Record<string, unknown>[],
		createdSourceProjectId: undefined as number | undefined,
		mergeRequest: {
			title: 'Existing title',
			description: null as string | null,
			state: 'opened',
			draft: false,
			source_project_id: 202 as number | null,
			source_branch: 'feature',
			target_branch: 'main',
			sha: sourceSha as string | null,
			detailed_merge_status: 'mergeable',
			squash_commit_sha: null as string | null,
			should_remove_source_branch: null as boolean | null,
			force_remove_source_branch: false,
			updated_at: '2026-12-03T10:00:00.000Z' as unknown,
			lock_version: undefined as unknown,
		},
		permissions: {
			createMergeRequestIn: true,
			createMergeRequestFrom: true,
			updateMergeRequest: true,
			canMerge: true,
			accessLevel: 50,
			autoMergeEnabled: false,
			strategies: [] as string[],
			squashOnMerge: false,
			squashReadOnly: false,
		},
		permissionIds: permissionIds,
		mockSession: (overrides: Partial<ProviderAuthenticationSession>) => {
			const lookups: (string | undefined)[] = [];
			const changes = new Emitter<void>();
			assert.ok(runtime.hooks);
			runtime.hooks.createAuthenticationProvider = async () => ({
				onDidChange: changes.event,
				getSession: async ({ connectionId }) => {
					lookups.push(connectionId);
					return { ...session, ...overrides };
				},
				deleteSession: async () => {},
				deleteAllSessions: async () => {},
				dispose: () => changes.dispose(),
			});
			return lookups;
		},
		legacySquashSchema: hosted,
		exposePermissionRefs: true,
		respond: undefined as ((call: Call) => Response | undefined | Promise<Response | undefined>) | undefined,
	};
	const mergeRequest = (project: typeof root, overrides?: Record<string, unknown>) => ({
		id: project.id * 10 - 13,
		iid: Number(iid),
		project_id: project.id,
		target_project_id: project.id,
		web_url: `${installation.baseUrl}/${project.path}/-/merge_requests/${iid}`,
		...fixture.mergeRequest,
		...overrides,
	});
	const trainCar = (project: typeof root, queued?: Record<string, unknown>) => ({
		id: 267,
		merge_request: {
			id: project.id * 10 - 13,
			iid: Number(iid),
			project_id: project.id,
			title: fixture.mergeRequest.title,
			description: fixture.mergeRequest.description,
			state: fixture.mergeRequest.state,
			created_at: '2026-12-03T09:00:00.000Z',
			updated_at: fixture.mergeRequest.updated_at,
			web_url: `${installation.baseUrl}/${project.path}/-/merge_requests/${iid}`,
			...queued,
		},
		user: { id: 17, username: 'selected', name: 'Selected', state: 'active' },
		pipeline: {
			id: 273,
			iid: 1,
			project_id: project.id,
			sha: movedSha,
			ref: `refs/merge-requests/${iid}/train`,
			status: 'pending',
			source: 'merge_request_event',
		},
		created_at: '2026-12-03T10:00:01.000Z',
		updated_at: '2026-12-03T10:00:01.000Z',
		target_branch: fixture.mergeRequest.target_branch,
		status: 'fresh',
		merged_at: null,
		duration: null,
	});
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		assert.ok(url.href.startsWith(`${installation.baseUrl}/`));
		assert.equal(init?.redirect, 'error');
		assert.equal(init?.credentials, 'omit');
		assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer selected-token');
		const fence = new Headers(init?.headers).get('if-unmodified-since');
		const call: Call = {
			method: init?.method ?? 'GET',
			path: url.href.slice(installation.baseUrl.length, url.href.length - url.search.length),
			search: url.search,
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
			...(fence != null && { ifUnmodifiedSince: fence }),
		};
		calls.push(call);
		const overridden = await fixture.respond?.(call);
		if (overridden != null) return overridden;

		if (call.path === '/oauth/token/info') {
			return Response.json({ resource_owner_id: fixture.accountId, scope: fixture.scopes });
		}
		if (call.path === '/api/v4/personal_access_tokens/self') {
			return Response.json({ user_id: fixture.accountId, scopes: fixture.scopes });
		}
		if (call.path === '/api/graphql') {
			const variables = call.body.variables as Record<string, string>;
			const gid = (path: string) => `gid://gitlab/Project/${projects.find(p => p.path === path)?.id}`;
			const query = String(call.body.query);
			assert.match(query, /^query /);
			if (variables.target != null) {
				return Response.json({
					data: {
						target: {
							id: fixture.permissionIds.target ?? gid(variables.target),
							userPermissions: { createMergeRequestIn: fixture.permissions.createMergeRequestIn },
						},
						source: {
							id: fixture.permissionIds.source ?? gid(variables.source),
							userPermissions: { createMergeRequestFrom: fixture.permissions.createMergeRequestFrom },
						},
					},
				});
			}
			if (fixture.legacySquashSchema && query.includes('squashReadOnly')) {
				return Response.json({
					errors: [
						{
							message: "Field 'squashReadOnly' doesn't exist on type 'MergeRequest'",
							extensions: {
								code: 'undefinedField',
								typeName: 'MergeRequest',
								fieldName: 'squashReadOnly',
							},
						},
					],
				});
			}

			const project = projects.find(p => p.path === variables.path);
			assert.ok(project);
			assert.equal(variables.iid, iid);
			return Response.json({
				data: {
					project: {
						id: fixture.permissionIds.project ?? gid(variables.path),
						maxAccessLevel: { integerValue: fixture.permissions.accessLevel },
						mergeRequest: {
							id:
								fixture.permissionIds.mergeRequest ??
								`gid://gitlab/MergeRequest/${mergeRequest(project).id}`,
							autoMergeEnabled: fixture.permissions.autoMergeEnabled,
							availableAutoMergeStrategies: fixture.permissions.strategies,
							squashOnMerge: fixture.permissions.squashOnMerge,
							...(!fixture.legacySquashSchema && { squashReadOnly: fixture.permissions.squashReadOnly }),
							...(fixture.exposePermissionRefs &&
								query.includes('targetBranch') && {
									sourceProject: {
										id: `gid://gitlab/Project/${fixture.mergeRequest.source_project_id}`,
									},
									targetProject: { id: gid(variables.path) },
									sourceBranch: fixture.mergeRequest.source_branch,
									targetBranch: fixture.mergeRequest.target_branch,
									diffHeadSha: fixture.mergeRequest.sha,
								}),
							userPermissions: {
								updateMergeRequest: fixture.permissions.updateMergeRequest,
								canMerge: fixture.permissions.canMerge,
							},
						},
					},
				},
			});
		}

		const match = /^\/api\/v4\/projects\/([^/]+)(\/.+)?$/.exec(call.path);
		assert.ok(match, `Unexpected request to ${call.path}`);
		const ref = decodeURIComponent(match[1]);
		const project = projects.find(p => String(p.id) === ref || p.path === ref);
		if (project == null) return new Response(null, { status: 404 });

		const resource = match[2];
		if (resource == null) {
			return Response.json({
				id: project.id,
				path_with_namespace: project.path,
				web_url: `${installation.baseUrl}/${project.path}`,
				...fixture.projectSettings,
			});
		}

		const branch = /^\/repository\/branches\/(.+)$/.exec(resource);
		if (branch != null) {
			const name = decodeURIComponent(branch[1]);
			const sha = fixture.branches[project.id]?.[name];
			return sha == null
				? new Response(null, { status: 404 })
				: Response.json({ name: name, commit: { id: sha } });
		}
		if (resource === `/merge_trains/merge_requests/${iid}`) {
			return call.method === 'GET'
				? Response.json(trainCar(project))
				: Response.json([trainCar(project, { id: 998, iid: 8 }), trainCar(project)], { status: 201 });
		}
		if (resource === '/merge_requests') {
			if (call.method === 'GET') return Response.json(fixture.openMergeRequests);

			return Response.json(
				mergeRequest(nested, {
					...call.body,
					source_project_id: fixture.createdSourceProjectId ?? project.id,
					draft: /^draft:/i.test(String(call.body.title)),
				}),
				{ status: 201 },
			);
		}
		if (resource === `/merge_requests/${iid}/merge`) {
			fixture.mergeRequest.state = 'merged';
			fixture.mergeRequest.squash_commit_sha = call.body.squash === true ? sourceSha : null;
			return Response.json(mergeRequest(project));
		}

		assert.equal(resource, `/merge_requests/${iid}`, `Unexpected request to ${url.pathname}`);
		if (call.method === 'DELETE') return new Response(null, { status: 204 });

		if (call.body.state_event === 'close') {
			fixture.mergeRequest.state = 'closed';
		} else if (call.body.state_event === 'reopen') {
			fixture.mergeRequest.state = 'opened';
		}

		return Response.json(mergeRequest(project, call.method === 'PUT' ? call.body : undefined));
	};

	return fixture;
}

suite('GitLab Self-Managed merge request writes', () => {
	const target = { ...address, ...selfManaged };
	const item = { ...existing, ...selfManaged };
	const mergeRequest = { ...merge, ...selfManaged };

	for (const [problem, configuredSession, requestedBaseUrl] of [
		['a requested lookalike path prefix', undefined, lookalike],
		['user information in the configured address', { baseUrl: installationWithUserInfo }, selfManaged.baseUrl],
		['a different configured host', { domain: 'other.example.test:8443' }, selfManaged.baseUrl],
	] as const) {
		test(`rejects ${problem} before looking up a session`, async () => {
			const f = await setup(configuredSession, selfManaged);
			const lookups = f.mockSession({ baseUrl: requestedBaseUrl });
			const requests = f.recordRequests();
			try {
				assert.deepEqual(await f.manager.deleteGitLabMergeRequest({ ...item, baseUrl: requestedBaseUrl }), {
					ok: false,
					reason: 'no-connection',
					mutationDispatched: false,
				});
				assert.deepEqual(lookups, []);
				assert.deepEqual(requests, []);
			} finally {
				f.manager.dispose();
			}
		});
	}

	for (const [problem, baseUrl] of [
		['a lookalike path prefix', lookalike],
		['user information in the address', installationWithUserInfo],
	] as const) {
		test(`rejects a resolved session with ${problem} before any request`, async () => {
			const f = await setup(undefined, selfManaged);
			const lookups = f.mockSession({ baseUrl: baseUrl });
			const requests = f.recordRequests();
			try {
				assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), {
					ok: false,
					reason: 'no-connection',
					mutationDispatched: false,
				});
				assert.deepEqual(lookups, [selfManaged.connectionId]);
				assert.deepEqual(requests, []);
			} finally {
				f.manager.dispose();
			}
		});
	}

	test('rejects a resolved session with a different domain scheme before any request', async () => {
		const f = await setup(undefined, selfManaged);
		const lookups = f.mockSession({ domain: 'http://gitlab.example.test:8443' });
		const requests = f.recordRequests();
		try {
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(lookups, [selfManaged.connectionId]);
			assert.deepEqual(requests, []);
		} finally {
			f.manager.dispose();
		}
	});

	test('writes through the selected prefixed installation with canonical project and merge request IDs', async () => {
		const f = await setup(undefined, selfManaged);
		const requests = f.recordRequests();
		try {
			const created = await f.manager.writeGitLabMergeRequest({
				...create,
				...selfManaged,
				sourceProjectId: '303',
				sourceBranch: 'fork-feature',
			});
			assert.ok(created.ok);
			assert.equal(created.providerId, selfManaged.providerId);
			assert.equal(created.baseUrl, selfManaged.baseUrl);
			assert.equal(created.accountId, '17');
			assert.equal(created.project.id, '202');
			assert.equal(created.mergeRequest.sourceProjectId, '303');
			assert.equal(created.mergeRequest.url, `${selfManaged.baseUrl}/${nested.path}/-/merge_requests/${iid}`);

			const edited = await f.manager.writeGitLabMergeRequest({ ...item, action: 'edit', description: '' });
			assert.ok(edited.ok && edited.status === 'updated');
			const closed = await f.manager.writeGitLabMergeRequest({ ...item, action: 'close' });
			assert.ok(closed.ok && closed.status === 'closed');
			const reopened = await f.manager.writeGitLabMergeRequest({ ...item, action: 'reopen' });
			assert.ok(reopened.ok && reopened.status === 'reopened');

			assert.equal(f.mutations().filter(c => c.method === 'DELETE').length, 0);
			const deleted = await f.manager.deleteGitLabMergeRequest({ ...item, expectedState: 'opened' });
			assert.ok(deleted.ok && deleted.status === 'deleted');
			assert.deepEqual(
				f.mutations().map(c => [c.method, c.path]),
				[
					['POST', '/api/v4/projects/303/merge_requests'],
					['PUT', '/api/v4/projects/202/merge_requests/7'],
					['PUT', '/api/v4/projects/202/merge_requests/7'],
					['PUT', '/api/v4/projects/202/merge_requests/7'],
					['DELETE', '/api/v4/projects/202/merge_requests/7'],
				],
			);
			assert.equal(f.mutations().at(-1)?.ifUnmodifiedSince, '2026-12-03T10:00:00.000999Z');
			assertRestWriteIntents(requests, []);
		} finally {
			f.manager.dispose();
		}
	});

	test('rejects mismatched connections, accounts, project IDs and receipt prefixes before a mutation', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			for (const request of [
				{ ...item, baseUrl: 'https://gitlab.example.test:8443/other' },
				{ ...item, connectionId: 'primary' },
				{ ...item, expectedAccountId: '18' },
			]) {
				assert.deepEqual(await f.manager.deleteGitLabMergeRequest(request), {
					ok: false,
					reason: 'no-connection',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest({ ...item, projectId: '101' }), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});

			f.respond = call => {
				if (call.path !== '/api/v4/projects/202/merge_requests/7') return undefined;

				return Response.json({
					...f.mergeRequest,
					id: 2007,
					iid: 7,
					project_id: 202,
					target_project_id: 202,
					web_url: `https://gitlab.example.test:8443/other/${nested.path}/-/merge_requests/${iid}`,
				});
			};
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('uses legacy squash policy, rechecks branch tips and merges with the approved head', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			const approved = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...target, intent: 'merge' });
			assert.ok(approved.ok);
			assert.deepEqual(approved.merge, {
				kind: 'available',
				execution: 'merge',
				method: 'merge',
				squash: 'optional',
				removesSourceBranch: false,
			});
			f.branches[202].feature = movedSha;
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
				ok: false,
				reason: 'source-changed',
				mutationDispatched: false,
			});
			f.branches[202].feature = sourceSha;
			f.branches[202].main = movedSha;
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
				ok: false,
				reason: 'target-changed',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
			f.branches[202].main = targetSha;
			const merged = await f.manager.writeGitLabMergeRequest(mergeRequest);
			assert.ok(merged.ok && merged.status === 'merged');
			assert.deepEqual(
				f.mutations().map(c => [c.path, c.body]),
				[[mergePath, { sha: sourceSha, should_remove_source_branch: false }]],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('revalidates the target branch identity and merge policy after live ref checks', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			const targetBranchPath = '/api/v4/projects/202/repository/branches/main';
			f.respond = call => {
				if (call.path === targetBranchPath) {
					f.mergeRequest.target_branch = 'release';
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
				ok: false,
				reason: 'target-changed',
				mutationDispatched: false,
			});
			f.mergeRequest.target_branch = 'main';
			f.respond = call => {
				if (call.path === targetBranchPath) {
					f.projectSettings = { ...f.projectSettings, merge_method: 'ff' };
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('sends the approved removal request and verifies the recorded squash', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.mergeRequest.should_remove_source_branch = true;
			f.projectSettings = { ...f.projectSettings, squash_option: 'always' };
			f.permissions.squashOnMerge = true;
			const merged = await f.manager.writeGitLabMergeRequest({
				...mergeRequest,
				expectedRemovesSourceBranch: true,
				squash: true,
			});
			assert.ok(merged.ok && merged.status === 'merged');
			assert.deepEqual(
				f.mutations().map(call => call.body),
				[{ sha: sourceSha, squash: true, should_remove_source_branch: true }],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses a retarget observed by the final permissions response', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => {
				if (
					call.path === '/api/graphql' &&
					String(call.body.query).startsWith('query MergeRequestWritePermissions')
				) {
					f.mergeRequest.target_branch = 'release';
				}

				return undefined;
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
				ok: false,
				reason: 'target-changed',
				mergeStatus: 'mergeable',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('requires the final permissions response to identify the same source project and head', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => {
				if (
					call.path === '/api/graphql' &&
					String(call.body.query).startsWith('query MergeRequestWritePermissions')
				) {
					f.mergeRequest.source_project_id = 303;
				}

				return undefined;
			};
			const refusal = {
				ok: false,
				reason: 'source-changed',
				mergeStatus: 'mergeable',
				mutationDispatched: false,
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), refusal);

			f.respond = undefined;
			f.mergeRequest.source_project_id = 202;
			f.exposePermissionRefs = false;
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), refusal);
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('does not report a definite refusal after GitLab could have persisted a squash setting', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => {
				if (call.path !== mergePath) return undefined;

				assert.equal(call.body.squash, true);
				f.permissions.squashOnMerge = true;
				return new Response(null, { status: 422 });
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest({ ...mergeRequest, squash: true }), unconfirmed);
			assert.equal(f.mutations().length, 1);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports real permission and merge-policy blockers without dispatch or fallback to merge trains', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.permissions.accessLevel = 40;
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), {
				ok: false,
				reason: 'forbidden',
				mutationDispatched: false,
			});
			for (const [status, blocker] of [
				['ci_must_pass', 'pipeline'],
				['not_approved', 'approvals'],
			]) {
				f.mergeRequest.detailed_merge_status = status;
				assert.deepEqual(await f.manager.resolveGitLabMergeRequestWriteTarget({ ...target, intent: 'merge' }), {
					ok: false,
					reason: 'policy-blocked',
					blocker: blocker,
					mergeStatus: status,
					mutationDispatched: false,
				});
			}
			f.mergeRequest.detailed_merge_status = 'mergeable';
			for (const [enabled, strategies] of [
				[true, []],
				[undefined, ['add_to_merge_train_when_pipeline_succeeds']],
			] as const) {
				f.projectSettings = { ...f.projectSettings, merge_trains_enabled: enabled };
				f.permissions.strategies = [...strategies];
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(mergeRequest), {
					ok: false,
					reason: 'unsupported',
					blocker: 'merge-train',
					mergeStatus: 'mergeable',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports deletion as unsupported when the server omits a usable precondition', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.mergeRequest.updated_at = '2026-12-03T10:00:00Z';
			const options = await f.manager.getGitLabMergeRequestWriteOptions(target);
			assert.ok(options.ok);
			assert.deepEqual(options.capabilities.delete, { allowed: false, reason: 'unsupported' });
			assert.deepEqual(options.capabilities.edit, { allowed: true });
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), {
				ok: false,
				reason: 'unsupported',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a fenced delete rejected with HTTP 405 as unsupported without retrying', async () => {
		const f = await setup(undefined, selfManaged);
		try {
			f.respond = call => (call.method === 'DELETE' ? new Response(null, { status: 405 }) : undefined);
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(item), { ok: false, reason: 'unsupported' });
			assert.deepEqual(f.mutations(), [
				{
					method: 'DELETE',
					path: '/api/v4/projects/202/merge_requests/7',
					search: '',
					body: {},
					ifUnmodifiedSince: '2026-12-03T10:00:00.000999Z',
				},
			]);
		} finally {
			f.manager.dispose();
		}
	});
});

suite('GitLab.com merge request writes', () => {
	test('rejects a resolved session whose ID belongs to another connection before any request', async () => {
		const f = await setup();
		const lookups = f.mockSession({ id: 'primary', accessToken: 'primary-token' });
		const requests = f.recordRequests();
		try {
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(existing), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(lookups, [scope.connectionId]);
			assert.deepEqual(requests, []);
		} finally {
			f.manager.dispose();
		}
	});

	for (const [identity, project, returned, reason] of [
		['ID', '202', { id: root.id }, 'conflict'],
		['path', nested.path, { path_with_namespace: root.path }, 'conflict'],
		['web origin', '202', { web_url: `https://gitlab.example.test/${nested.path}` }, 'unknown'],
	] as const) {
		test(`rejects a mismatched REST project ${identity} before reading permissions`, async () => {
			const f = await setup();
			try {
				Object.assign(f.projectSettings, returned);
				assert.deepEqual(await f.manager.getGitLabMergeRequestCreateOptions({ ...scope, project: project }), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
				assert.deepEqual(
					f.calls.map(call => [call.method, call.path]),
					[
						['GET', '/oauth/token/info'],
						['GET', `/api/v4/projects/${encodeURIComponent(project)}`],
					],
				);
			} finally {
				f.manager.dispose();
			}
		});
	}

	for (const alias of ['source', 'target'] as const) {
		test(`refuses to create when GraphQL permissions identify a different ${alias} project`, async () => {
			const f = await setup();
			try {
				f.permissionIds[alias] = `gid://gitlab/Project/${root.id}`;
				assert.deepEqual(
					await f.manager.writeGitLabMergeRequest({
						...create,
						sourceProjectId: String(fork.id),
						sourceBranch: 'fork-feature',
					}),
					{ ok: false, reason: 'conflict', mutationDispatched: false },
				);
				assert.deepEqual(f.mutations(), []);
			} finally {
				f.manager.dispose();
			}
		});
	}

	for (const identity of ['project', 'mergeRequest'] as const) {
		test(`refuses to edit when GraphQL permissions identify a different ${identity === 'project' ? 'project' : 'merge request'}`, async () => {
			const f = await setup();
			try {
				f.permissionIds[identity] =
					identity === 'project' ? `gid://gitlab/Project/${root.id}` : 'gid://gitlab/MergeRequest/2008';
				assert.deepEqual(
					await f.manager.writeGitLabMergeRequest({ ...existing, action: 'edit', title: 'Edited' }),
					{
						ok: false,
						reason: 'conflict',
						mutationDispatched: false,
					},
				);
				assert.deepEqual(f.mutations(), []);
			} finally {
				f.manager.dispose();
			}
		});
	}

	test('reports an uncertain create receipt that identifies a different source project', async () => {
		const f = await setup();
		try {
			f.createdSourceProjectId = nested.id;
			assert.deepEqual(
				await f.manager.writeGitLabMergeRequest({
					...create,
					sourceProjectId: String(fork.id),
					sourceBranch: 'fork-feature',
				}),
				unconfirmed,
			);
			assert.deepEqual(
				f.mutations().map(call => [call.method, call.path]),
				[['POST', '/api/v4/projects/303/merge_requests']],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('discovers the target by full nested path and creates between its exact branches', async () => {
		const f = await setup();
		try {
			const project = { id: '202', fullPath: nested.path, url: `${scope.baseUrl}/${nested.path}` };
			assert.deepEqual(await f.manager.getGitLabMergeRequestCreateOptions({ ...scope, project: nested.path }), {
				ok: true,
				providerId: scope.providerId,
				connectionId: scope.connectionId,
				accountId: '17',
				baseUrl: scope.baseUrl,
				project: project,
				sourceProject: project,
				defaultBranch: 'main',
				fields: [
					{ id: 'title', required: true },
					{ id: 'description', required: false },
				],
				draft: true,
				createCapability: { allowed: true },
			});
			assert.ok(f.calls.some(c => c.path === '/api/v4/projects/group%2Fsubgroup%2Frepo'));

			const result = await f.manager.writeGitLabMergeRequest({ ...create, expectedProjectPath: nested.path });
			assert.ok(result.ok);
			assert.equal(result.status, 'created');
			assert.deepEqual(result.mergeRequest, {
				id: '2007',
				iid: iid,
				url: `${scope.baseUrl}/${nested.path}/-/merge_requests/${iid}`,
				title: create.title,
				description: '',
				state: 'opened',
				draft: false,
				targetProjectId: '202',
				sourceProjectId: '202',
				sourceBranch: 'feature',
				targetBranch: 'main',
				sourceSha: sourceSha,
				updatedAt: '2026-12-03T10:00:00.000Z',
			});
			assert.deepEqual(f.mutations(), [
				{
					method: 'POST',
					path: '/api/v4/projects/202/merge_requests',
					search: '',
					body: {
						source_branch: 'feature',
						target_branch: 'main',
						target_project_id: 202,
						title: create.title,
					},
				},
			]);
		} finally {
			f.manager.dispose();
		}
	});

	test('creates from a fork through the source project and marks a draft by its title', async () => {
		const f = await setup();
		try {
			const options = await f.manager.getGitLabMergeRequestCreateOptions({
				...scope,
				project: '202',
				sourceProject: fork.path,
			});
			assert.ok(options.ok);
			assert.equal(options.sourceProject.id, '303');

			const result = await f.manager.writeGitLabMergeRequest({
				...create,
				sourceProjectId: '303',
				sourceBranch: 'fork-feature',
				draft: true,
			});
			assert.ok(result.ok);
			assert.equal(result.mergeRequest.sourceProjectId, '303');
			assert.equal(result.mergeRequest.draft, true);
			assert.deepEqual(
				f.mutations().map(c => [c.path, c.body.target_project_id, c.body.title]),
				[['/api/v4/projects/303/merge_requests', 202, `Draft: ${create.title}`]],
			);

			await f.manager.writeGitLabMergeRequest({ ...create, title: '[Draft] Already marked', draft: true });
			assert.equal(f.mutations()[1].body.title, '[Draft] Already marked');
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses a create without writing when a branch is missing, the pair is taken or the input is unsafe', async () => {
		const f = await setup();
		try {
			const missing = await f.manager.writeGitLabMergeRequest({ ...create, sourceBranch: 'gone' });
			assert.equal(missing.ok, false);
			assert.equal(missing.reason, 'not-found');
			assert.deepEqual(Object.keys(missing.fieldErrors ?? {}), ['sourceBranch']);
			const missingTarget = await f.manager.writeGitLabMergeRequest({ ...create, targetBranch: 'gone' });
			assert.deepEqual(Object.keys((!missingTarget.ok && missingTarget.fieldErrors) || {}), ['targetBranch']);

			for (const [request, reason] of [
				[{ ...create, targetBranch: 'feature' }, 'invalid-input'],
				[{ ...create, sourceBranch: 'bad..name' }, 'invalid-input'],
				[{ ...create, sourceProjectId: fork.path }, 'invalid-input'],
				[{ ...create, title: ' ' }, 'invalid-input'],
				[{ ...create, title: 'Draft: not requested' }, 'invalid-input'],
				[{ ...create, description: 'Ready\n/merge' }, 'provider-policy'],
				[{ ...create, expectedProjectPath: 'group/renamed' }, 'conflict'],
			] as const) {
				const result = await f.manager.writeGitLabMergeRequest(request);
				assert.equal(!result.ok && result.reason, reason);
				assert.equal(!result.ok && result.mutationDispatched, false);
			}

			f.openMergeRequests = [
				{
					id: 2099,
					iid: 9,
					project_id: 202,
					target_project_id: 202,
					web_url: `${scope.baseUrl}/${nested.path}/-/merge_requests/9`,
					...f.mergeRequest,
					source_project_id: 303,
				},
				{
					id: 2007,
					iid: 7,
					project_id: 202,
					target_project_id: 202,
					web_url: `${scope.baseUrl}/${nested.path}/-/merge_requests/7`,
					...f.mergeRequest,
				},
			];
			const taken = await f.manager.writeGitLabMergeRequest(create);
			assert.equal(!taken.ok && taken.reason, 'conflict');
			assert.equal(!taken.ok && taken.mergeRequest?.id, '2007');
			assert.equal(f.calls.at(-1)!.search, '?state=opened&source_branch=feature&target_branch=main&per_page=100');
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports an uncertain create once and never repeats it', async () => {
		const f = await setup();
		try {
			f.respond = call => {
				if (call.method === 'POST' && call.path.endsWith('/merge_requests')) throw new Error('socket hang up');

				return undefined;
			};
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(create), unconfirmed);
			f.respond = call =>
				call.method === 'POST' && call.path.endsWith('/merge_requests')
					? Response.json({ message: ['Another open merge request already exists'] }, { status: 409 })
					: undefined;
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(create), { ok: false, reason: 'conflict' });
			assert.equal(f.mutations().length, 2);
		} finally {
			f.manager.dispose();
		}
	});

	test('edits, closes, reopens and deletes by canonical project and merge request', async () => {
		const f = await setup();
		try {
			const options = await f.manager.getGitLabMergeRequestWriteOptions(address);
			assert.ok(options.ok);
			assert.equal(options.mergeRequest.targetSha, targetSha);
			assert.deepEqual(options.capabilities, {
				edit: { allowed: true },
				close: { allowed: true },
				reopen: { allowed: false, reason: 'transition-unavailable' },
				delete: { allowed: true },
				merge: {
					kind: 'available',
					execution: 'merge',
					method: 'merge',
					squash: 'optional',
					removesSourceBranch: false,
				},
			});

			const updated = await f.manager.writeGitLabMergeRequest({ ...existing, action: 'edit', description: '' });
			assert.ok(updated.ok);
			assert.deepEqual([updated.status, updated.mergeRequest.description], ['updated', '']);
			const closed = await f.manager.writeGitLabMergeRequest({ ...existing, action: 'close' });
			assert.ok(closed.ok);
			assert.deepEqual([closed.status, closed.mergeRequest.state], ['closed', 'closed']);
			assert.equal(closed.mergeRequest.targetSha, undefined);
			const reopened = await f.manager.writeGitLabMergeRequest({ ...existing, action: 'reopen' });
			assert.ok(reopened.ok);
			assert.deepEqual([reopened.status, reopened.mergeRequest.state], ['reopened', 'opened']);

			const approved = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'delete' });
			assert.ok(approved.ok);
			assert.equal(f.mutations().length, 3);
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest({ ...existing, expectedState: 'closed' }), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			const deleted = await f.manager.deleteGitLabMergeRequest({
				...existing,
				expectedProjectPath: nested.path,
				expectedState: 'opened',
			});
			assert.deepEqual(deleted, { ...approved, status: 'deleted' });
			assert.deepEqual(
				f.mutations().map(c => [c.method, c.path, c.body]),
				[
					['PUT', '/api/v4/projects/202/merge_requests/7', { description: '' }],
					['PUT', '/api/v4/projects/202/merge_requests/7', { state_event: 'close' }],
					['PUT', '/api/v4/projects/202/merge_requests/7', { state_event: 'reopen' }],
					['DELETE', '/api/v4/projects/202/merge_requests/7', {}],
				],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('keeps the draft state through a title edit', async () => {
		const f = await setup();
		try {
			const marked = await f.manager.writeGitLabMergeRequest({
				...existing,
				action: 'edit',
				title: 'Draft: Later',
			});
			assert.equal(!marked.ok && marked.reason, 'invalid-input');
			assert.deepEqual(Object.keys((!marked.ok && marked.fieldErrors) || {}), ['title']);
			assert.deepEqual(f.mutations(), []);

			f.mergeRequest.draft = true;
			f.mergeRequest.title = 'Draft: Existing title';
			for (const title of ['Renamed', '(draft) Renamed']) {
				const renamed = await f.manager.writeGitLabMergeRequest({ ...existing, action: 'edit', title: title });
				assert.ok(renamed.ok);
				assert.equal(renamed.mergeRequest.draft, true);
			}
			await f.manager.writeGitLabMergeRequest({ ...existing, action: 'edit', description: 'Only this' });
			assert.deepEqual(
				f.mutations().map(c => c.body),
				[{ title: 'Draft: Renamed' }, { title: '(draft) Renamed' }, { description: 'Only this' }],
			);
		} finally {
			f.manager.dispose();
		}
	});

	test('rejects another project, merge request or project path under the same IID', async () => {
		const f = await setup();
		try {
			const other = await f.manager.getGitLabMergeRequestWriteOptions({ ...scope, project: root.path, iid: iid });
			assert.ok(other.ok);
			assert.equal(other.mergeRequest.id, '997');
			for (const request of [
				{ ...existing, projectId: '101' },
				{ ...existing, expectedMergeRequestId: '997' },
				{ ...existing, expectedProjectPath: root.path },
			]) {
				assert.deepEqual(await f.manager.deleteGitLabMergeRequest(request), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
				assert.deepEqual(await f.manager.writeGitLabMergeRequest({ ...merge, ...request }), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('separates provider permission, state availability, missing token scope and project policy', async () => {
		const f = await setup();
		try {
			f.permissions = { ...f.permissions, updateMergeRequest: false, canMerge: false, accessLevel: 40 };
			f.permissions.createMergeRequestFrom = false;
			const options = await f.manager.getGitLabMergeRequestWriteOptions(address);
			assert.ok(options.ok);
			assert.deepEqual(options.fields, []);
			assert.deepEqual(options.capabilities, {
				edit: { allowed: false, reason: 'forbidden' },
				close: { allowed: false, reason: 'forbidden' },
				reopen: { allowed: false, reason: 'forbidden' },
				delete: { allowed: false, reason: 'forbidden' },
				merge: { kind: 'unavailable', reason: 'forbidden', mergeStatus: 'mergeable' },
			});
			for (const result of [
				await f.manager.writeGitLabMergeRequest(create),
				await f.manager.writeGitLabMergeRequest({ ...existing, action: 'close' }),
				await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'delete' }),
				await f.manager.deleteGitLabMergeRequest(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'forbidden', mutationDispatched: false });
			}

			f.permissions = { ...f.permissions, updateMergeRequest: true };
			f.mergeRequest.state = 'merged';
			const merged = await f.manager.getGitLabMergeRequestWriteOptions(address);
			assert.ok(merged.ok);
			assert.deepEqual(merged.capabilities.edit, { allowed: false, reason: 'transition-unavailable' });
			assert.deepEqual(merged.capabilities.merge, {
				kind: 'unavailable',
				reason: 'transition-unavailable',
				mergeStatus: 'mergeable',
			});

			f.scopes = ['read_api'];
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'insufficient-scope',
				mutationDispatched: false,
				mergeStatus: 'mergeable',
			});
			f.scopes = ['api'];
			for (const settings of [{ archived: true }, { archived: false, merge_requests_access_level: 'disabled' }]) {
				f.projectSettings = { ...f.projectSettings, ...settings };
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(create), {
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
			const invalid = { ok: false, reason: 'invalid-input', mutationDispatched: false };
			for (const project of ['repo', 'group/../repo', '0']) {
				const options = { ...scope, project: project };
				assert.deepEqual(await f.manager.getGitLabMergeRequestCreateOptions(options), invalid);
				assert.deepEqual(
					await f.manager.getGitLabMergeRequestCreateOptions({
						...scope,
						project: '202',
						sourceProject: project,
					}),
					invalid,
				);
				assert.deepEqual(await f.manager.getGitLabMergeRequestWriteOptions({ ...options, iid: iid }), invalid);
			}
			assert.equal(f.calls.length, 0);

			for (const [request, reason] of [
				[{ ...merge, connectionId: 'other' }, 'no-connection'],
				[{ ...merge, expectedAccountId: '18' }, 'no-connection'],
				[{ ...merge, baseUrl: 'https://gitlab.example.com' }, 'invalid-input'],
				[{ ...merge, providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted }, 'invalid-input'],
				[{ ...merge, projectId: nested.path }, 'invalid-input'],
				[{ ...merge, expectedSourceSha: 'abc123' }, 'invalid-input'],
				[{ ...merge, expectedExecution: 'queue' }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(request as GitLabMergeRequestWriteOptions), {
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

	test('merges with the source commit pinned and the squash the caller approved', async () => {
		const f = await setup();
		try {
			const approved = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' });
			assert.ok(approved.ok);
			assert.deepEqual(approved.merge, {
				kind: 'available',
				execution: 'merge',
				method: 'merge',
				squash: 'optional',
				removesSourceBranch: false,
			});
			assert.deepEqual(
				[approved.mergeRequest.sourceSha, approved.mergeRequest.targetSha],
				[merge.expectedSourceSha, merge.expectedTargetSha],
			);

			const merged = await f.manager.writeGitLabMergeRequest({ ...merge, squash: true });
			assert.ok(merged.ok);
			assert.deepEqual([merged.status, merged.mergeRequest.state], ['merged', 'merged']);
			assert.deepEqual(f.mutations(), [
				{ method: 'PUT', path: mergePath, search: '', body: { sha: sourceSha, squash: true } },
			]);

			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'transition-unavailable',
				mutationDispatched: false,
				mergeStatus: 'mergeable',
			});
			assert.equal(f.mutations().length, 1);
		} finally {
			f.manager.dispose();
		}
	});

	test('refuses a merge whose refs, method, execution, squash or branch removal drifted since approval', async () => {
		const f = await setup();
		try {
			f.mergeRequest.sha = movedSha;
			assert.equal((await f.manager.writeGitLabMergeRequest(merge)).ok, false);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'source-changed',
				mutationDispatched: false,
			});
			f.mergeRequest.sha = sourceSha;
			f.mergeRequest.source_branch = 'other';
			assert.equal(
				((await f.manager.writeGitLabMergeRequest(merge)) as { reason: string }).reason,
				'source-changed',
			);
			f.mergeRequest.source_branch = 'feature';
			assert.deepEqual(await f.manager.writeGitLabMergeRequest({ ...merge, expectedSourceProjectId: '303' }), {
				ok: false,
				reason: 'source-changed',
				mutationDispatched: false,
			});

			f.branches[202].main = movedSha;
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'target-changed',
				mutationDispatched: false,
			});
			f.branches[202].main = targetSha;

			f.projectSettings.merge_method = 'ff';
			f.mergeRequest.should_remove_source_branch = true;
			const drifted = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' });
			assert.ok(drifted.ok);
			assert.deepEqual([drifted.merge?.method, drifted.merge?.removesSourceBranch], ['ff', true]);
			for (const request of [
				merge,
				{ ...merge, expectedMergeMethod: 'ff' },
				{ ...merge, expectedMergeMethod: 'ff', expectedRemovesSourceBranch: true, expectedExecution: 'train' },
			] as const) {
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(request), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
			}

			const current = { ...merge, expectedMergeMethod: 'ff', expectedRemovesSourceBranch: true } as const;
			const squashOf = async () => {
				const target = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' });
				return target.ok ? target.merge?.squash : undefined;
			};
			for (const [policy, squash, refused] of [
				[{ squashOnMerge: true, squashReadOnly: false }, 'required', current],
				[{ squashOnMerge: true, squashReadOnly: true }, 'required', current],
				[{ squashOnMerge: false, squashReadOnly: true }, 'unavailable', { ...current, squash: true }],
			] as const) {
				f.permissions = { ...f.permissions, ...policy };
				assert.equal(await squashOf(), squash);
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(refused), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(f.mutations(), []);

			const merged = await f.manager.writeGitLabMergeRequest(current);
			assert.ok(merged.ok);
			assert.deepEqual(f.mutations()[0].body, { sha: sourceSha });
		} finally {
			f.manager.dispose();
		}
	});

	test('names what blocks a merge and never queues around it', async () => {
		const f = await setup();
		try {
			for (const [status, blocker] of [
				['conflict', 'conflicts'],
				['ci_must_pass', 'pipeline'],
				['ci_still_running', 'pipeline'],
				['not_approved', 'approvals'],
				['requested_changes', 'approvals'],
				['discussions_not_resolved', 'discussions'],
				['draft_status', 'draft'],
				['need_rebase', 'rebase'],
				['status_checks_must_pass', 'status-checks'],
				['unchecked', 'checking'],
				['checking', 'checking'],
				['merge_time', 'other'],
			] as const) {
				f.mergeRequest.detailed_merge_status = status;
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
					ok: false,
					reason: 'policy-blocked',
					mutationDispatched: false,
					blocker: blocker,
					mergeStatus: status,
				});
			}

			f.mergeRequest.detailed_merge_status = 'mergeable';
			f.permissions = { ...f.permissions, autoMergeEnabled: true };
			const queued = await f.manager.getGitLabMergeRequestWriteOptions(address);
			assert.ok(queued.ok);
			assert.deepEqual(queued.capabilities.merge, {
				kind: 'unavailable',
				reason: 'policy-blocked',
				blocker: 'auto-merge',
				mergeStatus: 'mergeable',
			});
			f.permissions = { ...f.permissions, autoMergeEnabled: false };
			f.mergeRequest.sha = null;
			assert.equal(((await f.manager.writeGitLabMergeRequest(merge)) as { blocker: string }).blocker, 'checking');
			f.mergeRequest.sha = sourceSha;
			delete f.projectSettings.merge_method;
			assert.equal(
				((await f.manager.writeGitLabMergeRequest(merge)) as { reason: string }).reason,
				'unsupported',
			);
			assert.deepEqual(f.mutations(), []);
		} finally {
			f.manager.dispose();
		}
	});

	test('classifies what GitLab answers to a dispatched merge without repeating it', async () => {
		const f = await setup();
		try {
			let reread: Response | undefined;
			const answer = (response: () => Response) => {
				f.respond = call => {
					if (call.path === mergePath) {
						f.respond = current =>
							current.method === 'GET' && current.path.endsWith('/7') ? reread : undefined;
						return response();
					}

					return undefined;
				};
			};
			const refuse = (status: number, headers?: Record<string, string>) =>
				answer(() => Response.json({ message: 'refused' }, { status: status, headers: headers }));

			refuse(409);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), { ok: false, reason: 'source-changed' });
			refuse(401);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), { ok: false, reason: 'forbidden' });
			refuse(401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), { ok: false, reason: 'no-connection' });
			refuse(403);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), { ok: false, reason: 'forbidden' });

			const blocked = { ok: false, reason: 'policy-blocked', blocker: 'pipeline', mergeStatus: 'ci_must_pass' };
			refuse(405);
			f.mergeRequest.detailed_merge_status = 'mergeable';
			const afterDispatch = (status: string) => {
				const respond = f.respond!;
				f.respond = async call => {
					const response = await respond(call);
					if (call.path === mergePath) {
						f.mergeRequest.detailed_merge_status = status;
					}

					return response;
				};
			};
			afterDispatch('ci_must_pass');
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), blocked);
			f.mergeRequest.detailed_merge_status = 'mergeable';

			refuse(405);
			reread = new Response(null, { status: 500 });
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'policy-blocked',
				blocker: 'other',
			});

			refuse(422);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), unconfirmed);
			reread = undefined;
			refuse(422);
			afterDispatch('ci_must_pass');
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), blocked);
			f.mergeRequest.detailed_merge_status = 'mergeable';

			for (const response of [
				() => new Response(null, { status: 502 }),
				() => Response.json({ id: 2007 }),
				() => Response.json({}, { status: 202 }),
				() => {
					throw new Error('socket hang up');
				},
			]) {
				answer(response);
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), unconfirmed);
			}
			assert.equal(f.mutations().length, 12);

			answer(() => {
				f.mergeRequest.state = 'merged';
				return Response.json({ message: 'Branch cannot be merged' }, { status: 422 });
			});
			const landed = await f.manager.writeGitLabMergeRequest(merge);
			assert.ok(landed.ok);
			assert.deepEqual([landed.status, landed.mergeRequest.state], ['merged', 'merged']);
			assert.equal(f.mutations().length, 13);
		} finally {
			f.manager.dispose();
		}
	});

	test('joins the merge train of a train project and never merges around it', async () => {
		const f = await setup();
		try {
			f.projectSettings.merge_trains_enabled = true;
			const waiting = await f.manager.getGitLabMergeRequestWriteOptions(address);
			assert.ok(waiting.ok);
			assert.deepEqual(waiting.capabilities.merge, {
				kind: 'unavailable',
				reason: 'policy-blocked',
				blocker: 'merge-train',
				mergeStatus: 'mergeable',
			});
			f.permissions = { ...f.permissions, strategies: ['add_to_merge_train_when_checks_pass'] };
			f.mergeRequest.detailed_merge_status = 'ci_still_running';
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'policy-blocked',
				mutationDispatched: false,
				blocker: 'pipeline',
				mergeStatus: 'ci_still_running',
			});

			f.mergeRequest.detailed_merge_status = 'mergeable';
			f.permissions = { ...f.permissions, strategies: ['merge_train', 'add_to_merge_train_when_checks_pass'] };
			const approved = await f.manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' });
			assert.ok(approved.ok);
			assert.equal(approved.merge?.execution, 'train');
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(f.mutations(), []);

			const train = { ...merge, expectedExecution: 'train', squash: true } as const;
			const queued = await f.manager.writeGitLabMergeRequest(train);
			assert.ok(queued.ok);
			assert.deepEqual([queued.status, queued.mergeRequest.state], ['queued', 'opened']);
			assert.deepEqual(f.mutations(), [
				{
					method: 'POST',
					path: trainPath,
					search: '',
					body: { sha: sourceSha, squash: true, auto_merge: false },
				},
			]);

			const answer = (response: Response) => {
				f.respond = call => (call.path === trainPath ? response : undefined);
			};
			answer(Response.json([], { status: 202 }));
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);
			answer(new Response(null, { status: 500 }));
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);
			for (const message of [
				'SHA does not match HEAD of source branch',
				'Merge request is already set to Auto-Merge',
			]) {
				answer(Response.json({ message: message }, { status: 409 }));
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), { ok: false, reason: 'conflict' });
			}
			answer(Response.json({ message: '401 Unauthorized' }, { status: 401 }));
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), { ok: false, reason: 'forbidden' });
			answer(Response.json({ message: 'Failed to merge' }, { status: 400 }));
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), {
				ok: false,
				reason: 'policy-blocked',
				blocker: 'other',
				mergeStatus: 'mergeable',
			});
			assert.ok(f.mutations().every(c => c.path === trainPath));

			f.projectSettings.merge_trains_enabled = false;
			f.permissions = { ...f.permissions, strategies: [] };
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.equal(f.mutations().length, 7);
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a train entry it cannot tie to the approved merge request as uncertain', async () => {
		const f = await setup();
		try {
			f.projectSettings.merge_trains_enabled = true;
			f.permissions = { ...f.permissions, strategies: ['merge_train'] };
			const train = { ...merge, expectedExecution: 'train' } as const;
			const trainReads = () => f.calls.filter(c => c.method === 'GET' && c.path === trainPath).length;
			const approved = { ...f.mergeRequest };

			const queued = await f.manager.writeGitLabMergeRequest(train);
			assert.ok(queued.ok);
			assert.deepEqual(
				[queued.status, queued.mergeRequest.sourceSha, queued.mergeRequest.targetBranch],
				['queued', sourceSha, 'main'],
			);
			assert.equal(trainReads(), 0);

			for (const drift of [{ target_branch: 'release' }, { state: 'merged' }, { state: 'closed' }]) {
				f.respond = call => {
					if (call.method === 'POST' && call.path === trainPath) {
						Object.assign(f.mergeRequest, drift);
					}

					return undefined;
				};
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);
				Object.assign(f.mergeRequest, approved);
			}
			assert.equal(trainReads(), 0);

			const page = (body: unknown, status = 201) => {
				f.respond = call =>
					call.method === 'POST' && call.path === trainPath
						? Response.json(body, { status: status })
						: undefined;
			};
			const elsewhere = { id: 267, merge_request: { id: 9999, iid: 7, project_id: 303, state: 'opened' } };
			for (const body of [[], [{ ...elsewhere, target_branch: 'main' }], { message: 'accepted' }]) {
				page(body);
				assert.equal((await f.manager.writeGitLabMergeRequest(train)).ok, true);
			}
			assert.equal(trainReads(), 3);

			const missing = (status: number, car?: unknown) => {
				f.respond = call => {
					if (call.path !== trainPath) return undefined;

					return call.method === 'POST'
						? Response.json([], { status: 201 })
						: Response.json(car ?? { message: '404 Not found' }, { status: status });
				};
			};
			missing(404);
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);
			missing(200, {
				merge_request: { id: 2007, iid: 7, project_id: 202, state: 'opened' },
				target_branch: 'release',
			});
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);
			missing(200, {
				merge_request: { id: 2007, iid: 7, project_id: 303, state: 'opened' },
				target_branch: 'main',
			});
			assert.deepEqual(await f.manager.writeGitLabMergeRequest(train), unconfirmed);

			assert.equal(f.mutations().length, 10);
			assert.ok(f.mutations().every(c => c.method === 'POST' && c.path === trainPath));
		} finally {
			f.manager.dispose();
		}
	});

	test('reports a merge it cannot tie to the approved refs as uncertain', async () => {
		const f = await setup();
		try {
			const approved = { ...f.mergeRequest };
			for (const drift of [
				{ sha: movedSha },
				{ source_branch: 'other' },
				{ target_branch: 'release' },
				{ source_project_id: 303 },
			]) {
				f.respond = call => {
					if (call.path === mergePath) {
						Object.assign(f.mergeRequest, drift);
					}

					return undefined;
				};
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), unconfirmed);
				Object.assign(f.mergeRequest, approved);
			}

			for (const state of ['merged', 'opened']) {
				f.respond = call => {
					if (call.path !== mergePath) return undefined;

					f.respond = undefined;
					Object.assign(f.mergeRequest, { state: state, sha: movedSha });
					return Response.json({ message: 'Branch cannot be merged' }, { status: 422 });
				};
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), unconfirmed);
				Object.assign(f.mergeRequest, approved);
			}
			assert.equal(f.mutations().length, 6);
			assert.ok(f.mutations().every(c => c.path === mergePath));
		} finally {
			f.manager.dispose();
		}
	});

	test('deletes only the merge request it read, fenced by its last update', async () => {
		const f = await setup();
		try {
			const remove = () => f.manager.deleteGitLabMergeRequest({ ...existing, expectedState: 'opened' });
			for (const [updatedAt, fence] of [
				['2026-12-03T10:00:00.123Z', '2026-12-03T10:00:00.123999Z'],
				['2026-12-03T10:00:00.1234Z', '2026-12-03T10:00:00.123499Z'],
				['2026-12-03T11:00:00.123456+01:00', '2026-12-03T11:00:00.123456+01:00'],
			]) {
				f.mergeRequest.updated_at = updatedAt;
				assert.ok((await remove()).ok);
				assert.equal(f.mutations().at(-1)?.ifUnmodifiedSince, fence);
			}

			for (const updatedAt of [
				undefined,
				null,
				1764756000,
				'yesterday',
				'2026-13-40T10:00:00.000Z',
				'2026-12-03T10:00:00.000Z\r\nX-Injected: 1',
			]) {
				f.mergeRequest.updated_at = updatedAt;
				const options = await f.manager.getGitLabMergeRequestWriteOptions(address);
				assert.ok(options.ok);
				assert.equal(options.mergeRequest.updatedAt, undefined);
				assert.deepEqual(await remove(), { ok: false, reason: 'unknown', mutationDispatched: false });
			}
			for (const updatedAt of [
				'2026-12-03T10:00:00Z',
				'2026-12-03T10:00:00.1Z',
				'2026-12-03T10:00:00.12+01:00',
			]) {
				f.mergeRequest.updated_at = updatedAt;
				const options = await f.manager.getGitLabMergeRequestWriteOptions(address);
				assert.ok(options.ok);
				assert.equal(options.mergeRequest.updatedAt, updatedAt);
				assert.deepEqual(await remove(), { ok: false, reason: 'unknown', mutationDispatched: false });
			}
			assert.equal(f.mutations().length, 3);

			f.mergeRequest.updated_at = '2026-12-03T10:00:00.123Z';
			f.respond = call =>
				call.method === 'DELETE'
					? Response.json({ message: '412 Precondition Failed' }, { status: 412 })
					: undefined;
			assert.deepEqual(await remove(), { ok: false, reason: 'conflict' });
			assert.equal(f.mutations().length, 4);
		} finally {
			f.manager.dispose();
		}
	});

	test('fences a title or description edit with the lock version GitLab reported', async () => {
		const f = await setup();
		try {
			const edit = (title: string) =>
				f.manager.writeGitLabMergeRequest({ ...existing, action: 'edit', title: title });
			f.mergeRequest.lock_version = 4;
			assert.ok((await edit('Renamed')).ok);
			assert.ok((await f.manager.writeGitLabMergeRequest({ ...existing, action: 'close' })).ok);
			assert.ok((await f.manager.writeGitLabMergeRequest({ ...existing, action: 'reopen' })).ok);
			for (const version of ['4', -1, 1.5, null]) {
				f.mergeRequest.lock_version = version;
				assert.ok((await edit('Unfenced')).ok);
			}
			assert.deepEqual(
				f.mutations().map(c => c.body),
				[
					{ title: 'Renamed', lock_version: 4 },
					{ state_event: 'close' },
					{ state_event: 'reopen' },
					...Array.from({ length: 4 }, () => ({ title: 'Unfenced' })),
				],
			);

			f.mergeRequest.lock_version = 5;
			f.respond = call =>
				call.method === 'PUT' ? Response.json({ message: '409 Conflict' }, { status: 409 }) : undefined;
			assert.deepEqual(await edit('Raced a draft toggle'), { ok: false, reason: 'conflict' });
			assert.equal(f.mutations().length, 8);
		} finally {
			f.manager.dispose();
		}
	});

	test('bounds and redacts what GitLab says about a rejected write', async () => {
		const f = await setup();
		try {
			const reject = (message: unknown) => {
				f.respond = call =>
					call.method === 'POST' && call.path.endsWith('/merge_requests')
						? Response.json({ message: message }, { status: 422 })
						: undefined;
				return f.manager.writeGitLabMergeRequest(create);
			};
			assert.deepEqual(await reject({ title: ['is too long'], base: ['Validate branches failed'] }), {
				ok: false,
				reason: 'invalid-input',
				fieldErrors: { title: 'is too long' },
				messages: ['Validate branches failed'],
			});
			assert.deepEqual(
				await reject({
					title: ['sent Authorization: Bearer selected-token', 'and selected-token again'],
					description: `glpat-${'a'.repeat(20)} \u202Ereversed\u0000\u001B[31m\nnext line`,
					source_branch: ['is not a field Core reports'],
					base: ['<img src=x onerror=alert(1)>', 'x'.repeat(5000), 'used Bearer abc.def-123', 'two', 'three'],
					error: 'four',
				}),
				{
					ok: false,
					reason: 'invalid-input',
					fieldErrors: {
						title: 'sent Authorization: Bearer [redacted] and [redacted] again',
						description: '[redacted] reversed [31m next line',
					},
					messages: ['x'.repeat(300), 'used [redacted]', 'two'],
				},
			);
			assert.deepEqual(await reject('<b>selected-token</b>'), { ok: false, reason: 'invalid-input' });

			f.respond = undefined;
			for (const status of ['Bearer selected-token', 'x'.repeat(65), 'ci_must_pass\n']) {
				f.mergeRequest.detailed_merge_status = status;
				assert.deepEqual(await f.manager.writeGitLabMergeRequest(merge), {
					ok: false,
					reason: 'policy-blocked',
					mutationDispatched: false,
					blocker: 'other',
				});
			}
		} finally {
			f.manager.dispose();
		}
	});

	test('reports every merge request write as unsupported from the extension manager', async () => {
		const runtime = createFakeRuntime();
		let requests = 0;
		runtime.http.fetch = () => {
			requests++;
			return Promise.resolve(new Response(null, { status: 500 }));
		};
		const manager = createExtensionIntegrationManager(runtime);
		try {
			for (const result of [
				await manager.getGitLabMergeRequestCreateOptions({ ...scope, project: nested.path }),
				await manager.getGitLabMergeRequestWriteOptions(address),
				await manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' }),
				await manager.writeGitLabMergeRequest(merge),
				await manager.deleteGitLabMergeRequest(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'unsupported', mutationDispatched: false });
			}
			assert.equal(requests, 0);
		} finally {
			manager.dispose();
		}
	});

	test('rejects a selected session pointing at a different installation', async () => {
		const f = await setup({ baseUrl: 'https://gitlab.com/other-installation' });
		try {
			assert.deepEqual(await f.manager.deleteGitLabMergeRequest(existing), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.deepEqual(f.calls, []);
		} finally {
			f.manager.dispose();
		}
	});
});
