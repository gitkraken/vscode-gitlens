import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { IntegrationAuthenticationService } from '../authentication/integrationAuthenticationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import type { BitbucketPullRequestWriteOptions, BitbucketPullRequestWriteReleaseOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { BitbucketPullRequestWriteLedger } from '../providers/bitbucketPullRequestWriteLedger.js';
import { ProvidersApi } from '../providers/providersApi.js';
import { createFakeRuntime } from './fakeRuntime.js';

const providerId = GitCloudHostIntegrationId.Bitbucket;
const accountId = '{5c3b62a1-8120-4f0c-a7bc-87800b9d6f70}';
const workspace = { uuid: '{02b941e3-cfaa-40f9-9a58-cec53e20bdc3}', slug: 'acme' };
const repo = {
	uuid: '{585074de-7b60-4fd1-81ed-e0bc7fafbda5}',
	slug: 'web',
	full_name: 'acme/web',
	workspace: workspace,
	mainbranch: { name: 'main' },
};
const canonical = {
	workspaceId: workspace.uuid,
	workspaceSlug: workspace.slug,
	repositoryId: repo.uuid,
	repositorySlug: repo.slug,
	fullName: repo.full_name,
};
const scope = { connectionId: 'selected', workspace: 'acme', repository: 'web' };
const address = {
	connectionId: scope.connectionId,
	expectedAccountId: accountId,
	workspaceId: workspace.uuid,
	repositoryId: repo.uuid,
};
const sourceSha = 'a'.repeat(40);
const targetSha = 'b'.repeat(40);
const repoPath = `/2.0/repositories/${encodeURIComponent(workspace.uuid)}/${encodeURIComponent(repo.uuid)}`;
const allStrategies = [
	'merge_commit',
	'squash',
	'fast_forward',
	'squash_fast_forward',
	'rebase_fast_forward',
	'rebase_merge',
];

function toPullRequest(overrides?: Record<string, unknown>) {
	return {
		type: 'pullrequest',
		id: 42,
		title: 'Original',
		description: 'Description',
		state: 'OPEN',
		draft: false,
		queued: false,
		author: { uuid: accountId },
		created_on: '2026-11-29T10:00:00.000000+00:00',
		updated_on: '2026-11-29T10:00:00.000000+00:00',
		source: { branch: { name: 'feature/123' }, commit: { hash: sourceSha.slice(0, 12) }, repository: repo },
		destination: { branch: { name: 'main' }, commit: { hash: targetSha.slice(0, 12) }, repository: repo },
		...overrides,
	};
}

const createdOn = '2026-11-29T10:00:00.250000+00:00';
const merge = {
	...address,
	action: 'merge',
	number: 42,
	strategy: 'squash',
	expectedSourceBranch: 'feature/123',
	expectedTargetBranch: 'main',
	expectedSourceSha: sourceSha,
	expectedTargetSha: targetSha,
} satisfies BitbucketPullRequestWriteOptions;
const create = {
	...address,
	action: 'create',
	sourceBranch: 'feature/123',
	targetBranch: 'main',
	title: 'New',
} satisfies BitbucketPullRequestWriteOptions;

type Call = { method: string; url: URL; body: Record<string, unknown>; token: string | undefined };
const otherAccountId = '{00000000-0000-4000-8000-00000000000b}';
async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const selected: ProviderAuthenticationSession = {
		id: 'selected',
		accessToken: 'selected-token',
		account: { id: 'stored-label', label: 'Selected' },
		scopes: ['pullrequest:write'],
		cloud: true,
		type: 'oauth',
		domain: 'bitbucket.org',
	};
	await configured.storeSession(providerId, { ...selected, id: 'primary', accessToken: 'primary-token' });
	await configured.storeSession(providerId, selected);
	await configured.setPrimaryConnection(providerId, 'primary');
	const calls: Call[] = [];
	const branches: Record<string, string> = { 'feature/123': sourceSha, main: targetSha };
	const checks: Record<string, unknown>[] = [
		{ type: 'pullrequest_state_check', status: 'PASSED', required: true, blocking: false },
	];
	const fixture = {
		manager: createIntegrationManager(runtime),
		current: toPullRequest(),
		branches: branches,
		strategies: allStrategies,
		checks: checks,
		openFromSource: [] as unknown[],
		closedFromSource: [] as unknown[],
		openFromSourceNext: undefined as string | undefined,
		allowPrimary: false,
		serverDate: 'Sun, 29 Nov 2026 10:00:00 GMT' as string | undefined,
		calls: calls,
		respond: undefined as ((call: Call) => Response | undefined | Promise<Response | undefined>) | undefined,
		mutations: () => calls.filter(call => call.method !== 'GET'),
		release: async (options: BitbucketPullRequestWriteReleaseOptions) => {
			const result = await fixture.manager.releaseBitbucketPullRequestWrite(options);
			if (result.ok && result.observed === 'no-open-pull-request') return result;
			if (!result.ok && !('pullRequest' in result)) return result;

			const { pullRequest, ...rest } = result;
			return pullRequest != null ? { ...rest, pullRequestNumber: pullRequest.number } : rest;
		},
		cacheInvalidations: () => runtime.deletePullRequestsCalls,
		rotate: () => configured.storeSession(providerId, { ...selected, accessToken: 'rotated-token' }),
		dispose: () => {
			fixture.manager.dispose();
			configured.dispose();
		},
	};
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		const call = {
			method: init?.method ?? 'GET',
			url: url,
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
			token: new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, ''),
		};
		calls.push(call);
		assert.equal(url.origin, 'https://api.bitbucket.org');
		assert.ok(call.token === 'selected-token' || (fixture.allowPrimary && call.token === 'primary-token'));
		assert.equal(init?.redirect, 'error');

		const custom = await fixture.respond?.(call);
		if (custom != null) return custom;

		const path = url.pathname;
		if (call.method === 'GET' && path.startsWith(`${repoPath}/refs/branches/`)) {
			const name = decodeURIComponent(path.slice(`${repoPath}/refs/branches/`.length));
			const hash = fixture.branches[name];
			if (hash == null) return Response.json({ type: 'error', error: { message: 'Not found' } }, { status: 404 });

			return Response.json({
				name: name,
				target: { hash: hash },
				merge_strategies: fixture.strategies,
				default_merge_strategy: 'squash',
			});
		}

		const listed = /^\/pullrequests\/(\d+)$/.exec(path.slice(repoPath.length))?.[1];
		if (call.method === 'GET' && path.startsWith(repoPath) && listed != null && listed !== '42') {
			const open = (fixture.openFromSource as { id?: number }[]).find(pr => pr.id === Number(listed));
			if (open != null) return Response.json(toPullRequest({ id: open.id, created_on: createdOn }));
		}

		switch (`${call.method} ${path}`) {
			case 'GET /2.0/user':
				return Response.json({ uuid: call.token === 'primary-token' ? otherAccountId : accountId });
			case 'GET /2.0/repositories/acme/web':
			case `GET ${repoPath}`:
				return Response.json(repo);
			case `GET ${repoPath}/pullrequests/42`:
				return Response.json(fixture.current);
			case `GET ${repoPath}/pullrequests/42/mergeability/checks`:
				return Response.json({ values: fixture.checks });
			case `GET ${repoPath}/pullrequests`: {
				assert.match(url.searchParams.get('q') ?? '', /^source\.branch\.name="[\w/-]+" AND state="OPEN"$/);
				assert.ok(url.searchParams.get('fields')?.split(',').includes('values.state'));
				return Response.json(
					{
						values: [...fixture.openFromSource, ...fixture.closedFromSource],
						next: fixture.openFromSourceNext,
					},
					{ headers: fixture.serverDate != null ? { date: fixture.serverDate } : {} },
				);
			}
			case `POST ${repoPath}/pullrequests`:
				return Response.json(
					toPullRequest({
						id: 43,
						title: call.body.title,
						description: call.body.description ?? '',
						created_on: createdOn,
						updated_on: createdOn,
						source: {
							...fixture.current.source,
							branch: (call.body.source as { branch: unknown }).branch,
						},
						destination: {
							...fixture.current.destination,
							branch: (call.body.destination as { branch: unknown }).branch,
						},
					}),
					{ status: 201 },
				);
			case `PUT ${repoPath}/pullrequests/42`:
				fixture.current = { ...fixture.current, ...call.body, updated_on: '2026-11-29T11:00:00.000000+00:00' };
				return Response.json(fixture.current);
			case `POST ${repoPath}/pullrequests/42/decline`:
				fixture.current = { ...fixture.current, state: 'DECLINED' };
				return Response.json(fixture.current);
			case `POST ${repoPath}/pullrequests/42/merge`:
				fixture.current = { ...fixture.current, state: 'MERGED' };
				return Response.json(fixture.current);
			default:
				if (call.method === 'GET' && /^\/2\.0\/repositories\/[^/]+\/[^/]+$/.test(path)) {
					return errorResponse(404, 'Repository not found');
				}

				assert.fail(`Unexpected request ${call.method} ${url.toString()}`);
		}
	};
	return fixture;
}

