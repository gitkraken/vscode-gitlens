/* oxlint-disable no-template-curly-in-string -- Tests exercise literal remote URL template tokens */
import * as assert from 'node:assert';
// KEEP: imported first for its side effect, so container.ts's import fan-out initializes before the code under test
import '../../../container.js';
import * as sinon from 'sinon';
import type { MessageItem, MessageOptions } from 'vscode';
import { window } from 'vscode';
import { GitRemote } from '@gitlens/git/models/remote.js';
import { parseGitRemoteUrl } from '@gitlens/git/utils/remote.utils.js';
import { createDisposable } from '@gitlens/utils/disposable.js';
import type { Container } from '../../../container.js';
import type { GlRepository } from '../../../git/models/repository.js';
import type { RemotesConfigLike } from '../../../git/remotes/remoteProviderConfigs.js';
import { verifyRemoteRule } from '../../../git/utils/remoteRules.utils.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { RemoteSetupAgentChannels } from '../remoteSetupAgent.js';

type Response = { ok: boolean; error?: string; pending?: string; links?: Record<string, string> };
type Handler = (request: unknown) => Promise<Response>;

const repoPath = '/repo';
const remoteUrl = 'https://git.example.test/team/app.git';

function createRemote(): GitRemote {
	const [scheme, domain, path] = parseGitRemoteUrl(remoteUrl);
	return new GitRemote(repoPath, 'origin', scheme, domain, path, [
		{ type: 'fetch', url: remoteUrl },
		{ type: 'push', url: remoteUrl },
	]);
}

function createCustomRule(origin: string): { type: 'Custom'; urls: Record<string, string> } {
	return {
		type: 'Custom',
		urls: {
			repository: `${origin}/\${repo}`,
			branches: `${origin}/\${repo}/branches`,
			branch: `${origin}/\${repo}/tree/\${branch}`,
			commit: `${origin}/\${repo}/commit/\${id}`,
			file: `${origin}/\${repo}?path=\${file}\${line}`,
			fileInBranch: `${origin}/\${repo}/blob/\${branch}/\${file}\${line}`,
			fileInCommit: `${origin}/\${repo}/blob/\${id}/\${file}\${line}`,
			fileLine: '#L${line}',
			fileRange: '#L${start}-L${end}',
		},
	};
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

suite('RemoteSetupAgentChannel — cross-origin consent', () => {
	let sandbox: sinon.SinonSandbox;
	let channels: RemoteSetupAgentChannels;
	let handler: Handler | undefined;
	let remotes: GitRemote[];
	let updateAny: sinon.SinonStub;
	let showInformationMessage: sinon.SinonStub;
	let answerModal: ((choice: MessageItem | undefined) => void) | undefined;
	let sendEvent: sinon.SinonStub;

	setup(() => {
		sandbox = sinon.createSandbox();
		handler = undefined;
		answerModal = undefined;

		const remote = createRemote();
		remotes = [remote];

		const repo = {
			path: repoPath,
			opened: true,
			folder: undefined,
			git: { remotes: { getRemotes: () => Promise.resolve(remotes) } },
		} as unknown as GlRepository;

		sendEvent = sandbox.stub();
		const container = {
			ipc: {
				registerHandler: (_route: string, h: Handler) => {
					handler = h;
					return createDisposable(() => {});
				},
			},
			git: { getRepository: (path: string) => (path === repoPath ? repo : undefined) },
			integrations: { getConfigured: () => [] },
			telemetry: { sendEvent: sendEvent },
		} as unknown as Container;

		const get = sandbox.stub(configuration, 'get') as sinon.SinonStub;
		get.callThrough();
		get.withArgs('remotes').returns(undefined);
		const inspect = sandbox.stub(configuration, 'inspect') as sinon.SinonStub;
		inspect.callThrough();
		inspect.withArgs('remotes').returns(undefined);

		updateAny = sandbox.stub(configuration, 'updateAny').callsFake((_section: string, value: unknown) => {
			const rules = value as RemotesConfigLike[];
			const verification = verifyRemoteRule(remote, rules.at(-1)!, undefined, undefined);
			if (verification.status === 'ok') {
				remotes = [
					new GitRemote(
						remote.repoPath,
						remote.name,
						remote.scheme,
						remote.domain,
						remote.path,
						remote.urls,
						verification.provider,
					),
				];
			}
			return Promise.resolve();
		});

		showInformationMessage = sandbox
			.stub(window, 'showInformationMessage')
			.callsFake((_message: string, options?: MessageOptions | MessageItem) => {
				if (options != null && 'modal' in options && options.modal) {
					return new Promise<MessageItem | undefined>(resolve => (answerModal = resolve));
				}
				return Promise.resolve(undefined);
			});

		channels = new RemoteSetupAgentChannels(container);
		channels.open(repoPath, { remote: remote, domain: remote.domain, primary: true }, { source: 'agents' });
	});

	teardown(() => {
		channels.dispose();
		sandbox.restore();
	});

	const send = (body: unknown): Promise<Response> => {
		assert.ok(handler != null, 'the channel registered an IPC handler');
		return handler(body);
	};

	const modalCalls = () =>
		showInformationMessage.getCalls().filter(c => (c.args[1] as MessageOptions | undefined)?.modal === true);

	test('holds a rule linking to another origin for the user, without writing it, and closes the channel', async () => {
		const response = await send({ rule: createCustomRule('https://github.com') });

		assert.strictEqual(response.ok, true);
		assert.strictEqual(response.pending, 'user-confirmation');
		assert.strictEqual(modalCalls().length, 1, 'the user is asked');
		assert.strictEqual(updateAny.callCount, 0, 'nothing is written before the user answers');

		const again = await send({ rule: createCustomRule('https://github.com') });
		assert.strictEqual(again.ok, false);
		assert.strictEqual(modalCalls().length, 1);

		answerModal?.(undefined);
		await settle();
		assert.strictEqual(updateAny.callCount, 0, 'a cancelled confirmation writes nothing');
		assert.ok(
			sendEvent.calledWithMatch('remoteProviders/setup/agent', { outcome: 'discarded', crossOrigin: true }),
		);
	});

	test('saves a rule on the remote origin once, without asking', async () => {
		const response = await send({ rule: createCustomRule('https://git.example.test') });

		assert.strictEqual(response.ok, true);
		assert.strictEqual(response.pending, undefined);
		assert.strictEqual(modalCalls().length, 0);
		assert.strictEqual(updateAny.callCount, 1);
		assert.strictEqual(updateAny.firstCall.args[0], 'gitlens.remotes');
		assert.deepStrictEqual(
			(updateAny.firstCall.args[1] as RemotesConfigLike[]).map(r => r.domain),
			['git.example.test'],
		);
	});

	test('refuses a second save on the same channel after a save', async () => {
		assert.strictEqual((await send({ rule: createCustomRule('https://git.example.test') })).ok, true);

		const again = await send({ rule: createCustomRule('https://git.example.test') });
		assert.strictEqual(again.ok, false);
		assert.ok(again.error);
		assert.strictEqual(updateAny.callCount, 1, 'no second write');
	});
});
