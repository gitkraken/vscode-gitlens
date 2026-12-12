import type { Disposable, MessageItem } from 'vscode';
import { l10n, window } from 'vscode';
import { setupRemoteUrlTemplates } from '@gitlens/ai/prompts.js';
import type { LineRange } from '@gitlens/git/models/lineRange.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider } from '@gitlens/git/models/remoteProvider.js';
import { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import { isSha } from '@gitlens/git/utils/revision.utils.js';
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
import type { AddedRemoteRule, UnrecognizedRemote } from '../../git/utils/-webview/remote.utils.js';
import { getEffectiveRemoteRules } from '../../git/utils/-webview/remote.utils.js';
import type { AgentRemoteRuleType, RemoteRuleFailureReason } from '../../git/utils/remoteRules.utils.js';
import {
	buildAgentRemoteRule,
	getRemoteForAgentLinks,
	hasUnsafeAgentRemoteUrl,
	isLikelySshAlias,
	sanitizeRemoteHostForAgent,
	sanitizeRemoteUrlForAgent,
	verifyRemoteRule,
} from '../../git/utils/remoteRules.utils.js';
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
	branches?: string;
	branch?: string;
	commit?: string;
	comparison?: string;
	createPullRequest?: string;
	file?: string;
	fileInBranch?: string;
	fileInCommit?: string;
	fileLine?: string;
	fileRange?: string;
}

interface RemoteSetupAgentResponse {
	readonly ok: boolean;
	readonly error?: string;
	readonly links?: RemoteSetupAgentLinks;
	readonly pending?: 'user-confirmation';
}

type RemoteSetupAgentTarget =
	| { readonly status: 'current'; readonly repo: GlRepository; readonly remote: GitRemote }
	| { readonly status: 'missing' | 'changed' | 'recognized' };

type RemoteSetupAgentRejection =
	| { readonly reason: 'missing' | 'changed' | 'recognized' | 'unverified' }
	| { readonly reason: 'shadowed'; readonly by: RemotesConfigLike };

type RemoteSetupAgentSave = { readonly added: AddedRemoteRule } | { readonly rejection: RemoteSetupAgentRejection };

const remoteSetupRoute = 'remote-setup';
const channelLifetimeMs = 30 * 60 * 1000;

const closedResponse: RemoteSetupAgentResponse = {
	ok: false,
	error: 'This setup is closed; tell the user to start it again from GitLens.',
};

export function canSetUpRemoteWithAgent(container: Container, remote: GitRemote): boolean {
	return (
		container.ai.allowed &&
		(container.ipc.address != null || container.ipc.canStart) &&
		!hasUnsafeAgentRemoteUrl(remote)
	);
}

