import * as assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { suite, test } from 'mocha';
import { Emitter } from '@gitlens/utils/event.js';
import { microhash } from '@gitlens/utils/hash.js';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationManager, PullRequestWriteOptions } from '../index.js';
import { createIntegrationService } from '../integrationService.js';
import { createFakeRuntime } from './fakeRuntime.js';

const repo = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', owner: 'org', repo: 'repo' };
const target = { ...repo, number: 42, expectedNodeId: 'legacy-pr-id' };
const headSha = 'd'.repeat(40);
const baseRef = 'release/stable';
const baseRefId = 'REF_release';
const observed = { ...target, expectedBaseRef: baseRef, expectedHeadSha: headSha };
const merge = { ...observed, action: 'merge', mergeMethod: 'squash' } as const;
const enqueue = { ...observed, action: 'enqueue' } as const;
const repository = {
	id: 'R_10',
	owner: { login: 'Org' },
	name: 'Repo',
	isArchived: false,
	isDisabled: false,
	isLocked: false,
	viewerPermission: 'WRITE',
	mergeCommitAllowed: true,
	squashMergeAllowed: true,
	rebaseMergeAllowed: true,
	viewerDefaultMergeMethod: 'MERGE',
	autoMergeAllowed: true,
	planFeatures: { draftPullRequests: true },
	base: { id: 'REF_base' },
	head: { id: 'REF_head' },
};
const node = {
	__typename: 'PullRequest',
	id: 'PR_42',
	number: 42,
	title: 'Proposed change',
	body: 'Description',
	url: 'https://github.com/Org/Repo/pull/42',
	state: 'OPEN',
	updatedAt: '2026-11-23T09:00:00Z',
	headRefOid: headSha,
	baseRefName: baseRef,
	repository: repository,
	viewerCanUpdate: true,
	viewerCanClose: true,
	viewerCanReopen: true,
	viewerDidAuthor: false,
	isDraft: false,
	isInMergeQueue: false,
	isMergeQueueEnabled: false,
	stack: null,
	baseRef: { id: baseRefId },
	autoMergeRequest: null,
	viewerCanEnableAutoMerge: true,
	viewerCanDisableAutoMerge: false,
	mergeStateStatus: 'BLOCKED',
};
const writeTarget = { repository: repository, node: node };
const queueTarget = { repository: repository, node: { ...node, isMergeQueueEnabled: true } };
const snapshot = {
	owner: 'Org',
	repo: 'Repo',
	repositoryId: repository.id,
	number: 42,
	nodeId: 'PR_42',
	url: node.url,
	title: node.title,
	body: node.body,
	state: 'open',
	draft: false,
	updatedAt: node.updatedAt,
	headSha: headSha,
	baseRef: baseRef,
};
const queueEntry = { state: 'AWAITING_CHECKS', enqueuedAt: '2026-11-23T09:00:00Z', position: 1 };
const enterpriseDomain = 'http://ghe.example.test:8443';
const enterprise = {
	...repo,
	providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	connectionId: 'enterprise-selected',
	domain: enterpriseDomain,
	expectedLogin: 'EnterpriseUser',
};
const enterpriseTarget = { ...target, ...enterprise };
const enterpriseNode = { ...node, url: `${enterpriseDomain}/Org/Repo/pull/42` };
const enterpriseSnapshot = { ...snapshot, domain: enterpriseDomain, url: enterpriseNode.url };
const enterpriseMerge = { ...merge, ...enterprise };
const enterpriseEnqueue = { ...enqueue, ...enterprise };
const deniedBranchProtection = {
	errors: [
		{
			type: 'FORBIDDEN',
			message: 'Branch protection policy access is restricted',
			path: ['node', 'baseRef', 'branchProtectionRule'],
		},
	],
};

type Call = {
	url: URL;
	authorization: string | null;
	query: string;
	variables?: Record<string, unknown>;
	canonicalIds: boolean;
	redirect?: RequestInit['redirect'];
};

function cloudToken(accessToken: string, connectionId = 'selected') {
	return Response.json({
		data: {
			tokenId: connectionId,
			accessToken: accessToken,
			type: 'oauth',
			scopes: 'repo',
			domain: 'github.com',
			expiresIn: 3600,
		},
	});
}

function branchRules(nodes: object[], endCursor?: string, requiresLinearHistory = false) {
	return {
		data: {
			node: {
				id: baseRefId,
				refUpdateRule: requiresLinearHistory ? { requiresLinearHistory: true } : null,
				rules: { nodes: nodes, pageInfo: { hasNextPage: endCursor != null, endCursor: endCursor ?? null } },
			},
		},
	};
}

async function withManager(
	respond: (call: Call, storeSelected: (token: string) => Promise<boolean>) => object | Promise<object>,
	run: (fixture: {
		manager: ReturnType<typeof createIntegrationService>;
		calls: Call[];
		runtime: ReturnType<typeof createFakeRuntime>;
		storeSelected: (token: string) => Promise<boolean>;
	}) => Promise<void>,
	options?: { primary?: string; selected?: string; enterpriseEnabled?: boolean; enterpriseBaseUrl?: string },
) {
	const {
		primary = 'token-primary',
		selected = 'token-selected',
		enterpriseEnabled = false,
		enterpriseBaseUrl,
	} = options ?? {};
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const cloudProvider = GitCloudHostIntegrationId.GitHub;
	const storeSession = (
		id: string,
		token: string,
		providerId: typeof cloudProvider | typeof enterprise.providerId = cloudProvider,
		domain = 'github.com',
		baseUrl?: string,
	) =>
		configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: domain,
			baseUrl: baseUrl,
		});
	await storeSession('primary', primary);
	await storeSession('selected', selected);
	const storeEnterprise = (id: string, token: string, domain = enterpriseDomain) =>
		storeSession(id, token, enterprise.providerId, domain);
	if (enterpriseEnabled) {
		await storeEnterprise('enterprise-primary', primary);
		await storeSession(
			enterprise.connectionId,
			selected,
			enterprise.providerId,
			enterpriseDomain,
			enterpriseBaseUrl,
		);
		await storeEnterprise('other-installation', 'token-other', 'https://other.example.test');
	}

	const storeSelected = (token: string) =>
		enterpriseEnabled ? storeEnterprise(enterprise.connectionId, token) : storeSession('selected', token);
	const calls: Call[] = [];
	runtime.http.fetch = async (url, init) => {
		const headers = new Headers(init?.headers);
		const requestUrl = new URL(String(url));
		const body =
			typeof init?.body === 'string'
				? (JSON.parse(init.body) as { query: string; variables?: Record<string, unknown> })
				: { query: `GET ${requestUrl.pathname}` };
		const call = {
			url: requestUrl,
			authorization: headers.get('authorization'),
			canonicalIds: headers.get('x-github-next-global-id') === '1',
			redirect: init?.redirect,
			query: body.query.trimStart(),
			variables: body.variables,
		};
		calls.push(call);
		const result = await respond(call, storeSelected);
		return result instanceof Response ? result : Response.json(result);
	};
	const manager = createIntegrationService(runtime);
	try {
		await run({
			manager: manager,
			calls: calls,
			runtime: runtime,
			storeSelected: storeSelected,
		});
	} finally {
		manager.dispose();
		configured.dispose();
	}
}

