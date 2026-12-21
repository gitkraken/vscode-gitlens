import * as assert from 'node:assert/strict';
import type {
	GitHubIssueStatusMutation,
	GitHubIssueStatusSnapshot,
	GitHubPlanningStatus,
} from '@gitkraken/provider-apis';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import type { GitHubIssueStatusWriteOptions } from '../models/githubIssueStatus.js';
import { GitHubIssueStatuses } from '../providers/github/issueStatuses.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { recordHttpRequests } from './recordingHttp.js';

const source = {
	owner: 'org',
	repo: 'repo',
	number: 42,
	expectedNodeId: 'I42',
	expectedLogin: 'viewer',
	connectionId: 'selected',
	providerId: GitCloudHostIntegrationId.GitHub,
};
const duplicateTarget = { owner: 'org', repo: 'other', number: 17 };
const duplicate: GitHubPlanningStatus = {
	id: 'D',
	name: 'Duplicate',
	category: { key: 'duplicate', state: 'CLOSED', stateReason: 'DUPLICATE' },
};
const todo: GitHubPlanningStatus = {
	id: 'T',
	name: 'Todo',
	category: { key: 'planned', state: 'OPEN', stateReason: null },
};

function fixture() {
	const issue: GitHubIssueStatusSnapshot = {
		id: 'I42',
		number: 42,
		title: 'Source',
		url: 'https://github.com/org/repo/issues/42',
		repository: { id: 'R', nameWithOwner: 'org/repo', isArchived: false },
		state: 'OPEN',
		stateReason: null,
		status: null,
		duplicateOf: null,
		viewerCanSetStatus: true,
		viewerCanClose: true,
		viewerCanReopen: true,
	};
	const other: GitHubIssueStatusSnapshot = {
		...issue,
		id: 'I17',
		number: 17,
		url: 'https://github.com/org/other/issues/17',
		repository: { ...issue.repository, id: 'R2', nameWithOwner: 'org/other' },
		state: 'CLOSED',
		stateReason: 'COMPLETED',
	};
	const writes: GitHubIssueStatusMutation[] = [];
	const flags = { login: 'viewer', current: true, confirmed: true };
	const api = new GitHubIssueStatuses(
		'proof',
		async () => flags.current,
		async address => ({
			viewer: { login: flags.login, id: 'U' },
			issue: address.number === 42 ? issue : other,
			statuses: [duplicate, todo],
		}),
		async input => {
			writes.push(input);
			return input.action === 'set' && input.statusId === 'T'
				? { ...issue, title: 'Updated', state: 'OPEN', stateReason: 'REOPENED', status: todo }
				: {
						...issue,
						status: duplicate,
						state: 'CLOSED',
						stateReason: 'DUPLICATE',
						duplicateOf: flags.confirmed ? other : null,
					};
		},
	);
	async function prepare(statusNodeId: string | null): Promise<GitHubIssueStatusWriteOptions> {
		const result = await api.resolve({
			...source,
			statusNodeId: statusNodeId,
			duplicateTarget: statusNodeId === 'T' ? undefined : duplicateTarget,
		});
		assert.ok(result.ok);
		const { state, stateReason, current, duplicateOf } = result;
		return {
			...source,
			expectedRepositoryNodeId: result.repositoryNodeId,
			expectedConnectionProof: result.connectionProof,
			expected: { state: state, stateReason: stateReason, current: current, duplicateOf: duplicateOf },
			selected: result.selected,
			duplicateTarget: result.duplicateTarget,
		};
	}
	return { issue: issue, other: other, api: api, writes: writes, flags: flags, prepare: prepare };
}

