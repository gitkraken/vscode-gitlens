import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueCommentWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Org', repo: 'Planning', number: 7, expectedNodeId: 'I_7' };
const subject = {
	id: issue.expectedNodeId,
	number: issue.number,
	title: 'Issue',
	state: 'OPEN',
	url: 'https://github.com/Org/Planning/issues/7',
	locked: false,
	repository: {
		id: 'R_issue',
		name: issue.repo,
		owner: { login: issue.owner },
		isArchived: false,
		viewerPermission: 'WRITE',
	},
};
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };

type Stored = { id: string; databaseId: string; body: string; lastEditedAt: string | null; issueId: string };

function node(comment: Stored, change: object = {}) {
	return {
		__typename: 'IssueComment',
		id: comment.id,
		fullDatabaseId: comment.databaseId,
		url: `${subject.url}#issuecomment-${comment.databaseId}`,
		body: comment.body,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-02T00:00:00Z',
		lastEditedAt: comment.lastEditedAt,
		author: { login: 'Viewer' },
		issue: { id: comment.issueId },
		pullRequest: null,
		repository: { id: 'R_issue' },
		viewerDidAuthor: true,
		viewerCanUpdate: true,
		viewerCanDelete: true,
		viewerCannotUpdateReasons: [],
		...change,
	};
}

