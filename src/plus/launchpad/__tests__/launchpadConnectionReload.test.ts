// HACK: container.js must load first, or command.js is re-entered before its `registrableCommands` exists
import '../../../container.js';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { EventEmitter } from 'vscode';
import type { Account } from '@gitlens/git/models/author.js';
import { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { ProviderReference } from '@gitlens/git/models/remoteProvider.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '@gitlens/integrations/constants.js';
import type { ConnectionStateChangeEvent, IntegrationResult } from '@gitlens/integrations/index.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { defer } from '@gitlens/utils/promise.js';
import type { Container } from '../../../container.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { LaunchpadIndicator } from '../launchpadIndicator.js';
import { LaunchpadProvider } from '../launchpadProvider.js';

const github: ProviderReference = {
	id: GitCloudHostIntegrationId.GitHub,
	name: 'GitHub',
	domain: 'github.com',
	icon: 'github',
};
const azure: ProviderReference = {
	id: GitCloudHostIntegrationId.AzureDevOps,
	name: 'Azure DevOps',
	domain: 'dev.azure.com',
	icon: 'azdo',
};
const githubEnterprise: ProviderReference = {
	id: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	name: 'GitHub Enterprise',
	domain: 'ghe.example.com',
	icon: 'github',
};

const minute = 60 * 1000;

function createPullRequest(provider: ProviderReference): PullRequest {
	const pullRequest = new PullRequest(
		provider,
		{ id: 'me', name: 'Me', username: 'me' },
		'1',
		`PR_${provider.id}`,
		'A pull request',
		`https://${provider.domain}/owner/repo/pull/1`,
		{ owner: 'owner', repo: 'repo', id: 'repo' },
		'opened',
		new Date(0),
		new Date(0),
	);
	return Object.assign(pullRequest, {
		project: { id: 'project', name: 'project', resourceId: 'owner', resourceName: 'owner' },
	});
}

type PullRequestsResult = IntegrationResult<PullRequest[] | undefined>;

suite('Launchpad reload on integration connection', () => {
	let sandbox: sinon.SinonSandbox;
	let clock: sinon.SinonFakeTimers;
	let connected: ProviderReference[];
	let loads: { result: Deferred<PullRequestsResult>; pullRequests: PullRequest[] }[];
	let onDidChangeConnectionState: EventEmitter<ConnectionStateChangeEvent>;
	let onReady: EventEmitter<void>;
	let provider: LaunchpadProvider;
	let indicator: LaunchpadIndicator;

	setup(async () => {
		sandbox = sinon.createSandbox();
		clock = sandbox.useFakeTimers({
			now: Date.UTC(2026, 0, 1),
			toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
			shouldClearNativeTimers: true,
		});

		const getConfiguration = sandbox.stub(configuration, 'get') as sinon.SinonStub;
		getConfiguration.callThrough();
		getConfiguration.withArgs('launchpad.indicator.polling.enabled').returns(true);
		getConfiguration.withArgs('launchpad.indicator.polling.interval').returns(30);
		getConfiguration.withArgs('launchpad.ignoredRepositories').returns([]);

		connected = [];
		loads = [];
		onDidChangeConnectionState = new EventEmitter<ConnectionStateChangeEvent>();
		onReady = new EventEmitter<void>();

		const container = {
			onReady: onReady.event,
			integrations: {
				onDidChangeConnectionState: onDidChangeConnectionState.event,
				isConnectedForAccountWideRead: (id: string) => Promise.resolve(connected.some(p => p.id === id)),
				getMyPullRequests: () => {
					const load = {
						result: defer<PullRequestsResult>(),
						pullRequests: connected.map(createPullRequest),
					};
					loads.push(load);
					return load.result.promise;
				},
				get: (id: string, domain: string) =>
					Promise.resolve({
						getCurrentAccount: () =>
							Promise.resolve({
								provider: { id: id, name: id, domain: domain, icon: id },
								id: 'me',
								username: 'me',
								name: undefined,
								email: undefined,
								avatarUrl: undefined,
							} satisfies Account),
					}),
			},
			enrichments: { get: () => Promise.resolve([]) },
			git: { isDiscoveringRepositories: undefined, openRepositories: [] },
			storage: { get: () => undefined },
			telemetry: { enabled: false, sendEvent: () => {} },
		} as unknown as Container;

		// KEEP: an active GitLens in the test host already owns these command ids
		sandbox.stub(LaunchpadProvider.prototype as any, 'registerCommands').returns([]);
		sandbox.stub(LaunchpadIndicator.prototype as any, 'registerCommands').returns([]);
		// KEEP: the test window gaining or losing focus must not touch the refresh timer
		sandbox.stub(LaunchpadIndicator.prototype as any, 'onWindowStateChanged');

		provider = new LaunchpadProvider(container);
		indicator = new LaunchpadIndicator(container, provider);

		onReady.fire();
		await clock.tickAsync(1);
		assert.strictEqual(loads.length, 0, 'nothing loads before an integration connects');
	});

	teardown(() => {
		indicator.dispose();
		provider.dispose();
		onDidChangeConnectionState.dispose();
		onReady.dispose();
		sandbox.restore();
	});

	async function connect(integration: ProviderReference, key: string = integration.id): Promise<void> {
		connected.push(integration);
		onDidChangeConnectionState.fire({ key: key, reason: 'connected' });
		await clock.tickAsync(1);
	}

	async function finishLoads(): Promise<void> {
		let load: (typeof loads)[number] | undefined;
		while ((load = loads.find(l => l.result.pending)) != null) {
			load.result.fulfill({ value: load.pullRequests, duration: 1 });
			await clock.tickAsync(1);
		}
	}

	async function read(options?: { force?: boolean }): Promise<{ integrations: string[]; error: Error | undefined }> {
		const reading = provider.getCategorizedItems(options);
		await clock.tickAsync(1);
		await finishLoads();
		const result = await reading;
		return { integrations: (result.items ?? []).map(i => i.provider.id).sort(), error: result.error };
	}

	test('integrations that connect before the load starts are all in the list', async () => {
		connected.push(github, azure);
		onDidChangeConnectionState.fire({ key: github.id, reason: 'connected' });
		onDidChangeConnectionState.fire({ key: azure.id, reason: 'connected' });
		assert.strictEqual(loads.length, 0);
		await clock.tickAsync(1);
		assert.strictEqual(loads.length, 1);
		await finishLoads();

		assert.deepStrictEqual(await read(), { integrations: [azure.id, github.id], error: undefined });
		assert.strictEqual(loads.length, 1);
	});

	test('an integration that connects after the load finishes reloads the list', async () => {
		await connect(github);
		await finishLoads();
		assert.deepStrictEqual(await read(), { integrations: [github.id], error: undefined });
		assert.strictEqual(loads.length, 1);

		await connect(azure);
		assert.strictEqual(loads.length, 2);
		await finishLoads();

		assert.deepStrictEqual(await read(), { integrations: [azure.id, github.id], error: undefined });
		assert.strictEqual(loads.length, 2);
	});

	// TODO: expect 2 loads and both integrations once a connection during a load reloads the list (#6812)
	test('an integration that connects during a load stays out of the cached list until a refresh (known gap)', async () => {
		await connect(github);
		assert.strictEqual(loads.length, 1);
		assert.strictEqual(loads[0].result.pending, true);

		await connect(azure);
		await finishLoads();
		assert.deepStrictEqual(await read(), { integrations: [github.id], error: undefined });
		assert.strictEqual(loads.length, 1);

		await clock.tickAsync(29 * minute);
		assert.deepStrictEqual(await read(), { integrations: [github.id], error: undefined });
		assert.strictEqual(loads.length, 1);

		assert.deepStrictEqual(await read({ force: true }), {
			integrations: [azure.id, github.id],
			error: undefined,
		});
		assert.strictEqual(loads.length, 2);
	});

	// TODO: expect 2 loads and both integrations once `<id>:<domain>` keys reload the list (#6813)
	test('a self-managed integration that connects after the load finishes does not reload the list (known gap)', async () => {
		await connect(github);
		await finishLoads();
		assert.strictEqual(loads.length, 1);

		await connect(githubEnterprise, `${githubEnterprise.id}:${githubEnterprise.domain}`);
		await finishLoads();

		assert.deepStrictEqual(await read(), { integrations: [github.id], error: undefined });
		assert.strictEqual(loads.length, 1);
	});
});
