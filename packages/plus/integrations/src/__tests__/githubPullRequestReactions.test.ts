import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import type { PullRequestReactionPrepareOptions } from '../index.js';
import type { ConversationFixture } from './githubPullRequestConversationFixture.js';
import { createConversationFixture, disconnected, target } from './githubPullRequestConversationFixture.js';

const add = { ...target, action: 'add', content: 'heart', comment: null } as const;

suite('IntegrationManager GitHub pull request reactions', () => {
	let ctx: ConversationFixture;
	setup(async () => {
		ctx = await createConversationFixture();
	});
	teardown(() => ctx.dispose());

	async function prepare(options: PullRequestReactionPrepareOptions = add) {
		let proof = '';
		const result = await ctx.manager.preparePullRequestReaction(options, undefined, undefined, value => {
			proof = value;
		});
		assert.ok(result.ok && !result.unchanged && proof);
		assert.ok(!JSON.stringify(result).includes(proof));
		assert.equal(result.plan.viewerId, 'U1');
		assert.equal(result.plan.repositoryId, 'R1');
		assert.equal(result.plan.pullRequest.expectedNodeId, 'PR1');
		return { ...target, ...result.plan, expectedConnectionProof: proof };
	}

	test('changes only the selected viewer’s reaction on the PR and on a general comment', async () => {
		for (const comment of [null, { databaseId: '9001' }]) {
			const input = await prepare({ ...add, comment: comment });
			const read = await ctx.manager.getPullRequestReactions({
				...target,
				comment: comment,
				expectedConnectionProof: input.expectedConnectionProof,
			});
			assert.ok(read.ok && read.viewer.nodeId === 'U1' && read.counts.heart === 1);
			assert.deepEqual(read.viewerReactions, []);
			const result = await ctx.manager.writePullRequestReaction(input);
			assert.ok(result.ok && !result.unchanged && result.counts.heart === 2);
			assert.deepEqual(result.viewerReactions, ['heart']);
			const again = await ctx.manager.writePullRequestReaction(input);
			assert.ok(again.ok && again.unchanged);
			const remove = await prepare({ ...add, comment: comment, action: 'remove' });
			const removed = await ctx.manager.writePullRequestReaction(remove);
			assert.ok(removed.ok && removed.counts.heart === 1);
			assert.deepEqual(removed.viewerReactions, []);
		}
		assert.deepEqual(
			ctx.writes,
			['PR1', 'PR1', 'IC1', 'IC1'].map(id => ({ subjectId: id, content: 'HEART' })),
		);
	});

	test('rejects malformed targets and reactions before HTTP', async () => {
		const invalid = { ok: false, reason: 'invalid-input' };
		assert.deepEqual(
			await ctx.manager.getPullRequestReactions({ ...target, comment: { databaseId: '-1' } }),
			invalid,
		);
		assert.deepEqual(await ctx.manager.preparePullRequestReaction({ ...add, content: 'wow' } as never), invalid);
		assert.deepEqual(await ctx.manager.writePullRequestReaction(add as never), {
			...invalid,
			mutationDispatched: false,
			outcome: 'not-sent',
		});
		assert.equal(ctx.state.calls, 0);
	});

	test('blocks a stale proof, lost selection or changed comment parent', async () => {
		const input = await prepare({ ...add, comment: { commentId: 'IC1' } });
		assert.deepEqual(
			await ctx.manager.writePullRequestReaction({ ...input, expectedConnectionProof: 'stale' }),
			disconnected,
		);
		assert.deepEqual(await ctx.manager.writePullRequestReaction(input, () => false), disconnected);
		ctx.state.comment.pullRequest.id = 'PR2';
		const changed = await ctx.manager.writePullRequestReaction(input);
		assert.ok(!changed.ok && changed.outcome === 'not-sent' && changed.detail === 'comment-mismatch');
		assert.deepEqual(ctx.writes, []);
	});

	test('requires the selected login and suppresses proof on an unchanged plan', async () => {
		ctx.state.viewer.login = 'Other';
		assert.deepEqual(await ctx.manager.getPullRequestReactions(add), { ok: false, reason: 'no-connection' });
		ctx.state.viewer.login = 'Viewer';
		ctx.state.mine.add('PR1');
		let captured = false;
		const result = await ctx.manager.preparePullRequestReaction(add, undefined, undefined, () => {
			captured = true;
		});
		assert.ok(result.ok && result.unchanged);
		assert.equal(captured, false);
	});

	test('requires fresh viewer state after one mutation', async () => {
		const input = await prepare();
		ctx.state.failReadback = true;
		const result = await ctx.manager.writePullRequestReaction(input);
		assert.ok(!result.ok && result.outcome === 'unconfirmed');
		assert.equal(ctx.writes.length, 1);
	});
});