suite('IntegrationManager GitHub.com dequeue', () => {
	const viewer = { data: { viewer: { login: 'Selected' } } };
	const address = { ...target, expectedLogin: 'selected', expectedNodeId: node.id, domain: 'https://github.com' };
	const read = { ...address, intent: 'dequeue' } as const;
	const entry = { id: 'MQE_42', state: 'AWAITING_CHECKS', position: 2 };
	const queued = { ...queueTarget.node, isInMergeQueue: true, mergeQueueEntry: entry };
	const current = { data: { repository: repository, node: queued } };
	const dequeue = {
		...observed,
		...address,
		action: 'dequeue',
		expectedEntryId: entry.id,
		expectedRepositoryId: repository.id,
	} as const;
	const receipt = { data: { dequeuePullRequest: { mergeQueueEntry: { id: entry.id } } } };
	const confirmed = { ok: true, status: 'dequeued', dequeuedEntryId: entry.id, pullRequest: snapshot };

	test('reads the entry with the other capabilities and sends only the canonical PR id once', async () => {
		await withManager(
			({ query }) => {
				if (query.startsWith('query WriteViewer')) return viewer;
				if (query.startsWith('mutation')) return receipt;

				return current;
			},
			async ({ manager, calls, runtime }) => {
				const result = await manager.resolvePullRequestWriteTarget(read);
				assert.ok(result.ok);
				assert.deepEqual(result.pullRequest, snapshot);
				assert.deepEqual(result.capabilities.dequeue, { kind: 'queued', ...entry, canDequeue: true });
				assert.deepEqual(result.capabilities.merge, { kind: 'unavailable', reason: 'blocked' });
				assert.equal(result.capabilities.edit, true);
				assert.deepEqual(await manager.writePullRequest(dequeue), confirmed);
				assert.equal(runtime.deletePullRequestsCalls, 1);
				assert.equal(calls.length, 5);
				assert.ok(
					calls.every(
						call =>
							call.authorization === 'token token-selected' &&
							call.canonicalIds &&
							call.url.origin === 'https://api.github.com',
					),
				);
				for (const i of [0, 2]) {
					assert.match(calls[i].query, /^query WriteViewer/);
					const preflight = calls[i + 1];
					assert.match(preflight.query, /^query PullRequestWriteTarget/);
					assert.match(preflight.query, /mergeQueueEntry \{ id state position \}/);
					assert.match(preflight.query, /headRefOid/);
					assert.match(preflight.query, /baseRefName/);
					assert.match(preflight.query, /viewerPermission/);
					assert.deepEqual(preflight.variables, {
						owner: repo.owner,
						repo: repo.repo,
						expectedNodeId: node.id,
					});
				}

				assert.match(calls[4].query, /^mutation dequeuePullRequest/);
				assert.deepEqual(calls[4].variables, { id: node.id });
				assert.equal(calls[4].redirect, 'error');
			},
		);
	});

	test('uses the single-mutation transport and never falls back to fetch after a lost reply', async () => {
		await withManager(
			({ query }) => (query.startsWith('query WriteViewer') ? viewer : current),
			async ({ manager, calls, runtime }) => {
				const attempts: { intent: string; redirect?: RequestInit['redirect']; body: unknown }[] = [];
				runtime.http.fetchMutation = async (_url, init, intent) => {
					assert.ok(typeof init.body === 'string');
					attempts.push({ intent: intent, redirect: init.redirect, body: JSON.parse(init.body) });
					throw new Error('lost reply');
				};
				assert.deepEqual(await manager.writePullRequest(dequeue), { ok: false, reason: 'outcome-unknown' });
				assert.equal(calls.length, 2);
				assert.ok(calls.every(call => call.query.startsWith('query')));
				assert.equal(attempts.length, 1);
				assert.partialDeepStrictEqual(attempts[0], {
					intent: 'mutation',
					redirect: 'error',
					body: { variables: { id: node.id } },
				});
			},
		);
	});

	test('keeps dequeue off Enterprise Server', async () => {
		await withManager(
			() => ({ data: { viewer: { login: enterprise.expectedLogin } } }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.resolvePullRequestWriteTarget({ ...read, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.deepEqual(await manager.writePullRequest({ ...dequeue, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.ok(calls.every(call => call.query.startsWith('query WriteViewer')));
			},
			{ enterpriseEnabled: true },
		);
	});

	for (const [label, change, reason] of [
		['another repository', { repository: { ...repository, id: 'R_other' } }, 'not-found'],
		['another PR', { id: 'PR_other' }, 'not-found'],
		['another number', { number: 12 }, 'not-found'],
		['another server', { url: enterpriseNode.url }, 'not-found'],
		['another head', { headRefOid: 'e'.repeat(40) }, 'head-changed'],
		['another base', { baseRefName: 'main' }, 'base-changed'],
		['another entry', { mergeQueueEntry: { ...entry, id: 'MQE_new' } }, 'entry-changed'],
		['missing identity', { mergeQueueEntry: { ...entry, id: '' } }, 'unknown'],
		['inconsistent membership', { mergeQueueEntry: null }, 'unknown'],
		['omitted field', { mergeQueueEntry: undefined, isInMergeQueue: false }, 'unknown'],
		['external removal', { mergeQueueEntry: null, isInMergeQueue: false }, 'not-queued'],
		['external merge', { state: 'MERGED', mergeQueueEntry: null, isInMergeQueue: false }, 'blocked'],
	] as const) {
		test(`does not dispatch on ${label}`, async () => {
			await withManager(
				({ query }) =>
					query.startsWith('query WriteViewer')
						? viewer
						: { data: { repository: repository, node: { ...queued, ...change } } },
				async ({ manager, calls, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(dequeue), { ok: false, reason: reason });
					assert.equal(runtime.deletePullRequestsCalls, 1);
					assert.equal(calls.length, 2);
					assert.ok(calls.every(call => call.query.startsWith('query')));
				},
			);
		});
	}

	test('distinguishes confirmed absence from unavailable queue data and partial resolver errors', async () => {
		const absent = { ...queueTarget.node, mergeQueueEntry: null };
		const results = [
			{ data: { repository: repository, node: absent } },
			{ data: queueTarget },
			{
				data: { repository: repository, node: absent },
				errors: [{ type: 'FORBIDDEN', path: ['node', 'mergeQueueEntry'], message: 'denied' }],
			},
		];
		await withManager(
			({ query }) => (query.startsWith('query WriteViewer') ? viewer : results.shift()!),
			async ({ manager }) => {
				const first = await manager.resolvePullRequestWriteTarget(read);
				assert.ok(first.ok);
				assert.deepEqual(first.capabilities.dequeue, { kind: 'not-queued' });
				const second = await manager.resolvePullRequestWriteTarget(read);
				assert.ok(second.ok);
				assert.deepEqual(second.capabilities.dequeue, { kind: 'unavailable', reason: 'unknown' });
				assert.deepEqual(await manager.resolvePullRequestWriteTarget(read), { ok: false, reason: 'forbidden' });
			},
		);
	});

	test('rechecks the selected login and permission on each request', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query WriteViewer')
					? viewer
					: { data: { repository: { ...repository, viewerPermission: 'READ' }, node: queued } },
			async ({ manager, calls }) => {
				const result = await manager.resolvePullRequestWriteTarget(read);
				assert.ok(result.ok);
				assert.deepEqual(result.capabilities.dequeue, { kind: 'queued', ...entry, canDequeue: false });
				assert.deepEqual(await manager.writePullRequest(dequeue), { ok: false, reason: 'forbidden' });
				assert.deepEqual(await manager.writePullRequest({ ...dequeue, expectedLogin: 'other' }), {
					ok: false,
					reason: 'no-connection',
				});
				assert.deepEqual(await manager.writePullRequest({ ...dequeue, expectedLogin: '' }), {
					ok: false,
					reason: 'invalid-input',
				});
				assert.deepEqual(await manager.writePullRequest({ ...dequeue, expectedRepositoryId: 'R_other' }), {
					ok: false,
					reason: 'not-found',
				});
				assert.ok(calls.every(call => call.query.startsWith('query')));
			},
		);
	});

	for (const when of ['preflight', 'dispatch']) {
		test(`handles credential replacement during ${when}`, async () => {
			await withManager(
				async ({ query }, storeSelected) => {
					if (query.startsWith('query WriteViewer')) return viewer;

					const mutation = query.startsWith('mutation');
					if (mutation === (when === 'dispatch')) {
						await storeSelected('replacement');
					}

					return mutation ? receipt : current;
				},
				async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequest(dequeue),
						when === 'dispatch'
							? { ...confirmed, credentialChanged: true }
							: { ok: false, reason: 'no-connection' },
					);
					assert.equal(calls.length, when === 'dispatch' ? 3 : 2);
				},
			);
		});
	}

	for (const [label, response, reason] of [
		['no payload', { data: { dequeuePullRequest: null } }, 'outcome-unknown'],
		['null entry', { data: { dequeuePullRequest: { mergeQueueEntry: null } } }, 'outcome-unknown'],
		[
			'different entry',
			{ data: { dequeuePullRequest: { mergeQueueEntry: { id: 'MQE_new' } } } },
			'outcome-unknown',
		],
		[
			'resolver error',
			{ errors: [{ type: 'FORBIDDEN', path: ['dequeuePullRequest', 'mergeQueueEntry'], message: 'denied' }] },
			'outcome-unknown',
		],
		['lost response', new Response('unavailable', { status: 503 }), 'outcome-unknown'],
		[
			'policy refusal',
			{ errors: [{ type: 'UNPROCESSABLE', path: ['dequeuePullRequest'], message: 'policy' }] },
			'blocked',
		],
		[
			'permission refusal',
			{ errors: [{ type: 'FORBIDDEN', path: ['dequeuePullRequest'], message: 'denied' }] },
			'forbidden',
		],
	] as const) {
		test(`does not repeat a dequeue after ${label}`, async () => {
			await withManager(
				({ query }) => {
					if (query.startsWith('query WriteViewer')) return viewer;

					return query.startsWith('mutation') ? response : current;
				},
				async ({ manager, calls, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(dequeue), { ok: false, reason: reason });
					assert.equal(calls.length, 3);
					assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
					assert.equal(runtime.deletePullRequestsCalls, 1);
				},
			);
		});
	}
});

suite('IntegrationManager GitHub pull request writes', () => {
	const operations: {
		options: PullRequestWriteOptions;
		mutation: string;
		input: object;
		result: { status: string; state: 'open' | 'closed' | 'merged'; title?: string; body?: string };
	}[] = [
		{
			options: {
				...repo,
				action: 'create',
				headRef: 'feature/change',
				baseRef: baseRef,
				title: node.title,
				expectedRepositoryId: repository.id,
			},
			mutation: 'createPullRequest',
			input: {
				repositoryId: repository.id,
				headRefName: 'feature/change',
				baseRefName: baseRef,
				title: node.title,
			},
			result: { status: 'created', state: 'open' },
		},
		{
			options: { ...target, action: 'edit', title: 'Edited', body: '' },
			mutation: 'updatePullRequest',
			input: { pullRequestId: node.id, title: 'Edited', body: '' },
			result: { status: 'updated', state: 'open', title: 'Edited', body: '' },
		},
		{
			options: { ...target, action: 'set-state', state: 'closed' },
			mutation: 'closePullRequest',
			input: { pullRequestId: node.id },
			result: { status: 'closed', state: 'closed' },
		},
		{
			options: { ...target, action: 'set-state', state: 'open' },
			mutation: 'reopenPullRequest',
			input: { pullRequestId: node.id },
			result: { status: 'reopened', state: 'open' },
		},
		{
			options: { ...merge, expectedHeadSha: headSha.toUpperCase() },
			mutation: 'mergePullRequest',
			input: { pullRequestId: node.id, expectedHeadOid: headSha, mergeMethod: 'SQUASH' },
			result: { status: 'merged', state: 'merged' },
		},
	];

	for (const { options, mutation, input, result } of operations) {
		test(`dispatches ${mutation} under the selected connection and returns the receipt`, async () => {
			const title = result.title ?? node.title;
			const body = result.body ?? node.body;
			const closedAt = '2026-11-23T10:00:00Z';
			const mergedAt = '2026-11-23T10:00:01Z';
			await withManager(
				({ query }) => {
					if (query.includes('branchProtectionRule')) return deniedBranchProtection;
					if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);

					if (query.startsWith('query')) {
						return {
							data: {
								...writeTarget,
								node: { ...node, state: mutation === 'reopenPullRequest' ? 'CLOSED' : 'OPEN' },
							},
						};
					}

					assert.match(query, new RegExp(`change: ${mutation}\\b`));
					return {
						data: {
							change: {
								pullRequest: {
									...node,
									state: result.state.toUpperCase(),
									title: title,
									body: body,
									closedAt: closedAt,
									mergedAt: result.state === 'merged' ? mergedAt : null,
								},
							},
						},
					};
				},
				async ({ manager, calls, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(options), {
						ok: true,
						status: result.status,
						pullRequest: {
							...snapshot,
							state: result.state,
							title: title,
							body: body,
							...(result.state !== 'open'
								? { closedAt: result.state === 'merged' ? mergedAt : closedAt }
								: {}),
						},
					});
					assert.deepEqual(calls.at(-1)?.variables, { input: input });
					assert.ok(
						calls.every(
							call => call.authorization === 'token token-selected' && call.url.host === 'api.github.com',
						),
					);
					assert.ok(calls.every(call => call.canonicalIds));
					assert.equal(
						calls.some(call => call.query.startsWith('query PullRequestBranchRules')),
						options.action === 'merge',
					);
					assert.equal(runtime.deletePullRequestsCalls, 1);
				},
			);
		});
	}

	test('reports direct strategies across every rules page and uses the canonical node from a legacy alias', async () => {
		await withManager(
			({ query, variables }) => {
				if (!query.startsWith('query PullRequestBranchRules')) return { data: writeTarget };

				assert.equal(variables?.id, baseRefId);
				return variables?.cursor == null
					? branchRules([{ type: 'REQUIRED_LINEAR_HISTORY', parameters: null }], 'page-two')
					: branchRules([{ type: 'PULL_REQUEST', parameters: { allowedMergeMethods: ['SQUASH'] } }]);
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.resolvePullRequestWriteTarget(target), {
					ok: true,
					pullRequest: snapshot,
					capabilities: {
						edit: true,
						close: true,
						reopen: false,
						markReady: false,
						convertToDraft: true,
						requestReviews: true,
						retarget: true,
						updateBranch: { kind: 'unavailable', reason: 'blocked' },
						merge: { kind: 'direct', methods: ['squash'], defaultMethod: undefined },
						autoMerge: { kind: 'available', via: 'direct', methods: ['squash'], defaultMethod: undefined },
					},
				});
				assert.deepEqual(calls[0].variables, {
					owner: 'org',
					repo: 'repo',
					expectedNodeId: target.expectedNodeId,
				});
				assert.equal(calls.length, 3);
				assert.deepEqual(calls[2].variables, { id: baseRefId, cursor: 'page-two' });
			},
		);
	});

	test('keeps edit and state capabilities when the selected viewer cannot read merge rules', async () => {
		await withManager(
			({ query }) => {
				if (query.includes('branchProtectionRule')) return deniedBranchProtection;
				if (query.startsWith('query PullRequestBranchRules')) {
					return {
						errors: [
							{ type: 'FORBIDDEN', message: 'Effective rules are restricted', path: ['node', 'rules'] },
						],
					};
				}
				return { data: writeTarget };
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.resolvePullRequestWriteTarget(target), {
					ok: true,
					pullRequest: snapshot,
					capabilities: {
						edit: true,
						close: true,
						reopen: false,
						markReady: false,
						convertToDraft: true,
						requestReviews: true,
						retarget: true,
						updateBranch: { kind: 'unavailable', reason: 'blocked' },
						merge: { kind: 'unavailable', reason: 'forbidden' },
						autoMerge: { kind: 'unavailable', reason: 'forbidden' },
					},
				});
			},
		);
	});

	test('honors linear history from the viewer-visible ref policy before offering or dispatching a merge commit', async () => {
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestBranchRules')) {
					assert.match(query, /refUpdateRule\s*\{\s*requiresLinearHistory\s*\}/);
					return branchRules([], undefined, true);
				}
				return { data: writeTarget };
			},
			async ({ manager, calls }) => {
				const capability = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(capability.ok);
				assert.deepEqual(capability.capabilities.merge, {
					kind: 'direct',
					methods: ['squash', 'rebase'],
					defaultMethod: undefined,
				});
				assert.deepEqual(await manager.writePullRequest({ ...merge, mergeMethod: 'merge' }), {
					ok: false,
					reason: 'blocked',
				});
				assert.ok(calls.every(call => call.query.startsWith('query')));
			},
		);
	});

	test('distinguishes repository create access from an unknown viewer permission', async () => {
		const repositories = [
			repository,
			{ ...repository, viewerPermission: 'READ' },
			{ ...repository, viewerPermission: 'TRIAGE' },
			{ ...repository, viewerPermission: null },
			{ ...repository, isArchived: true },
		];
		await withManager(
			() => ({ data: { repository: repositories.shift() } }),
			async ({ manager, calls }) => {
				for (const canCreate of [true, true, true, undefined, false]) {
					assert.deepEqual(await manager.getPullRequestCreateCapability(repo), {
						ok: true,
						repositoryId: repository.id,
						canCreate: canCreate,
						draft: true,
					});
				}

				assert.ok(calls.every(call => call.query.startsWith('query PullRequestCreateCapability')));
			},
		);
	});

	for (const viewerPermission of ['READ', 'TRIAGE']) {
		test(`lets GitHub authorize creation from existing refs for a ${viewerPermission} viewer`, async () => {
			await withManager(
				({ query }) =>
					query.startsWith('query')
						? { data: { repository: { ...repository, viewerPermission: viewerPermission } } }
						: { data: { change: { pullRequest: node } } },
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(operations[0].options), {
						ok: true,
						status: 'created',
						pullRequest: snapshot,
					});
					assert.equal(calls.length, 2);
					assert.match(calls[1].query, /\bcreatePullRequest\(/);
					assert.equal(calls[1].authorization, 'token token-selected');
				},
			);
		});
	}

	test('rejects a mutated repository name or PR identity without dispatch', async () => {
		await withManager(
			({ query }) => ({
				data: query.startsWith('query PullRequestCreateTarget')
					? { repository: { ...repository, id: 'R_different' } }
					: { ...writeTarget, node: { ...node, repository: { ...repository, id: 'R_foreign' } } },
			}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'Edited' }), {
					ok: false,
					reason: 'not-found',
				});
				assert.deepEqual(
					await manager.writePullRequest({
						...repo,
						action: 'create',
						title: node.title,
						headRef: 'feature/change',
						baseRef: baseRef,
						expectedRepositoryId: repository.id,
					}),
					{ ok: false, reason: 'not-found' },
				);
				assert.equal(calls.length, 2);
				assert.ok(calls.every(call => call.query.startsWith('query')));
			},
		);
	});

	test('rejects unscoped Enterprise and missing cloud connections without sending traffic', async () => {
		await withManager(
			() => assert.fail('must not contact GitHub'),
			async ({ manager }) => {
				assert.deepEqual(
					await manager.writePullRequest({
						...merge,
						providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
					}),
					{
						ok: false,
						reason: 'invalid-input',
					},
				);
				assert.deepEqual(await manager.writePullRequest({ ...merge, connectionId: 'missing' }), {
					ok: false,
					reason: 'no-connection',
				});
			},
		);
	});

	test('rejects stale head or base and invalidates cached pull requests', async () => {
		await withManager(
			() => ({ data: writeTarget }),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest({ ...merge, expectedHeadSha: 'e'.repeat(40) }), {
					ok: false,
					reason: 'head-changed',
				});
				assert.deepEqual(await manager.writePullRequest({ ...merge, expectedBaseRef: 'previous-base' }), {
					ok: false,
					reason: 'base-changed',
				});
				assert.equal(runtime.deletePullRequestsCalls, 2);
				assert.equal(calls.length, 2);
				assert.ok(calls.every(call => call.query.startsWith('query PullRequestWriteTarget')));
			},
		);
	});

	test('does not dispatch after the selected credential changes during preflight', async () => {
		await withManager(
			async ({ query }, storeSelected) => {
				assert.match(query, /^query PullRequestWriteTarget\b/);
				await storeSelected('replacement-token');
				return { data: writeTarget };
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'Edited' }), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(calls.length, 1);
			},
		);
	});

	test('returns the confirmed edit even if the credential changes during the mutation and the response has partial errors', async () => {
		await withManager(
			async ({ query }, storeSelected) => {
				if (query.startsWith('query')) return { data: writeTarget };

				await storeSelected('replacement-token');
				return {
					data: { change: { pullRequest: { ...node, title: 'Edited' } } },
					errors: [{ type: 'FORBIDDEN', message: 'refused field', path: ['change', 'pullRequest', 'field'] }],
				};
			},
			async ({ manager, runtime }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'Edited' }), {
					ok: true,
					status: 'updated',
					pullRequest: { ...snapshot, title: 'Edited' },
				});
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('reports a denied provider write without returning the raw error', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: writeTarget }
					: {
							errors: [{ type: 'FORBIDDEN', message: 'confidential provider detail', path: ['change'] }],
						},
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'Edited' }), {
					ok: false,
					reason: 'forbidden',
				});
			},
		);
	});

	test('does not retry a lost mutation reply', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query') ? { data: writeTarget } : new Response('unavailable', { status: 503 }),
			async ({ manager, runtime, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'Edited' }), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(calls.length, 2);
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('uses the existing queue mutation with the expected head and routes direct merge away from the queue', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: queueTarget }
					: {
							data: { enqueuePullRequest: { mergeQueueEntry: queueEntry } },
						},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(merge), { ok: false, reason: 'blocked' });
				assert.deepEqual(await manager.writePullRequest(enqueue), {
					ok: true,
					status: 'queued',
					pullRequest: snapshot,
				});
				assert.equal(calls.length, 3);
				assert.match(calls[2].query, /^mutation enqueuePullRequest\b/);
				assert.deepEqual(calls[2].variables, { id: node.id, expectedHeadOid: headSha });
			},
		);
	});

	for (const { where, run, status, reason } of [
		{
			where: 'repository capability read',
			run: (manager: IntegrationManager) => manager.getPullRequestCreateCapability(repo),
			status: 401,
			reason: 'no-connection',
		},
		{
			where: 'branch rules read',
			run: (manager: IntegrationManager) => manager.resolvePullRequestWriteTarget(target),
			status: 401,
			reason: 'no-connection',
		},
		{
			where: 'edit mutation',
			run: (manager: IntegrationManager) => manager.writePullRequest(operations[1].options),
			status: 401,
			reason: 'no-connection',
		},
		{
			where: 'enqueue mutation',
			run: (manager: IntegrationManager) => manager.writePullRequest(enqueue),
			status: 401,
			reason: 'no-connection',
		},
		{
			where: 'enqueue mutation',
			run: (manager: IntegrationManager) => manager.writePullRequest(enqueue),
			status: 403,
			reason: 'forbidden',
		},
	]) {
		test(`keeps HTTP ${status} from the ${where} scoped to the selected connection`, async () => {
			await withManager(
				({ query, authorization }) => {
					if (query.startsWith('query PullRequestWriteTarget')) {
						return { data: where === 'enqueue mutation' ? queueTarget : writeTarget };
					}

					if (
						query.startsWith('query PullRequestCreateCapability') &&
						authorization !== 'token token-selected'
					) {
						return { data: { repository: repository } };
					}

					return Response.json({ message: 'Provider refused this request' }, { status: status });
				},
				async ({ manager, runtime, calls }) => {
					const backendPaths: string[] = [];
					const prompts: string[] = [];
					assert.ok(runtime.hooks);
					runtime.hooks.onReauthenticationRequired = async message => {
						prompts.push(message);
						return false;
					};
					runtime.account.getAccount = async () => ({ id: 'test' });
					runtime.account.fetchGkApi = async path => {
						backendPaths.push(path);
						const accessToken = path.endsWith('/refresh') ? 'token-refreshed' : 'token-selected';
						return cloudToken(accessToken);
					};

					assert.deepEqual(await run(manager), { ok: false, reason: reason });
					assert.deepEqual(backendPaths, []);
					assert.equal(calls.at(-1)?.authorization, 'token token-selected');
					const writes = calls.filter(call => call.query.startsWith('mutation')).length;

					assert.equal(
						(await manager.getPullRequestCreateCapability({ ...repo, connectionId: 'primary' })).ok,
						true,
					);
					assert.deepEqual(backendPaths, []);
					const next = await manager.getPullRequestCreateCapability(repo);
					if (status === 401) {
						assert.equal(next.ok, true);
						assert.equal(calls.at(-1)?.authorization, 'token token-refreshed');
						assert.deepEqual(backendPaths, [
							'v1/provider-tokens/tokens/selected',
							'v1/provider-tokens/tokens/selected/refresh',
						]);
					} else {
						assert.deepEqual(next, { ok: false, reason: 'forbidden' });
						assert.deepEqual(backendPaths, []);
					}
					assert.deepEqual(prompts, []);
					assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, writes);
				},
			);
		});
	}

	test('keeps a concurrent replacement when recovery finishes with an older credential', async () => {
		const refreshStarted = defer<void>();
		const finishRefresh = defer<void>();
		let refreshes = 0;
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
				if (query.startsWith('query')) return { data: { repository: repository } };

				return Response.json({ message: 'Revoked credential' }, { status: 401 });
			},
			async ({ manager, runtime, calls, storeSelected }) => {
				runtime.account.getAccount = async () => ({ id: 'test' });
				runtime.account.fetchGkApi = async path => {
					if (!path.endsWith('/refresh')) {
						return cloudToken(refreshes === 0 ? 'token-selected' : 'concurrent-replacement');
					}

					if (++refreshes === 1) {
						refreshStarted.fulfill();
						await finishRefresh.promise;
						return cloudToken('older-refresh-result');
					}

					return cloudToken('token-recovered');
				};
				assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
				const reading = manager.getPullRequestCreateCapability(repo);
				await refreshStarted.promise;
				try {
					await storeSelected('concurrent-replacement');
				} finally {
					finishRefresh.fulfill();
				}
				assert.equal((await reading).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token concurrent-replacement');
				assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
				assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token token-recovered');
				assert.equal(refreshes, 2);
			},
		);
	});

	test('ignores late unauthorized replies for a replaced credential', async () => {
		await withManager(
			async ({ authorization, query }, storeSelected) => {
				if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
				if (authorization === 'token token-selected') {
					await storeSelected('token-replaced');
					return Response.json({ message: 'Revoked credential' }, { status: 401 });
				}

				return { data: { repository: repository } };
			},
			async ({ manager, runtime, calls }) => {
				const backendPaths: string[] = [];
				runtime.account.getAccount = async () => ({ id: 'test' });
				runtime.account.fetchGkApi = async path => {
					backendPaths.push(path);
					return Response.json({});
				};

				assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
				assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token token-replaced');
				assert.deepEqual(backendPaths, []);
			},
		);
	});

	for (const replacement of ['stored', 'cloud']) {
		test(`preserves a ${replacement} replacement installed after a rejected write settles`, async () => {
			await withManager(
				({ query }) => {
					if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
					if (query.startsWith('query')) return { data: { repository: repository } };

					return Response.json({ message: 'Revoked credential' }, { status: 401 });
				},
				async ({ manager, runtime, calls, storeSelected }) => {
					const backendPaths: string[] = [];
					runtime.account.getAccount = async () => ({ id: 'test' });
					runtime.account.fetchGkApi = async path => {
						backendPaths.push(path);
						return cloudToken('token-replaced');
					};

					assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
					if (replacement === 'stored') {
						await storeSelected('token-replaced');
					}
					assert.deepEqual(backendPaths, []);
					assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
					assert.equal(calls.at(-1)?.authorization, 'token token-replaced');
					assert.deepEqual(
						backendPaths,
						replacement === 'cloud' ? ['v1/provider-tokens/tokens/selected'] : [],
					);
				},
			);
		});
	}

	test('keeps a recovered credential when connection sync resolves an older fetch', async () => {
		const olderSelectedRead = defer<void>();
		const primaryReconciliation = defer<void>();
		const allowPrimaryResponse = defer<void>();
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
				if (query.startsWith('query PullRequestCreateCapability')) return { data: { repository: repository } };

				return Response.json({ message: 'Revoked credential' }, { status: 401 });
			},
			async ({ manager, runtime, calls }) => {
				runtime.account.getAccount = async () => ({ id: 'test' });
				const primary = {
					tokenId: 'primary',
					provider: 'github',
					type: 'oauth',
					domain: 'github.com',
					accountName: 'primary',
				};
				const selected = { ...primary, tokenId: 'selected', accountName: 'selected' };
				runtime.account.fetchGkApi = async path => {
					switch (path) {
						case 'v1/provider-tokens':
							return Response.json({ data: [{ ...primary, secondaries: [selected] }] });
						case 'v1/provider-tokens/github':
							return cloudToken('token-primary', 'primary');
						case 'v1/provider-tokens/tokens/primary':
							primaryReconciliation.fulfill();
							await allowPrimaryResponse.promise;
							return cloudToken('token-primary', 'primary');
						case 'v1/provider-tokens/tokens/selected':
							olderSelectedRead.fulfill();
							return cloudToken('token-selected');
						case 'v1/provider-tokens/tokens/selected/refresh':
							return cloudToken('token-recovered');
						default:
							assert.fail(`Unexpected callback path: ${path}`);
					}
				};

				const sync = manager.refreshConnections();
				try {
					await Promise.all([olderSelectedRead.promise, primaryReconciliation.promise]);
					assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
					assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
					assert.equal(calls.at(-1)?.authorization, 'token token-recovered');
				} finally {
					allowPrimaryResponse.fulfill();
				}
				await sync;
				assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token token-recovered');
			},
		);
	});

	test('uses the recovered primary when a pending forced refetch returns the rejected credential', async () => {
		const refetchStarted = defer<void>();
		const finishRefetch = defer<void>();
		let primaryToken = 'token-primary';
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
				if (query.startsWith('query PullRequestCreateCapability')) return { data: { repository: repository } };

				return Response.json({ message: 'Revoked credential' }, { status: 401 });
			},
			async ({ manager, runtime, calls }) => {
				runtime.account.getAccount = async () => ({ id: 'test' });
				runtime.account.fetchGkApi = async path => {
					switch (path) {
						case 'v1/provider-tokens':
							return Response.json({
								data: [{ provider: 'github', type: 'oauth', domain: 'github.com' }],
							});
						case 'v1/provider-tokens/github':
							refetchStarted.fulfill();
							await finishRefetch.promise;
							return cloudToken('token-primary', 'primary');
						case 'v1/provider-tokens/tokens/primary':
							return cloudToken(primaryToken, 'primary');
						case 'v1/provider-tokens/tokens/primary/refresh':
							primaryToken = 'token-recovered';
							return cloudToken(primaryToken, 'primary');
						default:
							assert.fail(`Unexpected callback path: ${path}`);
					}
				};
				const primary = { ...repo, connectionId: 'primary' };
				const sync = manager.refreshConnections();
				try {
					await refetchStarted.promise;
					assert.deepEqual(await manager.writePullRequest({ ...enqueue, ...primary }), {
						ok: false,
						reason: 'no-connection',
					});
					assert.equal((await manager.getPullRequestCreateCapability(primary)).ok, true);
				} finally {
					finishRefetch.fulfill();
				}
				await sync;
				assert.equal((await manager.getPullRequestCreateCapability(primary)).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token token-recovered');
			},
		);
	});

	test('keeps the recovered credential after a selected force refresh returns a stale absence', async () => {
		const refetchStarted = defer<void>();
		const finishRefetch = defer<void>();
		let selectedFetches = 0;
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
				if (query.startsWith('query PullRequestCreateCapability')) return { data: { repository: repository } };
				if (query.startsWith('query')) return { data: {} };

				return Response.json({ message: 'Revoked credential' }, { status: 401 });
			},
			async ({ manager, runtime, calls }) => {
				runtime.account.getAccount = async () => ({ id: 'test' });
				runtime.account.fetchGkApi = async path => {
					switch (path) {
						case 'v1/provider-tokens/tokens/selected':
							if (++selectedFetches === 1) {
								refetchStarted.fulfill();
								await finishRefetch.promise;
								return Response.json({}, { status: 404 });
							}
							return cloudToken('token-selected');
						case 'v1/provider-tokens/tokens/selected/refresh':
							return cloudToken('token-recovered');
						default:
							assert.fail(`Unexpected callback path: ${path}`);
					}
				};
				const list = manager.listPullRequestsPage({
					providerId: repo.providerId,
					connectionId: repo.connectionId,
					forceSync: true,
					repos: [{ namespace: repo.owner, name: repo.repo }],
				});
				try {
					await refetchStarted.promise;
					assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'no-connection' });
					assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
				} finally {
					finishRefetch.fulfill();
				}
				await list;
				assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
				assert.equal(calls.at(-1)?.authorization, 'token token-recovered');
				assert.equal(selectedFetches, 2);
			},
		);
	});

	test('resets strikes after a successful PR operation on the current primary credential', async () => {
		let refused = true;
		await withManager(
			() =>
				refused
					? Response.json({ message: 'Revoked credential' }, { status: 401 })
					: { data: { repository: repository } },
			async ({ manager, runtime, calls }) => {
				const primary = { ...repo, connectionId: 'primary' };
				const github = await manager.get(GitCloudHostIntegrationId.GitHub);
				assert.equal(await github.isConnected(), true);
				runtime.account.getAccount = async () => ({ id: 'test' });
				runtime.account.fetchGkApi = async () => cloudToken('token-primary', 'primary');
				assert.deepEqual(await manager.getPullRequestCreateCapability(primary), {
					ok: false,
					reason: 'no-connection',
				});
				refused = false;
				assert.equal((await manager.getPullRequestCreateCapability(primary)).ok, true);
				assert.equal(await github.isConnected(), true);
				for (let index = 0; index < 5; index++) {
					refused = true;
					assert.deepEqual(await manager.getPullRequestCreateCapability(primary), {
						ok: false,
						reason: 'no-connection',
					});
					refused = false;
					assert.equal((await manager.getPullRequestCreateCapability(primary)).ok, true);
				}
				await setImmediate();
				assert.equal(github.maybeConnected, true);
				assert.ok(calls.every(call => call.authorization === 'token token-primary'));
			},
		);
	});

	test('returns the provider rate-limit outcome from the queue mutation', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: queueTarget }
					: { errors: [{ type: 'RATE_LIMITED', message: 'Request limit reached' }] },
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: 'rate-limit' });
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			},
		);
	});

	for (const [type, reason] of [
		['NOT_FOUND', 'not-found'],
		['INSUFFICIENT_SCOPES', 'forbidden'],
		['BAD_USER_INPUT', 'invalid-input'],
		['UNPROCESSABLE', 'blocked'],
	]) {
		test(`preserves the definitive ${type} queue refusal`, async () => {
			await withManager(
				({ query }) =>
					query.startsWith('query')
						? { data: queueTarget }
						: {
								errors: [
									{
										type: type,
										message: 'The queue request was refused',
										path: ['enqueuePullRequest'],
									},
								],
							},
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(enqueue), { ok: false, reason: reason });
					assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
				},
			);
		});
	}

	for (const superseded of [false, true]) {
		test(
			superseded
				? 'skips a superseded custom recovery'
				: 'recovers a custom connection using the host refresh flag',
			async () => {
				const probeStarted = defer<void>();
				const finishProbe = defer<void>();
				await withManager(
					({ query }) => {
						if (query.startsWith('query PullRequestWriteTarget')) return { data: queueTarget };
						if (query.startsWith('query')) return { data: { repository: repository } };

						return Response.json({ message: 'Revoked credential' }, { status: 401 });
					},
					async ({ runtime, manager, calls }) => {
						const changes = new Emitter<void>();
						const refreshed: string[] = [];
						let token = 'custom-rejected';
						let pauseNextRead = false;
						assert.ok(runtime.hooks);
						runtime.hooks.createAuthenticationProvider = async () => ({
							onDidChange: changes.event,
							getSession: async ({ connectionId }, options) => {
								assert.equal(connectionId, 'selected');
								if (options?.refreshRejectedToken) {
									refreshed.push(connectionId);
									token = 'custom-refreshed';
								}
								const session: ProviderAuthenticationSession = {
									id: connectionId,
									accessToken: token,
									account: { id: 'custom-account', label: 'Custom account' },
									scopes: ['repo'],
									cloud: true,
									type: 'oauth',
									domain: 'github.com',
								};
								if (pauseNextRead) {
									pauseNextRead = false;
									probeStarted.fulfill();
									await finishProbe.promise;
								}
								return session;
							},
							deleteSession: async () => {},
							deleteAllSessions: async () => {},
							dispose: () => changes.dispose(),
						});
						assert.deepEqual(await manager.writePullRequest(enqueue), {
							ok: false,
							reason: 'no-connection',
						});
						assert.deepEqual(refreshed, []);
						if (superseded) {
							pauseNextRead = true;
							const pending = manager.getPullRequestCreateCapability(repo);
							await probeStarted.promise;
							try {
								token = 'custom-replacement';
								assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
							} finally {
								finishProbe.fulfill();
							}
							assert.deepEqual(await pending, { ok: false, reason: 'no-connection' });
							assert.equal(calls.at(-1)?.authorization, 'token custom-replacement');
							assert.deepEqual(refreshed, []);
							assert.deepEqual(await manager.writePullRequest(enqueue), {
								ok: false,
								reason: 'no-connection',
							});
						}
						assert.equal((await manager.getPullRequestCreateCapability(repo)).ok, true);
						assert.equal(calls.at(-1)?.authorization, 'token custom-refreshed');
						assert.deepEqual(refreshed, ['selected']);
					},
				);
			},
		);
	}

	for (const { entry, error, expected } of [
		{ entry: queueEntry, error: 'FORBIDDEN', expected: { ok: true, status: 'queued', pullRequest: snapshot } },
		{ entry: queueEntry, error: 'RATE_LIMITED', expected: { ok: true, status: 'queued', pullRequest: snapshot } },
		{ entry: null, error: 'FORBIDDEN', expected: { ok: false, reason: 'outcome-unknown' } },
	]) {
		test(`classifies nested ${error} in a queue response ${entry == null ? 'without' : 'with'} a receipt`, async () => {
			await withManager(
				({ query }) =>
					query.startsWith('query')
						? { data: queueTarget }
						: {
								data: { enqueuePullRequest: { mergeQueueEntry: entry } },
								errors: [
									{
										type: error,
										message: 'refused nested field',
										path: ['enqueuePullRequest', 'mergeQueueEntry', 'mergeQueue', 'url'],
									},
								],
							},
				async ({ manager, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(enqueue), expected);
					assert.equal(runtime.deletePullRequestsCalls, 1);
				},
			);
		});
	}

	test('never shares an enqueue result across credentials with the same logging microhash', async () => {
		const tokens = { primary: 'fixture-25', selected: 'fixture-31' };
		assert.equal(microhash(tokens.primary, 3), microhash(tokens.selected, 3));
		const arrivedFirstWrite = defer<void>();
		const releaseFirstWrite = defer<void>();
		const arrivedSecondQuery = defer<void>();
		await withManager(
			async ({ authorization, query }) => {
				if (query.startsWith('query')) {
					if (authorization === `token ${tokens.selected}`) {
						arrivedSecondQuery.fulfill();
					}
					return { data: queueTarget };
				}

				if (authorization === `token ${tokens.primary}`) {
					arrivedFirstWrite.fulfill();
					await releaseFirstWrite.promise;
					return { data: { enqueuePullRequest: { mergeQueueEntry: queueEntry } } };
				}

				return { errors: [{ type: 'FORBIDDEN', message: 'cannot queue', path: ['enqueuePullRequest'] }] };
			},
			async ({ manager, calls }) => {
				const first = manager.writePullRequest({ ...enqueue, connectionId: 'primary' });
				await arrivedFirstWrite.promise;
				const second = manager.writePullRequest(enqueue);
				await arrivedSecondQuery.promise;
				await setImmediate();
				releaseFirstWrite.fulfill();
				assert.deepEqual(await Promise.all([first, second]), [
					{ ok: true, status: 'queued', pullRequest: snapshot },
					{ ok: false, reason: 'forbidden' },
				]);
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 2);
			},
			tokens,
		);
	});
});

