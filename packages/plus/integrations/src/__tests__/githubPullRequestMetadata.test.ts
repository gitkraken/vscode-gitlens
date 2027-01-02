import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import type { GitHubPullRequestMetadataSelection } from '../models/githubPullRequestMetadata.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { graphqlOperation, recordHttpRequests } from './recordingHttp.js';

const target = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	owner: 'base',
	repo: 'repo',
	number: 42,
	expectedNodeId: 'PR_42',
};
const repository = {
	id: 'R_base',
	owner: { login: 'Base' },
	name: 'Repo',
	isArchived: false,
	isDisabled: false,
	isLocked: false,
	viewerPermission: 'WRITE',
};
const bug = { id: 'L_bug', name: 'bug', repository: repository };
const help = { id: 'L_help', name: 'help', repository: repository };

const milestone = { id: 'MI_1', number: 1, title: 'Release', repository: repository };
const alice = { __typename: 'User', id: 'U_1', login: 'Alice' };

async function fixture(origin?: string) {
	const providerId = origin == null ? target.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	await configured.storeSession(providerId, {
		id: target.connectionId,
		accessToken: 'test',
		account: { id: 'viewer', label: 'viewer' },
		scopes: ['repo'],
		cloud: true,
		type: 'oauth',
		domain: origin == null ? 'github.com' : new URL(origin).host,
		baseUrl: origin,
	});
	const pr = {
		__typename: 'PullRequest',
		id: target.expectedNodeId,
		number: 42,
		url: `${origin ?? 'https://github.com'}/Base/Repo/pull/42`,
		title: 'Title',
		repository: repository,
		viewerCanLabel: true,
		assignedActors:
			origin == null
				? { nodes: [{ __typename: 'Bot', id: 'BOT_1', login: 'Claude' }], totalCount: 1 }
				: { nodes: [], totalCount: 0 },
		...(origin == null && { viewerCanAssign: true }),
		milestone: null as typeof milestone | null,
	};
	const state = {
		viewerPermission: repository.viewerPermission as string | undefined,
		concurrent: false,
		labels: [bug],
		labelName: help.name,
		loseReply: false,
		apply: true,
		errorPath: [] as string[],
	};
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: { ids: string[]; id: string; milestone?: string | null };
		};
		if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: { login: 'viewer' } } });
		if (query.includes('query PullRequestMetadata')) {
			const labels = { totalCount: state.labels.length, nodes: state.labels, pageInfo: { hasNextPage: false } };
			return Response.json({
				data: {
					repository: {
						...repository,
						viewerPermission: state.viewerPermission,
						pullRequest: { ...pr, labels: labels },
					},
					nodes: variables.ids.map(() => milestone),
				},
			});
		}
		if (query.includes('GetAssignableUsersForRepo')) {
			return Response.json({
				data: {
					repository: {
						id: repository.id,
						nameWithOwner: 'Base/Repo',
						assignableUsers: {
							nodes: [
								{
									...alice,
									databaseId: 1,
									name: null,
									url: `${origin}/Alice`,
									avatarUrl: `${origin}/avatars/1`,
								},
							],
							pageInfo: { hasNextPage: false, endCursor: null },
						},
					},
				},
			});
		}
		if (query.includes('query RepositoryLabelsById')) {
			return Response.json({
				data: {
					repository: repository,
					nodes: variables.ids.map(id => (id === bug.id ? bug : { ...help, name: state.labelName })),
				},
			});
		}

		if (query.includes('mutation SetPullRequestMilestone')) {
			assert.deepEqual(variables, { id: pr.id, milestone: pr.milestone == null ? milestone.id : null });
			pr.milestone = variables.milestone == null ? null : milestone;
			return Response.json({ data: { updatePullRequest: { pullRequest: { id: pr.id } } } });
		}

		const operation = query.match(/\b(addAssigneesToAssignable|removeAssigneesFromAssignable)\b/)?.[1];
		if (operation != null) {
			assert.deepEqual(variables, { id: pr.id, ids: [alice.id] });
			if (state.apply) {
				pr.assignedActors =
					operation === 'addAssigneesToAssignable'
						? { nodes: [alice], totalCount: 1 }
						: { nodes: [], totalCount: 0 };
			}
			return Response.json({ data: { [operation]: { assignable: { id: pr.id } } } });
		}

		assert.match(query, /addLabelsToLabelable/);
		assert.deepEqual(variables, { id: pr.id, ids: [help.id] });
		if (state.apply) {
			if (state.concurrent) {
				state.labels.push({ ...bug, id: 'L_sibling', name: 'sibling' });
			}
			state.labels.push(help);
		}
		if (state.loseReply) throw new Error('lost reply');
		if (state.errorPath.length) {
			return Response.json({
				data: { addLabelsToLabelable: { labelable: null } },
				errors: [{ type: 'FORBIDDEN', message: 'denied', path: state.errorPath }],
			});
		}

		return Response.json({ data: { addLabelsToLabelable: { labelable: { id: pr.id } } } });
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager(runtime);
	const input = { ...target, providerId: providerId, domain: origin };
	const prepared = await manager.resolveGitHubPullRequestMetadata({
		...input,
		selection: { field: 'labels', action: 'add', labelNodeIds: [bug.id, help.id] },
	});
	assert.ok(prepared.ok && prepared.selected);
	assert.deepEqual(prepared.selected, {
		field: 'labels',
		action: 'add',
		labels: [{ name: help.name, nodeId: help.id }],
	});
	assert.equal(prepared.installationOrigin, origin);
	const write = {
		...input,
		...(origin != null && { installationOrigin: prepared.installationOrigin }),
		change: prepared.selected,
		expectedConnectionProof: prepared.connectionProof,
		expectedRepositoryNodeId: prepared.repositoryNodeId,
	};
	return {
		input: input,
		applySelection: async (selection: GitHubPullRequestMetadataSelection) => {
			const result = await manager.resolveGitHubPullRequestMetadata({ ...input, selection: selection });
			assert.ok(result.ok && result.selected);
			assert.equal(result.installationOrigin, origin);
			return manager.writeGitHubPullRequestMetadata({
				...input,
				installationOrigin: result.installationOrigin,
				expectedConnectionProof: result.connectionProof,
				expectedRepositoryNodeId: result.repositoryNodeId,
				change: result.selected,
			});
		},
		pr: pr,
		requests: requests,
		state: state,
		write: write,
		manager: manager,
		runtime: runtime,
		mutations: () => requests.filter(r => r.intent === 'mutation'),
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('GitHub pull request metadata', () => {
	test('leaves a GitHub.com label change unconfirmed when an unrelated label appears', async () => {
		const ctx = await fixture();
		try {
			ctx.state.concurrent = true;
			const result = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(!result.ok && result.reason === 'unknown');
			assert.deepEqual(
				result.observed?.labels.map(l => l.name),
				['bug', 'sibling', 'help'],
			);
			assert.equal(ctx.mutations().length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('rechecks the approved PR, base repository, login, permission and selected label before dispatch', async () => {
		const ctx = await fixture();
		try {
			const verify = async (patch: Partial<typeof ctx.write>, reason: string) => {
				assert.deepEqual(await ctx.manager.writeGitHubPullRequestMetadata({ ...ctx.write, ...patch }), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
				});
			};
			await verify({ expectedNodeId: 'I_42' }, 'not-found');
			await verify({ expectedRepositoryNodeId: 'R_fork' }, 'not-found');
			await verify({ expectedLogin: 'other' }, 'no-connection');
			await verify({ expectedConnectionProof: 'different' }, 'no-connection');
			ctx.pr.__typename = 'Issue';
			await verify({}, 'not-found');
			ctx.pr.__typename = 'PullRequest';
			ctx.pr.viewerCanLabel = false;
			await verify({}, 'forbidden');
			ctx.pr.viewerCanLabel = true;
			ctx.state.labelName = 'renamed';
			await verify({}, 'not-found');
			assert.equal(ctx.mutations().length, 0);
			assert.equal(ctx.runtime.deletePullRequestsCalls, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('clears only the approved milestone and refuses to clear its replacement', async () => {
		const ctx = await fixture();
		try {
			ctx.pr.milestone = milestone;
			const prepared = await ctx.manager.resolveGitHubPullRequestMetadata({
				...target,
				selection: { field: 'milestone', milestoneNodeId: null },
			});
			assert.ok(prepared.ok && prepared.selected);
			const write = { ...ctx.write, change: prepared.selected };
			ctx.pr.milestone = { ...milestone, id: 'MI_2', number: 2 };
			assert.deepEqual(await ctx.manager.writeGitHubPullRequestMetadata(write), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			assert.equal(ctx.mutations().length, 0);
			ctx.pr.milestone = milestone;
			const result = await ctx.manager.writeGitHubPullRequestMetadata(write);
			assert.ok(result.ok);
			assert.equal(result.milestone, null);
			assert.deepEqual(result.labels, [{ nodeId: bug.id, name: bug.name }]);
			assert.equal(ctx.mutations().length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('preserves assigned bots and rejects an attempt to remove one as a person', async () => {
		const ctx = await fixture();
		try {
			const read = await ctx.manager.resolveGitHubPullRequestMetadata({
				...target,
				selection: { field: 'assignees', action: 'remove', logins: ['Claude'] },
			});
			assert.deepEqual(read, { ok: false, reason: 'not-assigned', mutationDispatched: false });
			const updated = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(updated.ok);
			assert.deepEqual(updated.otherAssigneeIds, ['BOT_1']);
			assert.deepEqual(updated.assignees, []);
			assert.equal(ctx.runtime.deletePullRequestsCalls, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('distinguishes rejection from failure to read a field of an applied mutation', async () => {
		const ctx = await fixture();
		try {
			ctx.state.apply = false;
			ctx.state.errorPath = ['addLabelsToLabelable'];
			assert.deepEqual(await ctx.manager.writeGitHubPullRequestMetadata(ctx.write), {
				ok: false,
				reason: 'forbidden',
			});
			ctx.state.apply = true;
			ctx.state.errorPath.push('labelable');
			const result = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(!result.ok && result.reason === 'unknown');
			assert.deepEqual(
				result.observed?.labels.map(l => l.name),
				['bug', 'help'],
			);
			assert.equal(ctx.mutations().length, 2);
			assert.equal(ctx.runtime.deletePullRequestsCalls, 2);
		} finally {
			ctx.dispose();
		}
	});

	test('reports the independently observed labels after ignored changes or a lost reply without replaying', async () => {
		const ctx = await fixture();
		try {
			ctx.state.apply = false;
			const ignored = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(!ignored.ok && ignored.reason === 'unknown');
			assert.deepEqual(
				ignored.observed?.labels.map(l => l.name),
				['bug'],
			);
			assert.equal(ctx.mutations().length, 1);
			ctx.state.apply = true;
			ctx.state.loseReply = true;
			const lost = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(!lost.ok && lost.reason === 'unknown');
			assert.deepEqual(
				lost.observed?.labels.map(l => l.name),
				['bug', 'help'],
			);
			assert.equal(ctx.mutations().length, 2);
		} finally {
			ctx.dispose();
		}
	});
});

suite('GitHub Enterprise Server pull request metadata', () => {
	const origin = 'https://ghes.example.org';

	test('adds and removes a PR assignee using the GHES 3.16 assignees field and repository permission', async () => {
		const ctx = await fixture(origin);
		try {
			for (const action of ['add', 'remove'] as const) {
				const result = await ctx.applySelection({ field: 'assignees', action: action, logins: [alice.login] });
				assert.ok(result.ok);
				assert.equal(result.installationOrigin, origin);
				assert.deepEqual(result.assignees, action === 'add' ? [{ login: alice.login, nodeId: alice.id }] : []);
			}
			const queries = ctx.requests.map(graphqlOperation).filter(q => q.includes('query PullRequestMetadata'));
			assert.ok(queries.length > 0);
			for (const query of queries) {
				assert.doesNotMatch(query, /\bviewerCanAssign\b|\bassignedActors\s*\(/);
				assert.match(query, /\bassignedActors\s*:\s*assignees\s*\(/);
				assert.match(query, /\bviewerPermission\b/);
			}
			const mutations = ctx.mutations().map(graphqlOperation);
			assert.equal(mutations.length, 2);
			assert.match(mutations[0], /addAssigneesToAssignable/);
			assert.match(mutations[1], /removeAssigneesFromAssignable/);
		} finally {
			ctx.dispose();
		}
	});

	test('sets and clears the PR milestone with updatePullRequest', async () => {
		const ctx = await fixture(origin);
		try {
			const set = await ctx.applySelection({ field: 'milestone', milestoneNodeId: milestone.id });
			assert.ok(set.ok);
			assert.deepEqual(set.milestone, { nodeId: milestone.id, number: milestone.number, title: milestone.title });
			const clear = await ctx.applySelection({ field: 'milestone', milestoneNodeId: null });
			assert.ok(clear.ok);
			assert.equal(clear.milestone, null);
			assert.equal(ctx.mutations().length, 2);
			for (const mutation of ctx.mutations()) {
				assert.match(graphqlOperation(mutation), /updatePullRequest\s*\(/);
			}
		} finally {
			ctx.dispose();
		}
	});

	test('leaves a removal unconfirmed when the approved assignee is still present', async () => {
		const ctx = await fixture(origin);
		try {
			ctx.pr.assignedActors = { nodes: [alice], totalCount: 1 };
			ctx.state.apply = false;
			const result = await ctx.applySelection({ field: 'assignees', action: 'remove', logins: [alice.login] });
			assert.ok(!result.ok && result.reason === 'unknown');
			assert.equal(result.mutationDispatched, undefined);
			assert.deepEqual(result.observed?.assignees, [{ login: alice.login, nodeId: alice.id }]);
			assert.equal(ctx.mutations().length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('distinguishes a missing repository permission from read-only access', async () => {
		const ctx = await fixture(origin);
		try {
			for (const [permission, reason] of [
				[undefined, 'unknown'],
				['READ', 'forbidden'],
			] as const) {
				ctx.state.viewerPermission = permission;
				const result = await ctx.manager.resolveGitHubPullRequestMetadata({
					...ctx.input,
					selection: { field: 'milestone', milestoneNodeId: milestone.id },
				});
				assert.deepEqual(result, { ok: false, reason: reason, mutationDispatched: false });
			}
			assert.equal(ctx.mutations().length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects origin and kind mismatches and confirms a delta alongside a concurrent addition', async () => {
		const ctx = await fixture(origin);
		try {
			const count = ctx.requests.length;
			for (const installationOrigin of [undefined, 'https://other.example.org']) {
				assert.deepEqual(
					await ctx.manager.writeGitHubPullRequestMetadata({
						...ctx.write,
						installationOrigin: installationOrigin,
					}),
					{ ok: false, reason: 'invalid-input', mutationDispatched: false },
				);
			}
			assert.equal(ctx.requests.length, count);
			ctx.pr.__typename = 'Issue';
			assert.deepEqual(await ctx.manager.writeGitHubPullRequestMetadata(ctx.write), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			ctx.pr.__typename = 'PullRequest';
			ctx.pr.url = 'https://github.com/Base/Repo/pull/42';
			assert.deepEqual(await ctx.manager.writeGitHubPullRequestMetadata(ctx.write), {
				ok: false,
				reason: 'not-found',
				mutationDispatched: false,
			});
			ctx.pr.url = `${origin}/Base/Repo/pull/42`;
			ctx.state.concurrent = true;
			const result = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(result.ok);
			assert.equal(result.installationOrigin, origin);
			assert.deepEqual(
				result.labels.map(l => l.name),
				['bug', 'sibling', 'help'],
			);
			assert.equal(ctx.mutations().length, 1);
			assert.ok(ctx.requests.every(r => r.url === `${origin}/api/graphql` && r.init?.redirect === 'error'));
		} finally {
			ctx.dispose();
		}
	});

	test('reports an applied change with a lost reply as unconfirmed', async () => {
		const ctx = await fixture(origin);
		try {
			ctx.state.loseReply = true;
			const result = await ctx.manager.writeGitHubPullRequestMetadata(ctx.write);
			assert.ok(!result.ok && result.reason === 'unknown');
			assert.equal(result.mutationDispatched, undefined);
			assert.ok(result.observed?.labels.some(label => label.nodeId === help.id));
			assert.equal(ctx.mutations().length, 1);
		} finally {
			ctx.dispose();
		}
	});
});
