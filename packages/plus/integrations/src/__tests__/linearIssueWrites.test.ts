import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { createExtensionIntegrationManager } from '../extensionManager.js';
import type { LinearIssueDeleteOptions, LinearIssueWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const providerId = IssuesCloudHostIntegrationId.Linear;
const organization = { id: '00000000-0000-4000-8000-000000000001', urlKey: 'example', name: 'Example' };
const team = { id: '00000000-0000-4000-8000-000000000002', key: 'ENG', name: 'Engineering' };
const viewer = { id: '00000000-0000-4000-8000-000000000003' };
const started = { id: '00000000-0000-4000-8000-000000000004', name: 'Working on it', type: 'started' };
const duplicate = { id: '00000000-0000-4000-8000-000000000005', name: 'Duplicate', type: 'duplicate' };
const completed = { id: '00000000-0000-4000-8000-000000000006', name: 'Shipped', type: 'completed' };
const otherId = '00000000-0000-4000-8000-000000000007';
const issue = {
	id: '00000000-0000-4000-8000-000000000008',
	identifier: 'ENG-123',
	title: 'Original',
	url: 'https://linear.app/example/issue/ENG-123/original',
	updatedAt: '2026-12-05T14:00:00.000Z',
	archivedAt: null,
	trashed: null,
	team: team,
	state: started,
};
const scope = {
	connectionId: 'selected',
	organizationId: organization.id,
	teamId: team.id,
};
const address = { ...scope, issue: issue.identifier, expectedIssueId: issue.id };
const create = { ...scope, action: 'create', title: 'New issue', description: '**Markdown**' } as const;
const edit = { ...address, action: 'edit', title: 'Edited', description: '' } as const;
const transition = { ...address, action: 'transition', stateId: completed.id } as const;
const deletion = {
	...address,
	expectedAccountId: viewer.id,
	expectedOrganizationUrlKey: organization.urlKey,
} satisfies LinearIssueDeleteOptions;
const context = {
	ok: true,
	organization: { ...organization, url: 'https://linear.app/example' },
	accountId: viewer.id,
};
const { archivedAt: _archivedAt, trashed: _trashed, ...activeIssue } = issue;
const receipt = { ...activeIssue, state: { ...started, category: 'IN_PROGRESS' } };

type GraphQLCall = { operation: string; query: string; variables?: Record<string, unknown> };

async function setup(
	respond?: (call: GraphQLCall) => Response | undefined | Promise<Response | undefined>,
	auth: { type: 'pat' | 'oauth'; token: string; header: string } = {
		type: 'oauth',
		token: 'selected-token',
		header: 'Bearer selected-token',
	},
) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const session = {
		id: scope.connectionId,
		accessToken: auth.token,
		account: { id: 'backend-account', label: 'Selected' },
		scopes: [],
		cloud: true,
		type: auth.type,
		domain: 'linear.app',
	} as const;
	await configured.storeSession(providerId, session);
	await configured.storeSession(providerId, { ...session, id: 'primary', accessToken: 'Bearer primary-token' });
	await configured.setPrimaryConnection(providerId, 'primary');
	const manager = createIntegrationManager(runtime);
	const calls: GraphQLCall[] = [];
	runtime.http.fetch = async (input, init) => {
		assert.equal(String(input), 'https://api.linear.app/graphql');
		assert.equal(init?.method, 'POST');
		assert.equal(init?.redirect, 'error');
		assert.equal(new Headers(init?.headers).get('authorization'), auth.header);
		assert.equal(init?.credentials, 'omit');
		assert.ok(typeof init?.body === 'string');
		const body = JSON.parse(init.body) as Omit<GraphQLCall, 'operation'>;
		const operation = /^\s*(?:query|mutation) (\w+)/.exec(body.query)?.[1];
		assert.ok(operation);
		const call = { ...body, operation: operation };
		calls.push(call);
		const override = await respond?.(call);
		if (override != null) return override;

		switch (operation) {
			case 'GetLinearIssueWriteIdentity':
				return Response.json({ data: { organization: organization, viewer: viewer } });
			case 'GetLinearIssueWriteTeam':
				assert.deepEqual(body.variables, { key: team.key });
				return Response.json({ data: { teams: { nodes: [team], pageInfo: { hasNextPage: false } } } });
			case 'GetLinearIssueWriteStates':
				assert.equal(body.variables?.id, team.id);
				if (body.variables?.includeStates === false) return Response.json({ data: { team: team } });

				return Response.json({
					data: {
						team: {
							...team,
							states: { nodes: [started, duplicate, completed], pageInfo: { hasNextPage: false } },
						},
					},
				});
			case 'ResolveLinearIssueWriteTarget':
				assert.ok(body.variables?.id === issue.identifier || body.variables?.id === issue.id);
				return Response.json({ data: { issue: issue } });
			case 'CreateLinearIssue':
				return Response.json({
					data: { issueCreate: { success: true, issue: { ...issue, title: create.title } } },
				});
			case 'UpdateLinearIssue': {
				const input = body.variables?.input as { title?: string; stateId?: string };
				return Response.json({
					data: {
						issueUpdate: {
							success: true,
							issue: {
								...issue,
								title: input.title ?? issue.title,
								state: input.stateId ? completed : started,
							},
						},
					},
				});
			}
			case 'DeleteLinearIssue':
				return Response.json({
					data: { issueDelete: { success: true, entity: { archivedAt: issue.updatedAt } } },
				});
			default:
				throw new Error(`Unexpected Linear request: ${operation}`);
		}
	};

	return {
		requests: recordHttpRequests(runtime.http),
		manager: manager,
		calls: calls,
		mutations: () => calls.filter(call => call.query.trimStart().startsWith('mutation ')),
		replaceSession: () => configured.storeSession(providerId, { ...session, accessToken: 'Bearer replaced-token' }),
		restoreSession: () => configured.storeSession(providerId, session),
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('Linear issue writes', () => {
	test('requires the public Core writer factory', async () => {
		const manager = createExtensionIntegrationManager(createFakeRuntime());
		try {
			assert.deepEqual(await manager.deleteLinearIssue(deletion), {
				ok: false,
				reason: 'unsupported',
				mutationDispatched: false,
			});
		} finally {
			manager.dispose();
		}
	});

	for (const auth of [
		{ type: 'pat', token: 'personal-key', header: 'personal-key' },
		{ type: 'oauth', token: 'Bearer selected-token', header: 'Bearer selected-token' },
	] as const) {
		test(`keeps the existing authorization format for ${auth.type}`, async () => {
			const fixture = await setup(undefined, auth);
			try {
				assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget(address), {
					...context,
					issue: receipt,
				});
			} finally {
				fixture.dispose();
			}
		});
	}

	test('resolves an exact team key and returns the full team workflow for the pinned workspace', async () => {
		const fixture = await setup(call => {
			if (call.operation !== 'GetLinearIssueWriteStates') return undefined;

			const second = call.variables?.after === 'next';
			return Response.json({
				data: {
					team: {
						...team,
						states: {
							nodes: second ? [completed] : [started, duplicate],
							pageInfo: { hasNextPage: !second, endCursor: second ? null : 'next' },
						},
					},
				},
			});
		});
		try {
			const result = await fixture.manager.getLinearIssueCreateOptions({
				connectionId: scope.connectionId,
				organizationId: scope.organizationId,
				teamKey: team.key,
			});
			assert.deepEqual(result, {
				...context,
				team: team,
				states: [
					{ ...started, category: 'IN_PROGRESS' },
					{ ...completed, category: 'DONE' },
				],
			});
			assert.equal(fixture.calls.filter(call => call.operation === 'GetLinearIssueWriteStates').length, 2);
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	test('reads the canonical issue and reports permissions as unknown', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(await fixture.manager.getLinearIssueWriteOptions(address), {
				...context,
				issue: receipt,
				states: [
					{ ...started, category: 'IN_PROGRESS' },
					{ ...completed, category: 'DONE' },
				],
				permissions: { edit: 'unknown', delete: 'unknown' },
			});
			assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget({ ...address, issue: issue.id }), {
				...context,
				issue: receipt,
			});
		} finally {
			fixture.dispose();
		}
	});

	test('creates with Markdown, clears a description, moves by state UUID and trashes by issue UUID', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue({ ...create, stateId: started.id }), {
				...context,
				issue: { ...receipt, title: create.title },
			});
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
				...context,
				issue: { ...receipt, title: edit.title },
			});
			assert.deepEqual(await fixture.manager.writeLinearIssue(transition), {
				...context,
				issue: { ...receipt, state: { ...completed, category: 'DONE' } },
			});
			assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), {
				...context,
				issue: receipt,
				deletion: { trashed: true, archivedAt: issue.updatedAt },
			});
			assert.deepEqual(
				fixture.mutations().map(call => call.variables),
				[
					{
						input: {
							teamId: team.id,
							title: create.title,
							description: create.description,
							stateId: started.id,
						},
					},
					{ id: issue.id, input: { title: edit.title, description: '' } },
					{ id: issue.id, input: { stateId: completed.id } },
					{ id: issue.id },
				],
			);
			assert.deepEqual(
				fixture.requests
					.filter(request => request.intent != null)
					.map(request => [graphqlOperation(request), request.intent]),
				fixture.mutations().map(call => [call.query.trimStart(), 'mutation']),
			);
			assert.doesNotMatch(fixture.mutations().at(-1)?.query ?? '', /permanentlyDelete/);
		} finally {
			fixture.dispose();
		}
	});

	test('lets Linear choose the default without reading workflow states', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(create), {
				...context,
				issue: { ...receipt, title: create.title },
			});
			assert.deepEqual(fixture.calls.find(call => call.operation === 'GetLinearIssueWriteStates')?.variables, {
				id: team.id,
				includeStates: false,
			});
			assert.deepEqual(
				fixture.mutations().map(call => call.variables),
				[{ input: { teamId: team.id, title: create.title, description: create.description } }],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('accepts a trash acknowledgment with no returned entity', async () => {
		const fixture = await setup(call =>
			call.operation === 'DeleteLinearIssue'
				? Response.json({ data: { issueDelete: { success: true, entity: null } } })
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), {
				...context,
				issue: receipt,
				deletion: { trashed: true },
			});
		} finally {
			fixture.dispose();
		}
	});

	test('checks organization, account and connection before resolving a potentially colliding issue identifier', async () => {
		const fixture = await setup();
		try {
			for (const [request, reason] of [
				[{ ...deletion, organizationId: otherId }, 'no-connection'],
				[{ ...deletion, expectedAccountId: otherId }, 'forbidden'],
				[{ ...deletion, expectedOrganizationUrlKey: 'renamed' }, 'conflict'],
				[{ ...deletion, connectionId: 'unknown' }, 'no-connection'],
			] as const) {
				assert.deepEqual(await fixture.manager.deleteLinearIssue(request), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}
			assert.deepEqual(
				fixture.calls.map(call => call.operation),
				['GetLinearIssueWriteIdentity', 'GetLinearIssueWriteIdentity', 'GetLinearIssueWriteIdentity'],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('discovers the live issue team without requiring a team ID and matches the workspace slug and issue key case-insensitively', async () => {
		const fixture = await setup();
		try {
			const { teamId: _teamId, ...options } = address;
			const target = { ...options, expectedOrganizationUrlKey: 'EXAMPLE', issue: 'eng-123' };
			assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget(target), {
				...context,
				issue: receipt,
			});
			const optionsResult = await fixture.manager.getLinearIssueWriteOptions(target);
			assert.ok(optionsResult.ok);
			assert.deepEqual(optionsResult.issue.team, team);
			assert.deepEqual(
				await fixture.manager.resolveLinearIssueWriteTarget({
					...target,
					expectedOrganizationUrlKey: 'renamed',
				}),
				{ ok: false, reason: 'conflict', mutationDispatched: false },
			);
			assert.deepEqual(
				await fixture.manager.resolveLinearIssueWriteTarget({
					...target,
					teamId: otherId,
				}),
				{ ok: false, reason: 'conflict', mutationDispatched: false },
			);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects untyped mutations missing team ID or the required delete workspace slug before any request', async () => {
		const fixture = await setup();
		try {
			const { teamId: _editTeam, ...untypedEdit } = edit;
			const { teamId: _transitionTeam, ...untypedTransition } = transition;
			const { teamId: _deleteTeam, ...untypedDeletion } = deletion;
			const { expectedOrganizationUrlKey: _key, ...noWorkspaceKey } = deletion;
			const invalid = { ok: false, reason: 'invalid-input', mutationDispatched: false };
			assert.deepEqual(await fixture.manager.writeLinearIssue(untypedEdit as LinearIssueWriteOptions), invalid);
			assert.deepEqual(
				await fixture.manager.writeLinearIssue({
					...untypedEdit,
					connectionId: 'unknown',
				} as LinearIssueWriteOptions),
				invalid,
			);
			assert.deepEqual(
				await fixture.manager.writeLinearIssue(untypedTransition as LinearIssueWriteOptions),
				invalid,
			);
			assert.deepEqual(
				await fixture.manager.deleteLinearIssue(untypedDeletion as LinearIssueDeleteOptions),
				invalid,
			);
			assert.deepEqual(
				await fixture.manager.deleteLinearIssue(noWorkspaceKey as LinearIssueDeleteOptions),
				invalid,
			);
			assert.deepEqual(fixture.calls, []);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects an identifier redirect and accepts the same live issue when addressed by UUID', async () => {
		const renamed = { ...issue, identifier: 'NEW-321' };
		const fixture = await setup(call => {
			if (call.operation === 'ResolveLinearIssueWriteTarget') return Response.json({ data: { issue: renamed } });

			return undefined;
		});
		try {
			const conflict = { ok: false, reason: 'conflict', mutationDispatched: false };
			assert.deepEqual(await fixture.manager.getLinearIssueWriteOptions(address), conflict);
			assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget(address), conflict);
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), conflict);
			assert.deepEqual(await fixture.manager.writeLinearIssue(transition), conflict);
			assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), conflict);
			assert.deepEqual(fixture.mutations(), []);
			assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget({ ...address, issue: issue.id }), {
				...context,
				issue: { ...receipt, identifier: renamed.identifier },
			});
		} finally {
			fixture.dispose();
		}
	});

	test('returns a successful mutation receipt if the provider changes the identifier on the same UUID', async () => {
		const renamed = { ...issue, identifier: 'NEW-321', title: edit.title };
		const fixture = await setup(call =>
			call.operation === 'UpdateLinearIssue'
				? Response.json({ data: { issueUpdate: { success: true, issue: renamed } } })
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
				...context,
				issue: { ...receipt, identifier: renamed.identifier, title: edit.title },
			});
		} finally {
			fixture.dispose();
		}
	});

	for (const [name, returnedIssue] of [
		['issue UUID', { ...issue, id: otherId }],
		['team UUID', { ...issue, team: { ...team, id: otherId } }],
	] as const) {
		test(`keeps a successful mutation receipt with the wrong ${name} uncertain`, async () => {
			const fixture = await setup(call =>
				call.operation === 'UpdateLinearIssue'
					? Response.json({ data: { issueUpdate: { success: true, issue: returnedIssue } } })
					: undefined,
			);
			try {
				assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
					ok: false,
					reason: 'unknown',
					applied: 'maybe',
				});
				assert.deepEqual(
					fixture.mutations().map(call => call.variables),
					[{ id: issue.id, input: { title: edit.title, description: '' } }],
				);
			} finally {
				fixture.dispose();
			}
		});
	}

	test('rejects an initial state from another live team', async () => {
		const otherTeam = { id: otherId, key: 'DES', name: 'Design' };
		const otherState = { ...started, id: '00000000-0000-4000-8000-000000000009' };
		const fixture = await setup(call => {
			if (call.operation !== 'GetLinearIssueWriteStates' || call.variables?.id !== otherTeam.id) return undefined;

			return Response.json({
				data: { team: { ...otherTeam, states: { nodes: [otherState], pageInfo: { hasNextPage: false } } } },
			});
		});
		try {
			const otherOptions = await fixture.manager.getLinearIssueCreateOptions({ ...scope, teamId: otherTeam.id });
			assert.ok(otherOptions.ok);
			assert.deepEqual(
				await fixture.manager.writeLinearIssue({ ...create, stateId: otherOptions.states[0].id }),
				{
					ok: false,
					reason: 'transition-unavailable',
					mutationDispatched: false,
				},
			);
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses options and all existing-issue writes after an acknowledged trash operation', async () => {
		let trashed = false;
		const fixture = await setup(call => {
			if (call.operation === 'DeleteLinearIssue') {
				trashed = true;
			}
			if (call.operation === 'ResolveLinearIssueWriteTarget' && trashed) {
				assert.match(call.query, /archivedAt/);
				assert.match(call.query, /trashed/);
				return Response.json({ data: { issue: { ...issue, archivedAt: issue.updatedAt, trashed: true } } });
			}

			return undefined;
		});
		try {
			const deleted = await fixture.manager.deleteLinearIssue(deletion);
			assert.ok(deleted.ok && deleted.deletion.trashed);
			const missing = { ok: false, reason: 'not-found', mutationDispatched: false };
			assert.deepEqual(await fixture.manager.getLinearIssueWriteOptions(address), missing);
			assert.deepEqual(await fixture.manager.resolveLinearIssueWriteTarget(address), missing);
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), missing);
			assert.deepEqual(await fixture.manager.writeLinearIssue(transition), missing);
			assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), missing);
			assert.deepEqual(
				fixture.mutations().map(call => call.operation),
				['DeleteLinearIssue'],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('returns the archive timestamp and lets Linear evaluate edits on an archived issue', async () => {
		const archived = { ...issue, archivedAt: issue.updatedAt };
		const fixture = await setup(call => {
			if (call.operation === 'ResolveLinearIssueWriteTarget') {
				return Response.json({ data: { issue: archived } });
			}
			if (call.operation === 'UpdateLinearIssue') {
				return Response.json({
					data: { issueUpdate: { success: true, issue: { ...archived, title: edit.title } } },
				});
			}

			return undefined;
		});
		try {
			const options = await fixture.manager.getLinearIssueWriteOptions(address);
			assert.ok(options.ok);
			assert.deepEqual(options.issue, { ...receipt, archivedAt: issue.updatedAt });
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
				...context,
				issue: { ...receipt, title: edit.title, archivedAt: issue.updatedAt },
			});
			assert.deepEqual(
				fixture.mutations().map(call => call.operation),
				['UpdateLinearIssue'],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('preserves a successful receipt if Linear returns the issue already in the trash', async () => {
		const fixture = await setup(call =>
			call.operation === 'UpdateLinearIssue'
				? Response.json({
						data: {
							issueUpdate: {
								success: true,
								issue: { ...issue, title: edit.title, archivedAt: issue.updatedAt, trashed: true },
							},
						},
					})
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
				...context,
				issue: { ...receipt, title: edit.title, archivedAt: issue.updatedAt, trashed: true },
			});
		} finally {
			fixture.dispose();
		}
	});

	test('refuses writes when the live issue resolves to another UUID or team', async () => {
		const fixture = await setup();
		try {
			for (const request of [
				{ ...edit, teamId: otherId },
				{ ...edit, expectedIssueId: otherId },
			]) {
				assert.deepEqual(await fixture.manager.writeLinearIssue(request), {
					ok: false,
					reason: 'conflict',
					mutationDispatched: false,
				});
			}
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses empty titles, unavailable state UUIDs, duplicate states and missing deletion proof', async () => {
		const fixture = await setup();
		try {
			const requests: [LinearIssueWriteOptions, string][] = [
				[{ ...create, title: '   ' }, 'invalid-input'],
				[{ ...edit, title: '' }, 'invalid-input'],
				[{ ...create, stateId: otherId }, 'transition-unavailable'],
				[{ ...create, stateId: duplicate.id }, 'transition-unavailable'],
				[{ ...transition, stateId: duplicate.id }, 'transition-unavailable'],
				[{ ...transition, stateId: 'Shipped' }, 'invalid-input'],
			];
			for (const [request, reason] of requests) {
				assert.deepEqual(await fixture.manager.writeLinearIssue(request), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			}
			assert.deepEqual(await fixture.manager.deleteLinearIssue({ ...deletion, expectedAccountId: '' }), {
				ok: false,
				reason: 'invalid-input',
				mutationDispatched: false,
			});
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses a workflow read with a repeating pagination cursor', async () => {
		const fixture = await setup(call => {
			if (call.operation !== 'GetLinearIssueWriteStates') return undefined;

			return Response.json({
				data: {
					team: { ...team, states: { nodes: [started], pageInfo: { hasNextPage: true, endCursor: 'same' } } },
				},
			});
		});
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue({ ...create, stateId: started.id }), {
				ok: false,
				reason: 'unknown',
				mutationDispatched: false,
			});
			assert.deepEqual(
				fixture.calls
					.filter(call => call.operation === 'GetLinearIssueWriteStates')
					.map(call => call.variables?.after),
				[undefined, 'same'],
			);
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	const refusals = [
		[403, { message: 'Not authorized', extensions: { type: 'forbidden' } }, 'forbidden'],
		[
			200,
			{
				message: 'An active workflow policy prevents this action',
				extensions: { type: 'feature not accessible' },
			},
			'forbidden',
		],
		[403, { message: 'Missing required scope: write', extensions: { code: 'FORBIDDEN' } }, 'insufficient-scope'],
		[200, { message: 'Invalid title', extensions: { code: 'INPUT_ERROR' } }, 'invalid-input'],
		[429, { message: 'Rate limited', extensions: { code: 'RATELIMITED' } }, 'rate-limit'],
		[400, { message: 'Rate limited', extensions: { code: 'RATELIMITED' } }, 'rate-limit'],
	] as const;
	for (const [status, error, reason] of refusals) {
		test(`returns ${reason} for a provider refusal (HTTP ${status})`, async () => {
			const fixture = await setup(call =>
				call.operation === 'DeleteLinearIssue'
					? Response.json({ errors: [error] }, { status: status })
					: undefined,
			);
			try {
				assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), { ok: false, reason: reason });
				assert.equal(fixture.mutations().length, 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	test('keeps a mutation HTTP 503 with a recognized GraphQL refusal uncertain', async () => {
		const fixture = await setup(call =>
			call.operation === 'UpdateLinearIssue'
				? Response.json(
						{ errors: [{ message: 'Not authorized', extensions: { code: 'FORBIDDEN' } }] },
						{ status: 503 },
					)
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
				ok: false,
				reason: 'forbidden',
				applied: 'maybe',
			});
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	for (const operation of ['ResolveLinearIssueWriteTarget', 'UpdateLinearIssue']) {
		for (const [name, status, headers, reason] of [
			['a bare 401', 401, {}, 'no-connection'],
			[
				'an insufficient_scope challenge',
				403,
				{ 'WWW-Authenticate': 'Bearer error="insufficient_scope"' },
				'insufficient-scope',
			],
		] as const) {
			test(`returns ${reason} for ${name} during ${operation}`, async () => {
				const fixture = await setup(call =>
					call.operation === operation ? Response.json({}, { status: status, headers: headers }) : undefined,
				);
				try {
					const dispatched = operation === 'UpdateLinearIssue';
					assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
						ok: false,
						reason: reason,
						...(!dispatched && { mutationDispatched: false }),
					});
					assert.equal(fixture.mutations().length, dispatched ? 1 : 0);
				} finally {
					fixture.dispose();
				}
			});
		}
	}

	test('reports an issue lookup miss before dispatch', async () => {
		const fixture = await setup(call =>
			call.operation === 'ResolveLinearIssueWriteTarget'
				? Response.json({
						errors: [{ message: 'Entity not found: Issue', extensions: { code: 'INPUT_ERROR' } }],
					})
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			assert.deepEqual(fixture.mutations(), []);
		} finally {
			fixture.dispose();
		}
	});

	test('treats a negative mutation acknowledgment as a refusal', async () => {
		const fixture = await setup(call =>
			call.operation === 'UpdateLinearIssue'
				? Response.json({ data: { issueUpdate: { success: false } } })
				: undefined,
		);
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(edit), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('does not retry a transport failure after mutation dispatch', async () => {
		const fixture = await setup(call => {
			if (call.operation === 'CreateLinearIssue') throw new TypeError('Network disconnected');
			return undefined;
		});
		try {
			assert.deepEqual(await fixture.manager.writeLinearIssue(create), {
				ok: false,
				reason: 'unknown',
				applied: 'maybe',
			});
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	for (const [status, contentType] of [
		[200, 'application/json'],
		[403, 'text/plain'],
		[403, 'application/graphql-response+json'],
	] as const) {
		test(`keeps a partial mutation response uncertain with HTTP ${status} and ${contentType}`, async () => {
			const fixture = await setup(call => {
				if (call.operation !== 'UpdateLinearIssue') return undefined;

				const payload = {
					data: { issueUpdate: { success: true, issue: null } },
					errors: [
						{
							message: 'Not authorized',
							path: ['issueUpdate', 'issue'],
							extensions: { type: 'forbidden' },
						},
					],
				};
				return new Response(JSON.stringify(payload), {
					status: status,
					headers: { 'Content-Type': contentType },
				});
			});
			try {
				assert.deepEqual(await fixture.manager.writeLinearIssue(edit), {
					ok: false,
					reason: 'forbidden',
					applied: 'maybe',
				});
				assert.equal(fixture.mutations().length, 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	for (const operation of ['ResolveLinearIssueWriteTarget', 'DeleteLinearIssue']) {
		test(`honors session retirement during ${operation}`, async () => {
			const fixture = await setup(async call => {
				if (call.operation === operation) {
					await fixture.replaceSession();
					if (operation === 'ResolveLinearIssueWriteTarget') {
						await fixture.restoreSession();
					}
				}

				return undefined;
			});
			try {
				const dispatched = operation === 'DeleteLinearIssue';
				assert.deepEqual(await fixture.manager.deleteLinearIssue(deletion), {
					ok: false,
					reason: 'no-connection',
					...(dispatched ? { applied: 'maybe' } : { mutationDispatched: false }),
				});
				assert.equal(fixture.mutations().length, dispatched ? 1 : 0);
			} finally {
				fixture.dispose();
			}
		});
	}
});
