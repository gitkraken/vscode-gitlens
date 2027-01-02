import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { GitHubIssueLabel, GitHubIssueLabelsWriteOptions } from '../index.js';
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
const bug = { name: 'bug', nodeId: 'L_bug' };
const help = { name: 'Help wanted', nodeId: 'L_help' };
const concurrent = { name: 'QA', nodeId: 'L_qa' };

function labelNode(label: GitHubIssueLabel) {
	return { id: label.nodeId, name: label.name, repository: { id: 'R_12' } };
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
			viewerCanLabel: true,
			id: issue.expectedNodeId,
			number: issue.number,
			url: `${origin ?? 'https://github.com'}/Org/Repo/issues/42`,
			title: 'Title',
			body: 'Body',
			state: 'OPEN',
			repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
		},
		current: [bug],
		total: undefined as number | undefined,
		candidates: [bug, help, concurrent].map(labelNode),
		page: undefined as Response | undefined,
		target: undefined as Response | undefined,
		mutate: (adding: boolean) => {
			state.current = adding ? [bug, help, concurrent] : [bug, concurrent];
			return Response.json({ data: { change: { labelable: { id: issue.expectedNodeId } } } });
		},
	};
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: { ids: string[]; cursor?: string; labelCursor?: string };
		};
		if (query.includes('query WriteViewer')) return Response.json({ data: { viewer: { login: state.login } } });
		if (query.includes('query getLabelsForRepo')) {
			if (state.page != null) return state.page;

			const more = variables.cursor == null;
			const labels = {
				nodes: [labelNode(more ? bug : help)],
				pageInfo: { hasNextPage: more, endCursor: more ? 'more' : null },
			};
			return Response.json({ data: { repository: { labels: labels } } });
		}
		if (query.includes('query RepositoryLabelsById')) {
			const nodes = variables.ids.map(id => state.candidates.find(label => label.id === id));
			return Response.json({ data: { repository: repository, nodes: nodes } });
		}
		if (query.includes('query IssueByNumber') || query.includes('query IssueWriteTarget')) {
			if (state.target != null) return state.target;

			const more = variables.labelCursor == null && state.current.length > 1;
			const node = {
				...state.issue,
				labels: {
					nodes: (more ? state.current.slice(0, 1) : state.current.slice(variables.labelCursor ? 1 : 0)).map(
						labelNode,
					),
					totalCount: state.total ?? state.current.length,
					pageInfo: { hasNextPage: more, endCursor: more ? 'next-label' : null },
				},
			};
			return Response.json({ data: { repository: { ...repository, issue: node }, node: node } });
		}

		assert.match(query, /mutation ChangeIssueLabels/);
		return state.mutate(query.includes('addLabelsToLabelable'));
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