function parse(init: RequestInit | undefined) {
	assert.ok(typeof init?.body === 'string');
	const message = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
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
	const comments = new Map<string, Stored>([
		['IC_1', { id: 'IC_1', databaseId: '9001', body: 'first  \r\n', lastEditedAt: null, issueId: 'I_7' }],
		['IC_other', { id: 'IC_other', databaseId: '9002', body: 'elsewhere', lastEditedAt: null, issueId: 'I_8' }],
	]);
	const overrides = new Map<string, object>();
	const reads: { query: string; variables: Record<string, unknown> }[] = [];
	const writes: typeof reads = [];
	const rest: string[] = [];
	runtime.http.fetch = async (url, init) => {
		const target = String(url);
		if (target.startsWith('https://api.github.com/repos/')) {
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer chosen');
			assert.equal(init?.redirect, 'error');
			rest.push(target);
			const databaseId = target.split('/').at(-1);
			const found = [...comments.values()].find(c => c.databaseId === databaseId);
			return found == null
				? Response.json({ message: 'Not Found' }, { status: 404 })
				: Response.json({ id: Number(found.databaseId), node_id: found.id });
		}

		assert.equal(target, 'https://api.github.com/graphql');
		const message = parse(init);
		reads.push(message);
		if (message.viewer) return Response.json({ data: { viewer: { login: 'Viewer' } } });
		if (message.query.startsWith('query GetIssueComments')) {
			const nodes = [...comments.values()].filter(c => c.issueId === 'I_7').map(c => node(c));
			return Response.json({
				data: {
					repository: {
						issue: {
							...subject,
							comments: {
								totalCount: nodes.length,
								nodes: nodes,
								pageInfo: { hasNextPage: false, endCursor: nodes.length ? 'last' : null },
							},
						},
					},
				},
			});
		}

		if (message.query.startsWith('query GetIssueCommentTarget')) {
			return Response.json({ data: { repository: { issue: subject } } });
		}

		assert.match(message.query, /^query GetIssueComment\(/);
		const id = String(message.variables.commentId);
		const stored = comments.get(id);
		if (stored == null) {
			return Response.json({
				data: { repository: { issue: subject }, comment: null },
				errors: [{ type: 'NOT_FOUND', path: ['comment'], message: 'Could not resolve to a node' }],
			});
		}

		return Response.json({
			data: { repository: { issue: subject }, comment: node(stored, overrides.get(id)) },
		});
	};
	runtime.http.fetchMutation = async (_url, init, intent) => {
		const message = parse(init);
		writes.push(message);
		assert.equal(intent, 'mutation');
		assert.equal(init.redirect, 'error');
		if (message.query.includes('addComment(')) {
			const body = String(message.variables.body);
			comments.set('IC_new', {
				id: 'IC_new',
				databaseId: '9003',
				body: body,
				lastEditedAt: null,
				issueId: 'I_7',
			});
			return Response.json({
				data: {
					addComment: {
						subject: { __typename: 'Issue', id: message.variables.issueId },
						commentEdge: { node: { id: 'IC_new' } },
					},
				},
			});
		}

		const id = String(message.variables.issueCommentId);
		const stored = comments.get(id);
		assert.ok(stored);
		if (message.query.includes('updateIssueComment(')) {
			stored.body = String(message.variables.body);
			stored.lastEditedAt = '2026-03-01T00:00:00Z';
			return Response.json({ data: { updateIssueComment: { issueComment: { id: id, body: stored.body } } } });
		}

		assert.match(message.query, /deleteIssueComment\(/);
		comments.delete(id);
		return Response.json({ data: { deleteIssueComment: { clientMutationId: null } } });
	};
	return {
		runtime: runtime,
		manager: manager,
		comments: comments,
		overrides: overrides,
		reads: reads,
		writes: writes,
		rest: rest,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue comments', () => {
	test('creates, edits and deletes one comment with a single mutation each and a separate read-back', async () => {
		const ctx = await setup();
		try {
			const listed = await ctx.manager.getIssueComments({ ...selected, issue: issue, limit: 10 });
			assert.ok(listed.ok);
			assert.ok(listed.connectionProof);
			assert.deepEqual(
				listed.comments.map(c => [c.nodeId, c.databaseId, c.body, c.viewerCanDelete]),
				[['IC_1', '9001', 'first  \r\n', true]],
			);
			const scope = { ...selected, expectedConnectionProof: listed.connectionProof };

			const body = '  **new**\r\n<!-- kept -->  \n';
			const add = await ctx.manager.prepareIssueComment({ ...scope, action: 'create', issue: issue, body: body });
			assert.ok(add.ok && add.action === 'create');
			assert.equal(add.connectionProof, listed.connectionProof);
			assert.equal(ctx.writes.length, 0);
			const pending = ctx.manager.writeIssueComment({ ...scope, ...add.plan });
			add.plan.body = 'changed after the call';
			add.plan.issue.expectedNodeId = 'I_other';
			const created = await pending;
			assert.ok(created.ok && created.action === 'create');
			assert.equal(created.comment.body, body);
			assert.equal(created.comment.databaseId, '9003');
			assert.deepEqual(ctx.writes[0].variables, { issueId: 'I_7', body: body });
			assert.match(ctx.reads.at(-1)?.query ?? '', /^query GetIssueComment\(/);
			assert.equal(ctx.reads.at(-1)?.variables.commentId, 'IC_new');

			const change = await ctx.manager.prepareIssueComment({
				...scope,
				action: 'edit',
				issue: issue,
				databaseId: '9003',
				body: 'edited',
			});
			assert.ok(change.ok && change.action === 'edit');
			assert.deepEqual(ctx.rest, ['https://api.github.com/repos/Org/Planning/issues/comments/9003']);
			assert.deepEqual(change.plan.comment, {
				nodeId: 'IC_new',
				databaseId: '9003',
				body: body,
				lastEditedAt: null,
			});
			const edited = await ctx.manager.writeIssueComment({ ...scope, ...change.plan });
			assert.ok(edited.ok && edited.action === 'edit');
			assert.equal(edited.comment.body, 'edited');
			assert.deepEqual(ctx.writes[1].variables, { issueCommentId: 'IC_new', body: 'edited' });

			const remove = await ctx.manager.prepareIssueComment({
				...scope,
				action: 'delete',
				issue: issue,
				commentId: 'IC_new',
			});
			assert.ok(remove.ok && remove.action === 'delete');
			assert.equal(remove.comment.body, 'edited');
			const removed = await ctx.manager.writeIssueComment({ ...scope, ...remove.plan });
			assert.deepEqual(removed.ok && removed.comment, { nodeId: 'IC_new', databaseId: '9003' });
			assert.equal(ctx.writes.length, 3);
			assert.deepEqual(ctx.writes[2].variables, { issueCommentId: 'IC_new' });
			assert.equal(ctx.reads.at(-1)?.variables.commentId, 'IC_new');

			const gone = await ctx.manager.getIssueComment({ ...scope, issue: issue, commentId: 'IC_new' });
			assert.ok(gone.ok);
			assert.equal(gone.comment, null);
			assert.deepEqual(await ctx.manager.writeIssueComment({ ...scope, ...remove.plan }), {
				...notSent,
				reason: 'not-found',
				detail: 'comment-not-found',
			});
			assert.equal(ctx.writes.length, 3);
		} finally {
			ctx.dispose();
		}
	});

	test('refuses another issue, a pull request conversation, a review comment and a comment changed after approval', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			assert.deepEqual(
				await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_other' }),
				{ ok: false, reason: 'conflict', detail: 'comment-mismatch' },
			);
			assert.deepEqual(
				await ctx.manager.prepareIssueComment({ ...target, action: 'edit', databaseId: '9002', body: 'x' }),
				{ ok: false, reason: 'conflict', detail: 'comment-mismatch' },
			);

			const prep = await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_1' });
			assert.ok(prep.ok && prep.action === 'delete');
			const input = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			for (const [override, reason, detail] of [
				[{ pullRequest: { id: 'PR_7' } }, 'unsupported', 'pull-request'],
				[{ __typename: 'PullRequestReviewComment' }, 'invalid-input', 'not-issue-comment'],
				[{ issue: { id: 'I_8' } }, 'conflict', 'comment-mismatch'],
				[{ body: 'edited by someone else' }, 'conflict', 'comment-changed'],
				[{ lastEditedAt: '2026-02-01T00:00:00Z' }, 'conflict', 'comment-changed'],
				[{ viewerCanDelete: false, viewerCannotUpdateReasons: ['LOCKED'] }, 'forbidden', 'locked'],
				[{ viewerCanDelete: false, viewerCannotUpdateReasons: [] }, 'forbidden', 'not-permitted'],
			] as const) {
				ctx.overrides.set('IC_1', override);
				assert.deepEqual(await ctx.manager.writeIssueComment(input), {
					...notSent,
					reason: reason,
					detail: detail,
				});
				const again = await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_1' });
				if (detail === 'comment-changed') {
					assert.ok(again.ok);
				} else {
					assert.deepEqual(again, { ok: false, reason: reason, detail: detail });
				}
			}

			ctx.overrides.clear();
			for (const body of ['', ' \n\u00a0', 'a\ud83d', 'a'.repeat(262_145)]) {
				const result = await ctx.manager.prepareIssueComment({ ...target, action: 'create', body: body });
				assert.equal(result.ok, false);
				assert.equal(!result.ok && result.reason, 'invalid-input');
			}

			assert.equal(ctx.writes.length, 0);
			assert.equal(ctx.comments.size, 2);
		} finally {
			ctx.dispose();
		}
	});

	test('requires the selected GitHub.com connection, login and approval proof before dispatch', async () => {
		const ctx = await setup();
		try {
			const prep = await ctx.manager.prepareIssueComment({
				...selected,
				action: 'delete',
				issue: issue,
				commentId: 'IC_1',
			});
			assert.ok(prep.ok && prep.action === 'delete');
			const input: IssueCommentWriteOptions = {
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
				assert.deepEqual(await ctx.manager.writeIssueComment({ ...input, ...override }), {
					...notSent,
					reason: reason,
				});
			}

			assert.deepEqual(await ctx.manager.writeIssueComment(undefined as never), {
				...notSent,
				reason: 'invalid-input',
			});
			for (const read of [
				ctx.manager.prepareIssueComment(undefined as never),
				ctx.manager.getIssueComments(undefined as never),
				ctx.manager.getIssueComment(undefined as never),
			]) {
				assert.deepEqual(await read, { ok: false, reason: 'invalid-input' });
			}

			assert.equal(ctx.writes.length, 0);
			assert.ok(ctx.comments.has('IC_1'));
		} finally {
			ctx.dispose();
		}
	});

	test('rechecks the host selection after preflight and withholds a receipt on retirement during dispatch', async () => {
		const ctx = await setup();
		try {
			let current = true;
			let captured: (() => boolean) | undefined;
			const prep = await ctx.manager.prepareIssueComment(
				{ ...selected, action: 'delete', issue: issue, commentId: 'IC_1' },
				() => current,
				check => {
					captured = check;
				},
			);
			assert.ok(prep.ok && prep.action === 'delete');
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
			assert.deepEqual(await ctx.manager.writeIssueComment(input, () => current), {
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
			assert.deepEqual(await ctx.manager.writeIssueComment(input, () => current), {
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
		for (const action of ['create', 'edit', 'delete'] as const) {
			test(`does not replay a lost ${action} response over ${transport}`, async () => {
				const ctx = await setup();
				try {
					const target = { ...selected, issue: issue };
					const prep = await ctx.manager.prepareIssueComment(
						action === 'create'
							? { ...target, action: action, body: 'once' }
							: action === 'edit'
								? { ...target, action: action, commentId: 'IC_1', body: 'once' }
								: { ...target, action: action, commentId: 'IC_1' },
					);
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
							typeof init?.body === 'string' && parse(init).query.startsWith('mutation')
								? lose(init)
								: read(url, init);
					}

					const result = await ctx.manager.writeIssueComment({
						...selected,
						...prep.plan,
						expectedConnectionProof: prep.connectionProof,
					});
					assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed' });
					assert.equal(attempts.length, 1);
				} finally {
					ctx.dispose();
				}
			});
		}
	}

	test('reports unconfirmed with the comment ID when the read-back contradicts the write', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_1' });
			assert.ok(prep.ok && prep.action === 'delete');
			const write = ctx.runtime.http.fetchMutation;
			assert.ok(write);
			ctx.runtime.http.fetchMutation = async (...args) => {
				const result = await write(...args);
				ctx.comments.set('IC_1', {
					id: 'IC_1',
					databaseId: '9001',
					body: 'first  \r\n',
					lastEditedAt: null,
					issueId: 'I_7',
				});
				return result;
			};
			assert.deepEqual(
				await ctx.manager.writeIssueComment({
					...selected,
					...prep.plan,
					expectedConnectionProof: prep.connectionProof,
				}),
				{ ok: false, reason: 'unknown', outcome: 'unconfirmed', commentId: 'IC_1' },
			);
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});
});
