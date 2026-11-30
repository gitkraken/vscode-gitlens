import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter } from '@gitlens/utils/event.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import {
	accountId,
	failure,
	featureSha,
	json,
	mainSha,
	outOfDate,
	providerId,
	ref,
	repositoryId,
	setup,
	withServer,
} from './bitbucketServerPullRequestWrites.fixture.js';

const localSession = {
	id: 'connection',
	accessToken: 'me-token',
	account: { id: accountId, label: 'me' },
	cloud: false,
	domain: 'bitbucket.test',
	baseUrl: 'https://bitbucket.test/context',
	type: 'pat' as const,
	scopes: [],
};

function merge(overrides: Record<string, unknown> = {}) {
	return {
		action: 'merge' as const,
		number: 1,
		expectedVersion: 3,
		strategy: 'squash',
		expectedSourceBranch: 'feature',
		expectedTargetBranch: 'main',
		expectedSourceSha: featureSha,
		expectedTargetSha: mainSha,
		...overrides,
	};
}

suite('IntegrationManager Bitbucket Data Center pull request writes', () => {
	test('reports the canonical repository, account, version and draft support', async () => {
		await withServer(async ({ scope }, manager) => {
			const result = await manager.getBitbucketServerPullRequestCreateCapability(scope);
			assert.deepEqual(result, {
				ok: true,
				accountId: accountId,
				repository: {
					providerId: providerId,
					connectionId: 'connection',
					baseUrl: 'https://bitbucket.test/context',
					serverVersion: '8.19.9',
					projectId: 3,
					projectKey: 'PRJ',
					repositoryId: repositoryId,
					repositorySlug: 'web',
					repositoryName: 'Web',
				},
				defaultBranch: 'main',
				draft: true,
			});
		});
		await withServer(
			async ({ scope }, manager) => {
				const result = await manager.getBitbucketServerPullRequestCreateCapability(scope);
				assert.ok(result.ok);
				assert.equal(result.draft, false);
			},
			{ serverVersion: '8.17.9' },
		);
	});

	test('refuses another installation, account or repository before any mutation', async () => {
		await withServer(async ({ scope, calls, write, mutations }, manager) => {
			assert.deepEqual(
				await manager.getBitbucketServerPullRequestCreateCapability({
					...scope,
					baseUrl: 'https://bitbucket.test/other',
				}),
				{ ok: false, reason: 'not-found' },
			);
			assert.deepEqual(
				calls.filter(c => c.route.startsWith('projects/') || c.url.pathname.startsWith('/other')),
				[],
			);
			calls.length = 0;
			for (const connectionId of ['jira-connection', 'missing']) {
				const result = await manager.getBitbucketServerPullRequestCreateCapability({
					...scope,
					connectionId: connectionId,
				});
				assert.deepEqual(result, { ok: false, reason: 'no-connection' });
			}
			assert.deepEqual(calls, []);
			assert.deepEqual(
				await manager.getBitbucketServerPullRequestCreateCapability({ ...scope, expectedAccountId: '99' }),
				{ ok: false, reason: 'no-connection' },
			);
			assert.deepEqual(
				await manager.writeBitbucketServerPullRequest({
					...scope,
					expectedAccountId: accountId,
					repositoryId: 8,
					action: 'decline',
					number: 1,
					expectedVersion: 3,
				}),
				{ ok: false, reason: 'not-found' },
			);
			assert.deepEqual(await write({ action: 'decline', number: 1, expectedVersion: -1 }), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.equal(mutations().length, 0);
		});
	});

	test('uses a selected local-only PAT', async () => {
		const { manager, runtime, add, write } = setup();
		const store = new ConfiguredIntegrationService(runtime);
		try {
			await store.storeSession(providerId, localSession);
			assert.equal(manager.getConfigured(providerId)[0]?.cloud, false);
			add({ id: 1 });
			const result = await write({ action: 'decline', number: 1, expectedVersion: 3 });
			assert.ok(result.ok && result.status === 'declined');
		} finally {
			store.dispose();
			manager.dispose();
		}
	});

	test('routes a preferred cloud variant to its own host when the ID is shared', async () => {
		const { manager, runtime, add, write } = setup();
		const store = new ConfiguredIntegrationService(runtime);
		try {
			await store.storeSession(providerId, {
				...localSession,
				domain: 'other.test',
				baseUrl: 'https://other.test',
			});
			await manager.refreshConnections();
			assert.deepEqual(
				manager
					.getConfigured(providerId)
					.map(({ id, cloud, domain }) => ({ id: id, cloud: cloud, domain: domain })),
				[
					{ id: 'connection', cloud: false, domain: 'other.test' },
					{ id: 'connection', cloud: true, domain: 'bitbucket.test' },
				],
			);
			add({ id: 1 });
			const result = await write({ action: 'decline', number: 1, expectedVersion: 3 });
			assert.ok(result.ok && result.status === 'declined');
		} finally {
			store.dispose();
			manager.dispose();
		}
	});

	test('rejects a custom session routed away from the configured root installation', async () => {
		const changes = new Emitter<void>();
		const { manager, runtime, scope, calls } = setup({
			hooks: {
				createAuthenticationProvider: async () => ({
					onDidChange: changes.event,
					getSession: async () => localSession,
					deleteSession: async () => {},
					deleteAllSessions: async () => {},
					dispose: () => {},
				}),
			},
		});
		const store = new ConfiguredIntegrationService(runtime);
		try {
			await store.storeSession(providerId, { ...localSession, baseUrl: undefined });
			assert.equal(manager.getConfigured(providerId)[0]?.baseUrl, undefined);
			assert.deepEqual(await manager.getBitbucketServerPullRequestCreateCapability(scope), {
				ok: false,
				reason: 'not-found',
			});
			assert.deepEqual(calls, []);
		} finally {
			store.dispose();
			manager.dispose();
			changes.dispose();
		}
	});

	test('uses the authenticated protocol for a legacy HTTP root and a bare address', async () => {
		const { manager, runtime, scope, calls } = setup({ baseUrl: 'http://bitbucket.test' });
		const store = new ConfiguredIntegrationService(runtime);
		try {
			await store.storeSession(providerId, { ...localSession, domain: scope.baseUrl, baseUrl: undefined });
			assert.equal(manager.getConfigured(providerId)[0]?.baseUrl, undefined);
			const capability = await manager.getBitbucketServerPullRequestCreateCapability({
				...scope,
				baseUrl: 'bitbucket.test',
			});
			assert.ok(capability.ok && capability.repository.baseUrl === scope.baseUrl);

			const requests = calls.length;
			assert.deepEqual(
				await manager.getBitbucketServerPullRequestCreateCapability({
					...scope,
					baseUrl: 'https://bitbucket.test',
				}),
				{
					ok: false,
					reason: 'not-found',
				},
			);
			assert.equal(calls.length, requests);
		} finally {
			store.dispose();
			manager.dispose();
		}
	});

	test('reports token exchange throttling before dispatch', async () => {
		await withServer(
			async ({ runtime, write, mutations }) => {
				runtime.account.fetchGkApi = async () => Response.json({}, { status: 429 });
				assert.deepEqual(await write({ action: 'delete', number: 1, expectedVersion: 3 }), {
					ok: false,
					reason: 'rate-limit',
				});
				assert.equal(mutations().length, 0);
			},
			{ expiresIn: -1 },
		);
	});

	test('does not dispatch a pending write after integrations are disabled', async () => {
		await withServer(async ({ runtime, server, write, add, mutations }) => {
			add({ id: 1 });
			server.respond = call => {
				if (call.route.endsWith('/pull-requests/1')) {
					runtime.config.isIntegrationsEnabled = () => false;
				}
				return undefined;
			};
			assert.deepEqual(await write({ action: 'delete', number: 1, expectedVersion: 3 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(mutations().length, 0);
		});
	});

	test('uses the current TLS policy for dispatch after a policy change', async () => {
		await withServer(async ({ runtime, server, add, write }) => {
			add({ id: 1 });
			const change = { remotes: true, integrationsEnabled: false, launchpad: false, httpProxy: false };
			runtime.config.getRemoteConfigs = () => [
				{ type: 'BitbucketServer', domain: 'bitbucket.test', ignoreSSLErrors: true },
			];
			runtime.fireConfigChange(change);
			const policies: (boolean | 'force')[] = [];
			runtime.http.wrapForForcedInsecureSSL = async (policy, send) => {
				policies.push(policy);
				return send();
			};
			server.respond = call => {
				if (call.method === 'GET' && call.route.endsWith('/pull-requests/1')) {
					runtime.config.getRemoteConfigs = () => [];
					runtime.fireConfigChange(change);
				}
				return undefined;
			};
			const result = await write({ action: 'delete', number: 1, expectedVersion: 3 });
			assert.ok(result.ok && result.status === 'deleted');
			assert.deepEqual(policies, [true, true, true, false]);
		});
	});

	test('does not publish a target whose connection retired while reading mergeability', async () => {
		await withServer(async ({ scope, server, add, mutations }, manager) => {
			add({ id: 1 });
			server.respond = call => {
				if (call.route.endsWith('/merge')) {
					manager.dispose();
					return failure(503, null);
				}
				return undefined;
			};
			assert.deepEqual(await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(mutations().length, 0);
		});
	});

	test('does not publish a capability after retirement in SSL wrapper cleanup', async () => {
		await withServer(async ({ runtime, scope, server }, manager) => {
			let requests = 0;
			server.respond = call => (call.route.endsWith('/default-branch') ? json(ref('main', mainSha)) : undefined);
			runtime.http.wrapForForcedInsecureSSL = async (_ignore, send) => {
				const request = ++requests;
				const result = await send();
				if (request === 3) {
					manager.dispose();
				}
				return result;
			};
			assert.deepEqual(await manager.getBitbucketServerPullRequestCreateCapability(scope), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(requests, 3);
		});
	});

	test('checks host authentication changes inside the SSL wrapper before dispatch', async () => {
		const changes = new Emitter<void>();
		const { manager, runtime, add, write, mutations, server } = setup({
			hooks: {
				createAuthenticationProvider: async () => ({
					onDidChange: changes.event,
					getSession: async () => localSession,
					deleteSession: async () => {},
					deleteAllSessions: async () => {},
					dispose: () => {},
				}),
			},
		});
		const store = new ConfiguredIntegrationService(runtime);
		try {
			await store.storeSession(providerId, localSession);
			add({ id: 1 });
			let requests = 0;
			runtime.http.wrapForForcedInsecureSSL = async (_ignore, send) => {
				if (++requests === 4) {
					changes.fire();
				}
				return send();
			};
			assert.deepEqual(await write({ action: 'delete', number: 1, expectedVersion: 3 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(requests, 4);
			server.respond = async call => {
				if (call.route.endsWith('/pull-requests/1')) {
					await store.deleteConnection(providerId, localSession.id, false);
					await store.storeSession(providerId, localSession);
				}
				return undefined;
			};
			assert.deepEqual(await write({ action: 'delete', number: 1, expectedVersion: 3 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(mutations().length, 0);
		} finally {
			store.dispose();
			manager.dispose();
			changes.dispose();
		}
	});

	test('compares the connection address the way a request reaches it', async () => {
		await withServer(async ({ scope, calls }, manager) => {
			for (const baseUrl of [
				'https://bitbucket.test/context/rest/api/1.0',
				'https://BITBUCKET.test:443/context/',
				'bitbucket.test/context',
			]) {
				const result = await manager.getBitbucketServerPullRequestCreateCapability({
					...scope,
					baseUrl: baseUrl,
				});
				assert.ok(result.ok, baseUrl);
			}
			assert.deepEqual(
				await manager.getBitbucketServerPullRequestCreateCapability({
					...scope,
					baseUrl: 'https://bitbucket.test/Context',
				}),
				{ ok: false, reason: 'not-found' },
			);

			const personal = await manager.getBitbucketServerPullRequestCreateCapability({
				...scope,
				projectKey: '~me',
			});
			assert.deepEqual(personal, { ok: false, reason: 'not-found' });
			assert.ok(calls.some(c => c.route === 'projects/~me/repos/web'));
		});
	});

	test('creates a pull request between branches of the selected repository', async () => {
		await withServer(async ({ write, mutations, runtime }) => {
			const before = runtime.deletePullRequestsCalls;
			const result = await write({
				action: 'create',
				sourceBranch: 'feature',
				targetBranch: 'main',
				title: 'New',
				description: 'Details',
				draft: true,
			});
			assert.ok(result.ok && result.status === 'created');
			assert.equal(result.pullRequest.number, 1);
			assert.equal(result.pullRequest.version, 0);
			assert.equal(result.pullRequest.draft, true);
			assert.equal(
				result.pullRequest.url,
				'https://bitbucket.test/context/projects/PRJ/repos/web/pull-requests/1',
			);
			assert.deepEqual(mutations()[0].body, {
				title: 'New',
				description: 'Details',
				draft: true,
				fromRef: { id: 'refs/heads/feature', repository: { slug: 'web', project: { key: 'PRJ' } } },
				toRef: { id: 'refs/heads/main', repository: { slug: 'web', project: { key: 'PRJ' } } },
			});
			assert.equal(runtime.deletePullRequestsCalls, before + 1);
		});
	});

	test('refuses a draft before 8.18 and a missing branch without dispatching', async () => {
		await withServer(
			async ({ write, mutations }) => {
				assert.deepEqual(
					await write({
						action: 'create',
						sourceBranch: 'feature',
						targetBranch: 'main',
						title: 'New',
						draft: true,
					}),
					{ ok: false, reason: 'unsupported' },
				);
				assert.deepEqual(
					await write({ action: 'create', sourceBranch: 'missing', targetBranch: 'main', title: 'New' }),
					{ ok: false, reason: 'not-found' },
				);
				assert.equal(mutations().length, 0);
			},
			{ serverVersion: '8.17.9' },
		);
	});

	test('requires a draft receipt for a draft create on 8.18', async () => {
		await withServer(
			async ({ scope, add, write, mutations, server }, manager) => {
				const capability = await manager.getBitbucketServerPullRequestCreateCapability(scope);
				assert.ok(capability.ok && capability.draft);
				server.respond = call =>
					call.method === 'POST' ? json(add({ id: 1, title: 'New', draft: false }), 201) : undefined;
				assert.deepEqual(
					await write({
						action: 'create',
						sourceBranch: 'feature',
						targetBranch: 'main',
						title: 'New',
						draft: true,
					}),
					{
						ok: false,
						reason: 'outcome-unknown',
					},
				);
				assert.equal(mutations().length, 1);
			},
			{ serverVersion: '8.18.0' },
		);
	});

	test('finds exact branch refs and existing open pull requests beyond page one', async () => {
		await withServer(async ({ add, write, server, calls }) => {
			const existing = add({ id: 4, fromRef: ref('feature/"quoted"', featureSha) });
			server.respond = call => {
				if (
					call.route.endsWith('/branches') &&
					call.url.searchParams.get('filterText') === 'feature/"quoted"'
				) {
					return call.url.searchParams.get('start') === '0'
						? json({ isLastPage: false, nextPageStart: 41, values: [ref('other', featureSha)] })
						: json({ isLastPage: true, values: [existing.fromRef] });
				}
				if (!call.route.endsWith('/pull-requests')) return undefined;

				if (call.method === 'POST') return failure(409, 'DuplicatePullRequestException');

				return call.url.searchParams.get('start') === '0'
					? json({ isLastPage: false, nextPageStart: 150, values: [] })
					: json({ isLastPage: true, values: [existing] });
			};
			const result = await write({
				action: 'create',
				sourceBranch: 'feature/"quoted"',
				targetBranch: 'main',
				title: 'New',
			});
			assert.ok(!result.ok && result.reason === 'conflict');
			assert.equal(result.pullRequest?.number, existing.id);
			assert.ok(
				calls.some(call => call.route.endsWith('/branches') && call.url.searchParams.get('start') === '41'),
			);
			assert.ok(
				calls.some(
					call => call.route.endsWith('/pull-requests') && call.url.searchParams.get('start') === '150',
				),
			);
		});
	});

	test('reports the open pull request a duplicate create collides with', async () => {
		await withServer(async ({ write, add }) => {
			add({ id: 4 });
			const result = await write({
				action: 'create',
				sourceBranch: 'feature',
				targetBranch: 'main',
				title: 'New',
			});
			assert.equal(result.ok, false);
			assert.equal(result.ok ? undefined : result.reason, 'conflict');
			assert.equal(result.ok ? undefined : result.pullRequest?.number, 4);
		});
	});

	test('a create retried after an uncertain outcome never duplicates the pull request', async () => {
		await withServer(async ({ write, server, mutations }) => {
			server.failNextMutation = true;
			const create = { action: 'create', sourceBranch: 'feature', targetBranch: 'main', title: 'New' } as const;
			assert.deepEqual(await write(create), { ok: false, reason: 'outcome-unknown' });
			const retry = await write(create);
			assert.ok(!retry.ok && retry.reason === 'conflict');
			assert.equal(retry.pullRequest?.number, 1);
			assert.equal(server.pullRequests.size, 1);
			assert.equal(mutations().length, 2);
		});
	});

	test('edits with the approved version and keeps reviewers and unspecified fields', async () => {
		await withServer(async ({ write, add, mutations }) => {
			add({ id: 1 });
			const result = await write({ action: 'edit', number: 1, expectedVersion: 3, title: 'Renamed' });
			assert.ok(result.ok && result.status === 'updated');
			assert.equal(result.pullRequest.title, 'Renamed');
			assert.equal(result.pullRequest.description, 'Body');
			assert.equal(result.pullRequest.version, 4);
			assert.deepEqual(mutations()[0].body, {
				version: 3,
				title: 'Renamed',
				description: 'Body',
				reviewers: [{ user: { name: 'reviewer' } }],
			});
		});
	});

	test('refuses to replace a missing or incomplete reviewer list', async () => {
		await withServer(async ({ add, scope, write, mutations, server }, manager) => {
			const pr = add({ id: 1 });
			for (const reviewers of [undefined, [...pr.reviewers, { user: { id: 6 } }]]) {
				server.respond = call =>
					call.route.endsWith('/pull-requests/1') && call.method === 'GET'
						? json({ ...pr, reviewers: reviewers })
						: undefined;
				const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
				assert.ok(target.ok && !target.capabilities.edit);
				assert.deepEqual(await write({ action: 'edit', number: 1, expectedVersion: 3, title: 'Renamed' }), {
					ok: false,
					reason: 'unknown',
				});
			}
			assert.equal(mutations().length, 0);
		});
	});

	test('does not treat an older matching-state response as a write receipt', async () => {
		await withServer(async ({ add, write, server }) => {
			const pr = add({ id: 1, state: 'DECLINED' });
			server.respond = call => (call.method === 'POST' ? json({ ...pr, state: 'OPEN', version: 2 }) : undefined);
			assert.deepEqual(await write({ action: 'reopen', number: 1, expectedVersion: 3 }), {
				ok: false,
				reason: 'outcome-unknown',
			});
		});
	});

	test('maps a stale version to stale-version, before and at dispatch', async () => {
		await withServer(async ({ write, add, server, mutations }) => {
			add({ id: 1 });
			assert.deepEqual(await write({ action: 'edit', number: 1, expectedVersion: 2, title: 'Renamed' }), {
				ok: false,
				reason: 'stale-version',
			});
			assert.equal(mutations().length, 0);

			server.respond = call => (call.method === 'POST' ? failure(409, outOfDate) : undefined);
			assert.deepEqual(await write({ action: 'decline', number: 1, expectedVersion: 3 }), {
				ok: false,
				reason: 'stale-version',
			});
		});
	});

	test('declines, then reopens, a pull request by version', async () => {
		await withServer(async ({ write, add, mutations, scope }, manager) => {
			add({ id: 1 });
			const declined = await write({ action: 'decline', number: 1, expectedVersion: 3 });
			assert.ok(declined.ok && declined.status === 'declined');
			assert.equal(mutations()[0].url.searchParams.get('version'), '3');

			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
			assert.ok(target.ok);
			assert.deepEqual(
				{
					edit: target.capabilities.edit,
					decline: target.capabilities.decline,
					reopen: target.capabilities.reopen,
				},
				{ edit: false, decline: false, reopen: true },
			);
			assert.deepEqual(target.capabilities.merge, { kind: 'unavailable', reason: 'conflict' });

			const reopened = await write({ action: 'reopen', number: 1, expectedVersion: 4 });
			assert.ok(reopened.ok && reopened.status === 'reopened');
			assert.equal(reopened.pullRequest.state, 'open');
			assert.deepEqual(await write({ action: 'reopen', number: 1, expectedVersion: 5 }), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(mutations().length, 2);
		});
	});

	test('offers the repository merge strategies and merges the approved commits', async () => {
		await withServer(async ({ write, add, mutations, scope }, manager) => {
			add({ id: 1 });
			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
			assert.ok(target.ok);
			assert.equal(target.pullRequest.version, 3);
			assert.equal(target.pullRequest.sourceSha, featureSha);
			assert.deepEqual(target.capabilities.merge, {
				kind: 'available',
				strategies: ['no-ff', 'squash'],
				defaultStrategy: 'no-ff',
			});
			assert.deepEqual(target.capabilities.delete, { kind: 'available' });

			const result = await write(merge());
			assert.ok(result.ok && result.status === 'merged');
			assert.equal(mutations()[0].url.searchParams.get('version'), '3');
			assert.deepEqual(mutations()[0].body, { strategyId: 'squash' });
		});
	});

	test('merges same-named branches across repositories', async () => {
		await withServer(async ({ add, write, server, mutations }) => {
			const source = ref('main', featureSha, { id: 17, slug: 'fork', key: 'FORK' });
			add({ id: 1, fromRef: source });
			server.respond = call =>
				call.route === 'projects/FORK/repos/fork/branches'
					? json({ isLastPage: true, values: [source] })
					: undefined;
			const result = await write(merge({ expectedSourceBranch: 'main' }));
			assert.ok(result.ok && result.status === 'merged' && result.pullRequest.isCrossRepository);
			assert.equal(mutations().length, 1);
		});
	});

	test('requires a positive merge test for capability and dispatch', async () => {
		await withServer(async ({ add, scope, write, mutations, server }, manager) => {
			add({ id: 1 });
			server.mergeability = {};
			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.merge, { kind: 'unavailable', reason: 'unknown' });
			assert.deepEqual(await write(merge()), { ok: false, reason: 'unknown' });
			assert.equal(mutations().length, 0);
		});
	});

	test('checks live tips after the merge test and strategy read', async () => {
		await withServer(async ({ add, write, mutations, server }) => {
			add({ id: 1 });
			server.respond = async call => {
				if (call.method !== 'GET' || !call.route.endsWith('/merge')) return undefined;

				await Promise.resolve();
				server.branches.set('main', 'd'.repeat(40));
				return json(server.mergeability);
			};
			assert.deepEqual(await write(merge()), { ok: false, reason: 'target-changed' });
			assert.equal(mutations().length, 0);
		});
	});

	test('falls back to the default strategy when the settings are not readable', async () => {
		await withServer(async ({ write, add, server, scope, mutations }, manager) => {
			add({ id: 1 });
			server.strategies = undefined;
			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.merge, { kind: 'available', strategies: [] });
			assert.deepEqual(await write(merge()), { ok: false, reason: 'policy-blocked' });
			const result = await write(merge({ strategy: undefined }));
			assert.ok(result.ok && result.status === 'merged');
			assert.deepEqual(mutations()[0].body, {});
		});
	});

	test('reports merge vetoes and conflicts without dispatching', async () => {
		await withServer(async ({ write, add, server, scope, mutations }, manager) => {
			add({ id: 1 });
			server.mergeability = {
				canMerge: false,
				conflicted: false,
				outcome: 'CLEAN',
				vetoes: [{ summaryMessage: 'Needs approval', detailedMessage: 'Requires 2 approvals' }],
			};
			const vetoes = [{ summary: 'Needs approval', detail: 'Requires 2 approvals' }];
			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.merge, {
				kind: 'unavailable',
				reason: 'policy-blocked',
				vetoes: vetoes,
			});
			assert.deepEqual(await write(merge()), { ok: false, reason: 'policy-blocked', vetoes: vetoes });

			server.mergeability = { canMerge: false, conflicted: true, outcome: 'CONFLICTED', vetoes: [] };
			assert.deepEqual(await write(merge()), { ok: false, reason: 'conflict' });
			assert.equal(mutations().length, 0);
		});
	});

	test('refuses a merge whose branches or commits moved since approval', async () => {
		await withServer(async ({ write, add, server, mutations }) => {
			add({ id: 1 });
			assert.deepEqual(await write(merge({ expectedSourceBranch: 'other' })), {
				ok: false,
				reason: 'source-changed',
			});
			assert.deepEqual(await write(merge({ expectedSourceSha: 'c'.repeat(40) })), {
				ok: false,
				reason: 'source-changed',
			});
			server.branches.set('main', 'd'.repeat(40));
			assert.deepEqual(await write(merge()), { ok: false, reason: 'target-changed' });
			server.branches.set('main', mainSha);
			server.branches.set('feature', 'e'.repeat(40));
			assert.deepEqual(await write(merge()), { ok: false, reason: 'source-changed' });
			assert.equal(mutations().length, 0);
		});
	});

	test('maps a veto or draft at dispatch and an unexpected merge receipt', async () => {
		await withServer(async ({ write, add, server }) => {
			add({ id: 1 });
			server.respond = call =>
				call.method === 'POST'
					? failure(409, 'com.atlassian.bitbucket.pull.PullRequestMergeVetoedException', {
							vetoes: [{ summaryMessage: 'Build failed' }],
						})
					: undefined;
			assert.deepEqual(await write(merge()), {
				ok: false,
				reason: 'policy-blocked',
				vetoes: [{ summary: 'Build failed' }],
			});

			for (const refs of [{ fromRef: ref('feature', 'f'.repeat(40)) }, { toRef: ref('main', 'f'.repeat(40)) }]) {
				server.respond = call =>
					call.method === 'POST'
						? json({ ...server.pullRequests.get(1), version: 4, state: 'MERGED', ...refs })
						: undefined;
				assert.deepEqual(await write(merge()), { ok: false, reason: 'outcome-unknown' });
			}

			server.respond = undefined;
			add({ id: 2, draft: true });
			assert.deepEqual(await write(merge({ number: 2 })), { ok: false, reason: 'policy-blocked' });
		});
	});

	test('maps permission refusals and lost responses', async () => {
		await withServer(async ({ write, add, server }) => {
			add({ id: 1 });
			server.respond = call => (call.method === 'POST' ? failure(401, 'AuthorisationException') : undefined);
			assert.deepEqual(await write(merge()), { ok: false, reason: 'forbidden' });
			server.respond = call =>
				call.method === 'POST'
					? new Response('{', {
							status: 401,
							headers: { 'content-type': 'application/json', 'x-ausername': 'me' },
						})
					: undefined;
			assert.deepEqual(await write(merge()), { ok: false, reason: 'forbidden' });

			server.respond = call =>
				call.method === 'POST' ? json({ errors: [] }, 403, { 'retry-after': '30' }) : undefined;
			assert.deepEqual(await write(merge()), { ok: false, reason: 'rate-limit' });

			server.respond = undefined;
			server.failNextMutation = true;
			assert.deepEqual(await write(merge()), { ok: false, reason: 'outcome-unknown' });
			assert.deepEqual(await write(merge()), { ok: false, reason: 'stale-version' });
		});
	});

	test('requires DELETE 204 and keeps a confirmed receipt after retirement', async () => {
		await withServer(async ({ add, write, server }, manager) => {
			add({ id: 1, fromRef: ref('@', featureSha) });
			const request = { action: 'delete', number: 1, expectedVersion: 3 } as const;
			server.respond = call => (call.method === 'DELETE' ? json({ error: 'login_required' }) : undefined);
			assert.deepEqual(await write(request), { ok: false, reason: 'outcome-unknown' });
			assert.ok(server.pullRequests.has(1));
			server.respond = call => {
				if (call.method === 'DELETE') {
					manager.dispose();
				}
				return undefined;
			};
			assert.deepEqual(await write(request), { ok: true, status: 'deleted', number: 1 });
			assert.ok(!server.pullRequests.has(1));
		});
	});

	test('deletes an open or declined pull request, never a merged one', async () => {
		await withServer(async ({ write, add, mutations, scope }, manager) => {
			add({ id: 1 });
			add({ id: 2, state: 'MERGED' });
			const deleted = await write({ action: 'delete', number: 1, expectedVersion: 3 });
			assert.deepEqual(deleted, { ok: true, status: 'deleted', number: 1 });
			assert.deepEqual(mutations()[0].body, { version: 3 });

			const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 2 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.delete, { kind: 'unavailable', reason: 'conflict' });
			assert.deepEqual(await write({ action: 'delete', number: 2, expectedVersion: 3 }), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(mutations().length, 1);
		});
	});

	test('reports delete as unsupported before Bitbucket Server 5.1', async () => {
		await withServer(
			async ({ write, add, scope, mutations }, manager) => {
				add({ id: 1 });
				const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
				assert.ok(target.ok);
				assert.deepEqual(target.capabilities.delete, { kind: 'unavailable', reason: 'unsupported' });
				assert.deepEqual(await write({ action: 'delete', number: 1, expectedVersion: 3 }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.equal(mutations().length, 0);
			},
			{ serverVersion: '5.0.2' },
		);
	});

	test('deletes a Bitbucket Server 5.1 PR with compact refs and an authenticated username', async () => {
		await withServer(
			async ({ add, server, write, scope, mutations }, manager) => {
				const pr = add({
					id: 1,
					fromRef: { id: 'refs/heads/feature', repository: { slug: 'web', project: { key: 'PRJ' } } },
					toRef: { id: 'refs/heads/main', repository: { slug: 'web', project: { key: 'PRJ' } } },
				});
				server.respond = call => {
					const headers = { 'x-ausername': 'me' };
					if (call.route === 'projects/PRJ/repos/web') {
						return Response.json(
							{ id: repositoryId, name: 'Web', slug: 'web', project: { id: 3, key: 'PRJ' } },
							{ headers: headers },
						);
					}
					if (call.route === 'users') {
						return Response.json(
							{
								values: [
									{
										id: 42,
										name: 'me',
										slug: 'me',
										links: { self: [{ href: `${scope.baseUrl}/users/me` }] },
									},
								],
							},
							{ headers: headers },
						);
					}
					return undefined;
				};
				const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 });
				assert.ok(target.ok && target.accountId === accountId);
				assert.deepEqual(target.capabilities.delete, { kind: 'available' });
				assert.deepEqual(target.capabilities.merge, { kind: 'unavailable', reason: 'unsupported' });
				assert.equal(target.pullRequest.isCrossRepository, false);
				assert.deepEqual(await write({ action: 'delete', number: pr.id, expectedVersion: pr.version }), {
					ok: true,
					status: 'deleted',
					number: pr.id,
				});
				assert.equal(mutations().length, 1);
			},
			{ serverVersion: '5.1.0' },
		);
	});
});
