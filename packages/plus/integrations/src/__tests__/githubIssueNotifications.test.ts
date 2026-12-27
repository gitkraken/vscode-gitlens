import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueNotificationPrepareOptions, IssueNotificationWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const viewer = { node_id: 'U1', login: 'Viewer' };
const api = 'https://api.github.com';
const repo = `${api}/repos/Org/App`;
const row = {
	id: '987654321098765432',
	url: `${api}/notifications/threads/987654321098765432`,
	subject: { type: 'Issue', url: `${repo}/issues/12` },
	updated_at: '2026-12-27T14:13:19Z',
	unread: true,
	repository: { full_name: 'Org/App', owner: { login: 'Org' }, name: 'App', node_id: 'R1' },
};
const issue = {
	number: 12,
	node_id: 'I1',
	title: 'QA',
	state: 'open',
	url: row.subject.url,
	html_url: 'https://github.com/Org/App/issues/12',
	repository_url: repo,
	body: 'private',
};
const target: IssueNotificationPrepareOptions = {
	...selected,
	action: 'read',
	threadId: row.id,
	viewerId: viewer.node_id,
	issueRepositoryId: 'R1',
	updatedAt: row.updated_at,
	issue: { owner: 'Org', repo: 'App', number: 12, expectedNodeId: 'I1' },
};
const disconnected = { ok: false, reason: 'no-connection' };
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };
const uncertain = { ok: false, reason: 'unknown', outcome: 'unconfirmed' };

