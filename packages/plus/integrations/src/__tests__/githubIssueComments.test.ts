import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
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
const invalid = { ok: false, reason: 'invalid-input' };

function without(value: object, key: string): Record<string, unknown> {
	return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
}

type Stored = { id: string; databaseId: string; body: string; lastEditedAt: string | null; issueId: string };

function node(comment: Stored, url: string, change: object = {}) {
	return {
		__typename: 'IssueComment',
		id: comment.id,
		fullDatabaseId: comment.databaseId,
		url: `${url}#issuecomment-${comment.databaseId}`,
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

async function setup(origin?: string) {
	const providerId = origin == null ? selected.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const domain = origin == null ? 'github.com' : new URL(origin).host;
	const graph = origin == null ? 'https://api.github.com/graphql' : `${origin}/api/graphql`;
	const restBase = origin == null ? 'https://api.github.com' : `${origin}/api/v3`;
	const issueSubject = { ...subject, url: origin == null ? subject.url : `${origin}/Org/Planning/issues/7` };
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const [id, token] of [
		['primary', 'other'],
		['selected', 'chosen'],
	]) {
		await configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: domain,
			baseUrl: origin,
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
	const calls = { total: 0 };
	runtime.http.fetch = async (url, init) => {
		calls.total++;
		if (origin != null) {
			assert.equal(init?.redirect, 'error');
		}

		const target = String(url);
		if (target.startsWith(`${restBase}/repos/`)) {
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer chosen');
			assert.equal(init?.redirect, 'error');
			rest.push(target);
			const databaseId = target.split('/').at(-1);
			const found = [...comments.values()].find(c => c.databaseId === databaseId);
			return found == null
				? Response.json({ message: 'Not Found' }, { status: 404 })
				: Response.json({ id: Number(found.databaseId), node_id: found.id });
		}

		assert.equal(target, graph);
		const message = parse(init);
		reads.push(message);
		if (message.viewer) return Response.json({ data: { viewer: { login: 'Viewer' } } });
		if (message.query.startsWith('query GetIssueComments')) {
			const nodes = [...comments.values()].filter(c => c.issueId === 'I_7').map(c => node(c, issueSubject.url));
			return Response.json({
				data: {
					repository: {
						issue: {
							...issueSubject,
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
			return Response.json({ data: { repository: { issue: issueSubject } } });
		}

		assert.match(message.query, /^query GetIssueComment\(/);
		const id = String(message.variables.commentId);
		const stored = comments.get(id);
		if (stored == null) {
			return Response.json({
				data: { repository: { issue: issueSubject }, comment: null },
				errors: [{ type: 'NOT_FOUND', path: ['comment'], message: 'Could not resolve to a node' }],
			});
		}

		return Response.json({
			data: { repository: { issue: issueSubject }, comment: node(stored, issueSubject.url, overrides.get(id)) },
		});
	};
	runtime.http.fetchMutation = async (url, init, intent) => {
		calls.total++;
		assert.equal(String(url), graph);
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
		configured: configured,
		calls: calls,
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
			const paged = { ...scope, issue: { ...issue }, limit: 1, cursor: 'start' };
			const page = ctx.manager.getIssueComments(paged);
			paged.issue.number = 8;
			paged.cursor = 'moved';
			paged.limit = 50;
			assert.ok((await page).ok);
			assert.deepEqual(ctx.reads.at(-1)?.variables, {
				owner: issue.owner,
				repo: issue.repo,
				number: issue.number,
				limit: 1,
				cursor: 'start',
			});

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

			const request = {
				...scope,
				action: 'edit' as const,
				issue: { ...issue },
				databaseId: '9003',
				body: 'edited',
			};
			const preparing = ctx.manager.prepareIssueComment(request);
			request.issue.number = 8;
			request.databaseId = '9001';
			request.body = 'retargeted';
			const change = await preparing;
			assert.ok(change.ok && change.action === 'edit');
			assert.equal(change.plan.body, 'edited');
			assert.equal(change.plan.issue.number, issue.number);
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

			const lookup = { ...scope, issue: { ...issue }, commentId: 'IC_new' };
			const reading = ctx.manager.getIssueComment(lookup);
			lookup.issue.number = 8;
			lookup.commentId = 'IC_1';
			const gone = await reading;
			assert.ok(gone.ok);
			assert.equal(gone.comment, null);
			assert.equal(ctx.reads.at(-1)?.variables.number, issue.number);
			assert.equal(ctx.reads.at(-1)?.variables.commentId, 'IC_new');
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
			const before = ctx.calls.total;
			assert.deepEqual(
				await ctx.manager.writeIssueComment({ ...input, installationOrigin: 'https://ghe.example.test' }),
				{ ...notSent, reason: 'invalid-input' },
			);
			assert.equal(ctx.calls.total, before);

			for (const [override, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'invalid-input'],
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
			let capturedOnWrite: (() => boolean) | undefined;
			assert.deepEqual(
				await ctx.manager.writeIssueComment(
					input,
					() => current,
					check => {
						capturedOnWrite = check;
					},
				),
				{ ...notSent, reason: 'no-connection' },
			);
			assert.equal(ctx.writes.length, 0);
			assert.equal(captured(), false);
			assert.ok(capturedOnWrite);
			assert.equal(capturedOnWrite(), false);
			current = true;
			assert.equal(capturedOnWrite(), true);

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

			const original: Stored = {
				id: 'IC_1',
				databaseId: '9001',
				body: 'first  \r\n',
				lastEditedAt: null,
				issueId: 'I_7',
			};
			const isCurrent = () => current;
			const afterRetirement =
				(readBack: 'fails' | 'contradicts'): typeof read =>
				async (url, init) => {
					if (current || (typeof init?.body === 'string' && parse(init).viewer)) return read(url, init);
					if (readBack === 'fails') throw new TypeError('fetch failed');

					return Response.json({
						data: { repository: { issue: subject }, comment: node(original, subject.url) },
					});
				};
			for (const readBack of ['fails', 'contradicts'] as const) {
				ctx.comments.set('IC_1', { ...original });
				ctx.runtime.http.fetch = read;
				current = true;
				const again = await ctx.manager.prepareIssueComment({
					...selected,
					action: 'delete',
					issue: issue,
					commentId: 'IC_1',
				});
				assert.ok(again.ok && again.action === 'delete');
				const sent: number = ctx.writes.length;
				ctx.runtime.http.fetch = afterRetirement(readBack);
				const result = await ctx.manager.writeIssueComment(
					{ ...selected, ...again.plan, expectedConnectionProof: again.connectionProof },
					isCurrent,
				);
				assert.equal(result.ok, false);
				assert.equal(!result.ok && result.reason, 'unknown');
				assert.equal(!result.ok && result.outcome, 'unconfirmed');
				assert.equal(ctx.writes.length, sent + 1);
			}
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
					const attempts: { operation?: string; redirect?: string; intent?: string }[] = [];
					const lose = (init: RequestInit | undefined, intent?: string): never => {
						attempts.push({
							operation: /(addComment|updateIssueComment|deleteIssueComment)\(/.exec(
								parse(init).query,
							)?.[1],
							redirect: init?.redirect,
							intent: intent,
						});
						throw new TypeError('fetch failed');
					};
					if (transport === 'fetchMutation') {
						ctx.runtime.http.fetchMutation = async (_url, init, intent) => lose(init, intent);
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
					assert.deepEqual(attempts, [
						{
							operation: {
								create: 'addComment',
								edit: 'updateIssueComment',
								delete: 'deleteIssueComment',
							}[action],
							redirect: 'error',
							intent: transport === 'fetchMutation' ? 'mutation' : undefined,
						},
					]);
					assert.equal(ctx.comments.get('IC_1')?.body, 'first  \r\n');
					assert.equal(ctx.comments.size, 2);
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

	test('refuses a malformed request before any request, even with a valid identity and proof', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueComment({
				...target,
				action: 'edit',
				commentId: 'IC_1',
				body: 'approved',
			});
			assert.ok(prep.ok && prep.action === 'edit');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const before = ctx.calls.total;
			const write = (input: unknown) => ctx.manager.writeIssueComment(input as never);
			for (const input of [
				without(approved, 'body'),
				{ ...approved, body: undefined },
				{ ...approved, body: null },
				{ ...approved, body: 7 },
				{ ...approved, body: () => 'never' },
				without(approved, 'comment'),
				{ ...approved, comment: { ...approved.comment, nodeId: '' } },
				{ ...approved, comment: without(approved.comment, 'lastEditedAt') },
				{ ...approved, comment: { ...approved.comment, databaseId: '' } },
				{ ...approved, comment: without(approved.comment, 'databaseId') },
				{ ...approved, comment: { ...approved.comment, body: undefined } },
				{ ...approved, issue: { ...approved.issue, number: 2_147_483_648 } },
				without(approved, 'issueRepositoryId'),
				without(approved, 'action'),
				{ ...approved, action: 'purge' },
				without(approved, 'issue'),
				{ ...approved, issue: without(approved.issue, 'expectedNodeId') },
				{ ...approved, issue: { ...approved.issue, owner: '..' } },
				{ ...approved, issue: { ...approved.issue, number: 0 } },
				without(approved, 'expectedLogin'),
				without(approved, 'expectedConnectionProof'),
				{ ...approved, action: 'create', body: undefined },
				{ ...approved, action: 'delete', comment: undefined },
				undefined,
				null,
			]) {
				assert.deepEqual(await write(input), { ...notSent, reason: 'invalid-input' }, JSON.stringify(input));
			}

			for (const [body, detail] of [
				[' \n\u00a0', 'body-blank'],
				['a\ud83d', 'body-malformed'],
				['a'.repeat(262_145), 'body-too-long'],
				[`${'\u{1F600}'.repeat(65_536)}a`, 'body-too-long'],
			]) {
				assert.deepEqual(await write({ ...approved, body: body }), {
					...notSent,
					reason: 'invalid-input',
					detail: detail,
				});
			}

			const remove = { ...target, action: 'delete', commentId: 'IC_1' };
			for (const pending of [
				ctx.manager.getIssueComments(undefined as never),
				ctx.manager.getIssueComments(without(target, 'issue') as never),
				ctx.manager.getIssueComments({ ...target, limit: 0 }),
				ctx.manager.getIssueComments({ ...target, limit: 101 }),
				ctx.manager.getIssueComments({ ...target, limit: 1.5 }),
				ctx.manager.getIssueComments({ ...target, cursor: '' }),
				ctx.manager.getIssueComments({ ...target, issue: { ...issue, number: 0 } }),
				ctx.manager.getIssueComments({ ...target, issue: { ...issue, number: 2_147_483_648 } }),
				ctx.manager.getIssueComments({ ...target, issue: { ...issue, repo: 'a/b' } }),
				ctx.manager.getIssueComment(undefined as never),
				ctx.manager.getIssueComment(target as never),
				ctx.manager.getIssueComment({ ...target, commentId: 'IC_1', databaseId: '9001' } as never),
				ctx.manager.getIssueComment({ ...target, databaseId: '09' }),
				ctx.manager.getIssueComment({ ...target, commentId: '' }),
				ctx.manager.prepareIssueComment(undefined as never),
				ctx.manager.prepareIssueComment({ ...target, action: 'edit', commentId: 'IC_1' } as never),
				ctx.manager.prepareIssueComment({ ...target, action: 'create' } as never),
				ctx.manager.prepareIssueComment({ ...target, action: 'delete' } as never),
				ctx.manager.prepareIssueComment({ ...remove, action: 'purge' } as never),
				ctx.manager.prepareIssueComment(without(remove, 'expectedLogin') as never),
				ctx.manager.prepareIssueComment(without(remove, 'issue') as never),
				ctx.manager.prepareIssueComment({ ...remove, body: () => 'never' } as never),
			]) {
				assert.deepEqual(await pending, invalid);
			}

			const tainted = await write(undefined);
			Object.assign(tainted, { ok: true, reason: 'conflict', detail: 'comment-changed', commentId: 'IC_1' });
			const first = await ctx.manager.getIssueComments(undefined as never);
			Object.assign(first, { ok: true, detail: 'archived' });
			const blank = await write({ ...approved, body: ' ' });
			Object.assign(blank, { detail: 'locked' });
			assert.deepEqual(await write(undefined), { ...notSent, reason: 'invalid-input' });
			assert.deepEqual(await ctx.manager.getIssueComments(undefined as never), invalid);
			assert.deepEqual(await ctx.manager.getIssueComment(undefined as never), invalid);
			assert.deepEqual(await ctx.manager.prepareIssueComment(undefined as never), invalid);
			assert.deepEqual(await write({ ...approved, body: ' ' }), {
				...notSent,
				reason: 'invalid-input',
				detail: 'body-blank',
			});

			assert.equal(ctx.calls.total, before);
			assert.equal(ctx.comments.get('IC_1')?.body, 'first  \r\n');
		} finally {
			ctx.dispose();
		}
	});

	test('accepts the largest page and body, and binds reads to the proof and the host session', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const widest = await ctx.manager.getIssueComments({ ...target, limit: 100 });
			assert.ok(widest.ok);
			assert.equal(ctx.reads.at(-1)?.variables.limit, 100);
			const largest = '\u{1F600}'.repeat(65_536);
			const add = await ctx.manager.prepareIssueComment({ ...target, action: 'create', body: largest });
			assert.ok(add.ok && add.action === 'create');
			assert.equal(add.plan.body, largest);

			const disconnected = { ok: false, reason: 'no-connection' };
			const lookup = { ...target, commentId: 'IC_1' };
			const remove = { ...lookup, action: 'delete' as const };
			let before = ctx.calls.total;
			const stale = { expectedConnectionProof: 'stale' };
			assert.deepEqual(await ctx.manager.getIssueComments({ ...target, ...stale }), disconnected);
			assert.deepEqual(await ctx.manager.getIssueComment({ ...lookup, ...stale }), disconnected);
			assert.deepEqual(await ctx.manager.prepareIssueComment({ ...remove, ...stale }), disconnected);
			assert.equal(ctx.calls.total, before);
			assert.deepEqual(await ctx.manager.getIssueComments(target, () => false), disconnected);
			assert.deepEqual(await ctx.manager.getIssueComment(lookup, () => false), disconnected);
			assert.deepEqual(await ctx.manager.prepareIssueComment(remove, () => false), disconnected);
			assert.equal(ctx.calls.total, before);

			let current = true;
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (url, init) => {
				const result = await read(url, init);
				current = parse(init).viewer;
				return result;
			};
			for (const pending of [
				() => ctx.manager.getIssueComments(target, () => current),
				() => ctx.manager.getIssueComment(lookup, () => current),
				() => ctx.manager.prepareIssueComment(remove, () => current),
			]) {
				current = true;
				before = ctx.calls.total;
				assert.deepEqual(await pending(), disconnected);
				assert.ok(ctx.calls.total > before);
			}

			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('stops when the repository, the credential or the stored Markdown no longer match the approval', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_1' });
			assert.ok(prep.ok && prep.action === 'delete');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };

			ctx.overrides.set('IC_1', { repository: { id: 'R_other' } });
			const mismatch = { reason: 'conflict', detail: 'comment-mismatch' };
			assert.deepEqual(await ctx.manager.writeIssueComment(approved), { ...notSent, ...mismatch });
			assert.deepEqual(
				await ctx.manager.prepareIssueComment({ ...target, action: 'edit', commentId: 'IC_1', body: 'x' }),
				{ ok: false, ...mismatch },
			);
			ctx.overrides.clear();
			assert.deepEqual(await ctx.manager.writeIssueComment({ ...approved, issueRepositoryId: 'R_moved' }), {
				...notSent,
				reason: 'conflict',
				detail: 'repository-changed',
			});

			const same = await ctx.manager.prepareIssueComment({
				...target,
				action: 'edit',
				commentId: 'IC_1',
				body: 'first  \r\n',
			});
			assert.ok(same.ok && same.action === 'edit');
			assert.equal(same.unchanged, true);
			const kept = await ctx.manager.writeIssueComment({
				...selected,
				...same.plan,
				expectedConnectionProof: same.connectionProof,
			});
			assert.ok(kept.ok && kept.action === 'edit');
			assert.equal(kept.unchanged, true);
			assert.equal(ctx.writes.length, 0);

			await ctx.configured.storeSession(selected.providerId, {
				id: 'selected',
				accessToken: 'rotated',
				account: { id: 'selected', label: 'selected' },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: 'github.com',
			});
			const before = ctx.calls.total;
			assert.deepEqual(await ctx.manager.writeIssueComment(approved), { ...notSent, reason: 'no-connection' });
			assert.equal(ctx.calls.total, before);
			assert.equal(ctx.writes.length, 0);
			assert.ok(ctx.comments.has('IC_1'));
		} finally {
			ctx.dispose();
		}
	});

	for (const action of ['create', 'edit'] as const) {
		test(`reports unconfirmed with the comment ID when the read-back contradicts the ${action}`, async () => {
			const ctx = await setup();
			try {
				const target = { ...selected, issue: issue };
				const prep = await ctx.manager.prepareIssueComment(
					action === 'create'
						? { ...target, action: action, body: 'approved' }
						: { ...target, action: action, commentId: 'IC_1', body: 'approved' },
				);
				assert.ok(prep.ok);
				const id = action === 'create' ? 'IC_new' : 'IC_1';
				const write = ctx.runtime.http.fetchMutation;
				assert.ok(write);
				ctx.runtime.http.fetchMutation = async (...args) => {
					const result = await write(...args);
					const stored = ctx.comments.get(id);
					assert.ok(stored);
					stored.body = 'someone else wrote this';
					return result;
				};
				assert.deepEqual(
					await ctx.manager.writeIssueComment({
						...selected,
						...prep.plan,
						expectedConnectionProof: prep.connectionProof,
					}),
					{ ok: false, reason: 'unknown', outcome: 'unconfirmed', commentId: id },
				);
				assert.equal(ctx.writes.length, 1);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('keeps provider messages and the credential out of every failure', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueComment({ ...target, action: 'delete', commentId: 'IC_1' });
			assert.ok(prep.ok && prep.action === 'delete');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const leak = 'provider detail for token chosen';
			const replies = [
				() =>
					Response.json({
						data: { deleteIssueComment: null },
						errors: [{ type: 'FORBIDDEN', path: ['deleteIssueComment'], message: leak }],
					}),
				() => Response.json({ message: leak }, { status: 500 }),
				() => new Response(leak, { status: 502 }),
				(): never => {
					throw new Error(leak);
				},
			];
			for (const reply of replies) {
				ctx.runtime.http.fetchMutation = async () => reply();
				const result = await ctx.manager.writeIssueComment(approved);
				assert.equal(result.ok, false);
				assert.doesNotMatch(JSON.stringify(result), /provider detail|chosen/);
			}

			const read = ctx.runtime.http.fetch;
			for (const reply of replies.slice(1)) {
				ctx.runtime.http.fetch = async (url, init) =>
					typeof init?.body === 'string' && parse(init).viewer ? read(url, init) : reply();
				for (const result of [
					await ctx.manager.getIssueComments(target),
					await ctx.manager.getIssueComment({ ...target, databaseId: '9001' }),
					await ctx.manager.prepareIssueComment({ ...target, action: 'create', body: 'x' }),
					await ctx.manager.writeIssueComment(approved),
				]) {
					assert.equal(result.ok, false);
					assert.doesNotMatch(JSON.stringify(result), /provider detail|chosen/);
				}
			}

			assert.ok(ctx.comments.has('IC_1'));
		} finally {
			ctx.dispose();
		}
	});
});

const enterpriseOrigin = 'https://ghe.example.test:8443';
const enterprise = {
	...selected,
	providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	domain: enterpriseOrigin,
};

suite('IntegrationManager GitHub Enterprise issue comments', () => {
	test('shares the first integration and its selected connection proof across concurrent lookups', async () => {
		const ctx = await setup(enterpriseOrigin);
		try {
			const [explicit, configured] = await Promise.all([
				ctx.manager.get(enterprise.providerId, enterpriseOrigin),
				ctx.manager.get(enterprise.providerId),
			]);
			assert.ok(explicit);
			assert.strictEqual(configured, explicit);

			const edit = { ...enterprise, issue: issue, action: 'edit', commentId: 'IC_1', body: 'Approved' } as const;
			const [first, second] = await Promise.all([
				ctx.manager.prepareIssueComment(edit),
				ctx.manager.prepareIssueComment(edit),
			]);
			assert.ok(first.ok && first.action === 'edit');
			assert.ok(second.ok && second.action === 'edit');
			assert.equal(second.connectionProof, first.connectionProof);

			for (const plan of [first, second]) {
				const read = await ctx.manager.getIssueComment({
					...enterprise,
					issue: issue,
					commentId: 'IC_1',
					expectedConnectionProof: plan.connectionProof,
				});
				assert.ok(read.ok && read.comment?.nodeId === 'IC_1');
			}

			const updated = await ctx.manager.writeIssueComment({
				...enterprise,
				...first.plan,
				expectedConnectionProof: first.connectionProof,
			});
			assert.ok(updated.ok && updated.action === 'edit' && updated.comment.body === edit.body);
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	for (const domain of [enterpriseOrigin, undefined]) {
		test(`cancels the first ${domain == null ? 'configured' : 'explicit'} lookup when the manager is disposed`, async () => {
			const ctx = await setup(enterpriseOrigin);
			try {
				const pending = ctx.manager.get(enterprise.providerId, domain);
				ctx.manager.dispose();
				await assert.rejects(pending, isCancellationError);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('requires the selected viewer login before reading issue comments', async () => {
		const ctx = await setup(enterpriseOrigin);
		try {
			const { providerId, connectionId, domain } = enterprise;
			const target = { providerId: providerId, connectionId: connectionId, domain: domain, issue: issue };
			assert.deepEqual(await ctx.manager.getIssueComments(target), invalid);
			assert.deepEqual(await ctx.manager.getIssueComment({ ...target, commentId: 'IC_1' }), invalid);
			assert.equal(ctx.calls.total, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('pins origin, credential and viewer through preparation, dispatch and read-back', async () => {
		const ctx = await setup(enterpriseOrigin);
		try {
			const page = await ctx.manager.getIssueComments({ ...enterprise, issue: issue });
			assert.ok(page.ok);
			const comment = await ctx.manager.getIssueComment({
				...enterprise,
				issue: issue,
				databaseId: '9001',
				expectedConnectionProof: page.connectionProof,
			});
			assert.ok(comment.ok && comment.comment?.viewerDidAuthor);
			assert.equal(comment.comment.url, `${enterpriseOrigin}/Org/Planning/issues/7#issuecomment-9001`);
			const prepared = await ctx.manager.prepareIssueComment({
				...enterprise,
				issue: issue,
				action: 'edit',
				commentId: comment.comment.nodeId,
				body: 'Updated on GHES',
			});
			assert.ok(prepared.ok && prepared.action === 'edit');
			assert.equal(prepared.plan.installationOrigin, enterpriseOrigin);
			assert.equal(prepared.connectionProof, page.connectionProof);
			const write = { ...enterprise, ...prepared.plan, expectedConnectionProof: prepared.connectionProof };
			const calls = ctx.calls.total;
			for (const options of [
				{ ...write, domain: `${enterpriseOrigin}/` },
				{ ...write, domain: 'https://github.com', installationOrigin: 'https://github.com' },
				{ ...write, installationOrigin: undefined },
				{ ...write, installationOrigin: 'https://another.example.test' },
				{ ...write, expectedLogin: '' },
			]) {
				assert.deepEqual(await ctx.manager.writeIssueComment(options), { ...notSent, reason: 'invalid-input' });
			}

			for (const options of [
				{ ...write, domain: 'https://ghe.example.test', installationOrigin: 'https://ghe.example.test' },
				{ ...write, connectionId: 'primary' },
				{ ...write, expectedConnectionProof: 'stale' },
			]) {
				assert.deepEqual(await ctx.manager.writeIssueComment(options), { ...notSent, reason: 'no-connection' });
			}
			assert.equal(ctx.calls.total, calls);

			assert.deepEqual(await ctx.manager.writeIssueComment({ ...write, expectedLogin: 'different' }), {
				...notSent,
				reason: 'no-connection',
			});
			assert.deepEqual(await ctx.manager.writeIssueComment(write, () => false), {
				...notSent,
				reason: 'no-connection',
			});
			assert.equal(ctx.writes.length, 0);

			const result = await ctx.manager.writeIssueComment(write);
			assert.ok(result.ok && result.action === 'edit' && result.comment.body === 'Updated on GHES');
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	for (const [status, header] of [
		[401, undefined],
		[401, ['x-ausername', 'viewer']],
		[401, ['www-authenticate', 'Bearer error="insufficient_scope"']],
		[429, undefined],
	] as const) {
		const action =
			status === 401 ? ({ action: 'edit', commentId: 'IC_1' } as const) : ({ action: 'create' } as const);
		const storedId = action.action === 'edit' ? 'IC_1' : 'IC_new';
		const contentTypes = header == null ? [undefined, 'text/plain', 'text/html', null] : [null];
		for (const contentType of contentTypes) {
			const bodyType = contentType ?? (contentType === null ? 'an empty body' : 'no content type');
			const headerLabel = header == null ? '' : ` and ${header[0]}`;
			test(`keeps an applied ${action.action} unconfirmed after HTTP ${status} with ${bodyType}${headerLabel}`, async () => {
				const ctx = await setup(enterpriseOrigin);
				try {
					const prepared = await ctx.manager.prepareIssueComment({
						...enterprise,
						...action,
						issue: issue,
						body: 'Applied before the error',
					});
					assert.ok(prepared.ok && prepared.action === action.action);
					const apply = ctx.runtime.http.fetchMutation;
					assert.ok(apply);
					ctx.runtime.http.fetchMutation = async (...args) => {
						const applied = await apply(...args);
						const body = await applied.arrayBuffer();
						const headers = new Headers();
						if (header != null) {
							headers.set(header[0], header[1]);
						}
						if (contentType != null) {
							headers.set('content-type', contentType);
						}
						return new Response(contentType === null ? null : body, { status: status, headers: headers });
					};

					const result = await ctx.manager.writeIssueComment({
						...enterprise,
						...prepared.plan,
						expectedConnectionProof: prepared.connectionProof,
					});
					assert.deepEqual(result, {
						ok: false,
						reason: status === 401 ? 'no-connection' : 'rate-limit',
						outcome: 'unconfirmed',
					});
					assert.equal(ctx.comments.get(storedId)?.body, 'Applied before the error');
					assert.equal(ctx.writes.length, 1);
				} finally {
					ctx.dispose();
				}
			});
		}
	}

	test('invalidates an approved delete when the stored credential is replaced', async () => {
		const ctx = await setup(enterpriseOrigin);
		try {
			const prepared = await ctx.manager.prepareIssueComment({
				...enterprise,
				issue: issue,
				action: 'delete',
				commentId: 'IC_1',
			});
			assert.ok(prepared.ok && prepared.action === 'delete');
			await ctx.configured.storeSession(enterprise.providerId, {
				id: enterprise.connectionId,
				accessToken: 'replacement',
				account: { id: enterprise.connectionId, label: enterprise.connectionId },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: new URL(enterpriseOrigin).host,
				baseUrl: enterpriseOrigin,
			});
			const before = ctx.calls.total;
			assert.deepEqual(
				await ctx.manager.writeIssueComment({
					...enterprise,
					...prepared.plan,
					expectedConnectionProof: prepared.connectionProof,
				}),
				{ ...notSent, reason: 'no-connection' },
			);
			assert.equal(ctx.calls.total, before);
			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('checks authorship and comment identity before a write', async () => {
		const ctx = await setup(enterpriseOrigin);
		try {
			const edit = { ...enterprise, issue: issue, action: 'edit', commentId: 'IC_1', body: 'Approved' } as const;
			ctx.overrides.set('IC_1', { viewerDidAuthor: false });
			const editAnotherAuthor = await ctx.manager.prepareIssueComment(edit);
			assert.ok(!editAnotherAuthor.ok && editAnotherAuthor.reason === 'forbidden');
			ctx.overrides.clear();
			const editPlan = await ctx.manager.prepareIssueComment(edit);
			assert.ok(editPlan.ok && editPlan.action === 'edit');
			ctx.overrides.set('IC_1', { viewerDidAuthor: false });
			const editRefused = await ctx.manager.writeIssueComment({
				...enterprise,
				...editPlan.plan,
				expectedConnectionProof: editPlan.connectionProof,
			});
			assert.deepEqual(editRefused, { ...notSent, reason: 'forbidden', detail: 'not-permitted' });
			ctx.overrides.clear();

			const anotherIssue = await ctx.manager.prepareIssueComment({ ...edit, commentId: 'IC_other' });
			assert.ok(!anotherIssue.ok && anotherIssue.detail === 'comment-mismatch');
			const prepared = await ctx.manager.prepareIssueComment({ ...edit, action: 'delete' });
			assert.ok(prepared.ok && prepared.action === 'delete');
			const write = { ...enterprise, ...prepared.plan, expectedConnectionProof: prepared.connectionProof };
			const stored = ctx.comments.get('IC_1');
			assert.ok(stored);
			stored.lastEditedAt = '2026-03-01T00:00:00Z';
			const stale = await ctx.manager.writeIssueComment(write);
			assert.ok(!stale.ok && stale.detail === 'comment-changed' && stale.mutationDispatched === false);
			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});
});
