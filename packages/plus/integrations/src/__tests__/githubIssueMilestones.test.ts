import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { GitHubIssueMilestone, GitHubIssueMilestoneWriteOptions } from '../index.js';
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
const first = { nodeId: 'MI_1', number: 1, title: 'First' };
const last = { nodeId: 'MI_2', number: 2, title: 'Last' };
function node(m: GitHubIssueMilestone) {
	return { id: m.nodeId, title: m.title, number: m.number, repository: { id: 'R_12' } };
}

async function fixture(origin?: string) {
	const providerId = origin == null ? scope.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = async (id: string, token: string) =>
		configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: origin == null ? 'github.com' : new URL(origin).host,
			baseUrl: origin,
		});
	await store('primary', 'primary-token');
	await store(scope.connectionId, 'selected-token');
	const repository = { id: 'R_12', isArchived: false, hasIssuesEnabled: true };
	const state = {
		login: 'Viewer',
		repository: repository,
		issue: {
			__typename: 'Issue',
			triageRepository: { viewerPermission: 'WRITE' as string | undefined },
			viewerCanSetMilestone: true,
			id: issue.expectedNodeId,
			number: issue.number,
			url: `${origin ?? 'https://github.com'}/Org/Repo/issues/42`,
			title: 'Title',
			body: 'Body',
			state: 'OPEN',
			repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
		},
		current: last as GitHubIssueMilestone | null,
		candidates: [node(first), node(last)],
		missing: false,
		page: undefined as Response | undefined,
		mutate: (id: string | null) => {
			state.current = id === null ? null : first;
			return Response.json({ data: { updateIssue: { issue: { id: issue.expectedNodeId } } } });
		},
	};
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: { ids: string[]; cursor?: string; milestoneGraphQLId: string | null };
		};
		if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: { login: state.login } } });
		if (query.includes('milestones(first:')) {
			if (state.page != null) return state.page;

			const more = variables.cursor == null;
			return Response.json({
				data: {
					repository: {
						milestones: {
							nodes: [node(more ? first : last)],
							pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null },
						},
					},
				},
			});
		}
		if (query.includes('query IssueMilestone')) {
			const target = state.missing
				? null
				: { ...state.issue, milestone: state.current === null ? null : node(state.current) };
			return Response.json({
				data: {
					repository: { ...repository, issue: target },
					nodes: variables.ids.map(id => state.candidates.find(m => m.id === id)),
				},
			});
		}

		assert.match(query, /mutation SetIssueMilestone/);
		return state.mutate(variables.milestoneGraphQLId);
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