function enterpriseMergeSchema(query: string, options?: { queue?: boolean; expectedHead?: boolean }) {
	const { queue = true, expectedHead = true } = options ?? {};
	const fields = (...names: string[]) => ({ fields: names.map(name => ({ name: name })) });
	const schema = {
		mutation: fields('mergePullRequest', ...(queue ? ['enqueuePullRequest'] : [])),
		pr: fields(...(queue ? ['isInMergeQueue', 'isMergeQueueEnabled'] : [])),
		ref: fields('refUpdateRule'),
		legacy: fields('requiresLinearHistory'),
		enqueue: queue
			? { inputFields: [{ name: 'pullRequestId' }, ...(expectedHead ? [{ name: 'expectedHeadOid' }] : [])] }
			: null,
		enqueuePayload: queue ? fields('mergeQueueEntry') : null,
		entry: queue ? fields('id', 'pullRequest') : null,
		merge: { inputFields: [{ name: 'pullRequestId' }, { name: 'expectedHeadOid' }, { name: 'mergeMethod' }] },
	};
	const aliases = Array.from(query.matchAll(/\b(\w+):\s*__type\b/g), match => match[1]);
	const inputTypes = aliases.filter(alias => alias === 'enqueue' || alias === 'merge');
	assert.ok(inputTypes.length <= 2, 'Enterprise Server limits __Type.inputFields to two selections');
	assert.ok(aliases.length - inputTypes.length <= 2, 'Enterprise Server limits __Type.fields to two selections');

	return { data: Object.fromEntries(Object.entries(schema).filter(([alias]) => aliases.includes(alias))) };
}

type DraftSchemaMember =
	| 'draft'
	| 'markPullRequestReadyForReview'
	| 'convertPullRequestToDraft'
	| 'planFeatures'
	| 'viewerDidAuthor'
	| 'isInMergeQueue'
	| 'isMergeQueueEnabled'
	| 'enqueuePullRequest';

function enterpriseDraftSchema(query: string, missing: readonly DraftSchemaMember[] = []) {
	const present = (name: DraftSchemaMember) => !missing.includes(name);
	const members = (...names: string[]) =>
		names.filter(name => present(name as DraftSchemaMember)).map(name => ({ name: name }));
	const schema: Record<string, object | null> = {
		mutation: {
			fields: members(
				'createPullRequest',
				'markPullRequestReadyForReview',
				'convertPullRequestToDraft',
				'enqueuePullRequest',
			),
		},
		pr: { fields: members('isDraft', 'viewerDidAuthor', 'isInMergeQueue', 'isMergeQueueEnabled') },
		create: { inputFields: members('repositoryId', 'draft') },
		ready: present('markPullRequestReadyForReview') ? { inputFields: [{ name: 'pullRequestId' }] } : null,
		repository: { fields: members('id', 'planFeatures') },
		plan: present('planFeatures') ? { fields: [{ name: 'draftPullRequests' }] } : null,
		convert: present('convertPullRequestToDraft') ? { inputFields: [{ name: 'pullRequestId' }] } : null,
	};
	const aliases = Array.from(query.matchAll(/\b(\w+):\s*__type\b/g), match => match[1]);
	const inputTypes = aliases.filter(alias => alias === 'create' || alias === 'ready' || alias === 'convert');
	assert.ok(inputTypes.length <= 2, 'Enterprise Server limits __Type.inputFields to two selections');
	assert.ok(aliases.length - inputTypes.length <= 2, 'Enterprise Server limits __Type.fields to two selections');

	return { data: Object.fromEntries(Object.entries(schema).filter(([alias]) => aliases.includes(alias))) };
}

