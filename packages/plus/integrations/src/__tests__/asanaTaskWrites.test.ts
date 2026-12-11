import * as assert from 'node:assert/strict';
import { suite, teardown, test } from 'mocha';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { createExtensionIntegrationManager } from '../extensionManager.js';
import type { AsanaTaskDeleteOptions, AsanaTaskWriteFailure } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { parseAsanaTaskReference } from '../providers/asanaTaskWrites.js';
import { AsanaTaskWriteError, AsanaTaskWriteTransport } from '../providers/asanaTaskWriteTransport.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { assertRestWriteIntents, recordHttpRequests } from './recordingHttp.js';

const providerId = IssuesCloudHostIntegrationId.Asana;
const viewer = { gid: '1200000000000001', name: 'Asana Viewer', email: 'viewer@example.com' };
const workspace = { gid: '1200000000000002', name: 'Workspace' };
const otherWorkspace = { gid: '1200000000000003', name: 'Other workspace' };
const projectA = {
	gid: '1200000000000010',
	name: 'Project A',
	archived: false,
	permalink_url: 'https://app.asana.com/0/1200000000000010',
	workspace: { gid: workspace.gid },
};
const projectB = { ...projectA, gid: '1200000000000020', name: 'Project B' };
const todoA = { gid: '1200000000000011', name: 'To do' };
const doneA = { gid: '1200000000000012', name: 'Done' };
const todoB = { gid: '1200000000000021', name: 'Backlog' };
const doingB = { gid: '1200000000000022', name: 'Doing' };
const taskGid = '1200000000000100';
const createdGid = '1200000000000101';
type Assignee = { gid: string; name?: string; photo?: { image_60x60: string } | null } | null;
const initialAssignee: Assignee = {
	gid: viewer.gid,
	name: viewer.name,
	photo: { image_60x60: 'https://s3.asana.test/avatar_60.png' },
};
const initialTask = {
	gid: taskGid,
	name: 'Task',
	notes: 'Original notes',
	permalink_url: `https://app.asana.com/1/${workspace.gid}/project/${projectA.gid}/task/${taskGid}`,
	completed: false,
	modified_at: '2026-12-05T14:00:00.000Z',
	workspace: workspace,
	memberships: [
		{ project: { gid: projectA.gid, name: projectA.name }, section: todoA },
		{ project: { gid: projectB.gid, name: projectB.name }, section: todoB },
	],
	assignee: initialAssignee,
};
type Task = Omit<typeof initialTask, 'assignee'> & { assignee?: Assignee; inherited?: { gid: string; name: string }[] };

const scope = { connectionId: 'selected', expectedAccountId: viewer.gid };
const pinB = { ...scope, workspaceId: workspace.gid, projectId: projectB.gid, taskId: taskGid, sectionId: todoB.gid };
const deletion = {
	...pinB,
	completed: false,
	modifiedAt: initialTask.modified_at,
	membershipProjectIds: [projectA.gid, projectB.gid],
	confirmed: true,
} satisfies AsanaTaskDeleteOptions;

type Call = { method: string; path: string; search: URLSearchParams; data?: Record<string, unknown> };
type Respond = (call: Call) => Response | undefined | Promise<Response | undefined>;

function sectionsOf(projectGid: string) {
	return projectGid === projectA.gid ? [todoA, doneA] : projectGid === projectB.gid ? [todoB, doingB] : undefined;
}