suite('IntegrationManager GitHub issue labels', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let add: GitHubIssueLabelsWriteOptions;
	setup(async () => {
		ctx = await fixture();
		const result = await ctx.manager.resolveGitHubIssueLabels({
			...scope,
			number: issue.number,
			action: 'add',
			labelNodeIds: [help.nodeId],
		});
		assert.ok(result.ok);
		assert.deepEqual(result.labels, [bug]);
		assert.deepEqual(result.selected, [help]);
		add = {
			...issue,
			expectedConnectionProof: result.connectionProof,
			expectedRepositoryNodeId: result.repositoryNodeId,
			action: 'add',
			labels: result.selected,
		};
	});
	teardown(() => ctx.dispose());

	test('pins SDK pages and validates the repository and label IDs', async () => {
		const page = await ctx.manager.listGitHubIssueLabels(scope);
		assert.ok(page.ok && page.nextCursor);
		assert.deepEqual(page.labels, [bug]);
		const next = {
			...scope,
			cursor: page.nextCursor,
			expectedConnectionProof: page.connectionProof,
			expectedRepositoryNodeId: page.repositoryNodeId,
		};
		const more = await ctx.manager.listGitHubIssueLabels(next);
		assert.ok(more.ok && !more.nextCursor);
		assert.deepEqual(more.labels, [help]);
		assert.deepEqual(
			await ctx.manager.listGitHubIssueLabels({ ...next, expectedConnectionProof: 'other' }),
			rejected('no-connection'),
		);
		ctx.state.repository.id = 'R_other';
		assert.deepEqual(await ctx.manager.listGitHubIssueLabels(next), rejected('not-found'));
		ctx.state.repository.id = 'R_12';
		ctx.state.candidates[1].repository.id = 'R_other';
		assert.deepEqual(await ctx.manager.listGitHubIssueLabels(next), rejected('not-found'));
	});

	test('changes only the delta, confirms concurrent additions across pages and skips both no-ops', async () => {
		for (const action of ['add', 'remove'] as const) {
			const labels = action === 'add' ? [help, bug] : [help];
			for (let i = 0; i < 2; i++) {
				const result = await ctx.manager.writeGitHubIssueLabels({ ...add, action: action, labels: labels });
				assert.ok(result.ok);
				assert.deepEqual(result.selected, labels);
				assert.deepEqual(result.labels, action === 'add' ? [bug, help, concurrent] : [bug, concurrent]);
				assert.equal(ctx.mutations().length, action === 'add' ? 1 : 2);
			}
		}

		const mutations = ctx.mutations();
		assert.match(graphqlOperation(mutations[0]), /addLabelsToLabelable/);
		assert.match(graphqlOperation(mutations[1]), /removeLabelsFromLabelable/);
		for (const request of mutations) {
			assert.equal(request.init?.redirect, 'error');
			assert.ok(typeof request.init.body === 'string');
			assert.deepEqual(JSON.parse(request.init.body).variables, {
				issueGraphQLId: issue.expectedNodeId,
				labelGraphQLIds: [help.nodeId],
			});
		}

		for (const request of ctx.requests) {
			assert.equal(request.url, 'https://api.github.com/graphql');
			assert.ok(new Headers(request.init?.headers).get('authorization')?.endsWith(' selected-token'));
		}

		assert.ok(ctx.requests.some(request => graphqlOperation(request).includes('after: $labelCursor')));
		assert.ok(ctx.requests.some(request => graphqlOperation(request).includes('viewerCanLabel')));
	});

	test('rejects invalid selections, identity changes, transfers, pull requests and incomplete reads', async () => {
		const check = async (reason: string, changes: Partial<GitHubIssueLabelsWriteOptions> = {}) => {
			assert.deepEqual(await ctx.manager.writeGitHubIssueLabels({ ...add, ...changes }), rejected(reason));
		};
		await check('invalid-input', { labels: [] });
		await check('invalid-input', { labels: [help, help] });
		await check('invalid-input', {
			labels: Array.from({ length: 101 }, (_, i) => ({ name: 'label', nodeId: String(i) })),
		});
		await check('invalid-input', { labels: Array<GitHubIssueLabel>(1) });
		await check('invalid-input', { domain: 'other.example.com' });
		await check('unsupported', { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise });
		await check('no-connection', { expectedLogin: 'wrong' });
		await check('no-connection', { connectionId: 'primary' });
		await check('not-found', { number: 3 });
		await check('not-found', { expectedNodeId: 'I_7' });
		await check('not-found', { expectedRepositoryNodeId: 'R_7' });
		await check('not-found', { labels: [{ ...help, name: 'renamed' }] });
		await check('not-found', { labels: [{ ...help, nodeId: 'L_deleted' }], action: 'remove' });
		ctx.state.total = 2;
		await check('unknown');
		ctx.state.total = undefined;
		ctx.state.issue.__typename = 'PullRequest';
		await check('not-found');
		ctx.state.issue.__typename = 'Issue';
		ctx.state.issue.repository.id = 'R_moved';
		await check('not-found');
		ctx.state.issue.repository.id = 'R_12';
		ctx.state.candidates[1].repository.id = 'R_other';
		await check('not-found');
		assert.deepEqual(ctx.mutations(), []);
	});

	test('keeps current labels readable but requires permission even for a satisfied request', async () => {
		ctx.state.issue.viewerCanLabel = false;
		const read = await ctx.manager.resolveGitHubIssueLabels(issue);
		assert.ok(read.ok);
		assert.deepEqual(read.labels, [bug]);
		assert.deepEqual(read.selected, []);
		assert.deepEqual(await ctx.manager.writeGitHubIssueLabels({ ...add, labels: [bug] }), rejected('forbidden'));
		assert.deepEqual(
			await ctx.manager.resolveGitHubIssueLabels({ ...issue, action: 'remove', labelNodeIds: [bug.nodeId] }),
			rejected('forbidden'),
		);
		assert.deepEqual(ctx.mutations(), []);
	});

	test('retires old approvals on host or credential changes', async () => {
		assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(add, () => false), rejected('no-connection'));
		await ctx.store(scope.connectionId, 'renewed');
		assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(add), rejected('no-connection'));
		assert.deepEqual(ctx.mutations(), []);
	});

	test('distinguishes an empty repository from incomplete label pages without GraphQL errors', async () => {
		const pageInfo = { hasNextPage: false, endCursor: null };
		for (const labels of [
			null,
			{ nodes: null, pageInfo: pageInfo },
			{ nodes: [labelNode(bug)] },
			{ nodes: [labelNode(bug)], pageInfo: { hasNextPage: true, endCursor: ' ' } },
		]) {
			ctx.state.page = Response.json({ data: { repository: { labels: labels } } });
			assert.deepEqual(await ctx.manager.listGitHubIssueLabels(scope), rejected('unknown'));
		}

		ctx.state.page = Response.json({ data: { repository: { labels: { nodes: [], pageInfo: pageInfo } } } });
		const empty = await ctx.manager.listGitHubIssueLabels(scope);
		assert.ok(empty.ok);
		assert.deepEqual(empty.labels, []);
		assert.equal(empty.nextCursor, undefined);
	});

	test('rejects partial SDK pages instead of treating a forbidden label connection as empty', async () => {
		ctx.state.page = Response.json({
			data: { repository: { labels: null } },
			errors: [{ type: 'FORBIDDEN', path: ['repository', 'labels'], message: 'denied' }],
		});
		assert.deepEqual(await ctx.manager.listGitHubIssueLabels(scope), rejected('forbidden'));
	});

	[
		['RATE_LIMITED', 'rate-limit'],
		['NOT_FOUND', 'not-found'],
		['FORBIDDEN', 'forbidden'],
		['INTERNAL', 'unknown'],
	].forEach(([type, reason]) => {
		test(`maps ${type} before dispatch`, async () => {
			const response = () => Response.json({ errors: [{ type: type, message: 'failed' }] });
			ctx.state.page = response();
			assert.deepEqual(await ctx.manager.listGitHubIssueLabels(scope), rejected(reason));
			ctx.state.target = response();
			assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(add), rejected(reason));
			assert.deepEqual(ctx.mutations(), []);
		});
	});

	(
		[
			[401, 'no-connection'],
			[403, 'forbidden'],
			[429, 'rate-limit'],
			[502, 'unknown'],
		] as const
	).forEach(([status, reason]) => {
		test(`does not replay a mutation on HTTP ${status}`, async () => {
			ctx.state.mutate = () => Response.json({}, { status: status });
			assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(add), { ok: false, reason: reason });
			assert.equal(ctx.mutations().length, 1);
		});
	});

	[
		'lost response',
		'missing change',
		'missing unrelated label',
		'renamed label',
		'moved issue',
		'read error',
		'expired session',
	].forEach(scenario => {
		test(`reports an uncertain outcome without repeating the mutation on ${scenario}`, async () => {
			let active = true;
			ctx.state.mutate = () => {
				if (scenario === 'lost response') throw new Error('timeout');

				if (scenario !== 'missing change') {
					ctx.state.current = scenario === 'missing unrelated label' ? [help] : [bug, help];
				}
				if (scenario === 'renamed label') {
					ctx.state.candidates[1].name = 'renamed';
				}
				if (scenario === 'moved issue') {
					ctx.state.issue.id = 'I_moved';
				}
				if (scenario === 'read error') {
					ctx.state.target = Response.json({}, { status: 500 });
				}
				if (scenario === 'expired session') {
					active = false;
				}

				return Response.json({ data: { change: { labelable: { id: issue.expectedNodeId } } } });
			};
			assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(add, () => active), {
				ok: false,
				reason: 'unknown',
			});
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

suite('GitHub Enterprise Server issue labels', () => {
	const origin = 'https://ghes.example.org:8443';
	const target = { ...issue, providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, domain: origin };

	test('binds choices and writes to the selected installation before sending requests', async () => {
		const ctx = await fixture(origin);
		try {
			const other = 'https://ghes.example.org';
			for (const patch of [
				{ domain: `${origin}/` },
				{ domain: `${origin}/api/v3` },
				{ installationOrigin: other },
				{ ...scope, installationOrigin: origin },
			]) {
				assert.deepEqual(
					await ctx.manager.listGitHubIssueLabels({ ...target, ...patch }),
					rejected('invalid-input'),
				);
			}
			assert.deepEqual(
				await ctx.manager.listGitHubIssueLabels({ ...target, domain: other }),
				rejected('no-connection'),
			);
			assert.deepEqual(await ctx.manager.listGitHubIssueProjects(target), rejected('unsupported'));
			assert.deepEqual(await ctx.manager.listGitHubIssueStatuses(target), rejected('unsupported'));
			assert.deepEqual(await ctx.manager.listGitHubIssueFields(target), rejected('unsupported'));
			assert.deepEqual(await ctx.manager.listGitHubIssueTypes(target), rejected('unsupported'));
			assert.deepEqual(await ctx.manager.listGitHubIssueTemplates(target), rejected('unsupported'));
			assert.deepEqual(
				await ctx.manager.getGitHubIssueClonePrefill({ ...target, source: target, destination: target }),
				rejected('unsupported'),
			);
			assert.equal(ctx.requests.length, 0);
			const page = await ctx.manager.listGitHubIssueLabels(target);
			assert.ok(page.ok && page.nextCursor);
			assert.equal(page.installationOrigin, origin);
			const pinned = {
				...target,
				expectedConnectionProof: page.connectionProof,
				expectedRepositoryNodeId: page.repositoryNodeId,
			};
			const next = await ctx.manager.listGitHubIssueLabels({ ...pinned, cursor: page.nextCursor });
			assert.ok(next.ok);
			assert.deepEqual(next.labels, [help]);
			const write = { ...pinned, action: 'add', labels: next.labels } as const;
			const count = ctx.requests.length;
			for (const installationOrigin of [undefined, other]) {
				assert.deepEqual(
					await ctx.manager.writeGitHubIssueLabels({ ...write, installationOrigin: installationOrigin }),
					rejected('invalid-input'),
				);
			}
			assert.equal(ctx.requests.length, count);
			const approved = { ...write, installationOrigin: next.installationOrigin };
			assert.deepEqual(
				await ctx.manager.writeGitHubIssueLabels({ ...approved, expectedLogin: 'other' }),
				rejected('no-connection'),
			);
			assert.deepEqual(
				await ctx.manager.writeGitHubIssueLabels({ ...approved, labels: [{ ...help, nodeId: 'L_missing' }] }),
				rejected('not-found'),
			);
			ctx.state.issue.viewerCanLabel = false;
			assert.deepEqual(await ctx.manager.writeGitHubIssueLabels(approved), rejected('forbidden'));
			ctx.state.issue.viewerCanLabel = true;
			assert.equal(ctx.mutations().length, 0);
			const changed = await ctx.manager.writeGitHubIssueLabels(approved);
			assert.ok(changed.ok);
			assert.equal(changed.installationOrigin, origin);
			assert.deepEqual(changed.labels, [bug, help, concurrent]);
			assert.equal(ctx.mutations().length, 1);
			for (const request of ctx.requests) {
				assert.equal(request.url, `${origin}/api/graphql`);
				assert.equal(request.init?.redirect, 'error');
				const headers = new Headers(request.init?.headers);
				assert.ok(headers.get('authorization')?.endsWith(' selected-token'));
				assert.equal(headers.has('x-github-next-global-id'), false);
			}
		} finally {
			ctx.dispose();
		}
	});

	test('refuses a rejected credential without retrying the catalog on another connection', async () => {
		const ctx = await fixture(origin);
		try {
			ctx.state.page = Response.json({ message: 'unauthorized' }, { status: 401 });
			assert.deepEqual(await ctx.manager.listGitHubIssueLabels(target), rejected('no-connection'));
			assert.equal(
				ctx.requests.filter(request => graphqlOperation(request).includes('getLabelsForRepo')).length,
				1,
			);
			assert.ok(ctx.requests.every(request => request.url === `${origin}/api/graphql`));
		} finally {
			ctx.dispose();
		}
	});

	test('keeps installation pins out of GitHub.com and refuses foreign pins before HTTP', async () => {
		const ctx = await fixture();
		try {
			assert.deepEqual(
				await ctx.manager.listGitHubIssueLabels({ ...scope, installationOrigin: origin }),
				rejected('invalid-input'),
			);
			assert.equal(ctx.requests.length, 0);
			const result = await ctx.manager.listGitHubIssueLabels(scope);
			assert.ok(result.ok && !('installationOrigin' in result));
		} finally {
			ctx.dispose();
		}
	});
});