function reasonOf(result: { ok: boolean; reason?: string }): string | undefined {
	return result.ok ? undefined : result.reason;
}

function errorResponse(status: number, message: string): Response {
	return Response.json({ type: 'error', error: { message: message } }, { status: status });
}

suite('IntegrationManager Bitbucket Cloud pull request writes', () => {
	test('uses the selected account, resolves slugs and creates by canonical UUIDs', async () => {
		const fixture = await setup();
		try {
			const capability = await fixture.manager.getBitbucketPullRequestCreateCapability(scope);
			assert.deepEqual(capability, {
				ok: true,
				accountId: accountId,
				repository: canonical,
				defaultBranch: 'main',
			});

			const result = await fixture.manager.writeBitbucketPullRequest({ ...create, description: 'Body' });
			assert.ok(result.ok);
			assert.equal(result.status, 'created');
			assert.equal(result.pullRequest.number, 43);
			assert.equal(result.pullRequest.url, 'https://bitbucket.org/acme/web/pull-requests/43');
			assert.deepEqual(result.pullRequest.repository, canonical);
			const [request] = fixture.mutations();
			assert.equal(fixture.mutations().length, 1);
			assert.equal(request.url.pathname, `${repoPath}/pullrequests`);
			assert.deepEqual(request.body, {
				title: 'New',
				description: 'Body',
				source: { branch: { name: 'feature/123' } },
				destination: { branch: { name: 'main' } },
			});
		} finally {
			fixture.dispose();
		}
	});

	test('refuses a create Bitbucket would turn into an update of an open pull request', async () => {
		const fixture = await setup();
		try {
			fixture.openFromSource = [{ id: 42, source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'conflict',
			});

			fixture.openFromSource = [
				{ id: 7, source: { repository: { uuid: '{00000000-0000-4000-8000-000000000001}' } } },
			];
			const created = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(created.ok && created.status === 'created');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('creates and releases past merged, declined and superseded pull requests from the source branch', async () => {
		const fixture = await setup();
		try {
			fixture.closedFromSource = ['MERGED', 'DECLINED', 'SUPERSEDED'].map((state, i) => ({
				id: 10 + i,
				state: state,
				source: { repository: { uuid: repo.uuid } },
			}));
			fixture.respond = ({ method, url }) => {
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests`) {
					throw new Error('connection reset');
				}
				return undefined;
			};
			const lost = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(!lost.ok && lost.reason === 'outcome-unknown' && lost.unsettled != null);
			fixture.respond = undefined;
			assert.deepEqual(
				await fixture.release({
					...address,
					action: 'create',
					sourceBranch: 'feature/123',
					attemptId: lost.unsettled.attemptId,
				}),
				{ ok: true, released: true, observed: 'no-open-pull-request' },
			);
			const created = await fixture.manager.writeBitbucketPullRequest(create);
			assert.equal(created.ok && created.status, 'created');
			assert.equal(fixture.mutations().length, 2);

			fixture.openFromSource = [{ id: 42, state: 'OPEN', source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses create when a branch is missing and when the receipt is not a new pull request', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: 'missing' }), {
				ok: false,
				reason: 'not-found',
			});
			assert.equal(fixture.mutations().length, 0);

			fixture.respond = ({ method }) =>
				method === 'POST' ? Response.json(toPullRequest(), { status: 200 }) : undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects the wrong account, workspace and connection before writing', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({
					...create,
					expectedAccountId: '{00000000-0000-4000-8000-000000000002}',
				}),
				{ ok: false, reason: 'no-connection' },
			);
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...create, connectionId: 'missing' }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({
					...create,
					workspaceId: '{00000000-0000-4000-8000-000000000003}',
				}),
				{ ok: false, reason: 'not-found' },
			);
			assert.deepEqual(
				await fixture.manager.getBitbucketPullRequestCreateCapability({ ...scope, workspace: 'other' }),
				{ ok: false, reason: 'not-found' },
			);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('validates inputs before contacting Bitbucket', async () => {
		const fixture = await setup();
		try {
			const invalid: BitbucketPullRequestWriteOptions[] = [
				{ ...create, workspaceId: 'acme' },
				{ ...create, expectedAccountId: 'account' },
				{ ...create, sourceBranch: 'refs/heads/feature' },
				{ ...create, targetBranch: create.sourceBranch },
				{ ...create, title: ' ' },
				{ ...address, action: 'edit', number: 42 },
				{ ...address, action: 'decline', number: 0 },
				{ ...merge, expectedSourceSha: 'abc123' },
				{ ...merge, strategy: 'rebase' as 'squash' },
			];
			for (const options of invalid) {
				assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(options), {
					ok: false,
					reason: 'invalid-input',
				});
			}
			assert.deepEqual(
				await fixture.manager.resolveBitbucketPullRequestWriteTarget({
					...scope,
					workspace: '../x',
					number: 1,
				}),
				{ ok: false, reason: 'invalid-input' },
			);
			assert.equal(fixture.calls.length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('edits title and description, declines, and never offers reopen', async () => {
		const fixture = await setup();
		try {
			const existing = { ...address, number: 42 };
			const edit = await fixture.manager.writeBitbucketPullRequest({
				...existing,
				action: 'edit',
				title: 'Edited',
				description: '',
			});
			assert.ok(edit.ok && edit.status === 'updated');
			assert.equal(edit.pullRequest.description, '');
			const decline = await fixture.manager.writeBitbucketPullRequest({ ...existing, action: 'decline' });
			assert.ok(decline.ok && decline.status === 'declined');
			assert.deepEqual(
				fixture.mutations().map(call => [call.method, call.url.pathname, call.body]),
				[
					['PUT', `${repoPath}/pullrequests/42`, { title: 'Edited', description: '' }],
					['POST', `${repoPath}/pullrequests/42/decline`, {}],
				],
			);

			const declined = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(declined.ok);
			assert.deepEqual(declined.capabilities, {
				edit: false,
				decline: false,
				reopen: false,
				merge: { kind: 'unavailable', reason: 'conflict' },
			});
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({ ...existing, action: 'edit', title: 'Again' }),
				{ ok: false, reason: 'conflict' },
			);
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...existing, action: 'decline' }), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('resolves merge strategies from the target branch and its blocking checks', async () => {
		const fixture = await setup();
		try {
			fixture.strategies = ['merge_commit', 'squash'];
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.equal(resolved.accountId, accountId);
			assert.equal(resolved.pullRequest.sourceSha, sourceSha);
			assert.equal(resolved.pullRequest.targetSha, targetSha);
			assert.deepEqual(resolved.capabilities, {
				edit: true,
				decline: true,
				reopen: false,
				merge: { kind: 'available', strategies: ['merge_commit', 'squash'], defaultStrategy: 'squash' },
			});

			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...merge, strategy: 'fast_forward' }), {
				ok: false,
				reason: 'policy-blocked',
			});
			assert.equal(fixture.mutations().length, 0);

			const result = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(result.ok && result.status === 'merged');
			const [request] = fixture.mutations();
			assert.equal(request.url.pathname, `${repoPath}/pullrequests/42/merge`);
			assert.equal(request.url.searchParams.get('async'), 'false');
			assert.deepEqual(request.body, { type: 'pullrequest', merge_strategy: 'squash' });
		} finally {
			fixture.dispose();
		}
	});

	test('reports blocking merge checks as typed failures without merging', async () => {
		const fixture = await setup();
		try {
			const cases: [string, string][] = [
				['standard_merge_check', 'policy-blocked'],
				['custom_pre_merge_check', 'policy-blocked'],
				['current_user_permission_check', 'forbidden'],
				['git_mergeability_check', 'conflict'],
			];
			for (const [type, reason] of cases) {
				fixture.checks = [{ type: type, status: 'FAILED', required: true, blocking: true }];
				const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
				assert.ok(resolved.ok);
				assert.deepEqual(resolved.capabilities.merge, { kind: 'unavailable', reason: reason });
				assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
					ok: false,
					reason: reason,
				});
			}

			fixture.checks = [{ type: 'standard_merge_check', status: 'FAILED', required: false, blocking: false }];
			const result = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(result.ok && result.status === 'merged');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('limits strategies when the destination requires the merge queue and reports a queued merge as pending', async () => {
		const fixture = await setup();
		try {
			fixture.checks = [
				{ type: 'merge_queue_check', status: 'PASSED', required: true, blocking: false, queued: false },
			];
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.deepEqual(resolved.capabilities.merge, {
				kind: 'available',
				strategies: ['merge_commit', 'squash', 'rebase_merge'],
				defaultStrategy: 'squash',
			});
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...merge, strategy: 'fast_forward' }), {
				ok: false,
				reason: 'policy-blocked',
			});

			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			const result = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(result.ok && result.status === 'pending');
			assert.equal(result.mergeTaskId, 't1');
			assert.ok(result.unsettled.action === 'merge');
			assert.equal(result.unsettled.mergeTaskId, 't1');
			assert.equal(result.unsettled.number, 42);
			assert.equal(result.unsettled.accountId, accountId);
			assert.ok(Object.isFrozen(result.unsettled));
			assert.equal(result.pullRequest.state, 'open');
			assert.equal(fixture.mutations().length, 1);

			fixture.respond = undefined;
			fixture.current = toPullRequest({ queued: true });
			const queued = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(queued.ok);
			assert.ok(queued.capabilities.merge.kind === 'unavailable');
			assert.equal(queued.capabilities.merge.reason, 'conflict');
			assert.equal(queued.capabilities.merge.unsettled?.action, 'merge');
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses to merge against stale refs', async () => {
		const fixture = await setup();
		try {
			const newer = 'c'.repeat(40);
			fixture.branches.main = newer;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'target-changed',
			});
			fixture.branches.main = targetSha;

			fixture.branches['feature/123'] = newer;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'source-changed',
			});
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.deepEqual(resolved.capabilities.merge, { kind: 'unavailable', reason: 'source-changed' });
			fixture.branches['feature/123'] = sourceSha;

			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({ ...merge, expectedTargetBranch: 'develop' }),
				{ ok: false, reason: 'target-changed' },
			);
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({ ...merge, expectedSourceBranch: 'feature/other' }),
				{ ok: false, reason: 'source-changed' },
			);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('rechecks refs immediately before merging', async () => {
		const fixture = await setup();
		try {
			let checkReads = 0;
			fixture.respond = ({ url }) => {
				if (url.pathname.endsWith('/mergeability/checks') && ++checkReads === 1) {
					fixture.branches.main = 'c'.repeat(40);
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'target-changed',
			});

			fixture.branches.main = targetSha;
			let prReads = 0;
			fixture.respond = ({ method, url }) => {
				if (method === 'GET' && url.pathname.endsWith('/pullrequests/42') && ++prReads === 2) {
					return Response.json(
						toPullRequest({ destination: { ...toPullRequest().destination, branch: { name: 'develop' } } }),
					);
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'target-changed',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps fork and draft pull requests out of merge', async () => {
		const fixture = await setup();
		try {
			const fork = { ...repo, uuid: '{00000000-0000-4000-8000-000000000004}', full_name: 'someone/web' };
			fixture.current = toPullRequest({ source: { ...toPullRequest().source, repository: fork } });
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.equal(resolved.pullRequest.isCrossRepository, true);
			assert.deepEqual(resolved.capabilities, {
				edit: true,
				decline: true,
				reopen: false,
				merge: { kind: 'unavailable', reason: 'unsupported' },
			});
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'unsupported',
			});

			fixture.current = toPullRequest({ draft: true });
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'policy-blocked',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects a pull request number answered for another repository', async () => {
		const fixture = await setup();
		try {
			fixture.current = toPullRequest({
				destination: {
					...toPullRequest().destination,
					repository: { ...repo, uuid: '{00000000-0000-4000-8000-000000000005}' },
				},
			});
			assert.deepEqual(await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 }), {
				ok: false,
				reason: 'not-found',
			});
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...merge, action: 'decline' }), {
				ok: false,
				reason: 'not-found',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('maps provider refusals and keeps uncertain writes uncertain without retrying', async () => {
		const fixture = await setup();
		try {
			const cases: [BitbucketPullRequestWriteOptions, Response, string][] = [
				[create, errorResponse(400, 'You do not have the required privileges'), 'forbidden'],
				[create, errorResponse(400, 'Title is required'), 'invalid-input'],
				[
					create,
					errorResponse(403, 'Your credentials lack one or more required privilege scopes.'),
					'forbidden',
				],
				[create, errorResponse(403, 'API rate limit exceeded'), 'rate-limit'],
				[create, errorResponse(429, 'Too many requests'), 'rate-limit'],
				[merge, errorResponse(400, "You can't merge until you have 2 approvals"), 'policy-blocked'],
				[merge, errorResponse(400, 'This pull request has conflicts'), 'conflict'],
				[merge, errorResponse(409, 'Unable to merge because a ref changed'), 'conflict'],
				[merge, errorResponse(555, 'Timed out'), 'outcome-unknown'],
				[{ ...address, action: 'decline', number: 42 }, errorResponse(555, 'Timed out'), 'outcome-unknown'],
				[{ ...address, action: 'decline', number: 42 }, errorResponse(500, 'Boom'), 'outcome-unknown'],
			];
			for (const [options, response, reason] of cases) {
				fixture.current = toPullRequest();
				const before = fixture.mutations().length;
				fixture.respond = ({ method }) => (method !== 'GET' ? response.clone() : undefined);
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(options)), reason);
				assert.equal(fixture.mutations().length, before + 1);
			}

			fixture.respond = ({ method }) => {
				if (method !== 'GET') throw new Error('connection reset');

				return undefined;
			};
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
		} finally {
			fixture.dispose();
		}
	});

	test('maps read failures before dispatch', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ url }) =>
				url.pathname === '/2.0/user' ? errorResponse(401, 'Unauthorized') : undefined;
			assert.deepEqual(await fixture.manager.getBitbucketPullRequestCreateCapability(scope), {
				ok: false,
				reason: 'no-connection',
			});

			fixture.respond = ({ url }) =>
				url.pathname === `${repoPath}/pullrequests/42` ? errorResponse(403, 'Forbidden') : undefined;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest({ ...merge, action: 'decline' }), {
				ok: false,
				reason: 'forbidden',
			});

			fixture.respond = ({ url }) =>
				url.pathname.endsWith('/mergeability/checks')
					? errorResponse(500, 'Custom checks unavailable')
					: undefined;
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.deepEqual(resolved.capabilities.merge, { kind: 'unavailable', reason: 'unknown' });
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('does not write after the selected credential is replaced', async () => {
		const fixture = await setup();
		try {
			fixture.respond = async ({ url }) => {
				if (url.pathname === `${repoPath}/pullrequests/42`) {
					await fixture.rotate();
				}
				return undefined;
			};
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({ ...address, action: 'decline', number: 42 }),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('invalidates cached PR reads after confirmed and uncertain writes only', async () => {
		const fixture = await setup();
		try {
			const before = fixture.cacheInvalidations();
			const result = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(result.ok);
			assert.equal(fixture.cacheInvalidations(), before + 1);

			fixture.respond = ({ method }) => {
				if (method === 'POST') throw new Error('connection reset');

				return undefined;
			};
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			assert.equal(fixture.cacheInvalidations(), before + 2);

			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({
					...create,
					expectedAccountId: '{00000000-0000-4000-8000-000000000002}',
				}),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(fixture.cacheInvalidations(), before + 2);
		} finally {
			fixture.dispose();
		}
	});

	test('confirms a create only when its receipt was created after the preflight by the selected account', async () => {
		const fixture = await setup();
		try {
			const cases: [string, Record<string, unknown>, string | undefined, string][] = [
				[
					'saved twice in one request',
					{ updated_on: '2026-11-29T10:00:00.266384+00:00' },
					undefined,
					'created',
				],
				[
					'created in the preflight second',
					{ created_on: '2026-11-29T10:00:00.000000+00:00' },
					undefined,
					'created',
				],
				[
					'created before the preflight with identical content',
					{ created_on: '2026-11-29T09:59:59.999000+00:00', updated_on: '2026-11-29T10:00:00.300000+00:00' },
					undefined,
					'outcome-unknown',
				],
				[
					'authored by another account',
					{ author: { uuid: '{00000000-0000-4000-8000-000000000006}' } },
					undefined,
					'outcome-unknown',
				],
				['answered without a server date', {}, 'none', 'outcome-unknown'],
			];
			for (const [index, [label, overrides, date, expected]] of cases.entries()) {
				const branch = `feature/${index}`;
				fixture.branches[branch] = sourceSha;
				fixture.serverDate = date === 'none' ? undefined : 'Sun, 29 Nov 2026 10:00:00 GMT';
				fixture.respond = ({ method }) =>
					method === 'POST'
						? Response.json(
								toPullRequest({
									title: 'New',
									description: '',
									created_on: createdOn,
									updated_on: createdOn,
									source: { ...toPullRequest().source, branch: { name: branch } },
									...overrides,
								}),
								{ status: 201 },
							)
						: undefined;
				const result = await fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: branch });
				assert.equal(result.ok ? result.status : result.reason, expected, label);
			}
			assert.equal(fixture.mutations().length, cases.length);
		} finally {
			fixture.dispose();
		}
	});

	test('follows every page of open pull requests from the source before creating', async () => {
		const fixture = await setup();
		try {
			const next = `https://api.bitbucket.org${repoPath}/pullrequests?page=2`;
			let pages = 0;
			fixture.respond = ({ url }) => {
				if (url.pathname !== `${repoPath}/pullrequests` || !url.searchParams.has('page')) return undefined;

				pages++;
				return Response.json({ values: [{ id: 42, source: { repository: { uuid: repo.uuid } } }] });
			};
			fixture.openFromSourceNext = next;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(pages, 1);

			fixture.openFromSourceNext = 'https://example.com/2.0/next';
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('reports a merge of a source tip other than the approved one as uncertain', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) =>
				method === 'POST'
					? Response.json(
							toPullRequest({
								state: 'MERGED',
								source: { ...toPullRequest().source, commit: { hash: 'c'.repeat(12) } },
							}),
						)
					: undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('confirms edits Bitbucket stores with normalized whitespace and line endings', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method, body }) =>
				method === 'PUT'
					? Response.json(
							toPullRequest({
								title: String(body.title).trim(),
								description: String(body.description).replaceAll('\r\n', '\n'),
							}),
						)
					: undefined;
			const result = await fixture.manager.writeBitbucketPullRequest({
				...address,
				action: 'edit',
				number: 42,
				title: ' Edited ',
				description: 'Line 1\r\nLine 2',
			});
			assert.ok(result.ok && result.status === 'updated');
		} finally {
			fixture.dispose();
		}
	});

	test('maps dispatched 400 refusals by action', async () => {
		const fixture = await setup();
		try {
			const decline = { ...address, action: 'decline', number: 42 } satisfies BitbucketPullRequestWriteOptions;
			const cases: [BitbucketPullRequestWriteOptions, string, string][] = [
				[merge, 'Merge requires approvals from users with write permission', 'policy-blocked'],
				[decline, 'Only open pull requests can be mutated', 'conflict'],
				[
					{ ...address, action: 'edit', number: 42, title: 'X' },
					'Only open pull requests can be mutated',
					'conflict',
				],
				[create, 'You lack the privilege to create pull requests here', 'forbidden'],
			];
			for (const [options, message, reason] of cases) {
				fixture.respond = ({ method }) => (method !== 'GET' ? errorResponse(400, message) : undefined);
				assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(options), {
					ok: false,
					reason: reason,
				});
			}
		} finally {
			fixture.dispose();
		}
	});

	test('does not send a write whose credential is retired after its last check', async () => {
		const mutations: string[] = [];
		let retired = false;
		const fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
			const url = new URL(input);
			if ((init?.method ?? 'GET') !== 'GET') {
				mutations.push(url.pathname);
				return Response.json(toPullRequest({ state: 'DECLINED' }));
			}

			switch (url.pathname) {
				case '/2.0/user':
					return Response.json({ uuid: accountId });
				case repoPath:
					return Response.json(repo);
				case `${repoPath}/pullrequests/42`:
					return Response.json(toPullRequest());
				default:
					return assert.fail(`Unexpected request ${url.toString()}`);
			}
		};
		const api = new ProvidersApi({
			ctx: { http: { fetch: fetch, userAgent: 'test' } },
		} as unknown as IntegrationAuthenticationService);
		const isSessionCurrent = Object.assign(
			async () => {
				retired = true;
				return true;
			},
			{ isRetired: () => retired },
		);
		try {
			const writer = await api.getBitbucketPullRequestWriter(
				{ connectionId: 'selected', workspace: workspace.uuid, repository: repo.uuid },
				{
					id: 'selected',
					accessToken: 'token',
					account: { id: 'a', label: 'A' },
					scopes: [],
					cloud: true,
					type: 'oauth',
					domain: 'bitbucket.org',
				},
				isSessionCurrent,
				new BitbucketPullRequestWriteLedger(),
			);
			assert.deepEqual(await writer.write({ ...address, action: 'decline', number: 42 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(mutations, []);
		} finally {
			api.dispose();
		}
	});

	test('sends one create per source branch at a time, so a parallel create sees the first', async () => {
		const fixture = await setup();
		try {
			fixture.branches['feature/456'] = sourceSha;
			const open = new Set<string>();
			fixture.respond = ({ method, url, body }) => {
				if (url.pathname !== `${repoPath}/pullrequests`) return undefined;
				if (method === 'POST') {
					open.add((body.source as { branch: { name: string } }).branch.name);
					return undefined;
				}

				const branch = /source\.branch\.name="([^"]+)"/.exec(url.searchParams.get('q') ?? '')?.[1] ?? '';
				return Response.json(
					{ values: open.has(branch) ? [{ id: 43, source: { repository: { uuid: repo.uuid } } }] : [] },
					{ headers: { date: 'Sun, 29 Nov 2026 10:00:00 GMT' } },
				);
			};
			const results = await Promise.all([
				fixture.manager.writeBitbucketPullRequest(create),
				fixture.manager.writeBitbucketPullRequest(create),
				fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: 'feature/456' }),
			]);
			assert.deepEqual(
				results.map(result => (result.ok ? result.status : result.reason)),
				['created', 'conflict', 'created'],
			);
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('never sends another create whose outcome is unknown, and settles it only on the pull request its receipt named', async () => {
		const fixture = await setup();
		try {
			let lost = true;
			fixture.respond = ({ method, url }) => {
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests` && lost) {
					throw new Error('connection reset');
				}
				return undefined;
			};
			const results = await Promise.all([
				fixture.manager.writeBitbucketPullRequest(create),
				fixture.manager.writeBitbucketPullRequest(create),
			]);
			assert.deepEqual(
				results.map(result => (result.ok ? result.status : result.reason)),
				['outcome-unknown', 'outcome-unknown'],
			);
			assert.equal(fixture.mutations().length, 1);

			lost = false;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');

			for (const open of [
				{ id: 43, source: { repository: { uuid: repo.uuid } } },
				toPullRequest({ id: 43, created_on: createdOn }),
			]) {
				fixture.openFromSource = [open];
				assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
					ok: false,
					reason: 'conflict',
				});
				fixture.openFromSource = [];
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			}
			assert.equal(fixture.mutations().length, 1);

			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/refs/branches/main`
					? errorResponse(500, 'Boom')
					: undefined;
			fixture.branches['feature/9'] = sourceSha;
			assert.deepEqual(
				await fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: 'feature/9' }),
				{ ok: false, reason: 'unknown' },
			);
			fixture.respond = undefined;
			const unblocked = await fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: 'feature/9' });
			assert.equal(unblocked.ok && unblocked.status, 'created');
		} finally {
			fixture.dispose();
		}
	});

	test('reports a create receipt whose description differs from the request as uncertain', async () => {
		const fixture = await setup();
		try {
			fixture.branches['feature/7'] = sourceSha;
			fixture.respond = ({ method, body }) =>
				method === 'POST'
					? Response.json(
							toPullRequest({
								title: 'New',
								description: 'older description',
								created_on: createdOn,
								updated_on: createdOn,
								source: {
									...toPullRequest().source,
									branch: (body.source as { branch: unknown }).branch,
								},
							}),
							{ status: 201 },
						)
					: undefined;
			assert.equal(
				reasonOf(
					await fixture.manager.writeBitbucketPullRequest({ ...create, description: 'new description' }),
				),
				'outcome-unknown',
			);
			const defaulted = await fixture.manager.writeBitbucketPullRequest({ ...create, sourceBranch: 'feature/7' });
			assert.equal(defaulted.ok && defaulted.status, 'created');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps the task id only when Location names this pull request', async () => {
		const fixture = await setup();
		try {
			const locations: [string | undefined, string | undefined][] = [
				[undefined, undefined],
				[`https://api.bitbucket.org${repoPath}/pullrequests/41/merge/task-status/t1`, undefined],
				[
					`https://api.bitbucket.org/2.0/repositories/acme/other/pullrequests/42/merge/task-status/t1`,
					undefined,
				],
				[`https://example.com${repoPath}/pullrequests/42/merge/task-status/t1`, undefined],
				[`https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/..`, undefined],
				[`https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests/42/merge/task-status/t2`, 't2'],
			];
			for (const [location, taskId] of locations) {
				const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
				assert.ok(resolved.ok);
				fixture.respond = ({ method }) =>
					method === 'POST'
						? new Response(null, { status: 202, headers: location == null ? {} : { location: location } })
						: undefined;
				const result = await fixture.manager.writeBitbucketPullRequest(merge);
				assert.ok(result.ok && result.status === 'pending');
				assert.equal(result.mergeTaskId, taskId, location);

				fixture.respond = undefined;
				fixture.current = toPullRequest({ state: 'MERGED' });
				await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
				fixture.current = toPullRequest();
			}
			assert.equal(fixture.mutations().length, locations.length);
		} finally {
			fixture.dispose();
		}
	});

	test('never sends another merge while an earlier one is unsettled, and offers none', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			const result = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(result.ok && result.status === 'pending');
			fixture.respond = undefined;

			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.ok(resolved.capabilities.merge.kind === 'unavailable');
			assert.equal(resolved.capabilities.merge.reason, 'outcome-unknown');
			assert.equal(resolved.capabilities.merge.unsettled?.action, 'merge');
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);

			fixture.respond = ({ method }) => {
				if (method !== 'GET') throw new Error('connection reset');
				return undefined;
			};
			const other = { ...merge, number: 42 };
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(other)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
			fixture.respond = undefined;

			fixture.current = toPullRequest({ state: 'MERGED' });
			const merged = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(merged.ok);
			fixture.current = toPullRequest();
			const reopened = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(reopened.ok);
			assert.equal(reopened.capabilities.merge.kind, 'available');
			const again = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.equal(again.ok && again.status, 'merged');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('reads a merge task through the same connection, account and repository', async () => {
		const fixture = await setup();
		try {
			const status = {
				...address,
				number: 42,
				mergeTaskId: 't1',
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: sourceSha,
			};
			let task: Response = Response.json({ task_status: 'PENDING' });
			fixture.respond = ({ url }) =>
				url.pathname === `${repoPath}/pullrequests/42/merge/task-status/t1` ? task.clone() : undefined;
			const outcome = async () => {
				const result = await fixture.manager.getBitbucketPullRequestMergeStatus(status);
				return result.ok
					? result.status === 'failed'
						? `failed:${result.reason}`
						: result.status
					: result.reason;
			};
			const queuedTask = (id: number) =>
				Response.json({
					task_status: 'PENDING',
					queued_pullrequest: {
						type: 'queued_pullrequest',
						status: 'QUEUED',
						pullrequest: toPullRequest({ id: id }),
					},
				});

			assert.equal(await outcome(), 'outcome-unknown');
			fixture.current = toPullRequest({ queued: true });
			assert.equal(await outcome(), 'outcome-unknown');
			task = queuedTask(41);
			assert.equal(await outcome(), 'outcome-unknown');
			task = queuedTask(42);
			assert.equal(await outcome(), 'pending');
			fixture.current = toPullRequest();

			const mergedResult = (overrides: Record<string, unknown>) =>
				Response.json({
					task_status: 'SUCCESS',
					merge_result: toPullRequest({ state: 'MERGED', ...overrides }),
				});
			task = mergedResult({});
			const before = fixture.cacheInvalidations();
			assert.equal(await outcome(), 'merged');
			assert.equal(fixture.cacheInvalidations(), before + 1);

			for (const overrides of [
				{ source: { ...toPullRequest().source, commit: { hash: 'c'.repeat(12) } } },
				{ destination: { ...toPullRequest().destination, branch: { name: 'release' } } },
				{ source: { ...toPullRequest().source, branch: { name: 'feature/other' } } },
			]) {
				task = mergedResult(overrides);
				assert.equal(await outcome(), 'outcome-unknown');
			}
			task = Response.json({ task_status: 'SUCCESS', merge_result: { id: 42, state: 'MERGED' } });
			fixture.current = toPullRequest({ state: 'MERGED' });
			assert.equal(await outcome(), 'outcome-unknown');

			task = errorResponse(409, 'Unable to merge because one of the refs changed');
			fixture.current = toPullRequest({
				state: 'MERGED',
				destination: { ...toPullRequest().destination, branch: { name: 'release' } },
			});
			const refused = await fixture.manager.getBitbucketPullRequestMergeStatus(status);
			assert.ok(refused.ok && refused.status === 'failed');
			assert.equal(refused.reason, 'conflict');
			assert.equal(refused.pullRequest?.targetBranch, 'release');
			fixture.current = toPullRequest();

			for (const message of [
				'Something unexpected happened',
				'Failed to read build status',
				'Error running checks',
				'Unable to check for conflicts',
				'The service needs to check approvals later',
				'Build service has conflicts with cache',
				'Failed to check whether the pull request has conflicts',
				'Merge requires a retry',
				'Merging requires 2 approvals',
			]) {
				task = errorResponse(400, message);
				assert.equal(await outcome(), 'outcome-unknown', message);
			}
			task = errorResponse(400, 'This pull request has conflicts');
			assert.equal(await outcome(), 'failed:conflict');
			task = errorResponse(400, 'The pull request left the merge queue without merging');
			assert.equal(await outcome(), 'failed:policy-blocked');
			task = new Response('{', { status: 400, headers: { 'content-type': 'application/problem+json' } });
			assert.equal(await outcome(), 'outcome-unknown');
			task = errorResponse(400, 'The provided task ID does not relate to this pull request');
			assert.equal(await outcome(), 'invalid-input');

			task = Response.json({ task_status: 'PENDING' });
			fixture.current = toPullRequest({ state: 'DECLINED' });
			assert.equal(await outcome(), 'outcome-unknown');

			for (const mergeTaskId of ['../t1', '.', '..']) {
				assert.deepEqual(
					await fixture.manager.getBitbucketPullRequestMergeStatus({ ...status, mergeTaskId: mergeTaskId }),
					{ ok: false, reason: 'invalid-input' },
				);
			}
			assert.deepEqual(
				await fixture.manager.getBitbucketPullRequestMergeStatus({
					...status,
					expectedAccountId: '{00000000-0000-4000-8000-000000000002}',
				}),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('settles an unsettled merge only on evidence about its own task or a terminal pull request', async () => {
		const fixture = await setup();
		try {
			const location = `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`;
			fixture.respond = ({ method }) =>
				method === 'POST' ? new Response(null, { status: 202, headers: { location: location } }) : undefined;
			assert.ok((await fixture.manager.writeBitbucketPullRequest(merge)).ok);

			const status = {
				...address,
				number: 42,
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: sourceSha,
			};
			fixture.respond = ({ url }) =>
				url.pathname.endsWith('/merge/task-status/other')
					? errorResponse(409, 'Unable to merge because one of the refs changed')
					: url.pathname.endsWith('/merge/task-status/t1')
						? errorResponse(400, 'The pull request left the merge queue without merging')
						: undefined;
			const foreign = await fixture.manager.getBitbucketPullRequestMergeStatus({
				...status,
				mergeTaskId: 'other',
			});
			assert.ok(foreign.ok && foreign.status === 'failed');
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');

			const own = await fixture.manager.getBitbucketPullRequestMergeStatus({ ...status, mergeTaskId: 't1' });
			assert.ok(own.ok && own.status === 'failed');
			fixture.respond = undefined;
			const retried = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.equal(retried.ok && retried.status, 'merged');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('settles a merge recorded without a task only on the pull request, never on a task status', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) => (method === 'POST' ? errorResponse(555, 'Timed out') : undefined);
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');

			const status = {
				...address,
				number: 42,
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: sourceSha,
			};
			fixture.respond = ({ url }) =>
				url.pathname.endsWith('/merge/task-status/t0')
					? errorResponse(409, 'Unable to merge because one of the refs changed')
					: url.pathname.endsWith('/merge/task-status/t2')
						? Response.json({ task_status: 'SUCCESS', merge_result: toPullRequest({ state: 'MERGED' }) })
						: undefined;
			const stale = await fixture.manager.getBitbucketPullRequestMergeStatus({ ...status, mergeTaskId: 't0' });
			assert.ok(stale.ok && stale.status === 'failed');
			const foreign = await fixture.manager.getBitbucketPullRequestMergeStatus({ ...status, mergeTaskId: 't2' });
			assert.ok(foreign.ok && foreign.status === 'merged');
			assert.equal(fixture.current.state, 'OPEN');
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.ok(resolved.capabilities.merge.kind === 'unavailable');
			assert.equal(resolved.capabilities.merge.reason, 'outcome-unknown');
			assert.equal(resolved.capabilities.merge.unsettled?.action, 'merge');
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('reads a merge task status while a merge to the same pull request is still in flight', async () => {
		const fixture = await setup();
		try {
			let onDispatched!: (release: () => void) => void;
			const dispatched = new Promise<() => void>(resolve => {
				onDispatched = resolve;
			});
			fixture.respond = ({ method, url }) => {
				if (method === 'POST') {
					return new Promise<Response>(resolve => {
						onDispatched(() => resolve(errorResponse(555, 'Timed out')));
					});
				}
				return url.pathname.endsWith('/merge/task-status/t0')
					? Response.json({ task_status: 'PENDING' })
					: undefined;
			};
			const inFlight = fixture.manager.writeBitbucketPullRequest(merge);
			const release = await dispatched;

			const status = await fixture.manager.getBitbucketPullRequestMergeStatus({
				...address,
				number: 42,
				mergeTaskId: 't0',
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: sourceSha,
			});
			assert.equal(reasonOf(status), 'outcome-unknown');

			release();
			assert.equal(reasonOf(await inFlight), 'outcome-unknown');
		} finally {
			fixture.dispose();
		}
	});

	test('never settles a create without a receipt on a matching pull request, open or closed', async () => {
		const fixture = await setup();
		try {
			let lost = true;
			fixture.respond = ({ method, url }) => {
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests` && lost) {
					throw new Error('connection reset');
				}
				if (method === 'GET' && url.pathname.startsWith(`${repoPath}/pullrequests/4`)) {
					return Response.json(toPullRequest({ id: 43, state: 'MERGED', created_on: createdOn }));
				}
				return undefined;
			};
			const held = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(!held.ok && held.reason === 'outcome-unknown');
			assert.equal(held.unsettled?.action === 'create' && held.unsettled.pullRequestNumber, undefined);
			lost = false;

			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			fixture.openFromSource = [toPullRequest({ id: 44, created_on: createdOn })];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'conflict',
			});
			fixture.openFromSource = [];
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
			assert.ok(
				!fixture.calls.some(call => /^\/2\.0\/repositories\/.+\/pullrequests\/\d+$/.test(call.url.pathname)),
			);
		} finally {
			fixture.dispose();
		}
	});

	test('settles an uncertain create once the pull request its receipt named is open or closed', async () => {
		const fixture = await setup();
		try {
			fixture.serverDate = undefined;
			const held = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(!held.ok && held.unsettled?.action === 'create');
			assert.equal(held.unsettled.pullRequestNumber, 43);
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';

			let landed = toPullRequest({ id: 43, created_on: createdOn });
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/43` ? Response.json(landed) : undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);

			landed = toPullRequest({ id: 43, created_on: createdOn, state: 'DECLINED' });
			const retried = await fixture.manager.writeBitbucketPullRequest(create);
			assert.equal(retried.ok && retried.status, 'created');
			assert.equal(fixture.mutations().length, 2);

			fixture.serverDate = undefined;
			const lost = { ...create, title: 'Lost' };
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(lost)), 'outcome-unknown');
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';
			fixture.openFromSource = [{ id: 43, source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(lost), { ok: false, reason: 'conflict' });
			fixture.openFromSource = [];
			const recovered = await fixture.manager.writeBitbucketPullRequest(lost);
			assert.equal(recovered.ok && recovered.status, 'created');

			fixture.serverDate = undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(lost)), 'outcome-unknown');
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/43`
					? errorResponse(404, 'Not found')
					: undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(lost)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 5);
			const receipted = await fixture.manager.writeBitbucketPullRequest(lost);
			assert.ok(!receipted.ok && receipted.unsettled?.action === 'create');
			assert.equal(receipted.unsettled.pullRequestNumber, 43);
			const release = {
				...address,
				action: 'create',
				sourceBranch: create.sourceBranch,
				attemptId: receipted.unsettled.attemptId,
			} satisfies BitbucketPullRequestWriteReleaseOptions;
			fixture.openFromSource = [{ id: 43, source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: true,
				observed: 'pull-request-open',
			});
			fixture.respond = undefined;
			fixture.openFromSource = [];
			fixture.serverDate = undefined;
			const shown = await fixture.manager.writeBitbucketPullRequest(lost);
			assert.ok(!shown.ok && shown.unsettled?.action === 'create');
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';
			fixture.openFromSource = [{ id: 43, source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.release({ ...release, attemptId: shown.unsettled.attemptId }), {
				ok: true,
				released: true,
				observed: 'pull-request-open',
				pullRequestNumber: 43,
			});
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/43`
					? Response.json(toPullRequest({ id: 43, created_on: createdOn, state: 'MERGED' }))
					: undefined;
			assert.deepEqual(await fixture.release({ ...release, attemptId: 'other' }), {
				ok: false,
				reason: 'conflict',
			});
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(lost), { ok: false, reason: 'conflict' });
			fixture.openFromSource = [];
			assert.equal(fixture.mutations().length, 6);

			fixture.serverDate = undefined;
			const declined = await fixture.manager.writeBitbucketPullRequest(lost);
			assert.ok(!declined.ok && declined.unsettled?.action === 'create');
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/43`
					? Response.json(toPullRequest({ id: 43, created_on: createdOn, state: 'DECLINED' }))
					: undefined;
			assert.deepEqual(
				await fixture.release({
					...release,
					attemptId: declined.unsettled.attemptId,
				}),
				{ ok: true, released: true, observed: 'pull-request-closed', pullRequestNumber: 43 },
			);
			assert.equal(fixture.mutations().length, 7);
		} finally {
			fixture.dispose();
		}
	});

	test('never settles an uncertain create on a receipt naming another branch or repository', async () => {
		const fixture = await setup();
		try {
			for (const [branch, source] of [
				['feature/1', { branch: { name: 'feature/other' } }],
				['feature/2', { branch: { name: 'feature/2' }, repository: { uuid: '{fork}' } }],
			] as const) {
				fixture.branches[branch] = sourceSha;
				const receipt = toPullRequest({
					id: 44,
					created_on: createdOn,
					source: { ...fixture.current.source, ...source },
				});
				fixture.respond = ({ method, url }) => {
					if (method === 'POST') return Response.json(receipt, { status: 201 });
					if (url.pathname === `${repoPath}/pullrequests/44`) {
						return Response.json({ ...receipt, state: 'DECLINED' });
					}
					return undefined;
				};
				const write = { ...create, sourceBranch: branch };
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(write)), 'outcome-unknown');
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(write)), 'outcome-unknown');
			}
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test("never settles one account's uncertain create on another account's pull requests from the branch", async () => {
		const fixture = await setup();
		try {
			fixture.allowPrimary = true;
			fixture.respond = ({ method, url }) => {
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests`) {
					throw new Error('connection reset');
				}
				return undefined;
			};
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			fixture.respond = undefined;

			const other = { ...create, connectionId: 'primary', expectedAccountId: otherAccountId };
			assert.equal(
				reasonOf(await fixture.manager.writeBitbucketPullRequest({ ...other, targetBranch: 'main' })),
				'outcome-unknown',
			);

			fixture.openFromSource = [
				toPullRequest({ id: 52, created_on: createdOn, author: { uuid: otherAccountId } }),
			];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(other), { ok: false, reason: 'conflict' });
			fixture.openFromSource = [];
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(create)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps a validated merge task result when the pull request read after it fails', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			assert.ok((await fixture.manager.writeBitbucketPullRequest(merge)).ok);

			const status = {
				...address,
				number: 42,
				mergeTaskId: 't1',
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: sourceSha,
			};
			let task = Response.json({ task_status: 'SUCCESS', merge_result: toPullRequest({ state: 'MERGED' }) });
			fixture.respond = ({ url }) => {
				if (url.pathname.endsWith('/merge/task-status/t1')) return task.clone();
				return url.pathname === `${repoPath}/pullrequests/42` ? errorResponse(429, 'Rate limited') : undefined;
			};
			const merged = await fixture.manager.getBitbucketPullRequestMergeStatus(status);
			assert.ok(merged.ok && merged.status === 'merged');
			assert.equal(merged.pullRequest.state, 'merged');

			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t2`,
							},
						})
					: undefined;
			assert.ok((await fixture.manager.writeBitbucketPullRequest(merge)).ok);
			task = errorResponse(409, 'Unable to merge because one of the refs changed');
			fixture.respond = ({ url }) => {
				if (url.pathname.endsWith('/merge/task-status/t2')) return task.clone();
				return url.pathname === `${repoPath}/pullrequests/42` ? errorResponse(429, 'Rate limited') : undefined;
			};
			assert.deepEqual(
				await fixture.manager.getBitbucketPullRequestMergeStatus({ ...status, mergeTaskId: 't2' }),
				{
					ok: true,
					status: 'failed',
					reason: 'conflict',
				},
			);
			fixture.respond = undefined;
			const again = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.equal(again.ok && again.status, 'merged');
			assert.equal(fixture.mutations().length, 3);
		} finally {
			fixture.dispose();
		}
	});

	test('records every write that fails after fetch was called, whatever the transport says', async () => {
		const fixture = await setup();
		try {
			const failure = (cause: object) => Object.assign(new TypeError('fetch failed'), { cause: cause });
			let respond: (() => Response) | undefined;
			fixture.respond = ({ method }) => (method === 'POST' ? respond?.() : undefined);
			const brokenBody = () =>
				new Response(
					new ReadableStream({
						pull: controller => controller.error(failure({ code: 'UND_ERR_CONNECT_TIMEOUT' })),
					}),
					{ status: 201, headers: { 'content-type': 'application/json' } },
				);
			for (const [index, fail] of [
				() => brokenBody(),
				() => {
					throw failure({ code: 'ENOTFOUND', syscall: 'getaddrinfo' });
				},
			].entries()) {
				respond = fail;
				const branch = `feature/t${index}`;
				fixture.branches[branch] = sourceSha;
				const write = { ...create, sourceBranch: branch };
				const held = await fixture.manager.writeBitbucketPullRequest(write);
				assert.ok(!held.ok && held.reason === 'outcome-unknown');
				assert.ok(held.unsettled != null);
				respond = undefined;
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(write)), 'outcome-unknown');

				assert.deepEqual(
					await fixture.release({
						...address,
						action: 'create',
						sourceBranch: branch,
						attemptId: held.unsettled.attemptId,
					}),
					{ ok: true, released: true, observed: 'no-open-pull-request' },
				);
				const created = await fixture.manager.writeBitbucketPullRequest(write);
				assert.equal(created.ok && created.status, 'created');
			}
			assert.equal(fixture.mutations().length, 4);

			respond = () => {
				throw failure({ code: 'ENOTFOUND', syscall: 'getaddrinfo' });
			};
			const held = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(!held.ok && held.reason === 'outcome-unknown');
			assert.ok(held.unsettled?.action === 'merge');
			respond = undefined;
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.deepEqual(
				await fixture.release({
					...address,
					action: 'merge',
					number: 42,
					attemptId: held.unsettled.attemptId,
				}),
				{ ok: true, released: true, observed: 'pull-request-open', pullRequestNumber: 42 },
			);
			const merged = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.equal(merged.ok && merged.status, 'merged');
			assert.equal(fixture.mutations().length, 6);
		} finally {
			fixture.dispose();
		}
	});

	test('releases a held create only for its attempt and never while another pull request from its branch is open', async () => {
		const fixture = await setup();
		try {
			fixture.allowPrimary = true;
			fixture.respond = ({ method, url }) => {
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests`) {
					throw new Error('connection reset');
				}
				return undefined;
			};
			const lost = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(!lost.ok && lost.reason === 'outcome-unknown');
			const held = lost.unsettled;
			assert.ok(held?.action === 'create');
			assert.equal(held.accountId, accountId);
			assert.equal(held.sourceBranch, 'feature/123');
			assert.equal(held.targetBranch, 'main');
			fixture.respond = undefined;

			const again = await fixture.manager.writeBitbucketPullRequest(create);
			assert.deepEqual(again, { ok: false, reason: 'outcome-unknown', unsettled: held });

			const release = {
				...address,
				action: 'create',
				sourceBranch: 'feature/123',
				attemptId: held.attemptId,
			} satisfies BitbucketPullRequestWriteReleaseOptions;
			assert.deepEqual(
				await fixture.release({
					...release,
					workspaceId: '{00000000-0000-4000-8000-000000000003}',
				}),
				{ ok: false, reason: 'not-found' },
			);
			const listReads = () =>
				fixture.calls.filter(call => call.method === 'GET' && call.url.pathname === `${repoPath}/pullrequests`)
					.length;
			const readsBefore = listReads();
			assert.deepEqual(
				await fixture.manager.releaseBitbucketPullRequestWrite({ ...release, attemptId: 'other' }),
				{
					ok: false,
					reason: 'conflict',
					unsettled: held,
				},
			);
			assert.equal(listReads(), readsBefore);
			const other = { id: 60, source: { repository: { uuid: repo.uuid } } };
			fixture.openFromSource = [other];
			assert.deepEqual(await fixture.release(release), { ok: false, reason: 'conflict', pullRequestNumber: 60 });
			assert.deepEqual(
				await fixture.release({ ...release, connectionId: 'primary', expectedAccountId: otherAccountId }),
				{ ok: false, reason: 'conflict', pullRequestNumber: 60 },
			);
			fixture.openFromSource = [other, { id: 61, source: { repository: { uuid: repo.uuid } } }];
			assert.deepEqual(await fixture.release(release), { ok: false, reason: 'conflict' });
			fixture.openFromSource = [other];
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/60`
					? Response.json(
							toPullRequest({
								id: 60,
								created_on: createdOn,
								source: { ...toPullRequest().source, branch: { name: 'another-branch' } },
							}),
						)
					: undefined;
			assert.deepEqual(await fixture.release(release), { ok: false, reason: 'conflict' });
			fixture.respond = undefined;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'conflict',
			});
			assert.equal(fixture.mutations().length, 1);

			fixture.openFromSource = [];
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), again);
			assert.equal(fixture.mutations().length, 1);
			assert.deepEqual(
				await fixture.manager.releaseBitbucketPullRequestWrite({ ...release, attemptId: 'other' }),
				{
					ok: false,
					reason: 'conflict',
					unsettled: held,
				},
			);
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), again);
			assert.deepEqual(
				await fixture.release({ ...release, connectionId: 'primary', expectedAccountId: otherAccountId }),
				{ ok: true, released: true, observed: 'no-open-pull-request' },
			);
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: false,
				observed: 'no-open-pull-request',
			});
			const created = await fixture.manager.writeBitbucketPullRequest(create);
			assert.equal(created.ok && created.status, 'created');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('releases a held merge only when its pull request is open and its task decides nothing', async () => {
		const fixture = await setup();
		try {
			const location = (id: string) =>
				`https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/${id}`;
			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, { status: 202, headers: { location: location('t1') } })
					: undefined;
			assert.ok((await fixture.manager.writeBitbucketPullRequest(merge)).ok);
			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok && resolved.capabilities.merge.kind === 'unavailable');
			const held = resolved.capabilities.merge.unsettled;
			assert.ok(held?.action === 'merge');
			assert.equal(held.number, 42);
			assert.equal(held.mergeTaskId, 't1');
			assert.equal(held.accountId, accountId);

			fixture.current = toPullRequest({ draft: true });
			const blocked = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(blocked.ok);
			assert.deepEqual(blocked.capabilities.merge, {
				kind: 'unavailable',
				reason: 'policy-blocked',
				unsettled: held,
			});
			fixture.current = toPullRequest();

			const release = {
				...address,
				action: 'merge',
				number: 42,
				attemptId: held.attemptId,
			} satisfies BitbucketPullRequestWriteReleaseOptions;
			let task = Response.json({
				task_status: 'PENDING',
				queued_pullrequest: { type: 'queued_pullrequest', pullrequest: toPullRequest() },
			});
			fixture.respond = ({ url }) => (url.pathname.endsWith('/merge/task-status/t1') ? task.clone() : undefined);
			assert.deepEqual(await fixture.release(release), {
				ok: false,
				reason: 'conflict',
			});
			task = Response.json({ task_status: 'PENDING' });
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: true,
				observed: 'pull-request-open',
				pullRequestNumber: 42,
			});

			fixture.respond = undefined;
			const merged = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.equal(merged.ok && merged.status, 'merged');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('lets only the held task id decide a merge release', async () => {
		const fixture = await setup();
		try {
			fixture.allowPrimary = true;
			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			const pending = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(pending.ok && pending.status === 'pending');
			const held = pending.unsettled;

			const taskReads: string[] = [];
			fixture.respond = ({ url }) => {
				const id = /\/merge\/task-status\/(\w+)$/.exec(url.pathname)?.[1];
				if (id == null) return undefined;

				taskReads.push(id);
				return id === 't1'
					? Response.json({
							task_status: 'PENDING',
							queued_pullrequest: { type: 'queued_pullrequest', pullrequest: toPullRequest() },
						})
					: Response.json({ task_status: 'PENDING' });
			};
			const release = {
				...address,
				action: 'merge',
				number: 42,
				attemptId: held.attemptId,
			} satisfies BitbucketPullRequestWriteReleaseOptions;
			const pullRequestReads = () =>
				fixture.calls.filter(
					call => call.method === 'GET' && call.url.pathname === `${repoPath}/pullrequests/42`,
				).length;
			const readsBefore = pullRequestReads();
			for (const current of [
				toPullRequest(),
				toPullRequest({ queued: true }),
				toPullRequest({ state: 'MERGED' }),
			]) {
				fixture.current = current;
				for (const attemptId of [held.attemptId, 'another-attempt']) {
					assert.deepEqual(
						await fixture.release({
							...release,
							attemptId: attemptId,
							mergeTaskId: 't2',
						}),
						{ ok: false, reason: 'invalid-input', unsettled: held },
					);
				}
				assert.deepEqual(
					await fixture.manager.releaseBitbucketPullRequestWrite({
						...release,
						attemptId: 'another-attempt',
					}),
					{ ok: false, reason: 'conflict', unsettled: held },
				);
				for (const mergeTaskId of ['t2', undefined]) {
					assert.deepEqual(
						await fixture.manager.releaseBitbucketPullRequestWrite({
							...release,
							connectionId: 'primary',
							expectedAccountId: otherAccountId,
							attemptId: 'another-attempt',
							mergeTaskId: mergeTaskId,
						}),
						{ ok: false, reason: mergeTaskId != null ? 'invalid-input' : 'conflict' },
					);
				}
			}
			fixture.current = toPullRequest();
			assert.deepEqual(taskReads, []);
			assert.equal(pullRequestReads(), readsBefore);
			assert.deepEqual(await fixture.release(release), {
				ok: false,
				reason: 'conflict',
			});
			assert.deepEqual(taskReads, ['t1']);

			const resolved = await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok && resolved.capabilities.merge.kind === 'unavailable');
			assert.equal(resolved.capabilities.merge.unsettled, held);
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('releases a held merge only on a bare, valid PENDING of its own task', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			const pending = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(pending.ok && pending.status === 'pending');
			const release = {
				...address,
				action: 'merge',
				number: 42,
				attemptId: pending.unsettled.attemptId,
			} satisfies BitbucketPullRequestWriteReleaseOptions;

			let task: Response = Response.json({});
			fixture.respond = ({ url }) => (url.pathname.endsWith('/merge/task-status/t1') ? task.clone() : undefined);
			for (const body of [
				{},
				[],
				'PENDING',
				{ task_status: 'QUEUED' },
				{ task_status: 'PENDING', queued_pullrequest: 'yes' },
				{
					task_status: 'PENDING',
					queued_pullrequest: { type: 'queued_pullrequest', pullrequest: toPullRequest({ id: 43 }) },
				},
			]) {
				task = Response.json(body);
				assert.deepEqual(
					await fixture.release(release),
					{ ok: false, reason: 'outcome-unknown' },
					JSON.stringify(body),
				);
			}
			task = new Response('', { status: 200 });
			assert.equal(reasonOf(await fixture.release(release)), 'outcome-unknown');
			assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(merge)), 'outcome-unknown');
			assert.equal(fixture.mutations().length, 1);

			task = Response.json({ task_status: 'PENDING' });
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: true,
				observed: 'pull-request-open',
				pullRequestNumber: 42,
			});
		} finally {
			fixture.dispose();
		}
	});

	test('exposes unsettled writes as frozen copies that cannot change their release or settlement', async () => {
		const fixture = await setup();
		try {
			fixture.serverDate = undefined;
			const created = await fixture.manager.writeBitbucketPullRequest(create);
			assert.ok(!created.ok && created.unsettled?.action === 'create');
			const receipt = created.unsettled;
			assert.ok(Object.isFrozen(receipt));
			assert.throws(() => {
				(receipt as { pullRequestNumber?: number }).pullRequestNumber = 7;
			}, TypeError);
			assert.throws(() => {
				(receipt as { attemptId: string }).attemptId = 'forged';
			}, TypeError);
			fixture.serverDate = 'Sun, 29 Nov 2026 10:00:00 GMT';
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/43`
					? Response.json(toPullRequest({ id: 43, created_on: createdOn, state: 'DECLINED' }))
					: undefined;
			const retried = await fixture.manager.writeBitbucketPullRequest(create);
			assert.equal(retried.ok && retried.status, 'created');

			fixture.respond = ({ method }) =>
				method === 'POST'
					? new Response(null, {
							status: 202,
							headers: {
								location: `https://api.bitbucket.org${repoPath}/pullrequests/42/merge/task-status/t1`,
							},
						})
					: undefined;
			const pending = await fixture.manager.writeBitbucketPullRequest(merge);
			assert.ok(pending.ok && pending.status === 'pending');
			const attemptId = pending.unsettled.attemptId;
			assert.throws(() => {
				(pending.unsettled as { mergeTaskId?: string }).mergeTaskId = 't2';
			}, TypeError);
			assert.throws(() => {
				(pending.unsettled as { attemptId: string }).attemptId = 'forged';
			}, TypeError);
			const reads: string[] = [];
			fixture.respond = ({ url }) => {
				const id = /\/merge\/task-status\/(\w+)$/.exec(url.pathname)?.[1];
				if (id != null) {
					reads.push(id);
				}
				return id != null ? Response.json({ task_status: 'PENDING' }) : undefined;
			};
			assert.deepEqual(
				await fixture.release({
					...address,
					action: 'merge',
					number: 42,
					attemptId: attemptId,
				}),
				{ ok: true, released: true, observed: 'pull-request-open', pullRequestNumber: 42 },
			);
			assert.deepEqual(reads, ['t1']);
			assert.equal(fixture.mutations().length, 3);
		} finally {
			fixture.dispose();
		}
	});

	test('adopts the attempt Core holds when the host only has its own attempt id', async () => {
		const fixture = await setup();
		try {
			fixture.allowPrimary = true;
			let createCalls = 0;
			fixture.respond = ({ method, url, token }) => {
				if (token === 'primary-token' && url.pathname.includes('/pullrequests')) {
					return errorResponse(403, 'Your credentials lack one or more required privilege scopes.');
				}
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests` && createCalls++ === 0) {
					throw new Error('connection reset');
				}
				if (method === 'POST' && url.pathname === `${repoPath}/pullrequests/42/merge`) {
					throw new Error('connection reset');
				}
				return undefined;
			};
			const hostRecord = 'host-write-ahead-id';
			const pullRequestReads = () =>
				fixture.calls.filter(call => call.url.pathname.includes('/pullrequests')).length;
			for (const [write, release] of [
				[create, { ...address, action: 'create', sourceBranch: create.sourceBranch, attemptId: hostRecord }],
				[merge, { ...address, action: 'merge', number: 42, attemptId: hostRecord }],
			] as const) {
				const lost = await fixture.manager.writeBitbucketPullRequest(write);
				assert.ok(!lost.ok && lost.unsettled != null);
				const reads = pullRequestReads();

				const otherAccount = { ...release, connectionId: 'primary', expectedAccountId: otherAccountId };
				assert.deepEqual(await fixture.manager.releaseBitbucketPullRequestWrite(otherAccount), {
					ok: false,
					reason: 'conflict',
				});
				assert.equal(pullRequestReads(), reads);

				const adopted = await fixture.manager.releaseBitbucketPullRequestWrite(release);
				assert.deepEqual(adopted, { ok: false, reason: 'conflict', unsettled: lost.unsettled });
				assert.equal(pullRequestReads(), reads);
				assert.equal(reasonOf(await fixture.manager.writeBitbucketPullRequest(write)), 'outcome-unknown');

				assert.ok(!adopted.ok && adopted.unsettled != null);
				const released = await fixture.manager.releaseBitbucketPullRequestWrite({
					...release,
					attemptId: adopted.unsettled.attemptId,
				});
				assert.ok(released.ok && released.released);
				const again = await fixture.manager.releaseBitbucketPullRequestWrite(release);
				assert.ok(again.ok && !again.released);
			}
			const created = await fixture.manager.writeBitbucketPullRequest(create);
			assert.equal(created.ok && created.status, 'created');
			assert.equal(fixture.mutations().length, 3);
		} finally {
			fixture.dispose();
		}
	});

	test('rereads a merge the host still holds after Core forgot it', async () => {
		const fixture = await setup();
		try {
			const release = {
				...address,
				action: 'merge',
				number: 42,
				attemptId: 'from-a-previous-run',
				mergeTaskId: 't9',
			} satisfies BitbucketPullRequestWriteReleaseOptions;
			let task: Response = errorResponse(409, 'Unable to merge because one of the refs changed');
			fixture.respond = ({ url }) => (url.pathname.endsWith('/merge/task-status/t9') ? task.clone() : undefined);
			assert.deepEqual(await fixture.release(release), {
				ok: false,
				reason: 'conflict',
			});
			task = Response.json({ task_status: 'PENDING' });
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: false,
				observed: 'pull-request-open',
				pullRequestNumber: 42,
			});
			fixture.current = toPullRequest({ state: 'MERGED' });
			assert.deepEqual(await fixture.release(release), {
				ok: true,
				released: false,
				observed: 'pull-request-closed',
				pullRequestNumber: 42,
			});
			assert.deepEqual(await fixture.release({ ...release, mergeTaskId: '..' }), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps one Bitbucket integration, and so one record of unsettled writes, per manager', async () => {
		const fixture = await setup();
		try {
			const [first, second] = await Promise.all([
				fixture.manager.get(GitCloudHostIntegrationId.Bitbucket),
				fixture.manager.get(GitCloudHostIntegrationId.Bitbucket),
			]);
			assert.ok(first != null);
			assert.equal(first, second);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps reads and permission refusals typed whatever their body', async () => {
		const fixture = await setup();
		try {
			const undecodable = (status: number) =>
				new Response('{', { status: status, headers: { 'content-type': 'application/problem+json' } });
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/refs/branches/main` ? undecodable(404) : undefined;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'not-found',
			});
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'target-changed',
			});

			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname === `${repoPath}/pullrequests/42` ? undecodable(403) : undefined;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(merge), {
				ok: false,
				reason: 'forbidden',
			});

			fixture.respond = ({ method }) =>
				method === 'POST'
					? Response.json(
							{ type: 'error', error: { message: 'You do not have permission to create pull requests' } },
							{ status: 403, headers: { 'retry-after': '20' } },
						)
					: undefined;
			assert.deepEqual(await fixture.manager.writeBitbucketPullRequest(create), {
				ok: false,
				reason: 'forbidden',
			});
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps HTTP refusals typed when the transport cannot decode their body', async () => {
		const fixture = await setup();
		try {
			const cases: [BitbucketPullRequestWriteOptions, number, Record<string, string>, string][] = [
				[create, 400, {}, 'invalid-input'],
				[merge, 400, {}, 'policy-blocked'],
				[create, 403, {}, 'forbidden'],
				[create, 403, { 'retry-after': '20' }, 'rate-limit'],
				[create, 404, {}, 'not-found'],
				[merge, 409, {}, 'conflict'],
				[create, 429, {}, 'rate-limit'],
				[merge, 555, {}, 'outcome-unknown'],
			];
			for (const [options, status, headers, reason] of cases) {
				for (const response of [
					new Response('{"type":"about:blank"}', {
						status: status,
						headers: { 'content-type': 'application/problem+json', ...headers },
					}),
					new Response('{not json', {
						status: status,
						headers: { 'content-type': 'application/json', ...headers },
					}),
				]) {
					fixture.current = toPullRequest();
					const before = fixture.mutations().length;
					fixture.respond = ({ method }) => (method !== 'GET' ? response.clone() : undefined);
					assert.equal(
						reasonOf(await fixture.manager.writeBitbucketPullRequest(options)),
						reason,
						`${status} ${response.headers.get('content-type')}`,
					);
					assert.equal(fixture.mutations().length, before + 1);
					if (reason === 'outcome-unknown') {
						fixture.respond = undefined;
						fixture.current = toPullRequest({ state: 'MERGED' });
						await fixture.manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 });
					}
				}
			}
		} finally {
			fixture.dispose();
		}
	});
});