export async function setUpRemoteWithAgent(
	container: Container,
	repo: GlRepository,
	target: UnrecognizedRemote,
	source: Source,
	options?: { isRealHost?: boolean },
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

		channel = container.remoteSetupAgents.open(repo, target, source, options);

		const host = sanitizeRemoteHostForAgent(target.domain);
		const { prompt } = await container.ai.getPrompt('setup-remote', undefined, {
			repoPath: repo.path,
			remoteName: target.remote.name,
			remoteUrls: target.remote.urls.map(u => `- ${u.type}: ${sanitizeRemoteUrlForAgent(u.url)}`).join('\n'),
			domain: host,
			aliasNote: !isLikelySshAlias(target.remote)
				? ''
				: options?.isRealHost
					? `The user says ${host} is a real host name, not an SSH host alias.`
					: `${host} looks like an SSH host alias, not a real host name.`,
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
				onRetryOffer: () => channel?.restartExpiry(),
				isCurrent: () => channel?.isCurrent === true,
			},
		);
		// KEEP: a failed dispatch may have copied the prompt for the user to paste, so only a cancel closes the channel
		if (outcome === 'cancelled') {
			channel.close();
		} else {
			channel.restartExpiry();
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

	open(
		repo: GlRepository,
		target: UnrecognizedRemote,
		source: Source,
		options?: { isRealHost?: boolean },
	): RemoteSetupAgentChannel {
		const key = `${repo.path}\n${target.remote.name}`;
		this._channels.get(key)?.close();

		const channel = new RemoteSetupAgentChannel(
			this.container,
			repo,
			target,
			source,
			options?.isRealHost === true,
			closed => {
				if (this._channels.get(key) === closed) {
					this._channels.delete(key);
				}
			},
			current => this._channels.get(key) === current,
		);
		this._channels.set(key, channel);
		return channel;
	}
}

class RemoteSetupAgentChannel {
	readonly route: string = `${remoteSetupRoute}/${uuid()}`;
	readonly token: string = uuid();

	private _closed = false;
	private _shadowedShown = false;
	private readonly _registration: UnifiedDisposable;
	private _expiry: ReturnType<typeof setTimeout> | undefined;
	private readonly repoPath: string;
	private readonly wasOpened: boolean;
	private readonly remoteName: string;
	private readonly domain: string;
	private readonly urls: string;

	constructor(
		private readonly container: Container,
		repo: GlRepository,
		target: UnrecognizedRemote,
		private readonly source: Source,
		private readonly isRealHost: boolean,
		private readonly onClose: (channel: RemoteSetupAgentChannel) => void,
		private readonly isRegistered: (channel: RemoteSetupAgentChannel) => boolean,
	) {
		this.repoPath = repo.path;
		this.wasOpened = repo.opened;
		this.remoteName = target.remote.name;
		this.domain = target.domain;
		this.urls = getRemoteUrlsKey(target.remote);
		this._registration = container.ipc.registerHandler<unknown, RemoteSetupAgentResponse>(
			this.route,
			rq => this.handle(rq),
			this.token,
		);
		this.restartExpiry();
	}

	close(): void {
		if (this._closed) return;

		this._closed = true;
		clearTimeout(this._expiry);
		this._registration.dispose();
		this.onClose(this);
	}

	get isCurrent(): boolean {
		return !this._closed && this.isRegistered(this);
	}

	restartExpiry(): void {
		if (this._closed) return;

		clearTimeout(this._expiry);
		this._expiry = setTimeout(() => {
			if (this._closed) return;

			this.sendEvent({ outcome: 'expired' });
			this.close();
		}, channelLifetimeMs);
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

		this.restartExpiry();
		if (request == null || typeof request !== 'object' || Array.isArray(request)) {
			return {
				ok: false,
				error: 'Send a JSON object: {"preview": true, "rule": {...}}, {"rule": {...}} or {"unresolved": true}.',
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

		const current = await this.getTarget();
		// KEEP: no await between this check and the save branch's close(), so a racing second save is refused
		if (this._closed) return closedResponse;

		if (current.status !== 'current') {
			this.close();
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', reason: 'stale' });
			}
			return { ok: false, error: getRejectionMessage({ reason: current.status }) };
		}

		const { repo, remote } = current;

		if (body.unresolved === true) {
			this.close();
			this.sendEvent({ outcome: 'unresolved' });
			this.showUnresolved().catch((ex: unknown) => Logger.error(ex, 'RemoteSetupAgentChannel'));
			return { ok: true };
		}

		if (hasUnsafeAgentRemoteUrl(remote)) {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', reason: 'invalid' });
			}
			return {
				ok: false,
				error: "This remote's URL carries a query, fragment or credentials, so GitLens won't build links from it.",
			};
		}

		const built = buildAgentRemoteRule(remote, body.rule, { isRealHost: this.isRealHost });
		if ('error' in built) {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', reason: 'invalid' });
			}
			return { ok: false, error: built.error };
		}

		const { rule, type, linkOrigin, crossOrigin } = built;
		const verification = verifyRemoteRule(
			remote,
			rule,
			getEffectiveRemoteRules(repo),
			this.container.integrations.getConfigured(),
		);

		if (verification.status === 'shadowed') {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', type: type, reason: 'shadowed', crossOrigin: crossOrigin });
				if (!this._shadowedShown) {
					this._shadowedShown = true;
					showShadowedRemoteRule(repo, this.domain, verification.by);
				}
			}
			return {
				ok: false,
				error: 'An existing gitlens.remotes rule matches this remote first; ask the user to change or remove it, then send the rule again.',
			};
		}

		if (verification.status === 'failed') {
			if (!preview) {
				this.sendEvent({ outcome: 'rejected', type: type, reason: 'unverified', crossOrigin: crossOrigin });
			}
			return { ok: false, error: getVerificationFailureMessage(verification.reason) };
		}

		const linkProvider = this.getLinkProvider(repo, remote, rule);
		if (preview) {
			return { ok: true, links: await getRuleLinks(repo, remote.name, linkProvider) };
		}

		this.close();

		const links = await getRuleLinks(repo, remote.name, linkProvider);
		if (crossOrigin && linkOrigin != null) {
			this.confirmCrossOriginRule(type, rule, linkOrigin, links, linkProvider).catch((ex: unknown) =>
				Logger.error(ex, 'RemoteSetupAgentChannel'),
			);
			return { ok: true, pending: 'user-confirmation', links: links };
		}

		const saved = await this.save(repo, rule);
		if (saved == null) return { ok: false, error: 'GitLens could not save the rule to settings.' };
		if ('rejection' in saved) {
			this.sendRejected(saved.rejection, type, false);
			if (saved.rejection.reason === 'shadowed' && !this._shadowedShown) {
				this._shadowedShown = true;
				showShadowedRemoteRule(repo, this.domain, saved.rejection.by);
			}
			return { ok: false, error: getRejectionMessage(saved.rejection) };
		}

		this.sendEvent({ outcome: 'saved', type: type, crossOrigin: false });
		finishSavedRemoteRule(
			this.container,
			repo,
			remote.name,
			this.domain,
			type,
			rule,
			saved.added,
			this.source,
			linkProvider ?? null,
		).catch((ex: unknown) => Logger.error(ex, 'RemoteSetupAgentChannel'));
		return { ok: true, links: links };
	}

	private async getTarget(): Promise<RemoteSetupAgentTarget> {
		const repo = this.container.git.getRepository(this.repoPath);
		if (repo?.path !== this.repoPath || (this.wasOpened && !repo.opened)) return { status: 'missing' };

		const remotes = await repo.git.remotes.getRemotes();
		if (this.container.git.getRepository(this.repoPath) !== repo || (this.wasOpened && !repo.opened)) {
			return { status: 'missing' };
		}

		const remote = remotes.find(r => r.name === this.remoteName);
		if (remote == null) return { status: 'missing' };
		if (remote.provider != null) return { status: 'recognized' };
		if (getRemoteUrlsKey(remote) !== this.urls) return { status: 'changed' };

		return { status: 'current', repo: repo, remote: remote };
	}

	private getLinkProvider(
		repo: GlRepository,
		remote: GitRemote,
		rule: RemotesConfigLike,
	): RemoteProvider | undefined {
		const verification = verifyRemoteRule(
			getRemoteForAgentLinks(remote),
			rule,
			getEffectiveRemoteRules(repo),
			this.container.integrations.getConfigured(),
		);
		if (verification.status !== 'ok') {
			Logger.warn(`RemoteSetupAgentChannel: the sanitized copy of remote '${remote.name}' did not verify`);
			return undefined;
		}

		return verification.provider;
	}

	private async revalidate(rule: RemotesConfigLike): Promise<RemoteSetupAgentRejection | undefined> {
		const current = await this.getTarget();
		if (current.status !== 'current') return { reason: current.status };

		const verification = verifyRemoteRule(
			current.remote,
			rule,
			getEffectiveRemoteRules(current.repo),
			this.container.integrations.getConfigured(),
		);
		if (verification.status === 'shadowed') return { reason: 'shadowed', by: verification.by };

		return verification.status === 'ok' ? undefined : { reason: 'unverified' };
	}

	private async save(repo: GlRepository, rule: RemotesConfigLike): Promise<RemoteSetupAgentSave | undefined> {
		const result: { rejection?: RemoteSetupAgentRejection } = {};
		const added = await addRemoteRuleWithErrorToast(repo, this.domain, rule, async () => {
			result.rejection = await this.revalidate(rule);
			return result.rejection == null;
		});
		if (added != null) return { added: added };

		return result.rejection != null ? { rejection: result.rejection } : undefined;
	}

	private async confirmCrossOriginRule(
		type: AgentRemoteRuleType,
		rule: RemotesConfigLike,
		linkOrigin: string,
		links: RemoteSetupAgentLinks,
		linkProvider: RemoteProvider | undefined,
	): Promise<void> {
		const save: MessageItem = { title: l10n.t('Save Rule') };
		const example = links.commit ?? links.repository;
		const result = await window.showInformationMessage(
			l10n.t("Save the agent's rule for {0} ({1})?", this.remoteName, this.domain),
			{
				modal: true,
				detail:
					example != null
						? l10n.t('Links for {0} will open on {1}, like {2}', this.domain, linkOrigin, example)
						: l10n.t('Links for {0} will open on {1}', this.domain, linkOrigin),
			},
			save,
		);
		if (result !== save) {
			this.sendEvent({ outcome: 'discarded', type: type, crossOrigin: true });
			return;
		}

		const repo = this.container.git.getRepository(this.repoPath);
		if (repo?.path !== this.repoPath) {
			this.explainNotSaved({ reason: 'missing' }, type, undefined);
			return;
		}

		const saved = await this.save(repo, rule);
		if (saved == null) return;
		if ('rejection' in saved) {
			this.explainNotSaved(saved.rejection, type, repo);
			return;
		}

		this.sendEvent({ outcome: 'saved', type: type, crossOrigin: true });
		await finishSavedRemoteRule(
			this.container,
			repo,
			this.remoteName,
			this.domain,
			type,
			rule,
			saved.added,
			this.source,
			linkProvider ?? null,
		);
	}

	private explainNotSaved(
		rejection: RemoteSetupAgentRejection,
		type: AgentRemoteRuleType,
		repo: GlRepository | undefined,
	): void {
		this.sendRejected(rejection, type, true);

		if (rejection.reason === 'shadowed') {
			if (repo != null) {
				showShadowedRemoteRule(repo, this.domain, rejection.by);
			}
			return;
		}

		void window.showInformationMessage(
			rejection.reason === 'recognized'
				? l10n.t("The remote {0} was set up another way, so the agent's rule wasn't saved.", this.remoteName)
				: l10n.t("The agent's rule no longer matches the remote {0}, so it wasn't saved.", this.remoteName),
		);
	}

	private async showUnresolved(): Promise<void> {
		const manual: MessageItem = { title: l10n.t('Set Up Manually') };
		const mark: MessageItem = { title: l10n.t('Mark as No Web Interface') };
		const result = await window.showInformationMessage(
			l10n.t("The agent couldn't work out how to set up {0}.", this.domain),
			manual,
			mark,
		);
		if (result === mark) {
			if ((await this.getTarget()).status !== 'current') {
				void window.showInformationMessage(
					l10n.t(
						"The remote {0} changed while the agent worked, so {1} wasn't marked as having no web interface.",
						this.remoteName,
						this.domain,
					),
				);
				return;
			}

			await markRemoteHostNoWebInterface(this.container, this.domain, this.source);
		} else if (result === manual) {
			void executeCommand<SetUpRemoteProviderCommandArgs>('gitlens.setUpRemoteProvider', {
				repoPath: this.repoPath,
				remote: this.remoteName,
				source: this.source,
			});
		}
	}

	private sendRejected(rejection: RemoteSetupAgentRejection, type: AgentRemoteRuleType, crossOrigin: boolean): void {
		this.sendEvent({
			outcome: 'rejected',
			type: type,
			reason: rejection.reason === 'shadowed' || rejection.reason === 'unverified' ? rejection.reason : 'stale',
			crossOrigin: crossOrigin,
		});
	}

	private sendEvent(data: RemoteSetupAgentEvent): void {
		this.container.telemetry.sendEvent('remoteProviders/setup/agent', data, this.source);
	}
}

