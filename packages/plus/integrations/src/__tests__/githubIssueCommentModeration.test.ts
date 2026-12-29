import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueCommentModerationPrepareOptions, IssueCommentModerationWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Corp', repo: 'planning', number: 7 };
const target = { ...selected, issue: issue, commentId: 'IC1' };
const url = 'https://github.com/Corp/planning/issues/7';
const minimize = { ...target, action: 'minimize', reason: 'off-topic' } as const;
const pin = { ...target, action: 'pin' } as const;
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };

async function setup(useMutationTransport = true) {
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
	await store('primary', 'other');
	await store('selected', 'chosen');
	const manager = createIntegrationManager(runtime);
	const state = {
		viewer: { id: 'U1', login: 'Viewer' },
		repoId: 'R1',
		issueId: 'I7',
		pinned: null as string | null,
		reason: null as string | null,
		canPin: true as boolean | null,
		commentIssue: 'I7',
		body: 'Original',
		onWrite: async () => {},
		failRead: false,
		missing: false,
		pr: false,
		calls: 0,
		beforeRead: () => {},
		afterMutation: () => {},
	};
	const writes: unknown[] = [];
	const fetch = async (endpoint: unknown, init: RequestInit | undefined, mutation: boolean) => {
		state.calls++;
		assert.equal(String(endpoint), 'https://api.github.com/graphql');
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: { commentId: string; input: { issueCommentId?: string; classifier?: string } };
		};
		const login = query.startsWith('query WriteViewer');
		assert.equal(new Headers(init.headers).get('authorization'), login ? 'token chosen' : 'Bearer chosen');
		if (useMutationTransport) {
			assert.equal(mutation, query.startsWith('mutation'));
		}
		if (login) return Response.json({ data: { viewer: { login: 'viewer' } } });

		if (query.startsWith('mutation')) {
			assert.equal(init.redirect, 'error');
			writes.push(variables.input);
			await state.onWrite();
			if (query.includes('updated: minimizeComment(')) {
				state.reason = variables.input.classifier?.toLowerCase().replace('_', '-') ?? null;
			} else if (query.includes('updated: unminimizeComment(')) {
				state.reason = null;
			} else if (query.includes('updated: pinIssueComment(')) {
				state.pinned = variables.input.issueCommentId ?? null;
			} else {
				assert.match(query, /updated: unpinIssueComment\(/);
				state.pinned = null;
			}
			state.afterMutation();
			return Response.json({
				data: {
					updated: { subject: { __typename: 'IssueComment', id: variables.input.issueCommentId ?? 'IC1' } },
				},
			});
		}

		assert.match(query, /^query GetIssueCommentModeration/);
		state.beforeRead();
		if (state.failRead) throw new Error('chosen private message');

		const id = variables.commentId;
		const databaseId = id === 'IC1' ? '1' : '2';
		const found = {
			__typename: 'Issue',
			id: state.issueId,
			number: 7,
			title: 'Issue',
			state: 'CLOSED',
			url: url,
			repository: { id: state.repoId, name: issue.repo, owner: { login: issue.owner } },
			pinnedIssueComment:
				state.pinned == null
					? null
					: { id: 'P1', issue: { id: state.issueId }, issueComment: { id: state.pinned } },
		};
		const comment = {
			__typename: 'IssueComment',
			id: id,
			fullDatabaseId: databaseId,
			url: `${url}#issuecomment-${databaseId}`,
			body: state.body,
			createdAt: '2026-12-01T10:00:00Z',
			updatedAt: '2026-12-01T11:00:00Z',
			lastEditedAt: null,
			author: { login: 'other' },
			issue: { id: state.commentIssue },
			pullRequest: state.pr ? { id: 'PR1' } : null,
			repository: { id: state.repoId },
			viewerDidAuthor: false,
			viewerCanUpdate: false,
			viewerCanDelete: false,
			viewerCannotUpdateReasons: [],
			isPinned: state.pinned === id,
			isMinimized: state.reason != null,
			minimizedReason: state.reason,
			viewerCanMinimize: true,
			viewerCanUnminimize: true,
			viewerCanPin: state.canPin,
			viewerCanUnpin: true,
		};
		return Response.json(
			{
				data: {
					viewer: state.viewer,
					repository: {
						id: state.repoId,
						isArchived: false,
						isLocked: false,
						visibility: 'PRIVATE',
						issue: found,
					},
					comment: state.missing ? null : comment,
				},
			},
			{ headers: { 'x-oauth-scopes': 'repo' } },
		);
	};
	runtime.http.fetch = (endpoint, init) => fetch(endpoint, init, false);
	if (useMutationTransport) {
		runtime.http.fetchMutation = (endpoint, init, intent) => {
			assert.equal(intent, 'mutation');
			return fetch(endpoint, init, true);
		};
	}
	async function prepare(input: IssueCommentModerationPrepareOptions): Promise<IssueCommentModerationWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueCommentModeration(input, undefined, undefined, value => {
			proof = value;
		});
		assert.ok(result.ok);
		assert.ok(proof);
		assert.equal(result.unchanged, false);
		assert.deepEqual(result.plan.issue, { ...issue, expectedNodeId: 'I7' });
		assert.equal(result.plan.viewerId, 'U1');
		assert.equal(result.plan.issueRepositoryId, 'R1');
		assert.ok(!JSON.stringify(result).includes(proof));
		assert.ok(!JSON.stringify(result).includes('selected'));
		return { ...selected, ...result.plan, expectedConnectionProof: proof };
	}
	return {
		manager: manager,
		prepare: prepare,
		state: state,
		store: store,
		writes: writes,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue comment moderation', () => {
	for (const useMutationTransport of [true, false]) {
		test(`verifies all four effects once with fetchMutation ${useMutationTransport}`, async () => {
			const ctx = await setup(useMutationTransport);
			try {
				for (const input of [
					minimize,
					pin,
					{ ...target, action: 'unminimize' },
					{ ...target, action: 'unpin' },
				] as const) {
					const plan = await ctx.prepare(input);
					const result = await ctx.manager.writeIssueCommentModeration(plan);
					assert.ok(result.ok);
					assert.equal(result.unchanged, false);
					assert.equal(result.issue.state, 'closed');
					assert.equal(result.issue.url, url);
					assert.equal(
						result.minimizedReason,
						input.action === 'minimize' || input.action === 'pin' ? 'off-topic' : null,
					);
					assert.equal(result.pinned, input.action === 'pin' || input.action === 'unminimize');
					assert.equal(result.comment.body, 'Original');
					assert.ok(!JSON.stringify(result).includes(plan.expectedConnectionProof));
					const repeated = await ctx.manager.writeIssueCommentModeration(plan);
					assert.ok(repeated.ok && repeated.unchanged);
					let captured = false;
					const unchanged = await ctx.manager.prepareIssueCommentModeration(
						input,
						undefined,
						undefined,
						() => {
							captured = true;
						},
					);
					assert.ok(unchanged.ok && unchanged.unchanged);
					assert.equal(captured, false);
				}
				assert.deepEqual(ctx.writes, [
					{ subjectId: 'IC1', classifier: 'OFF_TOPIC' },
					{ issueCommentId: 'IC1' },
					{ subjectId: 'IC1' },
					{ issueCommentId: 'IC1' },
				]);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('rechecks permission, occupancy, comment revision and issue membership before dispatch', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare(pin);
			for (const canPin of [false, null]) {
				ctx.state.canPin = canPin;
				const state = await ctx.manager.getIssueCommentModeration(target);
				assert.ok(state.ok);
				assert.equal(state.capabilities.pin, canPin === null ? 'unverified' : 'forbidden');
				const result = await ctx.manager.writeIssueCommentModeration(plan);
				assert.ok(!result.ok && result.outcome === 'not-sent');
				assert.equal(result.reason, canPin === null ? 'unknown' : 'forbidden');
			}
			ctx.state.canPin = true;
			ctx.state.pinned = 'IC2';
			const occupied = await ctx.manager.writeIssueCommentModeration(plan);
			assert.ok(!occupied.ok && occupied.detail === 'pin-limit');
			ctx.state.pinned = null;
			ctx.state.commentIssue = 'I8';
			const crossed = await ctx.manager.writeIssueCommentModeration(plan);
			assert.ok(!crossed.ok && crossed.detail === 'comment-mismatch');
			ctx.state.commentIssue = 'I7';
			ctx.state.body = 'Changed';
			assert.deepEqual(await ctx.manager.writeIssueCommentModeration(plan), { ...notSent, reason: 'conflict' });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('blocks concurrent pins on the same issue and releases the guard after verification', async () => {
		const ctx = await setup();
		const entered = defer<void>();
		const release = defer<void>();
		try {
			const a = await ctx.prepare(pin);
			const b = await ctx.prepare({ ...pin, commentId: 'IC2' });
			ctx.state.onWrite = () => {
				entered.fulfill();
				return release.promise;
			};
			const pending = ctx.manager.writeIssueCommentModeration(a);
			await entered.promise;
			assert.deepEqual(await ctx.manager.writeIssueCommentModeration(b), { ...notSent, reason: 'conflict' });
			release.fulfill();
			assert.ok((await pending).ok);
			const occupied = await ctx.manager.writeIssueCommentModeration(b);
			assert.ok(!occupied.ok && occupied.detail === 'pin-limit');
			assert.deepEqual(ctx.writes, [{ issueCommentId: 'IC1' }]);
		} finally {
			release.fulfill();
			ctx.dispose();
		}
	});

	test('protects the first minimize reason until verification and rechecks it on the next request', async () => {
		const ctx = await setup();
		const entered = defer<void>();
		const release = defer<void>();
		try {
			const first = await ctx.prepare(minimize);
			const other = await ctx.prepare({ ...minimize, reason: 'spam' });
			ctx.state.onWrite = async () => {
				if (ctx.writes.length !== 1) return;

				entered.fulfill();
				await release.promise;
			};
			const pending = ctx.manager.writeIssueCommentModeration(first);
			await entered.promise;
			const concurrent = await ctx.manager.writeIssueCommentModeration(other);
			release.fulfill();
			const result = await pending;
			assert.deepEqual(concurrent, { ...notSent, reason: 'conflict' });
			assert.ok(result.ok && result.minimizedReason === 'off-topic');
			const later = await ctx.manager.writeIssueCommentModeration(other);
			assert.ok(!later.ok && later.outcome === 'not-sent' && later.detail === 'reason-conflict');
			assert.deepEqual(ctx.writes, [{ subjectId: 'IC1', classifier: 'OFF_TOPIC' }]);
		} finally {
			release.fulfill();
			ctx.dispose();
		}
	});

	test('rejects invalid reasons, comment references, PR comments and missing targets', async () => {
		const ctx = await setup();
		try {
			for (const input of [
				{ ...pin, reason: 'spam' },
				{ ...minimize, reason: 'too heated' },
				{ ...pin, databaseId: '1' },
				{ ...pin, commentId: '' },
			]) {
				assert.deepEqual(await ctx.manager.prepareIssueCommentModeration(input as never), {
					ok: false,
					reason: 'invalid-input',
				});
			}
			assert.equal(ctx.state.calls, 0);
			ctx.state.pr = true;
			const pr = await ctx.manager.prepareIssueCommentModeration(pin);
			assert.ok(!pr.ok && pr.detail === 'pull-request');
			ctx.state.missing = true;
			const missing = await ctx.manager.getIssueCommentModeration(target);
			assert.ok(!missing.ok && missing.reason === 'not-found');
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('binds provider, credential, session, viewer, repository and issue before dispatch', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare(pin);
			for (const [change, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ expectedLogin: 'other' }, 'no-connection'],
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ expectedConnectionProof: '' }, 'invalid-input'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ viewerId: 'other' }, 'conflict'],
				[{ issueRepositoryId: 'other' }, 'conflict'],
				[{ issue: { ...plan.issue, expectedNodeId: 'other' } }, 'conflict'],
			] as const) {
				assert.deepEqual(await ctx.manager.writeIssueCommentModeration({ ...plan, ...change }), {
					...notSent,
					reason: reason,
				});
			}
			let current = true;
			ctx.state.beforeRead = () => {
				current = false;
			};
			assert.deepEqual(await ctx.manager.writeIssueCommentModeration(plan, () => current), {
				...notSent,
				reason: 'no-connection',
			});
			await ctx.store('selected', 'rotated');
			assert.deepEqual(await ctx.manager.writeIssueCommentModeration(plan), {
				...notSent,
				reason: 'no-connection',
			});
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('copies the input before asynchronous selection and checks the returned account', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare(pin);
			const pending = ctx.manager.writeIssueCommentModeration(plan);
			plan.issue.number = 8;
			plan.viewerId = 'retargeted';
			const result = await pending;
			assert.ok(result.ok);
			assert.equal(result.issue.number, 7);
			assert.deepEqual(ctx.writes, [{ issueCommentId: 'IC1' }]);
			ctx.state.viewer.login = 'different';
			assert.deepEqual(await ctx.manager.getIssueCommentModeration(target), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(await ctx.manager.prepareIssueCommentModeration(minimize), {
				ok: false,
				reason: 'no-connection',
			});
		} finally {
			ctx.dispose();
		}
	});

	test('withholds success and never retries a write if readback fails or the host retires', async () => {
		for (const retire of [true, false]) {
			const ctx = await setup();
			try {
				const plan = await ctx.prepare(minimize);
				let current = true;
				ctx.state.afterMutation = () => {
					current = !retire;
					ctx.state.failRead = !retire;
				};
				const result = await ctx.manager.writeIssueCommentModeration(plan, () => current);
				assert.ok(!result.ok);
				assert.equal(result.outcome, 'unconfirmed');
				assert.equal(JSON.stringify(result).includes('chosen'), false);
				assert.equal(ctx.writes.length, 1);
			} finally {
				ctx.dispose();
			}
		}
	});
});