suite('GitHub native issue status', () => {
	test('lists available options on a statusless issue and preserves the actual reopening reason', async () => {
		const { issue, api, writes, prepare } = fixture();
		const list = await api.list(source);
		assert.ok(list.ok);
		assert.equal(list.title, 'Source');
		assert.equal(list.current, null);
		assert.deepEqual(
			list.statuses.map(item => item.nodeId),
			['D', 'T'],
		);
		issue.state = 'CLOSED';
		issue.stateReason = 'NOT_PLANNED';
		const result = await api.write(await prepare('T'));
		assert.ok(result.ok);
		assert.equal(result.title, 'Updated');
		assert.equal(result.state, 'open');
		assert.equal(result.stateReason, 'reopened');
		assert.deepEqual(writes, [{ action: 'set', issueId: 'I42', statusId: 'T' }]);
	});
	for (const id of ['D', null]) {
		test(`links a closed issue in another repository via ${id ? 'status' : 'close'} exactly once`, async () => {
			const { api, prepare, writes, issue } = fixture();
			issue.viewerCanSetStatus = id !== null;
			const result = await api.write(await prepare(id));
			assert.ok(result.ok);
			assert.equal(result.duplicateOf?.nodeId, 'I17');
			assert.equal(result.stateReason, 'duplicate');
			assert.deepEqual(writes, [
				{
					issueId: 'I42',
					duplicateIssueId: 'I17',
					...(id ? { action: 'set', statusId: id } : { action: 'close', stateReason: 'DUPLICATE' }),
				},
			]);
		});
	}
	test('does not infer a duplicate link from the closing reason or retry an uncertain result', async () => {
		const { flags, api, prepare, writes } = fixture();
		flags.confirmed = false;
		assert.deepEqual(await api.write(await prepare(null)), { ok: false, reason: 'unknown' });
		assert.equal(writes.length, 1);
	});
	test('allows a native transition from completed and blocks repeating an unlinked duplicate closure', async () => {
		const { issue, api, writes, prepare } = fixture();
		issue.state = 'CLOSED';
		issue.stateReason = 'COMPLETED';
		assert.equal((await api.write(await prepare('D'))).ok, true);
		issue.stateReason = 'DUPLICATE';
		issue.status = duplicate;
		const list = await api.list(source);
		assert.ok(list.ok);
		assert.deepEqual(
			list.statuses.map(item => item.nodeId),
			['T'],
		);
		assert.equal((await api.resolve({ ...source, statusNodeId: 'D', duplicateTarget: duplicateTarget })).ok, false);
		assert.equal(writes.length, 1);
	});
	test('keeps plain close permission separate from the native catalog', async () => {
		const { issue, api, writes } = fixture();
		issue.viewerCanSetStatus = false;
		issue.viewerCanClose = false;
		const list = await api.list(source);
		assert.ok(list.ok);
		assert.deepEqual(list.statuses, []);
		for (const statusNodeId of ['D', null]) {
			assert.deepEqual(
				await api.resolve({ ...source, statusNodeId: statusNodeId, duplicateTarget: duplicateTarget }),
				{ ok: false, reason: 'forbidden', mutationDispatched: false },
			);
		}
		assert.equal(writes.length, 0);
	});
	for (const [closed, statusNodeId, permission, remaining] of [
		[false, 'D', 'viewerCanClose', ['T']],
		[true, 'T', 'viewerCanReopen', []],
		[true, 'D', 'viewerCanClose', ['T']],
		[true, 'D', 'viewerCanReopen', []],
	] as const) {
		test(`filters and rechecks ${closed ? 'closed' : 'open'} to ${statusNodeId} after losing ${permission}`, async () => {
			const { issue, api, writes, prepare } = fixture();
			if (closed) {
				issue.state = 'CLOSED';
				issue.stateReason = 'COMPLETED';
			}
			const input = await prepare(statusNodeId);
			issue[permission] = false;
			const list = await api.list(source);
			assert.ok(list.ok);
			assert.deepEqual(
				list.statuses.map(item => item.nodeId),
				remaining,
			);
			assert.deepEqual(await api.write(input), { ok: false, reason: 'forbidden', mutationDispatched: false });
			assert.equal(writes.length, 0);
		});
	}
	test('rejects missing, self, unrelated and unknown selections', async () => {
		const { api, writes } = fixture();
		for (const request of [
			{ statusNodeId: 'D' },
			{ statusNodeId: null, duplicateTarget: source },
			{ statusNodeId: 'T', duplicateTarget: duplicateTarget },
			{ statusNodeId: 'other' },
		]) {
			assert.equal((await api.resolve({ ...source, ...request })).ok, false);
		}
		assert.equal(writes.length, 0);
	});
	test('rejects changes between resolution and dispatch', async () => {
		for (const change of [
			(ctx: ReturnType<typeof fixture>) => {
				ctx.issue.viewerCanSetStatus = false;
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.issue.status = todo;
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.issue.stateReason = 'REOPENED';
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.other.id = 'different';
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.other.repository.id = 'moved';
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.other.repository.isArchived = true;
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.flags.login = 'other';
			},
			(ctx: ReturnType<typeof fixture>) => {
				ctx.flags.current = false;
			},
		]) {
			const ctx = fixture();
			const input = await ctx.prepare('D');
			change(ctx);
			const result = await ctx.api.write(input);
			assert.ok(!result.ok);
			assert.equal(result.mutationDispatched, false);
			assert.equal(ctx.writes.length, 0);
		}
	});
});

