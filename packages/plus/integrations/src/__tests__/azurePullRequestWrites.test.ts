import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import type { AzurePullRequestWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const organization = 'ExampleOrg';
const project = { id: '12ba3e78-27d9-4ad4-82a2-4142734e75f0', name: 'Example Project' };
const repo = { id: '58650c76-e42c-4377-9ddd-8c2fdecabaa5', name: 'Example Repo', project: project };
const accountId = 'c186e2f6-749d-4af6-82ca-67fbed9f205d';
const organizationUserId = 'c0c128c4-f37b-4ce7-b294-4b1f7119b407';
const providerId = GitCloudHostIntegrationId.AzureDevOps;
const canonical = {
	organization: organization,
	projectId: project.id,
	projectName: project.name,
	repositoryId: repo.id,
	repositoryName: repo.name,
};
const scope = { connectionId: 'selected', organization: organization, project: project.name, repository: repo.name };
const address = {
	connectionId: scope.connectionId,
	expectedAccountId: accountId,
	organization: organization,
	projectId: project.id,
	repositoryId: repo.id,
};
const sourceSha = 'a'.repeat(40);
const targetSha = 'b'.repeat(40);
const sourceRef = 'refs/heads/feature/123';
const targetRef = 'refs/heads/main';
const pr = {
	pullRequestId: 42,
	repository: repo,
	status: 'active',
	isDraft: false,
	createdBy: { id: organizationUserId },
	reviewers: [] as { id: string; vote: number }[],
	title: 'Original',
	description: 'Description',
	sourceRefName: sourceRef,
	targetRefName: targetRef,
	lastMergeSourceCommit: { commitId: sourceSha },
	lastMergeTargetCommit: { commitId: targetSha },
	mergeStatus: 'succeeded',
};
const complete = {
	...address,
	action: 'complete',
	number: pr.pullRequestId,
	strategy: 'squash',
	expectedSourceRef: sourceRef,
	expectedTargetRef: targetRef,
	expectedSourceSha: sourceSha,
	expectedTargetSha: targetSha,
} satisfies AzurePullRequestWriteOptions;
const create = {
	...address,
	action: 'create',
	sourceRef: sourceRef,
	targetRef: targetRef,
	title: 'New',
} satisfies AzurePullRequestWriteOptions;
const repoPath = `/${organization}/${project.id}/_apis/git/repositories/${repo.id}`;
const permissionPath = `/${organization}/_apis/permissions/2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87/16384`;
const namedRepoPath = `/${organization}/Example%20Project/_apis/git/repositories/Example%20Repo`;

type Call = { method: string; url: URL; body: Record<string, unknown> };
async function setup(auth: ProviderAuthenticationSession['type'] = 'oauth') {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const selected: ProviderAuthenticationSession = {
		id: 'selected',
		accessToken: 'selected-token',
		account: { id: 'stored-label', label: 'Selected' },
		scopes: ['vso.code_manage'],
		cloud: true,
		type: auth,
		domain: 'dev.azure.com',
	};
	await configured.storeSession(providerId, { ...selected, id: 'primary', accessToken: 'primary-token' });
	await configured.storeSession(providerId, selected);
	await configured.setPrimaryConnection(providerId, 'primary');
	const calls: Call[] = [];
	const fixture = {
		manager: createIntegrationManager(runtime),
		current: { ...pr },
		targetTip: targetSha,
		calls: calls,
		respond: undefined as ((call: Call) => Response | undefined | Promise<Response | undefined>) | undefined,
		mutations: () => calls.filter(call => call.method !== 'GET'),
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
		};
		calls.push(call);
		const headers = new Headers(init?.headers);
		const accounts = url.pathname === '/_apis/accounts';
		const profile = url.pathname === '/_apis/profile/profiles/me';
		assert.equal(url.origin, accounts || profile ? 'https://app.vssps.visualstudio.com' : 'https://dev.azure.com');
		assert.equal(headers.get('authorization'), accounts ? 'Basic OnNlbGVjdGVkLXRva2Vu' : 'Bearer selected-token');
		assert.equal(init?.redirect, 'error');

		const custom = await fixture.respond?.(call);
		if (custom != null) return custom;

		if (call.method !== 'GET') {
			assert.equal(headers.get('content-type'), 'application/json');
		}

		switch (`${call.method} ${url.pathname}`) {
			case 'GET /_apis/profile/profiles/me':
				return Response.json({ id: accountId });
			case 'GET /_apis/accounts':
				assert.equal(url.searchParams.get('memberId'), accountId);
				return Response.json({ value: [{ accountName: organization }] });
			case `GET /${organization}/_apis/connectionData`:
				return Response.json({ authenticatedUser: { id: organizationUserId } });
			case `GET ${permissionPath}`:
				assert.equal(url.searchParams.get('tokens'), `repoV2/${project.id}/${repo.id}`);
				assert.equal(url.searchParams.get('alwaysAllowAdministrators'), 'false');
				return Response.json({ count: 1, value: [true] });
			case `GET ${namedRepoPath}`:
			case `GET ${repoPath}`:
				return Response.json(repo);
			case `GET ${repoPath}/pullrequests/42`:
				return Response.json(fixture.current);
			case `GET /${organization}/${project.id}/_apis/git/policy/configurations`:
				assert.equal(url.searchParams.get('refName'), targetRef);
				assert.equal(url.searchParams.get('repositoryId'), repo.id);
				assert.equal(url.searchParams.get('policyType'), 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab');
				return Response.json({ value: [] });
			case `GET /${organization}/${project.id}/_apis/policy/evaluations`:
				return Response.json({ value: [] });
			case `GET ${repoPath}/refs`:
				return Response.json({
					value:
						url.searchParams.get('filter') === sourceRef.slice(5)
							? [{ name: sourceRef, objectId: sourceSha }]
							: [{ name: targetRef, objectId: fixture.targetTip }],
				});
			case `GET ${repoPath}/pullrequests/43`:
				return Response.json({ ...fixture.current, pullRequestId: 43 });
			case `POST ${repoPath}/pullrequests`:
				fixture.current = { ...fixture.current, ...call.body };
				return Response.json({ ...pr, ...call.body, pullRequestId: 43 }, { status: 201 });
			case `PATCH ${repoPath}/pullrequests/42`:
				fixture.current = { ...fixture.current, ...call.body };
				return Response.json(fixture.current);
			default:
				assert.fail(`Unexpected request ${call.method} ${url.toString()}`);
		}
	};
	return fixture;
}

suite('IntegrationManager Azure DevOps Services pull request writes', () => {
	test('uses the selected account, resolves repo names and writes by canonical repository ID', async () => {
		const fixture = await setup();
		try {
			const capability = await fixture.manager.getAzurePullRequestCreateCapability({
				...scope,
				organization: 'exampleorg',
			});
			assert.deepEqual(capability, {
				ok: true,
				accountId: accountId,
				repository: canonical,
				supportsDraft: true,
			});

			const result = await fixture.manager.writeAzurePullRequest(create);
			assert.ok(result.ok);
			assert.equal(result.status, 'created');
			assert.equal(result.pullRequest.number, 43);
			assert.equal(result.pullRequest.title, create.title);
			assert.equal(
				result.pullRequest.url,
				`https://dev.azure.com/${organization}/Example%20Project/_git/Example%20Repo/pullrequest/43`,
			);
			const [request] = fixture.mutations();
			assert.equal(fixture.mutations().length, 1);
			assert.equal(request.url.pathname, `${repoPath}/pullrequests`);
			assert.deepEqual(request.body, {
				sourceRefName: sourceRef,
				targetRefName: targetRef,
				title: 'New',
			});
		} finally {
			fixture.dispose();
		}
	});

	test('creates a draft and verifies the canonical PR state and votes', async () => {
		const fixture = await setup();
		try {
			const result = await fixture.manager.writeAzurePullRequest({ ...create, draft: true });
			assert.ok(result.ok);
			assert.equal(result.pullRequest.isDraft, true);
			assert.deepEqual(result.pullRequest.reviewerVotes, []);
			assert.equal(fixture.mutations().length, 1);
			assert.equal(fixture.mutations()[0].body.isDraft, true);
		} finally {
			fixture.dispose();
		}
	});

	test('rechecks approved votes, converts to draft, and publishes', async () => {
		const fixture = await setup();
		try {
			fixture.current.reviewers = [{ id: accountId, vote: 10 }];
			const target = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(target.ok);
			assert.deepEqual(target.capabilities.draftTransition, { action: 'convert-to-draft', voteEffect: 'clear' });
			const expectedReviewerVotes = [{ reviewerId: accountId, vote: 10 }];
			assert.deepEqual(target.pullRequest.reviewerVotes, expectedReviewerVotes);
			const convert = {
				...address,
				number: 42,
				action: 'convert-to-draft',
				expectedVoteEffect: 'clear',
				expectedReviewerVotes: expectedReviewerVotes,
			} as const;

			fixture.current.reviewers[0].vote = -10;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'conflict' });
			assert.equal(fixture.mutations().length, 0);
			fixture.current.reviewers[0].vote = 10;
			fixture.respond = ({ method, body }) => {
				if (method === 'PATCH' && body.isDraft === true) {
					fixture.current.reviewers[0].vote = 0;
				}
				return undefined;
			};
			const draft = await fixture.manager.writeAzurePullRequest(convert);
			assert.ok(draft.ok);
			assert.equal(draft.pullRequest.isDraft, true);
			assert.deepEqual(draft.pullRequest.reviewerVotes, []);
			const publishTarget = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(publishTarget.ok);
			assert.deepEqual(publishTarget.capabilities.draftTransition, { action: 'publish', voteEffect: 'preserve' });
			const published = await fixture.manager.writeAzurePullRequest({
				...address,
				action: 'publish',
				number: 42,
				expectedVoteEffect: 'preserve',
				expectedReviewerVotes: [],
			});
			assert.ok(published.ok);
			assert.equal(published.pullRequest.isDraft, false);
			assert.deepEqual(published.pullRequest.reviewerVotes, []);
			assert.deepEqual(
				fixture.mutations().map(row => row.body),
				[{ isDraft: true }, { isDraft: false }],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses unverified, denied and stale transitions and never repeats an uncertain PATCH', async () => {
		const fixture = await setup();
		const convert = {
			...address,
			number: 42,
			action: 'convert-to-draft',
			expectedVoteEffect: 'clear',
			expectedReviewerVotes: [],
		} as const;
		try {
			fixture.current.createdBy = { id: accountId };
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'forbidden' });
			fixture.current.createdBy = { id: organizationUserId };
			fixture.current.isDraft = true;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'conflict' });
			fixture.current.isDraft = false;
			fixture.respond = ({ method, url }) =>
				method === 'GET' && url.pathname.endsWith('/pullrequests/42')
					? Response.json({ ...fixture.current, reviewers: null })
					: undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), {
				ok: false,
				reason: 'unsupported',
			});
			assert.equal(fixture.mutations().length, 0);

			fixture.respond = ({ method }) => (method === 'PATCH' ? Response.json({}, { status: 403 }) : undefined);
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'forbidden' });
			fixture.respond = undefined;
			fixture.current.reviewers = [{ id: accountId, vote: 10 }];
			assert.deepEqual(
				await fixture.manager.writeAzurePullRequest({
					...convert,
					expectedReviewerVotes: [{ reviewerId: accountId, vote: 10 }],
				}),
				{ ok: false, reason: 'outcome-unknown' },
			);
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('keeps the approved vote snapshot when the caller edits its array during preflight', async () => {
		const fixture = await setup();
		try {
			const votes = [{ reviewerId: accountId, vote: 10 }];
			fixture.current.reviewers = [{ id: accountId, vote: -10 }];
			fixture.respond = ({ url }) => {
				if (url.pathname === '/_apis/profile/profiles/me') {
					votes[0].vote = -10;
				}
				return undefined;
			};
			const result = await fixture.manager.writeAzurePullRequest({
				...address,
				action: 'convert-to-draft',
				number: 42,
				expectedVoteEffect: 'clear',
				expectedReviewerVotes: votes,
			});
			assert.deepEqual(result, { ok: false, reason: 'conflict' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('requires the approved effect and a canonical readback of draft creation', async () => {
		const fixture = await setup();
		try {
			const invalid = await fixture.manager.writeAzurePullRequest({
				...address,
				action: 'convert-to-draft',
				number: 42,
				expectedVoteEffect: 'preserve',
				expectedReviewerVotes: [],
			});
			assert.deepEqual(invalid, { ok: false, reason: 'invalid-input' });
			assert.equal(fixture.calls.length, 0);
			fixture.respond = ({ method, url }) => {
				if (method === 'GET' && url.pathname.endsWith('/pullrequests/43')) {
					return Response.json({ ...fixture.current, pullRequestId: 99 });
				}
				return undefined;
			};
			const result = await fixture.manager.writeAzurePullRequest({ ...create, draft: true });
			assert.deepEqual(result, { ok: false, reason: 'outcome-unknown' });
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('withholds draft capabilities and rechecks the effective permission before every draft write', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ url }) =>
				url.pathname === permissionPath ? Response.json({ value: [false] }) : undefined;
			const capability = await fixture.manager.getAzurePullRequestCreateCapability(scope);
			assert.ok(capability.ok);
			assert.equal(capability.supportsDraft, undefined);
			const target = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(target.ok);
			assert.equal(target.capabilities.draftTransition, undefined);
			assert.deepEqual(await fixture.manager.writeAzurePullRequest({ ...create, draft: true }), {
				ok: false,
				reason: 'forbidden',
			});
			const convert = {
				...address,
				action: 'convert-to-draft',
				number: 42,
				expectedVoteEffect: 'clear',
				expectedReviewerVotes: [],
			} as const;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'forbidden' });
			fixture.respond = ({ url }) =>
				url.pathname === permissionPath ? Response.json({ value: ['true'] }) : undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('compares the creator with the current organization user while pinning the global profile', async () => {
		const fixture = await setup();
		try {
			const scopeWithNumber = { ...scope, number: 42, expectedAccountId: accountId };
			const target = await fixture.manager.resolveAzurePullRequestWriteTarget(scopeWithNumber);
			assert.ok(target.ok);
			assert.equal(target.accountId, accountId);
			assert.equal(target.capabilities.draftTransition?.action, 'convert-to-draft');

			const convert = {
				...address,
				number: 42,
				action: 'convert-to-draft',
				expectedVoteEffect: 'clear',
				expectedReviewerVotes: [],
			} as const;
			fixture.respond = ({ url }) =>
				url.pathname.endsWith('/connectionData')
					? Response.json({ authenticatedUser: { id: accountId } })
					: undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'forbidden' });
			fixture.respond = ({ url }) => (url.pathname.endsWith('/connectionData') ? Response.json({}) : undefined);
			const unresolved = await fixture.manager.resolveAzurePullRequestWriteTarget(scopeWithNumber);
			assert.ok(unresolved.ok);
			assert.equal(unresolved.capabilities.draftTransition, undefined);
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(convert), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('invalidates cached PR reads after confirmed and uncertain writes', async () => {
		const fixture = await setup();
		try {
			const before = fixture.cacheInvalidations();
			const result = await fixture.manager.writeAzurePullRequest(create);
			assert.ok(result.ok);
			assert.equal(fixture.cacheInvalidations(), before + 1);

			fixture.respond = ({ method }) => {
				if (method === 'POST') throw new Error('connection reset');

				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(create), {
				ok: false,
				reason: 'outcome-unknown',
			});
			assert.equal(fixture.cacheInvalidations(), before + 2);

			const rejected = await fixture.manager.writeAzurePullRequest({ ...create, expectedAccountId: 'wrong' });
			assert.deepEqual(rejected, { ok: false, reason: 'no-connection' });
			assert.equal(fixture.cacheInvalidations(), before + 2);
		} finally {
			fixture.dispose();
		}
	});

	test('edits, abandons and reactivates the verified pull request without updating reviewer or policy data', async () => {
		const fixture = await setup();
		try {
			const existing = { ...address, number: 42 };
			const edit = await fixture.manager.writeAzurePullRequest({
				...existing,
				action: 'edit',
				title: 'Edited',
				description: '',
			});
			assert.ok(edit.ok && edit.status === 'updated');
			assert.equal(edit.pullRequest.description, '');
			const abandon = await fixture.manager.writeAzurePullRequest({ ...existing, action: 'abandon' });
			assert.ok(abandon.ok && abandon.status === 'abandoned');
			const abandoned = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(abandoned.ok && abandoned.capabilities.reactivate && !abandoned.capabilities.abandon);
			assert.equal(abandoned.capabilities.complete.kind, 'unavailable');
			const reactivate = await fixture.manager.writeAzurePullRequest({ ...existing, action: 'reactivate' });
			assert.ok(reactivate.ok && reactivate.status === 'reactivated');
			assert.deepEqual(
				fixture.mutations().map(call => call.body),
				[{ title: 'Edited', description: '' }, { status: 'abandoned' }, { status: 'active' }],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('intersects applicable blocking merge policies across pages before allowing completion', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ url }) => {
				if (!url.pathname.endsWith('/policy/configurations')) return undefined;

				if (!url.searchParams.has('continuationToken')) {
					return Response.json(
						{
							value: [
								{
									isEnabled: true,
									isBlocking: true,
									settings: { allowSquash: true, allowRebase: true },
								},
							],
						},
						{ headers: { 'x-ms-continuationtoken': 'next' } },
					);
				}

				assert.equal(url.searchParams.get('continuationToken'), 'next');
				return Response.json({
					value: [
						{ isEnabled: true, isBlocking: true, settings: { useSquashMerge: true } },
						{ isEnabled: true, isBlocking: false, settings: { allowRebaseMerge: true } },
					],
				});
			};
			const resolved = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.equal(resolved.accountId, accountId);
			assert.deepEqual(resolved.pullRequest.repository, canonical);
			assert.deepEqual(resolved.capabilities.complete, { kind: 'available', strategies: ['squash'] });
			assert.deepEqual(await fixture.manager.writeAzurePullRequest({ ...complete, strategy: 'rebase' }), {
				ok: false,
				reason: 'policy-blocked',
			});
			assert.equal(fixture.mutations().length, 0);

			const result = await fixture.manager.writeAzurePullRequest(complete);
			assert.ok(result.ok && result.status === 'completed');
			assert.deepEqual(fixture.mutations()[0].body, {
				status: 'completed',
				completionOptions: { mergeStrategy: 'squash', bypassPolicy: false },
				lastMergeSourceCommit: { commitId: sourceSha },
			});
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('approves and completes against a live target tip ahead of the Azure preview', async () => {
		const fixture = await setup();
		try {
			fixture.targetTip = 'c'.repeat(40);
			const resolved = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok);
			assert.equal(resolved.capabilities.complete.kind, 'available');
			assert.equal(resolved.pullRequest.targetSha, fixture.targetTip);

			const result = await fixture.manager.writeAzurePullRequest({
				...complete,
				expectedTargetSha: fixture.targetTip,
			});
			assert.ok(result.ok && result.status === 'completed');
			assert.deepEqual(
				fixture.mutations().map(call => call.body),
				[
					{
						status: 'completed',
						completionOptions: { mergeStrategy: 'squash', bypassPolicy: false },
						lastMergeSourceCommit: { commitId: sourceSha },
					},
				],
			);
		} finally {
			fixture.dispose();
		}
	});

	test('checks the live approved target even when it moves during the final PR read', async () => {
		const fixture = await setup();
		try {
			let prReads = 0;
			fixture.respond = ({ method, url }) => {
				if (method === 'GET' && url.pathname.endsWith('/pullrequests/42') && ++prReads === 2) {
					fixture.targetTip = 'c'.repeat(40);
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
				ok: false,
				reason: 'target-changed',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('blocks current preview conflicts while deferring stale previews to Azure', async () => {
		const fixture = await setup();
		try {
			fixture.current = { ...pr, mergeStatus: 'conflicts' };
			const current = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(current.ok);
			assert.deepEqual(current.capabilities.complete, { kind: 'unavailable', reason: 'conflict' });
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: 'conflict' });
			assert.equal(fixture.mutations().length, 0);

			fixture.targetTip = 'c'.repeat(40);
			const stale = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(stale.ok);
			assert.equal(stale.capabilities.complete.kind, 'available');
			assert.equal(stale.pullRequest.targetSha, fixture.targetTip);

			const approved = { ...complete, expectedTargetSha: fixture.targetTip };
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(approved), { ok: false, reason: 'conflict' });
			assert.equal(fixture.mutations().length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('only allows completion after a reactivated pull request has a successful merge evaluation', async () => {
		const fixture = await setup();
		try {
			fixture.current = { ...pr, status: 'abandoned' };
			fixture.respond = ({ method, body }) => {
				if (method !== 'PATCH' || body.status !== 'active') return undefined;

				fixture.current = { ...pr, mergeStatus: 'queued' };
				return Response.json(fixture.current);
			};
			const target = { ...scope, number: pr.pullRequestId };
			const reactivated = await fixture.manager.writeAzurePullRequest({
				...address,
				action: 'reactivate',
				number: pr.pullRequestId,
			});
			assert.ok(reactivated.ok && reactivated.status === 'reactivated');
			const queued = await fixture.manager.resolveAzurePullRequestWriteTarget(target);
			assert.ok(queued.ok);
			assert.deepEqual(queued.capabilities.complete, { kind: 'unavailable', reason: 'unknown' });
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 1);

			fixture.current.mergeStatus = 'succeeded';
			const ready = await fixture.manager.resolveAzurePullRequestWriteTarget(target);
			assert.ok(ready.ok && ready.capabilities.complete.kind === 'available');
			const completed = await fixture.manager.writeAzurePullRequest(complete);
			assert.ok(completed.ok && completed.status === 'completed');
			assert.equal(fixture.mutations().length, 2);
		} finally {
			fixture.dispose();
		}
	});

	test('blocks completion if merge evaluation becomes queued on the final pull request read', async () => {
		const fixture = await setup();
		try {
			let prReads = 0;
			fixture.respond = ({ method, url }) => {
				if (method === 'GET' && url.pathname.endsWith('/pullrequests/42') && ++prReads === 2) {
					fixture.current.mergeStatus = 'queued';
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: 'unknown' });
			assert.equal(prReads, 2);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects retargeted PRs and live stale branch tips without dispatching completion', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(
				await fixture.manager.writeAzurePullRequest({ ...complete, expectedTargetRef: 'refs/heads/other' }),
				{ ok: false, reason: 'target-changed' },
			);
			for (const [ref, reason] of [
				[sourceRef, 'source-changed'],
				[targetRef, 'target-changed'],
			]) {
				fixture.respond = ({ url }) =>
					url.searchParams.get('filter') === ref.slice(5)
						? Response.json({ value: [{ name: ref, objectId: 'c'.repeat(40) }] })
						: undefined;
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: reason });
			}
			fixture.respond = ({ url }) =>
				url.searchParams.get('filter') === sourceRef.slice(5)
					? Response.json({ value: [{ name: `${sourceRef}-different`, objectId: sourceSha }] })
					: undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
				ok: false,
				reason: 'source-changed',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('stops completion when the PR is retargeted during policy reads', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ url }) => {
				if (url.pathname.endsWith('/policy/configurations')) {
					fixture.current = { ...pr, targetRefName: 'refs/heads/other' };
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
				ok: false,
				reason: 'target-changed',
			});
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('stops completion when the final PR read fails', async () => {
		const fixture = await setup();
		try {
			let preflightStarted = false;
			fixture.respond = ({ method, url }) => {
				if (url.pathname.endsWith('/policy/configurations')) {
					preflightStarted = true;
				}
				if (preflightStarted && method === 'GET' && url.pathname.endsWith('/pullrequests/42')) {
					return Response.json({}, { status: 503 });
				}
				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: 'unknown' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('rejects missing sessions, different accounts, invalid coordinates and mismatched provider targets', async () => {
		const fixture = await setup();
		try {
			assert.deepEqual(await fixture.manager.writeAzurePullRequest({ ...create, connectionId: 'missing' }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.equal(fixture.calls.length, 0);
			assert.deepEqual(
				await fixture.manager.writeAzurePullRequest({ ...create, expectedAccountId: 'different' }),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(fixture.calls.length, 1);
			assert.deepEqual(await fixture.manager.writeAzurePullRequest({ ...create, organization: 'OtherOrg' }), {
				ok: false,
				reason: 'not-found',
			});
			assert.deepEqual(await fixture.manager.writeAzurePullRequest({ ...create, projectId: '..' }), {
				ok: false,
				reason: 'invalid-input',
			});
			fixture.respond = ({ url }) =>
				url.pathname === repoPath
					? Response.json({ ...repo, project: { ...project, id: repo.id } })
					: undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(create), { ok: false, reason: 'not-found' });
			fixture.respond = ({ url }) =>
				url.pathname === repoPath ? Response.json({ ...repo, id: project.id }) : undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(create), { ok: false, reason: 'not-found' });
			fixture.respond = ({ url }) =>
				url.pathname.endsWith('/pullrequests/42') ? Response.json({ ...pr, pullRequestId: 43 }) : undefined;
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), { ok: false, reason: 'not-found' });
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('refuses PAT and connection rotation before dispatch', async () => {
		const pat = await setup('pat');
		const oauth = await setup();
		try {
			assert.deepEqual(await pat.manager.writeAzurePullRequest(create), { ok: false, reason: 'unsupported' });
			assert.equal(pat.calls.length, 0);

			oauth.respond = async ({ url }) => {
				if (url.pathname !== repoPath) return undefined;

				await oauth.rotate();
				return Response.json(repo);
			};
			assert.deepEqual(await oauth.manager.writeAzurePullRequest(create), { ok: false, reason: 'no-connection' });
			assert.equal(oauth.mutations().length, 0);
		} finally {
			pat.dispose();
			oauth.dispose();
		}
	});

	for (const action of [
		create,
		{ ...address, action: 'edit', number: 42, title: 'Edited' },
		complete,
	] satisfies AzurePullRequestWriteOptions[]) {
		test(`preserves Azure validation detail for ${action.action} without retrying`, async () => {
			const fixture = await setup();
			try {
				const message = 'TF401398: The source branch does not exist.';
				fixture.respond = ({ method }) =>
					method !== 'GET' ? Response.json({ message: message }, { status: 400 }) : undefined;
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(action), {
					ok: false,
					reason: 'invalid-input',
					messages: [message],
				});
				assert.equal(fixture.mutations().length, 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	for (const state of ['active', 'completed']) {
		test(`preserves required-reviewer detail in an HTTP 200 ${state} completion refusal and subsequent read`, async () => {
			const fixture = await setup();
			try {
				const message =
					'The pull request needs to be approved by all required reviewers before it can be completed.';
				const expected = {
					ok: false,
					reason: 'policy-blocked',
					policy: 'required-reviewers',
					messages: [message],
				};
				fixture.respond = ({ method }) =>
					method === 'PATCH'
						? Response.json({
								...pr,
								status: state,
								mergeStatus: 'rejectedByPolicy',
								mergeFailureMessage: message,
							})
						: undefined;
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), expected);
				fixture.respond = ({ url }) =>
					url.pathname.endsWith('/pullrequests/42')
						? Response.json({
								...pr,
								status: 'completed',
								mergeStatus: 'rejectedByPolicy',
								mergeFailureMessage: message,
							})
						: undefined;
				assert.deepEqual(
					await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 }),
					expected,
				);
				assert.equal(fixture.mutations().length, 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	for (const responseStatus of [200, 400, 403]) {
		for (const status of ['rejected', 'queued', 'running', 'approved', 'notApplicable', 'broken']) {
			test(`identifies required reviewers from policy evaluations (${responseStatus}, ${status})`, async () => {
				const fixture = await setup();
				try {
					const message =
						"This pull request requires an explicit override to bypass policies that aren't currently passing.";
					fixture.respond = ({ method, url }) => {
						if (method === 'PATCH') {
							return Response.json(
								responseStatus === 200
									? { ...pr, mergeStatus: 'rejectedByPolicy', mergeFailureMessage: message }
									: { message: message },
								{ status: responseStatus },
							);
						}
						if (url.pathname.endsWith('/policy/evaluations')) {
							assert.equal(url.searchParams.get('api-version'), '7.1-preview.1');
							assert.equal(
								url.searchParams.get('artifactId'),
								`vstfs:///CodeReview/CodeReviewId/${project.id}/42`,
							);
							return Response.json({
								value: [
									{
										status: status,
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
					assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
						ok: false,
						reason: 'policy-blocked',
						messages: [message],
						...(['rejected', 'queued', 'running'].includes(status) && { policy: 'required-reviewers' }),
					});
					assert.equal(fixture.mutations().length, 1);
				} finally {
					fixture.dispose();
				}
			});
		}
	}

	for (const configuration of [
		{ isEnabled: false, isBlocking: true, type: { id: 'fd2167ab-b0be-447a-8ec8-39368250530e' } },
		{ isEnabled: true, isBlocking: false, type: { id: 'fd2167ab-b0be-447a-8ec8-39368250530e' } },
		{ isEnabled: true, isBlocking: true, isDeleted: true, type: { id: 'fd2167ab-b0be-447a-8ec8-39368250530e' } },
		{ isEnabled: true, isBlocking: true, type: { id: 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd' } },
	]) {
		test(`does not label other or inactive policies as required reviewers (${JSON.stringify(configuration)})`, async () => {
			const fixture = await setup();
			try {
				fixture.respond = ({ method, url }) => {
					if (method === 'PATCH') {
						return Response.json(
							{ typeKey: 'GitPullRequestUpdateRejectedByPolicyException' },
							{ status: 403 },
						);
					}
					if (url.pathname.endsWith('/policy/evaluations')) {
						return Response.json({ value: [{ status: 'rejected', configuration: configuration }] });
					}

					return undefined;
				};
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
					ok: false,
					reason: 'policy-blocked',
				});
			} finally {
				fixture.dispose();
			}
		});
	}

	for (const failureStatus of [401, 403, 404, 500]) {
		test(`preserves the write refusal when policy evaluations fail (${failureStatus})`, async () => {
			const fixture = await setup();
			try {
				fixture.respond = ({ method, url }) => {
					if (method === 'PATCH') {
						return Response.json(
							{ typeKey: 'GitPullRequestUpdateRejectedByPolicyException' },
							{ status: 403 },
						);
					}
					if (url.pathname.endsWith('/policy/evaluations')) {
						return Response.json({}, { status: failureStatus });
					}

					return undefined;
				};
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
					ok: false,
					reason: 'policy-blocked',
				});
				assert.equal(fixture.mutations().length, 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	test('reads subsequent pages of policy evaluations for a rejected merge snapshot', async () => {
		const fixture = await setup();
		try {
			fixture.current = { ...pr, status: 'completed', mergeStatus: 'rejectedByPolicy' };
			fixture.respond = ({ url }) => {
				if (!url.pathname.endsWith('/policy/evaluations')) return undefined;

				return url.searchParams.has('continuationToken')
					? Response.json({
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
						})
					: Response.json({ value: [] }, { headers: { 'x-ms-continuationtoken': 'next' } });
			};
			assert.deepEqual(await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 }), {
				ok: false,
				reason: 'policy-blocked',
				policy: 'required-reviewers',
			});
			assert.equal(fixture.calls.filter(call => call.url.pathname.endsWith('/policy/evaluations')).length, 2);
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('redacts the selected credential and live account from validation errors', async () => {
		const fixture = await setup();
		try {
			fixture.respond = ({ method }) =>
				method === 'POST'
					? Response.json(
							{ message: `TF401398: Invalid branch. selected-token ${accountId}` },
							{ status: 400 },
						)
					: undefined;
			const result = await fixture.manager.writeAzurePullRequest(create);
			assert.deepEqual(result, {
				ok: false,
				reason: 'invalid-input',
				messages: ['TF401398: Invalid branch. [redacted] [redacted]'],
			});
		} finally {
			fixture.dispose();
		}
	});

	for (const preflight of [true, false]) {
		test(`reports an explicit missing code scope (preflight: ${preflight})`, async () => {
			const fixture = await setup();
			try {
				fixture.respond = ({ method }) =>
					(preflight ? method === 'GET' : method === 'POST')
						? Response.json(
								{},
								{ status: 403, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' } },
							)
						: undefined;
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(create), {
					ok: false,
					reason: 'insufficient-scope',
				});
				assert.equal(fixture.mutations().length, preflight ? 0 : 1);
			} finally {
				fixture.dispose();
			}
		});
	}

	for (const contentType of ['application/json', 'application/problem+json']) {
		for (const preflight of [true, false]) {
			test(`keeps an explicit scope refusal with an undecodable ${contentType} body (preflight: ${preflight})`, async () => {
				const fixture = await setup();
				try {
					fixture.respond = ({ method }) =>
						(preflight ? method === 'GET' : method === 'POST')
							? new Response('sensitive malformed body', {
									status: 403,
									headers: {
										'content-type': contentType,
										'www-authenticate':
											'Bearer error="insufficient_scope", private="selected-token"',
									},
								})
							: undefined;
					assert.deepEqual(await fixture.manager.writeAzurePullRequest(create), {
						ok: false,
						reason: 'insufficient-scope',
					});
					assert.equal(fixture.mutations().length, preflight ? 0 : 1);
				} finally {
					fixture.dispose();
				}
			});
		}
	}

	test('distinguishes provider rejection, pending completion, and ambiguous writes without retrying', async () => {
		const fixture = await setup();
		try {
			const cases: [number, object, string, { messages: string[]; policy: 'required-reviewers' }?][] = [
				[400, {}, 'invalid-input'],
				[401, {}, 'forbidden'],
				[403, {}, 'forbidden'],
				[400, { typeKey: 'GitPullRequestExistsException' }, 'conflict'],
				[412, {}, 'conflict'],
				[429, {}, 'rate-limit'],
				[503, {}, 'outcome-unknown'],
				[200, {}, 'outcome-unknown'],
				[200, pr, 'outcome-unknown'],
				[200, { ...pr, mergeStatus: 'rejectedByPolicy' }, 'policy-blocked'],
				[200, { ...pr, status: 'completed', mergeStatus: 'rejectedByPolicy' }, 'policy-blocked'],
				[200, { ...pr, status: 'completed', mergeStatus: 'notSet' }, 'outcome-unknown'],
				[200, { ...pr, status: 'abandoned', mergeStatus: 'queued' }, 'outcome-unknown'],
				[
					400,
					{
						message:
							'The pull request needs to be approved by all required reviewers before it can be completed.',
					},
					'policy-blocked',
					{
						messages: [
							'The pull request needs to be approved by all required reviewers before it can be completed.',
						],
						policy: 'required-reviewers',
					},
				],
				[409, { message: 'The source branch has changed' }, 'source-changed'],
			];
			for (const [status, body, reason, details] of cases) {
				fixture.respond = ({ method }) =>
					method === 'PATCH' ? Response.json(body, { status: status }) : undefined;
				const before = fixture.mutations().length;
				assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
					ok: false,
					reason: reason,
					...details,
				});
				assert.equal(fixture.mutations().length, before + 1);
			}
			fixture.respond = ({ method }) => {
				if (method === 'PATCH') throw new Error('connection reset');

				return undefined;
			};
			assert.deepEqual(await fixture.manager.writeAzurePullRequest(complete), {
				ok: false,
				reason: 'outcome-unknown',
			});
			assert.equal(fixture.mutations().length, cases.length + 1);

			fixture.respond = ({ method }) => {
				if (method !== 'PATCH') return undefined;

				fixture.current = { ...pr, status: 'completed', mergeStatus: 'queued' };
				return Response.json(fixture.current);
			};
			const pending = await fixture.manager.writeAzurePullRequest(complete);
			assert.ok(pending.ok && pending.status === 'pending');
			assert.equal(pending.pullRequest.state, 'active');
			const queued = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(queued.ok);
			assert.equal(queued.pullRequest.state, 'active');
			assert.deepEqual(queued.capabilities, {
				edit: false,
				abandon: false,
				reactivate: false,
				complete: { kind: 'unavailable', reason: 'conflict' },
			});

			fixture.current = { ...fixture.current, mergeStatus: 'succeeded' };
			const resolved = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(resolved.ok && resolved.pullRequest.state === 'completed');
			assert.equal(fixture.mutations().length, cases.length + 2);
		} finally {
			fixture.dispose();
		}
	});

	test('does not confirm completion when the merge status failed or has not settled', async () => {
		const fixture = await setup();
		try {
			const cases = [
				['rejectedByPolicy', 'policy-blocked'],
				['conflicts', 'conflict'],
				['failure', 'unknown'],
				['notSet', 'unknown'],
			];
			for (const [mergeStatus, reason] of cases) {
				fixture.current = { ...pr, status: 'completed', mergeStatus: mergeStatus };
				assert.deepEqual(await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 }), {
					ok: false,
					reason: reason,
				});
			}

			fixture.current = { ...pr, mergeStatus: 'rejectedByPolicy' };
			const active = await fixture.manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 });
			assert.ok(active.ok && active.pullRequest.state === 'active');
			assert.equal(active.capabilities.complete.kind, 'available');
			assert.equal(fixture.mutations().length, 0);
		} finally {
			fixture.dispose();
		}
	});

	test('publishes completed on an edit receipt only when the merge succeeded', async () => {
		const fixture = await setup();
		try {
			const edit = { ...address, number: 42, action: 'edit', title: 'Edited' } as const;
			for (const mergeStatus of ['notSet', 'rejectedByPolicy', 'succeeded']) {
				fixture.respond = ({ method }) =>
					method === 'PATCH'
						? Response.json({ ...pr, title: edit.title, status: 'completed', mergeStatus: mergeStatus })
						: undefined;
				const result = await fixture.manager.writeAzurePullRequest(edit);
				if (mergeStatus === 'succeeded') {
					assert.ok(result.ok && result.status === 'updated' && result.pullRequest.state === 'completed');
				} else {
					assert.deepEqual(result, { ok: false, reason: 'outcome-unknown' });
				}
			}
			assert.equal(fixture.mutations().length, 3);
		} finally {
			fixture.dispose();
		}
	});
});