suite('IntegrationManager GitHub Enterprise Server pull request writes', () => {
	const viewer = { data: { viewer: { login: 'enterpriseuser' } } };
	const targetResponse = { data: { repository: repository, node: enterpriseNode } };
	const create = {
		...enterprise,
		action: 'create',
		headRef: 'feature/change',
		baseRef: baseRef,
		title: node.title,
		expectedRepositoryId: repository.id,
	} as const;
	const edit = { ...enterpriseTarget, action: 'edit', title: 'New title' } as const;

	test('requires a full installation origin, the selected connection, and its live login', async () => {
		await withManager(
			() => viewer,
			async ({ manager, calls }) => {
				for (const domain of [
					undefined,
					'ghe.example.test:8443',
					`${enterpriseDomain}/api/v3`,
					`${enterpriseDomain}?x=1`,
					'https://github.com:8443',
				]) {
					assert.deepEqual(
						await manager.resolvePullRequestWriteTarget({ ...enterpriseTarget, domain: domain }),
						{
							ok: false,
							reason: 'invalid-input',
						},
					);
				}

				assert.deepEqual(
					await manager.resolvePullRequestWriteTarget({ ...enterpriseTarget, expectedLogin: undefined }),
					{
						ok: false,
						reason: 'invalid-input',
					},
				);
				for (const scope of [
					{ domain: 'https://ghe.example.test:8443' },
					{ connectionId: 'other-installation' },
				]) {
					assert.deepEqual(await manager.resolvePullRequestWriteTarget({ ...enterpriseTarget, ...scope }), {
						ok: false,
						reason: 'no-connection',
					});
				}

				assert.equal(calls.length, 0);
				assert.deepEqual(await manager.writePullRequest({ ...edit, expectedLogin: 'someone-else' }), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(calls.length, 1);
				assert.equal(calls[0].authorization, 'token token-selected');
				assert.equal(calls[0].url.href, `${enterpriseDomain}/api/graphql`);
				assert.equal(calls[0].redirect, 'error');
				assert.equal(calls[0].canonicalIds, false);
			},
			{ enterpriseEnabled: true },
		);
	});

	for (const path of ['/instance/api/v3', '/api/v4']) {
		test(`rejects a configured Enterprise connection at ${path} before contacting GitHub`, async () => {
			await withManager(
				() => assert.fail('a path-bearing connection must not reach GitHub'),
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
						ok: false,
						reason: 'no-connection',
					});
					assert.deepEqual(await manager.resolvePullRequestWriteTarget(enterpriseTarget), {
						ok: false,
						reason: 'no-connection',
					});
					assert.deepEqual(await manager.writePullRequest(edit), { ok: false, reason: 'no-connection' });
					assert.equal(calls.length, 0);
				},
				{ enterpriseEnabled: true, enterpriseBaseUrl: `${enterpriseDomain}${path}` },
			);
		});

		test(`rejects an Enterprise credential moved to ${path} after configuration`, async () => {
			await withManager(
				() => assert.fail('the credential must stay on the approved root installation'),
				async ({ manager, runtime, calls }) => {
					const key = `integration.auth.cloud:${enterprise.providerId}|${enterprise.connectionId}`;
					const stored = await runtime.storage.getSecret(key);
					assert.ok(stored);
					const selected = JSON.parse(stored) as ProviderAuthenticationSession;
					await runtime.storage.storeSecret(
						key,
						JSON.stringify({
							...selected,
							baseUrl: `${enterpriseDomain}${path}`,
						}),
					);
					const configured = manager
						.getConfigured(enterprise.providerId)
						.find(connection => connection.id === enterprise.connectionId);
					assert.equal(configured?.baseUrl, enterpriseDomain);

					assert.deepEqual(await manager.writePullRequest(edit), { ok: false, reason: 'no-connection' });
					assert.equal(calls.length, 0);
				},
				{ enterpriseEnabled: true, enterpriseBaseUrl: enterpriseDomain },
			);
		});
	}

	for (const path of ['/api', '/api/v3']) {
		test(`accepts the ${path} alias on the configured Enterprise connection and credential`, async () => {
			await withManager(
				call => {
					if (call.query.startsWith('query WriteViewer')) return viewer;
					if (call.query.startsWith('query PullRequestDraftSchema')) return enterpriseDraftSchema(call.query);

					return { data: { repository: repository } };
				},
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
						ok: true,
						repositoryId: repository.id,
						canCreate: true,
						draft: true,
					});
					assert.deepEqual(
						calls.map(call => call.url.href),
						Array.from<string>({ length: 4 }).fill(`${enterpriseDomain}/api/graphql`),
					);
				},
				{ enterpriseEnabled: true, enterpriseBaseUrl: `${enterpriseDomain}${path}` },
			);
		});
	}

	test('pins the repository for create and checks both branches in the receipt', async () => {
		await withManager(
			call => {
				if (call.query.startsWith('query WriteViewer')) return viewer;
				if (call.query.startsWith('query PullRequestDraftSchema')) return enterpriseDraftSchema(call.query);
				if (call.query.startsWith('query PullRequestCreateTarget')) {
					assert.doesNotMatch(call.query, /planFeatures/);
					return { data: { repository: repository } };
				}
				if (call.query.startsWith('query PullRequestCreate')) return { data: { repository: repository } };

				const { input } = call.variables ?? {};
				assert.deepEqual(input, {
					repositoryId: repository.id,
					baseRefName: baseRef,
					headRefName: create.headRef,
					title: create.title,
				});
				return { data: { change: { pullRequest: { ...enterpriseNode, headRefName: create.headRef } } } };
			},
			async ({ manager, calls, runtime }) => {
				const invalidated: unknown[] = [];
				runtime.cache.deletePullRequests = scope => invalidated.push(scope);
				assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
					ok: true,
					repositoryId: repository.id,
					canCreate: true,
					draft: true,
				});
				const schemaReads = calls.length;
				assert.deepEqual(await manager.writePullRequest({ ...create, expectedRepositoryId: undefined }), {
					ok: false,
					reason: 'invalid-input',
				});
				assert.deepEqual(
					await manager.writePullRequest({ ...create, expectedRepositoryId: 'other-repository' }),
					{
						ok: false,
						reason: 'not-found',
					},
				);
				assert.deepEqual(await manager.writePullRequest(create), {
					ok: true,
					status: 'created',
					pullRequest: { ...enterpriseSnapshot, headRef: create.headRef },
				});
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
				assert.equal(
					calls.slice(schemaReads).filter(call => call.query.startsWith('query PullRequestDraftSchema'))
						.length,
					0,
					'a create that is not a draft reads no draft schema',
				);
				assert.deepEqual(invalidated, [{ id: enterprise.providerId, domain: enterpriseDomain }]);
			},
			{ enterpriseEnabled: true, enterpriseBaseUrl: `${enterpriseDomain}/api/v3` },
		);
	});

	test('keeps edit and state changes available when merge policy is unavailable', async () => {
		let state = 'OPEN';
		await withManager(
			call => {
				if (call.query.startsWith('query WriteViewer')) return viewer;
				if (call.query.startsWith('query PullRequestMergeSchema')) {
					return call.query.startsWith('query PullRequestMergeSchemaBranch')
						? deniedBranchProtection
						: enterpriseMergeSchema(call.query);
				}

				if (call.query.startsWith('query PullRequestWriteTarget')) {
					assert.doesNotMatch(call.query, /stack|viewerDefaultMergeMethod|isMergeQueueEnabled|planFeatures/);
					return { data: { repository: repository, node: { ...enterpriseNode, state: state } } };
				}
				if (call.query.includes('updatePullRequest')) {
					return { data: { change: { pullRequest: { ...enterpriseNode, title: edit.title } } } };
				}
				if (call.query.includes('closePullRequest')) {
					state = 'CLOSED';
					return { data: { change: { pullRequest: { ...enterpriseNode, state: state } } } };
				}
				if (call.query.includes('reopenPullRequest')) {
					state = 'OPEN';
					return { data: { change: { pullRequest: enterpriseNode } } };
				}

				return assert.fail(call.query);
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.resolvePullRequestWriteTarget(enterpriseTarget), {
					ok: true,
					pullRequest: enterpriseSnapshot,
					capabilities: {
						edit: true,
						close: true,
						reopen: false,
						markReady: false,
						convertToDraft: false,
						requestReviews: false,
						retarget: false,
						updateBranch: { kind: 'unavailable', reason: 'unsupported' },
						autoMerge: { kind: 'unavailable', reason: 'unsupported' },
						merge: { kind: 'unavailable', reason: 'forbidden' },
					},
				});
				assert.deepEqual(await manager.writePullRequest(edit), {
					ok: true,
					status: 'updated',
					pullRequest: { ...enterpriseSnapshot, title: edit.title },
				});
				assert.deepEqual(
					await manager.writePullRequest({ ...enterpriseTarget, action: 'set-state', state: 'closed' }),
					{
						ok: true,
						status: 'closed',
						pullRequest: { ...enterpriseSnapshot, state: 'closed' },
					},
				);
				assert.deepEqual(
					await manager.writePullRequest({ ...enterpriseTarget, action: 'set-state', state: 'open' }),
					{
						ok: true,
						status: 'reopened',
						pullRequest: enterpriseSnapshot,
					},
				);
			},
			{ enterpriseEnabled: true },
		);
	});

	test('reads active rules on a schema without queue support and checks the base again before direct merge', async () => {
		let retarget = true;
		let receiptBase = 'other';
		await withManager(
			call => {
				if (call.query.startsWith('query WriteViewer')) return viewer;
				if (call.query.startsWith('query PullRequestMergeSchema')) {
					return enterpriseMergeSchema(call.query, { queue: false });
				}

				if (call.query.startsWith('GET ')) {
					assert.equal(call.url.origin, enterpriseDomain);
					assert.equal(call.url.pathname, '/api/v3/repos/Org/Repo/rules/branches/release%2Fstable');
					assert.equal(call.authorization, 'token token-selected');
					assert.equal(call.redirect, 'error');
					if (call.url.searchParams.get('page') === '1') {
						return Response.json(
							[{ type: 'pull_request', parameters: { required_approving_review_count: 1 } }],
							{
								headers: { link: '<https://unrelated.example.test/>; rel="next"' },
							},
						);
					}

					assert.equal(call.url.searchParams.get('page'), '2');
					return [{ type: 'pull_request', parameters: { allowed_merge_methods: ['squash', 'merge'] } }];
				}
				if (call.query.startsWith('query PullRequestLegacyBranchRule')) {
					return { data: { node: { id: baseRefId, refUpdateRule: { requiresLinearHistory: true } } } };
				}

				if (call.query.startsWith('query PullRequestWriteTarget')) {
					return retarget && call.variables?.expectedNodeId === node.id
						? { data: { repository: repository, node: { ...enterpriseNode, baseRefName: 'other' } } }
						: targetResponse;
				}

				assert.deepEqual(call.variables?.input, {
					pullRequestId: node.id,
					expectedHeadOid: headSha,
					mergeMethod: 'SQUASH',
				});
				return {
					data: { change: { pullRequest: { ...enterpriseNode, state: 'MERGED', baseRefName: receiptBase } } },
				};
			},
			async ({ manager, calls }) => {
				const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
				assert.ok(result.ok);
				assert.deepEqual(result.capabilities.merge, {
					kind: 'direct',
					methods: ['squash'],
					defaultMethod: undefined,
				});
				assert.deepEqual(await manager.writePullRequest(enterpriseMerge), {
					ok: false,
					reason: 'base-changed',
				});
				assert.ok(calls.every(call => !call.query.startsWith('mutation')));

				retarget = false;
				assert.deepEqual(await manager.writePullRequest(enterpriseMerge), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
				receiptBase = baseRef;
				assert.deepEqual(await manager.writePullRequest(enterpriseMerge), {
					ok: true,
					status: 'merged',
					pullRequest: { ...enterpriseSnapshot, state: 'merged' },
				});
			},
			{ enterpriseEnabled: true },
		);
	});

	for (const expectedHead of [true, false]) {
		test(`offers the required queue only when its mutation accepts the head fence (${expectedHead})`, async () => {
			await withManager(
				call => {
					if (call.query.startsWith('query WriteViewer')) return viewer;
					if (call.query.startsWith('query PullRequestWriteTarget')) return targetResponse;
					if (call.query.startsWith('query PullRequestMergeSchema')) {
						return enterpriseMergeSchema(call.query, { expectedHead: expectedHead });
					}

					if (call.query.startsWith('query PullRequestMergeFeatures')) {
						return { data: { node: { ...enterpriseNode, isMergeQueueEnabled: true } } };
					}

					assert.match(call.query, /change: enqueuePullRequest/);
					assert.deepEqual(call.variables?.input, { pullRequestId: node.id, expectedHeadOid: headSha });
					return { data: { change: { mergeQueueEntry: { id: 'MQ_42', pullRequest: enterpriseNode } } } };
				},
				async ({ manager, calls }) => {
					const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
					assert.ok(result.ok);
					assert.deepEqual(
						result.capabilities.merge,
						expectedHead ? { kind: 'queue' } : { kind: 'unavailable', reason: 'unsupported' },
					);
					assert.deepEqual(await manager.writePullRequest(enterpriseMerge), {
						ok: false,
						reason: expectedHead ? 'blocked' : 'unsupported',
					});
					assert.deepEqual(
						await manager.writePullRequest(enterpriseEnqueue),
						expectedHead
							? { ok: true, status: 'queued', pullRequest: enterpriseSnapshot }
							: { ok: false, reason: 'unsupported' },
					);
					assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, Number(expectedHead));
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	for (const rotate of ['before', 'after'] as const) {
		test(`fences a credential rotated ${rotate} mutation dispatch`, async () => {
			await withManager(
				async (call, storeSelected) => {
					if (call.query.startsWith('query WriteViewer')) return viewer;
					if (call.query.startsWith('query PullRequestWriteTarget')) {
						if (rotate === 'before') {
							assert.equal(await storeSelected('replacement'), true);
						}

						return targetResponse;
					}

					assert.equal(rotate, 'after');
					assert.equal(await storeSelected('replacement'), true);
					return { data: { change: { pullRequest: { ...enterpriseNode, title: edit.title } } } };
				},
				async ({ manager, calls }) => {
					assert.deepEqual(
						await manager.writePullRequest(edit),
						rotate === 'before'
							? { ok: false, reason: 'no-connection' }
							: {
									ok: true,
									status: 'updated',
									credentialChanged: true,
									pullRequest: { ...enterpriseSnapshot, title: edit.title },
								},
					);
					assert.equal(
						calls.filter(call => call.query.startsWith('mutation')).length,
						Number(rotate === 'after'),
					);
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('rejects a cross-installation target and treats a cross-installation receipt as uncertain', async () => {
		let foreignTarget = true;
		await withManager(
			call => {
				if (call.query.startsWith('query WriteViewer')) return viewer;
				if (call.query.startsWith('query PullRequestWriteTarget')) {
					return foreignTarget ? { data: writeTarget } : targetResponse;
				}

				return { data: { change: { pullRequest: node } } };
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(edit), { ok: false, reason: 'not-found' });
				assert.ok(calls.every(call => !call.query.startsWith('mutation')));
				foreignTarget = false;
				assert.deepEqual(await manager.writePullRequest(edit), { ok: false, reason: 'outcome-unknown' });
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			},
			{ enterpriseEnabled: true },
		);
	});
});

suite('IntegrationManager GitHub pull request drafts', () => {
	const createDraft = {
		...repo,
		action: 'create',
		headRef: 'feature/change',
		baseRef: baseRef,
		title: node.title,
		expectedRepositoryId: repository.id,
		draft: true,
	} as const;
	const markReady = { ...target, action: 'set-draft', draft: false } as const;
	const convert = { ...target, action: 'set-draft', draft: true } as const;
	const draftNode = { ...node, isDraft: true };

	test('creates a draft, sends the draft flag, and confirms GitHub reports a draft', async () => {
		await withManager(
			({ query, variables }) => {
				if (query.startsWith('query PullRequestCreateTarget')) {
					assert.match(query, /planFeatures \{ draftPullRequests \}/);
					return { data: { repository: repository } };
				}

				assert.match(query, /change: createPullRequest\b/);
				assert.equal((variables?.input as { draft?: boolean } | undefined)?.draft, true);
				return { data: { change: { pullRequest: draftNode } } };
			},
			async ({ manager, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), {
					ok: true,
					status: 'created',
					pullRequest: { ...snapshot, draft: true },
				});
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('keeps the create input and query unchanged when draft is omitted or false', async () => {
		for (const draft of [undefined, false]) {
			await withManager(
				({ query, variables }) => {
					if (query.startsWith('query')) {
						assert.doesNotMatch(query, /planFeatures/);
						return { data: { repository: repository } };
					}

					assert.deepEqual(variables, {
						input: {
							repositoryId: repository.id,
							baseRefName: baseRef,
							headRefName: 'feature/change',
							title: node.title,
						},
					});
					return { data: { change: { pullRequest: node } } };
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.writePullRequest({ ...createDraft, draft: draft }), {
						ok: true,
						status: 'created',
						pullRequest: snapshot,
					});
				},
			);
		}
	});

	test('treats a created pull request whose draft state differs from the request as uncertain', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: { repository: repository } }
					: { data: { change: { pullRequest: node } } },
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('refuses a draft the repository plan does not allow without creating anything', async () => {
		await withManager(
			({ query }) => {
				assert.ok(query.startsWith('query'), 'must not send a mutation');
				return {
					data: {
						repository: { ...repository, isPrivate: true, planFeatures: { draftPullRequests: false } },
					},
				};
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unsupported' });
				assert.equal(calls.length, 1);
			},
		);
	});

	test('reports draft availability with the create capability', async () => {
		const plans = [{ draftPullRequests: true }, { draftPullRequests: false }, null];
		await withManager(
			({ query }) => {
				assert.match(query, /planFeatures \{ draftPullRequests \}/);
				return { data: { repository: { ...repository, planFeatures: plans.shift() } } };
			},
			async ({ manager }) => {
				for (const draft of [true, false, undefined]) {
					assert.deepEqual(await manager.getPullRequestCreateCapability(repo), {
						ok: true,
						repositoryId: repository.id,
						canCreate: true,
						draft: draft,
					});
				}
			},
		);
	});

	const capabilityCases: {
		name: string;
		node: Partial<typeof node>;
		repository?: Record<string, unknown>;
		markReady: boolean;
		convertToDraft: boolean;
	}[] = [
		{ name: 'an open ready pull request', node: {}, markReady: false, convertToDraft: true },
		{ name: 'a draft', node: { isDraft: true }, markReady: true, convertToDraft: false },
		{
			name: 'a draft authored by a triage viewer',
			node: { isDraft: true, viewerDidAuthor: true },
			repository: { viewerPermission: 'TRIAGE' },
			markReady: true,
			convertToDraft: false,
		},
		{
			name: 'a draft another author opened, for a triage viewer',
			node: { isDraft: true },
			repository: { viewerPermission: 'TRIAGE' },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a draft another author opened, when GitHub does not report the permission',
			node: { isDraft: true },
			repository: { viewerPermission: null },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a draft another author opened, for a read viewer',
			node: { isDraft: true },
			repository: { viewerPermission: 'READ' },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a draft the viewer cannot update',
			node: { isDraft: true, viewerCanUpdate: false },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a pull request in the merge queue',
			node: { isInMergeQueue: true },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a plan without drafts',
			node: {},
			repository: { planFeatures: { draftPullRequests: false } },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a draft on a plan that no longer allows drafts',
			node: { isDraft: true },
			repository: { planFeatures: { draftPullRequests: false } },
			markReady: true,
			convertToDraft: false,
		},
		{ name: 'a closed draft', node: { isDraft: true, state: 'CLOSED' }, markReady: false, convertToDraft: false },
		{
			name: 'an archived repository',
			node: { isDraft: true },
			repository: { isArchived: true },
			markReady: false,
			convertToDraft: false,
		},
	];

	for (const {
		name,
		node: nodeChanges,
		repository: repositoryChanges,
		markReady: ready,
		convertToDraft,
	} of capabilityCases) {
		test(`reports draft transitions for ${name}`, async () => {
			const changedRepository = { ...repository, ...repositoryChanges };
			await withManager(
				({ query }) => {
					if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);

					assert.match(query, /viewerDidAuthor/);
					assert.match(query, /planFeatures \{ draftPullRequests \}/);
					return {
						data: {
							repository: changedRepository,
							node: { ...node, ...nodeChanges, repository: changedRepository },
						},
					};
				},
				async ({ manager }) => {
					const result = await manager.resolvePullRequestWriteTarget(target);
					assert.ok(result.ok);
					assert.equal(result.pullRequest.draft, nodeChanges.isDraft === true);
					assert.equal(result.capabilities.markReady, ready);
					assert.equal(result.capabilities.convertToDraft, convertToDraft);
				},
			);
		});
	}

	test('marks a draft ready, which makes a direct merge available', async () => {
		let isDraft = true;
		await withManager(
			({ query, variables }) => {
				if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);
				if (query.startsWith('query')) return { data: { ...writeTarget, node: { ...node, isDraft: isDraft } } };

				assert.match(query, /change: markPullRequestReadyForReview\(input: \$input\)/);
				assert.deepEqual(variables, { input: { pullRequestId: node.id } });
				isDraft = false;
				return { data: { change: { pullRequest: node } } };
			},
			async ({ manager, runtime }) => {
				const before = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(before.ok);
				assert.deepEqual(before.capabilities.merge, { kind: 'unavailable', reason: 'blocked' });

				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: snapshot,
				});
				assert.equal(runtime.deletePullRequestsCalls, 1);

				const after = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(after.ok);
				assert.equal(after.pullRequest.draft, false);
				assert.equal(after.capabilities.merge.kind, 'direct');
			},
		);
	});

	test('marks a draft ready on a plan that no longer allows drafts', async () => {
		const noDrafts = { ...repository, planFeatures: { draftPullRequests: false } };
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);
				if (query.startsWith('query')) {
					return { data: { repository: noDrafts, node: { ...node, isDraft: true, repository: noDrafts } } };
				}

				assert.match(query, /change: markPullRequestReadyForReview\(input: \$input\)/);
				return { data: { change: { pullRequest: node } } };
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: snapshot,
				});
			},
		);
	});

	test('converts a ready pull request back to a draft, which blocks merging', async () => {
		let isDraft = false;
		await withManager(
			({ query }) => {
				if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);
				if (query.startsWith('query')) return { data: { ...writeTarget, node: { ...node, isDraft: isDraft } } };

				assert.match(query, /change: convertPullRequestToDraft\(input: \$input\)/);
				isDraft = true;
				return { data: { change: { pullRequest: draftNode } } };
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest(convert), {
					ok: true,
					status: 'converted-to-draft',
					pullRequest: { ...snapshot, draft: true },
				});
				const after = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(after.ok);
				assert.deepEqual(after.capabilities.merge, { kind: 'unavailable', reason: 'blocked' });
				assert.equal(after.capabilities.markReady, true);
				assert.deepEqual(await manager.writePullRequest(convert), { ok: false, reason: 'blocked' });
			},
		);
	});

	const refusals: {
		name: string;
		request: typeof markReady | typeof convert;
		node: Partial<typeof node>;
		repository?: Record<string, unknown>;
		reason: string;
	}[] = [
		{ name: 'marking a ready pull request ready', request: markReady, node: {}, reason: 'blocked' },
		{ name: 'converting a draft', request: convert, node: { isDraft: true }, reason: 'blocked' },
		{
			name: 'changing a closed pull request',
			request: markReady,
			node: { isDraft: true, state: 'CLOSED' },
			reason: 'blocked',
		},
		{
			name: 'converting a queued pull request',
			request: convert,
			node: { isInMergeQueue: true },
			reason: 'blocked',
		},
		{
			name: 'converting on a plan without drafts',
			request: convert,
			node: {},
			repository: { planFeatures: { draftPullRequests: false } },
			reason: 'unsupported',
		},
		{
			name: 'marking ready without write access or authorship',
			request: markReady,
			node: { isDraft: true },
			repository: { viewerPermission: 'READ' },
			reason: 'forbidden',
		},
		{
			name: 'marking ready as a triage viewer who did not author it',
			request: markReady,
			node: { isDraft: true },
			repository: { viewerPermission: 'TRIAGE' },
			reason: 'forbidden',
		},
		{
			name: 'marking ready when GitHub does not report the permission',
			request: markReady,
			node: { isDraft: true },
			repository: { viewerPermission: null },
			reason: 'unknown',
		},
		{
			name: 'converting when GitHub does not report the plan',
			request: convert,
			node: {},
			repository: { planFeatures: null },
			reason: 'unsupported',
		},
		{
			name: 'marking ready when the viewer cannot update it',
			request: markReady,
			node: { isDraft: true, viewerCanUpdate: false },
			reason: 'forbidden',
		},
		{
			name: 'changing a pull request in an archived repository',
			request: markReady,
			node: { isDraft: true },
			repository: { isArchived: true },
			reason: 'blocked',
		},
	];

	for (const { name, request, node: nodeChanges, repository: repositoryChanges, reason } of refusals) {
		test(`refuses ${name} without sending a mutation`, async () => {
			const changedRepository = { ...repository, ...repositoryChanges };
			await withManager(
				({ query }) => {
					assert.ok(query.startsWith('query'), 'must not send a mutation');
					return {
						data: {
							repository: changedRepository,
							node: { ...node, ...nodeChanges, repository: changedRepository },
						},
					};
				},
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(request), { ok: false, reason: reason });
					assert.equal(calls.length, 1);
				},
			);
		});
	}

	test('maps a GitHub policy refusal to blocked and a denied write to forbidden', async () => {
		const errors = [
			{ type: 'UNPROCESSABLE', message: 'Pull request is not in a state to be marked ready', path: ['change'] },
			{ type: 'FORBIDDEN', message: 'Resource not accessible by integration', path: ['change'] },
		];
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: { ...writeTarget, node: draftNode } }
					: { data: { change: null }, errors: [errors.shift()] },
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'blocked' });
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'forbidden' });
			},
		);
	});

	test('lets a triage viewer mark their own draft ready', async () => {
		const triageRepository = { ...repository, viewerPermission: 'TRIAGE' };
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? {
							data: {
								repository: triageRepository,
								node: { ...draftNode, viewerDidAuthor: true, repository: triageRepository },
							},
						}
					: { data: { change: { pullRequest: node } } },
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: snapshot,
				});
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			},
		);
	});

	test('maps a refused conversion to blocked', async () => {
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: writeTarget }
					: {
							data: { change: null },
							errors: [{ type: 'UNPROCESSABLE', message: 'Cannot convert', path: ['change'] }],
						},
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest(convert), { ok: false, reason: 'blocked' });
			},
		);
	});

	test('refuses a draft when GitHub does not report the plan without creating anything', async () => {
		await withManager(
			({ query }) => {
				assert.ok(query.startsWith('query'), 'must not send a mutation');
				return { data: { repository: { ...repository, planFeatures: null } } };
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unsupported' });
				assert.equal(calls.length, 1);
			},
		);
	});

	test('reports a transition whose request fails in transit as uncertain', async () => {
		await withManager(
			({ query }) => {
				if (query.startsWith('query')) return { data: { ...writeTarget, node: draftNode } };

				throw new TypeError('fetch failed');
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'outcome-unknown' });
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 1);
			},
		);
	});

	test('reports an unconfirmed transition as uncertain and never sends it twice', async () => {
		const replies = [
			new Response('unavailable', { status: 503 }),
			{ data: { change: { pullRequest: draftNode } } },
			{ data: { change: { pullRequest: { ...node, id: 'PR_other' } } } },
		];
		await withManager(
			({ query }) =>
				query.startsWith('query') ? { data: { ...writeTarget, node: draftNode } } : replies.shift()!,
			async ({ manager, calls, runtime }) => {
				for (let i = 0; i < 3; i++) {
					assert.deepEqual(await manager.writePullRequest(markReady), {
						ok: false,
						reason: 'outcome-unknown',
					});
				}
				assert.equal(calls.filter(call => call.query.startsWith('mutation')).length, 3);
				assert.equal(runtime.deletePullRequestsCalls, 3);
			},
		);
	});

	test('does not send a transition after the selected credential changes during preflight', async () => {
		await withManager(
			async ({ query }, storeSelected) => {
				assert.ok(query.startsWith('query'), 'must not send a mutation');
				await storeSelected('replacement-token');
				return { data: { ...writeTarget, node: draftNode } };
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'no-connection' });
				assert.equal(calls.length, 1);
			},
		);
	});

	test('refuses a stale node id for a transition without sending it', async () => {
		await withManager(
			() => ({ data: { ...writeTarget, node: { ...draftNode, number: 43 } } }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'not-found' });
				assert.equal(calls.length, 1);
			},
		);
	});

	test('rejects malformed draft inputs before contacting GitHub', async () => {
		await withManager(
			() => assert.fail('must not contact GitHub'),
			async ({ manager }) => {
				for (const options of [
					{ ...createDraft, draft: 'yes' },
					{ ...target, action: 'set-draft' },
					{ ...target, action: 'set-draft', draft: null },
				]) {
					assert.deepEqual(await manager.writePullRequest(options as unknown as PullRequestWriteOptions), {
						ok: false,
						reason: 'invalid-input',
					});
				}
			},
		);
	});

	test('treats a write receipt without a draft state as uncertain', async () => {
		const { isDraft: _, ...withoutDraft } = node;
		await withManager(
			({ query }) =>
				query.startsWith('query')
					? { data: writeTarget }
					: { data: { change: { pullRequest: { ...withoutDraft, title: 'New title' } } } },
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest({ ...target, action: 'edit', title: 'New title' }), {
					ok: false,
					reason: 'outcome-unknown',
				});
			},
		);
	});
});

