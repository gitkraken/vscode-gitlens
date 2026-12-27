import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueSubscription, IssueSubscriptionWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Corp', repo: 'planning', number: 7 };
const target = { ...selected, issue: issue };
const ignore = { ...target, state: 'ignored' } as const;
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };
const unconfirmed = { ok: false, reason: 'unknown', outcome: 'unconfirmed' };
const missingScope = { ok: false, reason: 'forbidden', detail: 'insufficient-scope' };
const unverifiedScope = { ok: false, reason: 'forbidden', detail: 'unverified-scope' };
const viewer = { id: 'U_1', login: 'Viewer' };
const granted = 'repo, notifications';
const pullRequestError = {
	type: 'NOT_FOUND',
	path: ['repository', 'issue'],
	message: 'Could not resolve to an Issue with the number of 7.',
};
const threadStatus = { subscribed: 'SUBSCRIBED_TO_THREAD', unsubscribed: 'NONE', ignored: 'IGNORING_THREAD' } as const;

function parse(init: RequestInit | undefined) {
	assert.ok(typeof init?.body === 'string');
	const message = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
	const login = message.query.startsWith('query WriteViewer');
	assert.equal(new Headers(init.headers).get('authorization'), login ? 'token chosen' : 'Bearer chosen');
	return { ...message, login: login };
}

