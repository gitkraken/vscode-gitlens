import * as assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { suite, test } from 'mocha';
import { RequestRateLimitError } from '@gitlens/git/errors.js';
import { microhash } from '@gitlens/utils/hash.js';
import { Logger } from '@gitlens/utils/logger.js';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', owner: 'org', repo: 'repo' };
const existing = { ...selected, number: 42, expectedNodeId: 'I_42' };
const enterprise = {
	...selected,
	providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	connectionId: 'enterprise-selected',
	domain: 'ghe.example.com:8443',
};
const enterpriseExisting = { ...enterprise, number: 42, expectedNodeId: 'I_42' };
const issue = {
	__typename: 'Issue',
	id: 'I_42',
	number: 42,
	url: 'https://github.com/Org/Repo/issues/42',
	title: 'Example',
	body: 'Body',
	state: 'OPEN',
	repository: { id: 'R_12', owner: { login: 'Org' }, name: 'Repo' },
	viewerCanDelete: true,
};
const repository = { id: 'R_12', hasIssuesEnabled: true, isArchived: false };
const writeTarget = { repository: repository, node: issue };
const snapshot = {
	owner: 'Org',
	repo: 'Repo',
	number: 42,
	nodeId: 'I_42',
	url: issue.url,
	title: issue.title,
	body: issue.body,
	state: 'open',
};

