import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { LinkedBranchWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Org', repo: 'Planning', number: 7, expectedNodeId: 'I_7' };
const subject = {
	id: issue.expectedNodeId,
	number: issue.number,
	title: 'Issue',
	state: 'CLOSED',
	url: 'https://github.com/Org/Planning/issues/7',
	repository: { id: 'R_issue', name: issue.repo, owner: { login: issue.owner }, viewerPermission: 'WRITE' },
};
const destination = {
	id: 'R_code',
	name: 'Code',
	owner: { login: 'Other' },
	viewerPermission: 'WRITE',
	isArchived: false,
};
const oid = 'a'.repeat(40);
const base = {
	id: 'REF_base',
	name: 'main',
	prefix: 'refs/heads/',
	repository: destination,
	target: { __typename: 'Commit', oid: oid },
};
const branch = { ...base, id: 'REF_branch', name: 'topic/7' };
const link = { id: 'LB_7', ref: branch };
const target = { ...selected, issue: issue, owner: 'Other', repo: 'Code', name: branch.name };
const create = { ...target, action: 'create' as const, base: base.name };
const unlink = { ...target, action: 'unlink' as const, linkedBranchId: link.id };
const lookup = { repository: { issue: subject }, destination: { ...destination, base: base, existing: null } };
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };

function page(linked: boolean) {
	return {
		repository: {
			issue: {
				...subject,
				linkedBranches: {
					totalCount: linked ? 1 : 0,
					nodes: linked ? [link] : [],
					pageInfo: { hasNextPage: false, endCursor: linked ? 'last' : null },
				},
			},
		},
	};
}

function parse(init: RequestInit | undefined) {
	assert.ok(typeof init?.body === 'string');
	const message = JSON.parse(init.body) as { query: string; variables: unknown };
	const viewer = message.query.startsWith('query WriteViewer');
	assert.equal(new Headers(init.headers).get('authorization'), viewer ? 'token chosen' : 'Bearer chosen');
	return { ...message, viewer: viewer };
}

