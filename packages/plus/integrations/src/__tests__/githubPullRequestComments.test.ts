import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { GitSelfManagedHostIntegrationId } from '../constants.js';
import type { PullRequestCommentPrepareOptions } from '../index.js';
import type { ConversationFixture } from './githubPullRequestConversationFixture.js';
import { createConversationFixture, disconnected, target } from './githubPullRequestConversationFixture.js';

const edit = { ...target, action: 'edit', commentId: 'IC1', body: 'Edited' } as const;

suite('IntegrationManager GitHub pull request conversation comments', () => {
	let ctx: ConversationFixture;
	setup(async () => {
		ctx = await createConversationFixture();
	});
	teardown(() => ctx.dispose());

	async function prepare(options: PullRequestCommentPrepareOptions = edit) {
		const result = await ctx.manager.preparePullRequestComment(options);
		assert.ok(result.ok && result.connectionProof);
		assert.equal(result.plan.pullRequest.expectedNodeId, 'PR1');
		assert.equal(result.plan.repositoryId, 'R1');
		return { ...target, ...result.plan, expectedConnectionProof: result.connectionProof };
	}

	test('pins the selected session across a page, a database ID lookup and one edit', async () => {
		const page = await ctx.manager.getPullRequestComments(target);
		assert.ok(page.ok && page.connectionProof);
		assert.equal(page.comments[0].nodeId, 'IC1');
		assert.equal(page.repositoryId, 'R1');
		const read = await ctx.manager.getPullRequestComment({
			...target,
			pullRequest: { ...target.pullRequest, expectedNodeId: page.pullRequest.nodeId },
			databaseId: '9001',
			expectedConnectionProof: page.connectionProof,
		});
		assert.ok(read.ok && read.comment?.viewerDidAuthor);
		assert.equal(read.connectionProof, page.connectionProof);
		const input = await prepare({ ...edit, expectedConnectionProof: read.connectionProof });
		const result = await ctx.manager.writePullRequestComment(input);
		assert.ok(result.ok && result.action === 'edit' && result.comment.body === 'Edited');
		assert.ok(!JSON.stringify(result).includes(input.expectedConnectionProof));
		const again = await ctx.manager.writePullRequestComment(await prepare());
		assert.ok(again.ok && again.action === 'edit' && again.unchanged);
		assert.deepEqual(ctx.writes, [{ issueCommentId: 'IC1', body: 'Edited' }]);
	});

	test('verifies creation by the viewer and permanent deletion separately', async () => {
		ctx.state.deleted = true;
		const create = await prepare({ ...target, action: 'create', body: 'New' });
		const created = await ctx.manager.writePullRequestComment(create);
		assert.ok(created.ok && created.action === 'create' && created.comment.viewerDidAuthor);
		const remove = await prepare({ ...target, action: 'delete', commentId: created.comment.nodeId });
		const deleted = await ctx.manager.writePullRequestComment(remove);
		assert.ok(deleted.ok && deleted.action === 'delete');
		const read = await ctx.manager.getPullRequestComment({ ...target, commentId: 'IC1' });
		assert.ok(read.ok && read.comment === null);
		assert.deepEqual(ctx.writes, [{ issueId: 'PR1', body: 'New' }, { issueCommentId: 'IC1' }]);
	});

	test('rejects invalid pages, references, bodies, plans and a missing Enterprise origin before HTTP', async () => {
		const invalid = { ok: false, reason: 'invalid-input' };
		assert.deepEqual(await ctx.manager.getPullRequestComments({ ...target, limit: 101 }), invalid);
		assert.deepEqual(await ctx.manager.getPullRequestComment({ ...target, databaseId: '0' }), invalid);
		assert.deepEqual(await ctx.manager.preparePullRequestComment({ ...edit, body: ' ' }), {
			...invalid,
			detail: 'body-blank',
		});
		assert.deepEqual(await ctx.manager.writePullRequestComment(edit as never), {
			...invalid,
			mutationDispatched: false,
			outcome: 'not-sent',
		});
		assert.deepEqual(
			await ctx.manager.getPullRequestComments({
				...target,
				providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
			}),
			invalid,
		);
		assert.equal(ctx.state.calls, 0);
	});

	test('refuses review comments, comments from another PR and edits without permission', async () => {
		ctx.state.comment.__typename = 'PullRequestReviewComment';
		const review = await ctx.manager.preparePullRequestComment(edit);
		assert.ok(!review.ok && review.detail === 'not-issue-comment');
		ctx.state.comment.__typename = 'IssueComment';
		ctx.state.comment.pullRequest.id = 'PR2';
		const other = await ctx.manager.preparePullRequestComment(edit);
		assert.ok(!other.ok && other.detail === 'comment-mismatch');
		ctx.state.comment.pullRequest.id = 'PR1';
		ctx.state.comment.viewerCanUpdate = false;
		const denied = await ctx.manager.preparePullRequestComment(edit);
		assert.ok(!denied.ok && denied.reason === 'forbidden');
		assert.deepEqual(ctx.writes, []);
	});

	test('blocks stale proofs, a lost host selection and a concurrent edit', async () => {
		const input = await prepare();
		assert.deepEqual(
			await ctx.manager.writePullRequestComment({ ...input, expectedConnectionProof: 'stale' }),
			disconnected,
		);
		assert.deepEqual(await ctx.manager.writePullRequestComment(input, () => false), disconnected);
		ctx.state.comment.body = 'Changed elsewhere';
		const changed = await ctx.manager.writePullRequestComment(input);
		assert.ok(!changed.ok && changed.detail === 'comment-changed' && changed.outcome === 'not-sent');
		assert.deepEqual(ctx.writes, []);
	});

	test('never redirects an approved creation to another connection or replacement PR', async () => {
		const input = await prepare({ ...target, action: 'create', body: 'Approved' });
		const before = ctx.state.calls;
		assert.deepEqual(
			await ctx.manager.writePullRequestComment({ ...input, connectionId: 'primary' }),
			disconnected,
		);
		assert.equal(ctx.state.calls, before);
		ctx.state.prId = 'PR2';
		const result = await ctx.manager.writePullRequestComment(input);
		assert.ok(!result.ok && result.reason === 'conflict' && result.mutationDispatched === false);
		assert.deepEqual(ctx.writes, []);
	});

	test('never retries a creation after read-back fails', async () => {
		const input = await prepare({ ...target, action: 'create', body: 'New' });
		ctx.state.failReadback = true;
		const result = await ctx.manager.writePullRequestComment(input);
		assert.ok(!result.ok && result.outcome === 'unconfirmed');
		assert.equal(ctx.writes.length, 1);
	});
});

