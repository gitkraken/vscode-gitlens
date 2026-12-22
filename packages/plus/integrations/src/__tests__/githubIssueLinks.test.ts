import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import { GitHub } from '@gitkraken/provider-apis';
import type { GitHubIssueLinksResult, GitHubWriteIssueLinkResult } from '@gitkraken/provider-apis';
import { suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueLinkWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected' };
const blocked = { owner: 'Org', repo: 'First', number: 4, expectedNodeId: 'I_blocked' };
const blocking = { owner: 'Other', repo: 'Second', number: 9, expectedNodeId: 'I_blocking' };
const receipt = (pin: typeof blocked, title: string) => ({
	owner: pin.owner,
	repo: pin.repo,
	number: pin.number,
	nodeId: pin.expectedNodeId,
	url: `https://github.com/${pin.owner}/${pin.repo}/issues/${pin.number}`,
	title: title,
	state: 'open' as const,
});
const blockedIssue = receipt(blocked, 'Blocked');
const blockingIssue = receipt(blocking, 'Blocking');
const empty: Extract<GitHubIssueLinksResult, { ok: true }> = {
	ok: true,
	issue: blockedIssue,
	relation: 'blocked-by',
	issues: [],
	totalCount: 0,
	pageInfo: { hasNextPage: false, endCursor: null },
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

function graphqlNode(pin: typeof blocked, title: string) {
	return {
		id: pin.expectedNodeId,
		number: pin.number,
		url: `https://github.com/${pin.owner}/${pin.repo}/issues/${pin.number}`,
		title: title,
		state: 'OPEN',
		repository: { owner: { login: pin.owner }, name: pin.repo },
	};
}

suite('IntegrationManager GitHub issue links', () => {
	teardown(() => mock.restoreAll());

	test('reads one page of each relation with the selected credential and an opaque proof', async () => {
		const ctx = await setup();
		try {
			const requests: { query: string; variables: unknown }[] = [];
			ctx.runtime.http.fetch = async (url, init) => {
				assert.equal(String(url), 'https://api.github.com/graphql');
				assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer selected-token');
				assert.ok(typeof init?.body === 'string');
				requests.push(JSON.parse(init.body) as { query: string; variables: unknown });
				return Response.json({
					data: {
						repository: {
							issue: {
								...graphqlNode(blocked, 'Blocked'),
								links: {
									totalCount: 1,
									nodes: [graphqlNode(blocking, 'Blocking')],
									pageInfo: { hasNextPage: false, endCursor: 'end' },
								},
							},
						},
					},
				});
			};
			const options = { ...selected, issue: blocked, relation: 'blocking' as const, limit: 1 };
			const result = await ctx.manager.getIssueLinks(options);
			assert.ok(result.ok);
			assert.ok(result.connectionProof);
			assert.deepEqual(result, {
				ok: true,
				issue: blockedIssue,
				relation: 'blocking',
				issues: [blockingIssue],
				totalCount: 1,
				pageInfo: { hasNextPage: false, endCursor: 'end' },
				connectionProof: result.connectionProof,
			});
			assert.deepEqual(
				await ctx.manager.getIssueLinks({ ...options, expectedConnectionProof: result.connectionProof }),
				result,
			);
			assert.deepEqual(await ctx.manager.getIssueLinks({ ...options, relation: 'related' }), {
				...result,
				relation: 'related',
			});
			assert.deepEqual(
				requests.map(r => r.variables),
				Array(3).fill({ owner: blocked.owner, repo: blocked.repo, number: blocked.number, limit: 1 }),
			);
			assert.match(requests[0].query, /links: blocking\(first: \$limit, after: \$cursor\)/);
			assert.match(requests[2].query, /links: relatesTo\(first: \$limit, after: \$cursor\)/);
			assert.deepEqual(await ctx.manager.getIssueLinks({ ...options, expectedConnectionProof: 'stale' }), {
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
					await ctx.manager.getIssueLinks({ ...selected, issue: blocked, relation: 'related' }),
					{
						ok: false,
						reason: reason,
					},
				);
			}
			assert.deepEqual(await ctx.manager.getIssueLinks(undefined as never), {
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
			const write = mock.method(GitHub.prototype, 'writeIssueLink');
			const options: IssueLinkWriteOptions = {
				...selected,
				action: 'add',
				relation: 'dependency',
				blocked: blocked,
				blocking: blocking,
			};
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
				assert.deepEqual(await ctx.manager.writeIssueLink({ ...options, ...scope }), {
					ok: false,
					reason: reason,
					mutationDispatched: false,
					outcome: 'not-sent',
				});
			}
			assert.deepEqual(await ctx.manager.writeIssueLink(undefined as never), {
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

	test('passes dependency and related adds and removes to the SDK with the verified viewer credential', async () => {
		const ctx = await setup();
		try {
			const operations: IssueLinkWriteOptions[] = [
				{ ...selected, action: 'add', relation: 'dependency', blocked: blocked, blocking: blocking },
				{ ...selected, action: 'remove', relation: 'dependency', blocked: blocked, blocking: blocking },
				{ ...selected, action: 'add', relation: 'related', issue: blocked, related: blocking },
				{ ...selected, action: 'remove', relation: 'related', issue: blocked, related: blocking },
			];
			const receipts: GitHubWriteIssueLinkResult[] = [
				{ ok: true, relation: 'dependency', unchanged: false, blocked: blockedIssue, blocking: blockingIssue },
				{ ok: true, relation: 'dependency', unchanged: true, blocked: blockedIssue, blocking: blockingIssue },
				{ ok: true, relation: 'related', unchanged: false, issue: blockedIssue, related: blockingIssue },
				{ ok: false, reason: 'conflict', outcome: 'rejected' },
			];
			let index = 0;
			const write = mock.method(GitHub.prototype, 'writeIssueLink', async () => receipts[index++]);
			let viewerReads = 0;
			ctx.runtime.http.fetch = async (_url, init) => {
				assert.equal(new Headers(init?.headers).get('authorization'), 'token selected-token');
				viewerReads++;
				return Response.json({ data: { viewer: { login: 'Selected' } } });
			};
			for (const [i, operation] of operations.entries()) {
				const result = await ctx.manager.writeIssueLink({ ...operation, expectedLogin: 'selected' });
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

	test('sends the SDK preflight through fetch and the mutation through the mutation transport', async () => {
		const ctx = await setup();
		try {
			const preflightIssue = (pin: typeof blocked, title: string, links?: unknown) => ({
				...graphqlNode(pin, title),
				repository: { ...graphqlNode(pin, title).repository, isArchived: false, viewerPermission: 'WRITE' },
				...(links != null ? { links: links } : {}),
			});
			const reads: string[] = [];
			ctx.runtime.http.fetch = async (_url, init) => {
				assert.ok(typeof init?.body === 'string');
				const { query } = JSON.parse(init.body) as { query: string };
				reads.push(query);
				const authorization = new Headers(init.headers).get('authorization');
				if (query.startsWith('query WriteViewer')) {
					assert.equal(authorization, 'token selected-token');
					return Response.json({ data: { viewer: { login: 'Selected' } } });
				}

				assert.equal(authorization, 'Bearer selected-token');
				assert.match(query, /^query PreflightIssueRelationship/);
				return Response.json({
					data: {
						source: {
							issue: preflightIssue(blocked, 'Blocked', { nodes: [], pageInfo: { hasNextPage: false } }),
						},
						target: { issue: preflightIssue(blocking, 'Blocking') },
					},
				});
			};
			const mutations: { query: string; variables: unknown; intent: string }[] = [];
			ctx.runtime.http.fetchMutation = async (_url, init, intent) => {
				assert.equal(new Headers(init.headers).get('authorization'), 'Bearer selected-token');
				assert.ok(typeof init.body === 'string');
				mutations.push({ ...(JSON.parse(init.body) as { query: string; variables: unknown }), intent: intent });
				return Response.json({
					data: {
						updated: {
							issue: graphqlNode(blocked, 'Blocked'),
							blockingIssue: graphqlNode(blocking, 'Blocking'),
						},
					},
				});
			};
			const result = await ctx.manager.writeIssueLink({
				...selected,
				expectedLogin: 'selected',
				action: 'add',
				relation: 'dependency',
				blocked: blocked,
				blocking: blocking,
			});
			assert.deepEqual(result, {
				ok: true,
				relation: 'dependency',
				unchanged: false,
				blocked: blockedIssue,
				blocking: blockingIssue,
			});
			assert.equal(reads.filter(q => q.startsWith('query WriteViewer')).length, 1);
			assert.equal(reads.filter(q => q.startsWith('query PreflightIssueRelationship')).length, 1);
			assert.equal(mutations.length, 1);
			assert.equal(mutations[0].intent, 'mutation');
			assert.match(mutations[0].query, /addBlockedBy\(input: \$input\)/);
			assert.deepEqual(mutations[0].variables, {
				input: { issueId: blocked.expectedNodeId, blockingIssueId: blocking.expectedNodeId },
			});
		} finally {
			ctx.dispose();
		}
	});

	test('withholds a write receipt when the host selection retires during dispatch', async () => {
		const ctx = await setup();
		try {
			let current = true;
			mock.method(GitHub.prototype, 'writeIssueLink', async () => {
				current = false;
				return {
					ok: true,
					relation: 'dependency',
					unchanged: false,
					blocked: blockedIssue,
					blocking: blockingIssue,
				};
			});
			const read = mock.method(GitHub.prototype, 'getIssueLinks', async () => {
				current = false;
				return empty;
			});
			const result = await ctx.manager.writeIssueLink(
				{ ...selected, action: 'add', relation: 'dependency', blocked: blocked, blocking: blocking },
				() => current,
			);
			assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed' });
			current = true;
			mock.method(GitHub.prototype, 'writeIssueLink', async () => {
				current = false;
				return { ok: true, relation: 'related', unchanged: true, issue: blockedIssue, related: blockingIssue };
			});
			assert.deepEqual(
				await ctx.manager.writeIssueLink(
					{ ...selected, action: 'remove', relation: 'related', issue: blocked, related: blocking },
					() => current,
				),
				{ ok: false, reason: 'no-connection', outcome: 'not-sent', mutationDispatched: false },
			);
			current = true;
			assert.deepEqual(
				await ctx.manager.getIssueLinks({ ...selected, issue: blocked, relation: 'blocked-by' }, () => current),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(read.mock.callCount(), 1);
		} finally {
			ctx.dispose();
		}
	});
});