suite('GitHub issue status transport', () => {
	test('rechecks access to both issues on the selected connection and never replays a failed write', async () => {
		const runtime = createFakeRuntime();
		const configured = new ConfiguredIntegrationService(runtime);
		const { issue, other } = fixture();
		let inaccessible = false;
		for (const id of ['primary', source.connectionId]) {
			await configured.storeSession(source.providerId, {
				id: id,
				accessToken: `${id}-token`,
				account: { id: id, label: id },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: 'github.com',
			});
		}
		runtime.http.fetch = async (_url, init) => {
			assert.ok(typeof init?.body === 'string');
			const { query, variables } = JSON.parse(init.body) as { query: string; variables: { number: number } };
			const viewer = { id: 'U', login: 'viewer' };
			if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: viewer } });
			if (query.includes('mutation')) return new Response('unavailable', { status: 503 });
			if (inaccessible && variables.number === 17) {
				return Response.json({ errors: [{ type: 'NOT_FOUND', message: 'Missing' }] });
			}
			return Response.json({
				data: {
					viewer: viewer,
					repository: {
						issue: variables.number === 42 ? issue : other,
						planningStatuses: { nodes: [duplicate, todo], totalCount: 2, pageInfo: { hasNextPage: false } },
					},
				},
			});
		};
		const requests = recordHttpRequests(runtime.http);
		const manager = createIntegrationManager(runtime);
		try {
			const result = await manager.resolveGitHubIssueStatus({
				...source,
				statusNodeId: 'D',
				duplicateTarget: duplicateTarget,
			});
			assert.ok(result.ok, JSON.stringify(result));
			const { state, stateReason, current, duplicateOf } = result;
			const write = {
				...source,
				expectedRepositoryNodeId: result.repositoryNodeId,
				expectedConnectionProof: result.connectionProof,
				expected: { state: state, stateReason: stateReason, current: current, duplicateOf: duplicateOf },
				selected: result.selected,
				duplicateTarget: result.duplicateTarget,
			};
			inaccessible = true;
			const missing = await manager.writeGitHubIssueStatus(write);
			assert.ok(!missing.ok);
			assert.equal(missing.mutationDispatched, false);
			inaccessible = false;
			const stale = await manager.writeGitHubIssueStatus({ ...write, expectedConnectionProof: 'stale' });
			assert.ok(!stale.ok);
			assert.equal(stale.mutationDispatched, false);
			assert.equal(requests.filter(request => request.intent === 'mutation').length, 0);
			const failed = await manager.writeGitHubIssueStatus(write);
			assert.ok(!failed.ok);
			assert.equal(failed.mutationDispatched, undefined);
			const mutations = requests.filter(request => request.intent === 'mutation');
			assert.equal(mutations.length, 1);
			assert.equal(mutations[0].init?.redirect, 'error');
			for (const request of requests) {
				assert.ok(new Headers(request.init?.headers).get('authorization')?.endsWith(' selected-token'));
			}
		} finally {
			manager.dispose();
			configured.dispose();
		}
	});
});
