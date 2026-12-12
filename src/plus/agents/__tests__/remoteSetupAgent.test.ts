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
const tipSha = 'a'.repeat(40);
const remoteUrl = 'https://git.example.test/team/app.git';

function createRemote(url: string = remoteUrl): GitRemote {
	const [scheme, domain, path] = parseGitRemoteUrl(url);
	return new GitRemote(repoPath, 'origin', scheme, domain, path, [
		{ type: 'fetch', url: url },
		{ type: 'push', url: url },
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
	let repo: { opened: boolean };
	let tipIsMerge: boolean;
	let open: (remote: GitRemote, options?: { isRealHost?: boolean }) => void;

	setup(() => {
		sandbox = sinon.createSandbox();
		handler = undefined;
		answerModal = undefined;
		tipIsMerge = false;

		const remote = createRemote();
		remotes = [remote];

		const glRepo = {
			path: repoPath,
			opened: true,
			folder: undefined,
			git: {
				remotes: { getRemotes: () => Promise.resolve(remotes) },
				branches: {
					getBranch: () =>
						Promise.resolve({
							remoteName: 'origin',
							upstream: { name: 'origin/main', missing: false, remoteBranch: 'main' },
						}),
				},
				revision: { resolveRevision: () => Promise.resolve({ sha: tipSha }) },
				commits: {
					getCommitFiles: (rev: string) =>
						Promise.resolve(tipIsMerge === rev.endsWith('^2') ? [{ path: 'src/a.ts', status: 'M' }] : []),
				},
			},
		} as unknown as GlRepository;
		repo = glRepo;

		sendEvent = sandbox.stub();
		const container = {
			ipc: {
				registerHandler: (_route: string, h: Handler) => {
					handler = h;
					return createDisposable(() => {});
				},
			},
			git: { getRepository: (path: string) => (path === repoPath ? glRepo : undefined) },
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
		open = (r, options) => {
			remotes = [r];
			channels.open(glRepo, { remote: r, domain: r.domain, primary: true }, { source: 'agents' }, options);
		};
		open(remote);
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

	test('saves a rule for a repository that was already closed when the setup started', async () => {
		repo.opened = false;
		open(remotes[0]);

		assert.strictEqual((await send({ rule: createCustomRule('https://git.example.test') })).ok, true);
		assert.strictEqual(updateAny.callCount, 1);
	});

	test('refuses a rule for a repository closed during the setup', async () => {
		repo.opened = false;

		assert.strictEqual((await send({ rule: createCustomRule('https://git.example.test') })).ok, false);
		assert.strictEqual(updateAny.callCount, 0);
	});

	test('accepts a host type on a host without a dot once the user says it is a real host', async () => {
		const remote = createRemote('git@scm:team/app.git');

		open(remote);
		assert.strictEqual((await send({ preview: true, rule: { type: 'GitLab' } })).ok, false);

		open(remote, { isRealHost: true });
		assert.strictEqual((await send({ preview: true, rule: { type: 'GitLab' } })).ok, true);
	});

	test('previews a link for every template of the rule', async () => {
		const origin = 'https://git.example.test';
		const rule = createCustomRule(origin);
		rule.urls.comparison = `${origin}/\${repo}/compare/\${ref1}\${notation}\${ref2}`;
		rule.urls.createPullRequest = `${origin}/\${repo}/pulls/new?base=\${base}&head=\${head}`;

		const response = await send({ preview: true, rule: rule });

		assert.deepStrictEqual(response.links, {
			repository: `${origin}/team/app`,
			branches: `${origin}/team/app/branches`,
			branch: `${origin}/team/app/tree/main`,
			commit: `${origin}/team/app/commit/${tipSha}`,
			comparison: `${origin}/team/app/compare/main...${tipSha}`,
			createPullRequest: `${origin}/team/app/pulls/new?base=main&head=main`,
			file: `${origin}/team/app?path=src/a.ts`,
			fileInBranch: `${origin}/team/app/blob/main/src/a.ts`,
			fileInCommit: `${origin}/team/app/blob/${tipSha}/src/a.ts`,
			fileLine: `${origin}/team/app/blob/${tipSha}/src/a.ts#L1`,
			fileRange: `${origin}/team/app/blob/${tipSha}/src/a.ts#L1-L2`,
		});
		assert.strictEqual(updateAny.callCount, 0);
	});

	test('previews file links when the remote branch ends in a merge commit', async () => {
		tipIsMerge = true;

		const response = await send({ preview: true, rule: createCustomRule('https://git.example.test') });

		assert.strictEqual(response.links?.fileLine, `https://git.example.test/team/app/blob/${tipSha}/src/a.ts#L1`);
	});

	test('refuses a second save on the same channel after a save', async () => {
		assert.strictEqual((await send({ rule: createCustomRule('https://git.example.test') })).ok, true);

		const again = await send({ rule: createCustomRule('https://git.example.test') });
		assert.strictEqual(again.ok, false);
		assert.ok(again.error);
		assert.strictEqual(updateAny.callCount, 1, 'no second write');
	});
});