async function setup(useMutation = true) {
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
	const writes: string[] = [];
	const state = {
		thread: structuredClone(row),
		user: { ...viewer },
		scopes: 'repo',
		done: false,
		mixed: false,
		current: true,
		status: 200,
		calls: 0,
		missing: false,
		contradictoryInbox: false,
		inboxPages: [] as number[],
		indexedAt: Date.parse(row.updated_at),
		issueId: 'I1',
		afterDoneList: () => {},
		afterDispatch: () => {},
	};
	const mutate = (url: string, init: RequestInit) => {
		const method = init.method;
		assert.ok(method === 'PATCH' || method === 'DELETE');
		writes.push(method);
		assert.equal(url, row.url);
		assert.equal(new Headers(init.headers).get('authorization'), 'Bearer chosen');
		assert.equal(init.redirect, 'error');
		state.thread.unread = false;
		state.done = method === 'DELETE';
		state.afterDispatch();
		return new Response(null, { status: state.done ? 204 : 205 });
	};
	runtime.http.fetch = async (endpoint, init) => {
		state.calls++;
		const url = String(endpoint);
		const auth = new Headers(init?.headers).get('authorization');
		if (url === `${api}/graphql`) {
			assert.equal(auth, 'token chosen');
			assert.ok(typeof init?.body === 'string');
			assert.match(init.body, /query WriteViewer/);
			return Response.json({ data: { viewer: { login: viewer.login } } });
		}

		assert.equal(auth, 'Bearer chosen');
		assert.ok(init && 'cache' in init);
		assert.equal(init.cache, 'no-store');
		assert.equal(init.redirect, 'error');
		if (init.method !== 'GET') {
			assert.equal(useMutation, false);
			return mutate(url, init);
		}

		if (url === `${api}/user`) return Response.json(state.user);
		if (url === row.url) {
			if (state.status !== 200) return Response.json({ message: 'chosen private' }, { status: state.status });

			return Response.json(state.thread, { headers: { 'X-OAuth-Scopes': state.scopes } });
		}

		if (url === issue.url) return Response.json({ ...issue, node_id: state.issueId });

		const query = new URL(url).searchParams;
		const done = query.get('is_done') === 'true';
		if (url.startsWith(`${repo}/notifications?`)) {
			const since = Date.parse(query.get('since') ?? '');
			const before = Date.parse(query.get('before') ?? '');
			if (!(since < state.indexedAt && state.indexedAt < before)) return Response.json([]);

			if (!done && state.contradictoryInbox) {
				const page = Number(query.get('page') ?? 1);
				state.inboxPages.push(page);
				if (page === 2) return Response.json([state.thread]);

				return Response.json(Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1) })));
			}

			const response = Response.json(!state.missing && state.done === done ? [state.thread] : []);
			if (done) {
				state.afterDoneList();
			}
			return response;
		}

		assert.ok(url.startsWith(`${api}/notifications?`));
		if (state.mixed && query.get('page') === '1') {
			return Response.json([{ subject: { type: 'PullRequest', url: 'https://invalid.example/' } }], {
				headers: { link: '<https://invalid.example/>; rel="next"' },
			});
		}
		return Response.json(state.done === done ? [state.thread] : []);
	};
	if (useMutation) {
		runtime.http.fetchMutation = async (endpoint, init, intent) => {
			assert.equal(intent, 'mutation');
			return mutate(String(endpoint), init);
		};
	}

	async function prepare(action: 'read' | 'done' = 'read'): Promise<IssueNotificationWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueNotification(
			{ ...target, action: action },
			undefined,
			undefined,
			p => {
				proof = p;
			},
		);
		assert.ok(result.ok && !result.unchanged);
		assert.ok(proof);
		assert.ok(!JSON.stringify(result).includes(proof));
		assert.deepEqual(result.plan, {
			action: action,
			issue: target.issue,
			viewerId: viewer.node_id,
			threadId: row.id,
			updatedAt: row.updated_at,
			issueRepositoryId: 'R1',
		});
		return { ...selected, ...result.plan, expectedConnectionProof: proof };
	}
	return {
		manager: manager,
		state: state,
		writes: writes,
		store: store,
		prepare: prepare,
		dispose: function () {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue notifications', () => {
	test('retains the next page across unrelated subjects and binds continuation to the viewer and credential', async () => {
		const ctx = await setup();
		try {
			ctx.state.mixed = true;
			let proof = '';
			const first = await ctx.manager.getIssueNotifications(selected, undefined, undefined, p => {
				proof = p;
			});
			assert.ok(first.ok && proof);
			assert.deepEqual(first.items, []);
			assert.deepEqual(first.pageInfo, { hasNextPage: true, nextPage: 2 });
			assert.ok(!JSON.stringify(first).includes(proof));
			const next = {
				...selected,
				page: 2,
				expectedViewerId: first.viewer.nodeId,
				expectedConnectionProof: proof,
			};
			const page = await ctx.manager.getIssueNotifications(next);
			assert.ok(page.ok && !page.partial);
			assert.equal(page.items[0].issue.nodeId, 'I1');
			assert.equal(page.items[0].threadId, row.id);
			assert.ok(!JSON.stringify(page).includes('private'));
			assert.ok(!JSON.stringify(page).includes(proof));
			assert.deepEqual(await ctx.manager.getIssueNotifications({ ...selected, page: 2 }), {
				ok: false,
				reason: 'invalid-input',
			});
			assert.deepEqual(
				await ctx.manager.getIssueNotifications({ ...next, expectedViewerId: 'different' }),
				disconnected,
			);
			await ctx.store('selected', 'replacement');
			assert.deepEqual(await ctx.manager.getIssueNotifications(next), disconnected);
		} finally {
			ctx.dispose();
		}
	});

	for (const useMutation of [true, false]) {
		test(`reads and completes only the selected account's issue thread with fetchMutation=${useMutation}`, async () => {
			const ctx = await setup(useMutation);
			try {
				for (const action of ['read', 'done'] as const) {
					const input = await ctx.prepare(action);
					const result = await ctx.manager.writeIssueNotification(input);
					assert.ok(result.ok && !result.unchanged);
					assert.equal(result.notification.done, action === 'done');
					assert.equal(result.notification.unread, false);
					assert.ok(!JSON.stringify(result).includes(input.expectedConnectionProof));
					const again = await ctx.manager.writeIssueNotification(input);
					assert.ok(again.ok && again.unchanged);
					let captured = false;
					const noop = await ctx.manager.prepareIssueNotification(input, undefined, undefined, () => {
						captured = true;
					});
					assert.ok(noop.ok && noop.unchanged);
					assert.equal(captured, false);
				}
				assert.deepEqual(ctx.writes, ['PATCH', 'DELETE']);
				const page = await ctx.manager.getIssueNotifications({ ...selected, filter: 'done' });
				assert.ok(page.ok && page.items[0].done);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('confirms done when GitHub filters the updated thread one second later during readback', async () => {
		const ctx = await setup();
		try {
			const pin = await ctx.prepare('done');
			ctx.state.afterDispatch = () => {
				ctx.state.indexedAt += 1000;
			};
			const result = await ctx.manager.writeIssueNotification(pin);
			assert.ok(result.ok && !result.unchanged && result.notification.done);
			assert.equal(result.notification.updatedAt, pin.updatedAt);
			assert.deepEqual(ctx.writes, ['DELETE']);
		} finally {
			ctx.dispose();
		}
	});

	for (const skew of [1000, -1000]) {
		test(`prepares and confirms read and done when GitHub already filters the thread one second ${skew > 0 ? 'later' : 'earlier'}`, async () => {
			const ctx = await setup();
			try {
				ctx.state.indexedAt += skew;
				for (const action of ['read', 'done'] as const) {
					const result = await ctx.manager.writeIssueNotification(await ctx.prepare(action));
					assert.ok(result.ok && !result.unchanged);
					assert.equal(result.notification.done, action === 'done');
					assert.equal(result.notification.updatedAt, row.updated_at);
				}
				assert.deepEqual(ctx.writes, ['PATCH', 'DELETE']);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('rejects a done confirmation and no-op when the inbox also contains the thread on page two', async () => {
		const ctx = await setup();
		try {
			const pin = await ctx.prepare('done');
			ctx.state.afterDispatch = () => {
				ctx.state.contradictoryInbox = true;
			};
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), uncertain);
			assert.deepEqual(ctx.state.inboxPages, [1, 2]);
			assert.deepEqual(await ctx.manager.prepareIssueNotification(pin), { ok: false, reason: 'conflict' });
			assert.deepEqual(ctx.writes, ['DELETE']);
		} finally {
			ctx.dispose();
		}
	});

	test('leaves done unconfirmed when new activity follows the done list snapshot', async () => {
		const ctx = await setup();
		try {
			const pin = await ctx.prepare('done');
			ctx.state.afterDoneList = () => {
				if (!ctx.state.done) return;

				ctx.state.thread.updated_at = '2026-12-27T14:13:20Z';
				ctx.state.thread.unread = true;
			};
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), uncertain);
			assert.equal(ctx.state.thread.unread, true);
			assert.deepEqual(ctx.writes, ['DELETE']);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects invalid pins and endpoints before looking up the credential', async () => {
		const ctx = await setup();
		try {
			const invalid = { ok: false, reason: 'invalid-input' };
			for (const patch of [
				{ connectionId: '' },
				{ expectedLogin: '' },
				{ threadId: row.url },
				{ issueRepositoryId: '' },
				{ viewerId: '' },
				{ updatedAt: 'today' },
				{ issue: { ...target.issue, expectedNodeId: '' } },
			]) {
				assert.deepEqual(await ctx.manager.prepareIssueNotification({ ...target, ...patch }), invalid);
			}

			assert.deepEqual(await ctx.manager.getIssueNotifications({ ...selected, limit: 31 }), invalid);
			assert.deepEqual(
				await ctx.manager.getIssueNotifications({
					...selected,
					providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
				}),
				{ ok: false, reason: 'unsupported' },
			);
			assert.deepEqual(await ctx.manager.writeIssueNotification({ ...target, expectedConnectionProof: '' }), {
				...invalid,
				...notSent,
			});
			assert.equal(ctx.state.calls, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('revalidates viewer, subject, issue and membership before dispatch and sanitizes access failures', async () => {
		const ctx = await setup();
		try {
			const pin = await ctx.prepare();
			for (const [status, reason] of [
				[404, 'not-found'],
				[403, 'forbidden'],
				[500, 'unknown'],
			] as const) {
				ctx.state.status = status;
				assert.deepEqual(await ctx.manager.writeIssueNotification(pin), { ...notSent, reason: reason });
			}
			ctx.state.status = 200;
			ctx.state.scopes = 'read:user';
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), { ...notSent, reason: 'forbidden' });
			ctx.state.scopes = 'notifications';
			const conflict = { ...notSent, reason: 'conflict' };
			ctx.state.user.node_id = 'U2';
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), conflict);
			ctx.state.user = { ...viewer };
			ctx.state.issueId = 'I2';
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), conflict);
			ctx.state.issueId = 'I1';
			ctx.state.missing = true;
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), conflict);
			ctx.state.missing = false;
			ctx.state.thread.repository.node_id = 'R2';
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), conflict);
			ctx.state.thread.subject.type = 'PullRequest';
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), { ...notSent, reason: 'unsupported' });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('drops mismatched logins, stale approvals and host selection changes', async () => {
		const ctx = await setup();
		try {
			const pin = await ctx.prepare();
			ctx.state.user.login = 'different';
			assert.deepEqual(await ctx.manager.getIssueNotifications(selected), disconnected);
			assert.deepEqual(await ctx.manager.prepareIssueNotification(target), disconnected);
			ctx.state.user = { ...viewer };
			ctx.state.afterDoneList = () => {
				ctx.state.current = false;
			};
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin, () => ctx.state.current), {
				...notSent,
				reason: 'no-connection',
			});
			await ctx.store('selected', 'replacement');
			assert.deepEqual(await ctx.manager.writeIssueNotification(pin), { ...notSent, reason: 'no-connection' });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	for (const failure of ['lost response', 'missing membership', 'host changed']) {
		test(`returns unconfirmed without replay on ${failure}`, async () => {
			const ctx = await setup();
			try {
				const pin = await ctx.prepare('done');
				ctx.state.afterDispatch = () => {
					if (failure === 'lost response') throw new Error('chosen private');

					ctx.state.missing = failure === 'missing membership';
					ctx.state.current = failure !== 'host changed';
				};
				assert.deepEqual(await ctx.manager.writeIssueNotification(pin, () => ctx.state.current), uncertain);
				assert.deepEqual(ctx.writes, ['DELETE']);
			} finally {
				ctx.dispose();
			}
		});
	}
});