suite('IntegrationManager GitHub Enterprise Server pull request drafts', () => {
	const viewer = { data: { viewer: { login: 'enterpriseuser' } } };
	const createDraft = {
		...enterprise,
		action: 'create',
		headRef: 'feature/change',
		baseRef: baseRef,
		title: node.title,
		expectedRepositoryId: repository.id,
		draft: true,
	} as const;
	const markReady = { ...enterpriseTarget, action: 'set-draft', draft: false } as const;
	const convert = { ...enterpriseTarget, action: 'set-draft', draft: true } as const;
	const draftNode = { ...enterpriseNode, isDraft: true };
	const mutations = (calls: Call[]) => calls.filter(call => call.query.startsWith('mutation'));

	function respondTo(
		call: Call,
		options: {
			missing?: readonly DraftSchemaMember[];
			repository?: Record<string, unknown>;
			node?: Record<string, unknown>;
			change?: () => object;
		},
	): object {
		if (call.query.startsWith('query WriteViewer')) return viewer;
		if (call.query.startsWith('query PullRequestDraftSchema')) {
			return enterpriseDraftSchema(call.query, options.missing);
		}
		if (call.query.startsWith('query PullRequestMergeSchema')) {
			return call.query.startsWith('query PullRequestMergeSchemaBranch')
				? deniedBranchProtection
				: enterpriseMergeSchema(call.query);
		}

		const changedRepository = { ...repository, ...options.repository };
		if (call.query.startsWith('query PullRequestWriteTarget')) {
			return {
				data: {
					repository: changedRepository,
					node: { ...enterpriseNode, ...options.node, repository: changedRepository },
				},
			};
		}
		if (call.query.startsWith('query PullRequestCreate')) return { data: { repository: changedRepository } };
		if (call.query.startsWith('mutation') && options.change != null) return options.change();

		return assert.fail(call.query);
	}

	test('creates a draft on the installation and confirms it reports a draft on the requested branches', async () => {
		await withManager(
			call => {
				if (call.query.startsWith('query PullRequestCreateTarget')) {
					assert.match(call.query, /planFeatures \{ draftPullRequests \}/);
				}
				if (call.query.startsWith('mutation')) {
					assert.match(call.query, /change: createPullRequest\b/);
					assert.deepEqual(call.variables, {
						input: {
							repositoryId: repository.id,
							baseRefName: baseRef,
							headRefName: createDraft.headRef,
							title: createDraft.title,
							draft: true,
						},
					});
				}

				return respondTo(call, {
					change: () => ({
						data: { change: { pullRequest: { ...draftNode, headRefName: createDraft.headRef } } },
					}),
				});
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), {
					ok: true,
					status: 'created',
					pullRequest: { ...enterpriseSnapshot, draft: true, headRef: createDraft.headRef },
				});
				assert.equal(mutations(calls).length, 1);
				assert.ok(calls.every(call => call.url.origin === enterpriseDomain));
			},
			{ enterpriseEnabled: true },
		);
	});

	test('treats a draft create whose receipt is not a draft or names another head as uncertain', async () => {
		const receipts = [
			{ ...enterpriseNode, headRefName: createDraft.headRef },
			{ ...draftNode, headRefName: 'other' },
		];
		await withManager(
			call => respondTo(call, { change: () => ({ data: { change: { pullRequest: receipts.shift() } } }) }),
			async ({ manager, calls }) => {
				for (let i = 0; i < 2; i++) {
					assert.deepEqual(await manager.writePullRequest(createDraft), {
						ok: false,
						reason: 'outcome-unknown',
					});
				}
				assert.equal(mutations(calls).length, 2);
			},
			{ enterpriseEnabled: true },
		);
	});

	const missingCreate: { name: string; missing: DraftSchemaMember[] }[] = [
		{ name: 'CreatePullRequestInput.draft', missing: ['draft'] },
		{ name: 'Repository.planFeatures', missing: ['planFeatures'] },
	];
	for (const { name, missing } of missingCreate) {
		test(`refuses a draft create as unsupported on an installation without ${name}`, async () => {
			await withManager(
				call => {
					assert.ok(!call.query.startsWith('mutation'), 'must not create anything');
					assert.doesNotMatch(call.query, /planFeatures \{/);
					return respondTo(call, { missing: missing });
				},
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
						ok: true,
						repositoryId: repository.id,
						canCreate: true,
						draft: false,
					});
					assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unsupported' });
					assert.equal(mutations(calls).length, 0);
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('refuses a draft create in an archived repository as blocked, even without draft support', async () => {
		await withManager(
			call => {
				assert.ok(!call.query.startsWith('mutation'), 'must not create anything');
				return respondTo(call, { missing: ['draft'], repository: { isArchived: true } });
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'blocked' });
			},
			{ enterpriseEnabled: true },
		);
	});

	test('reads the installation schema again for every read and write, never keeping one', async () => {
		let isDraft = true;
		await withManager(
			call => {
				if (call.query.startsWith('mutation')) {
					isDraft = false;
				}

				return respondTo(call, {
					node: { isDraft: isDraft },
					change: () => ({ data: { change: { pullRequest: enterpriseNode } } }),
				});
			},
			async ({ manager, calls }) => {
				const schemaReads = () =>
					calls.filter(call => call.query.startsWith('query PullRequestDraftSchema')).length;
				const before = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
				assert.ok(before.ok && before.capabilities.markReady);
				assert.ok((await manager.getPullRequestCreateCapability(enterprise)).ok);
				assert.equal(schemaReads(), 4);

				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: enterpriseSnapshot,
				});
				assert.equal(schemaReads(), 6);

				const after = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
				assert.ok(after.ok);
				assert.equal(after.pullRequest.draft, false);
				assert.equal(after.capabilities.markReady, false);
				assert.equal(after.capabilities.convertToDraft, true);
				assert.equal(schemaReads(), 8);
			},
			{ enterpriseEnabled: true },
		);
	});

	test('reads the schema with the credential of each connection on the same installation', async () => {
		await withManager(
			call =>
				call.query.startsWith('query PullRequestDraftSchema') && call.authorization === 'token token-primary'
					? { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] }
					: respondTo(call, { node: { isDraft: true } }),
			async ({ manager, calls }) => {
				const [primary, selected] = await Promise.all([
					manager.resolvePullRequestWriteTarget({ ...enterpriseTarget, connectionId: 'enterprise-primary' }),
					manager.resolvePullRequestWriteTarget(enterpriseTarget),
				]);
				assert.ok(primary.ok && !primary.capabilities.markReady);
				assert.ok(selected.ok && selected.capabilities.markReady);
				assert.deepEqual(
					calls
						.filter(call => call.query.startsWith('query PullRequestDraftSchema'))
						.map(call => call.authorization)
						.sort(),
					['token token-primary', 'token token-primary', 'token token-selected', 'token token-selected'],
				);
			},
			{ enterpriseEnabled: true },
		);
	});

	for (const failing of ['Operations', 'Repository']) {
		test(`refuses drafts without writing when only the ${failing} schema query fails`, async () => {
			await withManager(
				call => {
					assert.ok(!call.query.startsWith('mutation'), 'must not write');
					if (call.query.startsWith(`query PullRequestDraftSchema${failing}`)) {
						return { data: null };
					}

					return respondTo(call, { node: { isDraft: true } });
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unknown' });
					assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'unknown' });
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('refuses a draft create the repository plan does not allow', async () => {
		await withManager(
			call => {
				assert.ok(!call.query.startsWith('mutation'), 'must not create anything');
				return respondTo(call, { repository: { planFeatures: { draftPullRequests: false } } });
			},
			async ({ manager }) => {
				assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
					ok: true,
					repositoryId: repository.id,
					canCreate: true,
					draft: false,
				});
				assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unsupported' });
			},
			{ enterpriseEnabled: true },
		);
	});

	const schemaFailures: { name: string; reply: () => object; reason: string }[] = [
		{
			name: 'an unreadable schema',
			reply: () => ({ data: { mutation: null, pr: null, repository: null } }),
			reason: 'unknown',
		},
		{
			name: 'a refused schema read',
			reply: () => ({ errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] }),
			reason: 'forbidden',
		},
		{
			name: 'a schema query the installation rejects',
			reply: () => ({ errors: [{ type: 'BAD_USER_INPUT', message: 'Unknown type' }] }),
			reason: 'unknown',
		},
		{
			name: 'an introspection limit',
			reply: () => ({ errors: [{ type: 'INTROSPECTION_LIMIT_EXCEEDED', message: 'limit' }] }),
			reason: 'unknown',
		},
		{
			name: 'a schema read that fails in transit',
			reply: () => {
				throw new TypeError('fetch failed');
			},
			reason: 'unknown',
		},
		{
			name: 'a rate-limited schema read',
			reply: () => new Response('limit', { status: 429 }),
			reason: 'rate-limit',
		},
	];
	for (const { name, reply, reason } of schemaFailures) {
		test(`reports ${reason} for drafts and transitions after ${name}, without writing`, async () => {
			await withManager(
				call => {
					assert.ok(!call.query.startsWith('mutation'), 'must not write');
					if (call.query.startsWith('query PullRequestDraftSchema')) return reply();

					return respondTo(call, { node: { isDraft: true } });
				},
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: reason });
					assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
					assert.equal(
						calls.filter(call => call.query.startsWith('query PullRequestCreateTarget')).length,
						0,
					);
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	for (const [name, reply, reason] of [
		['rate-limited', () => new Response('limit', { status: 429 }), 'rate-limit'],
		['unauthorized', () => new Response('denied', { status: 401 }), 'no-connection'],
	] as const) {
		test(`reports a ${name} schema read from the capability and the target instead of hiding it`, async () => {
			await withManager(
				call => (call.query.startsWith('query PullRequestDraftSchema') ? reply() : respondTo(call, {})),
				async ({ manager }) => {
					assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
						ok: false,
						reason: reason,
					});
					assert.deepEqual(await manager.resolvePullRequestWriteTarget(enterpriseTarget), {
						ok: false,
						reason: reason,
					});
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	for (const [field, path, type] of [
		['planFeatures', ['repository', 'planFeatures'], 'FORBIDDEN'],
		['viewerDidAuthor', ['node', 'viewerDidAuthor'], 'NOT_FOUND'],
		['isInMergeQueue', ['node', 'isInMergeQueue'], 'FORBIDDEN'],
	] as const) {
		test(`keeps independent capabilities when the Enterprise ${field} resolver fails`, async () => {
			let state = 'OPEN';
			let isDraft = false;
			const errors = [{ type: type, path: path, message: 'Feature unavailable' }];
			await withManager(
				call => {
					if (call.query.startsWith('query PullRequestWriteTarget') && call.query.includes(field)) {
						return {
							data:
								field === 'planFeatures'
									? { node: enterpriseNode, repository: null }
									: { node: null, repository: repository },
							errors: errors,
						};
					}
					if (call.query.startsWith('query PullRequestMergeSchema')) return enterpriseMergeSchema(call.query);
					if (call.query.startsWith('query PullRequestMergeFeatures')) {
						return field === 'isInMergeQueue'
							? { data: { node: null }, errors: errors }
							: { data: { node: enterpriseNode } };
					}
					if (call.query.startsWith('GET ')) return [];
					if (call.query.startsWith('query PullRequestLegacyBranchRule')) {
						return { data: { node: { id: baseRefId, refUpdateRule: null } } };
					}
					if (call.query.includes('change: mergePullRequest')) {
						return { data: { change: { pullRequest: { ...enterpriseNode, state: 'MERGED' } } } };
					}

					return respondTo(call, {
						node: { state: state, isDraft: isDraft },
						repository: { viewerDefaultMergeMethod: undefined },
					});
				},
				async ({ manager, calls }) => {
					const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
					assert.ok(result.ok);
					assert.deepEqual(result.pullRequest, enterpriseSnapshot);
					assert.deepEqual(result.capabilities, {
						edit: true,
						close: true,
						reopen: false,
						markReady: false,
						convertToDraft: false,
						requestReviews: false,
						retarget: false,
						updateBranch: { kind: 'unavailable', reason: 'unsupported' },
						autoMerge: { kind: 'unavailable', reason: 'unsupported' },
						merge:
							field === 'isInMergeQueue'
								? { kind: 'unavailable', reason: 'unknown' }
								: { kind: 'direct', methods: ['merge', 'squash', 'rebase'], defaultMethod: undefined },
					});
					assert.deepEqual(await manager.writePullRequest(convert), { ok: false, reason: 'unknown' });
					isDraft = true;
					assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'unknown' });
					isDraft = false;
					state = 'CLOSED';
					const closed = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
					assert.ok(closed.ok && closed.capabilities.reopen);
					assert.equal(mutations(calls).length, 0);
					state = 'OPEN';
					const merged = await manager.writePullRequest(enterpriseMerge);
					if (field === 'isInMergeQueue') {
						assert.deepEqual(merged, { ok: false, reason: 'unknown' });
						assert.equal(mutations(calls).length, 0);
					} else {
						assert.ok(merged.ok && merged.status === 'merged');
						assert.equal(mutations(calls).length, 1);
					}
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('creates a normal pull request when the advertised Enterprise draft plan errors', async () => {
		await withManager(
			call => {
				if (call.query.startsWith('query PullRequestCreate') && call.query.includes('planFeatures')) {
					return {
						data: { repository: null },
						errors: [
							{
								type: 'NOT_FOUND',
								path: ['repository', 'planFeatures', 'draftPullRequests'],
								message: 'Plan unavailable',
							},
						],
					};
				}
				return respondTo(call, {
					change: () => ({
						data: { change: { pullRequest: { ...enterpriseNode, headRefName: createDraft.headRef } } },
					}),
				});
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
					ok: true,
					repositoryId: repository.id,
					canCreate: true,
					draft: undefined,
				});
				assert.deepEqual(await manager.writePullRequest(createDraft), { ok: false, reason: 'unknown' });
				assert.equal(mutations(calls).length, 0);
				assert.deepEqual(await manager.writePullRequest({ ...createDraft, draft: false }), {
					ok: true,
					status: 'created',
					pullRequest: { ...enterpriseSnapshot, headRef: createDraft.headRef },
				});
				assert.equal(mutations(calls).length, 1);
			},
			{ enterpriseEnabled: true },
		);
	});

	for (const [type, path, reason] of [
		['NOT_FOUND', ['node'], 'not-found'],
		['FORBIDDEN', ['repository'], 'forbidden'],
		['RATE_LIMITED', ['node', 'isInMergeQueue'], 'rate-limit'],
	] as const) {
		test(`preserves ${reason} alongside an optional Enterprise field error`, async () => {
			await withManager(
				call =>
					call.query.startsWith('query PullRequestWriteTarget')
						? {
								data: { repository: null, node: null },
								errors: [
									{
										type: 'FORBIDDEN',
										path: ['node', 'viewerDidAuthor'],
										message: 'Feature unavailable',
									},
									{ type: type, path: path, message: 'Request failed' },
								],
							}
						: respondTo(call, {}),
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.resolvePullRequestWriteTarget(enterpriseTarget), {
						ok: false,
						reason: reason,
					});
					assert.equal(calls.filter(call => call.query.startsWith('query PullRequestWriteTarget')).length, 1);
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	for (const [name, reply, reason] of [
		['a rejected credential', () => new Response('denied', { status: 401 }), 'no-connection'],
		[
			'a transport failure',
			() => {
				throw new TypeError('fetch failed');
			},
			'unknown',
		],
	] as const) {
		test(`preserves ${name} during Enterprise draft field reads`, async () => {
			await withManager(
				call =>
					/^query PullRequest(?:WriteTarget|CreateCapability)/.test(call.query)
						? reply()
						: respondTo(call, {}),
				async ({ manager }) => {
					assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
						ok: false,
						reason: reason,
					});
					assert.deepEqual(await manager.resolvePullRequestWriteTarget(enterpriseTarget), {
						ok: false,
						reason: reason,
					});
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('keeps the create capability and the target when the draft schema cannot be read', async () => {
		await withManager(
			call =>
				call.query.startsWith('query PullRequestDraftSchema')
					? { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] }
					: respondTo(call, { node: { isDraft: true } }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.getPullRequestCreateCapability(enterprise), {
					ok: true,
					repositoryId: repository.id,
					canCreate: true,
					draft: undefined,
				});
				const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
				assert.ok(result.ok);
				assert.equal(result.pullRequest.draft, true);
				assert.equal(result.capabilities.markReady, false);
				assert.equal(result.capabilities.convertToDraft, false);
				assert.ok(
					calls
						.filter(call => /^query PullRequest(?:CreateCapability|WriteTarget)/.test(call.query))
						.every(call => !/planFeatures|viewerDidAuthor|isInMergeQueue/.test(call.query)),
				);
			},
			{ enterpriseEnabled: true },
		);
	});

	const capabilityCases: {
		name: string;
		missing?: DraftSchemaMember[];
		node: Record<string, unknown>;
		repository?: Record<string, unknown>;
		markReady: boolean;
		convertToDraft: boolean;
	}[] = [
		{ name: 'a ready pull request', node: {}, markReady: false, convertToDraft: true },
		{ name: 'a draft', node: { isDraft: true }, markReady: true, convertToDraft: false },
		{
			name: 'a draft a triage viewer authored',
			node: { isDraft: true, viewerDidAuthor: true },
			repository: { viewerPermission: 'TRIAGE' },
			markReady: true,
			convertToDraft: false,
		},
		{
			name: 'a draft on an installation without viewerDidAuthor, for a triage viewer',
			missing: ['viewerDidAuthor'],
			node: { isDraft: true, viewerDidAuthor: undefined },
			repository: { viewerPermission: 'TRIAGE' },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a draft on an installation without viewerDidAuthor, for a writer',
			missing: ['viewerDidAuthor'],
			node: { isDraft: true, viewerDidAuthor: undefined },
			markReady: true,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation without markPullRequestReadyForReview',
			missing: ['markPullRequestReadyForReview'],
			node: {},
			markReady: false,
			convertToDraft: true,
		},
		{
			name: 'a draft on an installation without markPullRequestReadyForReview',
			missing: ['markPullRequestReadyForReview'],
			node: { isDraft: true },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation without convertPullRequestToDraft',
			missing: ['convertPullRequestToDraft'],
			node: {},
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation without planFeatures',
			missing: ['planFeatures'],
			node: {},
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation with a queue but without isInMergeQueue',
			missing: ['isInMergeQueue'],
			node: { isInMergeQueue: undefined },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation that only reports whether a queue is enabled',
			missing: ['isInMergeQueue', 'enqueuePullRequest'],
			node: { isInMergeQueue: undefined },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a ready pull request on an installation without merge queues',
			missing: ['isInMergeQueue', 'isMergeQueueEnabled', 'enqueuePullRequest'],
			node: { isInMergeQueue: undefined },
			markReady: false,
			convertToDraft: true,
		},
		{
			name: 'a pull request in the merge queue',
			node: { isInMergeQueue: true },
			markReady: false,
			convertToDraft: false,
		},
		{
			name: 'a plan without drafts',
			node: {},
			repository: { planFeatures: { draftPullRequests: false } },
			markReady: false,
			convertToDraft: false,
		},
		{ name: 'a closed draft', node: { isDraft: true, state: 'CLOSED' }, markReady: false, convertToDraft: false },
	];
	for (const {
		name,
		missing = [],
		node: nodeChanges,
		repository: repositoryChanges,
		...expected
	} of capabilityCases) {
		test(`reports Enterprise draft transitions for ${name} and only asks for exposed fields`, async () => {
			await withManager(
				call => {
					if (call.query.startsWith('query PullRequestWriteTarget')) {
						for (const [field, pattern] of [
							['viewerDidAuthor', /viewerDidAuthor/],
							['isInMergeQueue', /isInMergeQueue/],
							['planFeatures', /planFeatures/],
						] as const) {
							if (missing.includes(field)) {
								assert.doesNotMatch(call.query, pattern);
							} else {
								assert.match(call.query, pattern);
							}
						}
						assert.doesNotMatch(call.query, /stack|viewerDefaultMergeMethod/);
					}

					return respondTo(call, { missing: missing, node: nodeChanges, repository: repositoryChanges });
				},
				async ({ manager }) => {
					const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
					assert.ok(result.ok);
					assert.equal(result.pullRequest.draft, nodeChanges.isDraft === true);
					assert.equal(result.capabilities.markReady, expected.markReady);
					assert.equal(result.capabilities.convertToDraft, expected.convertToDraft);
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('marks a draft ready and converts it back on the installation, then refuses a repeat', async () => {
		let isDraft = true;
		await withManager(
			call => {
				if (call.query.startsWith('mutation')) {
					assert.deepEqual(call.variables, { input: { pullRequestId: enterpriseNode.id } });
					const ready = call.query.includes('change: markPullRequestReadyForReview(input: $input)');
					assert.ok(ready || call.query.includes('change: convertPullRequestToDraft(input: $input)'));
					isDraft = !ready;
				}

				return respondTo(call, {
					node: { isDraft: isDraft },
					change: () => ({ data: { change: { pullRequest: { ...enterpriseNode, isDraft: isDraft } } } }),
				});
			},
			async ({ manager, calls, runtime }) => {
				const invalidated: unknown[] = [];
				runtime.cache.deletePullRequests = scope => invalidated.push(scope);
				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: enterpriseSnapshot,
				});
				assert.deepEqual(await manager.writePullRequest(convert), {
					ok: true,
					status: 'converted-to-draft',
					pullRequest: { ...enterpriseSnapshot, draft: true },
				});
				assert.deepEqual(await manager.writePullRequest(convert), { ok: false, reason: 'blocked' });
				assert.equal(mutations(calls).length, 2);
				assert.deepEqual(invalidated, [
					{ id: enterprise.providerId, domain: enterpriseDomain },
					{ id: enterprise.providerId, domain: enterpriseDomain },
				]);
			},
			{ enterpriseEnabled: true },
		);
	});

	const refusals: {
		name: string;
		request: typeof markReady | typeof convert;
		missing?: DraftSchemaMember[];
		node: Record<string, unknown>;
		repository?: Record<string, unknown>;
		reason: string;
	}[] = [
		{
			name: 'marking ready without markPullRequestReadyForReview',
			request: markReady,
			missing: ['markPullRequestReadyForReview'],
			node: { isDraft: true },
			reason: 'unsupported',
		},
		{
			name: 'converting without convertPullRequestToDraft',
			request: convert,
			missing: ['convertPullRequestToDraft'],
			node: {},
			reason: 'unsupported',
		},
		{
			name: 'converting without planFeatures',
			request: convert,
			missing: ['planFeatures'],
			node: {},
			reason: 'unsupported',
		},
		{
			name: 'converting on a plan without drafts',
			request: convert,
			node: {},
			repository: { planFeatures: { draftPullRequests: false } },
			reason: 'unsupported',
		},
		{
			name: 'converting when the installation cannot report the merge queue',
			request: convert,
			missing: ['isInMergeQueue'],
			node: { isInMergeQueue: undefined },
			reason: 'unknown',
		},
		{
			name: 'converting, for a viewer who cannot update it, when the installation cannot report the merge queue',
			request: convert,
			missing: ['isInMergeQueue'],
			node: { isInMergeQueue: undefined, viewerCanUpdate: false },
			reason: 'forbidden',
		},
		{
			name: 'converting a queued pull request',
			request: convert,
			node: { isInMergeQueue: true },
			reason: 'blocked',
		},
		{ name: 'marking a ready pull request ready', request: markReady, node: {}, reason: 'blocked' },
		{
			name: 'marking a ready pull request ready, even without markPullRequestReadyForReview',
			request: markReady,
			missing: ['markPullRequestReadyForReview'],
			node: {},
			reason: 'blocked',
		},
		{
			name: 'converting in an archived repository, even without convertPullRequestToDraft',
			request: convert,
			missing: ['convertPullRequestToDraft'],
			node: {},
			repository: { isArchived: true },
			reason: 'blocked',
		},
		{
			name: 'marking ready as a reader who did not author it',
			request: markReady,
			node: { isDraft: true },
			repository: { viewerPermission: 'READ' },
			reason: 'forbidden',
		},
		{
			name: 'marking ready as a triage viewer when the installation cannot report authorship',
			request: markReady,
			missing: ['viewerDidAuthor'],
			node: { isDraft: true, viewerDidAuthor: undefined },
			repository: { viewerPermission: 'TRIAGE' },
			reason: 'unknown',
		},
		{
			name: 'marking ready when the viewer cannot update it',
			request: markReady,
			node: { isDraft: true, viewerCanUpdate: false },
			reason: 'forbidden',
		},
	];
	for (const { name, request, missing, node: nodeChanges, repository: repositoryChanges, reason } of refusals) {
		test(`refuses ${name} on the installation without writing`, async () => {
			await withManager(
				call => {
					assert.ok(!call.query.startsWith('mutation'), 'must not write');
					return respondTo(call, { missing: missing, node: nodeChanges, repository: repositoryChanges });
				},
				async ({ manager }) => {
					assert.deepEqual(await manager.writePullRequest(request), { ok: false, reason: reason });
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	for (const { missing, reason } of [
		{ missing: [], reason: 'blocked' },
		{ missing: ['isInMergeQueue'], reason: 'forbidden' },
	] as { missing: DraftSchemaMember[]; reason: string }[]) {
		test(`reports a queued pull request's merge as ${reason} for a reader when the installation ${missing.length ? 'lacks' : 'exposes'} isInMergeQueue`, async () => {
			await withManager(
				call => {
					if (call.query.startsWith('query PullRequestWriteTarget')) {
						if (missing.length) {
							assert.doesNotMatch(call.query, /isInMergeQueue/);
						} else {
							assert.match(call.query, /isInMergeQueue/);
						}
					}

					return respondTo(call, {
						missing: missing,
						node: { isInMergeQueue: missing.length ? undefined : true },
						repository: { viewerPermission: 'READ' },
					});
				},
				async ({ manager }) => {
					const result = await manager.resolvePullRequestWriteTarget(enterpriseTarget);
					assert.ok(result.ok);
					assert.deepEqual(result.capabilities.merge, { kind: 'unavailable', reason: reason });
				},
				{ enterpriseEnabled: true },
			);
		});
	}

	test('lets a triage viewer mark their own draft ready on the installation', async () => {
		await withManager(
			call =>
				respondTo(call, {
					node: { isDraft: true, viewerDidAuthor: true },
					repository: { viewerPermission: 'TRIAGE' },
					change: () => ({ data: { change: { pullRequest: enterpriseNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), {
					ok: true,
					status: 'marked-ready',
					pullRequest: enterpriseSnapshot,
				});
				assert.equal(mutations(calls).length, 1);
			},
			{ enterpriseEnabled: true },
		);
	});

	test('maps an installation refusal to blocked or forbidden and never repeats an uncertain transition', async () => {
		const replies: (() => object)[] = [
			() => ({
				data: { change: null },
				errors: [{ type: 'UNPROCESSABLE', message: 'Not ready', path: ['change'] }],
			}),
			() => ({ data: { change: null }, errors: [{ type: 'FORBIDDEN', message: 'Denied', path: ['change'] }] }),
			() => {
				throw new TypeError('fetch failed');
			},
			() => new Response('unavailable', { status: 503 }),
			() => ({
				data: { change: { pullRequest: { ...enterpriseNode, url: 'https://github.com/Org/Repo/pull/42' } } },
			}),
			() => ({ data: { change: { pullRequest: draftNode } } }),
		];
		await withManager(
			call => respondTo(call, { node: { isDraft: true }, change: () => replies.shift()!() }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'blocked' });
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'forbidden' });
				for (let i = 0; i < 4; i++) {
					assert.deepEqual(await manager.writePullRequest(markReady), {
						ok: false,
						reason: 'outcome-unknown',
					});
				}
				assert.equal(mutations(calls).length, 6);
			},
			{ enterpriseEnabled: true },
		);
	});

	test('does not send a transition after the selected credential changes during preflight', async () => {
		await withManager(
			async (call, storeSelected) => {
				assert.ok(!call.query.startsWith('mutation'), 'must not write');
				if (call.query.startsWith('query PullRequestWriteTarget')) {
					await storeSelected('replacement-token');
				}

				return respondTo(call, { node: { isDraft: true } });
			},
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(markReady), { ok: false, reason: 'no-connection' });
				assert.equal(mutations(calls).length, 0);
			},
			{ enterpriseEnabled: true },
		);
	});

	test('refuses drafts for another login or installation before reading the schema', async () => {
		await withManager(
			call => respondTo(call, {}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...markReady, expectedLogin: 'someone-else' }), {
					ok: false,
					reason: 'no-connection',
				});
				assert.deepEqual(
					await manager.writePullRequest({ ...createDraft, domain: 'https://other.example.test' }),
					{
						ok: false,
						reason: 'no-connection',
					},
				);
				assert.ok(calls.every(call => call.query.startsWith('query WriteViewer')));
			},
			{ enterpriseEnabled: true },
		);
	});
});

suite('IntegrationManager GitHub pull request branches', () => {
	const baseSha = 'b'.repeat(40);
	const mergeSha = 'c'.repeat(40);
	const nextBase = 'release/next';
	const headRepository = { id: repository.id, owner: { login: 'Org' }, name: 'Repo', viewerPermission: 'WRITE' };
	const branchNode = {
		...node,
		headRefName: 'feature/change',
		baseRef: { target: { oid: baseSha } },
		maintainerCanModify: false,
		headRepository: headRepository,
	};
	const branchSnapshot = {
		...snapshot,
		headRef: 'feature/change',
		headRepository: { id: repository.id, owner: 'Org', repo: 'Repo' },
		baseSha: baseSha,
	};
	const retarget = { ...target, action: 'retarget', baseRef: nextBase, expectedBaseRef: baseRef } as const;
	const updateBranch = { ...observed, action: 'update-branch', expectedBaseSha: baseSha } as const;
	const mutations = (calls: Call[]) => calls.filter(call => call.query.startsWith('mutation'));

	function compare(behindBy: number | null, mergeable = 'MERGEABLE', tip = baseSha) {
		return {
			data: {
				node: {
					mergeable: mergeable,
					baseRef: { target: { oid: tip }, compare: behindBy == null ? null : { behindBy: behindBy } },
				},
			},
		};
	}

	function headAfter(oid: string, parents: string[]) {
		return {
			data: {
				node: {
					...branchNode,
					headRefOid: oid,
					headRef: { target: { oid: oid, parents: { nodes: parents.map(parent => ({ oid: parent })) } } },
				},
			},
		};
	}

	function respondTo(
		call: Call,
		overrides: Partial<{
			target: object;
			compare: object;
			candidate: object;
			head: () => object | Response;
			change: () => object | Response;
		}> = {},
	) {
		const { query } = call;
		if (query.startsWith('query PullRequestWriteTarget')) {
			return overrides.target ?? { data: { repository: repository, node: branchNode } };
		}
		if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);
		if (query.startsWith('query PullRequestBranchUpdate')) return overrides.compare ?? compare(2);
		if (query.startsWith('query PullRequestBaseCandidate')) {
			return overrides.candidate ?? { data: { node: { __typename: 'Repository', ref: { id: 'REF_next' } } } };
		}
		if (query.startsWith('query AfterWrite')) {
			return overrides.head?.() ?? headAfter(headSha, [headSha]);
		}
		if (query.startsWith('mutation')) return overrides.change?.() ?? assert.fail(query);

		return assert.fail(query);
	}

	test('reports the retarget and branch update capabilities from a compare of the base against the head', async () => {
		await withManager(
			call => respondTo(call, { compare: compare(3) }),
			async ({ manager, calls }) => {
				const result = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(result.ok);
				assert.deepEqual(result.pullRequest, branchSnapshot);
				assert.equal(result.capabilities.retarget, true);
				assert.deepEqual(result.capabilities.updateBranch, {
					kind: 'available',
					behindBy: 3,
					baseSha: baseSha,
				});
				const read = calls.find(call => call.query.startsWith('query PullRequestBranchUpdate'));
				assert.deepEqual(read?.variables, { id: node.id, headRef: 'Org:feature/change' });
			},
		);
	});

	for (const [label, response, reason] of [
		['an up-to-date head', compare(0), 'up-to-date'],
		['a conflicting head', compare(2, 'CONFLICTING'), 'conflict'],
		['a compare GitHub does not answer', compare(null), 'unknown'],
		[
			'a rate-limited compare',
			{ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded', path: ['node'] }] },
			'rate-limit',
		],
	] as const) {
		test(`reports ${label} as an unavailable branch update without losing the other capabilities`, async () => {
			await withManager(
				call => respondTo(call, { compare: response }),
				async ({ manager }) => {
					const result = await manager.resolvePullRequestWriteTarget(target);
					assert.ok(result.ok);
					assert.deepEqual(result.capabilities.updateBranch, { kind: 'unavailable', reason: reason });
					assert.equal(result.capabilities.retarget, true);
					assert.equal(result.capabilities.edit, true);
				},
			);
		});
	}

	test('needs push access to a fork head, or maintainer edits with base write access, before reading the compare', async () => {
		const fork = { id: 'R_fork', owner: { login: 'contributor' }, name: 'Repo', viewerPermission: 'READ' };
		const nodes = [
			{ ...branchNode, headRepository: fork },
			{ ...branchNode, headRepository: fork, maintainerCanModify: true },
			{ ...branchNode, headRepository: { ...fork, viewerPermission: null } },
			{ ...branchNode, headRepository: null },
		];
		await withManager(
			call =>
				respondTo(call, {
					target: { data: { repository: repository, node: nodes[0] } },
					compare: compare(1),
				}),
			async ({ manager, calls }) => {
				for (const expected of [
					{ kind: 'unavailable', reason: 'forbidden' },
					{ kind: 'available', behindBy: 1, baseSha: baseSha },
					{ kind: 'unavailable', reason: 'unknown' },
					{ kind: 'unavailable', reason: 'blocked' },
				]) {
					const result = await manager.resolvePullRequestWriteTarget(target);
					assert.ok(result.ok);
					assert.deepEqual(result.capabilities.updateBranch, expected);
					nodes.shift();
				}

				const reads = calls.filter(call => call.query.startsWith('query PullRequestBranchUpdate'));
				assert.equal(reads.length, 1);
				assert.deepEqual(reads[0].variables, { id: node.id, headRef: 'contributor:feature/change' });
			},
		);
	});

	test('retargets to an existing branch of the canonical repository and confirms the new base in the receipt', async () => {
		await withManager(
			call =>
				respondTo(call, {
					change: () => ({ data: { change: { pullRequest: { ...branchNode, baseRefName: nextBase } } } }),
				}),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(retarget), {
					ok: true,
					status: 'retargeted',
					pullRequest: { ...branchSnapshot, baseRef: nextBase },
				});
				assert.equal(calls.length, 3);
				assert.deepEqual(calls[1].variables, { id: repository.id, ref: `refs/heads/${nextBase}` });
				assert.match(calls[2].query, /change: updatePullRequest\(/);
				assert.deepEqual(calls[2].variables, { input: { pullRequestId: node.id, baseRefName: nextBase } });
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('refuses a retarget without dispatch when the base moved, the base names the head, or the branch does not exist', async () => {
		let candidate: object | undefined;
		await withManager(
			call => respondTo(call, { candidate: candidate }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...retarget, expectedBaseRef: 'previous' }), {
					ok: false,
					reason: 'base-changed',
				});
				assert.deepEqual(await manager.writePullRequest({ ...retarget, baseRef: 'feature/change' }), {
					ok: false,
					reason: 'invalid-input',
				});
				assert.deepEqual(await manager.writePullRequest({ ...retarget, baseRef: baseRef }), {
					ok: false,
					reason: 'invalid-input',
				});
				candidate = { data: { node: { __typename: 'Repository', ref: null } } };
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'base-not-found' });
				candidate = { data: { node: null } };
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'not-found' });
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	test("maps GitHub's retarget rejections and treats a receipt with the old base as uncertain", async () => {
		const replies: (() => object)[] = [
			() => ({
				errors: [
					{
						type: 'UNPROCESSABLE',
						message: `Proposed base branch '${nextBase}' was not found`,
						path: ['change'],
					},
				],
			}),
			() => ({
				errors: [{ type: 'UNPROCESSABLE', message: 'No new commits between the branches', path: ['change'] }],
			}),
			() => ({ data: { change: { pullRequest: branchNode } } }),
		];
		await withManager(
			call => respondTo(call, { change: () => replies.shift()?.() ?? assert.fail(call.query) }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'base-not-found' });
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'invalid-input' });
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'outcome-unknown' });
				assert.equal(mutations(calls).length, 3);
			},
		);
	});

	test('pins the live tip of the base branch and refuses a pinned base commit that is no longer that tip', async () => {
		const tipSha = 'd'.repeat(40);
		await withManager(
			call => respondTo(call, { compare: compare(1, 'MERGEABLE', tipSha) }),
			async ({ manager, calls }) => {
				const result = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(result.ok);
				assert.deepEqual(result.capabilities.updateBranch, { kind: 'available', behindBy: 1, baseSha: tipSha });
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'base-changed' });
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	test('settles a lost branch update reply from the head instead of sending it again', async () => {
		const replies = [
			() => new Response('{"message":"Something went wrong"}', { status: 500 }),
			() => new Response('{"message":"Something went wrong"}', { status: 500 }),
		];
		let merged = true;
		await withManager(
			call =>
				respondTo(call, {
					head: () => (merged ? headAfter(mergeSha, [headSha, baseSha]) : headAfter(headSha, [headSha])),
					change: () => replies.shift()?.() ?? assert.fail(call.query),
				}),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-updated',
					pullRequest: { ...branchSnapshot, headSha: mergeSha },
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha, mergeCommitSha: mergeSha },
				});
				merged = false;
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(mutations(calls).length, 2);
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 4);
				assert.equal(runtime.deletePullRequestsCalls, 2);
			},
		);
	});

	for (const [name, write, reply, expected, reads] of [
		[
			'a lost branch update reply',
			updateBranch,
			() => new Response('{"message":"Something went wrong"}', { status: 500 }),
			{ ok: false, reason: 'outcome-unknown' },
			3,
		],
		[
			'an accepted branch update',
			updateBranch,
			() => ({ data: { change: { pullRequest: branchNode } } }),
			{
				ok: true,
				status: 'head-update-accepted',
				pullRequest: branchSnapshot,
				branchUpdate: { previousHeadSha: headSha, baseSha: baseSha },
			},
			3,
		],
		[
			'a lost retarget reply',
			retarget,
			() => new Response('{"message":"Something went wrong"}', { status: 500 }),
			{ ok: false, reason: 'outcome-unknown' },
			1,
		],
	] as const) {
		test(`keeps ${name} as it stands when the read itself is refused as unauthorized`, async () => {
			await withManager(
				call =>
					respondTo(call, {
						head: () => new Response('{"message":"Bad credentials"}', { status: 401 }),
						change: reply,
					}),
				async ({ manager, calls, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(write), expected);
					assert.equal(mutations(calls).length, 1);
					assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, reads);
					assert.equal(runtime.deletePullRequestsCalls, 1);
				},
			);
		});
	}

	test('settles a retarget receipt that still shows the old base from a read of the pull request', async () => {
		await withManager(
			call =>
				respondTo(call, {
					head: () => ({ data: { node: { ...branchNode, baseRefName: nextBase } } }),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(retarget), {
					ok: true,
					status: 'retargeted',
					pullRequest: { ...branchSnapshot, baseRef: nextBase },
				});
				assert.equal(mutations(calls).length, 1);
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 1);
			},
		);
	});

	test('settles a lost retarget reply from the canonical pull request instead of sending it again', async () => {
		let base = nextBase;
		await withManager(
			call =>
				respondTo(call, {
					head: () => ({ data: { node: { ...branchNode, baseRefName: base } } }),
					change: () => new Response('{"message":"Something went wrong"}', { status: 500 }),
				}),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(retarget), {
					ok: true,
					status: 'retargeted',
					pullRequest: { ...branchSnapshot, baseRef: nextBase },
				});
				base = baseRef;
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'outcome-unknown' });
				assert.equal(mutations(calls).length, 2);
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 2);
				assert.equal(runtime.deletePullRequestsCalls, 2);
			},
		);
	});

	test('confirms a merge of a base tip that moved after the pin and reports the base commit GitHub merged', async () => {
		const movedBase = 'e'.repeat(40);
		await withManager(
			call =>
				respondTo(call, {
					head: () => {
						const read = headAfter(mergeSha, [headSha, movedBase]);
						return { data: { node: { ...read.data.node, baseRef: { target: { oid: movedBase } } } } };
					},
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-updated',
					pullRequest: { ...branchSnapshot, headSha: mergeSha, baseSha: movedBase },
					branchUpdate: { previousHeadSha: headSha, baseSha: movedBase, mergeCommitSha: mergeSha },
				});
				assert.equal(mutations(calls).length, 1);
			},
		);
	});

	test('retries a settle read that answered without a payload and confirms the merge commit from the next one', async () => {
		const reads = [() => ({ data: null }), () => headAfter(mergeSha, [headSha, baseSha])];
		await withManager(
			call =>
				respondTo(call, {
					head: () => reads.shift()?.() ?? assert.fail(call.query),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-updated',
					pullRequest: { ...branchSnapshot, headSha: mergeSha },
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha, mergeCommitSha: mergeSha },
				});
				assert.equal(mutations(calls).length, 1);
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 2);
			},
		);
	});

	test('sends the expected head with the branch update and confirms the merge commit from a later read', async () => {
		const reads = [() => headAfter(headSha, [headSha]), () => headAfter(mergeSha, [headSha, baseSha])];
		await withManager(
			call =>
				respondTo(call, {
					head: () => reads.shift()?.() ?? assert.fail(call.query),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-updated',
					pullRequest: { ...branchSnapshot, headSha: mergeSha },
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha, mergeCommitSha: mergeSha },
				});
				const sent = mutations(calls);
				assert.equal(sent.length, 1);
				assert.match(sent[0].query, /change: updatePullRequestBranch\(/);
				assert.deepEqual(sent[0].variables, { input: { pullRequestId: node.id, expectedHeadOid: headSha } });
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 2);
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('reports acceptance without confirmation when the head stays or moves to a commit that is not the merge', async () => {
		let moved = false;
		await withManager(
			call =>
				respondTo(call, {
					head: () => (moved ? headAfter(mergeSha, [mergeSha]) : headAfter(headSha, [headSha])),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-update-accepted',
					pullRequest: branchSnapshot,
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha },
				});
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 3);
				moved = true;
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-update-accepted',
					pullRequest: { ...branchSnapshot, headSha: mergeSha },
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha },
				});
				assert.equal(mutations(calls).length, 2);
			},
		);
	});

	test('skips a read that fails in transit and still confirms the merge from a later read', async () => {
		const reads = [
			() => new Response('{"message":"Something went wrong"}', { status: 500 }),
			() => headAfter(mergeSha, [headSha, baseSha]),
		];
		await withManager(
			call =>
				respondTo(call, {
					head: () => reads.shift()?.() ?? assert.fail(call.query),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				const result = await manager.writePullRequest({ ...updateBranch, expectedBaseSha: undefined });
				assert.ok(result.ok);
				assert.equal(result.status, 'head-updated');
				assert.deepEqual(result.branchUpdate, {
					previousHeadSha: headSha,
					baseSha: baseSha,
					mergeCommitSha: mergeSha,
				});
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 2);
			},
		);
	});

	test('stops reading when the node is no longer the same pull request and reports acceptance', async () => {
		await withManager(
			call =>
				respondTo(call, {
					head: () => ({ data: { node: { ...branchNode, id: 'PR_other', headRefOid: mergeSha } } }),
					change: () => ({ data: { change: { pullRequest: branchNode } } }),
				}),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(updateBranch), {
					ok: true,
					status: 'head-update-accepted',
					pullRequest: branchSnapshot,
					branchUpdate: { previousHeadSha: headSha, baseSha: baseSha },
				});
				assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 1);
			},
		);
	});

	test('withholds both branch actions from a queued, closed or read-only pull request', async () => {
		const reader = { ...repository, viewerPermission: 'READ' };
		const targets = [
			{ repository: repository, node: { ...branchNode, isInMergeQueue: true } },
			{ repository: repository, node: { ...branchNode, state: 'CLOSED' } },
			{ repository: reader, node: { ...branchNode, viewerCanUpdate: false } },
		];
		let current = targets[0];
		await withManager(
			call => respondTo(call, { target: { data: current } }),
			async ({ manager, calls }) => {
				const expectations = [
					{ retarget: true, updateBranch: { kind: 'unavailable', reason: 'blocked' } },
					{ retarget: false, updateBranch: { kind: 'unavailable', reason: 'blocked' } },
					{ retarget: false, updateBranch: { kind: 'unavailable', reason: 'forbidden' } },
				] as const;
				for (const [index, expected] of expectations.entries()) {
					current = targets[index];
					const result = await manager.resolvePullRequestWriteTarget(target);
					assert.ok(result.ok);
					assert.equal(result.capabilities.retarget, expected.retarget, `retarget ${index}`);
					assert.deepEqual(result.capabilities.updateBranch, expected.updateBranch, `updateBranch ${index}`);
				}
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'forbidden' });
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'forbidden' });
				current = targets[0];
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'blocked' });
				current = targets[1];
				assert.deepEqual(await manager.writePullRequest(retarget), { ok: false, reason: 'blocked' });
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'blocked' });
				assert.equal(calls.filter(call => call.query.startsWith('query PullRequestBranchUpdate')).length, 0);
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	test('refuses a branch update without dispatch when the head or base moved, or the head is current or conflicting', async () => {
		let response: object = compare(2);
		await withManager(
			call => respondTo(call, { compare: response }),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...updateBranch, expectedHeadSha: 'e'.repeat(40) }), {
					ok: false,
					reason: 'head-changed',
				});
				assert.deepEqual(await manager.writePullRequest({ ...updateBranch, expectedBaseSha: 'e'.repeat(40) }), {
					ok: false,
					reason: 'base-changed',
				});
				assert.deepEqual(await manager.writePullRequest({ ...updateBranch, expectedBaseRef: 'previous' }), {
					ok: false,
					reason: 'base-changed',
				});
				response = compare(0);
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'up-to-date' });
				response = compare(2, 'CONFLICTING');
				assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: 'conflict' });
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	for (const [message, reason] of [
		["head sha didn't match the current head ref.", 'head-changed'],
		['merge conflict between base and head', 'conflict'],
		['There are no new commits on the base branch.', 'up-to-date'],
		['Pull request is not open', 'blocked'],
	] as const) {
		test(`maps GitHub's branch update rejection "${message}" to ${reason} without a second send`, async () => {
			await withManager(
				call =>
					respondTo(call, {
						change: () => ({ errors: [{ type: 'UNPROCESSABLE', message: message, path: ['change'] }] }),
					}),
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(updateBranch), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 1);
					assert.equal(calls.filter(call => call.query.startsWith('query AfterWrite')).length, 0);
				},
			);
		});
	}

	test('refuses both branch actions on GitHub Enterprise Server before any write', async () => {
		await withManager(
			call =>
				call.query.startsWith('query WriteViewer')
					? { data: { viewer: { login: 'enterpriseuser' } } }
					: assert.fail(call.query),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...retarget, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.deepEqual(await manager.writePullRequest({ ...updateBranch, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.equal(mutations(calls).length, 0);
			},
			{ enterpriseEnabled: true },
		);
	});
});

