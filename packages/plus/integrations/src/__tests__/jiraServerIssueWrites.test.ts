import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { IssuesSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueTrackerDeleteOptions, IssueTrackerWriteConnection, IssueTrackerWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const siteA = { id: 'jira.example:8443', url: 'https://jira.example:8443/team/jira' };
const siteB = { id: siteA.id, url: 'https://jira.example:8443/other/jira' };
const connection = {
	providerId: IssuesSelfManagedHostIntegrationId.JiraServer,
	connectionId: 'selected',
	resourceId: siteA.id,
	siteUrl: siteA.url,
} satisfies IssueTrackerWriteConnection;
const project = { id: '890', key: 'ABC' };
const issueType = { id: '10002', name: 'Bug' };
const status = { id: '9', name: 'Triage', statusCategory: { key: 'new' } };
const fixed = { id: '17', name: 'Fixed', statusCategory: { key: 'done' } };
const issue = {
	id: '123',
	key: 'ABC-42',
	fields: { project: project, issuetype: issueType, summary: 'Original', status: status, subtasks: [] },
};
const address = { ...connection, issue: issue.key, expectedIssueId: issue.id, expectedProjectId: project.id };
const create = {
	...connection,
	action: 'create',
	project: project.key,
	issueTypeId: issueType.id,
	summary: 'Created',
	description: 'h2. Jira wiki',
	fields: { customfield_10010: { id: '1' } },
} satisfies IssueTrackerWriteOptions;
const edit = { ...address, action: 'edit', summary: 'Edited' } satisfies IssueTrackerWriteOptions;
const transition = {
	...address,
	action: 'transition',
	transitionId: '12',
	fields: { resolution: { id: '8' } },
} satisfies IssueTrackerWriteOptions;
const deletion = { ...address, expectedAccountId: 'actual-account' } satisfies IssueTrackerDeleteOptions;
const field = { name: 'Text', required: true, operations: ['set'], schema: { type: 'string' } };
const editFields = { summary: field, description: { ...field, required: false } };
const createFields = [
	...Object.entries(editFields).map(([id, data]) => ({ ...data, fieldId: id })),
	{ ...field, fieldId: 'customfield_10010', allowedValues: [{ id: '1' }], hasDefaultValue: true },
];
const transitions = [
	{
		id: '12',
		name: 'Fix issue',
		to: fixed,

		fields: { resolution: field, summary: { ...field, required: false } },
	},
	{ id: '55', name: 'Reopen', to: status, hasScreen: false, isAvailable: false },
];
type Call = { method: string; url: URL; path: string; body: unknown; token: string | null; resourceId?: string };

async function setup(respond?: (call: Call) => object | undefined | Promise<object | undefined>, baseUrl = siteA.url) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const id of ['primary', 'selected']) {
		await configured.storeSession(connection.providerId, {
			id: id,
			accessToken: `token-${id}`,
			account: { id: 'backend-id', label: 'backend-label' },
			scopes: [],
			cloud: true,
			type: 'pat',
			domain: siteA.id,
			baseUrl: id === 'selected' ? baseUrl : siteB.url,
		});
	}

	configured.dispose();

	const calls: Call[] = [];
	const errors: string[] = [];
	let liveIssue = issue;
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		const resourceId = siteA.id;
		const path = url.pathname.replace(/^\/(team|other)\/jira\/rest\/api\/2/, '');
		assert.equal(url.origin, new URL(siteA.url).origin);
		assert.match(url.pathname, /^\/(team|other)\/jira\/rest\/api\/2\//);
		assert.equal(init?.redirect, 'error');
		const call: Call = {
			method: init?.method ?? 'GET',
			url: url,
			path: path,
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
			token: new Headers(init?.headers).get('authorization'),
			resourceId: resourceId,
		};
		calls.push(call);
		assert.equal(call.token, url.pathname.startsWith('/team/') ? 'Bearer token-selected' : 'Bearer token-primary');
		const response = await respond?.(call);
		if (response != null) return response instanceof Response ? response : Response.json(response);

		switch (`${call.method} ${path}`) {
			case 'GET /myself':
				return Response.json({ key: 'actual-account', name: 'username' });
			case 'GET /project/ABC':
			case 'GET /project/890':
				return Response.json(project);
			case 'GET /issue/createmeta/890/issuetypes':
				return Response.json({ last: true, start: 0, total: 1, values: [issueType] });
			case 'GET /issue/createmeta/890/issuetypes/10002':
				return Response.json({ last: true, start: 0, total: createFields.length, values: createFields });
			case 'GET /issue/ABC-42':
			case 'GET /issue/abc-42':
			case 'GET /issue/123':
				return Response.json(
					url.pathname.startsWith('/other/')
						? { ...liveIssue, fields: { ...liveIssue.fields, summary: 'On site B' } }
						: liveIssue,
				);
			case 'GET /mypermissions':
				if (url.searchParams.has('projectId')) {
					assert.equal(url.searchParams.get('projectId'), project.id);
					assert.equal(url.searchParams.get('permissions'), null);
					return Response.json({ permissions: { CREATE_ISSUES: { havePermission: true } } });
				}

				assert.equal(url.searchParams.get('issueId'), issue.id);
				assert.equal(url.searchParams.get('permissions'), null);
				return Response.json({
					permissions: Object.fromEntries(
						['EDIT_ISSUES', 'TRANSITION_ISSUES', 'DELETE_ISSUES'].map(key => [
							key === 'EDIT_ISSUES' ? 'EDIT_ISSUE' : key,
							{ havePermission: true, key: key },
						]),
					),
				});
			case 'GET /issue/123/editmeta':
				return Response.json({ fields: editFields });
			case 'GET /issue/123/transitions':
				assert.equal(url.searchParams.get('expand'), 'transitions.fields');
				return Response.json({ transitions: transitions });
			case 'POST /issue':
				liveIssue = { ...issue, fields: { ...issue.fields, summary: 'Created' } };
				return Response.json({ id: issue.id, key: issue.key }, { status: 201 });
			case 'PUT /issue/123':
				liveIssue = { ...issue, fields: { ...issue.fields, summary: 'Edited' } };
				return new Response(null, { status: 204 });
			case 'POST /issue/123/transitions':
				liveIssue = { ...issue, fields: { ...issue.fields, status: fixed } };
				return new Response(null, { status: 204 });
			case 'DELETE /issue/123':
				return new Response(null, { status: 204 });
			default:
				assert.fail(`Unexpected request: ${call.method} ${url.toString()}`);
		}
	};
	const manager = createIntegrationManager({
		...runtime,
		hooks: { ...runtime.hooks, ui: { onError: error => errors.push(error) } },
	});
	return {
		manager: manager,
		runtime: runtime,
		calls: calls,
		errors: errors,
		mutations: () => calls.filter(call => call.method !== 'GET'),
	};
}

