import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { toCloudIntegrationType } from '../authentication/models.js';
import { GitSelfManagedHostIntegrationId } from '../constants.js';
import type {
	AzureServerPullRequestWriteOptions,
	AzureServerPullRequestWriteScope,
	IntegrationManager,
} from '../index.js';
import { createIntegrationManager } from '../index.js';
import { azureRestDiscoveryResponse } from '../providers/azure/__tests__/fixtures.js';
import { createFakeRuntime } from './fakeRuntime.js';

const providerId = GitSelfManagedHostIntegrationId.AzureDevOpsServer;
const collectionId = 'fd62411b-0000-4000-8000-000000000001';
const project = { id: '12ba3e78-27d9-4ad4-82a2-4142734e75f0', name: 'Shared Project' };
const repo = { id: '58650c76-e42c-4377-9ddd-8c2fdecabaa5', name: 'Shared Repo', project: project };
const accountId = 'fd62411b-5132-44be-875f-1960fcdd88e7';
const reviewerId = '0b5e3b1c-6f0a-4f0e-9d53-1d0a3a1f6f11';
const permissionRoute = 'DefaultCollection/_apis/permissions/2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87/16384';
const sourceRef = 'refs/heads/feature';
const targetRef = 'refs/heads/main';
const sourceSha = 'a'.repeat(40);
const targetSha = 'b'.repeat(40);
const pr = {
	pullRequestId: 42,
	repository: repo,
	status: 'active',
	isDraft: false,
	createdBy: { id: accountId },
	reviewers: [] as { id: string; vote: number }[],
	title: 'Original',
	description: '',
	sourceRefName: sourceRef,
	targetRefName: targetRef,
	lastMergeSourceCommit: { commitId: sourceSha },
	lastMergeTargetCommit: { commitId: targetSha },
	mergeStatus: 'succeeded',
};
type Call = { method: string; url: URL; route: string; body: Record<string, unknown> };

function setup(version = '6.0', baseUrl = 'https://server.test/tfs', configuredUrl = baseUrl) {
	const runtime = createFakeRuntime();
	const descriptor = {
		tokenId: 'connection',
		provider: toCloudIntegrationType[providerId],
		type: 'pat',
		domain: configuredUrl,
	};
	runtime.account.getAccount = async () => ({ id: 'me' });
	runtime.account.fetchGkApi = async path =>
		Response.json({
			data:
				path === 'v1/provider-tokens'
					? [{ ...descriptor, secondaries: [] }]
					: { ...descriptor, accessToken: 'me-token', scopes: '' },
		});
	const calls: Call[] = [];
	const fixture = {
		manager: createIntegrationManager(runtime),
		current: { ...pr },
		calls: calls,
		respond: undefined as ((call: Call) => Response | Promise<Response | undefined> | undefined) | undefined,
		mutations: () => calls.filter(c => c.method !== 'GET' && c.method !== 'OPTIONS'),
	};
	const installation = new URL(baseUrl).pathname.replace(/\/$/, '');
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		assert.equal(url.origin, new URL(baseUrl).origin);
		assert.ok(url.pathname.startsWith(`${installation}/`));
		assert.equal(new Headers(init?.headers).get('authorization'), `Basic ${btoa(':me-token')}`);
		const call: Call = {
			method: init?.method ?? 'GET',
			url: url,
			route: url.pathname
				.slice(installation.length + 1)
				.split('/')
				.map(decodeURIComponent)
				.join('/')
				.replace(/^defaultcollection\//i, 'DefaultCollection/'),
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
		};
		calls.push(call);
		if (call.route !== '_apis/connectionData' && call.route !== '_apis/projectCollections') {
			assert.equal(init?.redirect, 'error');
		}
		const custom = await fixture.respond?.(call);
		if (custom != null) return custom;

		if (call.method === 'OPTIONS') {
			return (
				azureRestDiscoveryResponse(url, {
					maxVersion: version,
					releasedVersion: version,
					resourceVersion: 1,
				}) ?? Response.json({}, { status: 404 })
			);
		}
		if (call.route === '_apis/connectionData') {
			return Response.json({
				instanceId: 'installation',
				authenticatedUser: { id: 'installation-user', properties: { Account: { $value: 'me' } } },
			});
		}
		if (call.route === 'DefaultCollection/_apis/connectionData') {
			return Response.json({
				instanceId: collectionId,
				authenticatedUser: { id: accountId, properties: { Account: { $value: 'me' } } },
				webApplicationRelativeDirectory: `${installation}/DefaultCollection/`,
			});
		}
		if (call.route === '_apis/projectCollections') {
			return Response.json({ value: [{ id: collectionId, name: 'DefaultCollection' }] });
		}

		const git = `DefaultCollection/${project.id}/_apis/git`;
		if (call.route === `${git}/repositories/${repo.name}` || call.route === `${git}/repositories/${repo.id}`) {
			assert.equal(url.searchParams.get('api-version'), version);
			return Response.json(repo);
		}
		if (call.route === `DefaultCollection/${project.id}/_apis/policy/evaluations`) {
			assert.equal(url.searchParams.get('api-version'), '5.0-preview.1');
			return Response.json({ value: [] });
		}
		if (call.route === permissionRoute) {
			assert.equal(url.searchParams.get('api-version'), version);
			assert.equal(url.searchParams.get('tokens'), `repoV2/${project.id}/${repo.id}`);
			assert.equal(url.searchParams.get('alwaysAllowAdministrators'), 'false');
			return Response.json({ count: 1, value: [true] });
		}
		if (call.route === `${git}/policy/configurations`) {
			assert.equal(url.searchParams.get('api-version'), '5.0-preview.1');
			assert.equal(url.searchParams.get('repositoryId'), repo.id);
			assert.equal(url.searchParams.get('refName'), targetRef);
			return Response.json({ value: [] });
		}
		if (call.route === `${git}/repositories/${repo.id}/refs`) {
			assert.equal(url.searchParams.get('api-version'), version);
			const source = url.searchParams.get('filter') === sourceRef.slice(5);
			return Response.json({
				value: [{ name: source ? sourceRef : targetRef, objectId: source ? sourceSha : targetSha }],
			});
		}
		if (call.route.startsWith(`${git}/repositories/${repo.id}/pullrequests`)) {
			assert.equal(url.searchParams.get('api-version'), version);
			if (call.method !== 'GET') {
				fixture.current = { ...fixture.current, ...call.body };
			}
			return Response.json(fixture.current);
		}
		return Response.json({ message: `Unhandled ${call.route}` }, { status: 404 });
	};
	const scope: AzureServerPullRequestWriteScope = {
		providerId: providerId,
		connectionId: 'connection',
		baseUrl: configuredUrl,
		collectionUrl: `${baseUrl}/DefaultCollection`,
		organizationId: collectionId,
		organizationName: 'DefaultCollection',
		projectId: project.id,
		repository: repo.name,
	};
	return { ...fixture, fixture: fixture, scope: scope };
}

