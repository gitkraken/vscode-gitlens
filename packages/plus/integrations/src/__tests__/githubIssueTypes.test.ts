import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { GitHubIssueType, GitHubIssueTypeWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	owner: 'org',
	repo: 'repo',
};
const issue = { ...scope, expectedNodeId: 'I_42', number: 42 };
const first = { nodeId: 'IT_1', name: 'Bug' };
const last = { nodeId: 'IT_2', name: 'Task' };
function node(m: GitHubIssueType) {
	return { id: m.nodeId, name: m.name, isEnabled: true };
}

async function fixture() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = async (id: string, token: string) =>
		configured.storeSession(scope.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	await store('primary', 'primary-token');
	await store(scope.connectionId, 'selected-token');
	const repository = { id: 'R_12', isArchived: false, hasIssuesEnabled: true };
	const state = {
		login: 'Viewer',
		repository: repository,
		issue: {
			__typename: 'Issue',
			viewerCanType: true,
			id: issue.expectedNodeId,
			number: issue.number,
			url: 'https://github.com/Org/Repo/issues/42',
			title: 'Title',
			body: 'Body',
			state: 'OPEN',
			repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
		},
		current: last as GitHubIssueType | null,
		candidates: [node(first), node(last)],
		missing: false,
		owner: { id: 'O_org', __typename: 'Organization' },
		mutate: (id: string | null) => {
			state.current = id === null ? null : first;
			return Response.json({
				data: {
					updateIssue: { issue: { id: issue.expectedNodeId, issueType: id === null ? null : node(first) } },
				},
			});
		},
	};
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: { repositoryGraphQLId: string; issueTypeGraphQLId: string | null };
		};
		if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: { login: state.login } } });
		if (query.includes('query GetIssueTypesForRepo')) {
			assert.equal(variables.repositoryGraphQLId, repository.id);
			return Response.json({
				data: {
					node: {
						id: repository.id,
						owner: {
							...state.owner,
							issueTypes: { nodes: state.candidates, pageInfo: { hasNextPage: false, endCursor: null } },
						},
					},
				},
			});
		}
		if (query.includes('query IssueByNumber') || query.includes('query IssueWriteTarget')) {
			assert.equal(new Headers(init.headers).get('x-github-next-global-id'), '1');
			assert.match(query, /issueType \{ id name \}/);
			const target = state.missing
				? null
				: { ...state.issue, issueType: state.current === null ? null : node(state.current) };
			return Response.json({ data: { repository: { ...repository, issue: target }, node: target } });
		}

		assert.match(query, /mutation SetIssueType/);
		return state.mutate(variables.issueTypeGraphQLId);
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager(runtime);
	return {
		manager: manager,
		state: state,
		requests: requests,
		store: store,
		mutations: () => requests.filter(request => request.intent === 'mutation'),
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

function rejected(reason: string) {
	return { ok: false, reason: reason, mutationDispatched: false };
}

suite('IntegrationManager GitHub issue types', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueTypeWriteOptions;
	setup(async () => {
		ctx = await fixture();
		const resolved = await ctx.manager.resolveGitHubIssueType({
			...scope,
			number: 42,
			issueTypeNodeId: first.nodeId,
		});
		assert.ok(resolved.ok);
		assert.deepEqual(resolved.current, last);
		assert.deepEqual(resolved.selected, first);
		write = {
			...issue,
			expectedConnectionProof: resolved.connectionProof,
			expectedRepositoryNodeId: resolved.repositoryNodeId,
			expectedOrganizationNodeId: resolved.organizationNodeId,
			expectedCurrentNodeId: last.nodeId,
			issueType: resolved.selected,
		};
	});
	teardown(() => ctx.dispose());

	test('distinguishes disabled types from a personal repository and filters the catalog', async () => {
		const list = () => ctx.manager.listGitHubIssueTypes({ ...scope, number: 42 });
		ctx.state.candidates[0].isEnabled = false;
		const result = await list();
		assert.ok(result.ok);
		assert.deepEqual(result.types, [last]);
		assert.deepEqual(result.current, last);
		ctx.state.candidates[1].isEnabled = false;
		assert.deepEqual(await list(), rejected('catalog-disabled'));
		ctx.state.owner.__typename = 'User';
		assert.deepEqual(await list(), rejected('catalog-unavailable'));
	});

	test('sets and clears only issueTypeId once each and skips repeats', async () => {
		for (const issueType of [first, null]) {
			const input = {
				...write,
				issueType: issueType,
				expectedCurrentNodeId: issueType ? last.nodeId : first.nodeId,
			};
			for (let i = 0; i < 2; i++) {
				const result = await ctx.manager.writeGitHubIssueType(input);
				assert.ok(result.ok);
				assert.deepEqual(result.current, issueType);
				assert.equal(result.issue.body, 'Body');
			}
		}
		const mutations = ctx.mutations();
		assert.equal(mutations.length, 2);
		for (const [index, request] of mutations.entries()) {
			assert.equal(request.init?.redirect, 'error');
			assert.ok(typeof request.init.body === 'string');
			assert.deepEqual(JSON.parse(request.init.body).variables, {
				issueGraphQLId: issue.expectedNodeId,
				issueTypeGraphQLId: index === 0 ? first.nodeId : null,
			});
			assert.match(
				graphqlOperation(request),
				/updateIssue\(input: \{ id: \$issueGraphQLId, issueType: \{ issueTypeId: \$issueTypeGraphQLId \} \}\)/,
			);
		}
		assert.ok(ctx.requests.some(request => graphqlOperation(request).includes('viewerCanType')));
		for (const request of ctx.requests) {
			assert.ok(new Headers(request.init?.headers).get('authorization')?.endsWith(' selected-token'));
		}
	});

	test('rejects wrong scope, stale approvals, missing issues and foreign or deleted types before dispatch', async () => {
		const check = async (reason: string, changes: Partial<GitHubIssueTypeWriteOptions> = {}) => {
			assert.deepEqual(await ctx.manager.writeGitHubIssueType({ ...write, ...changes }), rejected(reason));
		};
		await check('invalid-input', { issueType: undefined });
		await check('unsupported', { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise });
		await check('no-connection', { expectedLogin: 'other' });
		await check('no-connection', { connectionId: 'primary' });
		await check('not-found', { expectedRepositoryNodeId: 'R_other' });
		await check('not-found', { expectedNodeId: 'I_other' });
		await check('not-found', { expectedNodeId: 'MDU6SXNzdWU0Mg==' });
		await check('not-found', { expectedCurrentNodeId: null });
		await check('not-found', { issueType: { ...first, name: 'Renamed' } });
		ctx.state.issue.viewerCanType = false;
		await check('forbidden');
		await check('forbidden', { issueType: null });
		ctx.state.issue.viewerCanType = true;
		ctx.state.missing = true;
		await check('not-found');
		ctx.state.missing = false;
		ctx.state.owner.id = 'O_other';
		await check('not-found');
		ctx.state.owner.id = 'O_org';
		await check('type-unavailable', { issueType: { nodeId: 'LA_label', name: 'Bug' } });
		ctx.state.candidates[0].isEnabled = false;
		await check('type-unavailable');
		assert.equal(ctx.mutations().length, 0);
	});

	test('rejects a rotated credential before dispatch', async () => {
		await ctx.store(scope.connectionId, 'renewed');
		assert.deepEqual(await ctx.manager.writeGitHubIssueType(write), rejected('no-connection'));
		assert.equal(ctx.mutations().length, 0);
	});

	(
		[
			[403, 'forbidden'],
			[429, 'rate-limit'],
			[502, 'unknown'],
		] as const
	).forEach(([status, reason]) => {
		test(`does not replay an HTTP ${status} mutation failure`, async () => {
			ctx.state.mutate = () => Response.json({}, { status: status });
			assert.deepEqual(await ctx.manager.writeGitHubIssueType(write), { ok: false, reason: reason });
			assert.equal(ctx.mutations().length, 1);
		});
	});

	test('does not trust an acknowledgement without readback', async () => {
		ctx.state.mutate = () =>
			Response.json({ data: { updateIssue: { issue: { id: issue.expectedNodeId, issueType: node(first) } } } });
		assert.deepEqual(await ctx.manager.writeGitHubIssueType(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});

	test('treats a nested mutation error as uncertain even when the issue ID matches', async () => {
		ctx.state.mutate = () =>
			Response.json({
				data: { updateIssue: { issue: { id: issue.expectedNodeId, issueType: null } } },
				errors: [
					{
						type: 'FORBIDDEN',
						message: 'Cannot read issue type',
						path: ['updateIssue', 'issue', 'issueType'],
					},
				],
			});
		assert.deepEqual(await ctx.manager.writeGitHubIssueType(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});

	test('does not replay a lost response', async () => {
		ctx.state.mutate = () => {
			throw new Error('timeout');
		};
		assert.deepEqual(await ctx.manager.writeGitHubIssueType(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});
});