async function setup(respond?: Respond, scopes: readonly string[] = []) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const session = {
		id: scope.connectionId,
		accessToken: 'selected-token',
		account: { id: 'backend-account', label: 'Selected' },
		scopes: [...scopes],
		cloud: true,
		type: 'oauth',
		domain: 'app.asana.com',
	} as const;
	await configured.storeSession(providerId, session);
	await configured.storeSession(providerId, { ...session, id: 'primary', accessToken: 'primary-token' });
	await configured.setPrimaryConnection(providerId, 'primary');
	const manager = createIntegrationManager(runtime);
	const calls: Call[] = [];
	const tasks = new Map<string, Task>([[taskGid, structuredClone(initialTask)]]);
	let clock = Date.parse(initialTask.modified_at);
	const touch = (task: Task) => {
		clock += 1000;
		task.modified_at = new Date(clock).toISOString();
	};
	runtime.http.fetch = async (input, init) => {
		const url = new URL(input);
		assert.equal(url.origin, 'https://app.asana.com');
		assert.equal(init?.redirect, 'error');
		assert.equal(init?.credentials, 'omit');
		assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer selected-token');
		const path = url.pathname.replace(/^\/api\/1\.0/, '');
		const call: Call = {
			method: init?.method ?? 'GET',
			path: path,
			search: url.searchParams,
			data:
				typeof init?.body === 'string'
					? (JSON.parse(init.body) as { data: Record<string, unknown> }).data
					: undefined,
		};
		calls.push(call);
		const override = await respond?.(call);
		if (override != null) return override;

		const segments = path.split('/').slice(1);
		if (call.method === 'POST' && path === '/tasks') {
			const data = call.data!;
			const memberships = (data.memberships as { project: string; section: string }[] | undefined) ?? [
				{
					project: (data.projects as string[])[0],
					section: sectionsOf((data.projects as string[])[0])![0].gid,
				},
			];
			const task: Task = {
				...structuredClone(initialTask),
				gid: createdGid,
				name: data.name as string,
				notes: (data.notes as string | undefined) ?? '',
				memberships: memberships.map(m => ({
					project: { gid: m.project, name: m.project === projectA.gid ? projectA.name : projectB.name },
					section: sectionsOf(m.project)!.find(s => s.gid === m.section)!,
				})),
			};
			tasks.set(createdGid, task);
			return Response.json({ data: { gid: createdGid } }, { status: 201 });
		}
		if (segments[0] === 'tasks' && segments.length === 2) {
			const task = tasks.get(segments[1]);
			if (task == null) return Response.json({ errors: [{ message: 'Not found' }] }, { status: 404 });

			switch (call.method) {
				case 'GET': {
					const { inherited, ...data } = task;
					return Response.json({
						data: {
							...data,
							effective_memberships: [
								...task.memberships.map(m => ({ ...m, is_inherited: false })),
								...(inherited ?? []).map(project => ({
									project: project,
									section: null,
									is_inherited: true,
								})),
							],
						},
					});
				}
				case 'PUT':
					Object.assign(task, call.data);
					touch(task);
					return Response.json({ data: { gid: task.gid } });
				case 'DELETE':
					tasks.delete(task.gid);
					return Response.json({ data: {} });
			}

			return Response.json({ errors: [{ message: 'Unsupported' }] }, { status: 405 });
		}
		if (call.method === 'POST' && segments[0] === 'sections' && segments[2] === 'addTask') {
			const task = tasks.get(call.data!.task as string)!;
			for (const [projectGid, sections] of [
				[projectA.gid, sectionsOf(projectA.gid)!],
				[projectB.gid, sectionsOf(projectB.gid)!],
			] as const) {
				const section = sections.find(s => s.gid === segments[1]);
				if (section == null) continue;

				const membership = task.memberships.find(m => m.project.gid === projectGid);
				if (membership == null) {
					task.memberships.push({ project: { gid: projectGid, name: projectGid }, section: section });
				} else {
					membership.section = section;
				}
			}
			return Response.json({ data: {} });
		}

		switch (path) {
			case '/users/me':
				return Response.json({ data: viewer });
			case '/workspaces':
				return Response.json({ data: [workspace, otherWorkspace], next_page: null });
			case `/workspaces/${workspace.gid}`:
				return Response.json({ data: workspace });
			case '/projects':
				return Response.json({
					data: url.searchParams.get('workspace') === workspace.gid ? [projectA, projectB] : [],
					next_page: null,
				});
			case `/projects/${projectA.gid}`:
				return Response.json({ data: projectA });
			case `/projects/${projectB.gid}`:
				return Response.json({ data: projectB });
			case `/projects/${projectA.gid}/sections`:
			case `/projects/${projectB.gid}/sections`:
				return Response.json({ data: sectionsOf(segments[1]), next_page: null });
			default:
				return Response.json({ errors: [{ message: 'Not found' }] }, { status: 404 });
		}
	};

	return {
		requests: recordHttpRequests(runtime.http),
		runtime: runtime,
		manager: manager,
		calls: calls,
		tasks: tasks,
		mutations: () => calls.filter(call => call.method !== 'GET'),
		expireSession: () => configured.storeSession(providerId, { ...session, expiresAt: new Date(0) }),
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

function refused(reason: AsanaTaskWriteFailure['reason']): AsanaTaskWriteFailure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

suite('Asana task writes', () => {
	let fixture: Awaited<ReturnType<typeof setup>> | undefined;
	teardown(() => {
		fixture?.dispose();
		fixture = undefined;
	});

	test('parses task GIDs and app.asana.com task URLs strictly', () => {
		assert.deepEqual(parseAsanaTaskReference(taskGid), { taskId: taskGid });
		assert.deepEqual(parseAsanaTaskReference(`https://app.asana.com/0/${projectA.gid}/${taskGid}`), {
			taskId: taskGid,
		});
		assert.deepEqual(parseAsanaTaskReference(`https://app.asana.com/0/0/${taskGid}/f`), { taskId: taskGid });
		assert.deepEqual(parseAsanaTaskReference(`https://app.asana.com/1/${workspace.gid}/task/${taskGid}?x=1#y`), {
			taskId: taskGid,
			workspaceId: workspace.gid,
		});
		assert.deepEqual(parseAsanaTaskReference(initialTask.permalink_url), {
			taskId: taskGid,
			workspaceId: workspace.gid,
			projectId: projectA.gid,
		});
		for (const invalid of [
			'12a',
			`http://app.asana.com/0/0/${taskGid}`,
			`https://asana.com/0/0/${taskGid}`,
			`https://user:pw@app.asana.com/0/0/${taskGid}`,
			`https://app.asana.com/0/${projectA.gid}/list`,
			`https://app.asana.com/1/${workspace.gid}/project/${projectA.gid}`,
			`https://app.asana.com/1/${workspace.gid}/project/${projectA.gid}/list/${taskGid}`,
			`https://app.asana.com:8443/0/0/${taskGid}`,
		]) {
			assert.equal(parseAsanaTaskReference(invalid), undefined, invalid);
		}
	});

	test('reads the viewer and discovers workspaces, unarchived projects and pinned project sections', async () => {
		fixture = await setup();
		const { manager } = fixture;
		const account = await manager.getAsanaTaskWriteAccount({ connectionId: scope.connectionId });
		assert.deepEqual(account, {
			ok: true,
			connectionId: scope.connectionId,
			accountId: viewer.gid,
			account: { id: viewer.gid, name: viewer.name, email: viewer.email },
		});
		const options = await manager.getAsanaTaskCreateOptions(scope);
		assert.ok(options.ok);
		assert.equal(options.workspacesComplete, true);
		assert.deepEqual(
			options.workspaces.map(w => [w.id, w.projects.map(p => p.id), w.projectsComplete]),
			[
				[workspace.gid, [projectA.gid, projectB.gid], true],
				[otherWorkspace.gid, [], true],
			],
		);
		assert.equal(fixture.calls.find(call => call.path === '/projects')?.search.get('archived'), 'false');
		const projectIds = [projectB.gid];
		const pending = manager.getAsanaTaskCreateOptions({
			...scope,
			workspaceId: workspace.gid,
			projectIds: projectIds,
		});
		projectIds[0] = projectA.gid;
		const pinned = await pending;
		assert.ok(pinned.ok);
		assert.equal(pinned.workspaces[0].projects[0].id, projectB.gid);
		assert.deepEqual(pinned.workspaces[0].projects[0].sections, [
			{ id: todoB.gid, name: todoB.name },
			{ id: doingB.gid, name: doingB.name },
		]);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses a malformed expected account on reads before any request', async () => {
		fixture = await setup();
		const invalidScope = { ...scope, expectedAccountId: 'not-a-gid' };
		assert.deepEqual(await fixture.manager.getAsanaTaskWriteAccount(invalidScope), refused('invalid-input'));
		assert.deepEqual(await fixture.manager.getAsanaTaskCreateOptions(invalidScope), refused('invalid-input'));
		assert.deepEqual(
			await fixture.manager.resolveAsanaTaskWriteTarget({ ...invalidScope, task: taskGid }),
			refused('invalid-input'),
		);
		assert.deepEqual(fixture.requests, []);
	});

	test('refuses a task outside the pinned workspace without a project pin', async () => {
		fixture = await setup();
		fixture.tasks.get(taskGid)!.workspace = otherWorkspace;
		assert.deepEqual(
			await fixture.manager.resolveAsanaTaskWriteTarget({ ...scope, workspaceId: workspace.gid, task: taskGid }),
			refused('conflict'),
		);
		assert.ok(fixture.calls.some(call => call.path === `/tasks/${taskGid}`));
		assert.ok(!fixture.calls.some(call => call.path.startsWith('/projects')));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses a task whose workspace disagrees with its project without a workspace pin', async () => {
		fixture = await setup();
		fixture.tasks.get(taskGid)!.workspace = otherWorkspace;
		assert.deepEqual(
			await fixture.manager.resolveAsanaTaskWriteTarget({ ...scope, projectId: projectB.gid, task: taskGid }),
			refused('conflict'),
		);
		assert.ok(fixture.calls.some(call => call.path === `/projects/${projectB.gid}`));
		assert.ok(fixture.calls.some(call => call.path === `/tasks/${taskGid}`));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses transport paths escaping the Asana API before dispatch', async () => {
		let dispatched = 0;
		const transport = new AsanaTaskWriteTransport(
			async () => {
				dispatched++;
				throw new Error('Unexpected request');
			},
			{ accessToken: 'selected-token', scopes: [], isCurrent: async () => true, isRetired: () => false },
		);
		for (const path of ['../users/me', '../../users/me', '%2e%2e/users/me']) {
			await assert.rejects(transport.read(path), ex => {
				assert.ok(AsanaTaskWriteError.is(ex));
				assert.deepEqual(ex.failure, refused('invalid-input'));
				return true;
			});
		}
		assert.equal(dispatched, 0);
	});

	test('attributes project failures without losing sibling projects', async () => {
		fixture = await setup(call =>
			call.path === `/projects/${projectA.gid}/sections`
				? Response.json({ errors: [{ message: 'Forbidden' }] }, { status: 403 })
				: undefined,
		);
		const result = await fixture.manager.getAsanaTaskCreateOptions({
			...scope,
			workspaceId: workspace.gid,
			projectIds: [projectA.gid, projectB.gid],
		});
		assert.ok(result.ok);
		assert.deepEqual(
			result.workspaces[0].projects.map(p => p.id),
			[projectB.gid],
		);
		assert.equal(result.workspaces[0].projectsComplete, false);
		assert.deepEqual(result.projectFailures, [
			{ workspaceId: workspace.gid, projectId: projectA.gid, reason: 'forbidden' },
		]);
	});

	test('records a per-project 401 while the session stays current and keeps sibling projects', async () => {
		fixture = await setup(call =>
			call.path === `/projects/${projectA.gid}`
				? Response.json({ errors: [{ message: 'Not authorized' }] }, { status: 401 })
				: undefined,
		);
		const result = await fixture.manager.getAsanaTaskCreateOptions({
			...scope,
			workspaceId: workspace.gid,
			projectIds: [projectA.gid, projectB.gid],
		});
		assert.ok(result.ok);
		assert.deepEqual(
			result.workspaces[0].projects.map(p => p.id),
			[projectB.gid],
		);
		assert.deepEqual(result.projectFailures, [
			{ workspaceId: workspace.gid, projectId: projectA.gid, reason: 'no-connection' },
		]);
	});

	test('resolves a task without a project and reports every membership', async () => {
		fixture = await setup();
		const result = await fixture.manager.resolveAsanaTaskWriteTarget({ connectionId: 'selected', task: taskGid });
		assert.ok(result.ok);
		assert.equal(result.workspace.id, workspace.gid);
		assert.equal(result.workspace.name, workspace.name);
		assert.equal(result.task.url, initialTask.permalink_url);
		assert.equal(result.task.modifiedAt, initialTask.modified_at);
		assert.deepEqual(
			result.task.memberships.map(m => [m.project.id, m.section?.id]),
			[
				[projectA.gid, todoA.gid],
				[projectB.gid, todoB.gid],
			],
		);
		assert.equal(result.project, undefined);
		assert.deepEqual(result.capabilities.move, { status: 'unavailable', reason: 'project-required' });
	});

	test('projects the assignee on the task receipt as present, unassigned or omitted', async () => {
		fixture = await setup();
		const read = async () => {
			const result = await fixture!.manager.resolveAsanaTaskWriteTarget({
				connectionId: 'selected',
				task: taskGid,
			});
			assert.ok(result.ok);
			return result.task;
		};
		assert.deepEqual((await read()).assignee, {
			id: viewer.gid,
			name: viewer.name,
			avatarUrl: 'https://s3.asana.test/avatar_60.png',
		});
		const fields = fixture.calls.find(call => call.path === `/tasks/${taskGid}`)?.search.get('opt_fields') ?? '';
		assert.ok(fields.split(',').includes('assignee.name'));
		assert.ok(fields.split(',').includes('assignee.photo.image_60x60'));

		const task = fixture.tasks.get(taskGid)!;
		task.assignee = { gid: viewer.gid };
		assert.deepEqual((await read()).assignee, { id: viewer.gid, name: null, avatarUrl: null });
		task.assignee = null;
		assert.equal((await read()).assignee, null);
		delete task.assignee;
		assert.ok(!('assignee' in (await read())));
	});

	test('resolves the project membership from a V1 URL and reports capabilities', async () => {
		fixture = await setup();
		const result = await fixture.manager.resolveAsanaTaskWriteTarget({
			connectionId: 'selected',
			task: initialTask.permalink_url,
		});
		assert.ok(result.ok);
		assert.equal(result.project?.id, projectA.gid);
		assert.equal(result.membership?.section?.id, todoA.gid);
		assert.deepEqual(result.capabilities, {
			edit: { status: 'unknown' },
			complete: { status: 'unknown' },
			reopen: { status: 'unavailable', reason: 'task-open' },
			move: { status: 'unknown' },
			delete: { status: 'unknown' },
		});
		assert.deepEqual(
			await fixture.manager.resolveAsanaTaskWriteTarget({
				connectionId: 'selected',
				task: initialTask.permalink_url,
				projectId: projectB.gid,
			}),
			refused('invalid-input'),
		);
	});

	test('reports delete as unavailable when the granted scopes lack tasks:delete', async () => {
		fixture = await setup(undefined, ['tasks:read', 'tasks:write', 'projects:read']);
		const result = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinB, task: taskGid });
		assert.ok(result.ok);
		assert.deepEqual(result.capabilities.delete, { status: 'unavailable', reason: 'insufficient-scope' });
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('insufficient-scope'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses delete before dispatch with the scopes the GitKraken backend grants for Asana', async () => {
		fixture = await setup(undefined, [
			'openid',
			'email',
			'profile',
			'users:read',
			'workspaces:read',
			'workspaces.typeahead:read',
			'teams:read',
			'team_memberships:read',
			'projects:read',
			'tasks:read',
			'tasks:write',
			'stories:read',
			'stories:write',
			'custom_fields:read',
			'tags:read',
			'tags:write',
		]);
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('insufficient-scope'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('keeps the granted scopes of a session fetched from the cloud', async () => {
		fixture = await setup(undefined, ['tasks:read']);
		const { runtime } = fixture;
		await runtime.storage.storeSecret(
			`integration.auth.cloud:${providerId}|${scope.connectionId}`,
			JSON.stringify({
				id: scope.connectionId,
				accessToken: 'selected-token',
				scopes: [],
				cloud: true,
				type: 'oauth',
				domain: 'app.asana.com',
				expiresAt: new Date(0),
			}),
		);
		runtime.account.getAccount = async () => ({ id: 'me' });
		runtime.account.fetchGkApi = (path: string) =>
			Promise.resolve(
				path === `v1/provider-tokens/tokens/${scope.connectionId}`
					? Response.json({
							data: {
								tokenId: scope.connectionId,
								provider: 'asana',
								accessToken: 'selected-token',
								domain: 'app.asana.com',
								expiresIn: 3600,
								scopes: 'tasks:read,tasks:write,projects:read',
								type: 'oauth',
							},
						})
					: new Response(null, { status: 404 }),
			);
		const result = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinB, task: taskGid });
		assert.ok(result.ok, JSON.stringify(result));
		assert.deepEqual(result.capabilities.delete, { status: 'unavailable', reason: 'insufficient-scope' });
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('insufficient-scope'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('creates in a pinned section with one POST and returns the verified receipt', async () => {
		fixture = await setup();
		const result = await fixture.manager.writeAsanaTask({
			...scope,
			action: 'create',
			workspaceId: workspace.gid,
			projectId: projectB.gid,
			sectionId: doingB.gid,
			name: 'New task',
			notes: 'Body',
		});
		assert.ok(result.ok && result.action === 'create');
		assert.equal(result.task.id, createdGid);
		assertRestWriteIntents(fixture.requests, ['POST']);
		assert.equal(result.membership.section?.id, doingB.gid);
		assert.equal(result.project.id, projectB.gid);
		assert.equal(result.workspace.name, workspace.name);
		assert.deepEqual(fixture.mutations(), [
			{
				method: 'POST',
				path: '/tasks',
				search: fixture.mutations()[0].search,
				data: {
					workspace: workspace.gid,
					name: 'New task',
					notes: 'Body',
					memberships: [{ project: projectB.gid, section: doingB.gid }],
				},
			},
		]);
	});

	test('refuses creation into a section of another project before dispatch', async () => {
		fixture = await setup();
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({
				...scope,
				action: 'create',
				workspaceId: workspace.gid,
				projectId: projectB.gid,
				sectionId: doneA.gid,
				name: 'New task',
			}),
			refused('section-unavailable'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('edits name and clears notes without touching memberships', async () => {
		fixture = await setup();
		const renamed = await fixture.manager.writeAsanaTask({ ...pinB, action: 'edit', name: 'Renamed' });
		assert.ok(renamed.ok);
		assert.equal(renamed.task.name, 'Renamed');
		assert.equal(renamed.task.notes, initialTask.notes);
		const cleared = await fixture.manager.writeAsanaTask({ ...pinB, action: 'edit', notes: '' });
		assert.ok(cleared.ok);
		assert.equal(cleared.task.notes, '');
		assert.deepEqual(
			fixture.mutations().map(call => [call.method, call.path, call.data]),
			[
				['PUT', `/tasks/${taskGid}`, { name: 'Renamed' }],
				['PUT', `/tasks/${taskGid}`, { notes: '' }],
			],
		);
	});

	test('completes and reopens through provider-apis with one PUT each', async () => {
		fixture = await setup();
		const completed = await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' });
		assert.ok(completed.ok);
		assert.equal(completed.task.completed, true);
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' }),
			refused('task-completed'),
		);
		const reopened = await fixture.manager.writeAsanaTask({ ...pinB, action: 'reopen' });
		assert.ok(reopened.ok);
		assert.equal(reopened.task.completed, false);
		assert.deepEqual(
			fixture.mutations().map(call => [call.method, call.path, call.data]),
			[
				['PUT', `/tasks/${taskGid}`, { completed: true }],
				['PUT', `/tasks/${taskGid}`, { completed: false }],
			],
		);
	});

	test('moves only the pinned membership and returns source and destination', async () => {
		fixture = await setup();
		const result = await fixture.manager.writeAsanaTask({
			...pinB,
			action: 'move',
			destinationSectionId: doingB.gid,
		});
		assert.ok(result.ok && result.action === 'move');
		assert.deepEqual(result.sourceSection, { id: todoB.gid, name: todoB.name });
		assert.deepEqual(result.destinationSection, { id: doingB.gid, name: doingB.name });
		assert.deepEqual(
			result.task.memberships.map(m => [m.project.id, m.section?.id]),
			[
				[projectA.gid, todoA.gid],
				[projectB.gid, doingB.gid],
			],
		);
		assert.deepEqual(
			fixture.mutations().map(call => [call.method, call.path, call.data]),
			[['POST', `/sections/${doingB.gid}/addTask`, { task: taskGid }]],
		);
	});

	test('refuses moving a task into its current section before dispatch', async () => {
		fixture = await setup();
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: todoB.gid }),
			refused('invalid-input'),
		);
		assert.deepEqual(fixture.requests, []);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('moves a task out of the project root when its membership has no section', async () => {
		fixture = await setup();
		fixture.tasks.get(taskGid)!.memberships[1].section = null as never;
		const result = await fixture.manager.writeAsanaTask({
			...pinB,
			sectionId: null,
			action: 'move',
			destinationSectionId: doingB.gid,
		});
		assert.ok(result.ok && result.action === 'move', JSON.stringify(result));
		assert.equal(result.sourceSection, null);
		assert.deepEqual(result.destinationSection, { id: doingB.gid, name: doingB.name });
		assert.equal(fixture.mutations().length, 1);
	});

	test('refuses a move to a section of another membership or project without dispatch', async () => {
		fixture = await setup();
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: doneA.gid }),
			refused('section-unavailable'),
		);
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({
				...pinB,
				action: 'move',
				sectionId: todoA.gid,
				destinationSectionId: doingB.gid,
			}),
			refused('conflict'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses writes to a task outside the pinned project', async () => {
		fixture = await setup();
		fixture.tasks.get(taskGid)!.memberships.pop();
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: doingB.gid }),
			refused('not-in-project'),
		);
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' }),
			refused('not-in-project'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses incorrect pins and unconfirmed deletion', async () => {
		fixture = await setup();
		const { manager } = fixture;
		assert.deepEqual(
			await manager.writeAsanaTask({ ...pinB, workspaceId: otherWorkspace.gid, action: 'complete' }),
			refused('conflict'),
		);
		assert.deepEqual(
			await manager.writeAsanaTask({ ...pinB, expectedAccountId: '1999', action: 'complete' }),
			refused('forbidden'),
		);
		assert.deepEqual(
			await manager.writeAsanaTask({ ...pinB, taskId: initialTask.permalink_url, action: 'complete' }),
			refused('invalid-input'),
		);
		assert.deepEqual(
			await manager.writeAsanaTask({
				...pinB,
				connectionId: scope.connectionId,
				expectedAccountId: undefined,
			} as never),
			refused('invalid-input'),
		);
		assert.deepEqual(
			await manager.deleteAsanaTask({ ...deletion, confirmed: false } as unknown as AsanaTaskDeleteOptions),
			refused('confirmation-required'),
		);
		assert.deepEqual(
			await manager.deleteAsanaTask({ ...deletion, modifiedAt: '2026-12-05T15:00:00.000Z' }),
			refused('conflict'),
		);
		assert.deepEqual(await manager.deleteAsanaTask({ ...deletion, completed: true }), refused('conflict'));
		assert.deepEqual(await manager.deleteAsanaTask({ ...deletion, sectionId: doingB.gid }), refused('conflict'));
		assert.deepEqual(
			await manager.deleteAsanaTask({ ...deletion, membershipProjectIds: [projectB.gid] }),
			refused('conflict'),
		);
		assert.deepEqual(
			await manager.deleteAsanaTask({ ...deletion, membershipProjectIds: [projectA.gid] }),
			refused('invalid-input'),
		);
		const sparse: string[] = [projectB.gid];
		sparse.length = 2;
		assert.deepEqual(
			await manager.deleteAsanaTask({ ...deletion, membershipProjectIds: sparse }),
			refused('invalid-input'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses delete when the task joined another project after confirmation without changing modified_at', async () => {
		fixture = await setup();
		const task = fixture.tasks.get(taskGid)!;
		task.memberships = task.memberships.slice(1);
		const resolved = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinB, task: taskGid });
		assert.ok(resolved.ok);
		const moved = await fixture.manager.writeAsanaTask({
			...pinB,
			action: 'move',
			destinationSectionId: doingB.gid,
		});
		assert.ok(moved.ok);
		task.memberships.push({ project: { gid: projectA.gid, name: projectA.name }, section: todoA });
		assert.equal(task.modified_at, resolved.task.modifiedAt);
		assert.deepEqual(
			await fixture.manager.deleteAsanaTask({
				...deletion,
				sectionId: doingB.gid,
				modifiedAt: resolved.task.modifiedAt,
				membershipProjectIds: resolved.task.memberships.map(m => m.project.id),
			}),
			refused('conflict'),
		);
		assert.deepEqual(
			fixture.mutations().map(call => call.method),
			['POST'],
		);
	});

	test('trashes a confirmed task and returns the pre-delete identity', async () => {
		fixture = await setup();
		const result = await fixture.manager.deleteAsanaTask(deletion);
		assert.ok(result.ok);
		assert.deepEqual(result.deletion, { trashed: true });
		assert.equal(result.task.id, taskGid);
		assert.equal(result.membership.section?.id, todoB.gid);
		assert.equal(fixture.tasks.has(taskGid), false);
		assert.deepEqual(
			fixture.mutations().map(call => [call.method, call.path]),
			[['DELETE', `/tasks/${taskGid}`]],
		);
	});

	(
		[
			[400, 'invalid-input'],
			[401, 'no-connection'],
			[402, 'payment-required'],
			[403, 'forbidden'],
			[404, 'not-found'],
			[409, 'conflict'],
			[429, 'rate-limit'],
			[451, 'legal-block'],
		] as const
	).forEach(([status, reason]) => {
		test(`classifies a definitive Asana ${status} without retrying`, async () => {
			fixture = await setup(call =>
				call.method === 'DELETE'
					? Response.json({ errors: [{ message: 'Refused' }] }, { status: status })
					: undefined,
			);
			const expected: AsanaTaskWriteFailure = { ok: false, reason: reason };
			if (status === 400) {
				expected.messages = ['Refused'];
			}
			assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), expected);
			assert.equal(fixture.mutations().length, 1);
		});
	});

	test('classifies a header-only insufficient_scope challenge without retrying', async () => {
		fixture = await setup(call =>
			call.method === 'DELETE'
				? Response.json(
						{ errors: [{ message: 'Forbidden' }] },
						{ status: 403, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } },
					)
				: undefined,
		);
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), { ok: false, reason: 'insufficient-scope' });
		assert.equal(fixture.mutations().length, 1);
	});

	test('classifies a 403 naming a missing scope as insufficient-scope', async () => {
		fixture = await setup(call =>
			call.method === 'DELETE'
				? Response.json(
						{ errors: [{ message: 'Your token does not have the required scope tasks:delete.' }] },
						{ status: 403 },
					)
				: undefined,
		);
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), { ok: false, reason: 'insufficient-scope' });
		assert.equal(fixture.mutations().length, 1);
	});

	test("classifies Asana's scope diagnostic as insufficient-scope and any other 403 as forbidden", async () => {
		let message = 'One of the following scopes must be present to use this endpoint: tasks:delete';
		fixture = await setup(call =>
			call.method === 'DELETE' ? Response.json({ errors: [{ message: message }] }, { status: 403 }) : undefined,
		);
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), { ok: false, reason: 'insufficient-scope' });
		message = 'You do not have access to this task.';
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), { ok: false, reason: 'forbidden' });
		assert.equal(fixture.mutations().length, 2);
	});

	test('reports an uncertain move on a 503 without retrying through provider-apis', async () => {
		fixture = await setup(call =>
			call.method === 'POST' ? new Response('Unavailable', { status: 503 }) : undefined,
		);
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: doingB.gid }),
			{ ok: false, reason: 'unknown', applied: 'maybe' },
		);
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain create on timeout without posting a second time', async () => {
		fixture = await setup(call => {
			if (call.method === 'POST') throw new DOMException('Timed out', 'TimeoutError');

			return undefined;
		});
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({
				...scope,
				action: 'create',
				workspaceId: workspace.gid,
				projectId: projectA.gid,
				name: 'New task',
			}),
			{ ok: false, reason: 'unknown', applied: 'maybe' },
		);
		assert.equal(fixture.mutations().length, 1);
	});

	test('keeps applied yes without a receipt when the read-back fails after a confirmed write', async () => {
		let written = false;
		fixture = await setup(call => {
			if (call.method === 'PUT') {
				written = true;
			} else if (written && call.path === `/tasks/${taskGid}`) {
				return new Response('Unavailable', { status: 503 });
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' }), {
			ok: false,
			reason: 'unknown',
			applied: 'yes',
			taskId: taskGid,
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('keeps applied yes with the task when the session lapses after a confirmed delete', async () => {
		fixture = await setup(async call => {
			if (call.method === 'DELETE') {
				await fixture?.expireSession();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), {
			ok: false,
			reason: 'no-connection',
			applied: 'yes',
			taskId: taskGid,
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain mutation when a successful response cannot be decoded', async () => {
		fixture = await setup(call =>
			call.method === 'PUT'
				? new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } })
				: undefined,
		);
		assert.deepEqual(await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' }), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain write when a success status carries an HTML page', async () => {
		fixture = await setup(call =>
			call.method === 'PUT'
				? new Response('<html>Maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } })
				: undefined,
		);
		assert.deepEqual(await fixture.manager.writeAsanaTask({ ...pinB, action: 'complete' }), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain delete when a success status carries no Asana envelope', async () => {
		fixture = await setup(call =>
			call.method === 'DELETE'
				? new Response('OK', { status: 200, headers: { 'content-type': 'text/plain' } })
				: undefined,
		);
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain delete when the success envelope carries no Asana object', async () => {
		fixture = await setup(call => (call.method === 'DELETE' ? Response.json({ data: null }) : undefined));
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('compares the final read with the membership set as confirmed, not as later mutated by the caller', async () => {
		const confirmed = [projectB.gid, '1200000000000030'];
		fixture = await setup(call => {
			if (call.method === 'GET' && call.path === `/tasks/${taskGid}`) {
				confirmed.length = 1;
				confirmed.length = 2;
			}

			return undefined;
		});
		assert.deepEqual(
			await fixture.manager.deleteAsanaTask({ ...deletion, membershipProjectIds: confirmed }),
			refused('conflict'),
		);
		const reused = [projectB.gid, '1200000000000030'];
		const pending = fixture.manager.deleteAsanaTask({ ...deletion, membershipProjectIds: reused });
		reused[1] = projectA.gid;
		assert.deepEqual(await pending, refused('conflict'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('pins inherited projects of a subtask for delete and never treats them as the pinned membership', async () => {
		fixture = await setup();
		const task = fixture.tasks.get(taskGid)!;
		task.memberships = [task.memberships[0]];
		task.inherited = [
			{ gid: projectA.gid, name: projectA.name },
			{ gid: projectB.gid, name: projectB.name },
		];
		const pinA = { ...pinB, projectId: projectA.gid, sectionId: todoA.gid };
		const resolved = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinA, task: taskGid });
		assert.ok(resolved.ok);
		assert.deepEqual(resolved.task.inheritedProjects, [{ id: projectB.gid, name: projectB.name }]);

		const inheritedOnly = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinB, task: taskGid });
		assert.ok(inheritedOnly.ok);
		assert.equal(inheritedOnly.membership, undefined);
		assert.deepEqual(inheritedOnly.capabilities.move, { status: 'unavailable', reason: 'not-in-project' });
		assert.deepEqual(inheritedOnly.capabilities.delete, { status: 'unavailable', reason: 'not-in-project' });
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, sectionId: null, action: 'complete' }),
			refused('not-in-project'),
		);

		const subtaskDeletion = { ...deletion, ...pinA, modifiedAt: resolved.task.modifiedAt };
		assert.deepEqual(
			await fixture.manager.deleteAsanaTask({ ...subtaskDeletion, membershipProjectIds: [projectA.gid] }),
			refused('conflict'),
		);
		assert.deepEqual(fixture.mutations(), []);
		const result = await fixture.manager.deleteAsanaTask({
			...subtaskDeletion,
			membershipProjectIds: [projectA.gid, projectB.gid],
		});
		assert.ok(result.ok);
		assert.equal(fixture.mutations().length, 1);
	});

	test('refuses delete when the final read omits effective memberships', async () => {
		fixture = await setup(call =>
			call.method === 'GET' && call.path === `/tasks/${taskGid}`
				? Response.json({ data: fixture!.tasks.get(taskGid) })
				: undefined,
		);
		const resolved = await fixture.manager.resolveAsanaTaskWriteTarget({ ...pinB, task: taskGid });
		assert.ok(resolved.ok);
		assert.ok(!('inheritedProjects' in resolved.task));
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('unknown'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses delete when the final read has a membership without a readable project', async () => {
		fixture = await setup();
		const task = fixture.tasks.get(taskGid)!;
		Object.assign(task.memberships[0], { project: null });
		assert.deepEqual(
			await fixture.manager.deleteAsanaTask({ ...deletion, membershipProjectIds: [projectB.gid] }),
			refused('unknown'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('reports an uncertain delete when an empty success response arrives as the session lapses', async () => {
		fixture = await setup(async call => {
			if (call.method !== 'DELETE') return undefined;

			await fixture?.expireSession();
			return new Response(null, { status: 200 });
		});
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain create when a success status carries an empty body', async () => {
		fixture = await setup(call => (call.method === 'POST' ? new Response(null, { status: 201 }) : undefined));
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({
				...scope,
				action: 'create',
				workspaceId: workspace.gid,
				projectId: projectA.gid,
				name: 'New task',
			}),
			{ ok: false, reason: 'unknown', applied: 'maybe' },
		);
		assert.equal(fixture.mutations().length, 1);
	});

	test('keeps the created task GID when the session lapses while the create is in flight', async () => {
		fixture = await setup(async call => {
			if (call.method === 'POST') {
				await fixture?.expireSession();
			}

			return undefined;
		});
		const result = await fixture.manager.writeAsanaTask({
			...scope,
			action: 'create',
			workspaceId: workspace.gid,
			projectId: projectA.gid,
			name: 'New task',
		});
		assert.deepEqual(result, { ok: false, reason: 'no-connection', applied: 'yes', taskId: createdGid });
		assert.equal(fixture.mutations().length, 1);
		assert.deepEqual(
			fixture.calls.filter(call => call.path === `/tasks/${createdGid}`),
			[],
		);
	});

	test('reports a conflict with applied yes when the create read-back does not show the requested name', async () => {
		fixture = await setup(call => {
			if (call.method === 'GET' && call.path === `/tasks/${createdGid}`) {
				fixture!.tasks.get(createdGid)!.name = 'Renamed elsewhere';
			}

			return undefined;
		});
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({
				...scope,
				action: 'create',
				workspaceId: workspace.gid,
				projectId: projectA.gid,
				name: 'New task',
			}),
			{ ok: false, reason: 'conflict', applied: 'yes', taskId: createdGid },
		);
	});

	test('reports a conflict with applied yes when the edit read-back does not show the requested values', async () => {
		fixture = await setup(call => (call.method === 'PUT' ? Response.json({ data: { gid: taskGid } }) : undefined));
		assert.deepEqual(await fixture.manager.writeAsanaTask({ ...pinB, action: 'edit', name: 'Renamed' }), {
			ok: false,
			reason: 'conflict',
			applied: 'yes',
			taskId: taskGid,
		});
	});

	test('reads the task after the project so a concurrent section change is refused before dispatch', async () => {
		fixture = await setup(call => {
			if (call.path === `/projects/${projectB.gid}/sections`) {
				fixture!.tasks.get(taskGid)!.memberships[1].section = doingB;
			}

			return undefined;
		});
		assert.deepEqual(
			await fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: doingB.gid }),
			refused('conflict'),
		);
		assert.deepEqual(fixture.mutations(), []);
		const reads = fixture.calls.map(call => call.path);
		assert.ok(reads.lastIndexOf(`/tasks/${taskGid}`) > reads.lastIndexOf(`/projects/${projectB.gid}/sections`));
	});

	test('reports a conflict with applied yes when the read-back shows the pinned membership gone', async () => {
		fixture = await setup(call => {
			if (call.method === 'PUT') {
				fixture!.tasks.get(taskGid)!.memberships.pop();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.writeAsanaTask({ ...pinB, action: 'edit', name: 'Renamed' }), {
			ok: false,
			reason: 'conflict',
			applied: 'yes',
			taskId: taskGid,
		});
	});

	test('refuses a second write on the same task while a move is in flight', async () => {
		const entered = defer<void>();
		const release = defer<void>();
		fixture = await setup(async call => {
			if (call.method === 'POST') {
				entered.fulfill();
				await release.promise;
			}

			return undefined;
		});
		const moving = fixture.manager.writeAsanaTask({ ...pinB, action: 'move', destinationSectionId: doingB.gid });
		await entered.promise;
		try {
			assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('conflict'));
		} finally {
			release.fulfill();
		}

		assert.ok((await moving).ok);
		assert.equal(fixture.mutations().length, 1);
	});

	test('refuses when the stored credential expires while reading the task', async () => {
		fixture = await setup(async call => {
			if (call.path === `/tasks/${taskGid}`) {
				await fixture?.expireSession();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteAsanaTask(deletion), refused('no-connection'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('keeps the writer out of the extension integration manager', async () => {
		const manager = createExtensionIntegrationManager(createFakeRuntime());
		try {
			assert.deepEqual(await manager.deleteAsanaTask(deletion), refused('unsupported'));
		} finally {
			manager.dispose();
		}
	});
});