suite('IntegrationManager Jira Data Center issue writes', () => {
	for (const change of ['disconnect', 'rotate', 'rotate and restore'] as const) {
		test(`refuses to dispatch a delete after credential ${change} during preflight`, async () => {
			const preflight = defer<void>();
			const resume = defer<void>();
			const { manager, runtime, mutations } = await setup(async ({ path }) => {
				if (path === '/mypermissions') {
					preflight.fulfill();
					await resume.promise;
				}
				return undefined;
			});
			const pending = manager.deleteIssueTrackerIssue(deletion);
			const configured = new ConfiguredIntegrationService(runtime);
			try {
				await preflight.promise;
				const { providerId, connectionId } = deletion;
				if (change === 'disconnect') {
					await configured.deleteConnection(providerId, connectionId, true);
				} else {
					const session = await configured.peekStoredSession(providerId, connectionId, true, siteA.id);
					assert.ok(session);
					await configured.storeSession(providerId, { ...session, accessToken: 'rotated-token' });
					if (change === 'rotate and restore') {
						await configured.storeSession(providerId, session);
					}
				}
				resume.fulfill();
				assert.deepEqual(await pending, { ok: false, reason: 'no-connection', mutationDispatched: false });
				assert.equal(mutations().length, 0);
			} finally {
				resume.fulfill();
				await pending;
				configured.dispose();
				manager.dispose();
			}
		});
	}

	test('discovers project and type metadata and writes native descriptions, edits, transitions and deletes', async () => {
		const { manager, mutations } = await setup();
		try {
			const types = await manager.getIssueTrackerCreateOptions({ ...connection, project: project.key });
			assert.ok(types.ok && 'issueTypes' in types);
			assert.deepEqual(types.issueTypes, [issueType]);
			const fields = await manager.getIssueTrackerCreateOptions(create);
			assert.ok(fields.ok && 'fields' in fields);
			assert.equal(fields.fields.length, createFields.length);
			const options = await manager.getIssueTrackerIssueWriteOptions(address);
			assert.ok(options.ok);
			assert.deepEqual(options.deleteCapability, { allowed: true });
			for (const input of [create, edit, transition]) {
				const result = await manager.writeIssueTrackerIssue(input);
				assert.ok(result.ok, JSON.stringify(result));
				assert.equal(result.accountId, 'actual-account');
				assert.equal(result.issue.siteUrl, siteA.url);
				assert.equal(result.issue.url, `${siteA.url}/browse/ABC-42`);
			}
			assert.deepEqual(
				(mutations()[0].body as { fields: { description: string } }).fields.description,
				create.description,
			);
			assert.ok((await manager.resolveIssueTrackerIssueWriteTarget({ ...address, intent: 'delete' })).ok);
			assert.ok((await manager.deleteIssueTrackerIssue(deletion)).ok);
			assert.equal(mutations().length, 4);
		} finally {
			manager.dispose();
		}
	});

	test('rejects another installation, malformed URLs, account and canonical issue mismatches without writes', async () => {
		const { manager, mutations } = await setup();
		try {
			for (const siteUrl of [
				siteB.url,
				'http://jira.example:8443/team/jira',
				'https://jira.example/team/jira',
				`${siteA.url}/..`,
				`${siteA.url}?x=1`,
				`${siteA.url}/%2e%2e`,
			]) {
				assert.equal((await manager.writeIssueTrackerIssue({ ...edit, siteUrl: siteUrl })).ok, false);
			}
			assert.equal((await manager.writeIssueTrackerIssue({ ...edit, connectionId: 'primary' })).ok, false);
			assert.equal((await manager.writeIssueTrackerIssue({ ...edit, expectedAccountId: 'username' })).ok, false);
			assert.equal((await manager.writeIssueTrackerIssue({ ...edit, expectedIssueId: '999' })).ok, false);
			assert.equal(mutations().length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('honors permission denial and stale transitions', async () => {
		const { manager, mutations } = await setup(({ path }) =>
			path === '/mypermissions' ? { permissions: {} } : undefined,
		);
		try {
			assert.deepEqual(await manager.deleteIssueTrackerIssue(deletion), {
				ok: false,
				reason: 'forbidden',
				mutationDispatched: false,
			});
			assert.deepEqual(await manager.writeIssueTrackerIssue(edit), {
				ok: false,
				reason: 'forbidden',
				mutationDispatched: false,
			});
			assert.equal(mutations().length, 0);
		} finally {
			manager.dispose();
		}
		const next = await setup();
		try {
			assert.deepEqual(await next.manager.writeIssueTrackerIssue({ ...transition, transitionId: '999' }), {
				ok: false,
				reason: 'transition-unavailable',
				mutationDispatched: false,
			});
			assert.equal(next.mutations().length, 0);
		} finally {
			next.manager.dispose();
		}
	});

	test('retains provider field errors and uncertain dispatch results', async () => {
		for (const status of [400, 503]) {
			const { manager, mutations } = await setup(({ method }) =>
				method === 'POST'
					? Response.json({ errors: { customfield_10010: 'Required' } }, { status: status })
					: undefined,
			);
			try {
				const result = await manager.writeIssueTrackerIssue(create);
				assert.equal(result.ok, false);
				if (result.ok) {
					assert.fail();
				}
				assert.equal(result.reason, status === 400 ? 'invalid-input' : 'unknown');
				if (status === 400) {
					assert.deepEqual(result.fieldErrors, { customfield_10010: 'Required' });
				}
				if (status === 503) {
					assert.equal(result.applied, 'maybe');
				}
				assert.equal(mutations().length, 1);
			} finally {
				manager.dispose();
			}
		}
	});
	test('routes identical issue keys and IDs to separate installations on the same host', async () => {
		const { manager, mutations } = await setup();
		try {
			assert.ok((await manager.writeIssueTrackerIssue(edit)).ok);
			const result = await manager.writeIssueTrackerIssue({
				...edit,
				connectionId: 'primary',
				siteUrl: siteB.url,
			});
			assert.ok(result.ok);
			assert.equal(result.issue.siteUrl, siteB.url);
			assert.deepEqual(
				mutations().map(call => call.url.pathname),
				['/team/jira/rest/api/2/issue/123', '/other/jira/rest/api/2/issue/123'],
			);
		} finally {
			manager.dispose();
		}
	});
	for (const modern of [false, true]) {
		test(`drains ${modern ? '10.x' : '9.x'} create metadata pages without requiring total`, async () => {
			const { manager } = await setup(({ path, url }) => {
				if (!path.endsWith('/issuetypes/10002')) return undefined;

				const offset = Number(url.searchParams.get('startAt'));
				const last = offset + 1 === createFields.length;
				return {
					...(modern ? { startAt: offset, isLast: last } : { start: offset, last: last }),
					values: createFields.slice(offset, offset + 1),
				};
			});
			try {
				const result = await manager.getIssueTrackerCreateOptions(create);
				assert.ok(result.ok && 'fields' in result);
				assert.equal(result.fields.length, createFields.length);
				assert.equal(result.truncated, false);
			} finally {
				manager.dispose();
			}
		});
	}
	test('preserves the full configured context path when the stored URL omits its scheme', async () => {
		const { manager, mutations } = await setup(undefined, 'jira.example:8443/team/jira');
		try {
			const result = await manager.writeIssueTrackerIssue(edit);
			assert.ok(result.ok);
			assert.equal(result.issue.siteUrl, siteA.url);
			assert.equal(mutations()[0].url.href, `${siteA.url}/rest/api/2/issue/123`);
		} finally {
			manager.dispose();
		}
	});
	test('refuses numeric-address mutations after a project move and requires the expected project', async () => {
		const { manager, mutations } = await setup(({ path }) =>
			path === '/issue/123'
				? { ...issue, key: 'MOVED-42', fields: { ...issue.fields, project: { id: '999', key: 'MOVED' } } }
				: undefined,
		);
		try {
			for (const options of [edit, transition]) {
				assert.deepEqual(await manager.writeIssueTrackerIssue({ ...options, issue: issue.id }), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(await manager.deleteIssueTrackerIssue({ ...deletion, issue: issue.id }), {
				ok: false,
				reason: 'conflict',
				mutationDispatched: false,
			});
			assert.deepEqual(await manager.deleteIssueTrackerIssue({ ...deletion, expectedProjectId: '' }), {
				ok: false,
				reason: 'invalid-input',
				mutationDispatched: false,
			});
			assert.equal(mutations().length, 0);
		} finally {
			manager.dispose();
		}
	});
});