async function setup({
	afterLogout = false,
	fetchMutation = true,
	type = 'oauth',
}: { afterLogout?: boolean; fetchMutation?: boolean; type?: 'oauth' | 'pat' } = {}) {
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
			type: type,
			domain: 'github.com',
		});
	await store('primary', 'other');
	await store('selected', 'chosen');
	const manager = createIntegrationManager(runtime);
	const writes: unknown[] = [];
	const state = {
		subscription: 'UNSUBSCRIBED' as string | null,
		thread: 'NONE' as string | null,
		canSubscribe: true,
		scopes: granted as string | readonly string[] | undefined,
		scopeKeys: ['x-oauth-scopes'],
		issueId: 'I_7',
		repositoryId: 'R_1',
		viewerId: viewer.id,
		login: viewer.login,
		kind: 'issues',
		exists: true,
		status: 200,
		errors: undefined as unknown[] | undefined,
		calls: 0,
		requests: [] as ('read' | 'mutation')[],
		beforeRead: () => {},
	};
	const read: typeof runtime.http.fetch = async (endpoint, init) => {
		state.calls++;
		assert.equal(String(endpoint), 'https://api.github.com/graphql');
		const message = parse(init);
		if (message.login) return Response.json({ data: { viewer: { login: viewer.login } } });

		assert.match(message.query, /^query GetIssueSubscription/);
		state.requests.push('read');
		state.beforeRead();
		const headers = new Headers();
		for (const line of [state.scopes ?? []].flat()) {
			headers.append('x-oauth-scopes', line);
		}
		const respond = (body: unknown, status = 200) => {
			const response = Response.json(body, { status: status, headers: headers });
			if (state.scopeKeys.length === 1) return response;

			const received = response.headers;
			const scopes = received.get('x-oauth-scopes') ?? '';
			const entries = [...received.entries()].filter(([key]) => key !== 'x-oauth-scopes');
			Object.defineProperty(response, 'headers', {
				value: {
					get: (name: string) => received.get(name),
					entries: () => [...entries, ...state.scopeKeys.map(key => [key, scopes])].values(),
				},
			});
			return response;
		};
		if (state.status !== 200) return respond({ message: 'chosen private message' }, state.status);

		if (state.errors != null) return respond({ data: { viewer: viewer, repository: null }, errors: state.errors });

		const found = {
			id: state.issueId,
			number: issue.number,
			title: 'Issue',
			state: 'OPEN',
			url: `https://github.com/Corp/planning/${state.kind}/7`,
			repository: { id: state.repositoryId, owner: { login: issue.owner }, name: issue.repo },
			viewerSubscription: state.subscription,
			viewerThreadSubscriptionStatus: state.thread,
			viewerCanSubscribe: state.canSubscribe,
		};
		return respond({
			data: {
				viewer: { id: state.viewerId, login: state.login },
				repository: { issue: state.exists ? found : null },
			},
		});
	};
	const mutate = async (init: RequestInit): Promise<Response> => {
		const { query, variables } = parse(init);
		assert.match(query, /^mutation IssueSubscription/);
		assert.equal(init.redirect, 'error');
		state.requests.push('mutation');
		writes.push(variables);
		const next = String(variables.state);
		state.subscription = next;
		state.thread = threadStatus[next.toLowerCase() as IssueSubscription];
		return Response.json({
			data: { updateSubscription: { subscribable: { __typename: 'Issue', id: variables.subscribableId } } },
		});
	};
	if (fetchMutation) {
		runtime.http.fetch = read;
		runtime.http.fetchMutation = async (_endpoint, init, intent) => {
			assert.equal(intent, 'mutation');
			return mutate(init);
		};
	} else {
		runtime.http.fetch = async (endpoint, init) =>
			parse(init).query.startsWith('mutation') && init != null ? mutate(init) : read(endpoint, init);
	}

	async function prepare(desired: IssueSubscription = 'ignored'): Promise<IssueSubscriptionWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueSubscription(
			{ ...target, state: desired },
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
		writes: writes,
		dispose: function () {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue subscriptions', () => {
	for (const fetchMutation of [true, false]) {
		test(`changes each state with one mutation ${fetchMutation ? 'through' : 'without'} fetchMutation`, async () => {
			const ctx = await setup({ fetchMutation: fetchMutation });
			try {
				for (const desired of ['subscribed', 'ignored', 'unsubscribed'] as const) {
					const input = await ctx.prepare(desired);
					assert.deepEqual(input.issue, { ...issue, expectedNodeId: 'I_7' });
					const result = await ctx.manager.writeIssueSubscription(input);
					assert.ok(result.ok);
					assert.equal(result.viewerSubscription, desired);
					assert.equal(result.unchanged, false);
					assert.ok(!JSON.stringify(result).includes(input.expectedConnectionProof));

					const current = await ctx.manager.getIssueSubscription(target);
					assert.ok(current.ok);
					assert.equal(current.viewerSubscription, desired);
					assert.deepEqual(current.viewer, { nodeId: viewer.id, login: viewer.login });
					assert.equal('connectionProof' in current, false);
				}
				assert.deepEqual(ctx.writes, [
					{ subscribableId: 'I_7', state: 'SUBSCRIBED' },
					{ subscribableId: 'I_7', state: 'IGNORED' },
					{ subscribableId: 'I_7', state: 'UNSUBSCRIBED' },
				]);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('reads unavailable states as null and keeps repository watching separate', async () => {
		const ctx = await setup();
		try {
			ctx.state.subscription = null;
			ctx.state.thread = null;
			const unavailable = await ctx.manager.getIssueSubscription({
				providerId: selected.providerId,
				connectionId: selected.connectionId,
				issue: issue,
			});
			assert.ok(unavailable.ok);
			assert.equal(unavailable.viewerSubscription, null);
			assert.equal(unavailable.viewerThreadSubscriptionStatus, null);

			ctx.state.subscription = 'SUBSCRIBED';
			ctx.state.thread = 'SUBSCRIBED_TO_LIST';
			const watched = await ctx.manager.getIssueSubscription(target);
			assert.ok(watched.ok);
			assert.equal(watched.viewerSubscription, 'subscribed');
			assert.equal(watched.viewerThreadSubscriptionStatus, 'subscribed-to-list');

			const result = await ctx.manager.writeIssueSubscription(await ctx.prepare('subscribed'));
			assert.ok(result.ok);
			assert.equal(result.unchanged, false);
			assert.equal(result.viewerThreadSubscriptionStatus, 'subscribed-to-thread');
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('reports the write capability and prepares a change only when the scope is granted', async () => {
		const ctx = await setup();
		try {
			for (const [scopes, capability, failure] of [
				['repo', 'missing', missingScope],
				['', 'missing', missingScope],
				[undefined, 'unknown', unverifiedScope],
				['notifications, b@d', 'unknown', unverifiedScope],
				['repo,\u00a0notifications', 'unknown', unverifiedScope],
				['notifications, notifications', 'unknown', unverifiedScope],
				['repo,,notifications', 'unknown', unverifiedScope],
				[['notifications', 'notifications'], 'unknown', unverifiedScope],
				[['repo', 'read:org'], 'missing', missingScope],
			] as const) {
				ctx.state.scopes = scopes;
				const read = await ctx.manager.getIssueSubscription(target);
				assert.ok(read.ok);
				assert.equal(read.writeCapability, capability);

				let captured = false;
				const result = await ctx.manager.prepareIssueSubscription(ignore, undefined, undefined, () => {
					captured = true;
				});
				assert.deepEqual(result, failure);
				assert.equal(captured, false);
			}
			ctx.state.scopes = ['repo', 'notifications'];
			const combined = await ctx.manager.getIssueSubscription(target);
			assert.ok(combined.ok);
			assert.equal(combined.writeCapability, 'granted');
			const input = await ctx.prepare();

			ctx.state.scopes = 'notifications';
			ctx.state.scopeKeys = ['x-oauth-scopes', 'X-OAuth-Scopes'];
			const ambiguous = await ctx.manager.getIssueSubscription(target);
			assert.ok(ambiguous.ok);
			assert.equal(ambiguous.writeCapability, 'unknown');
			assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), unverifiedScope);
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...unverifiedScope, ...notSent });
			ctx.state.scopeKeys = ['x-oauth-scopes'];

			ctx.state.scopes = granted;
			ctx.state.canSubscribe = false;
			const denied = { ok: false, reason: 'forbidden' };
			assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), denied);
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...denied, ...notSent });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('does not dispatch unless the scope is still granted at execution', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			for (const [scopes, failure] of [
				['repo', missingScope],
				[undefined, unverifiedScope],
				['notifications, b@d', unverifiedScope],
				['repo,\u00a0notifications', unverifiedScope],
				['repo, notifications, repo', unverifiedScope],
				['repo,,notifications', unverifiedScope],
				[['notifications', 'notifications'], unverifiedScope],
				['repo, notifications:read', missingScope],
			] as const) {
				ctx.state.scopes = scopes;
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...failure, ...notSent });
			}
			assert.deepEqual(ctx.writes, []);

			for (const scopes of ['notifications', ' repo ,notifications , read:org ', ['repo', 'notifications']]) {
				ctx.state.scopes = scopes;
				ctx.state.subscription = 'UNSUBSCRIBED';
				ctx.state.thread = 'NONE';
				const result = await ctx.manager.writeIssueSubscription(input);
				assert.ok(result.ok);
			}
			assert.equal(ctx.writes.length, 3);
		} finally {
			ctx.dispose();
		}
	});

	test('reports an established state as unchanged without the scope, a proof or a mutation', async () => {
		const ctx = await setup();
		try {
			for (const scopes of ['repo', undefined]) {
				for (const desired of ['subscribed', 'unsubscribed', 'ignored'] as const) {
					const other = desired === 'ignored' ? 'subscribed' : 'ignored';
					ctx.state.scopes = granted;
					ctx.state.subscription = other.toUpperCase();
					ctx.state.thread = threadStatus[other];
					const input = await ctx.prepare(desired);

					ctx.state.scopes = scopes;
					ctx.state.subscription = desired.toUpperCase();
					ctx.state.thread = threadStatus[desired];
					let captured = false;
					const prepared = await ctx.manager.prepareIssueSubscription(
						{ ...target, state: desired },
						undefined,
						undefined,
						() => {
							captured = true;
						},
					);
					assert.ok(prepared.ok && prepared.unchanged);
					assert.equal(captured, false);
					const result = await ctx.manager.writeIssueSubscription(input);
					assert.ok(result.ok && result.unchanged);

					for (const change of [{ issueId: 'I_8' }, { repositoryId: 'R_2' }, { viewerId: 'U_2' }]) {
						const previous = { ...ctx.state };
						Object.assign(ctx.state, change);
						assert.deepEqual(await ctx.manager.writeIssueSubscription(input), {
							...notSent,
							reason: 'conflict',
						});
						Object.assign(ctx.state, previous);
					}
				}
			}
			ctx.state.scopes = granted;
			ctx.state.subscription = 'UNSUBSCRIBED';
			ctx.state.thread = 'NONE';
			const approved = await ctx.prepare();
			for (const [subscription, thread] of [
				['IGNORED', 'NONE'],
				['SUBSCRIBED', 'IGNORING_THREAD'],
				['IGNORED', null],
				[null, 'IGNORING_THREAD'],
			] as const) {
				ctx.state.scopes = granted;
				ctx.state.subscription = subscription;
				ctx.state.thread = thread;
				const prepared = await ctx.manager.prepareIssueSubscription(ignore);
				assert.ok(prepared.ok && !prepared.unchanged);

				ctx.state.scopes = 'repo';
				assert.deepEqual(await ctx.manager.writeIssueSubscription(approved), { ...missingScope, ...notSent });
			}
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('decides from the one read that precedes the mutation', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			for (const [scopes, failure] of [
				[undefined, unverifiedScope],
				['repo', missingScope],
			] as const) {
				ctx.state.requests.length = 0;
				ctx.state.beforeRead = () => {
					ctx.state.scopes = ctx.state.requests.length === 1 ? scopes : granted;
				};
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...failure, ...notSent });
				assert.deepEqual(ctx.state.requests, ['read']);
			}

			ctx.state.requests.length = 0;
			ctx.state.beforeRead = () => {
				ctx.state.scopes = ctx.state.requests.length === 1 ? granted : undefined;
			};
			const result = await ctx.manager.writeIssueSubscription(input);
			assert.ok(result.ok);
			assert.deepEqual(ctx.state.requests, ['read', 'mutation', 'read']);
		} finally {
			ctx.dispose();
		}
	});

	test('binds the expected login to the viewer of the subscription', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			ctx.state.login = 'Other';
			const failure = { ok: false, reason: 'no-connection' };
			assert.deepEqual(await ctx.manager.getIssueSubscription(target), failure);
			let captured = false;
			assert.deepEqual(
				await ctx.manager.prepareIssueSubscription(ignore, undefined, undefined, () => {
					captured = true;
				}),
				failure,
			);
			assert.equal(captured, false);
			for (const [scopes, denial] of [
				['repo', missingScope],
				[undefined, unverifiedScope],
			] as const) {
				ctx.state.scopes = scopes;
				assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), denial);
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...denial, ...notSent });
			}
			ctx.state.scopes = granted;
			const unbound = await ctx.manager.getIssueSubscription({
				providerId: selected.providerId,
				connectionId: selected.connectionId,
				issue: issue,
			});
			assert.ok(unbound.ok);
			assert.equal(unbound.viewer.login, 'Other');

			ctx.state.subscription = 'IGNORED';
			ctx.state.thread = 'IGNORING_THREAD';
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...failure, ...notSent });
			assert.deepEqual(ctx.writes, []);

			ctx.state.viewerId = 'U_2';
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...notSent, reason: 'conflict' });
			ctx.state.viewerId = viewer.id;

			ctx.state.subscription = 'UNSUBSCRIBED';
			ctx.state.thread = 'NONE';
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), unconfirmed);
			assert.equal(ctx.writes.length, 1);

			ctx.state.subscription = 'UNSUBSCRIBED';
			ctx.state.thread = 'NONE';
			ctx.state.requests.length = 0;
			ctx.state.beforeRead = () => {
				ctx.state.login = ctx.state.requests.length === 1 ? 'Renamed' : 'VIEWER';
			};
			const result = await ctx.manager.writeIssueSubscription(input);
			assert.ok(result.ok);
			assert.deepEqual(result.viewer, { nodeId: viewer.id, login: 'VIEWER' });
			assert.deepEqual(ctx.state.requests, ['read', 'mutation', 'read']);
		} finally {
			ctx.dispose();
		}
	});

	test('takes the capability from the reported scopes for a personal access token', async () => {
		const ctx = await setup({ type: 'pat' });
		try {
			const input = await ctx.prepare();
			ctx.state.scopes = undefined;
			assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), unverifiedScope);
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...unverifiedScope, ...notSent });

			ctx.state.scopes = granted;
			const result = await ctx.manager.writeIssueSubscription(input);
			assert.ok(result.ok && !result.unchanged);
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects malformed or uncloneable requests before contacting GitHub', async () => {
		const ctx = await setup();
		try {
			const valid = await ctx.prepare();
			const before = ctx.state.calls;
			const invalid = { ok: false, reason: 'invalid-input' };
			for (const input of [undefined, null, 'issue', Object.create(target)]) {
				assert.deepEqual(await ctx.manager.getIssueSubscription(input as never), invalid);
				assert.deepEqual(await ctx.manager.prepareIssueSubscription(input as never), invalid);
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input as never), { ...invalid, ...notSent });
			}
			for (const change of [
				{ issue: undefined },
				{ issue: { ...issue, repo: '..' } },
				{ issue: { ...issue, owner: ['Corp'] } },
				{ issue: { ...issue, number: '7' } },
				{ issue: { ...issue, number: 0 } },
				{ issue: { ...issue, expectedNodeId: ' ' } },
				{ connectionId: ' ' },
				{ connectionId: 7 },
				{ expectedLogin: 7 },
				{ expectedConnectionProof: '' },
				{ unexpected: () => false },
			]) {
				assert.deepEqual(await ctx.manager.getIssueSubscription({ ...target, ...change } as never), invalid);
				assert.deepEqual(
					await ctx.manager.prepareIssueSubscription({ ...ignore, ...change } as never),
					invalid,
				);
				assert.deepEqual(await ctx.manager.writeIssueSubscription({ ...valid, ...change } as never), {
					...invalid,
					...notSent,
				});
			}
			for (const change of [
				{ state: undefined },
				{ state: 'IGNORED' },
				{ state: 'constructor' },
				{ state: '__proto__' },
				{ state: ['ignored'] },
				{ expectedLogin: undefined },
			]) {
				assert.deepEqual(
					await ctx.manager.prepareIssueSubscription({ ...ignore, ...change } as never),
					invalid,
				);
				assert.deepEqual(await ctx.manager.writeIssueSubscription({ ...valid, ...change } as never), {
					...invalid,
					...notSent,
				});
			}
			for (const change of [
				{ issue: issue },
				{ viewerId: '' },
				{ issueRepositoryId: undefined },
				{ expectedConnectionProof: undefined },
			]) {
				assert.deepEqual(await ctx.manager.writeIssueSubscription({ ...valid, ...change } as never), {
					...invalid,
					...notSent,
				});
			}
			assert.equal(ctx.state.calls, before);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('pins the provider, account, credential generation and viewer', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			for (const [change, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ providerId: GitCloudHostIntegrationId.GitLab }, 'unsupported'],
				[{ connectionId: 'missing' }, 'no-connection'],
				[{ expectedLogin: 'different' }, 'no-connection'],
			] as const) {
				const failure = { ok: false, reason: reason };
				assert.deepEqual(await ctx.manager.getIssueSubscription({ ...target, ...change }), failure);
				assert.deepEqual(await ctx.manager.prepareIssueSubscription({ ...ignore, ...change }), failure);
				assert.deepEqual(await ctx.manager.writeIssueSubscription({ ...input, ...change }), {
					...failure,
					...notSent,
				});
			}
			for (const [change, reason] of [
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ viewerId: 'U_2' }, 'conflict'],
				[{ issueRepositoryId: 'R_2' }, 'conflict'],
			] as const) {
				assert.deepEqual(await ctx.manager.writeIssueSubscription({ ...input, ...change }), {
					...notSent,
					reason: reason,
				});
			}
			await ctx.store('selected', 'rotated');
			const before = ctx.state.calls;
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...notSent, reason: 'no-connection' });
			assert.equal(ctx.state.calls, before);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects pull requests, missing, moved or inaccessible issues and sanitizes provider errors', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			for (const [change, reason] of [
				[{ errors: [pullRequestError] }, 'not-found'],
				[{ kind: 'pull' }, 'unknown'],
				[{ exists: false }, 'not-found'],
				[{ status: 403 }, 'forbidden'],
				[{ status: 502 }, 'unknown'],
				[{ errors: [{ type: 'FORBIDDEN', message: 'chosen private message' }] }, 'forbidden'],
				[{ errors: [{ type: 'NOT_FOUND', message: 'chosen private message' }] }, 'not-found'],
			] as const) {
				const previous = { ...ctx.state };
				Object.assign(ctx.state, change);
				const failure = { ok: false, reason: reason };
				assert.deepEqual(await ctx.manager.getIssueSubscription(target), failure);
				assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), failure);
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...failure, ...notSent });
				Object.assign(ctx.state, previous);
			}
			for (const change of [{ issueId: 'I_8' }, { repositoryId: 'R_2' }, { viewerId: 'U_2' }]) {
				const previous = { ...ctx.state };
				Object.assign(ctx.state, change);
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...notSent, reason: 'conflict' });
				Object.assign(ctx.state, previous);
			}
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('sanitizes credential storage failures during selection after sign-in', async () => {
		const ctx = await setup({ afterLogout: true });
		try {
			const input = await ctx.prepare();
			const before = ctx.state.calls;
			ctx.runtime.storage.getSecret = async () => {
				throw new Error('private storage detail');
			};
			const failure = { ok: false, reason: 'unknown' };
			assert.deepEqual(await ctx.manager.getIssueSubscription(target), failure);
			assert.deepEqual(await ctx.manager.prepareIssueSubscription(ignore), failure);
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...failure, ...notSent });
			assert.equal(ctx.state.calls, before);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('withholds the proof and stops before dispatch when the host retires', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			let current = true;
			let captured = false;
			let isCurrent: (() => boolean) | undefined;
			ctx.state.beforeRead = () => {
				current = false;
			};
			assert.deepEqual(
				await ctx.manager.prepareIssueSubscription(
					ignore,
					() => current,
					undefined,
					() => {
						captured = true;
					},
				),
				{ ok: false, reason: 'no-connection' },
			);
			assert.equal(captured, false);

			current = true;
			const result = await ctx.manager.writeIssueSubscription(
				input,
				() => current,
				check => {
					isCurrent = check;
				},
			);
			assert.deepEqual(result, { ...notSent, reason: 'no-connection' });
			assert.equal(isCurrent?.(), false);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('reports a scope refusal from GitHub as rejected', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare();
			let sent = 0;
			ctx.runtime.http.fetchMutation = async () => {
				sent++;
				return Response.json({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'chosen private message' }] });
			};
			assert.deepEqual(await ctx.manager.writeIssueSubscription(input), { ...missingScope, outcome: 'rejected' });
			assert.equal(sent, 1);
		} finally {
			ctx.dispose();
		}
	});

	for (const scenario of [
		'lost response',
		'failed read-back',
		'stale read-back',
		'inherited read-back',
		'unavailable read-back',
		'unavailable effective state',
		'other effective state',
		'other issue',
		'other viewer',
		'other repository',
		'other subject',
		'other subject type',
		'retired host',
	] as const) {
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
							ctx.state.status = 502;
							break;
						case 'stale read-back':
							ctx.state.subscription = 'UNSUBSCRIBED';
							ctx.state.thread = 'NONE';
							break;
						case 'inherited read-back':
							ctx.state.thread = 'IGNORING_LIST';
							break;
						case 'unavailable read-back':
							ctx.state.thread = null;
							break;
						case 'unavailable effective state':
							ctx.state.subscription = null;
							break;
						case 'other effective state':
							ctx.state.subscription = 'SUBSCRIBED';
							break;
						case 'other issue':
							ctx.state.issueId = 'I_8';
							break;
						case 'other viewer':
							ctx.state.viewerId = 'U_2';
							break;
						case 'other repository':
							ctx.state.repositoryId = 'R_2';
							break;
						case 'other subject':
							return Response.json({
								data: { updateSubscription: { subscribable: { __typename: 'Issue', id: 'I_8' } } },
							});
						case 'other subject type':
							return Response.json({
								data: {
									updateSubscription: { subscribable: { __typename: 'PullRequest', id: 'I_7' } },
								},
							});
						case 'retired host':
							current = false;
							break;
					}
					return response;
				};
				assert.deepEqual(await ctx.manager.writeIssueSubscription(input, () => current), unconfirmed);
				assert.equal(ctx.writes.length, 1);
			} finally {
				ctx.dispose();
			}
		});
	}
});
