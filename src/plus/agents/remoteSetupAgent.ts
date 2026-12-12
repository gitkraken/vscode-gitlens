import type { Disposable, MessageItem } from 'vscode';
import { l10n, window } from 'vscode';
import { setupRemoteUrlTemplates } from '@gitlens/ai/prompts.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider } from '@gitlens/git/models/remoteProvider.js';
import { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import { isSha, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import { uuid } from '@gitlens/utils/crypto.js';
import type { UnifiedDisposable } from '@gitlens/utils/disposable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { SetUpRemoteProviderCommandArgs } from '../../commands/remoteProviders.js';
import type { RunPromptInAgentCommandArgs, RunPromptInAgentOutcome } from '../../commands/runPromptInAgent.js';
import type { Source, TelemetryEvents } from '../../constants.telemetry.js';
import type { Container } from '../../container.js';
import { getPresentableErrorMessage } from '../../errors.js';
import type { GlRepository } from '../../git/models/repository.js';
import type { RemotesConfigLike } from '../../git/remotes/remoteProviderConfigs.js';
import type { UnrecognizedRemote } from '../../git/utils/-webview/remote.utils.js';
import { getEffectiveRemoteRules } from '../../git/utils/-webview/remote.utils.js';
import type { AgentRemoteRuleType, RemoteRuleFailureReason } from '../../git/utils/remoteRules.utils.js';
import { buildAgentRemoteRule, isLikelySshAlias, verifyRemoteRule } from '../../git/utils/remoteRules.utils.js';
import {
	addRemoteRuleWithErrorToast,
	finishSavedRemoteRule,
	markRemoteHostNoWebInterface,
	showShadowedRemoteRule,
} from '../../quickpicks/remoteSetupPicker.js';
import { executeCommand } from '../../system/-webview/command.js';

type RemoteSetupAgentOutcome = 'dispatched' | 'cancelled' | 'failed';

type RemoteSetupAgentEvent = TelemetryEvents['remoteProviders/setup/agent'];

interface RemoteSetupAgentLinks {
	repository?: string;
	branch?: string;
	commit?: string;
	file?: string;
}

interface RemoteSetupAgentResponse {
	readonly ok: boolean;
	readonly error?: string;
	readonly links?: RemoteSetupAgentLinks;
	readonly pending?: 'user-confirmation';
}

const remoteSetupRoute = 'remote-setup';
const channelLifetimeMs = 30 * 60 * 1000;
const webUrlRegex = /^https?:\/\//i;
const httpUserInfoRegex = /^(https?:\/\/)[^/?#]*@/i;
const urlQueryOrFragmentRegex = /[?#].*$/;

const closedResponse: RemoteSetupAgentResponse = {
	ok: false,
	error: 'This setup is closed; tell the user to start it again from GitLens.',
};

export function canSetUpRemoteWithAgent(container: Container): boolean {
	return container.ai.allowed && (container.ipc.address != null || container.ipc.canStart);
}

export async function setUpRemoteWithAgent(
	container: Container,
	repo: GlRepository,
	target: UnrecognizedRemote,
	source: Source,
): Promise<RemoteSetupAgentOutcome> {
	let channel: RemoteSetupAgentChannel | undefined;
	try {
		await container.ipc.ensureStarted();
		const address = container.ipc.address;
		if (address == null) {
			void window.showWarningMessage(
				l10n.t(
					'Setting up a remote with an agent needs the GitLens local channel, which is not available in this environment.',
				),
			);
			container.telemetry.sendEvent('remoteProviders/setup/agent', { outcome: 'failed' }, source);
			return 'failed';
		}

		channel = container.remoteSetupAgents.open(repo.path, target, source);

		const { prompt } = await container.ai.getPrompt('setup-remote', undefined, {
			repoPath: repo.path,
			remoteName: target.remote.name,
			remoteUrls: target.remote.urls.map(u => `- ${u.type}: ${stripRemoteUrlSecrets(u.url)}`).join('\n'),
			domain: target.domain,
			aliasNote: isLikelySshAlias(target.remote)
				? `${target.domain} looks like an SSH host alias, not a real host name.`
				: '',
			endpoint: `${address}/${channel.route}`,
			token: channel.token,
			urlTemplates: setupRemoteUrlTemplates,
		});

		const outcome = await executeCommand<RunPromptInAgentCommandArgs, RunPromptInAgentOutcome>(
			'gitlens.runPromptInAgent',
			{
				prompt: prompt,
				cwd: repo.path,
				mode: 'agent',
				autoExecute: true,
				source: source.source,
				waitForRetry: true,
			},
		);
		if (outcome !== 'dispatched') {
			channel.close();
		}

		container.telemetry.sendEvent('remoteProviders/setup/agent', { outcome: outcome }, source);
		return outcome;
	} catch (ex) {
		channel?.close();
		Logger.error(ex, 'setUpRemoteWithAgent');
		void window.showErrorMessage(
			l10n.t('Unable to hand {0} to an agent: {1}', target.remote.name, getPresentableErrorMessage(ex)),
		);
		container.telemetry.sendEvent('remoteProviders/setup/agent', { outcome: 'failed' }, source);
		return 'failed';
	}
}

export class RemoteSetupAgentChannels implements Disposable {
	private readonly _channels = new Map<string, RemoteSetupAgentChannel>();

	constructor(private readonly container: Container) {}

	dispose(): void {
		for (const channel of [...this._channels.values()]) {
			channel.close();
		}
	}

	open(repoPath: string, target: UnrecognizedRemote, source: Source): RemoteSetupAgentChannel {
		const key = `${repoPath}\n${target.remote.name}`;
		this._channels.get(key)?.close();

		const channel = new RemoteSetupAgentChannel(this.container, repoPath, target, source, closed => {
			if (this._channels.get(key) === closed) {
				this._channels.delete(key);
			}
		});
		this._channels.set(key, channel);
		return channel;
	}
}

class RemoteSetupAgentChannel {
	readonly route: string = `${remoteSetupRoute}/${uuid()}`;
	readonly token: string = uuid();

	private _closed = false;
	private readonly _registration: UnifiedDisposable;
	private readonly _expiry: ReturnType<typeof setTimeout>;
	private readonly remoteName: string;
	private readonly domain: string;

	constructor(
		private readonly container: Container,
		private readonly repoPath: string,
		target: UnrecognizedRemote,
		private readonly source: Source,
		private readonly onClose: (channel: RemoteSetupAgentChannel) => void,
	) {
		this.remoteName = target.remote.name;
		this.domain = target.domain;
		this._registration = container.ipc.registerHandler<unknown, RemoteSetupAgentResponse>(
			this.route,
			rq => this.handle(rq),
			this.token,
		);
		this._expiry = setTimeout(() => {
			if (this._closed) return;

			this.sendEvent({ outcome: 'expired' });
			this.close();
		}, channelLifetimeMs);
	}

	close(): void {
		if (this._closed) return;

		this._closed = true;
		clearTimeout(this._expiry);
		this._registration.dispose();
		this.onClose(this);
	}

	private async handle(request: unknown): Promise<RemoteSetupAgentResponse> {
		try {
			return await this.handleCore(request);
		} catch (ex) {
			Logger.error(ex, 'RemoteSetupAgentChannel');
			return { ok: false, error: 'GitLens could not handle the request.' };
		}
	}

	private async handleCore(request: unknown): Promise<RemoteSetupAgentResponse> {
		if (this._closed) return closedResponse;
		if (request == null || typeof request !== 'object' || Array.isArray(request)) {
			return {
				ok: false,
				error: 'Send a JSON object: {"preview": true, "rule": {...}}, {"rule": {...}} or {"unresolved": true, "reason": "..."}.',
			};
		}

		const body = request as Record<string, unknown>;
		if (
			(body.preview !== undefined && typeof body.preview !== 'boolean') ||
			(body.unresolved !== undefined && typeof body.unresolved !== 'boolean')
		) {
			return { ok: false, error: '"preview" and "unresolved" must be true or false.' };
		}

		const preview = body.preview === true;

		const repo = this.container.git.getRepository(this.repoPath);
		const remote =
			repo != null ? (await repo.git.remotes.getRemotes()).find(r => r.name === this.remoteName) : undefined;
		// KEEP: no await between this check and the save branch's close(), so a racing second save is refused
		if (this._closed) return closedResponse;

		if (repo == null || remote == null) {
			this.rejectStale(preview);
			return { ok: false, error: 'The remote is no longer in the repository; nothing was saved.' };
		}
		if (remote.provider != null) {
			this.rejectStale(preview);
			return { ok: false, error: 'GitLens already recognizes this remote' };
		}

		if (body.unresolved === true) {
			this.close();
			this.sendEvent({ outcome: 'unresolved' });
			this.showUnresolved().catch((ex: unknown) => Logger.error(ex, 'RemoteSetupAgentChannel'));
			return { ok: true };
		}

		const built = buildAgentRemoteRule(remote, body.rule);
		if ('error' in built) {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', reason: 'invalid' });
			}
			return { ok: false, error: built.error };
		}

		const { rule, type, linkHost } = built;
		const crossHost = linkHost != null;
		const verification = verifyRemoteRule(
			remote,
			rule,
			getEffectiveRemoteRules(repo),
			this.container.integrations.getConfigured(),
		);

		if (verification.status === 'shadowed') {
			if (!preview) {
				this.close();
				this.sendEvent({ outcome: 'rejected', type: type, reason: 'shadowed', crossHost: crossHost });
				showShadowedRemoteRule(repo, this.domain, verification.by);
			}
			return {
				ok: false,
				error: 'An existing gitlens.remotes rule matches this remote first; ask the user to change or remove it',
			};
		}

		if (verification.status === 'failed') {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', type: type, reason: 'unverified', crossHost: crossHost });
			}
			return { ok: false, error: getVerificationFailureMessage(verification.reason) };
		}

		if (preview) {
			const { links } = await getRuleLinks(repo, remote, verification.provider);
			return { ok: true, links: links };
		}

		this.close();

		const { links, commit } = await getRuleLinks(repo, remote, verification.provider);
		if (linkHost == null) {
			const added = await addRemoteRuleWithErrorToast(repo, this.domain, rule);
			if (added == null) {
				return { ok: false, error: 'GitLens could not save the rule to settings.' };
			}

			this.sendEvent({ outcome: 'saved', type: type, crossHost: false });
			finishSavedRemoteRule(this.container, repo, remote.name, this.domain, type, rule, added, this.source).catch(
				(ex: unknown) => Logger.error(ex, 'RemoteSetupAgentChannel'),
			);
			return { ok: true, links: links };
		}

		this.confirmCrossHostRule(repo, linkHost, type, rule, commit).catch((ex: unknown) =>
			Logger.error(ex, 'RemoteSetupAgentChannel'),
		);
		return { ok: true, pending: 'user-confirmation', links: links };
	}

	private rejectStale(preview: boolean): void {
		this.close();
		if (!preview) {
			this.sendEvent({ outcome: 'rejected', reason: 'stale' });
		}
	}

	private async confirmCrossHostRule(
		repo: GlRepository,
		linkHost: string,
		type: AgentRemoteRuleType,
		rule: RemotesConfigLike,
		commit: { sha: string; url: string } | undefined,
	): Promise<void> {
		const save: MessageItem = { title: l10n.t('Save Rule') };
		const discard: MessageItem = { title: l10n.t('Discard') };
		const result = await window.showInformationMessage(
			commit != null
				? l10n.t(
						'The agent set up {0} ({1}) to open links on {2}, like [commit {3}]({4}). Save this rule?',
						this.remoteName,
						this.domain,
						linkHost,
						commit.sha,
						commit.url,
					)
				: l10n.t(
						'The agent set up {0} ({1}) to open links on {2}. Save this rule?',
						this.remoteName,
						this.domain,
						linkHost,
					),
			save,
			discard,
		);
		if (result !== save) {
			this.sendEvent({ outcome: 'discarded', type: type, crossHost: true });
			return;
		}

		const remote = (await repo.git.remotes.getRemotes()).find(r => r.name === this.remoteName);
		if (remote == null || remote.provider != null) return;

		const verification = verifyRemoteRule(
			remote,
			rule,
			getEffectiveRemoteRules(repo),
			this.container.integrations.getConfigured(),
		);
		if (verification.status === 'shadowed') {
			showShadowedRemoteRule(repo, this.domain, verification.by);
			return;
		}
		if (verification.status !== 'ok') return;

		const added = await addRemoteRuleWithErrorToast(repo, this.domain, rule);
		if (added == null) return;

		this.sendEvent({ outcome: 'saved', type: type, crossHost: true });
		await finishSavedRemoteRule(this.container, repo, this.remoteName, this.domain, type, rule, added, this.source);
	}

	private async showUnresolved(): Promise<void> {
		const mark: MessageItem = { title: l10n.t('Mark as No Web Interface') };
		const manual: MessageItem = { title: l10n.t('Set Up Manually') };
		const result = await window.showInformationMessage(
			l10n.t("The agent couldn't find a web interface for {0}.", this.domain),
			mark,
			manual,
		);
		if (result === mark) {
			await markRemoteHostNoWebInterface(this.container, this.domain, this.source);
		} else if (result === manual) {
			void executeCommand<SetUpRemoteProviderCommandArgs>('gitlens.setUpRemoteProvider', {
				repoPath: this.repoPath,
				remote: this.remoteName,
				source: this.source,
			});
		}
	}

	private sendEvent(data: RemoteSetupAgentEvent): void {
		this.container.telemetry.sendEvent('remoteProviders/setup/agent', data, this.source);
	}
}

function getVerificationFailureMessage(reason: RemoteRuleFailureReason): string {
	switch (reason) {
		case 'no-provider':
			return 'GitLens could not match this rule to every URL of the remote; nothing was saved.';
		case 'wrong-type':
			return 'A built-in host or a connected integration claims a URL of this remote first, so this rule would not apply; try another type.';
		case 'no-repo':
			return "The rule matches, but GitLens can't read the repository from every URL of the remote with this type; try another type, or Custom.";
	}
}

async function getRuleLinks(
	repo: GlRepository,
	remote: GitRemote,
	provider: RemoteProvider,
): Promise<{ links: RemoteSetupAgentLinks; commit: { sha: string; url: string } | undefined }> {
	const links: RemoteSetupAgentLinks = {};
	links.repository = await tryGetValue(() => provider.url({ type: RemoteResourceType.Repo }));

	const branch = await tryGetValue(() => repo.git.branches.getBranch());
	const tracked =
		branch?.upstream != null && !branch.upstream.missing && branch.remoteName === remote.name
			? branch.upstream
			: undefined;

	const branchName = tracked?.remoteBranch;
	if (branchName) {
		links.branch = await tryGetValue(() => provider.url({ type: RemoteResourceType.Branch, branch: branchName }));
	}

	let sha: string | undefined;
	for (const ref of [...(tracked != null ? [tracked.name] : []), `${remote.name}/HEAD`]) {
		const resolved = await tryGetValue(async () => (await repo.git.revision.resolveRevision(ref)).sha);
		if (resolved != null && isSha(resolved)) {
			sha = resolved;
			break;
		}
	}
	if (sha == null) return { links: links, commit: undefined };

	const commitSha = sha;
	links.commit = await tryGetValue(() => provider.url({ type: RemoteResourceType.Commit, sha: commitSha }));
	links.file = await tryGetValue(async () => {
		const file = (await repo.git.commits.getCommitFiles(commitSha)).find(f => f.status !== 'D');
		return file != null
			? provider.url({ type: RemoteResourceType.Revision, fileName: file.path, sha: commitSha })
			: undefined;
	});

	return {
		links: links,
		commit:
			links.commit != null
				? {
						sha: shortenRevision(commitSha),
						url: links.commit.replace(/[()]/g, c => (c === '(' ? '%28' : '%29')),
					}
				: undefined,
	};
}

async function tryGetValue<T>(get: () => Promise<T | undefined> | T | undefined): Promise<T | undefined> {
	try {
		return await get();
	} catch {
		return undefined;
	}
}

function stripRemoteUrlSecrets(url: string): string {
	if (!webUrlRegex.test(url)) return url;

	return url.replace(httpUserInfoRegex, '$1').replace(urlQueryOrFragmentRegex, '');
}
