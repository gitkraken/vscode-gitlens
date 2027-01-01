import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import type { PullRequestConversationPrepareOptions } from '../index.js';
import type { ConversationFixture } from './githubPullRequestConversationFixture.js';
import { createConversationFixture, disconnected, target } from './githubPullRequestConversationFixture.js';

const lock = { ...target, action: 'lock', lockReason: 'too heated' } as const;

suite('IntegrationManager GitHub pull request locks', () => {
	let ctx: ConversationFixture;
	setup(async () => {
		ctx = await createConversationFixture();
	});
	teardown(() => ctx.dispose());

	async function prepare(options: PullRequestConversationPrepareOptions = lock) {
		let proof = '';
		const result = await ctx.manager.preparePullRequestConversation(options, undefined, undefined, value => {
			proof = value;
		});
		assert.ok(result.ok && !result.unchanged && proof);
		assert.ok(!JSON.stringify(result).includes(proof));
		assert.equal(result.plan.viewerId, 'U1');
		assert.equal(result.plan.repositoryId, 'R1');
		assert.equal(result.plan.pullRequest.expectedNodeId, 'PR1');
		return { ...target, ...result.plan, expectedConnectionProof: proof };
	}

	test('locks and unlocks the selected PR once per change and verifies the reason', async () => {
		const input = await prepare();
		const read = await ctx.manager.getPullRequestConversation({
			...target,
			expectedConnectionProof: input.expectedConnectionProof,
		});
		assert.ok(read.ok && !read.locked && read.viewer.nodeId === 'U1');
		assert.deepEqual(read.capabilities, { lock: 'allowed', unlock: 'allowed' });
		const result = await ctx.manager.writePullRequestConversation(input);
		assert.ok(result.ok && result.locked && result.lockReason === 'too heated');
		const again = await ctx.manager.writePullRequestConversation(input);
		assert.ok(again.ok && again.unchanged);
		const conflict = await ctx.manager.preparePullRequestConversation({ ...lock, lockReason: 'spam' });
		assert.ok(!conflict.ok && conflict.detail === 'lock-reason-conflict');
		const unlock = await prepare({ ...target, action: 'unlock' });
		const unlocked = await ctx.manager.writePullRequestConversation(unlock);
		assert.ok(unlocked.ok && !unlocked.locked && unlocked.lockReason === null);
		assert.deepEqual(ctx.writes, [
			{ input: { lockableId: 'PR1', lockReason: 'TOO_HEATED' } },
			{ input: { lockableId: 'PR1' } },
		]);
	});

	test('refuses issue pins, invalid reasons and malformed plans before HTTP', async () => {
		const invalid = { ok: false, reason: 'invalid-input' };
		for (const change of [
			{ action: 'pin' },
			{ action: 'unpin' },
			{ action: 'unlock', lockReason: 'spam' },
			{ action: 'lock', lockReason: 'SPAM' },
		]) {
			assert.deepEqual(
				await ctx.manager.preparePullRequestConversation({ ...target, ...change } as never),
				invalid,
			);
		}
		assert.deepEqual(
			await ctx.manager.getPullRequestConversation({
				...target,
				pullRequest: { ...target.pullRequest, number: 0 },
			}),
			invalid,
		);
		assert.deepEqual(await ctx.manager.writePullRequestConversation(lock as never), {
			...invalid,
			mutationDispatched: false,
			outcome: 'not-sent',
		});
		assert.equal(ctx.state.calls, 0);
	});

	test('blocks a stale proof, lost selection or changed repository', async () => {
		const input = await prepare();
		assert.deepEqual(
			await ctx.manager.writePullRequestConversation({ ...input, expectedConnectionProof: 'stale' }),
			disconnected,
		);
		assert.deepEqual(await ctx.manager.writePullRequestConversation(input, () => false), disconnected);
		ctx.state.repository.id = 'R2';
		const changed = await ctx.manager.writePullRequestConversation(input);
		assert.ok(!changed.ok && changed.outcome === 'not-sent' && changed.reason === 'conflict');
		assert.deepEqual(ctx.writes, []);
	});

	test('rechecks the host guard after reading the lock and refuses insufficient permissions', async () => {
		const input = await prepare();
		let current = true;
		ctx.state.beforeRead = () => {
			current = false;
		};
		const stopped = await ctx.manager.writePullRequestConversation(input, () => current);
		assert.ok(!stopped.ok && stopped.mutationDispatched === false);
		assert.equal(current, false);
		ctx.state.repository.viewerPermission = 'READ';
		const denied = await ctx.manager.preparePullRequestConversation(lock);
		assert.ok(!denied.ok && denied.reason === 'forbidden');
		assert.deepEqual(ctx.writes, []);
	});

	test('never retries when the fresh lock read fails', async () => {
		const input = await prepare();
		ctx.state.failReadback = true;
		const result = await ctx.manager.writePullRequestConversation(input);
		assert.ok(!result.ok && result.outcome === 'unconfirmed');
		assert.equal(ctx.writes.length, 1);
	});
});
