import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueReactionWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Corp', repo: 'planning', number: 7 };
const target = { ...selected, issue: issue, comment: null };
const add = { ...target, action: 'add', content: 'heart' } as const;
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };
const unconfirmed = { ok: false, reason: 'unknown', outcome: 'unconfirmed' };
const repository = { id: 'R_1', owner: { login: issue.owner }, name: issue.repo };
const url = 'https://github.com/Corp/planning/issues/7';
const viewer = { id: 'U_1', login: 'Viewer' };
const types = ['THUMBS_UP', 'THUMBS_DOWN', 'LAUGH', 'HOORAY', 'CONFUSED', 'HEART', 'ROCKET', 'EYES'];

function parse(init: RequestInit | undefined) {
	assert.ok(typeof init?.body === 'string');
	const message = JSON.parse(init.body) as { query: string; variables: Record<string, string> };
	const login = message.query.startsWith('query WriteViewer');
	assert.equal(new Headers(init.headers).get('authorization'), login ? 'token chosen' : 'Bearer chosen');
	return { ...message, login: login };
}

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
	await store('selected', 'chosen');
	const manager = createIntegrationManager(runtime);
	const mine = new Set<string>();
	const writes: string[] = [];
	const state = {
		allowed: true,
		issueId: 'I_7',
		repositoryId: 'R_1',
		commentParent: 'I_7',
		kind: 'IssueComment',
		viewerId: viewer.id,
		pr: false,
		calls: 0,
	};
	const groups = (id: string) => ({
		viewerCanReact: state.allowed,
		reactionGroups: types.map(content => ({
			content: content,
			viewerHasReacted: mine.has(id) && content === 'HEART',
			reactors: { totalCount: content === 'HEART' ? 1 + Number(mine.has(id)) : 0 },
		})),
	});
	runtime.http.fetch = async (endpoint, init) => {
		state.calls++;
		if (String(endpoint).endsWith('/issues/comments/9001')) {
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer chosen');
			assert.equal(init?.redirect, 'error');
			return Response.json({ id: 9001, node_id: 'IC_1' });
		}

		assert.equal(String(endpoint), 'https://api.github.com/graphql');
		const message = parse(init);
		if (message.login) return Response.json({ data: { viewer: { login: viewer.login } } });

		assert.match(message.query, /^query GetIssue(Comment)?Reactions/);
		const subject = {
			id: state.issueId,
			number: issue.number,
			title: 'Issue',
			state: 'OPEN',
			url: url,
			repository: { ...repository, id: state.repositoryId },
			...groups(state.issueId),
		};
		const comment =
			message.variables.commentId === 'IC_1'
				? {
						__typename: state.kind,
						id: 'IC_1',
						fullDatabaseId: '9001',
						url: `${url}#issuecomment-9001`,
						issue: { id: state.commentParent },
						pullRequest: state.pr ? { id: 'PR_1' } : null,
						repository: { id: state.repositoryId },
						...groups('IC_1'),
					}
				: null;
		return Response.json({
			data: { viewer: { ...viewer, id: state.viewerId }, repository: { issue: subject }, comment: comment },
		});
	};
	runtime.http.fetchMutation = async (_endpoint, init, intent) => {
		const { query, variables } = parse(init);
		assert.equal(intent, 'mutation');
		assert.equal(init.redirect, 'error');
		const id = variables.subjectId;
		assert.ok(id === 'IC_1' || id === 'I_7');
		assert.deepEqual(variables, { subjectId: id, content: 'HEART' });
		const field = query.includes('addReaction(') ? 'addReaction' : 'removeReaction';
		assert.ok(query.includes(`${field}(`));
		writes.push(`${field}:${id}`);
		if (field === 'addReaction') {
			mine.add(id);
		} else {
			mine.delete(id);
		}
		return Response.json({
			data: {
				[field]: {
					subject: { __typename: id === 'I_7' ? 'Issue' : 'IssueComment', id: id },
					reaction: { content: 'HEART', user: { id: viewer.id } },
				},
			},
		});
	};

	async function prepare(
		comment: { databaseId: string } | null = null,
		action: 'add' | 'remove' = 'add',
	): Promise<IssueReactionWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueReaction(
			{ ...add, comment: comment, action: action },
			undefined,
			undefined,
			value => {
				proof = value;
			},
		);
		assert.ok(result.ok);
		assert.ok(proof);
		assert.ok(!JSON.stringify(result).includes(proof));
		return { ...selected, ...result.plan, expectedConnectionProof: proof };
	}

	return {
		runtime: runtime,
		manager: manager,
		prepare: prepare,
		store: store,
		state: state,
		mine: mine,
		writes: writes,
		dispose: function () {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue reactions', () => {
	test('reads viewer state separately and changes only the selected issue or comment', async () => {
		const ctx = await setup();
		try {
			for (const comment of [null, { databaseId: '9001' }]) {
				const id = comment == null ? 'I_7' : 'IC_1';
				const read = await ctx.manager.getIssueReactions({ ...target, comment: comment });
				assert.ok(read.ok);
				assert.equal(read.viewer.nodeId, viewer.id);
				assert.equal(read.viewerCanReact, true);
				assert.equal(read.counts.heart, 1);
				assert.deepEqual(read.viewerReactions, []);
				assert.equal('connectionProof' in read, false);

				const input = await ctx.prepare(comment);
				assert.equal(input.comment?.nodeId ?? input.issue.expectedNodeId, id);
				const result = await ctx.manager.writeIssueReaction(input);
				assert.ok(result.ok);
				assert.equal(result.counts.heart, 2);
				assert.deepEqual(result.viewerReactions, ['heart']);
				assert.equal(result.unchanged, false);
				assert.ok(!JSON.stringify(result).includes(input.expectedConnectionProof));
				const removed = await ctx.manager.writeIssueReaction(await ctx.prepare(comment, 'remove'));
				assert.ok(removed.ok);
				assert.equal(removed.counts.heart, 1);
				assert.deepEqual(removed.viewerReactions, []);
			}
			assert.deepEqual(ctx.writes, [
				'addReaction:I_7',
				'removeReaction:I_7',
				'addReaction:IC_1',
				'removeReaction:IC_1',
			]);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects malformed or uncloneable requests before viewer lookup', async () => {
		const ctx = await setup();
		try {
			const valid = await ctx.prepare();
			const before = ctx.state.calls;
			for (const change of [
				{ issue: { ...issue, repo: '..' } },
				{ issue: { ...issue, number: 0 } },
				{ comment: undefined },
				{ comment: { databaseId: '01' } },
				{ comment: { databaseId: '1', commentId: 'IC_1' } },
				{ comment: { commentId: ' ' } },
				{ expectedConnectionProof: '' },
				{ unexpected: () => false },
			]) {
				assert.deepEqual(await ctx.manager.getIssueReactions({ ...target, ...change } as never), {
					ok: false,
					reason: 'invalid-input',
				});
			}
			for (const change of [
				{ action: 'toggle' },
				{ content: '🔥' },
				{ content: 'HEART' },
				{ expectedLogin: undefined },
			]) {
				assert.deepEqual(await ctx.manager.prepareIssueReaction({ ...add, ...change } as never), {
					ok: false,
					reason: 'invalid-input',
				});
				assert.deepEqual(await ctx.manager.writeIssueReaction({ ...valid, ...change } as never), {
					...notSent,
					reason: 'invalid-input',
				});
			}
			for (const change of [
				{ issue: issue },
				{ viewerId: '' },
				{ issueRepositoryId: '' },
				{ expectedConnectionProof: ' ' },
				{ comment: { nodeId: 'IC_1', databaseId: '0' } },
				{ comment: undefined },
				{ unexpected: () => false },
			]) {
				assert.deepEqual(await ctx.manager.writeIssueReaction({ ...valid, ...change } as never), {
					...notSent,
					reason: 'invalid-input',
				});
			}
			assert.equal(ctx.state.calls, before);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('pins the account, host, credential generation and viewer', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			for (const [change, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ connectionId: 'missing' }, 'no-connection'],
				[{ expectedLogin: 'different' }, 'no-connection'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ viewerId: 'U_2' }, 'conflict'],
			] as const) {
				assert.deepEqual(await ctx.manager.writeIssueReaction({ ...input, ...change }), {
					...notSent,
					reason: reason,
				});
			}
			await ctx.store('selected', 'rotated');
			const before = ctx.state.calls;
			assert.deepEqual(await ctx.manager.writeIssueReaction(input), { ...notSent, reason: 'no-connection' });
			assert.equal(ctx.state.calls, before);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects moved or inaccessible targets and excludes pull request conversations and reviews', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare({ databaseId: '9001' });
			for (const [change, reason] of [
				[{ issueId: 'I_8' }, 'conflict'],
				[{ repositoryId: 'R_2' }, 'conflict'],
				[{ commentParent: 'I_8' }, 'conflict'],
				[{ pr: true }, 'unsupported'],
				[{ kind: 'PullRequestReviewComment' }, 'unsupported'],
				[{ allowed: false }, 'forbidden'],
			] as const) {
				const previous = { ...ctx.state };
				Object.assign(ctx.state, change);
				const result = await ctx.manager.writeIssueReaction(input);
				assert.ok(!result.ok);
				assert.equal(result.reason, reason);
				assert.equal(result.mutationDispatched, false);
				Object.assign(ctx.state, previous);
			}
			assert.deepEqual(
				await ctx.manager.writeIssueReaction({ ...input, comment: { nodeId: 'gone', databaseId: '99' } }),
				{
					...notSent,
					reason: 'not-found',
					detail: 'comment-not-found',
				},
			);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('sanitizes credential storage failures during selection after sign-in', async () => {
		const ctx = await setup(true);
		try {
			const input = await ctx.prepare();
			ctx.runtime.storage.getSecret = async () => {
				throw new Error('private storage detail');
			};
			const failure = { ok: false, reason: 'unknown' };
			assert.deepEqual(await ctx.manager.getIssueReactions(target), failure);
			assert.deepEqual(await ctx.manager.prepareIssueReaction(add), failure);
			assert.deepEqual(await ctx.manager.writeIssueReaction(input), { ...failure, ...notSent });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('never toggles a reaction that changed during approval', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			ctx.mine.add('I_7');
			const added = await ctx.manager.writeIssueReaction(input);
			assert.ok(added.ok && added.unchanged);
			const removal = await ctx.prepare(null, 'remove');
			ctx.mine.delete('I_7');
			const removed = await ctx.manager.writeIssueReaction(removal);
			assert.ok(removed.ok && removed.unchanged);
			assert.equal(removed.counts.heart, 1);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('withholds the proof when the host retires during preparation', async () => {
		const ctx = await setup();
		try {
			let current = true;
			let captured = false;
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (endpoint, init) => {
				const result = await read(endpoint, init);
				if (!parse(init).login) {
					current = false;
				}
				return result;
			};
			const result = await ctx.manager.prepareIssueReaction(
				add,
				() => current,
				undefined,
				() => {
					captured = true;
				},
			);
			assert.deepEqual(result, { ok: false, reason: 'no-connection' });
			assert.equal(current, false);
			assert.equal(captured, false);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('stops a retired host before dispatch and invalidates the captured currency', async () => {
		const ctx = await setup();
		try {
			let current = true;
			let captured: (() => boolean) | undefined;
			const input = await ctx.prepare();
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (endpoint, init) => {
				const result = await read(endpoint, init);
				if (!parse(init).login) {
					current = false;
				}
				return result;
			};
			const result = await ctx.manager.writeIssueReaction(
				input,
				() => current,
				check => {
					captured = check;
				},
			);
			assert.deepEqual(result, { ...notSent, reason: 'no-connection' });
			assert.equal(captured?.(), false);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	for (const scenario of ['lost response', 'failed read-back', 'stale read-back', 'retired host'] as const) {
		test(`does not confirm or retry after ${scenario}`, async () => {
			const ctx = await setup();
			try {
				const input = await ctx.prepare();
				let current = true;
				const send = ctx.runtime.http.fetchMutation;
				assert.ok(send);
				ctx.runtime.http.fetchMutation = async (...args) => {
					const response = await send(...args);
					switch (scenario) {
						case 'lost response':
							throw new Error('chosen private message');
						case 'failed read-back':
							ctx.runtime.http.fetch = async () =>
								Response.json({ message: 'chosen private message' }, { status: 502 });
							break;
						case 'stale read-back':
							ctx.mine.clear();
							break;
						case 'retired host':
							current = false;
							break;
					}
					return response;
				};
				assert.deepEqual(await ctx.manager.writeIssueReaction(input, () => current), unconfirmed);
				assert.deepEqual(ctx.writes, ['addReaction:I_7']);
			} finally {
				ctx.dispose();
			}
		});
	}
});