function getRejectionMessage(rejection: RemoteSetupAgentRejection): string {
	switch (rejection.reason) {
		case 'missing':
			return 'The remote is no longer in the repository; nothing was saved.';
		case 'changed':
			return "The remote's URLs changed since this setup started; nothing was saved. Tell the user to start it again from GitLens.";
		case 'recognized':
			return 'GitLens already recognizes this remote; nothing was saved.';
		case 'unverified':
			return 'The rule no longer matches this remote; nothing was saved.';
		case 'shadowed':
			return 'An existing gitlens.remotes rule now matches this remote first; nothing was saved.';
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

function getRemoteUrlsKey(remote: GitRemote): string {
	return remote.urls
		.map(u => `${u.type} ${u.url}`)
		.sort()
		.join('\n');
}

async function getRuleLinks(
	repo: GlRepository,
	remoteName: string,
	provider: RemoteProvider | undefined,
): Promise<RemoteSetupAgentLinks> {
	const links: RemoteSetupAgentLinks = {};
	if (provider == null) return links;

	links.repository = await tryGetValue(() => provider.url({ type: RemoteResourceType.Repo }));
	links.branches = await tryGetValue(() => provider.url({ type: RemoteResourceType.Branches }));

	const branch = await tryGetValue(() => repo.git.branches.getBranch());
	const tracked =
		branch?.upstream != null && !branch.upstream.missing && branch.remoteName === remoteName
			? branch.upstream
			: undefined;

	const branchName = tracked?.remoteBranch;
	if (branchName) {
		links.branch = await tryGetValue(() => provider.url({ type: RemoteResourceType.Branch, branch: branchName }));
		const side = { branch: branchName, remote: { name: remoteName, path: provider.path, url: '' } };
		links.createPullRequest = await tryGetValue(() =>
			provider.url({
				type: RemoteResourceType.CreatePullRequest,
				repoPath: repo.path,
				base: side,
				head: side,
			}),
		);
	}

	const sha = await getRemoteTipSha(repo, remoteName, tracked?.name);
	if (sha == null) return links;

	links.commit = await tryGetValue(() => provider.url({ type: RemoteResourceType.Commit, sha: sha }));
	links.comparison = await tryGetValue(() =>
		provider.url({ type: RemoteResourceType.Comparison, base: branchName ?? sha, head: sha }),
	);

	const getFileName = (rev: string) =>
		tryGetValue(async () => (await repo.git.commits.getCommitFiles(rev)).find(f => f.status !== 'D')?.path);
	const fileName = (await getFileName(sha)) ?? (await getFileName(`${sha}^2`));
	if (fileName == null) return links;

	links.file = await tryGetValue(() => provider.url({ type: RemoteResourceType.File, fileName: fileName }));
	if (branchName) {
		links.fileInBranch = await tryGetValue(() =>
			provider.url({ type: RemoteResourceType.File, fileName: fileName, branchOrTag: branchName }),
		);
	}

	const getFileInCommitLink = (range?: LineRange) =>
		tryGetValue(() =>
			provider.url({ type: RemoteResourceType.Revision, fileName: fileName, sha: sha, range: range }),
		);
	links.fileInCommit = await getFileInCommitLink();
	links.fileLine = await getFileInCommitLink({ startLine: 1, startCharacter: 1, endLine: 1, endCharacter: 1 });
	links.fileRange = await getFileInCommitLink({ startLine: 1, startCharacter: 1, endLine: 2, endCharacter: 1 });

	return links;
}

async function getRemoteTipSha(
	repo: GlRepository,
	remoteName: string,
	upstream: string | undefined,
): Promise<string | undefined> {
	for (const ref of [...(upstream != null ? [upstream] : []), `${remoteName}/HEAD`]) {
		const resolved = await tryGetValue(async () => (await repo.git.revision.resolveRevision(ref)).sha);
		if (resolved != null && isSha(resolved)) return resolved;
	}

	const branches = await tryGetValue(() =>
		repo.git.branches.getBranches({ filter: b => b.remote && b.remoteName === remoteName }),
	);
	return branches?.values.filter(b => b.sha != null && isSha(b.sha)).sort((a, b) => a.name.localeCompare(b.name))[0]
		?.sha;
}

async function tryGetValue<T>(get: () => Promise<T | undefined> | T | undefined): Promise<T | undefined> {
	try {
		return await get();
	} catch {
		return undefined;
	}
}