async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const [id, token] of [
		['primary', 'other'],
		['selected', 'chosen'],
	]) {
		await configured.storeSession(selected.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	}

	const manager = createIntegrationManager(runtime);
	let linked = false;
	const reads: { query: string; variables: unknown }[] = [];
	const writes: typeof reads = [];
	runtime.http.fetch = async (url, init) => {
		assert.equal(String(url), 'https://api.github.com/graphql');
		const message = parse(init);
		reads.push(message);
		if (message.viewer) return Response.json({ data: { viewer: { login: 'Viewer' } } });
		if (message.query.startsWith('query LinkedBranchTarget')) return Response.json({ data: lookup });
		if (message.query.startsWith('query VerifyIssueBranch')) {
			return Response.json({ data: { repository: { ref: branch } } });
		}

		assert.match(message.query, /^query GetLinkedBranches/);
		return Response.json({ data: page(linked) });
	};
	runtime.http.fetchMutation = async (_url, init, intent) => {
		const message = parse(init);
		writes.push(message);
		assert.equal(intent, 'mutation');
		assert.equal(init.redirect, 'error');
		linked = message.query.includes('createLinkedBranch(');
		return Response.json({ data: { updated: { issue: subject, linkedBranch: linked ? link : undefined } } });
	};
	return {
		runtime: runtime,
		manager: manager,
		reads: reads,
		writes: writes,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub linked branches', () => {
	test('pins a cross-repository create, reads the link, then confirms unlink with separate ref and issue reads', async () => {
		const ctx = await setup();
		try {
			const prep = await ctx.manager.prepareLinkedBranch(create);
			assert.ok(prep.ok && prep.plan.action === 'create');
			assert.ok(prep.connectionProof);
			assert.equal(prep.plan.issueRepositoryId, 'R_issue');
			assert.deepEqual(prep.plan.base, {
				owner: 'Other',
				repo: 'Code',
				repositoryId: 'R_code',
				refId: 'REF_base',
				name: 'main',
				oid: oid,
			});
			assert.equal(ctx.writes.length, 0);
			const scope = { ...selected, expectedConnectionProof: prep.connectionProof };
			const pending = ctx.manager.writeLinkedBranch({ ...scope, ...prep.plan });
			prep.plan.base.oid = 'b'.repeat(40);
			prep.plan.issue.expectedNodeId = 'I_other';
			const created = await pending;
			assert.ok(created.ok);
			assert.equal(created.ref.oid, oid);
			assert.equal(created.linkedBranchId, link.id);
			assert.deepEqual(ctx.writes[0].variables, {
				input: { issueId: subject.id, repositoryId: destination.id, name: branch.name, oid: oid },
			});
			const listed = await ctx.manager.getLinkedBranches({ ...scope, issue: issue, limit: 1, cursor: 'start' });
			assert.ok(listed.ok);
			assert.equal(listed.connectionProof, prep.connectionProof);
			assert.deepEqual(listed.branches, [{ linkedBranchId: link.id, ref: created.ref }]);
			assert.deepEqual(ctx.reads.at(-1)?.variables, {
				owner: issue.owner,
				repo: issue.repo,
				number: issue.number,
				limit: 1,
				cursor: 'start',
			});
			const remove = await ctx.manager.prepareLinkedBranch({ ...unlink, ...scope });
			assert.ok(remove.ok && remove.plan.action === 'unlink');
			assert.equal(remove.connectionProof, prep.connectionProof);
			const removed = await ctx.manager.writeLinkedBranch({ ...scope, ...remove.plan });
			assert.ok(removed.ok);
			assert.deepEqual(removed.ref, created.ref);
			assert.equal(ctx.writes.length, 2);
			assert.match(ctx.writes[1].query, /deleteLinkedBranch\(/);
			assert.deepEqual(ctx.writes[1].variables, { input: { linkedBranchId: link.id } });
			assert.match(ctx.reads.at(-2)?.query ?? '', /^query VerifyIssueBranch/);
			assert.match(ctx.reads.at(-1)?.query ?? '', /^query GetLinkedBranches/);
		} finally {
			ctx.dispose();
		}
	});

	test('requires the selected GitHub.com connection, login and approval proof before dispatch', async () => {
		const ctx = await setup();
		try {
			const prep = await ctx.manager.prepareLinkedBranch(create);
			assert.ok(prep.ok);
			const input: LinkedBranchWriteOptions = {
				...selected,
				...prep.plan,
				expectedConnectionProof: prep.connectionProof,
			};
			for (const [override, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ connectionId: 'missing' }, 'no-connection'],
				[{ connectionId: '' }, 'invalid-input'],
				[{ expectedLogin: 'wrong' }, 'no-connection'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ expectedConnectionProof: '' }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await ctx.manager.writeLinkedBranch({ ...input, ...override }), {
					...notSent,
					reason: reason,
				});
			}

			assert.deepEqual(await ctx.manager.writeLinkedBranch(undefined as never), {
				...notSent,
				reason: 'invalid-input',
			});
			assert.deepEqual(await ctx.manager.prepareLinkedBranch(undefined as never), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.deepEqual(await ctx.manager.getLinkedBranches(undefined as never), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('returns the exact reason for changes between approval and dispatch', async () => {
		const ctx = await setup();
		try {
			const prep = await ctx.manager.prepareLinkedBranch(create);
			assert.ok(prep.ok);
			const input = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			for (const [destinationNow, reason, detail] of [
				[
					{ ...lookup.destination, base: { ...base, target: { ...base.target, oid: 'b'.repeat(40) } } },
					'conflict',
					'base-changed',
				],
				[{ ...lookup.destination, existing: { id: 'REF_other' } }, 'conflict', 'branch-exists'],
				[{ ...lookup.destination, viewerPermission: 'READ' }, 'forbidden', undefined],
				[null, 'not-found', undefined],
			] as const) {
				ctx.runtime.http.fetch = async (_url, init) =>
					Response.json({
						data: parse(init).viewer
							? { viewer: { login: 'Viewer' } }
							: { ...lookup, destination: destinationNow },
					});
				assert.deepEqual(await ctx.manager.writeLinkedBranch(input), {
					...notSent,
					reason: reason,
					...(detail && { detail: detail }),
				});
			}

			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('rechecks the host selection after preflight and withholds a receipt on retirement during dispatch', async () => {
		const ctx = await setup();
		try {
			let current = true;
			let captured: (() => boolean) | undefined;
			const prep = await ctx.manager.prepareLinkedBranch(
				create,
				() => current,
				check => {
					captured = check;
				},
			);
			assert.ok(prep.ok);
			assert.ok(captured);
			assert.equal(captured(), true);
			const input = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (url, init) => {
				const result = await read(url, init);
				if (!parse(init).viewer) {
					current = false;
				}

				return result;
			};
			assert.deepEqual(await ctx.manager.writeLinkedBranch(input, () => current), {
				...notSent,
				reason: 'no-connection',
			});
			assert.equal(ctx.writes.length, 0);
			assert.equal(captured(), false);

			ctx.runtime.http.fetch = read;
			current = true;
			const write = ctx.runtime.http.fetchMutation;
			assert.ok(write);
			ctx.runtime.http.fetchMutation = async (...args) => {
				const result = await write(...args);
				current = false;
				return result;
			};
			assert.deepEqual(await ctx.manager.writeLinkedBranch(input, () => current), {
				ok: false,
				reason: 'unknown',
				outcome: 'unconfirmed',
			});
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	for (const transport of ['fetch', 'fetchMutation'] as const) {
		test(`does not replay a lost response over ${transport}`, async () => {
			const ctx = await setup();
			try {
				const prep = await ctx.manager.prepareLinkedBranch(create);
				assert.ok(prep.ok);
				const attempts: string[] = [];
				const lose = (init: RequestInit | undefined): never => {
					attempts.push(parse(init).query);
					assert.equal(init?.redirect, 'error');
					throw new TypeError('fetch failed');
				};
				if (transport === 'fetchMutation') {
					ctx.runtime.http.fetchMutation = async (_url, init) => lose(init);
				} else {
					delete ctx.runtime.http.fetchMutation;
					const read = ctx.runtime.http.fetch;
					ctx.runtime.http.fetch = async (url, init) =>
						parse(init).query.startsWith('mutation') ? lose(init) : read(url, init);
				}

				const result = await ctx.manager.writeLinkedBranch({
					...selected,
					...prep.plan,
					expectedConnectionProof: prep.connectionProof,
				});
				assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed' });
				assert.equal(attempts.length, 1);
				assert.match(attempts[0], /createLinkedBranch\(/);
			} finally {
				ctx.dispose();
			}
		});
	}
});
