import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueConversationPrepareOptions, IssueConversationWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Corp', repo: 'planning', number: 7 };
const target = { ...selected, issue: issue };
const url = 'https://github.com/Corp/planning/issues/7';
const lock = { ...target, action: 'lock', lockReason: 'too heated' } as const;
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
		locked: false,
		reason: null as string | null,
		pins: ['other'],
		permission: 'WRITE',
		scopes: 'repo',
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
			variables: { input: { lockReason?: string } };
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
			if (query.includes('updated: lockLockable(')) {
				state.locked = true;
				state.reason = variables.input.lockReason ?? null;
			} else if (query.includes('updated: unlockLockable(')) {
				state.locked = false;
				state.reason = null;
			} else if (query.includes('updated: pinIssue(')) {
				state.pins.push(state.issueId);
			} else {
				assert.match(query, /updated: unpinIssue\(/);
				state.pins = state.pins.filter(id => id !== state.issueId);
			}
			state.afterMutation();
			return Response.json({ data: { updated: { subject: { __typename: 'Issue', id: state.issueId } } } });
		}

		assert.match(query, /^query GetIssueConversation/);
		state.beforeRead();
		if (state.failRead) throw new Error('chosen private message');

		const found = {
			__typename: state.pr ? 'PullRequest' : 'Issue',
			id: state.issueId,
			number: 7,
			title: 'Issue',
			state: 'CLOSED',
			url: state.pr ? 'https://github.com/Corp/planning/pull/7' : url,
			locked: state.locked,
			activeLockReason: state.reason,
			isPinned: state.pins.includes(state.issueId),
			repository: { id: state.repoId, name: issue.repo, owner: { login: issue.owner } },
		};
		return Response.json(
			{
				data: {
					viewer: state.viewer,
					repository: {
						id: state.repoId,
						visibility: 'PRIVATE',
						viewerPermission: state.permission,
						isArchived: false,
						isLocked: false,
						issue: state.missing ? null : found,
						pinnedIssues: {
							nodes: state.pins.map(id => ({ issue: { id: id } })),
							totalCount: state.pins.length,
							pageInfo: { hasNextPage: false },
						},
					},
				},
			},
			{ headers: { 'x-oauth-scopes': state.scopes } },
		);
	};
	runtime.http.fetch = (endpoint, init) => fetch(endpoint, init, false);
	if (useMutationTransport) {
		runtime.http.fetchMutation = (endpoint, init, intent) => {
			assert.equal(intent, 'mutation');
			return fetch(endpoint, init, true);
		};
	}
	async function prepare(input: IssueConversationPrepareOptions): Promise<IssueConversationWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueConversation(input, undefined, undefined, value => {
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

suite('IntegrationManager GitHub issue conversations', () => {
	for (const useMutationTransport of [true, false]) {
		test(`verifies all four effects once with fetchMutation ${useMutationTransport}`, async () => {
			const ctx = await setup(useMutationTransport);
			try {
				for (const input of [
					lock,
					pin,
					{ ...target, action: 'unlock' },
					{ ...target, action: 'unpin' },
				] as const) {
					const plan = await ctx.prepare(input);
					const result = await ctx.manager.writeIssueConversation(plan);
					assert.ok(result.ok);
					assert.equal(result.unchanged, false);
					assert.equal(result.issue.state, 'closed');
					assert.equal(result.issue.url, url);
					assert.equal(result.locked, input.action === 'lock' || input.action === 'pin');
					assert.equal(result.lockReason, result.locked ? 'too heated' : null);
					assert.equal(result.pinned, input.action === 'pin' || input.action === 'unlock');
					assert.ok(!JSON.stringify(result).includes(plan.expectedConnectionProof));
					const repeated = await ctx.manager.writeIssueConversation(plan);
					assert.ok(repeated.ok && repeated.unchanged);
					let captured = false;
					const unchanged = await ctx.manager.prepareIssueConversation(input, undefined, undefined, () => {
						captured = true;
					});
					assert.ok(unchanged.ok && unchanged.unchanged);
					assert.equal(captured, false);
				}
				assert.deepEqual(ctx.state.pins, ['other']);
				assert.deepEqual(ctx.writes, [
					{ lockableId: 'I7', lockReason: 'TOO_HEATED' },
					{ issueId: 'I7' },
					{ lockableId: 'I7' },
					{ issueId: 'I7' },
				]);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('rechecks capabilities, pin capacity and existing locks at execution', async () => {
		const ctx = await setup();
		try {
			const plannedPin = await ctx.prepare(pin);
			const plannedLock = await ctx.prepare(lock);
			ctx.state.permission = 'MODERATE';
			const current = await ctx.manager.getIssueConversation(target);
			assert.ok(current.ok);
			assert.deepEqual(current.capabilities, {
				lock: 'allowed',
				unlock: 'allowed',
				pin: 'forbidden',
				unpin: 'forbidden',
			});
			assert.deepEqual(await ctx.manager.writeIssueConversation(plannedPin), {
				...notSent,
				reason: 'forbidden',
				url: url,
			});
			ctx.state.permission = 'WRITE';
			ctx.state.pins.push('two', 'three');
			assert.deepEqual(await ctx.manager.writeIssueConversation(plannedPin), {
				...notSent,
				reason: 'conflict',
				detail: 'pin-limit',
				url: url,
			});
			ctx.state.scopes = 'notifications';
			assert.deepEqual(await ctx.manager.writeIssueConversation(plannedLock), {
				...notSent,
				reason: 'forbidden',
				url: url,
			});
			ctx.state.scopes = 'repo';
			ctx.state.locked = true;
			ctx.state.reason = 'SPAM';
			assert.deepEqual(await ctx.manager.writeIssueConversation(plannedLock), {
				...notSent,
				reason: 'conflict',
				detail: 'lock-reason-conflict',
				url: url,
			});
			const noReason = await ctx.manager.prepareIssueConversation({ ...target, action: 'lock' });
			assert.ok(noReason.ok && noReason.unchanged);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects invalid changes, missing issues and pull requests without sending a mutation', async () => {
		const ctx = await setup();
		try {
			const invalid = { ok: false, reason: 'invalid-input' };

			assert.deepEqual(
				await ctx.manager.prepareIssueConversation({ ...pin, lockReason: 'spam' } as never),
				invalid,
			);
			assert.deepEqual(await ctx.manager.prepareIssueConversation({ ...lock, expectedLogin: '' }), invalid);
			assert.deepEqual(
				await ctx.manager.getIssueConversation({ ...target, issue: { ...issue, repo: '..' } }),
				invalid,
			);
			assert.deepEqual(
				await ctx.manager.prepareIssueConversation({ ...lock, lockReason: 'SPAM' } as never),
				invalid,
			);
			assert.deepEqual(await ctx.manager.getIssueConversation({ ...target, connectionId: ' ' }), invalid);
			assert.equal(ctx.state.calls, 0);
			ctx.state.missing = true;
			assert.deepEqual(await ctx.manager.prepareIssueConversation(lock), { ok: false, reason: 'not-found' });
			ctx.state.missing = false;
			ctx.state.pr = true;
			const pr = await ctx.manager.getIssueConversation(target);
			assert.equal(pr.ok, false);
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
				assert.deepEqual(await ctx.manager.writeIssueConversation({ ...plan, ...change }), {
					...notSent,
					reason: reason,
				});
			}
			let current = true;
			ctx.state.beforeRead = () => {
				current = false;
			};
			assert.deepEqual(await ctx.manager.writeIssueConversation(plan, () => current), {
				...notSent,
				reason: 'no-connection',
			});
			await ctx.store('selected', 'rotated');
			assert.deepEqual(await ctx.manager.writeIssueConversation(plan), { ...notSent, reason: 'no-connection' });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('copies the input before asynchronous selection and checks the returned account', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare(pin);
			const pending = ctx.manager.writeIssueConversation(plan);
			plan.issue.number = 8;
			plan.viewerId = 'retargeted';
			const result = await pending;
			assert.ok(result.ok);
			assert.equal(result.issue.number, 7);
			assert.deepEqual(ctx.writes, [{ issueId: 'I7' }]);
			ctx.state.viewer.login = 'different';
			assert.deepEqual(await ctx.manager.getIssueConversation(target), { ok: false, reason: 'no-connection' });
			assert.deepEqual(await ctx.manager.prepareIssueConversation(lock), { ok: false, reason: 'no-connection' });
		} finally {
			ctx.dispose();
		}
	});

	test('withholds success and never retries a write if readback fails or the host retires', async () => {
		for (const retire of [true, false]) {
			const ctx = await setup();
			try {
				const plan = await ctx.prepare(lock);
				let current = true;
				ctx.state.afterMutation = () => {
					current = !retire;
					ctx.state.failRead = !retire;
				};
				const result = await ctx.manager.writeIssueConversation(plan, () => current);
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