suite('IntegrationManager GitHub issue milestones', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueMilestoneWriteOptions;
	setup(async () => {
		ctx = await fixture();
		const resolved = await ctx.manager.resolveGitHubIssueMilestone({
			...scope,
			number: 42,
			milestoneNodeId: first.nodeId,
		});
		assert.ok(resolved.ok);
		assert.deepEqual(resolved.current, last);
		assert.deepEqual(resolved.selected, first);
		write = {
			...issue,
			expectedConnectionProof: resolved.connectionProof,
			expectedRepositoryNodeId: resolved.repositoryNodeId,
			expectedCurrentNodeId: last.nodeId,
			milestone: resolved.selected,
		};
	});
	teardown(() => ctx.dispose());

	test('keeps current outside the first page and pins continuations', async () => {
		const page = await ctx.manager.listGitHubIssueMilestones({ ...scope, number: 42 });
		assert.ok(page.ok && page.nextCursor);
		assert.deepEqual(page.milestones, [first]);
		assert.deepEqual(page.current, last);
		const next = {
			...issue,
			expectedConnectionProof: page.connectionProof,
			expectedRepositoryNodeId: page.repositoryNodeId,
			cursor: page.nextCursor,
		};
		const end = await ctx.manager.listGitHubIssueMilestones(next);
		assert.ok(end.ok && !end.nextCursor);
		assert.deepEqual(end.milestones, [last]);
		assert.deepEqual(
			await ctx.manager.listGitHubIssueMilestones({ ...next, expectedRepositoryNodeId: 'R_other' }),
			rejected('not-found'),
		);
		ctx.state.page = Response.json({ data: { repository: { milestones: null } } });
		assert.deepEqual(await ctx.manager.listGitHubIssueMilestones(next), rejected('unknown'));
		assert.equal(ctx.mutations().length, 0);
	});

	test('sets and clears only milestoneId once each and skips repeats', async () => {
		for (const milestone of [first, null]) {
			const input = {
				...write,
				milestone: milestone,
				expectedCurrentNodeId: milestone ? last.nodeId : first.nodeId,
			};
			for (let i = 0; i < 2; i++) {
				const result = await ctx.manager.writeGitHubIssueMilestone(input);
				assert.ok(result.ok);
				assert.deepEqual(result.current, milestone);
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
				milestoneGraphQLId: index === 0 ? first.nodeId : null,
			});
			assert.match(
				graphqlOperation(request),
				/updateIssue\(input: \{ id: \$issueGraphQLId, milestoneId: \$milestoneGraphQLId \}\)/,
			);
		}
		assert.ok(ctx.requests.some(request => graphqlOperation(request).includes('viewerCanSetMilestone')));
		for (const request of ctx.requests) {
			assert.ok(new Headers(request.init?.headers).get('authorization')?.endsWith(' selected-token'));
		}
	});

	test('rejects wrong scope, stale approvals, missing issues and foreign or deleted milestones before dispatch', async () => {
		const check = async (reason: string, changes: Partial<GitHubIssueMilestoneWriteOptions> = {}) => {
			assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone({ ...write, ...changes }), rejected(reason));
		};
		await check('invalid-input', { milestone: undefined });
		await check('unsupported', { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise });
		await check('no-connection', { expectedLogin: 'other' });
		await check('no-connection', { connectionId: 'primary' });
		await check('not-found', { expectedRepositoryNodeId: 'R_other' });
		await check('not-found', { expectedNodeId: 'I_other' });
		await check('not-found', { expectedCurrentNodeId: null });
		await check('not-found', { milestone: { ...first, title: 'Renamed' } });
		ctx.state.issue.viewerCanSetMilestone = false;
		await check('forbidden');
		await check('forbidden', { milestone: null });
		ctx.state.issue.viewerCanSetMilestone = true;
		ctx.state.missing = true;
		await check('not-found');
		ctx.state.missing = false;
		ctx.state.candidates[0].repository.id = 'R_other';
		await check('not-found');
		ctx.state.candidates.shift();
		await check('not-found');
		assert.equal(ctx.mutations().length, 0);
	});

	test('rejects a rotated credential before dispatch', async () => {
		await ctx.store(scope.connectionId, 'renewed');
		assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), rejected('no-connection'));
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
			assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), { ok: false, reason: reason });
			assert.equal(ctx.mutations().length, 1);
		});
	});

	test('does not trust an acknowledgement without readback', async () => {
		ctx.state.mutate = () => Response.json({ data: { updateIssue: { issue: { id: issue.expectedNodeId } } } });
		assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});

	test('does not replay a lost response', async () => {
		ctx.state.mutate = () => {
			throw new Error('timeout');
		};
		assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});
});

suite('GitHub Enterprise Server issue milestones', () => {
	test('validates repository access and does not retry an unacknowledged update', async () => {
		const origin = 'https://ghes.example.org';
		const ctx = await fixture(origin);
		try {
			const target = {
				...issue,
				providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
				domain: origin,
			};
			const page = await ctx.manager.listGitHubIssueMilestones(target);
			assert.ok(page.ok && page.nextCursor);
			assert.equal(page.installationOrigin, origin);
			const pins = {
				...target,
				installationOrigin: page.installationOrigin,
				expectedConnectionProof: page.connectionProof,
				expectedRepositoryNodeId: page.repositoryNodeId,
			};
			const write = { ...pins, milestone: first, expectedCurrentNodeId: last.nodeId };
			ctx.state.issue.triageRepository.viewerPermission = undefined;
			assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), rejected('unknown'));
			ctx.state.issue.triageRepository.viewerPermission = 'READ';
			assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), rejected('forbidden'));
			ctx.state.issue.triageRepository.viewerPermission = 'TRIAGE';
			ctx.state.mutate = () => {
				throw new Error('lost reply');
			};
			assert.deepEqual(await ctx.manager.writeGitHubIssueMilestone(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
			assert.ok(
				ctx.requests.every(
					r => r.url === `${origin}/api/graphql` && !graphqlOperation(r).includes('viewerCanSetMilestone'),
				),
			);
		} finally {
			ctx.dispose();
		}
	});
});
