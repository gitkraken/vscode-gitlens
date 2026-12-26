import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const issue = { owner: 'Org', repo: 'Project', number: 7 };
const selected = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'secondary',
	expectedLogin: 'reader',
	issue: issue,
};
const viewer = { id: 'V', login: 'Reader' };
const repository = { id: 'R', owner: { login: issue.owner }, name: issue.repo };
const target = {
	__typename: 'Issue',
	id: 'I',
	number: 7,
	url: 'https://github.com/Org/Project/issues/7',
	repository: repository,
	title: 'Test',
	state: 'OPEN',
};
const disconnected = { ok: false, reason: 'no-connection' };

async function setup(afterLogout = false) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	if (afterLogout) {
		await configured.retireCloudAccount(configured.beginCloudSync());
	}

	const store = (id: string, token: string) =>
		configured.storeSession(selected.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	await store('primary', 'other');
	await store('secondary', 'chosen');
	const manager = createIntegrationManager(runtime);
	const calls: { query: string; variables: Record<string, unknown> }[] = [];
	const state = {
		viewer: { ...viewer },
		target: { ...target },
		status: 200,
		current: true,
		afterPage: () => {},
	};
	runtime.http.fetch = async (url, init) => {
		assert.equal(String(url), 'https://api.github.com/graphql');
		assert.ok(typeof init?.body === 'string');
		const message = JSON.parse(init.body) as (typeof calls)[number];
		calls.push(message);
		const check = message.query.startsWith('query WriteViewer');
		assert.equal(new Headers(init?.headers).get('authorization'), check ? 'token chosen' : 'Bearer chosen');
		if (check) return Response.json({ data: { viewer: viewer } });

		assert.match(message.query, /^query GetIssuePage/);
		state.afterPage();
		if (state.status !== 200) return Response.json({ message: 'private error' }, { status: state.status });

		const first = message.variables.cursor == null;
		const person = first ? { id: 'U1', login: 'first' } : { id: 'U2', login: 'second' };
		const timestamp = '2026-01-02T03:04:05Z';
		const event = { __typename: 'AssignedEvent', id: 'A', actor: null, assignee: person, createdAt: timestamp };
		const edit = { id: 'E', editedAt: timestamp, deletedAt: null, editor: person };
		const participants = message.query.includes('page: participants(');
		const edits = message.query.includes('page: userContentEdits(');
		const nodes = participants ? [person] : edits ? [edit] : [event, null];
		const page = {
			nodes: nodes,
			totalCount: participants ? 2 : nodes.length,
			pageInfo: { hasNextPage: participants && first, endCursor: first ? 'c1' : 'c2' },
		};
		return Response.json({
			data: { viewer: state.viewer, repository: { id: 'R', issue: { ...state.target, page: page } } },
		});
	};
	return {
		runtime: runtime,
		manager: manager,
		state: state,
		calls: calls,
		store: store,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue activity', () => {
	test('reads the selected account across pages and separates participants, timeline actors and editors', async () => {
		const ctx = await setup();
		try {
			const first = await ctx.manager.getIssueParticipants({ ...selected, limit: 1 });
			assert.ok(first.ok && first.connectionProof);
			assert.deepEqual(first.viewer, { nodeId: 'V', login: 'Reader' });
			assert.deepEqual(first.items, [{ nodeId: 'U1', login: 'first' }]);
			const page = {
				...selected,
				issue: { ...issue, expectedNodeId: first.issue.nodeId },
				expectedConnectionProof: first.connectionProof,
				expectedRepositoryId: first.issueRepositoryId,
				expectedViewerId: first.viewer.nodeId,
				cursor: first.pageInfo.endCursor!,
				limit: 1,
			};
			const pending = ctx.manager.getIssueParticipants(page);
			page.issue.number = 42;
			page.cursor = 'changed';
			const second = await pending;
			assert.ok(second.ok && !second.pageInfo.hasNextPage);
			assert.deepEqual(second.items, [{ nodeId: 'U2', login: 'second' }]);
			assert.deepEqual(ctx.calls.at(-1)?.variables, { ...issue, cursor: 'c1', limit: 1 });
			const timeline = await ctx.manager.getIssueActivity(selected);
			assert.ok(timeline.ok && timeline.partial);
			assert.equal(timeline.issue.url, target.url);
			const assigned = timeline.items[0];
			assert.ok(assigned?.kind === 'assigned');
			assert.equal(assigned.actor, null);
			assert.equal(assigned.assignee?.login, 'first');
			const edits = await ctx.manager.getIssueActivity({ ...selected, source: 'edits' });
			assert.ok(edits.ok && !edits.partial);
			assert.equal(edits.items[0]?.kind, 'edit');
			assert.equal(edits.items[0]?.actor?.login, 'first');
		} finally {
			ctx.dispose();
		}
	});

	test('rejects invalid input and unpinned continuations before a provider call', async () => {
		const ctx = await setup();
		try {
			const invalid = { ok: false, reason: 'invalid-input' };
			for (const extra of [
				{ expectedLogin: '' },
				{ connectionId: '' },
				{ cursor: 'abc' },
				{ limit: 101 },
				{ limit: 0 },
				{ limit: 2.5 },
				{ issue: { ...issue, repo: 'a/b' } },
			]) {
				assert.deepEqual(await ctx.manager.getIssueParticipants({ ...selected, ...extra }), invalid);
			}
			assert.deepEqual(await ctx.manager.getIssueActivity({ ...selected, source: 'comments' as never }), invalid);
			assert.deepEqual(
				await ctx.manager.getIssueActivity({
					...selected,
					providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
				}),
				{ ok: false, reason: 'unsupported' },
			);
			assert.deepEqual(
				await ctx.manager.getIssueActivity({ ...selected, connectionId: 'missing' }),
				disconnected,
			);
			assert.deepEqual(
				await ctx.manager.getIssueActivity({ ...selected, expectedConnectionProof: 'stale' }),
				disconnected,
			);
			assert.equal(ctx.calls.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects repository, issue, account, viewer and credential changes', async () => {
		const ctx = await setup();
		try {
			const first = await ctx.manager.getIssueParticipants({ ...selected, limit: 1 });
			assert.ok(first.ok);
			const page = {
				...selected,
				issue: { ...issue, expectedNodeId: 'I' },
				expectedRepositoryId: 'R',
				expectedViewerId: 'V',
				expectedConnectionProof: first.connectionProof,
				cursor: 'c1',
				limit: 1,
			};
			const conflict = { ok: false, reason: 'conflict' };
			assert.deepEqual(
				await ctx.manager.getIssueParticipants({ ...page, expectedRepositoryId: 'other' }),
				conflict,
			);
			assert.deepEqual(
				await ctx.manager.getIssueParticipants({ ...page, issue: { ...issue, expectedNodeId: 'other' } }),
				conflict,
			);
			assert.deepEqual(
				await ctx.manager.getIssueParticipants({ ...page, expectedLogin: 'another' }),
				disconnected,
			);
			ctx.state.viewer.id = 'different';
			assert.deepEqual(await ctx.manager.getIssueParticipants(page), disconnected);
			ctx.state.viewer = { ...viewer, login: 'another' };
			assert.deepEqual(await ctx.manager.getIssueActivity(selected), disconnected);
			ctx.state.viewer = viewer;
			await ctx.store('secondary', 'rotated');
			const before = ctx.calls.length;
			assert.deepEqual(await ctx.manager.getIssueParticipants(page), disconnected);
			assert.equal(ctx.calls.length, before);
		} finally {
			ctx.dispose();
		}
	});

	test('sanitizes credential storage failures during selection after sign-in', async () => {
		const ctx = await setup(true);
		try {
			ctx.runtime.storage.getSecret = async () => {
				throw new Error('private storage detail');
			};
			const failed = { ok: false, reason: 'unknown' };
			assert.deepEqual(await ctx.manager.getIssueParticipants(selected), failed);
			assert.deepEqual(await ctx.manager.getIssueActivity(selected), failed);
			assert.equal(ctx.calls.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('discards late results, rejects pull requests and sanitizes access failures', async () => {
		const ctx = await setup();
		try {
			ctx.state.target.__typename = 'PullRequest';
			assert.deepEqual(await ctx.manager.getIssueActivity(selected), { ok: false, reason: 'unsupported' });
			ctx.state.target.__typename = 'Issue';
			ctx.state.status = 403;
			assert.deepEqual(await ctx.manager.getIssueActivity(selected), { ok: false, reason: 'forbidden' });
			ctx.state.status = 200;
			ctx.state.afterPage = () => {
				ctx.state.current = false;
			};
			assert.deepEqual(await ctx.manager.getIssueActivity(selected, () => ctx.state.current), disconnected);
		} finally {
			ctx.dispose();
		}
	});
});