suite('IntegrationManager GitHub Enterprise pull request conversation comments', () => {
	const origin = 'https://ghe.example.test:8443';
	const scope = {
		...target,
		providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
		domain: origin,
	};

	test('requires the selected viewer login before reading pull request comments', async () => {
		const ctx = await createConversationFixture(origin);
		try {
			const { providerId, connectionId, domain, pullRequest } = scope;
			const request = {
				providerId: providerId,
				connectionId: connectionId,
				domain: domain,
				pullRequest: pullRequest,
			};
			const invalid = { ok: false, reason: 'invalid-input' };
			assert.deepEqual(await ctx.manager.getPullRequestComments(request), invalid);
			assert.deepEqual(await ctx.manager.getPullRequestComment({ ...request, commentId: 'IC1' }), invalid);
			assert.equal(ctx.state.calls, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('confirms create and delete against the canonical PR and its ordinary comments', async () => {
		const ctx = await createConversationFixture(origin);
		try {
			ctx.state.deleted = true;
			const prepared = await ctx.manager.preparePullRequestComment({ ...scope, action: 'create', body: 'New' });
			assert.ok(prepared.ok && prepared.action === 'create');
			assert.equal(prepared.plan.installationOrigin, origin);
			const create = { ...scope, ...prepared.plan, expectedConnectionProof: prepared.connectionProof };
			ctx.state.prId = 'PR2';
			const stale = await ctx.manager.writePullRequestComment(create);
			assert.ok(!stale.ok && stale.reason === 'conflict' && stale.mutationDispatched === false);
			assert.deepEqual(ctx.writes, []);
			ctx.state.prId = 'PR1';
			const created = await ctx.manager.writePullRequestComment(create);
			assert.ok(created.ok && created.action === 'create' && created.comment.viewerDidAuthor);
			assert.equal(created.comment.url, `${origin}/Org/App/pull/12#issuecomment-9001`);

			const remove = { ...scope, action: 'delete', commentId: created.comment.nodeId } as const;
			ctx.state.comment.__typename = 'PullRequestReviewComment';
			const review = await ctx.manager.preparePullRequestComment(remove);
			assert.ok(!review.ok && review.detail === 'not-issue-comment');
			ctx.state.comment.__typename = 'IssueComment';
			const preparedDelete = await ctx.manager.preparePullRequestComment(remove);
			assert.ok(preparedDelete.ok && preparedDelete.action === 'delete');
			const deleted = await ctx.manager.writePullRequestComment({
				...scope,
				...preparedDelete.plan,
				expectedConnectionProof: preparedDelete.connectionProof,
			});
			assert.ok(deleted.ok && deleted.action === 'delete');
			const read = await ctx.manager.getPullRequestComment({ ...scope, commentId: 'IC1' });
			assert.ok(read.ok && read.comment === null);
			assert.deepEqual(ctx.writes, [{ issueId: 'PR1', body: 'New' }, { issueCommentId: 'IC1' }]);
		} finally {
			ctx.dispose();
		}
	});

	test('checks authorship at preparation and dispatch, then confirms an authorized edit', async () => {
		const ctx = await createConversationFixture(origin);
		try {
			const request = { ...scope, action: 'edit', commentId: 'IC1', body: 'Edited' } as const;
			const forbidden = { ok: false, reason: 'forbidden', detail: 'not-permitted' };
			ctx.state.comment.viewerDidAuthor = false;
			assert.deepEqual(await ctx.manager.preparePullRequestComment(request), forbidden);
			ctx.state.comment.viewerDidAuthor = true;
			const prepared = await ctx.manager.preparePullRequestComment(request);
			assert.ok(prepared.ok && prepared.action === 'edit');
			const write = { ...scope, ...prepared.plan, expectedConnectionProof: prepared.connectionProof };
			ctx.state.comment.viewerDidAuthor = false;
			assert.deepEqual(await ctx.manager.writePullRequestComment(write), {
				...forbidden,
				mutationDispatched: false,
				outcome: 'not-sent',
			});
			assert.deepEqual(ctx.writes, []);

			ctx.state.comment.viewerDidAuthor = true;
			const result = await ctx.manager.writePullRequestComment(write);
			assert.ok(result.ok && result.action === 'edit' && result.comment.body === 'Edited');
			assert.deepEqual(ctx.writes, [{ issueCommentId: 'IC1', body: 'Edited' }]);
		} finally {
			ctx.dispose();
		}
	});

	test('returns the provider’s refusal reason when an approved edit loses its permission or target', async () => {
		const ctx = await createConversationFixture(origin);
		try {
			const prepared = await ctx.manager.preparePullRequestComment({
				...scope,
				action: 'edit',
				commentId: 'IC1',
				body: 'Edited',
			});
			assert.ok(prepared.ok && prepared.action === 'edit');
			const write = { ...scope, ...prepared.plan, expectedConnectionProof: prepared.connectionProof };
			const notSent = { ok: false, mutationDispatched: false, outcome: 'not-sent' };
			ctx.state.comment.viewerCanUpdate = false;
			for (const [providerReason, detail] of [
				['LOCKED', 'locked'],
				['ARCHIVED', 'archived'],
			]) {
				ctx.state.comment.viewerCannotUpdateReasons = [providerReason];
				assert.deepEqual(await ctx.manager.writePullRequestComment(write), {
					...notSent,
					reason: 'forbidden',
					detail: detail,
				});
			}

			ctx.state.deleted = true;
			assert.deepEqual(await ctx.manager.writePullRequestComment(write), {
				...notSent,
				reason: 'not-found',
				detail: 'comment-not-found',
			});
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('reports an unconfirmed outcome after one mutation when read-back fails', async () => {
		const ctx = await createConversationFixture(origin);
		try {
			const prepared = await ctx.manager.preparePullRequestComment({ ...scope, action: 'create', body: 'New' });
			assert.ok(prepared.ok && prepared.action === 'create');
			ctx.state.failReadback = true;
			const result = await ctx.manager.writePullRequestComment({
				...scope,
				...prepared.plan,
				expectedConnectionProof: prepared.connectionProof,
			});
			assert.ok(!result.ok && result.outcome === 'unconfirmed');
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});
});