suite('IntegrationManager GitHub pull request auto-merge', () => {
	const enabledAt = '2026-12-31T20:14:39Z';
	const request = { mergeMethod: 'SQUASH', enabledAt: enabledAt, enabledBy: { login: 'Scheduler' } };
	const scheduled = {
		...node,
		autoMergeRequest: request,
		viewerCanEnableAutoMerge: false,
		viewerCanDisableAutoMerge: true,
	};
	const autoMerge = { method: 'squash', enabledAt: enabledAt, enabledBy: 'Scheduler' } as const;
	const enable = { ...observed, action: 'enable-auto-merge', mergeMethod: 'squash' } as const;
	const disable = { ...observed, action: 'disable-auto-merge', expectedMergeMethod: 'squash' } as const;
	const mutations = (calls: Call[]) => calls.filter(call => call.query.startsWith('mutation'));

	function respondTo(call: Call, current: object = node, change?: () => object | Response) {
		const { query } = call;
		if (query.startsWith('query PullRequestWriteTarget')) {
			return { data: { repository: repository, node: current } };
		}
		if (query.startsWith('query PullRequestBranchRules')) return branchRules([]);
		if (query.startsWith('mutation')) return change?.() ?? assert.fail(query);

		return assert.fail(query);
	}

	const receipt = (autoMergeRequest: object | null) => ({
		data: { change: { pullRequest: { ...node, autoMergeRequest: autoMergeRequest } } },
	});

	test('reports how a merge could be scheduled from the same methods as a direct merge, or the scheduled request', async () => {
		let current: object = node;
		await withManager(
			call => respondTo(call, current),
			async ({ manager, calls }) => {
				const available = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(available.ok);
				assert.deepEqual(available.pullRequest, snapshot);
				assert.deepEqual(available.capabilities.autoMerge, {
					kind: 'available',
					via: 'direct',
					methods: ['merge', 'squash', 'rebase'],
					defaultMethod: 'merge',
				});
				const read = calls[0].query;
				assert.match(read, /autoMergeAllowed/);
				assert.match(read, /autoMergeRequest \{ mergeMethod enabledAt enabledBy \{ login \} \}/);
				assert.match(read, /viewerCanEnableAutoMerge viewerCanDisableAutoMerge mergeStateStatus/);

				current = scheduled;
				const enabled = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(enabled.ok);
				assert.deepEqual(enabled.pullRequest, { ...snapshot, autoMerge: autoMerge });
				assert.deepEqual(enabled.capabilities.autoMerge, { kind: 'enabled', ...autoMerge, canDisable: true });

				current = { ...scheduled, viewerCanDisableAutoMerge: false };
				const readOnly = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(readOnly.ok);
				assert.deepEqual(readOnly.capabilities.autoMerge, { kind: 'enabled', ...autoMerge, canDisable: false });

				current = { ...node, isMergeQueueEnabled: true };
				const queue = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(queue.ok);
				assert.deepEqual(queue.capabilities.autoMerge, { kind: 'available', via: 'queue' });
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	for (const [label, current, reason] of [
		[
			'a pull request GitHub could merge now',
			{ ...node, viewerCanEnableAutoMerge: false, mergeStateStatus: 'CLEAN' },
			'mergeable',
		],
		[
			'an unstable pull request',
			{ ...node, viewerCanEnableAutoMerge: false, mergeStateStatus: 'UNSTABLE' },
			'mergeable',
		],
		['a draft', { ...node, isDraft: true, viewerCanEnableAutoMerge: false }, 'blocked'],
		['a queued pull request', { ...node, isInMergeQueue: true, viewerCanEnableAutoMerge: false }, 'blocked'],
		['a closed pull request', { ...node, state: 'CLOSED', viewerCanEnableAutoMerge: false }, 'blocked'],
		['a stacked pull request', { ...node, stack: { id: 'STACK_1' } }, 'unsupported'],
		['an ineligible pull request GitHub does not explain', { ...node, viewerCanEnableAutoMerge: false }, 'unknown'],
	] as const) {
		test(`withholds scheduling from ${label} and refuses enabling without a write`, async () => {
			await withManager(
				call => respondTo(call, current),
				async ({ manager, calls }) => {
					const result = await manager.resolvePullRequestWriteTarget(target);
					assert.ok(result.ok);
					assert.deepEqual(result.capabilities.autoMerge, { kind: 'unavailable', reason: reason });
					assert.deepEqual(await manager.writePullRequest(enable), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
			);
		});
	}

	test('reports a repository that disallows auto-merge as unsupported unless the base requires a queue', async () => {
		let current: object = node;
		let allowed = false;
		await withManager(
			call =>
				call.query.startsWith('query PullRequestWriteTarget')
					? { data: { repository: { ...repository, autoMergeAllowed: allowed }, node: current } }
					: respondTo(call, current),
			async ({ manager, calls }) => {
				const offered = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(offered.ok);
				assert.deepEqual(offered.capabilities.autoMerge, { kind: 'unavailable', reason: 'unsupported' });
				assert.deepEqual(await manager.writePullRequest(enable), { ok: false, reason: 'unsupported' });

				current = { ...node, viewerCanEnableAutoMerge: false };
				const withheld = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(withheld.ok);
				assert.deepEqual(withheld.capabilities.autoMerge, { kind: 'unavailable', reason: 'unsupported' });

				current = { ...node, isMergeQueueEnabled: true };
				const queue = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(queue.ok);
				assert.deepEqual(queue.capabilities.autoMerge, { kind: 'available', via: 'queue' });

				current = node;
				allowed = true;
				const allowedNow = await manager.resolvePullRequestWriteTarget(target);
				assert.ok(allowedNow.ok);
				assert.deepEqual(allowedNow.capabilities.autoMerge, {
					kind: 'available',
					via: 'direct',
					methods: ['merge', 'squash', 'rebase'],
					defaultMethod: 'merge',
				});
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	test('schedules a direct merge with the expected head and confirms the method from the receipt', async () => {
		await withManager(
			call => respondTo(call, node, () => receipt(request)),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(enable), {
					ok: true,
					status: 'auto-merge-enabled',
					pullRequest: { ...snapshot, autoMerge: autoMerge },
				});
				const [mutation] = mutations(calls);
				assert.match(mutation.query, /change: enablePullRequestAutoMerge\(input: \$input\)/);
				assert.match(mutation.query, /\$input: EnablePullRequestAutoMergeInput!/);
				assert.match(mutation.query, /autoMergeRequest \{ mergeMethod enabledAt enabledBy \{ login \} \}/);
				assert.doesNotMatch(mutation.query, /includeStack/);
				assert.deepEqual(mutation.variables, {
					input: { pullRequestId: node.id, expectedHeadOid: headSha, mergeMethod: 'SQUASH' },
				});
				assert.equal(mutations(calls).length, 1);
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	test('leaves the method to the queue where the base requires one and refuses a method there', async () => {
		const queued = { ...node, isMergeQueueEnabled: true };
		await withManager(
			call => respondTo(call, queued, () => receipt({ ...request, mergeMethod: 'MERGE' })),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(enable), { ok: false, reason: 'invalid-input' });
				assert.equal(mutations(calls).length, 0);
				assert.deepEqual(await manager.writePullRequest({ ...observed, action: 'enable-auto-merge' }), {
					ok: true,
					status: 'auto-merge-enabled',
					pullRequest: { ...snapshot, autoMerge: { ...autoMerge, method: 'merge' } },
				});
				assert.deepEqual(mutations(calls)[0].variables, {
					input: { pullRequestId: node.id, expectedHeadOid: headSha },
				});
			},
		);
	});

	for (const [label, write, reason] of [
		['a method the repository refuses', { ...enable, mergeMethod: 'rebase' }, 'blocked'],
		['no method for a direct merge', { ...observed, action: 'enable-auto-merge' }, 'invalid-input'],
		['a stale head', { ...enable, expectedHeadSha: 'e'.repeat(40) }, 'head-changed'],
		['a stale base', { ...enable, expectedBaseRef: 'previous-base' }, 'base-changed'],
	] as const) {
		test(`refuses enabling with ${label} before any write`, async () => {
			await withManager(
				call =>
					call.query.startsWith('query PullRequestBranchRules')
						? branchRules([
								{ type: 'PULL_REQUEST', parameters: { allowedMergeMethods: ['MERGE', 'SQUASH'] } },
							])
						: respondTo(call),
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(write), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
			);
		});
	}

	test('refuses enabling an already scheduled pull request instead of letting GitHub keep the old method', async () => {
		await withManager(
			call => respondTo(call, scheduled),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...enable, mergeMethod: 'merge' }), {
					ok: false,
					reason: 'already-enabled',
				});
				assert.equal(mutations(calls).length, 0);
			},
		);
	});

	for (const [label, response, reason] of [
		[
			'a pull request that became mergeable',
			{
				data: { change: null },
				errors: [
					{
						type: 'UNPROCESSABLE',
						path: ['change'],
						message: 'Pull request Pull request is in clean status',
					},
				],
			},
			'mergeable',
		],
		[
			'a repository setting turned off',
			{
				data: { change: null },
				errors: [
					{
						type: 'UNPROCESSABLE',
						path: ['change'],
						message: 'Auto merge is not allowed for this repository',
					},
				],
			},
			'unsupported',
		],
		[
			'a head that moved',
			{
				data: { change: null },
				errors: [
					{
						type: 'UNPROCESSABLE',
						path: ['change'],
						message: 'Failed to add PR #42: expected head oid does not match the current head oid',
					},
				],
			},
			'head-changed',
		],
		[
			'a method GitHub refuses',
			{
				data: { change: null },
				errors: [
					{
						type: 'UNPROCESSABLE',
						path: ['change'],
						message: 'Merge method rebase merging is not allowed on this repository',
					},
				],
			},
			'blocked',
		],
		['a receipt without a request', receipt(null), 'outcome-unknown'],
		['a receipt with another method', receipt({ ...request, mergeMethod: 'MERGE' }), 'outcome-unknown'],
		['a lost reply', new Response('unavailable', { status: 503 }), 'outcome-unknown'],
	] as const) {
		test(`reports ${label} as ${reason} and never sends the request again`, async () => {
			await withManager(
				call => respondTo(call, node, () => response),
				async ({ manager, calls, runtime }) => {
					assert.deepEqual(await manager.writePullRequest(enable), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 1);
					assert.equal(runtime.deletePullRequestsCalls, reason === 'outcome-unknown' ? 1 : 0);
				},
			);
		});
	}

	test('cancels the scheduled request it was shown and confirms the receipt carries none', async () => {
		await withManager(
			call => respondTo(call, scheduled, () => receipt(null)),
			async ({ manager, calls, runtime }) => {
				assert.deepEqual(await manager.writePullRequest(disable), {
					ok: true,
					status: 'auto-merge-disabled',
					pullRequest: snapshot,
				});
				const [mutation] = mutations(calls);
				assert.match(mutation.query, /change: disablePullRequestAutoMerge\(input: \$input\)/);
				assert.doesNotMatch(mutation.query, /includeStack/);
				assert.deepEqual(mutation.variables, { input: { pullRequestId: node.id } });
				assert.equal(mutations(calls).length, 1);
				assert.equal(runtime.deletePullRequestsCalls, 1);
			},
		);
	});

	for (const [label, current, write, reason] of [
		['no scheduled request', node, disable, 'not-enabled'],
		['a closed pull request without a request', { ...node, state: 'CLOSED' }, disable, 'not-enabled'],
		['a request with another method', scheduled, { ...disable, expectedMergeMethod: 'merge' }, 'entry-changed'],
		['a viewer who cannot disable it', { ...scheduled, viewerCanDisableAutoMerge: false }, disable, 'forbidden'],
		['a closed pull request that still carries a request', { ...scheduled, state: 'CLOSED' }, disable, 'blocked'],
		['a stale head', scheduled, { ...disable, expectedHeadSha: 'e'.repeat(40) }, 'head-changed'],
		['a stale base', scheduled, { ...disable, expectedBaseRef: 'previous-base' }, 'base-changed'],
	] as const) {
		test(`refuses disabling with ${label} before any write`, async () => {
			await withManager(
				call => respondTo(call, current),
				async ({ manager, calls }) => {
					assert.deepEqual(await manager.writePullRequest(write), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
			);
		});
	}

	test('leaves a disable whose receipt still shows a request unconfirmed', async () => {
		await withManager(
			call => respondTo(call, scheduled, () => receipt(request)),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest(disable), { ok: false, reason: 'outcome-unknown' });
				assert.equal(mutations(calls).length, 1);
			},
		);
	});

	test('refuses both auto-merge actions on GitHub Enterprise Server before any write', async () => {
		await withManager(
			call =>
				call.query.startsWith('query WriteViewer')
					? { data: { viewer: { login: 'enterpriseuser' } } }
					: assert.fail(call.query),
			async ({ manager, calls }) => {
				assert.deepEqual(await manager.writePullRequest({ ...enable, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.deepEqual(await manager.writePullRequest({ ...disable, ...enterprise }), {
					ok: false,
					reason: 'unsupported',
				});
				assert.equal(mutations(calls).length, 0);
			},
			{ enterpriseEnabled: true },
		);
	});
});
