import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import { GitHub } from '@gitkraken/provider-apis';
import type { GitHubWriteClosingReferenceResult } from '@gitkraken/provider-apis';
import { suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { ClosingReferenceWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected' };
const issue = { owner: 'Org', repo: 'First', number: 4, expectedNodeId: 'I_issue' };
const pullRequest = { owner: 'Other', repo: 'Second', number: 9, expectedNodeId: 'PR_linked' };
const issueReceipt = {
	owner: issue.owner,
	repo: issue.repo,
	number: issue.number,
	nodeId: issue.expectedNodeId,
	url: `https://github.com/${issue.owner}/${issue.repo}/issues/${issue.number}`,
	title: 'Issue',
	state: 'open' as const,
};
const pullRequestReceipt = {
	owner: pullRequest.owner,
	repo: pullRequest.repo,
	number: pullRequest.number,
	nodeId: pullRequest.expectedNodeId,
	url: `https://github.com/${pullRequest.owner}/${pullRequest.repo}/pull/${pullRequest.number}`,
	title: 'Pull request',
	state: 'merged' as const,
	isDraft: false,
	baseRefName: 'release',
};
const issueNode = {
	id: issue.expectedNodeId,
	number: issue.number,
	url: issueReceipt.url,
	title: issueReceipt.title,
	state: 'OPEN',
	repository: { owner: { login: issue.owner }, name: issue.repo },
};
const pullRequestNode = {
	id: pullRequest.expectedNodeId,
	number: pullRequest.number,
	url: pullRequestReceipt.url,
	title: pullRequestReceipt.title,
	state: 'MERGED',
	isDraft: false,
	baseRefName: 'release',
	repository: { owner: { login: pullRequest.owner }, name: pullRequest.repo },
};
const add: ClosingReferenceWriteOptions = { ...selected, action: 'add', issue: issue, pullRequest: pullRequest };
const linked: GitHubWriteClosingReferenceResult = {
	ok: true,
	unchanged: false,
	origin: 'manual',
	issue: issueReceipt,
	pullRequest: pullRequestReceipt,
};

async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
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
	await store('primary', 'other-token');
	await store(selected.connectionId, 'selected-token');
	const manager = createIntegrationManager(runtime);
	return {
		manager: manager,
		runtime: runtime,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

const ids = (...linkedIds: string[]) => ({
	nodes: linkedIds.map(id => ({ id: id })),
	pageInfo: { hasNextPage: false },
});

function preflight(query: string, authorization: string | null, ...manual: string[]): Response {
	if (query.startsWith('query WriteViewer')) {
		assert.equal(authorization, 'token selected-token');
		return Response.json({ data: { viewer: { login: 'Selected' } } });
	}

	assert.equal(authorization, 'Bearer selected-token');
	assert.match(query, /^query PreflightClosingReference/);
	return Response.json({
		data: {
			issue: {
				issue: {
					...issueNode,
					repository: { ...issueNode.repository, isArchived: false, viewerPermission: 'WRITE' },
					manual: ids(...manual),
					derived: ids(),
				},
			},
			pullRequest: { pullRequest: pullRequestNode },
		},
	});
}

function parseRequest(init: RequestInit | undefined): {
	query: string;
	variables: unknown;
	authorization: string | null;
} {
	assert.ok(typeof init?.body === 'string');
	return {
		...(JSON.parse(init.body) as { query: string; variables: unknown }),
		authorization: new Headers(init.headers).get('authorization'),
	};
}

suite('IntegrationManager GitHub closing references', () => {
	teardown(() => mock.restoreAll());

	test('reads one origin of either side with the selected credential and an opaque proof', async () => {
		const ctx = await setup();
		try {
			const requests: { query: string; variables: unknown }[] = [];
			ctx.runtime.http.fetch = async (url, init) => {
				assert.equal(String(url), 'https://api.github.com/graphql');
				assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer selected-token');
				assert.ok(typeof init?.body === 'string');
				const request = JSON.parse(init.body) as { query: string; variables: unknown };
				requests.push(request);
				const fromIssue = request.query.includes('subject: issue(');
				return Response.json({
					data: {
						repository: {
							subject: {
								...(fromIssue ? issueNode : pullRequestNode),
								references: {
									totalCount: 1,
									nodes: [fromIssue ? pullRequestNode : issueNode],
									pageInfo: { hasNextPage: false, endCursor: 'end' },
								},
							},
						},
					},
				});
			};
			const options = { ...selected, issue: issue, origin: 'manual' as const, limit: 1 };
			const result = await ctx.manager.getClosingReferences(options);
			assert.ok(result.ok);
			assert.ok(result.connectionProof);
			assert.deepEqual(result, {
				ok: true,
				origin: 'manual',
				issue: issueReceipt,
				pullRequests: [pullRequestReceipt],
				totalCount: 1,
				pageInfo: { hasNextPage: false, endCursor: 'end' },
				connectionProof: result.connectionProof,
			});
			assert.deepEqual(
				await ctx.manager.getClosingReferences({
					...selected,
					pullRequest: pullRequest,
					origin: 'derived',
					expectedConnectionProof: result.connectionProof,
				}),
				{
					ok: true,
					origin: 'derived',
					pullRequest: pullRequestReceipt,
					issues: [issueReceipt],
					totalCount: 1,
					pageInfo: { hasNextPage: false, endCursor: 'end' },
					connectionProof: result.connectionProof,
				},
			);
			assert.deepEqual(requests[0].variables, {
				owner: issue.owner,
				repo: issue.repo,
				number: issue.number,
				limit: 1,
			});
			assert.match(
				requests[0].query,
				/references: closedByPullRequestsReferences\(first: \$limit, after: \$cursor, includeClosedPrs: true, userLinkedOnly: true\)/,
			);
			assert.match(
				requests[1].query,
				/references: closingIssuesReferences\(first: \$limit, after: \$cursor, excludeUserLinked: true\)/,
			);
			assert.deepEqual(await ctx.manager.getClosingReferences({ ...options, expectedConnectionProof: 'stale' }), {
				ok: false,
				reason: 'no-connection',
			});
		} finally {
			ctx.dispose();
		}
	});

	test('preserves not found, denied, rate-limited and failed reads through the SDK transport', async () => {
		const ctx = await setup();
		try {
			for (const [status, reason] of [
				[404, 'not-found'],
				[403, 'forbidden'],
				[429, 'rate-limit'],
				[500, 'unknown'],
			] as const) {
				ctx.runtime.http.fetch = async () => Response.json({ message: 'upstream' }, { status: status });
				assert.deepEqual(
					await ctx.manager.getClosingReferences({ ...selected, issue: issue, origin: 'derived' }),
					{ ok: false, reason: reason },
				);
			}
			assert.deepEqual(await ctx.manager.getClosingReferences(undefined as never), {
				ok: false,
				reason: 'invalid-input',
			});
		} finally {
			ctx.dispose();
		}
	});

	test('refuses an enterprise installation, absent selection and a different viewer before SDK dispatch', async () => {
		const ctx = await setup();
		try {
			const write = mock.method(GitHub.prototype, 'writeClosingReference');
			const scopes = [
				{ scope: { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, reason: 'unsupported' },
				{ scope: { connectionId: '' }, reason: 'invalid-input' },
				{ scope: { connectionId: 'gone' }, reason: 'no-connection' },
				{ scope: { expectedLogin: 'different' }, reason: 'no-connection' },
			] as const;
			ctx.runtime.http.fetch = async (_url, init) => {
				assert.equal(new Headers(init?.headers).get('authorization'), 'token selected-token');
				return Response.json({ data: { viewer: { login: 'selected' } } });
			};
			for (const { scope, reason } of scopes) {
				assert.deepEqual(await ctx.manager.writeClosingReference({ ...add, ...scope }), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
					outcome: 'not-sent',
				});
			}
			assert.deepEqual(await ctx.manager.writeClosingReference(undefined as never), {
				ok: false,
				reason: 'invalid-input',
				mutationDispatched: false,
				outcome: 'not-sent',
			});
			assert.equal(write.mock.callCount(), 0);
		} finally {
			ctx.dispose();
		}
	});

	test('passes adds and removes to the SDK with the verified viewer credential and returns its receipts', async () => {
		const ctx = await setup();
		try {
			const operations: ClosingReferenceWriteOptions[] = [add, { ...add, action: 'remove' }, add, add, add];
			const receipts: GitHubWriteClosingReferenceResult[] = [
				linked,
				{ ...linked, origin: null },
				{ ...linked, unchanged: true, origin: 'derived' },
				{
					ok: false,
					reason: 'unsupported',
					outcome: 'not-sent',
					mutationDispatched: false,
					detail: 'derived-reference',
				},
				{ ok: false, reason: 'conflict', outcome: 'rejected', detail: 'reference-limit' },
			];
			let index = 0;
			const write = mock.method(GitHub.prototype, 'writeClosingReference', async () => receipts[index++]);
			let viewerReads = 0;
			ctx.runtime.http.fetch = async (_url, init) => {
				assert.equal(new Headers(init?.headers).get('authorization'), 'token selected-token');
				viewerReads++;
				return Response.json({ data: { viewer: { login: 'Selected' } } });
			};
			for (const [i, operation] of operations.entries()) {
				const result = await ctx.manager.writeClosingReference({ ...operation, expectedLogin: 'selected' });
				assert.deepEqual(result, receipts[i]);
				const call = write.mock.calls.at(-1);
				assert.ok(call);
				const [input, credentials] = call.arguments;
				assert.ok(credentials);
				assert.equal(credentials.token, 'selected-token');
				assert.equal(typeof credentials.isSessionCurrent, 'function');
				assert.equal(typeof credentials.isSessionCurrentNow, 'function');
				assert.partialDeepStrictEqual(input, operation);
			}
			assert.equal(viewerReads, operations.length);
		} finally {
			ctx.dispose();
		}
	});

	test('sends the SDK preflight through fetch and one mutation through the mutation transport', async () => {
		const ctx = await setup();
		try {
			const reads: string[] = [];
			ctx.runtime.http.fetch = async (_url, init) => {
				const { query, authorization } = parseRequest(init);
				reads.push(query);
				return preflight(query, authorization);
			};
			const mutations: { query: string; variables: unknown; intent: string; redirect: unknown }[] = [];
			ctx.runtime.http.fetchMutation = async (_url, init, intent) => {
				const { query, variables, authorization } = parseRequest(init);
				mutations.push({ query: query, variables: variables, intent: intent, redirect: init.redirect });
				assert.equal(authorization, 'Bearer selected-token');
				return Response.json({
					data: {
						updated: { issue: { ...issueNode, manual: ids(pullRequest.expectedNodeId), derived: ids() } },
					},
				});
			};
			assert.deepEqual(await ctx.manager.writeClosingReference({ ...add, expectedLogin: 'selected' }), linked);
			assert.equal(reads.filter(q => q.startsWith('query WriteViewer')).length, 1);
			assert.equal(reads.filter(q => q.startsWith('query PreflightClosingReference')).length, 1);
			assert.equal(mutations.length, 1);
			assert.equal(mutations[0].intent, 'mutation');
			assert.equal(mutations[0].redirect, 'error');
			assert.match(mutations[0].query, /addCloseIssueReferences\(input: \$input\)/);
			assert.deepEqual(mutations[0].variables, {
				input: { issueId: issue.expectedNodeId, pullRequestIds: [pullRequest.expectedNodeId] },
			});
		} finally {
			ctx.dispose();
		}
	});

	for (const transport of ['the mutation transport', 'fetch alone'] as const) {
		test(`sends a mutation whose response is lost once over ${transport} and reports it unconfirmed`, async () => {
			const ctx = await setup();
			try {
				const attempts: { query: string; redirect: unknown; via: string }[] = [];
				const lose = (query: string, init: RequestInit | undefined, via: string): never => {
					attempts.push({ query: query, redirect: init?.redirect, via: via });
					throw new TypeError('fetch failed');
				};
				ctx.runtime.http.fetch = async (_url, init) => {
					const { query, authorization } = parseRequest(init);
					return query.startsWith('mutation')
						? lose(query, init, 'fetch')
						: preflight(query, authorization, pullRequest.expectedNodeId);
				};
				if (transport === 'the mutation transport') {
					ctx.runtime.http.fetchMutation = async (_url, init) =>
						lose(parseRequest(init).query, init, 'fetchMutation');
				}
				const result = await ctx.manager.writeClosingReference({
					...add,
					action: 'remove',
					expectedLogin: 'selected',
				});
				assert.equal(attempts.length, 1);
				assert.equal(attempts[0].via, transport === 'fetch alone' ? 'fetch' : 'fetchMutation');
				assert.equal(attempts[0].redirect, 'error');
				assert.match(attempts[0].query, /removeCloseIssueReferences\(input: \$input\)/);
				assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed' });
			} finally {
				ctx.dispose();
			}
		});
	}

	test('pins a write to the connection proof, the options at call time and the captured currency', async () => {
		const ctx = await setup();
		try {
			const write = mock.method(GitHub.prototype, 'writeClosingReference', async () => linked);
			const page = {
				ok: true as const,
				origin: 'manual' as const,
				issue: issueReceipt,
				pullRequests: [],
				totalCount: 0,
				pageInfo: { hasNextPage: false, endCursor: null },
			};
			mock.method(GitHub.prototype, 'getClosingReferences', async () => page);
			const read = await ctx.manager.getClosingReferences({ ...selected, issue: issue, origin: 'manual' });
			assert.ok(read.ok);
			assert.deepEqual(await ctx.manager.writeClosingReference({ ...add, expectedConnectionProof: 'stale' }), {
				ok: false,
				reason: 'no-connection',
				mutationDispatched: false,
				outcome: 'not-sent',
			});
			assert.equal(write.mock.callCount(), 0);

			const options = {
				...add,
				issue: { ...issue },
				pullRequest: { ...pullRequest },
				expectedConnectionProof: read.connectionProof,
			};
			let current = true;
			let captured: (() => boolean) | undefined;
			const pending = ctx.manager.writeClosingReference(
				options,
				() => current,
				isCurrent => {
					captured = isCurrent;
				},
			);
			options.issue.expectedNodeId = 'I_other';
			options.pullRequest.number = 99;
			options.action = 'remove';
			assert.deepEqual(await pending, linked);
			assert.equal(write.mock.callCount(), 1);
			assert.partialDeepStrictEqual(write.mock.calls[0].arguments[0], {
				action: 'add',
				issue: issue,
				pullRequest: pullRequest,
			});
			assert.ok(captured);
			assert.equal(captured(), true);
			current = false;
			assert.equal(captured(), false);
		} finally {
			ctx.dispose();
		}
	});

	test('withholds a write receipt when the host selection retires during dispatch', async () => {
		const ctx = await setup();
		try {
			let current = true;
			const write = mock.method(GitHub.prototype, 'writeClosingReference', async () => {
				current = false;
				return linked;
			});
			assert.deepEqual(await ctx.manager.writeClosingReference(add, () => current), {
				ok: false,
				reason: 'unknown',
				outcome: 'unconfirmed',
			});
			current = true;
			write.mock.mockImplementation(async () => {
				current = false;
				return { ...linked, unchanged: true };
			});
			assert.deepEqual(await ctx.manager.writeClosingReference({ ...add, action: 'remove' }, () => current), {
				ok: false,
				reason: 'no-connection',
				outcome: 'not-sent',
				mutationDispatched: false,
			});
			current = true;
			const read = mock.method(GitHub.prototype, 'getClosingReferences', async () => {
				current = false;
				return {
					ok: true,
					origin: 'manual',
					issue: issueReceipt,
					pullRequests: [],
					totalCount: 0,
					pageInfo: { hasNextPage: false, endCursor: null },
				};
			});
			assert.deepEqual(
				await ctx.manager.getClosingReferences({ ...selected, issue: issue, origin: 'manual' }, () => current),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(read.mock.callCount(), 1);
		} finally {
			ctx.dispose();
		}
	});
});