async function setup(
	respond: (query: string, authorization: string | null) => object | Response | Promise<object | Response>,
	primaryToken = 'token-primary',
	withEnterprise = false,
	enterpriseUrl = `http://${enterprise.domain}`,
	withMutationTransport = true,
) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const id of ['primary', 'selected']) {
		await configured.storeSession(GitCloudHostIntegrationId.GitHub, {
			id: id,
			accessToken: id === 'primary' ? primaryToken : 'token-selected',
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	}

	if (withEnterprise) {
		for (const [id, domain] of [
			['enterprise-primary', enterpriseUrl],
			[enterprise.connectionId, enterpriseUrl],
			['other-installation', 'https://ghe-other.example.com'],
		]) {
			await configured.storeSession(enterprise.providerId, {
				id: id,
				accessToken: `token-${id}`,
				account: { id: id, label: id },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: domain,
			});
		}
	}

	configured.dispose();
	const calls: {
		url: string;
		authorization: string | null;
		nextGlobalId: string | null;
		redirect: RequestInit['redirect'];
		query: string;
		variables: unknown;
	}[] = [];
	const errors: string[] = [];
	runtime.http.fetch = async (url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as { query: string; variables: unknown };
		const headers = new Headers(init.headers);
		const authorization = headers.get('authorization');
		calls.push({
			url: String(url),
			authorization: authorization,
			nextGlobalId: headers.get('x-github-next-global-id'),
			redirect: init.redirect,
			query: query.trimStart(),
			variables: variables,
		});
		const response = await respond(query.trimStart(), authorization);
		return response instanceof Response ? response : Response.json(response);
	};
	const requests = recordHttpRequests(runtime.http, withMutationTransport);
	const manager = createIntegrationManager({
		...runtime,
		hooks: { ...runtime.hooks, ui: { onError: message => errors.push(message) } },
	});
	return { manager: manager, calls: calls, errors: errors, runtime: runtime, requests: requests };
}

suite('IntegrationManager GitHub issue writes', () => {
	const cases: {
		options: IssueWriteOptions;
		mutation: string;
		variables: object;
		state: string;
	}[] = [
		{
			options: { ...selected, action: 'create', title: 'Example', body: 'Body' },
			mutation: 'createIssue',
			variables: { repositoryId: 'R_12', title: 'Example', body: 'Body' },
			state: 'OPEN',
		},
		{
			options: { ...existing, action: 'edit', title: 'Edited', body: '' },
			mutation: 'updateIssue',
			variables: { id: 'I_42', title: 'Edited', body: '' },
			state: 'OPEN',
		},
		{
			options: { ...existing, action: 'set-state', state: 'closed', reason: 'completed' },
			mutation: 'closeIssue',
			variables: { issueId: 'I_42', stateReason: 'COMPLETED' },
			state: 'CLOSED',
		},
		{
			options: { ...existing, action: 'set-state', state: 'closed', reason: 'not_planned' },
			mutation: 'closeIssue',
			variables: { issueId: 'I_42', stateReason: 'NOT_PLANNED' },
			state: 'CLOSED',
		},
		{
			options: { ...existing, action: 'set-state', state: 'open' },
			mutation: 'reopenIssue',
			variables: { issueId: 'I_42' },
			state: 'OPEN',
		},
	];
	for (const { options, mutation, variables, state } of cases) {
		test(`routes ${mutation} (${JSON.stringify(variables)}) through the selected GitHub account and resource`, async () => {
			const updatedIssue = {
				...issue,
				state: state,
				...(options.action === 'edit' ? { title: options.title, body: options.body } : {}),
			};
			const { manager, calls, requests } = await setup(query => ({
				data: query.startsWith('query') ? writeTarget : { change: { issue: updatedIssue } },
			}));
			try {
				assert.deepEqual(await manager.writeIssue(options), {
					ok: true,
					issue: {
						...snapshot,
						title: updatedIssue.title,
						body: updatedIssue.body,
						state: state === 'OPEN' ? 'open' : 'closed',
					},
				});
				assert.equal(calls.length, 2);
				assert.deepEqual(
					requests.map(call => call.intent),
					[undefined, 'mutation'],
				);
				assert.ok(calls.every(call => call.url === 'https://api.github.com/graphql'));
				assert.ok(calls.every(call => call.authorization === 'token token-selected'));
				assert.ok(calls.every(call => call.nextGlobalId === '1'));
				assert.match(calls[0].query, /followRenames: false/);
				assert.deepEqual(
					calls[0].variables,
					options.action === 'create'
						? { owner: 'org', repo: 'repo' }
						: { owner: 'org', repo: 'repo', expectedNodeId: 'I_42' },
				);
				if (options.action !== 'create') {
					assert.match(calls[0].query, /node\(id: \$expectedNodeId\)/);
				}

				assert.ok(calls[1].query.includes(`change: ${mutation}(input: $input)`));
				assert.deepEqual(calls[1].variables, { input: variables });
				assert.deepEqual(
					calls.map(call => call.redirect),
					[undefined, 'error'],
				);
			} finally {
				manager.dispose();
			}
		});
	}

	test('permanently deletes an issue only through the separate operation and returns its last identity', async () => {
		const { manager, calls, requests } = await setup(query => ({
			data: query.startsWith('query') ? writeTarget : { deleteIssue: { repository: { id: 'R_12' } } },
		}));
		try {
			const target = existing;
			assert.deepEqual(
				await manager.writeIssue({ ...target, action: 'delete' } as unknown as IssueWriteOptions),
				{
					ok: false,
					reason: 'invalid-input',
				},
			);
			assert.deepEqual(await manager.deleteIssue(target), { ok: true, issue: snapshot });
			assert.equal(calls.length, 2);
			assert.deepEqual(
				requests.map(call => call.intent),
				[undefined, 'mutation'],
			);
			assert.deepEqual(calls[0].variables, {
				owner: 'org',
				repo: 'repo',
				expectedNodeId: 'I_42',
			});
			assert.match(calls[1].query, /deleteIssue\(input: \{ issueId: \$issueId \}\)/);
			assert.deepEqual(calls[1].variables, { issueId: 'I_42' });
		} finally {
			manager.dispose();
		}
	});

	test('uses the GitHub-resolved ID when the displayed issue used the legacy format', async () => {
		const expectedNodeId = 'MDU6SXNzdWU0Mg==';
		const { manager, calls } = await setup(query => ({
			data: query.startsWith('query') ? writeTarget : { change: { issue: issue } },
		}));
		try {
			assert.deepEqual(
				await manager.writeIssue({
					...existing,
					action: 'edit',
					title: 'Example',
					expectedNodeId: expectedNodeId,
				}),
				{ ok: true, issue: snapshot },
			);
			assert.deepEqual(calls[0].variables, {
				owner: 'org',
				repo: 'repo',
				expectedNodeId: expectedNodeId,
			});
			assert.deepEqual(calls[1].variables, { input: { id: issue.id, title: 'Example' } });
		} finally {
			manager.dispose();
		}
	});

	test('keeps the confirmed deletion when GitHub reports it in a different repository', async () => {
		const { manager, calls } = await setup(query => ({
			data: query.startsWith('query') ? writeTarget : { deleteIssue: { repository: { id: 'R_transferred' } } },
		}));
		try {
			assert.deepEqual(await manager.deleteIssue(existing), {
				ok: true,
				issue: snapshot,
				deletedFromDifferentRepository: true,
			});
			assert.equal(calls.length, 2);
			assert.deepEqual(calls[1].variables, { issueId: issue.id });
		} finally {
			manager.dispose();
		}
	});

	test('keeps an unconfirmed deletion unknown', async () => {
		const { manager, calls } = await setup(query => ({
			data: query.startsWith('query') ? writeTarget : { deleteIssue: { repository: null } },
		}));
		try {
			assert.deepEqual(await manager.deleteIssue(existing), { ok: false, reason: 'unknown' });
			assert.equal(calls.length, 2);
		} finally {
			manager.dispose();
		}
	});

	test('resolves an existing issue to a canonical write target without issuing a mutation', async () => {
		const { manager, calls } = await setup(() => ({ data: writeTarget }));
		try {
			const expectedNodeId = 'MDU6SXNzdWU0Mg==';
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...existing, expectedNodeId: expectedNodeId }), {
				ok: true,
				nodeId: issue.id,
				issue: snapshot,
			});
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...existing, number: 43 }), {
				ok: false,
				reason: 'not-found',
			});
			assert.equal(calls.length, 2);
			assert.ok(calls.every(call => call.query.startsWith('query IssueWriteTarget')));
			assert.ok(calls.every(call => call.authorization === 'token token-selected' && call.nextGlobalId === '1'));
			assert.deepEqual(calls[0].variables, {
				owner: 'org',
				repo: 'repo',
				expectedNodeId: expectedNodeId,
			});
		} finally {
			manager.dispose();
		}
	});

	test('refuses a delete target the connection may not delete, before any mutation', async () => {
		const { manager, calls } = await setup(() => ({
			data: { repository: repository, node: { ...issue, viewerCanDelete: false } },
		}));
		try {
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...existing, intent: 'delete' }), {
				ok: false,
				reason: 'forbidden',
			});
			assert.deepEqual(await manager.resolveIssueWriteTarget(existing), {
				ok: true,
				nodeId: issue.id,
				issue: snapshot,
			});
			assert.equal(calls.length, 2);
			assert.ok(calls.every(call => call.query.startsWith('query IssueWriteTarget')));
			assert.match(calls[0].query, /viewerCanDelete/);
			assert.doesNotMatch(calls[1].query, /viewerCanDelete/);
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...existing, intent: 'edit' } as never), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.equal(calls.length, 2);
		} finally {
			manager.dispose();
		}
	});

	test('keeps the original create target even when a caller changes the input while it is pending', async () => {
		const managedIssue = { ...issue, repository: { ...issue.repository, owner: { login: 'Org_managed' } } };
		const { manager, calls } = await setup(query => ({
			data: query.startsWith('query') ? { repository: repository } : { change: { issue: managedIssue } },
		}));
		try {
			const options: IssueWriteOptions = {
				...selected,
				owner: 'org_managed',
				action: 'create',
				title: 'Example',
			};
			const pending = manager.writeIssue(options);
			options.repo = 'another';
			options.title = 'Changed';
			assert.deepEqual(await pending, { ok: true, issue: { ...snapshot, owner: 'Org_managed' } });
			assert.deepEqual(calls[0].variables, { owner: 'org_managed', repo: 'repo' });
			assert.deepEqual(calls[1].variables, { input: { repositoryId: 'R_12', title: 'Example' } });
		} finally {
			manager.dispose();
		}
	});

	test('rejects missing connections, unsupported providers and invalid input before a GitHub request', async () => {
		const { manager, calls } = await setup(() => assert.fail('No GitHub request expected'));
		try {
			const create = { ...selected, action: 'create', title: 'Example' } as const;
			assert.deepEqual(await manager.writeIssue({ ...create, connectionId: 'gone' }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(
				await manager.writeIssue({
					...create,
					providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
				}),
				{
					ok: false,
					reason: 'unsupported',
				},
			);
			for (const options of [
				{ ...create, connectionId: '' },
				{ ...create, title: '  ' },
				{ ...create, repo: 'repo/another' },
				{ ...existing, action: 'edit', number: 2147483648, title: 'Example' } as const,
				{ ...existing, action: 'edit' } as const,
				{ ...existing, action: 'edit', title: 'Example', expectedNodeId: '' } as const,
			]) {
				assert.deepEqual(await manager.writeIssue(options), { ok: false, reason: 'invalid-input' });
			}

			assert.equal(calls.length, 0);
		} finally {
			manager.dispose();
		}
	});

	for (const [target, reason] of [
		[{ ...writeTarget, repository: null }, 'not-found'],
		[{ ...writeTarget, node: null }, 'not-found'],
		[{ ...writeTarget, node: { ...issue, number: 43 } }, 'not-found'],
		[{ ...writeTarget, repository: { ...repository, id: 'R_replacement' } }, 'not-found'],
		[{ ...writeTarget, node: { ...issue, repository: { ...issue.repository, name: 'moved' } } }, 'not-found'],
		[{ ...writeTarget, repository: { ...repository, hasIssuesEnabled: false } }, 'unsupported'],
		[{ ...writeTarget, repository: { ...repository, isArchived: true } }, 'forbidden'],
		[{ ...writeTarget, node: { ...issue, viewerCanDelete: false } }, 'forbidden'],
	] as const) {
		test(`returns ${reason} for an unusable delete target without mutating`, async () => {
			const { manager, calls } = await setup(() => ({ data: target }));
			try {
				assert.deepEqual(await manager.deleteIssue(existing), { ok: false, reason: reason });
				assert.equal(calls.length, 1);
			} finally {
				manager.dispose();
			}
		});
	}

	test('isolates concurrent deletion lookups for connections with colliding token microhashes', async () => {
		const primaryToken = 'token-collision-5345';
		assert.equal(microhash(primaryToken, 3), microhash('token-selected', 3));
		const { manager, calls } = await setup(async (query, authorization) => {
			const allowed = authorization === 'token token-selected';
			if (query.startsWith('query')) {
				await setImmediate();
				return { data: { ...writeTarget, node: { ...issue, viewerCanDelete: allowed } } };
			}

			assert.ok(allowed);
			return { data: { deleteIssue: { repository: { id: 'R_12' } } } };
		}, primaryToken);
		try {
			assert.deepEqual(
				await Promise.all([
					manager.deleteIssue({ ...existing, connectionId: 'primary' }),
					manager.deleteIssue(existing),
				]),
				[
					{ ok: false, reason: 'forbidden' },
					{ ok: true, issue: snapshot },
				],
			);
			assert.equal(calls.filter(call => call.query.startsWith('query')).length, 2);
			assert.deepEqual(
				calls.filter(call => call.query.startsWith('mutation')).map(call => call.authorization),
				['token token-selected'],
			);
		} finally {
			manager.dispose();
		}
	});

	test('never emits raw provider messages through the issue-write debug callback', async () => {
		const { manager, errors } = await setup(query =>
			query.startsWith('query')
				? { data: { repository: repository } }
				: { data: null, errors: [{ type: 'UNPROCESSABLE', message: 'sensitive token-selected' }] },
		);
		Object.defineProperties(Logger, {
			isDebugging: { configurable: true, value: true },
			enabled: { configurable: true, value: () => false },
		});
		try {
			assert.deepEqual(await manager.writeIssue({ ...selected, action: 'create', title: 'Example' }), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.deepEqual(errors, []);
		} finally {
			Reflect.deleteProperty(Logger, 'isDebugging');
			Reflect.deleteProperty(Logger, 'enabled');
			manager.dispose();
		}
	});

	test('classifies HTTP refusals and never retries a dispatched mutation', async () => {
		for (const [status, reason] of [
			[401, 'no-connection'],
			[403, 'forbidden'],
			[404, 'not-found'],
			[422, 'invalid-input'],
			[429, 'rate-limit'],
			[502, 'unknown'],
		] as const) {
			const { manager, calls } = await setup(query =>
				query.startsWith('query')
					? { data: { repository: repository } }
					: Response.json({ message: 'sensitive token-selected' }, { status: status }),
			);
			try {
				assert.deepEqual(await manager.writeIssue({ ...selected, action: 'create', title: 'Example' }), {
					ok: false,
					reason: reason,
				});
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			} finally {
				manager.dispose();
			}
		}
	});

	for (const [type, reason] of [
		['NOT_FOUND', 'not-found'],
		['FORBIDDEN', 'forbidden'],
		['UNPROCESSABLE', 'invalid-input'],
		['RATE_LIMIT', 'rate-limit'],
	] as const) {
		test(`returns ${reason} for ${type} without disclosing the raw provider error`, async () => {
			const { manager, calls } = await setup(query =>
				query.startsWith('query')
					? { data: { repository: repository } }
					: { data: null, errors: [{ type: type, message: 'sensitive token-selected', path: ['change'] }] },
			);
			try {
				assert.deepEqual(await manager.writeIssue({ ...selected, action: 'create', title: 'Example' }), {
					ok: false,
					reason: reason,
				});
				assert.equal(calls.length, 2);
			} finally {
				manager.dispose();
			}
		});
	}
});

suite('IntegrationManager GitHub Enterprise issue writes', () => {
	const enterpriseIssue = { ...issue, url: `http://${enterprise.domain}/Org/Repo/issues/42` };
	const enterpriseTarget = { repository: repository, node: enterpriseIssue };

	test('marks only the mutation under an Enterprise context path and preserves the legacy request', async () => {
		const installation = `http://${enterprise.domain}/github`;
		const updated = { ...enterpriseIssue, url: `${installation}/Org/Repo/issues/42`, title: 'Edited' };
		const exchanges = [];
		for (const withMutationTransport of [true, false]) {
			const { manager, requests } = await setup(
				query => {
					if (query.startsWith('query WriteViewer')) return { data: { viewer: { login: 'EnterpriseUser' } } };

					return {
						data: query.startsWith('query')
							? { repository: repository, node: updated }
							: { change: { issue: updated } },
					};
				},
				undefined,
				true,
				installation,
				withMutationTransport,
			);
			try {
				const result = await manager.writeIssue({
					...enterpriseExisting,
					action: 'edit',
					title: 'Edited',
					expectedLogin: 'EnterpriseUser',
				});
				assert.deepEqual(result, { ok: true, issue: { ...snapshot, title: 'Edited', url: updated.url } });
				assert.deepEqual(
					requests.map(request => request.intent),
					[undefined, undefined, withMutationTransport ? 'mutation' : undefined],
				);
				assert.deepEqual(
					requests.map(request => graphqlOperation(request).split(/[\s(]+/)[1]),
					['WriteViewer', 'IssueWriteTarget', 'WriteIssue'],
				);
				assert.ok(requests.every(request => request.url === `${installation}/api/graphql`));
				exchanges.push(requests.map(({ url, init }) => ({ url: url, init: init })));
			} finally {
				manager.dispose();
			}
		}
		assert.deepEqual(exchanges[0], exchanges[1]);
	});

	test('uses the selected installation and account through target resolution and all five mutations', async () => {
		const { manager, calls } = await setup(
			query => {
				if (query.startsWith('query WriteViewer')) {
					return { data: { viewer: { login: 'EnterpriseUser' } } };
				}

				if (query.startsWith('query')) return { data: enterpriseTarget };
				if (query.includes('deleteIssue')) {
					return { data: { deleteIssue: { repository: { id: 'R_transferred' } } } };
				}

				return { data: { change: { issue: enterpriseIssue } } };
			},
			undefined,
			true,
		);
		try {
			const written = { ok: true, issue: { ...snapshot, url: enterpriseIssue.url } };
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...enterpriseExisting, intent: 'delete' }), {
				...written,
				nodeId: enterpriseIssue.id,
			});
			assert.match(calls[0].query, /viewerCanDelete/);
			assert.deepEqual(await manager.writeIssue({ ...enterprise, action: 'create', title: 'Created' }), written);
			assert.deepEqual(await manager.writeIssue({ ...enterpriseExisting, action: 'edit', body: '' }), written);
			assert.deepEqual(
				await manager.writeIssue({
					...enterpriseExisting,
					action: 'set-state',
					state: 'closed',
					reason: 'not_planned',
				}),
				written,
			);
			assert.deepEqual(
				await manager.writeIssue({ ...enterpriseExisting, action: 'set-state', state: 'open' }),
				written,
			);
			assert.deepEqual(await manager.deleteIssue({ ...enterpriseExisting, expectedLogin: 'enterpriseuser' }), {
				...written,
				deletedFromDifferentRepository: true,
			});
			assert.equal(calls.length, 12);
			assert.match(calls.at(-3)!.query, /^query WriteViewer/);
			assert.ok(calls.every(call => call.url === `http://${enterprise.domain}/api/graphql`));
			assert.ok(calls.every(call => call.authorization === 'token token-enterprise-selected'));
			assert.ok(calls.every(call => call.redirect === 'error' && call.nextGlobalId == null));
			assert.deepEqual(
				calls.filter(call => call.query.startsWith('mutation')).map(call => call.variables),
				[
					{ input: { repositoryId: 'R_12', title: 'Created' } },
					{ input: { id: 'I_42', body: '' } },
					{ input: { issueId: 'I_42', stateReason: 'NOT_PLANNED' } },
					{ input: { issueId: 'I_42' } },
					{ issueId: 'I_42' },
				],
			);
		} finally {
			manager.dispose();
		}
	});

	test('checks the approved login with the credential that would send the deletion', async () => {
		const { manager, calls } = await setup(
			query => {
				assert.match(query, /^query WriteViewer/);
				return { data: { viewer: { login: 'different-user' } } };
			},
			undefined,
			true,
		);
		try {
			assert.deepEqual(await manager.deleteIssue({ ...enterpriseExisting, expectedLogin: 'approved-user' }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(calls.length, 1);
			assert.equal(calls[0].authorization, 'token token-enterprise-selected');
			assert.equal(calls[0].url, `http://${enterprise.domain}/api/graphql`);
		} finally {
			manager.dispose();
		}
	});

	test('distinguishes a failed viewer check from an unconfirmed mutation', async () => {
		const { manager, calls } = await setup(
			query => {
				assert.match(query, /^query WriteViewer/);
				return Response.json({ message: 'sensitive provider error' }, { status: 503 });
			},
			undefined,
			true,
		);
		try {
			assert.deepEqual(await manager.deleteIssue({ ...enterpriseExisting, expectedLogin: 'approved-user' }), {
				ok: false,
				reason: 'unknown',
				mutationDispatched: false,
			});
			assert.ok(calls.length > 0);
			assert.ok(calls.every(call => call.query.startsWith('query WriteViewer')));
		} finally {
			manager.dispose();
		}
	});

	test('uses the configured scheme when interpreting a requested bare port', async () => {
		const host = 'ghe-port.example.com';
		const { manager, calls } = await setup(
			() => assert.fail('No request should reach the HTTP installation'),
			undefined,
			true,
			`http://${host}:80`,
		);
		try {
			assert.deepEqual(await manager.deleteIssue({ ...enterpriseExisting, domain: `${host}:443` }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(calls, []);
		} finally {
			manager.dispose();
		}
	});

	test('keeps port 443 when the selected HTTP installation actually listens there', async () => {
		const domain = 'ghe-port.example.com:443';
		const url = `http://${domain}`;
		const { manager, calls } = await setup(
			() => ({ data: { ...enterpriseTarget, node: { ...enterpriseIssue, url: `${url}/Org/Repo/issues/42` } } }),
			undefined,
			true,
			url,
		);
		try {
			const resolved = await manager.resolveIssueWriteTarget({ ...enterpriseExisting, domain: domain });
			assert.ok(resolved.ok);
			assert.equal(calls[0].url, `${url}/api/graphql`);
		} finally {
			manager.dispose();
		}
	});

	test('pins the effective HTTPS origin of a legacy connection with a default port', async () => {
		const domain = 'ghe-port.example.com:443';
		const url = 'https://ghe-port.example.com';
		const { manager, calls } = await setup(
			() => ({ data: { ...enterpriseTarget, node: { ...enterpriseIssue, url: `${url}/Org/Repo/issues/42` } } }),
			undefined,
			true,
			`https://${domain}`,
		);
		try {
			assert.deepEqual(
				await manager.resolveIssueWriteTarget({ ...enterpriseExisting, domain: `http://${domain}` }),
				{
					ok: false,
					reason: 'no-connection',
				},
			);
			assert.equal(calls.length, 0);
			assert.ok((await manager.resolveIssueWriteTarget({ ...enterpriseExisting, domain: domain })).ok);
			assert.equal(calls[0].url, `${url}/api/graphql`);
		} finally {
			manager.dispose();
		}
	});

	for (const change of ['replaced', 'restored', 'disposed']) {
		test(`refuses a deletion when the selected credential is ${change} during the target check`, async () => {
			const targetStarted = defer<void>();
			const targetFinished = defer<void>();
			const { manager, calls, runtime } = await setup(
				async query => {
					if (query.startsWith('query WriteViewer')) return { data: { viewer: { login: 'approved' } } };

					assert.match(query, /^query IssueWriteTarget/);
					targetStarted.fulfill();
					await targetFinished.promise;
					return { data: enterpriseTarget };
				},
				undefined,
				true,
			);
			const configured = new ConfiguredIntegrationService(runtime);
			try {
				const deleting = manager.deleteIssue({ ...enterpriseExisting, expectedLogin: 'approved' });
				await targetStarted.promise;
				if (change === 'disposed') {
					manager.dispose();
				} else {
					const replaced = {
						id: enterprise.connectionId,
						accessToken: 'token-replacement',
						domain: `http://${enterprise.domain}`,
						account: { id: 'replacement', label: 'replacement' },
						scopes: ['repo'],
						cloud: true,
						type: 'oauth',
					};
					await configured.storeSession(enterprise.providerId, { ...replaced, type: 'oauth' });
					if (change === 'restored') {
						await configured.storeSession(enterprise.providerId, {
							...replaced,
							accessToken: `token-${enterprise.connectionId}`,
							account: { id: enterprise.connectionId, label: enterprise.connectionId },
							type: 'oauth',
						});
					}
				}
				targetFinished.fulfill();
				assert.deepEqual(await deleting, { ok: false, reason: 'no-connection' });
				assert.equal(calls.length, 2);
				assert.ok(calls.every(call => call.authorization === 'token token-enterprise-selected'));
			} finally {
				targetFinished.fulfill();
				configured.dispose();
				manager.dispose();
			}
		});
	}

	test('reports an uncertain outcome after an error reading a nested mutation receipt', async () => {
		const { manager, calls } = await setup(
			query =>
				query.startsWith('query')
					? { data: enterpriseTarget }
					: {
							data: { change: null },
							errors: [
								{
									type: 'FORBIDDEN',
									message: 'receipt inaccessible',
									path: ['change', 'issue', 'repository'],
								},
							],
						},
			undefined,
			true,
		);
		try {
			assert.deepEqual(await manager.writeIssue({ ...enterprise, action: 'create', title: 'Example' }), {
				ok: false,
				reason: 'unknown',
			});
			assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('checks delete permission before confirmation without requiring it for ordinary target resolution', async () => {
		const { manager, calls } = await setup(
			() => ({ data: { ...enterpriseTarget, node: { ...enterpriseIssue, viewerCanDelete: false } } }),
			undefined,
			true,
		);
		try {
			assert.deepEqual(await manager.resolveIssueWriteTarget({ ...enterpriseExisting, intent: 'delete' }), {
				ok: false,
				reason: 'forbidden',
			});
			assert.deepEqual(await manager.resolveIssueWriteTarget(enterpriseExisting), {
				ok: true,
				nodeId: enterpriseIssue.id,
				issue: { ...snapshot, url: enterpriseIssue.url },
			});
			assert.equal(calls.length, 2);
			assert.ok(calls.every(call => call.query.startsWith('query IssueWriteTarget')));
			assert.match(calls[0].query, /viewerCanDelete/);
			assert.doesNotMatch(calls[1].query, /viewerCanDelete/);
		} finally {
			manager.dispose();
		}
	});

	test('refuses a mismatched account or host before dispatch even when cloud has the same repository', async () => {
		const { manager, calls } = await setup(() => assert.fail('No GitHub request expected'), undefined, true);
		try {
			for (const target of [
				{ ...enterpriseExisting, domain: 'ghe.example.com' },
				{ ...enterpriseExisting, domain: 'ghe-other.example.com' },
				{ ...enterpriseExisting, connectionId: selected.connectionId },
			]) {
				assert.deepEqual(await manager.deleteIssue(target), { ok: false, reason: 'no-connection' });
			}

			for (const target of [
				{ ...enterpriseExisting, domain: undefined },
				{ ...enterpriseExisting, domain: 'github.com' },
				{ ...existing, domain: enterprise.domain },
			]) {
				assert.deepEqual(await manager.deleteIssue(target), { ok: false, reason: 'invalid-input' });
			}

			assert.equal(calls.length, 0);
		} finally {
			manager.dispose();
		}
	});

	for (const [response, reason] of [
		[{ data: writeTarget }, 'not-found'],
		[
			{
				data: {
					...enterpriseTarget,
					node: { ...enterpriseIssue, repository: { ...issue.repository, name: 'renamed' } },
				},
			},
			'not-found',
		],
		[{ data: { ...enterpriseTarget, node: { ...enterpriseIssue, viewerCanDelete: false } } }, 'forbidden'],
		[{ errors: [{ message: 'sensitive upstream data', extensions: { code: 'undefinedField' } }] }, 'unsupported'],
	] as const) {
		test(`returns ${reason} from the enterprise preflight without dispatching a delete`, async () => {
			const { manager, calls } = await setup(() => response, undefined, true);
			try {
				assert.deepEqual(await manager.deleteIssue(enterpriseExisting), { ok: false, reason: reason });
				assert.equal(calls.length, 1);
				assert.match(calls[0].query, /viewerCanDelete/);
			} finally {
				manager.dispose();
			}
		});
	}
});

suite('GitHub.com issue templates', () => {
	const scope = { ...selected, expectedLogin: 'Selected' };
	const markdown = { filename: 'bug.md', name: 'Bug', about: 'Description', title: 'Example', body: 'Body' };
	const catalog = {
		...repository,
		nameWithOwner: 'Org/Repo',
		defaultBranchRef: { name: 'stable' },
		issueTemplates: [markdown],
		directory: {
			__typename: 'Tree',
			entries: ['bug.md', 'config.yml', 'web #1.yaml', 'notes.txt', 'symlink.yml'].map(name => ({
				name: name,
				type: 'blob',
				mode: name === 'symlink.yml' ? 40960 : 33188,
			})),
		},
	};
	const viewer = { data: { viewer: { id: 'U_1', login: 'selected' } } };

	test('uses only GitHub Markdown defaults and links to web forms on the selected repository', async () => {
		const { manager, calls, requests } = await setup(query => {
			if (query.startsWith('query WriteViewer')) return viewer;
			if (query.startsWith('query IssueTemplates')) return { data: { ...viewer.data, repository: catalog } };

			return { data: { change: { issue: { ...issue, title: 'Stored by GitHub' } } } };
		});
		try {
			const result = await manager.listGitHubIssueTemplates(scope);
			assert.ok(result.ok);
			const template = result.templates[0];
			assert.ok(template?.kind === 'markdown');
			assert.match(template.id, /^[a-f0-9]{64}$/);
			assert.deepEqual(result, {
				ok: true,
				viewerId: 'U_1',
				repositoryId: 'R_12',
				defaultBranch: 'stable',
				hasChooserConfig: true,
				chooserUrl: 'https://github.com/Org/Repo/issues/new/choose',
				templates: [
					{
						...markdown,
						kind: 'markdown',
						id: template.id,
						url: 'https://github.com/Org/Repo/issues/new?template=bug.md',
					},
					{
						kind: 'web-form',
						filename: 'web #1.yaml',
						url: 'https://github.com/Org/Repo/issues/new?template=web%20%231.yaml',
					},
				],
			});
			assert.match(calls[1].query, /HEAD:\.github\/ISSUE_TEMPLATE/);
			assert.deepEqual(calls[1].variables, { owner: 'org', repo: 'repo' });
			const write = await manager.writeIssue({
				...scope,
				action: 'create',
				template: {
					id: template.id,
					expectedViewerId: result.viewerId,
					reviewedTitle: 'Example',
					reviewedBody: 'Body',
				},
			});
			assert.deepEqual(write, { ok: true, issue: { ...snapshot, title: 'Stored by GitHub' } });
			assert.ok(calls.every(call => call.authorization === 'token token-selected'));
			assert.deepEqual(calls.at(-1)?.variables, {
				input: { repositoryId: 'R_12', title: 'Example', body: 'Body' },
			});
			assert.deepEqual(
				requests.map(call => call.intent),
				[undefined, undefined, undefined, undefined, 'mutation'],
			);
		} finally {
			manager.dispose();
		}
	});

	test('rechecks the reviewed effects and the repository identity and never retries a lost receipt', async () => {
		let target = catalog;
		let current = true;
		let disconnect = false;
		const { manager, calls } = await setup(query => {
			if (query.startsWith('query WriteViewer')) return viewer;
			if (query.startsWith('query IssueTemplates')) {
				if (disconnect) {
					current = false;
				}
				return { data: { ...viewer.data, repository: target } };
			}
			return Response.json({ message: 'lost' }, { status: 502 });
		});
		try {
			const result = await manager.listGitHubIssueTemplates(scope);
			assert.ok(result.ok);
			const template = result.templates[0];
			assert.ok(template?.kind === 'markdown');
			const create = {
				...scope,
				action: 'create',
				template: { id: template.id, reviewedTitle: 'Example', reviewedBody: 'Body' },
			} as const;
			const beforeInvalid = calls.length;
			assert.deepEqual(
				await manager.writeIssue({
					...create,
					template: { ...create.template, expectedViewerId: '  ' },
				}),
				{ ok: false, reason: 'invalid-input' },
			);
			assert.equal(calls.length, beforeInvalid);
			assert.deepEqual(
				await manager.writeIssue({
					...create,
					template: { ...create.template, expectedViewerId: 'U_previous' },
				}),
				{ ok: false, reason: 'no-connection', mutationDispatched: false },
			);
			target = { ...catalog, id: 'replacement' };
			assert.deepEqual(await manager.writeIssue(create), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			target = { ...catalog, issueTemplates: [] };
			assert.deepEqual(await manager.writeIssue(create), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			target = { ...catalog, issueTemplates: [{ ...markdown, body: 'Changed', title: 'New' }] };
			assert.deepEqual(await manager.writeIssue(create), {
				ok: false,
				reason: 'invalid-input',
				mutationDispatched: false,
			});
			const override = {
				...create,
				title: 'Explicit',
				body: '',
				template: { id: template.id, reviewedTitle: 'Explicit', reviewedBody: '' },
			};
			disconnect = true;
			assert.deepEqual(await manager.writeIssue(override, () => current), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
			});
			assert.ok(calls.every(call => call.query.startsWith('query')));
			assert.deepEqual(await manager.writeIssue(override), { ok: false, reason: 'unknown' });
			assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			assert.deepEqual(calls.at(-1)?.variables, { input: { repositoryId: 'R_12', title: 'Explicit', body: '' } });
		} finally {
			manager.dispose();
		}
	});

	test('keeps the confirmed issue when the final session check is rate limited', async () => {
		const withoutTitle = { ...catalog, issueTemplates: [{ ...markdown, title: null }] };
		let created = false;
		const { manager, calls } = await setup(query => {
			if (query.startsWith('query WriteViewer')) return viewer;
			if (query.startsWith('query IssueTemplates')) return { data: { ...viewer.data, repository: withoutTitle } };

			created = true;
			return { data: { change: { issue: issue } } };
		});
		try {
			const result = await manager.listGitHubIssueTemplates(scope);
			assert.ok(result.ok);
			const template = result.templates[0];
			assert.ok(template?.kind === 'markdown');
			const write = await manager.writeIssue(
				{
					...scope,
					action: 'create',
					title: 'Example',
					template: { id: template.id, reviewedTitle: 'Example', reviewedBody: 'Body' },
				},
				() => {
					if (created) throw new RequestRateLimitError(new Error('limited'), undefined, undefined);

					return true;
				},
			);
			assert.deepEqual(write, { ok: true, issue: snapshot });
			assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('treats a receipt for a different repository as unconfirmed', async () => {
		const { manager, calls } = await setup(query => {
			if (query.startsWith('query WriteViewer')) return viewer;
			if (query.startsWith('query IssueTemplates')) return { data: { ...viewer.data, repository: catalog } };

			return { data: { change: { issue: { ...issue, repository: { ...issue.repository, id: 'another' } } } } };
		});
		try {
			const result = await manager.listGitHubIssueTemplates(scope);
			assert.ok(result.ok);
			const template = result.templates[0];
			assert.ok(template?.kind === 'markdown');
			const create = {
				...scope,
				action: 'create',
				template: { id: template.id, reviewedTitle: 'Example', reviewedBody: 'Body' },
			} as const;
			assert.deepEqual(await manager.writeIssue(create), { ok: false, reason: 'unknown' });
			assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('distinguishes no templates from unavailable content, missing repos and denied access', async () => {
		let response: object = {
			data: {
				...viewer.data,
				repository: { ...catalog, directory: null, issueTemplates: [], defaultBranchRef: null },
			},
		};
		const { manager, calls } = await setup(query => (query.startsWith('query WriteViewer') ? viewer : response));
		try {
			assert.deepEqual(await manager.listGitHubIssueTemplates(scope), {
				ok: true,
				viewerId: 'U_1',
				repositoryId: 'R_12',
				defaultBranch: null,
				hasChooserConfig: false,
				chooserUrl: 'https://github.com/Org/Repo/issues/new/choose',
				templates: [],
			});
			for (const [data, reason] of [
				[{ data: { ...viewer.data, repository: null } }, 'not-found'],
				[{ data: { repository: catalog } }, 'unknown'],
				[{ data: { viewer: { id: '' }, repository: catalog } }, 'unknown'],
				[{ data: { ...viewer.data, repository: { ...catalog, issueTemplates: null } } }, 'unknown'],
				[
					{ data: { ...viewer.data, repository: { ...catalog, issueTemplates: [markdown, markdown] } } },
					'unknown',
				],
				[{ data: { ...viewer.data, repository: { ...catalog, isArchived: true } } }, 'forbidden'],
				[{ data: { ...viewer.data, repository: { ...catalog, hasIssuesEnabled: false } } }, 'unsupported'],
				[
					{
						data: { ...viewer.data, repository: catalog },
						errors: [{ type: 'FORBIDDEN', message: 'token-selected' }],
					},
					'forbidden',
				],
				[{ data: null, errors: [{ type: 'RATE_LIMITED', message: 'private' }] }, 'rate-limit'],
			] as const) {
				response = data;
				const result = await manager.listGitHubIssueTemplates(scope);
				assert.ok(!result.ok);
				assert.equal(result.reason, reason);
				assert.ok(!JSON.stringify(result).includes('token-selected'));
			}
			const count = calls.length;
			for (const input of [
				{ ...scope, connectionId: 'missing' },
				{ ...scope, owner: 'org/other' },
				{ ...enterprise, expectedLogin: 'selected' },
			]) {
				assert.equal((await manager.listGitHubIssueTemplates(input)).ok, false);
			}
			assert.equal(calls.length, count);
			assert.equal(
				(await manager.listGitHubIssueTemplates({ ...scope, expectedLogin: 'someone-else' })).ok,
				false,
			);
			assert.equal(calls.length, count + 1);
		} finally {
			manager.dispose();
		}
	});
});

suite('GitHub.com issue clones', () => {
	const scope = { ...selected, expectedLogin: 'Selected' };
	const request = {
		...scope,
		source: { owner: 'Org', repo: 'Source', number: 7 },
		destination: { owner: 'Org', repo: 'Repo' },
	};
	const viewer = { id: 'U1', login: 'selected' };
	const destination = {
		...repository,
		owner: { id: 'O1', login: 'Org' },
		name: 'Repo',
		nameWithOwner: 'Org/Repo',
		url: 'https://github.com/Org/Repo',
		visibility: 'PRIVATE',
		viewerPermission: 'WRITE',
		viewerCanCreateIssues: true,
		isLocked: false,
	};
	const source = {
		...destination,
		id: 'R7',
		name: 'Source',
		nameWithOwner: 'Org/Source',
		url: 'https://github.com/Org/Source',
	};
	const pageInfo = { hasNextPage: false };
	const original = {
		...issue,
		id: 'I7',
		number: 7,
		url: 'https://github.com/Org/Source/issues/7',
		repository: source,
		labels: { nodes: [{ name: 'bug', id: 'L7' }], pageInfo: pageInfo },
		assignees: { nodes: [{ id: 'U1', name: 'selected', __typename: 'User' }], pageInfo: pageInfo },
		types: { id: 'T7', name: 'Bug' },
		milestones: { name: 'Next', id: 'M7' },
		projects: { totalCount: 1 },
	};

	async function cloneSetup() {
		const state = {
			source: { ...original },
			destination: { ...destination },
			viewer: { ...viewer },
			labelId: 'L12',
			receipt: issue,
			readback: true,
			projectStatus: 200,
			viewerStatus: 200,
			labelReadback: ['L12'] as unknown[],
			typeReadback: 'T12' as unknown,
			current: true,
			revoke: false,
			loseReceipt: false,
		};
		const context = await setup(query => {
			if (query.startsWith('query WriteViewer')) {
				return state.viewerStatus === 200
					? { data: { viewer: viewer } }
					: Response.json({ message: 'refused' }, { status: state.viewerStatus });
			}
			if (query.startsWith('query GetIssueClonePrefill')) {
				return {
					data: {
						viewer: state.viewer,
						repository: { ...source, issue: state.source },
						destination: state.destination,
					},
				};
			}
			if (query.startsWith('query GetIssueCloneMatches')) {
				if (state.revoke) {
					state.current = false;
				}
				return {
					data: {
						viewer: viewer,
						node: {
							id: 'R_12',
							m0: { nodes: [{ name: 'bugfix', id: 'L13' }], pageInfo: { hasNextPage: true } },
							m0Exact: query.includes('m0Exact: label(') ? { name: 'bug', id: state.labelId } : null,
							m1: original.assignees,
							m2: { id: 'T12', name: 'Bug', isEnabled: true },
							m3: { nodes: [{ name: 'Next', id: 'M12', state: 'OPEN' }], pageInfo: pageInfo },
						},
					},
				};
			}
			if (query.startsWith('query GetIssueCloneProjects')) {
				if (state.projectStatus !== 200) {
					return Response.json({ message: 'refused' }, { status: state.projectStatus });
				}

				const project = {
					id: 'P12',
					title: 'Board',
					number: 1,
					url: 'https://github.com/orgs/Org/projects/1',
					closed: false,
					viewerCanUpdate: true,
					owner: destination.owner,
				};
				return Response.json(
					{
						data: {
							viewer: viewer,
							node: {
								id: original.id,
								repository: { id: source.id },
								projectItems: {
									totalCount: 1,
									nodes: [{ id: 'Item', isArchived: false, project: project }],
									pageInfo: pageInfo,
								},
							},
						},
					},
					{ headers: { 'x-oauth-scopes': 'repo, project' } },
				);
			}
			if (query.startsWith('query VerifyIssueClone')) {
				return state.readback
					? {
							data: {
								node: {
									...issue,
									labels: {
										nodes: state.labelReadback.map(id => ({ id: id })),
										totalCount: state.labelReadback.length,
									},
									milestone: null,
									issueType: { id: state.typeReadback },
									assignees: { totalCount: 1, nodes: [{ id: 'U1' }] },
									projectItems: { totalCount: 1, nodes: [{ project: { id: 'P12' } }] },
								},
							},
						}
					: new Response('denied', { status: 403 });
			}
			if (query.startsWith('mutation WriteIssue')) {
				if (state.loseReceipt) throw new Error('lost');
				return { data: { change: { issue: state.receipt } } };
			}

			throw new Error('Unexpected request');
		});
		return { ...context, state: state };
	}

	test('creates only reviewed destination IDs and reports GitHub omissions separately from the canonical issue', async () => {
		const { manager, calls, requests } = await cloneSetup();
		try {
			let current: (() => boolean) | undefined;
			const prefill = await manager.getGitHubIssueClonePrefill(request, undefined, check => {
				current = check;
			});
			assert.ok(prefill.ok);
			assert.equal(current?.(), true);
			assert.equal(prefill.source.nodeId, 'I7');
			assert.deepEqual(prefill.eligible.labels, [{ name: 'bug', nodeId: 'L12' }]);
			assert.ok(requests.every(call => !call.intent));
			const result = await manager.writeIssue(
				{
					...scope,
					action: 'create',
					clone: {
						prefill: prefill,
						labelIds: ['L12'],
						milestoneId: 'M12',
						assigneeIds: ['U1'],
						issueTypeId: 'T12',
						projectV2Ids: ['P12'],
					},
				},
				current,
			);
			assert.deepEqual(result, {
				ok: true,
				issue: snapshot,
				metadata: [
					{ field: 'labels', nodeId: 'L12', status: 'applied' },
					{ field: 'assignees', nodeId: 'U1', status: 'applied' },
					{ field: 'types', nodeId: 'T12', status: 'applied' },
					{ field: 'milestones', nodeId: 'M12', status: 'omitted' },
					{ field: 'projects', nodeId: 'P12', status: 'applied' },
				],
			});
			assert.deepEqual(
				calls.filter(call => call.query.startsWith('mutation')).map(call => call.variables),
				[
					{
						input: {
							repositoryId: 'R_12',
							title: 'Example',
							body: 'Body',
							labelIds: ['L12'],
							milestoneId: 'M12',
							assigneeIds: ['U1'],
							issueTypeId: 'T12',
							projectV2Ids: ['P12'],
						},
					},
				],
			);
			assert.deepEqual(calls.at(-1)?.variables, { id: 'I_42' });
			assert.equal(requests.filter(call => call.intent === 'mutation').length, 1);
			assert.ok(calls.every(call => call.authorization?.endsWith('token-selected')));
			assert.doesNotMatch(JSON.stringify({ prefill: prefill, result: result }), /token-selected|connectionProof/);
		} finally {
			manager.dispose();
		}
	});

	test('keeps explicit overrides and a confirmed receipt even if metadata verification fails', async () => {
		const { manager, state, calls } = await cloneSetup();
		try {
			const prefill = await manager.getGitHubIssueClonePrefill(request);
			assert.ok(prefill.ok);
			state.readback = false;
			const result = await manager.writeIssue({
				...scope,
				action: 'create',
				title: 'Override',
				body: '',
				clone: { prefill: prefill, labelIds: ['L12'] },
			});
			assert.deepEqual(result, {
				ok: true,
				issue: snapshot,
				metadata: [{ field: 'labels', nodeId: 'L12', status: 'unverified' }],
			});
			assert.deepEqual(
				calls.filter(call => call.query.startsWith('mutation')).map(call => call.variables),
				[{ input: { repositoryId: 'R_12', title: 'Override', body: '', labelIds: ['L12'] } }],
			);
		} finally {
			manager.dispose();
		}
	});

	test('withholds private content on visibility or account mismatch and rechecks approval, identity and catalog before dispatch', async () => {
		const { manager, state, calls } = await cloneSetup();
		try {
			state.destination.id = source.id;
			assert.equal((await manager.getGitHubIssueClonePrefill(request)).ok, false);
			state.destination.id = destination.id;
			state.destination.visibility = 'PUBLIC';
			assert.equal((await manager.getGitHubIssueClonePrefill(request)).ok, false);
			state.destination.visibility = 'PRIVATE';
			state.viewer.login = 'different';
			assert.equal((await manager.getGitHubIssueClonePrefill(request)).ok, false);
			state.viewer.login = 'selected';
			const prefill = await manager.getGitHubIssueClonePrefill(request);
			assert.ok(prefill.ok);
			const create = { ...scope, action: 'create' as const, clone: { prefill: prefill, labelIds: ['L12'] } };
			const refuse = async (input: IssueWriteOptions) => {
				const result = await manager.writeIssue(input, () => state.current);
				assert.ok(!result.ok && result.mutationDispatched === false);
			};
			await refuse({ ...create, clone: { prefill: prefill, labelIds: ['L7'] } });
			await refuse({ ...create, clone: { prefill: prefill, projectV2Ids: ['P1'] } });
			state.source.body = 'Changed';
			await refuse(create);
			state.source.body = original.body;
			state.labelId = 'replacement';
			await refuse(create);
			state.labelId = 'L12';
			state.viewer.id = 'different';
			await refuse(create);
			state.viewer.id = viewer.id;
			state.destination.id = 'replacement';
			await refuse(create);
			state.destination.id = destination.id;
			state.revoke = true;
			await refuse(create);
			assert.equal(state.current, false);
			assert.ok(calls.every(call => !call.query.startsWith('mutation')));
		} finally {
			manager.dispose();
		}
	});

	test('keeps malformed or duplicate metadata IDs unverified without losing other verified fields', async () => {
		const { manager, state } = await cloneSetup();
		try {
			const prefill = await manager.getGitHubIssueClonePrefill(request);
			assert.ok(prefill.ok);
			state.typeReadback = ' ';
			for (const ids of [[42], ['L13', 'L13']]) {
				state.labelReadback = ids;
				const result = await manager.writeIssue({
					...scope,
					action: 'create',
					clone: { prefill: prefill, labelIds: ['L12'], assigneeIds: ['U1'], issueTypeId: 'T12' },
				});
				assert.deepEqual(result, {
					ok: true,
					issue: snapshot,
					metadata: [
						{ field: 'labels', nodeId: 'L12', status: 'unverified' },
						{ field: 'assignees', nodeId: 'U1', status: 'applied' },
						{ field: 'types', nodeId: 'T12', status: 'unverified' },
					],
				});
			}
		} finally {
			manager.dispose();
		}
	});

	test('allows a text-only clone when access to Projects cannot be verified', async () => {
		const { manager, state, calls } = await cloneSetup();
		try {
			state.projectStatus = 403;
			const prefill = await manager.getGitHubIssueClonePrefill(request);
			assert.ok(prefill.ok);
			assert.deepEqual(prefill.eligible.projects, []);
			assert.deepEqual(prefill.skipped, [{ field: 'projects', reason: 'unverified' }]);
			const result = await manager.writeIssue({ ...scope, action: 'create', clone: { prefill: prefill } });
			assert.deepEqual(result, { ok: true, issue: snapshot, metadata: [] });
			assert.deepEqual(
				calls.filter(call => call.query.startsWith('mutation')).map(call => call.variables),
				[{ input: { repositoryId: 'R_12', title: 'Example', body: 'Body' } }],
			);
		} finally {
			manager.dispose();
		}
	});

	for (const [status, reason] of [
		[401, 'no-connection'],
		[429, 'rate-limit'],
	] as const) {
		test(`reports a viewer HTTP ${status} before dispatching a clone`, async () => {
			const { manager, state, calls } = await cloneSetup();
			try {
				const prefill = await manager.getGitHubIssueClonePrefill(request);
				assert.ok(prefill.ok);
				state.viewerStatus = status;
				const result = await manager.writeIssue({ ...scope, action: 'create', clone: { prefill: prefill } });
				assert.deepEqual(result, { ok: false, reason: reason, mutationDispatched: false });
				assert.ok(calls.every(call => !call.query.startsWith('mutation')));
			} finally {
				manager.dispose();
			}
		});

		test(`rejects a Projects HTTP ${status} during preview and before sending a clone`, async () => {
			const { manager, state, calls } = await cloneSetup();
			try {
				const prefill = await manager.getGitHubIssueClonePrefill(request);
				assert.ok(prefill.ok);
				state.projectStatus = status;
				const result = await manager.writeIssue({ ...scope, action: 'create', clone: { prefill: prefill } });
				assert.deepEqual(result, { ok: false, reason: reason, mutationDispatched: false });
				const preview = await manager.getGitHubIssueClonePrefill(request);
				assert.ok(!preview.ok);
				assert.equal(preview.reason, reason);
				assert.ok(calls.every(call => !call.query.startsWith('mutation')));
			} finally {
				manager.dispose();
			}
		});
	}

	test('does not reissue create or verify metadata on an unconfirmed or aliased receipt', async () => {
		const { manager, state, calls } = await cloneSetup();
		try {
			const prefill = await manager.getGitHubIssueClonePrefill(request);
			assert.ok(prefill.ok);
			const create = { ...scope, action: 'create' as const, clone: { prefill: prefill } };
			for (const receipt of [
				{ ...issue, id: original.id },
				{ ...issue, url: original.url },
				{ ...issue, repository: { ...issue.repository, id: 'wrong' } },
				issue,
			]) {
				state.receipt = receipt;
				state.loseReceipt = receipt === issue;
				const start = calls.length;
				assert.deepEqual(await manager.writeIssue(create), { ok: false, reason: 'unknown' });
				assert.deepEqual(
					calls
						.slice(start)
						.filter(call => call.query.startsWith('mutation'))
						.map(call => call.variables),
					[{ input: { repositoryId: 'R_12', title: 'Example', body: 'Body' } }],
				);
			}
		} finally {
			manager.dispose();
		}
	});
});
