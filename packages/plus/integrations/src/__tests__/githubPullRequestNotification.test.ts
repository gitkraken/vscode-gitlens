import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const target = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	pullRequest: { owner: 'Org', repo: 'App', number: 12 },
};
const api = 'https://api.github.com';
const url = `${api}/notifications/threads/8061`;
const repository = { id: 'R1', name: 'App', owner: { login: 'Org' } };

async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = (id: string, token: string) =>
		configured.storeSession(target.providerId, {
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
		scopes: 'repo',
		done: false,
		subscription: 'UNSUBSCRIBED',
		viewerId: 'U1',
		failReadback: false,
		thread: {
			id: '8061',
			url: url,
			subject: { type: 'PullRequest', url: `${api}/repos/Org/App/pulls/12` },
			updated_at: '2026-12-27T14:13:19Z',
			unread: true,
			repository: { ...repository, node_id: 'R1', full_name: 'Org/App' },
		},
	};
	const writes: string[] = [];
	runtime.http.fetch = async (endpoint, init) => {
		const headers = { 'X-OAuth-Scopes': state.scopes };
		const auth = new Headers(init?.headers).get('authorization');
		const address = String(endpoint);
		if (typeof init?.body === 'string' && init.body.includes('query WriteViewer')) {
			assert.equal(auth, 'token chosen');
			return Response.json({ data: { viewer: { login: 'Viewer' } } });
		}

		assert.equal(auth, 'Bearer chosen');
		if (state.failReadback && writes.length) return new Response(null, { status: 500 });

		if (address === `${api}/graphql`) {
			assert.ok(typeof init?.body === 'string' && init.body.includes('query PullRequestNotification'));
			return Response.json(
				{
					data: {
						viewer: { login: 'Viewer', id: state.viewerId },
						repository: {
							id: repository.id,
							viewerSubscription: 'UNSUBSCRIBED',
							pullRequest: {
								__typename: 'PullRequest',
								id: 'PR1',
								number: 12,
								title: 'QA',
								state: 'OPEN',
								isDraft: false,
								baseRefName: 'main',
								url: 'https://github.com/Org/App/pull/12',
								repository: repository,
								viewerSubscription: state.subscription,
								viewerCanSubscribe: true,
							},
						},
					},
				},
				{ headers: headers },
			);
		}

		assert.equal(init?.method, 'GET');
		if (address === url) return Response.json(state.thread, { headers: headers });

		assert.ok(address.startsWith(`${api}/repos/Org/App/notifications?`));
		const filter = new URL(address).searchParams.get('is_done');
		return Response.json(filter === null || filter === String(state.done) ? [state.thread] : [], {
			headers: headers,
		});
	};
	runtime.http.fetchMutation = async (endpoint, init, intent) => {
		assert.equal(intent, 'mutation');
		assert.equal(new Headers(init.headers).get('authorization'), 'Bearer chosen');
		assert.equal(init.redirect, 'error');
		writes.push(init.method ?? '');
		if (init.method === 'POST') {
			assert.equal(String(endpoint), `${api}/graphql`);
			assert.ok(typeof init.body === 'string' && init.body.includes('updateSubscription'));
			state.subscription = 'IGNORED';
			return Response.json({
				data: { updateSubscription: { subscribable: { __typename: 'PullRequest', id: 'PR1' } } },
			});
		}

		assert.equal(String(endpoint), url);
		state.done = init.method === 'DELETE';
		state.thread.unread = false;
		return new Response(null, { status: state.done ? 204 : 205 });
	};
	async function prepare(action: 'read' | 'done' | 'ignore') {
		let proof = '';
		const result = await manager.preparePullRequestNotification(
			{ ...target, action: action },
			undefined,
			undefined,
			value => {
				proof = value;
			},
		);
		assert.ok(result.ok && result.status === 'ready' && proof);
		assert.ok(!JSON.stringify(result).includes(proof));
		return { ...target, ...result.plan, expectedConnectionProof: proof };
	}
	return {
		manager: manager,
		http: runtime.http,
		prepare: prepare,
		writes: writes,
		state: state,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub PR notifications', () => {
	test('separates scopes and confirms only the selected account’s single-thread effects', async () => {
		const ctx = await setup();
		try {
			const denied = await ctx.manager.preparePullRequestNotification({ ...target, action: 'ignore' });
			assert.ok(!denied.ok && denied.reason === 'forbidden');
			for (const action of ['read', 'done', 'ignore'] as const) {
				if (action === 'ignore') {
					ctx.state.scopes = 'repo, notifications';
				}
				const input = await ctx.prepare(action);
				const result = await ctx.manager.writePullRequestNotification(input);
				assert.ok(result.ok && !result.unchanged);
				assert.ok(!JSON.stringify(result).includes(input.expectedConnectionProof));
				const again = await ctx.manager.writePullRequestNotification(input);
				assert.ok(again.ok && again.unchanged);
			}
			assert.deepEqual(ctx.writes, ['PATCH', 'DELETE', 'POST']);
		} finally {
			ctx.dispose();
		}
	});
	test('uses the host mutation transport installed after preparation', async () => {
		const ctx = await setup();
		try {
			const hook = ctx.http.fetchMutation;
			assert.ok(hook);
			delete ctx.http.fetchMutation;
			const input = await ctx.prepare('read');
			ctx.http.fetchMutation = hook;
			const result = await ctx.manager.writePullRequestNotification(input);
			assert.ok(result.ok && !result.unchanged);
			assert.deepEqual(ctx.writes, ['PATCH']);
		} finally {
			ctx.dispose();
		}
	});
	test('rejects changed selection, proof, host session, viewer or activity before dispatch', async () => {
		const ctx = await setup();
		try {
			const input = await ctx.prepare('done');
			for (const change of [
				{ expectedConnectionProof: 'stale' },
				{ connectionId: 'primary' },
				{ expectedLogin: 'another' },
				{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise },
			]) {
				const refused = await ctx.manager.writePullRequestNotification({ ...input, ...change });
				assert.ok(!refused.ok && refused.mutationDispatched === false);
			}
			const retired = await ctx.manager.writePullRequestNotification(input, () => false);
			assert.ok(!retired.ok && retired.mutationDispatched === false);
			ctx.state.viewerId = 'U2';
			const other = await ctx.manager.writePullRequestNotification(input);
			assert.ok(!other.ok && other.reason === 'conflict');
			ctx.state.viewerId = 'U1';
			ctx.state.thread.updated_at = '2026-12-27T14:13:20Z';
			const newer = await ctx.manager.writePullRequestNotification(input);
			assert.ok(!newer.ok && newer.reason === 'conflict');
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});
	test('keeps failure to verify distinct from a missing thread and never retries', async () => {
		const ctx = await setup();
		try {
			ctx.state.failReadback = true;
			const result = await ctx.manager.writePullRequestNotification(await ctx.prepare('read'));
			assert.ok(!result.ok && result.outcome === 'unconfirmed');
			assert.deepEqual(ctx.writes, ['PATCH']);
		} finally {
			ctx.dispose();
		}
	});
});