async function withServer(
	fn: (server: ReturnType<typeof setup>, manager: IntegrationManager) => Promise<void>,
	version = '6.0',
	baseUrl?: string,
	configuredUrl?: string,
): Promise<void> {
	const server = setup(version, baseUrl, configuredUrl);
	try {
		await server.manager.refreshConnections();
		await fn(server, server.manager);
	} finally {
		server.manager.dispose();
	}
}

function writeScope(scope: AzureServerPullRequestWriteScope) {
	const { repository: _, ...rest } = scope;
	return { ...rest, repositoryId: repo.id, expectedAccountId: accountId };
}

function completion(
	scope: AzureServerPullRequestWriteScope,
): Extract<AzureServerPullRequestWriteOptions, { action: 'complete' }> {
	return {
		...writeScope(scope),
		action: 'complete',
		number: 42,
		strategy: 'squash',
		expectedSourceRef: sourceRef,
		expectedTargetRef: targetRef,
		expectedSourceSha: sourceSha,
		expectedTargetSha: targetSha,
	};
}

function draftCreate(scope: AzureServerPullRequestWriteScope) {
	return {
		...writeScope(scope),
		action: 'create',
		title: 'New',
		sourceRef: sourceRef,
		targetRef: targetRef,
	} satisfies AzureServerPullRequestWriteOptions;
}

function transition(
	scope: AzureServerPullRequestWriteScope,
	action: 'publish' | 'convert-to-draft',
	votes: { reviewerId: string; vote: number }[],
) {
	return {
		...writeScope(scope),
		action: action,
		number: 42,
		expectedVoteEffect: action === 'publish' ? 'preserve' : 'clear',
		expectedReviewerVotes: votes,
	} satisfies AzureServerPullRequestWriteOptions;
}

async function expectNoServerDrafts(
	server: ReturnType<typeof setup>,
	manager: IntegrationManager,
	reason: 'unsupported' | 'unknown',
): Promise<void> {
	const capability = await manager.getAzurePullRequestCreateCapability(server.scope);
	assert.ok(capability.ok);
	assert.equal(capability.supportsDraft, undefined);
	assert.equal(capability.draftUnavailableReason, reason);
	const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
	assert.ok(target.ok);
	assert.equal(target.capabilities.draftTransition, undefined);
	assert.equal(target.capabilities.draftUnavailableReason, reason);
	assert.equal('isDraft' in target.pullRequest, false);
	assert.equal('reviewerVotes' in target.pullRequest, false);

	const refused = { ok: false, reason: reason };
	for (const draft of [true, false]) {
		assert.deepEqual(await manager.writeAzurePullRequest({ ...draftCreate(server.scope), draft: draft }), refused);
	}
	assert.deepEqual(await manager.writeAzurePullRequest(transition(server.scope, 'convert-to-draft', [])), refused);
	assert.deepEqual(await manager.writeAzurePullRequest(transition(server.scope, 'publish', [])), refused);
	assert.equal(server.mutations().length, 0);

	const created = await manager.writeAzurePullRequest(draftCreate(server.scope));
	assert.ok(created.ok, JSON.stringify(created));
	assert.equal('isDraft' in created.pullRequest, false);
	const edited = await manager.writeAzurePullRequest({
		...writeScope(server.scope),
		action: 'edit',
		number: 42,
		title: 'Edited',
	});
	assert.ok(edited.ok, JSON.stringify(edited));
	assert.equal(server.mutations().length, 2);
}

