import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { recordHttpRequests } from './recordingHttp.js';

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

async function fixture() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	await configured.storeSession(target.providerId, {
		id: target.connectionId,
		accessToken: 'test',
		account: { id: 'viewer', label: 'viewer' },
		scopes: ['repo'],
		cloud: true,
		type: 'oauth',
		domain: 'github.com',
	});
	const pr = {
		__typename: 'PullRequest',
		id: target.expectedNodeId,
		number: 42,
		url: 'https://github.com/Base/Repo/pull/42',
		title: 'Title',
		repository: repository,
		viewerCanLabel: true,
		assignedActors: { nodes: [{ __typename: 'Bot', id: 'BOT_1', login: 'Claude' }], totalCount: 1 },
		viewerCanAssign: true,
		milestone: null as typeof milestone | null,
	};
	const state = { labels: [bug], labelName: help.name, loseReply: false, apply: true, errorPath: [] as string[] };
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
					repository: { ...repository, pullRequest: { ...pr, labels: labels } },
					nodes: variables.ids.map(() => milestone),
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
			assert.deepEqual(variables, { id: pr.id, milestone: null });
			pr.milestone = null;
			return Response.json({ data: { updatePullRequest: { pullRequest: { id: pr.id } } } });
		}

		assert.match(query, /addLabelsToLabelable/);
		assert.deepEqual(variables, { id: pr.id, ids: [help.id] });
		if (state.apply) {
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
	const prepared = await manager.resolveGitHubPullRequestMetadata({
		...target,
		selection: { field: 'labels', action: 'add', labelNodeIds: [bug.id, help.id] },
	});
	assert.ok(prepared.ok && prepared.selected);
	assert.deepEqual(prepared.selected, {
		field: 'labels',
		action: 'add',
		labels: [{ name: help.name, nodeId: help.id }],
	});
	const write = {
		...target,
		change: prepared.selected,
		expectedConnectionProof: prepared.connectionProof,
		expectedRepositoryNodeId: prepared.repositoryNodeId,
	};
	return {
		pr: pr,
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