suite('IntegrationManager Azure DevOps Server pull request writes', () => {
	test('creates a Server 2020 draft with one POST and confirms it from the canonical PR', async () => {
		await withServer(async (server, manager) => {
			const capability = await manager.getAzurePullRequestCreateCapability(server.scope);
			assert.ok(capability.ok);
			assert.equal(capability.supportsDraft, true);
			assert.equal(capability.draftUnavailableReason, undefined);

			const result = await manager.writeAzurePullRequest({ ...draftCreate(server.scope), draft: true });
			assert.ok(result.ok, JSON.stringify(result));
			assert.equal(result.status, 'created');
			assert.equal(result.pullRequest.isDraft, true);
			assert.deepEqual(result.pullRequest.reviewerVotes, []);
			assert.equal(result.pullRequest.repository.server?.organizationId, collectionId);
			assert.equal(server.mutations().length, 1);
			assert.equal(server.mutations()[0].method, 'POST');
			assert.equal(server.mutations()[0].body.isDraft, true);

			server.fixture.current.isDraft = false;
			const permissionReads = (): number => server.calls.filter(c => c.route === permissionRoute).length;
			const before = permissionReads();
			const ordinary = await manager.writeAzurePullRequest({ ...draftCreate(server.scope), draft: false });
			assert.ok(ordinary.ok, JSON.stringify(ordinary));
			assert.equal(ordinary.pullRequest.isDraft, false);
			assert.equal(server.mutations().length, 2);
			assert.equal(server.mutations()[1].body.isDraft, false);
			assert.equal(permissionReads(), before + 1);
			const dispatched = server.calls.indexOf(server.mutations()[0]);
			assert.ok(
				server.calls
					.slice(dispatched + 1)
					.some(c => c.method === 'GET' && c.route.endsWith('/pullrequests/42')),
			);
		});
	});

	test('converts an active Server 2020 PR to draft, clears its vote and publishes it again', async () => {
		await withServer(async (server, manager) => {
			server.fixture.current.reviewers = [{ id: reviewerId, vote: 10 }];
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.accountId, accountId);
			assert.equal(target.pullRequest.isDraft, false);
			assert.deepEqual(target.capabilities.draftTransition, { action: 'convert-to-draft', voteEffect: 'clear' });
			assert.equal(target.capabilities.draftUnavailableReason, undefined);
			const votes = [{ reviewerId: reviewerId, vote: 10 }];
			assert.deepEqual(target.pullRequest.reviewerVotes, votes);

			server.fixture.current.reviewers = [{ id: reviewerId, vote: -10 }];
			assert.deepEqual(await manager.writeAzurePullRequest(transition(server.scope, 'convert-to-draft', votes)), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(server.mutations().length, 0);

			server.fixture.current.reviewers = [{ id: reviewerId, vote: 10 }];
			server.fixture.respond = ({ method, body }) => {
				if (method === 'PATCH' && body.isDraft === true) {
					server.fixture.current.reviewers = [{ id: reviewerId, vote: 0 }];
				}
				return undefined;
			};
			const draft = await manager.writeAzurePullRequest(transition(server.scope, 'convert-to-draft', votes));
			assert.ok(draft.ok, JSON.stringify(draft));
			assert.equal(draft.status, 'updated');
			assert.equal(draft.pullRequest.isDraft, true);
			assert.deepEqual(draft.pullRequest.reviewerVotes, []);

			const publishTarget = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(publishTarget.ok);
			assert.deepEqual(publishTarget.capabilities.draftTransition, { action: 'publish', voteEffect: 'preserve' });
			assert.deepEqual(publishTarget.capabilities.complete, { kind: 'unavailable', reason: 'policy-blocked' });
			const published = await manager.writeAzurePullRequest(transition(server.scope, 'publish', []));
			assert.ok(published.ok, JSON.stringify(published));
			assert.equal(published.pullRequest.isDraft, false);
			assert.deepEqual(published.pullRequest.reviewerVotes, []);
			assert.deepEqual(
				server.mutations().map(c => [c.method, c.body]),
				[
					['PATCH', { isDraft: true }],
					['PATCH', { isDraft: false }],
				],
			);
		});
	});

	test('withholds Server publish for a draft that reports a vote', async () => {
		await withServer(async (server, manager) => {
			server.fixture.current = {
				...server.fixture.current,
				isDraft: true,
				reviewers: [{ id: reviewerId, vote: 10 }],
			};
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.capabilities.draftTransition, undefined);
			assert.equal(target.capabilities.draftUnavailableReason, 'unsupported');
			assert.equal(target.capabilities.edit, true);
			assert.deepEqual(
				await manager.writeAzurePullRequest(
					transition(server.scope, 'publish', [{ reviewerId: reviewerId, vote: 10 }]),
				),
				{ ok: false, reason: 'unsupported' },
			);
			assert.equal(server.mutations().length, 0);
		});
	});

	for (const [name, permission, reason] of [
		['an authoritative denial', () => Response.json({ count: 1, value: [false] }), 'forbidden'],
		[
			'a missing scope',
			() =>
				Response.json(
					{ message: 'The token does not have the required scope.' },
					{ status: 403, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } },
				),
			'insufficient-scope',
		],
		['an unreadable permission', () => Response.json({ value: ['true'] }), 'unknown'],
		['a failed permission read', () => Response.json({}, { status: 500 }), 'unknown'],
	] as const) {
		test(`reports ${name} as the Server draft reason and sends no write`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.respond = call => (call.route === permissionRoute ? permission() : undefined);
				const capability = await manager.getAzurePullRequestCreateCapability(server.scope);
				assert.ok(capability.ok);
				assert.equal(capability.supportsDraft, undefined);
				assert.equal(capability.draftUnavailableReason, reason);
				const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
				assert.ok(target.ok);
				assert.equal(target.capabilities.draftTransition, undefined);
				assert.equal(target.capabilities.draftUnavailableReason, reason);
				assert.equal(target.capabilities.edit, true);
				assert.equal(target.capabilities.abandon, true);
				assert.equal(target.capabilities.complete.kind, 'available');

				const refused = { ok: false, reason: reason };
				for (const draft of [true, false]) {
					assert.deepEqual(
						await manager.writeAzurePullRequest({ ...draftCreate(server.scope), draft: draft }),
						refused,
					);
				}
				assert.deepEqual(
					await manager.writeAzurePullRequest(transition(server.scope, 'convert-to-draft', [])),
					refused,
				);
				server.fixture.current.isDraft = true;
				assert.deepEqual(await manager.writeAzurePullRequest(transition(server.scope, 'publish', [])), refused);
				server.fixture.current.isDraft = false;
				assert.equal(server.mutations().length, 0);

				const created = await manager.writeAzurePullRequest(draftCreate(server.scope));
				assert.ok(created.ok, JSON.stringify(created));
				assert.equal(server.mutations().length, 1);
				assert.equal('isDraft' in server.mutations()[0].body, false);
			});
		});
	}

	test('refuses Server draft transitions by another author, on a stale state and on a closed PR', async () => {
		await withServer(async (server, manager) => {
			const convert = transition(server.scope, 'convert-to-draft', []);
			server.fixture.current.createdBy = { id: reviewerId };
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.capabilities.draftTransition, undefined);
			assert.equal(target.capabilities.draftUnavailableReason, 'forbidden');
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'forbidden' });

			server.fixture.current.createdBy = { id: accountId };
			server.fixture.current.isDraft = true;
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'conflict' });

			server.fixture.current = { ...server.fixture.current, isDraft: false, status: 'abandoned' };
			const abandoned = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(abandoned.ok);
			assert.equal(abandoned.capabilities.draftTransition, undefined);
			assert.equal(abandoned.capabilities.draftUnavailableReason, undefined);
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'conflict' });
			assert.equal(server.mutations().length, 0);
		});
	});

	test('never reads a missing Server draft flag as published', async () => {
		await withServer(async (server, manager) => {
			const { isDraft: _, ...withoutFlag } = pr;
			server.fixture.respond = call =>
				call.method === 'GET' && call.route.endsWith('/pullrequests/42')
					? Response.json(withoutFlag)
					: undefined;
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.pullRequest.isDraft, undefined);
			assert.equal(target.capabilities.draftTransition, undefined);
			assert.equal(target.capabilities.draftUnavailableReason, 'unsupported');
			assert.deepEqual(await manager.writeAzurePullRequest(transition(server.scope, 'convert-to-draft', [])), {
				ok: false,
				reason: 'unsupported',
			});
			assert.equal(server.mutations().length, 0);
		});
	});

	test('keeps an unconfirmed or refused Server draft write to a single request', async () => {
		await withServer(async (server, manager) => {
			const convert = transition(server.scope, 'convert-to-draft', []);
			server.fixture.respond = ({ method }) =>
				method === 'PATCH'
					? Response.json(
							{
								typeKey: 'GitPullRequestNotEditableException',
								message: 'The pull request is not editable.',
							},
							{ status: 400 },
						)
					: undefined;
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'conflict' });
			assert.equal(server.mutations().length, 1);

			server.fixture.respond = ({ method }) => (method === 'PATCH' ? Response.json(pr) : undefined);
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'outcome-unknown' });
			assert.equal(server.mutations().length, 2);

			let read = 0;
			server.fixture.respond = ({ method, route }) => {
				if (method !== 'GET' || !route.endsWith('/pullrequests/42')) return undefined;

				read++;
				return read > 1 ? Response.json({}, { status: 503 }) : undefined;
			};
			assert.deepEqual(await manager.writeAzurePullRequest(convert), { ok: false, reason: 'outcome-unknown' });
			assert.equal(server.mutations().length, 3);

			server.fixture.respond = ({ method }) => {
				if (method === 'POST') throw new TypeError('fetch failed');

				return undefined;
			};
			assert.deepEqual(await manager.writeAzurePullRequest({ ...draftCreate(server.scope), draft: true }), {
				ok: false,
				reason: 'outcome-unknown',
			});
			assert.equal(server.mutations().length, 4);
		});
	});

	for (const [name, location, reason] of [
		[
			'a different route',
			{ routeTemplate: '{project}/_apis/git/repositories/{repositoryId}/pullRequests' },
			'unsupported',
		],
		['a different resource name', { resourceName: 'pullRequestsLegacy' }, 'unsupported'],
		['a preview-only 6.0 contract', { releasedVersion: '5.1', maxVersion: '6.0' }, 'unsupported'],
		['a different resource revision', { resourceVersion: 2 }, 'unsupported'],
	] as const) {
		test(`withholds Server drafts when discovery reports ${name}`, async () => {
			await withServer(async (server, manager) => {
				let discoveries = 0;
				server.fixture.respond = async call => {
					if (call.method !== 'OPTIONS') return undefined;

					discoveries++;
					const response = azureRestDiscoveryResponse(call.url, {
						maxVersion: '6.1',
						releasedVersion: '6.0',
						resourceVersion: 1,
					});
					if (response == null || discoveries === 1) return response;

					const body = (await response.json()) as { value: Record<string, unknown>[] };
					return Response.json({
						value: body.value.map(row =>
							row.id === '9946fd70-0d40-406e-b686-b4744cbbcc37' ? { ...row, ...location } : row,
						),
					});
				};
				await expectNoServerDrafts(server, manager, reason);
				assert.ok(discoveries > 1);
			});
		});
	}

	test('withholds Server drafts when the discovery read fails and keeps other writes', async () => {
		await withServer(async (server, manager) => {
			let discoveries = 0;
			server.fixture.respond = call => {
				if (call.method !== 'OPTIONS') return undefined;

				discoveries++;
				return discoveries === 1 ? undefined : Response.json({}, { status: 503 });
			};
			await expectNoServerDrafts(server, manager, 'unknown');
		});
	});

	for (const version of ['5.0', '7.0']) {
		test(`keeps Server ${version} without draft state, capabilities or draft writes`, async () => {
			await withServer(async (server, manager) => {
				await expectNoServerDrafts(server, manager, 'unsupported');
				assert.equal(server.calls.filter(c => c.route === permissionRoute).length, 0);
			}, version);
		});
	}

	for (const version of ['5.0', '6.0']) {
		for (const responseStatus of [200, 403]) {
			test(`identifies generic reviewer refusals using Server policy evaluations (${version}, ${responseStatus})`, async () => {
				await withServer(async (server, manager) => {
					const message =
						"This pull request requires an explicit override to bypass policies that aren't currently passing.";
					server.fixture.respond = ({ method, route, url }) => {
						if (method === 'PATCH') {
							return Response.json(
								responseStatus === 200
									? {
											...pr,
											status: 'completed',
											mergeStatus: 'rejectedByPolicy',
											mergeFailureMessage: message,
										}
									: { message: message, typeKey: 'GitPullRequestUpdateRejectedByPolicyException' },
								{ status: responseStatus },
							);
						}
						if (route === `DefaultCollection/${project.id}/_apis/policy/evaluations`) {
							assert.equal(url.searchParams.get('api-version'), '5.0-preview.1');
							assert.equal(
								url.searchParams.get('artifactId'),
								`vstfs:///CodeReview/CodeReviewId/${project.id}/42`,
							);
							return Response.json({
								value: [
									{
										status: 'rejected',
										configuration: {
											isEnabled: true,
											isBlocking: true,
											type: { id: 'fd2167ab-b0be-447a-8ec8-39368250530e' },
										},
									},
								],
							});
						}
						return undefined;
					};
					assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
						ok: false,
						reason: 'policy-blocked',
						policy: 'required-reviewers',
						messages: [message],
					});
					assert.equal(server.fixture.mutations().length, 1);
				}, version);
			});
		}
		test(`does not infer a missing scope from an empty Basic/NTLM refusal (${version})`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.respond = ({ method }) =>
					method === 'PATCH'
						? new Response(null, {
								status: 401,
								headers: { 'WWW-Authenticate': 'Basic realm="Azure DevOps Server", NTLM' },
							})
						: undefined;
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: 'forbidden',
				});
			}, version);
		});
		for (const action of ['create', 'edit', 'complete'] as const) {
			test(`preserves validation detail for ${action} on Server ${version}`, async () => {
				await withServer(async (server, manager) => {
					const message = 'TF401398: The source branch does not exist.';
					server.fixture.respond = ({ method }) =>
						method === 'POST' || method === 'PATCH'
							? Response.json({ message: message }, { status: 400 })
							: undefined;
					const options =
						action === 'complete'
							? completion(server.scope)
							: action === 'edit'
								? { ...writeScope(server.scope), action: action, number: 42, title: 'Edited' }
								: {
										...writeScope(server.scope),
										action: action,
										sourceRef: sourceRef,
										targetRef: targetRef,
										title: 'Created',
									};
					assert.deepEqual(await manager.writeAzurePullRequest(options), {
						ok: false,
						reason: 'invalid-input',
						messages: [message],
					});
					assert.equal(server.fixture.mutations().length, 1);
				}, version);
			});
		}
		test(`reports missing scopes and reviewer policy on Server ${version}`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.respond = ({ method }) =>
					method === 'PATCH'
						? Response.json(
								{},
								{ status: 403, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } },
							)
						: undefined;
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: 'insufficient-scope',
				});
				const message =
					'The pull request needs to be approved by all required reviewers before it can be completed.';
				server.fixture.respond = ({ method }) =>
					method === 'PATCH' ? Response.json({ message: message }, { status: 400 }) : undefined;
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: 'policy-blocked',
					policy: 'required-reviewers',
					messages: [message],
				});
				assert.equal(server.fixture.mutations().length, 2);
			}, version);
		});
	}

	test('redacts the PAT and collection-local account from Server validation errors', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = ({ method }) =>
				method === 'PATCH'
					? Response.json(
							{ message: `Invalid title. me-token ${accountId} Basic ${btoa(':me-token')}` },
							{ status: 400 },
						)
					: undefined;
			assert.deepEqual(
				await manager.writeAzurePullRequest({
					...writeScope(server.scope),
					action: 'edit',
					number: 42,
					title: 'Edited',
				}),
				{ ok: false, reason: 'invalid-input', messages: ['Invalid title. [redacted] [redacted] [redacted]'] },
			);
		});
	});

	for (const baseUrl of ['https://server.test', 'https://server.test/tfs']) {
		test(`pins collection identity and canonical repository at ${baseUrl}`, async () => {
			await withServer(
				async (server, manager) => {
					const result = await manager.getAzurePullRequestCreateCapability(server.scope);
					assert.ok(result.ok);
					assert.equal(result.accountId, accountId);
					assert.equal(result.repository.repositoryId, repo.id);
					assert.deepEqual(result.repository.server, {
						providerId: providerId,
						connectionId: 'connection',
						baseUrl: baseUrl,
						collectionUrl: `${baseUrl}/DefaultCollection`,
						organizationId: collectionId,
					});
					const created = await manager.writeAzurePullRequest({
						...writeScope(server.scope),
						action: 'create',
						title: 'New',
						sourceRef: sourceRef,
						targetRef: targetRef,
					});
					assert.ok(created.ok);
					assert.equal(created.status, 'created');
					assert.equal(
						created.pullRequest.url,
						`${baseUrl}/DefaultCollection/Shared%20Project/_git/Shared%20Repo/pullrequest/42`,
					);
					assert.equal(server.mutations().length, 1);
				},
				'6.0',
				baseUrl,
			);
		});
	}

	test('accepts a connection configured at its collection', async () => {
		await withServer(
			async (server, manager) => {
				assert.ok((await manager.getAzurePullRequestCreateCapability(server.scope)).ok);
			},
			'6.0',
			'https://server.test/tfs',
			'https://server.test/tfs/DefaultCollection',
		);
	});

	for (const version of ['5.0', '6.0', '7.0']) {
		test(`negotiates ${version}, filters strategies and sends its supported completion shape`, async () => {
			await withServer(async (server, manager) => {
				const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
				assert.ok(target.ok);
				assert.deepEqual(target.capabilities.complete, {
					kind: 'available',
					strategies:
						version === '5.0'
							? ['noFastForward', 'squash']
							: ['noFastForward', 'squash', 'rebase', 'rebaseMerge'],
				});
				server.fixture.respond = call =>
					call.method === 'PATCH' ? Response.json({ ...pr, status: 'completed' }) : undefined;
				const result = await manager.writeAzurePullRequest(completion(server.scope));
				assert.ok(result.ok);
				assert.equal(result.status, 'completed');
				assert.deepEqual(
					server.mutations()[0].body.completionOptions,
					version === '5.0'
						? { squashMerge: true, bypassPolicy: false }
						: { mergeStrategy: 'squash', bypassPolicy: false },
				);
			}, version);
		});
	}

	test('rejects rebase on 5.0 before dispatch', async () => {
		await withServer(async (server, manager) => {
			assert.deepEqual(
				await manager.writeAzurePullRequest({
					...completion(server.scope),
					strategy: 'rebase',
				}),
				{ ok: false, reason: 'unsupported' },
			);
			assert.equal(server.mutations().length, 0);
		}, '5.0');
	});

	test('refuses TFS 2018', async () => {
		await withServer(async (server, manager) => {
			assert.deepEqual(await manager.getAzurePullRequestCreateCapability(server.scope), {
				ok: false,
				reason: 'unsupported',
			});
			assert.equal(server.mutations().length, 0);
		}, '4.1');
	});

	test('edits, abandons and reactivates', async () => {
		await withServer(async (server, manager) => {
			const address = { ...writeScope(server.scope), number: 42 };
			for (const action of ['edit', 'abandon', 'reactivate'] as const) {
				const result = await manager.writeAzurePullRequest({
					...address,
					action: action,
					...(action === 'edit' && { title: 'Edited', description: 'Body' }),
				});
				assert.ok(result.ok);
				assert.equal(
					result.status,
					action === 'edit' ? 'updated' : action === 'abandon' ? 'abandoned' : 'reactivated',
				);
			}
			assert.equal(server.mutations().length, 3);
		});
	});

	for (const version of ['5.0', '6.0']) {
		test(`distinguishes queued evaluation after reactivation from a conflict on Server ${version}`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.current = { ...pr, status: 'abandoned' };
				server.fixture.respond = ({ method, body }) => {
					if (method !== 'PATCH' || body.status !== 'active') return undefined;

					server.fixture.current = { ...pr, mergeStatus: 'queued' };
					return Response.json(server.fixture.current);
				};
				const target = { ...server.scope, number: pr.pullRequestId };
				const reactivated = await manager.writeAzurePullRequest({
					...writeScope(server.scope),
					action: 'reactivate',
					number: pr.pullRequestId,
				});
				assert.ok(reactivated.ok && reactivated.status === 'reactivated');
				const queued = await manager.resolveAzurePullRequestWriteTarget(target);
				assert.ok(queued.ok);
				assert.deepEqual(queued.capabilities.complete, { kind: 'unavailable', reason: 'unknown' });
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: 'unknown',
				});
				assert.equal(server.mutations().length, 1);

				server.fixture.current.mergeStatus = 'conflicts';
				const conflicted = await manager.resolveAzurePullRequestWriteTarget(target);
				assert.ok(conflicted.ok);
				assert.deepEqual(conflicted.capabilities.complete, { kind: 'unavailable', reason: 'conflict' });
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: 'conflict',
				});
				assert.equal(server.mutations().length, 1);
			}, version);
		});
	}

	for (const changed of [
		{ baseUrl: 'https://other.test/tfs' },
		{ collectionUrl: 'https://other.test/tfs/DefaultCollection' },
		{ collectionUrl: 'https://server.test/tfs/OtherCollection' },
		{ organizationId: 'fd62411b-0000-4000-8000-000000000002' },
		{ expectedAccountId: 'other-user' },
		{ projectId: 'fd62411b-0000-4000-8000-000000000003' },
		{ repository: 'Other Repo' },
	]) {
		test(`refuses mismatched identity ${JSON.stringify(changed)}`, async () => {
			await withServer(async (server, manager) => {
				const result = await manager.getAzurePullRequestCreateCapability({ ...server.scope, ...changed });
				assert.equal(result.ok, false);
				assert.equal(server.mutations().length, 0);
			});
		});
	}

	for (const host of ['dev.azure.com', 'org.visualstudio.com', 'org.dev.azure.com', 'dev.azure.com.']) {
		test(`refuses Services host ${host} before requests`, async () => {
			await withServer(async (server, manager) => {
				server.calls.length = 0;
				assert.deepEqual(
					await manager.getAzurePullRequestCreateCapability({
						...server.scope,
						baseUrl: `https://${host}`,
						collectionUrl: `https://${host}/DefaultCollection`,
					}),
					{ ok: false, reason: 'invalid-input' },
				);
				assert.equal(server.calls.length, 0);
			});
		});
	}

	test('retains legacy merge policy and blocks a disallowed strategy', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.route.endsWith('/policy/configurations')
					? Response.json({
							value: [{ isEnabled: true, isBlocking: true, settings: { useSquashMerge: false } }],
						})
					: undefined;
			assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
				ok: false,
				reason: 'policy-blocked',
			});
			assert.equal(server.mutations().length, 0);
		});
	});

	for (const [status, reason] of [
		[403, 'forbidden'],
		[400, 'invalid-input'],
		[409, 'conflict'],
		[429, 'rate-limit'],
		[503, 'outcome-unknown'],
	] as const) {
		test(`preserves provider failure ${status} without retrying`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.respond = call =>
					call.method === 'PATCH' ? Response.json({ message: 'Rejected' }, { status: status }) : undefined;
				assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
					ok: false,
					reason: reason,
					...(status === 400 && { messages: ['Rejected'] }),
				});
				assert.equal(server.mutations().length, 1);
			});
		});
	}

	test('preserves a provider completion policy refusal', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'PATCH'
					? Response.json({ typeKey: 'GitPullRequestPolicyException' }, { status: 403 })
					: undefined;
			assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
				ok: false,
				reason: 'policy-blocked',
			});
			assert.equal(server.mutations().length, 1);
		});
	});

	test('leaves queued completion pending', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'PATCH'
					? Response.json({ ...pr, status: 'completed', mergeStatus: 'queued' })
					: undefined;
			const result = await manager.writeAzurePullRequest(completion(server.scope));
			assert.ok(result.ok);
			assert.equal(result.status, 'pending');
			assert.equal(server.mutations().length, 1);
		});
	});

	test('never retries an uncertain transport outcome', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call => {
				if (call.method === 'PATCH') throw new Error('Connection closed');
				return undefined;
			};
			assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
				ok: false,
				reason: 'outcome-unknown',
			});
			assert.equal(server.mutations().length, 1);
		});
	});

	test('refuses changed approved refs and commits', async () => {
		await withServer(async (server, manager) => {
			for (const changed of [
				{ expectedSourceRef: 'refs/heads/other' },
				{ expectedSourceSha: 'c'.repeat(40) },
				{ expectedTargetRef: 'refs/heads/other' },
				{ expectedTargetSha: 'c'.repeat(40) },
			]) {
				const result = await manager.writeAzurePullRequest({
					...completion(server.scope),
					...changed,
				});
				assert.deepEqual(result, {
					ok: false,
					reason:
						'expectedSourceRef' in changed || 'expectedSourceSha' in changed
							? 'source-changed'
							: 'target-changed',
				});
			}
			assert.equal(server.mutations().length, 0);
		});
	});
	test('does not dispatch after a same-ID credential replacement at the final session check', async () => {
		await withServer(async (server, manager) => {
			const configured = (manager as unknown as { configuredIntegrationService: ConfiguredIntegrationService })
				.configuredIntegrationService;
			const peek = configured.peekStoredSession.bind(configured);
			let checks = 0;
			configured.peekStoredSession = async (...args) => {
				const current = await peek(...args);
				if (++checks === 1 && current != null) {
					void configured.storeSession(providerId, { ...current, accessToken: 'replacement-token' });
				}
				return current;
			};
			assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(checks, 1);
			assert.equal(server.mutations().length, 0);
		});
	});

	test('concurrent Server credential acquisition does not retire sibling reads', async () => {
		await withServer(async (server, manager) => {
			const results = await Promise.all([
				manager.getAzurePullRequestCreateCapability(server.scope),
				manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 }),
				manager.writeAzurePullRequest({
					...writeScope(server.scope),
					action: 'edit',
					number: 42,
					title: 'New',
				}),
			]);
			assert.ok(
				results.every(result => result.ok),
				JSON.stringify(results),
			);
			assert.equal(server.mutations().length, 1);
		});
	});

	test('resolves identical repository and project names in a second collection by its own GUIDs', async () => {
		await withServer(async (server, manager) => {
			const id = 'fd62411b-0000-4000-8000-000000000002';
			const secondProject = { ...project, id: '12ba3e78-27d9-4ad4-82a2-4142734e75f1' };
			const secondRepo = { ...repo, id: '58650c76-e42c-4377-9ddd-8c2fdecabaa6', project: secondProject };
			server.fixture.respond = call => {
				if (call.route === 'Other Collection/_apis/connectionData') {
					return Response.json({
						instanceId: id,
						authenticatedUser: { id: 'second-user' },
						webApplicationRelativeDirectory: '/tfs/Other%20Collection/',
					});
				}
				if (call.route === `Other Collection/${secondProject.id}/_apis/git/repositories/${repo.name}`) {
					return Response.json(secondRepo);
				}
				return undefined;
			};
			const result = await manager.getAzurePullRequestCreateCapability({
				...server.scope,
				collectionUrl: 'https://server.test/tfs/Other%20Collection',
				organizationId: id,
				organizationName: 'Other Collection',
				projectId: secondProject.id,
				expectedAccountId: 'second-user',
			});
			assert.ok(result.ok, JSON.stringify(result));
			assert.equal(result.repository.repositoryId, secondRepo.id);
			assert.equal(result.repository.projectId, secondProject.id);
			assert.equal(result.repository.server?.organizationId, id);
		});
	});

	test('reports a failed policy read as completion unavailable and sends no write', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.route.endsWith('/policy/configurations')
					? Response.json({ message: 'Denied' }, { status: 403 })
					: undefined;
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.complete, { kind: 'unavailable', reason: 'forbidden' });
			assert.deepEqual(await manager.writeAzurePullRequest(completion(server.scope)), {
				ok: false,
				reason: 'forbidden',
			});
			assert.equal(server.mutations().length, 0);
		});
	});
	test('reports the collection casing of the Server, not of the caller', async () => {
		await withServer(async (server, manager) => {
			const result = await manager.getAzurePullRequestCreateCapability({
				...server.scope,
				organizationName: 'defaultcollection',
				organizationId: collectionId.toUpperCase(),
			});
			assert.ok(result.ok, JSON.stringify(result));
			assert.equal(result.repository.organization, 'DefaultCollection');
			assert.equal(result.repository.server?.organizationId, collectionId);
			server.calls.length = 0;
			const created = await manager.writeAzurePullRequest({
				...writeScope(server.scope),
				organizationName: 'defaultcollection',
				action: 'create',
				title: 'New',
				sourceRef: sourceRef,
				targetRef: targetRef,
			});
			assert.ok(created.ok, JSON.stringify(created));
			assert.equal(
				created.pullRequest.url,
				'https://server.test/tfs/DefaultCollection/Shared%20Project/_git/Shared%20Repo/pullrequest/42',
			);
			const mutation = server.mutations()[0];
			assert.ok(mutation.url.pathname.startsWith('/tfs/DefaultCollection/'), mutation.url.pathname);
		});
	});

	for (const data of [
		{ webApplicationRelativeDirectory: ['tfs', 'DefaultCollection'] },
		{ webApplicationRelativeDirectory: 7 },
	]) {
		test(`refuses malformed collection identity ${JSON.stringify(data)}`, async () => {
			await withServer(async (server, manager) => {
				server.fixture.respond = call =>
					call.route === 'DefaultCollection/_apis/connectionData'
						? Response.json({
								instanceId: collectionId,
								authenticatedUser: { id: accountId },
								...data,
							})
						: undefined;
				assert.deepEqual(await manager.getAzurePullRequestCreateCapability(server.scope), {
					ok: false,
					reason: 'not-found',
				});
				assert.equal(server.mutations().length, 0);
			});
		});
	}

	test('steps down to the released major when the next major is only a preview', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'OPTIONS'
					? azureRestDiscoveryResponse(call.url, { maxVersion: '7.0', releasedVersion: '6.0' })
					: undefined;
			const result = await manager.writeAzurePullRequest(completion(server.scope));
			assert.ok(result.ok, JSON.stringify(result));
			assert.deepEqual(server.mutations()[0].body.completionOptions, {
				mergeStrategy: 'squash',
				bypassPolicy: false,
			});
		}, '6.0');
	});

	test('negotiates the stable 5.0 contract when a 2019 update advertises preview 5.1', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'OPTIONS'
					? azureRestDiscoveryResponse(call.url, { maxVersion: '5.1', releasedVersion: '5.0' })
					: undefined;
			assert.ok((await manager.getAzurePullRequestCreateCapability(server.scope)).ok);
		}, '5.0');
	});

	test('refuses a preview-only PR resource', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'OPTIONS'
					? azureRestDiscoveryResponse(call.url, { maxVersion: '7.0', releasedVersion: '0.0' })
					: undefined;
			assert.deepEqual(await manager.getAzurePullRequestCreateCapability(server.scope), {
				ok: false,
				reason: 'unsupported',
			});
			assert.equal(server.mutations().length, 0);
		});
	});
	test('negotiates stable 6.0 against the real Server 2020-style 6.1 preview maximum', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'OPTIONS'
					? azureRestDiscoveryResponse(call.url, {
							maxVersion: '6.1',
							releasedVersion: '6.0',
							resourceVersion: 1,
						})
					: undefined;
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.draftTransition, { action: 'convert-to-draft', voteEffect: 'clear' });
			assert.deepEqual(target.capabilities.complete, {
				kind: 'available',
				strategies: ['noFastForward', 'squash', 'rebase', 'rebaseMerge'],
			});
			const result = await manager.writeAzurePullRequest(completion(server.scope));
			assert.ok(result.ok);
			assert.deepEqual(server.mutations()[0].body.completionOptions, {
				mergeStrategy: 'squash',
				bypassPolicy: false,
			});
		}, '6.0');
	});

	test('returns unsupported for every TFS 2018 capability and action', async () => {
		await withServer(async (server, manager) => {
			const unsupported = { ok: false, reason: 'unsupported' };
			assert.deepEqual(await manager.getAzurePullRequestCreateCapability(server.scope), unsupported);
			assert.deepEqual(
				await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 }),
				unsupported,
			);
			const address = writeScope(server.scope);
			for (const options of [
				{ ...address, action: 'create', title: 'New', sourceRef: sourceRef, targetRef: targetRef },
				{ ...address, action: 'edit', number: 42, title: 'Edited' },
				{ ...address, action: 'abandon', number: 42 },
				{ ...address, action: 'reactivate', number: 42 },
				completion(server.scope),
			] satisfies AzureServerPullRequestWriteOptions[]) {
				assert.deepEqual(await manager.writeAzurePullRequest(options), unsupported);
			}
			assert.equal(server.mutations().length, 0);
		}, '4.0');
	});

	test('pins the live target tip when the Server merge preview is stale', async () => {
		await withServer(async (server, manager) => {
			server.fixture.respond = call =>
				call.method === 'GET' && call.route.endsWith('/pullrequests/42')
					? Response.json({ ...pr, lastMergeTargetCommit: { commitId: 'c'.repeat(40) } })
					: undefined;
			const target = await manager.resolveAzurePullRequestWriteTarget({ ...server.scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.pullRequest.targetSha, targetSha);
			assert.ok((await manager.writeAzurePullRequest(completion(server.scope))).ok);
			assert.equal(server.mutations().length, 1);
		});
	});
});
