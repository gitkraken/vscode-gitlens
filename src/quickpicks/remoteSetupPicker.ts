import type { MessageItem } from 'vscode';
import { ConfigurationTarget, l10n, ThemeIcon, Uri, window, workspace } from 'vscode';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider } from '@gitlens/git/models/remoteProvider.js';
import { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import { isSha, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import type { SupportedCloudIntegrationIds } from '@gitlens/integrations/constants.js';
import { GitSelfManagedHostIntegrationId } from '@gitlens/integrations/constants.js';
import { promisifyDeferred } from '@gitlens/utils/event.js';
import { Logger } from '@gitlens/utils/logger.js';
import { wait } from '@gitlens/utils/promise.js';
import type { ConnectCloudIntegrationsCommandArgs } from '../commands/cloudIntegrations.js';
import type { Source } from '../constants.telemetry.js';
import type { Container } from '../container.js';
import { getPresentableErrorMessage } from '../errors.js';
import type { GlRepository, RepositoryChangeEvent } from '../git/models/repository.js';
import type { RemotesConfigLike } from '../git/remotes/remoteProviderConfigs.js';
import type { AddedRemoteRule, UnrecognizedRemote } from '../git/utils/-webview/remote.utils.js';
import {
	addRemoteRule,
	getEffectiveRemoteRules,
	getNoWebInterfaceRemotes,
	getRemoteHostDomain,
	getRemoteRulesTarget,
	getUnrecognizedRemotes,
	setRemoteHostNoWebInterface,
} from '../git/utils/-webview/remote.utils.js';
import type { AgentRemoteRuleType, RemoteHostType } from '../git/utils/remoteRules.utils.js';
import {
	getRemoteHostTypes,
	isLikelySshAlias,
	proposeRemoteRule,
	verifyRemoteRule,
} from '../git/utils/remoteRules.utils.js';
import { canSetUpRemoteWithAgent, setUpRemoteWithAgent } from '../plus/agents/remoteSetupAgent.js';
import { executeCommand } from '../system/-webview/command.js';
import { getQuickPickIgnoreFocusOut } from '../system/-webview/vscode.js';
import { openTextEditor } from '../system/-webview/vscode/editors.js';
import type { SettingsRemotesRequest } from '../webviews/settings/protocol.js';
import type { QuickPickItemOfT, QuickPickSeparator } from './items/common.js';
import { createQuickPickItemOfT, createQuickPickSeparator } from './items/common.js';

export type RemoteSetupResult =
	| { readonly status: 'linked'; readonly remote: GitRemote<RemoteProvider>; readonly provider: RemoteProvider }
	| { readonly status: 'nothingToSetUp'; readonly reason: 'recognized' | 'marked' | 'missing' | 'noHost' }
	| { readonly status: 'delegated'; readonly remote: string }
	| { readonly status: 'noWebInterface' | 'openedSettings' | 'cancelled' };

type RemoteSetupOptions = {
	readonly remote?: string;
	readonly source: Source;
	readonly onAskAgain?: () => void;
};

type NoWebInterfaceRemote = Pick<UnrecognizedRemote, 'remote' | 'domain'>;

type RemoteSetupChooserPick = { readonly remote: NoWebInterfaceRemote; readonly askAgain: boolean };

type RemoteRulesScope = 'user' | 'workspace' | 'workspaceFolder';

type RemoteSetupChoice =
	| { readonly action: 'hostType'; readonly type: RemoteHostType }
	| { readonly action: 'custom' }
	| { readonly action: 'agent' }
	| { readonly action: 'noWebInterface' };

type RemoteAliasChoice = RemoteSetupChoice | { readonly action: 'realHost' };

interface LinkedConfirmation {
	readonly domain: string;
	readonly type: AgentRemoteRuleType;
	readonly rule: RemotesConfigLike;
	readonly added: AddedRemoteRule;
	readonly scope: RemoteRulesScope;
	readonly source: Source;
	readonly exampleProvider: RemoteProvider | null | undefined;
}

const remoteHostTypeIcons: Record<RemoteHostType, string> = {
	GitHub: 'gitlens-provider-github',
	GitLab: 'gitlens-provider-gitlab',
	BitbucketServer: 'gitlens-provider-bitbucket',
	Gitea: 'gitlens-provider-gitea',
	AzureDevOps: 'gitlens-provider-azdo',
	Gerrit: 'gitlens-provider-gerrit',
};

const selfManagedIntegrationIds: Partial<Record<AgentRemoteRuleType, SupportedCloudIntegrationIds>> = {
	GitHub: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
	GitLab: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
	BitbucketServer: GitSelfManagedHostIntegrationId.BitbucketServer,
	AzureDevOps: GitSelfManagedHostIntegrationId.AzureDevOpsServer,
};

export async function showRemoteSetupFlow(
	container: Container,
	repo: GlRepository,
	options: RemoteSetupOptions,
): Promise<RemoteSetupResult> {
	const { source } = options;
	const wasOpened = repo.opened;

	const unrecognized = await getUnrecognizedRemotes(repo);

	let target: UnrecognizedRemote | undefined;
	if (options.remote != null) {
		target = unrecognized.find(r => r.remote.name === options.remote);
		if (target == null) return explainNothingToSetUp(container, repo, options);
	} else {
		if (!unrecognized.length) return explainNothingToSetUp(container, repo, options);

		target = unrecognized.find(r => r.primary) ?? (unrecognized.length === 1 ? unrecognized[0] : undefined);
		if (target == null) return showRemoteSetupChooser(container, unrecognized, [], source);
	}

	const alias = isLikelySshAlias(target.remote);
	const { types, hinted } = alias ? { types: [], hinted: 0 } : getRemoteHostTypes(target.remote);

	container.telemetry.sendEvent(
		'remoteProviders/setup/started',
		{ alias: alias, hinted: hinted !== 0, unrecognizedCount: unrecognized.length },
		source,
	);

	let aliasPicker = alias;
	let hostTypes = { types: types, hinted: hinted };
	let choice: RemoteSetupChoice | undefined;
	while (true) {
		let picked = aliasPicker
			? await pickAliasChoice(container, target)
			: await pickHostChoice(container, target, hostTypes.types, hostTypes.hinted);
		if (picked?.action === 'realHost') {
			aliasPicker = false;
			hostTypes = getRemoteHostTypes(target.remote);
			picked = await pickHostChoice(container, target, hostTypes.types, hostTypes.hinted);
		}
		choice = picked;

		container.telemetry.sendEvent(
			'remoteProviders/setup/action',
			choice == null
				? { action: 'cancelled' }
				: { action: choice.action, type: choice.action === 'hostType' ? choice.type : undefined },
			source,
		);
		if (choice?.action !== 'agent') break;

		const outcome = await setUpRemoteWithAgent(container, repo, target, source, { isRealHost: !aliasPicker });
		if (outcome === 'dispatched') return { status: 'delegated', remote: target.remote.name };
		if (outcome === 'failed') return { status: 'cancelled' };

		const targetName: string = target.remote.name;
		const refreshed: UnrecognizedRemote | undefined = (await getUnrecognizedRemotes(repo)).find(
			r => r.remote.name === targetName,
		);
		if (container.git.getRepository(repo.path) !== repo || (wasOpened && !repo.opened)) {
			return { status: 'cancelled' };
		}

		if (refreshed == null) {
			return explainNothingToSetUp(container, repo, { ...options, remote: targetName });
		}

		if (!areSameRemoteUrls(refreshed.remote, target.remote)) {
			const refreshedAlias = isLikelySshAlias(refreshed.remote);
			aliasPicker = refreshedAlias;
			hostTypes = refreshedAlias ? { types: [], hinted: 0 } : getRemoteHostTypes(refreshed.remote);
		}
		target = refreshed;
	}

	switch (choice?.action) {
		case 'hostType':
			return setUpRemoteHostType(container, repo, target, choice.type, source);

		case 'custom': {
			const domain = target.remote.domain.toLowerCase();
			const opened = openRemotesSettings(repo, getEffectiveRemoteRulesScope(repo), {
				kind: 'draft',
				type: 'Custom',
				domain: domain,
			});
			if (opened === 'folder') {
				void window.showInformationMessage(
					l10n.t(
						"Add a {0} rule for {1} to {2} in this folder's settings.",
						'Custom',
						domain,
						'gitlens.remotes',
					),
				);
			}
			return { status: 'openedSettings' };
		}

		case 'noWebInterface':
			await markRemoteHostNoWebInterface(container, target.domain, source);
			return { status: 'noWebInterface' };

		default:
			return { status: 'cancelled' };
	}
}

function areSameRemoteUrls(a: GitRemote, b: GitRemote): boolean {
	const key = (r: GitRemote): string =>
		r.urls
			.map(u => `${u.type} ${u.url}`)
			.sort()
			.join('\n');
	return key(a) === key(b);
}

export async function markRemoteHostNoWebInterface(
	container: Container,
	domain: string,
	source: Source | undefined,
): Promise<void> {
	await setRemoteHostNoWebInterface(domain, true);
	void showNoWebInterfaceConfirmation(container, domain, source);
}

export async function unmarkRemoteHostNoWebInterface(
	container: Container,
	domain: string,
	source: Source | undefined,
): Promise<void> {
	await setRemoteHostNoWebInterface(domain, false);
	container.telemetry.sendEvent('remoteProviders/setup/undone', { kind: 'noWebInterface' }, source);
}

export async function showRemoteSetupChooser(
	container: Container,
	unrecognized: readonly UnrecognizedRemote[],
	marked: readonly NoWebInterfaceRemote[],
	source: Source,
): Promise<RemoteSetupResult> {
	const getRepoName = getRepoNameResolver(container, [...unrecognized, ...marked]);

	const items: (QuickPickItemOfT<RemoteSetupChooserPick> | QuickPickSeparator)[] = unrecognized.map(r =>
		createQuickPickItemOfT(
			{
				label: r.remote.name,
				description: r.domain,
				detail: getRepoName(r),
				iconPath: new ThemeIcon('cloud'),
			},
			{ remote: r, askAgain: false },
		),
	);
	if (unrecognized.length && marked.length) {
		items.push(createQuickPickSeparator(l10n.t('Hosts Marked as Having No Web Interface')));
	}
	items.push(...createNoWebInterfaceHostItems(marked, getRepoName, m => ({ remote: m, askAgain: true })));

	const pick = await showQuickPickOfT(
		unrecognized.length ? l10n.t('Set Up Remote Provider') : l10n.t('Hosts Marked as Having No Web Interface'),
		unrecognized.length
			? l10n.t("Choose a remote GitLens doesn't recognize")
			: l10n.t('No remote needs setup. Choose a host to ask about again'),
		items,
	);
	if (pick == null) return { status: 'cancelled' };
	if (pick.askAgain) return askAgainAboutRemote(container, pick.remote, source);

	const repo = container.git.getRepository(pick.remote.remote.repoPath);
	if (repo == null) return { status: 'cancelled' };

	return showRemoteSetupFlow(container, repo, { remote: pick.remote.remote.name, source: source });
}

async function askAgainAboutRemote(
	container: Container,
	marked: NoWebInterfaceRemote,
	source: Source,
): Promise<RemoteSetupResult> {
	await unmarkRemoteHostNoWebInterface(container, marked.domain, source);

	const repo = container.git.getRepository(marked.remote.repoPath);
	if (repo == null) return { status: 'cancelled' };

	return showRemoteSetupFlow(container, repo, { remote: marked.remote.name, source: source });
}

async function explainNothingToSetUp(
	container: Container,
	repo: GlRepository,
	options: RemoteSetupOptions,
): Promise<RemoteSetupResult> {
	const remotes = await repo.git.remotes.getRemotes();

	if (options.remote != null) {
		const remote = remotes.find(r => r.name === options.remote);
		if (remote == null) {
			void window.showInformationMessage(l10n.t('{0} has no remote named {1}.', repo.name, options.remote));
			return { status: 'nothingToSetUp', reason: 'missing' };
		}

		const domain = getRemoteHostDomain(remote);
		if (remote.provider != null) {
			void window.showInformationMessage(
				l10n.t('GitLens already recognizes {0} ({1}).', domain ?? remote.provider.domain, remote.name),
			);
			return { status: 'nothingToSetUp', reason: 'recognized' };
		}

		if (domain == null) {
			void window.showInformationMessage(l10n.t('The remote {0} has no host to set up.', remote.name));
			return { status: 'nothingToSetUp', reason: 'noHost' };
		}

		void showNoWebInterfaceExplanation(
			container,
			l10n.t('{0} ({1}) is marked as having no web interface.', domain, remote.name),
			[{ remote: remote, domain: domain }],
			options,
		);
		return { status: 'nothingToSetUp', reason: 'marked' };
	}

	if (remotes.some(r => r.provider != null)) {
		void window.showInformationMessage(
			l10n.t('GitLens recognizes every remote in {0} that has a web interface.', repo.name),
		);
		return { status: 'nothingToSetUp', reason: 'recognized' };
	}

	const marked = await getNoWebInterfaceRemotes(repo);
	if (marked.length) {
		void showNoWebInterfaceExplanation(
			container,
			l10n.t('The remote hosts in {0} are marked as having no web interface.', repo.name),
			marked,
			options,
		);
		return { status: 'nothingToSetUp', reason: 'marked' };
	}

	void window.showInformationMessage(l10n.t('{0} has no remote with a web interface.', repo.name));
	return { status: 'nothingToSetUp', reason: 'noHost' };
}

async function showNoWebInterfaceExplanation(
	container: Container,
	message: string,
	marked: readonly NoWebInterfaceRemote[],
	options: RemoteSetupOptions,
): Promise<void> {
	const askAgain: MessageItem = { title: l10n.t('Ask Again') };
	const result = await window.showInformationMessage(message, askAgain);
	if (result !== askAgain) return;

	const chosen =
		new Set(marked.map(m => m.domain)).size === 1 ? marked[0] : await pickNoWebInterfaceHost(container, marked);
	if (chosen == null) return;

	if (options.onAskAgain == null) {
		void askAgainAboutRemote(container, chosen, options.source);
		return;
	}

	await unmarkRemoteHostNoWebInterface(container, chosen.domain, options.source);
	options.onAskAgain();
}

async function setUpRemoteHostType(
	container: Container,
	repo: GlRepository,
	target: UnrecognizedRemote,
	type: RemoteHostType,
	source: Source,
): Promise<RemoteSetupResult> {
	const { remote, domain } = target;

	const rule = proposeRemoteRule(remote, type);
	const verification = verifyRemoteRule(
		remote,
		rule,
		getEffectiveRemoteRules(repo),
		container.integrations.getConfigured(),
	);

	if (verification.status === 'shadowed') {
		container.telemetry.sendEvent('remoteProviders/setup/completed', { result: 'shadowed', type: type }, source);

		showShadowedRemoteRule(repo, domain, verification.by);
		return { status: 'openedSettings' };
	}

	if (verification.status === 'failed') {
		container.telemetry.sendEvent(
			'remoteProviders/setup/completed',
			{ result: 'unverified', type: type, reason: verification.reason },
			source,
		);

		const label = getRemoteHostTypeLabel(type);
		const opened = openRemotesSettings(repo, getEffectiveRemoteRulesScope(repo), {
			kind: 'draft',
			type: type,
			domain: rule.domain ?? undefined,
			regex: rule.regex ?? undefined,
		});
		void window.showInformationMessage(
			opened === 'folder'
				? l10n.t(
						"GitLens couldn't confirm a {0} rule for {1} matches every URL of {2}. To use it anyway, add {3} to {4} in this folder's settings.",
						label,
						domain,
						remote.name,
						JSON.stringify(rule),
						'gitlens.remotes',
					)
				: l10n.t(
						"GitLens couldn't confirm a {0} rule for {1} matches every URL of {2}. Review it in Custom Remotes.",
						label,
						domain,
						remote.name,
					),
		);
		return { status: 'openedSettings' };
	}

	return saveRemoteRule(container, repo, remote.name, domain, type, rule, source);
}

export function showShadowedRemoteRule(repo: GlRepository, domain: string, by: RemotesConfigLike): void {
	const scope = getEffectiveRemoteRulesScope(repo);
	void window.showInformationMessage(getShadowedMessage(scope, domain));
	openRemoteRule(repo, scope, by);
}

async function saveRemoteRule(
	container: Container,
	repo: GlRepository,
	remoteName: string,
	domain: string,
	type: AgentRemoteRuleType,
	rule: RemotesConfigLike,
	source: Source,
): Promise<RemoteSetupResult> {
	const added = await addRemoteRuleWithErrorToast(repo, domain, rule);
	if (added == null) return { status: 'cancelled' };

	return finishSavedRemoteRule(container, repo, remoteName, domain, type, rule, added, source);
}

export async function addRemoteRuleWithErrorToast(
	repo: GlRepository,
	domain: string,
	rule: RemotesConfigLike,
	revalidate?: () => Promise<boolean> | boolean,
): Promise<AddedRemoteRule | undefined> {
	try {
		return await addRemoteRule(repo, rule, revalidate);
	} catch (ex) {
		Logger.error(ex, 'showRemoteSetupFlow');
		void window.showErrorMessage(
			l10n.t('Unable to save the rule for {0}: {1}', domain, getPresentableErrorMessage(ex)),
		);
		return undefined;
	}
}

export async function finishSavedRemoteRule(
	container: Container,
	repo: GlRepository,
	remoteName: string,
	domain: string,
	type: AgentRemoteRuleType,
	rule: RemotesConfigLike,
	added: AddedRemoteRule,
	source: Source,
	exampleProvider?: RemoteProvider | null,
): Promise<RemoteSetupResult> {
	const confirmation: LinkedConfirmation = {
		domain: domain,
		type: type,
		rule: rule,
		added: added,
		scope: toRemoteRulesScope(added.target),
		source: source,
		exampleProvider: exampleProvider,
	};

	const linked = await waitForRemoteProvider(container, repo, remoteName);
	container.telemetry.sendEvent(
		'remoteProviders/setup/completed',
		{ result: linked != null ? 'linked' : 'notPickedUp', type: type, target: confirmation.scope },
		source,
	);

	if (linked == null) {
		void showNotPickedUpMessage(container, repo, remoteName, confirmation);
		return { status: 'cancelled' };
	}

	void showLinkedConfirmation(container, repo, linked, confirmation);
	return { status: 'linked', remote: linked, provider: linked.provider };
}

async function waitForRemoteProvider(
	container: Container,
	repo: GlRepository,
	remoteName: string,
	timeoutMs: number = 3000,
): Promise<GitRemote<RemoteProvider> | undefined> {
	const remote = await findRemoteWithProvider(repo, remoteName);
	if (remote != null) return remote;

	const changed = promisifyDeferred<RepositoryChangeEvent, void>(
		container.git.onDidChangeRepository,
		(e, resolve) => {
			if (e.repository.path === repo.path && e.changed('remotes')) {
				resolve();
			}
		},
	);

	try {
		await Promise.race([changed.promise, wait(timeoutMs)]);
	} finally {
		changed.cancel();
	}

	return findRemoteWithProvider(repo, remoteName);
}

async function findRemoteWithProvider(
	repo: GlRepository,
	remoteName: string,
): Promise<GitRemote<RemoteProvider> | undefined> {
	const remote = (await repo.git.remotes.getRemotes()).find(r => r.name === remoteName);
	return remote?.provider != null ? (remote as GitRemote<RemoteProvider>) : undefined;
}

async function showLinkedConfirmation(
	container: Container,
	repo: GlRepository,
	remote: GitRemote<RemoteProvider>,
	confirmation: LinkedConfirmation,
): Promise<void> {
	const { domain, type, rule, scope, source } = confirmation;

	const label = getRemoteHostTypeLabel(type);
	const example =
		confirmation.exampleProvider === null
			? undefined
			: await getCommitExample(repo, remote.name, confirmation.exampleProvider ?? remote.provider);
	const message = getLinkedMessage(scope, domain, label, example);

	const undo: MessageItem = { title: l10n.t('Undo') };
	const edit: MessageItem = { title: l10n.t('Edit Rule') };
	const integrationId = selfManagedIntegrationIds[type];
	const connect: MessageItem | undefined =
		integrationId != null ? { title: l10n.t('Connect to {0}...', label) } : undefined;

	const result = await window.showInformationMessage(
		message,
		...(connect != null ? [connect, edit, undo] : [edit, undo]),
	);
	if (result === undo) {
		await undoAddedRemoteRule(container, confirmation);
	} else if (result === edit) {
		openRemoteRule(repo, getEffectiveRemoteRulesScope(repo), rule);
	} else if (result != null && result === connect && integrationId != null) {
		void executeCommand<ConnectCloudIntegrationsCommandArgs>('gitlens.plus.cloudIntegrations.connect', {
			integrationIds: [integrationId],
			source: source,
		});
	}
}

async function showNotPickedUpMessage(
	container: Container,
	repo: GlRepository,
	remoteName: string,
	confirmation: LinkedConfirmation,
): Promise<void> {
	const checkAgain: MessageItem = { title: l10n.t('Check Again') };
	const undo: MessageItem = { title: l10n.t('Undo') };
	const result = await window.showInformationMessage(
		l10n.t("Saved the rule for {0}. GitLens hasn't picked it up yet.", confirmation.domain),
		checkAgain,
		undo,
	);
	if (result === undo) {
		await undoAddedRemoteRule(container, confirmation);
		return;
	}
	if (result !== checkAgain) return;

	const linked = await waitForRemoteProvider(container, repo, remoteName);
	if (linked == null) {
		void showNotPickedUpMessage(container, repo, remoteName, confirmation);
		return;
	}

	void showLinkedConfirmation(container, repo, linked, confirmation);
}

async function undoAddedRemoteRule(container: Container, confirmation: LinkedConfirmation): Promise<void> {
	const { domain, added, source } = confirmation;

	let removed: boolean;
	try {
		removed = await added.undo();
	} catch (ex) {
		Logger.error(ex, 'showRemoteSetupFlow');
		void window.showErrorMessage(
			l10n.t('Unable to remove the rule for {0}: {1}', domain, getPresentableErrorMessage(ex)),
		);
		return;
	}

	if (!removed) {
		void window.showInformationMessage(l10n.t('The rule for {0} was already changed or removed.', domain));
		return;
	}

	container.telemetry.sendEvent('remoteProviders/setup/undone', { kind: 'rule' }, source);
	void window.showInformationMessage(l10n.t('Removed the rule for {0}.', domain));
}

async function showNoWebInterfaceConfirmation(
	container: Container,
	domain: string,
	source: Source | undefined,
): Promise<void> {
	const undo: MessageItem = { title: l10n.t('Undo') };
	const result = await window.showInformationMessage(
		l10n.t(
			"{0} is marked as having no web interface. GitLens won't ask about it again; to change this, run Set Up Remote Provider from the Command Palette.",
			domain,
		),
		undo,
	);
	if (result !== undo) return;

	await unmarkRemoteHostNoWebInterface(container, domain, source);
}

async function getCommitExample(
	repo: GlRepository,
	remoteName: string,
	provider: RemoteProvider,
): Promise<{ sha: string; url: string } | undefined> {
	let url: string | undefined;
	let sha: string | undefined;
	try {
		const refs = [`${remoteName}/HEAD`];
		const branch = await repo.git.branches.getBranch();
		if (branch?.upstream != null && !branch.upstream.missing && branch.remoteName === remoteName) {
			refs.unshift(branch.upstream.name);
		}

		for (const ref of refs) {
			const resolved = await repo.git.revision.resolveRevision(ref);
			if (isSha(resolved.sha)) {
				sha = resolved.sha;
				break;
			}
		}
		if (sha == null) return undefined;

		url = await provider.url({ type: RemoteResourceType.Commit, sha: sha });
	} catch {
		return undefined;
	}
	if (!url) return undefined;

	return { sha: shortenRevision(sha), url: url.replace(/[()]/g, c => (c === '(' ? '%28' : '%29')) };
}

function getLinkedMessage(
	scope: RemoteRulesScope,
	domain: string,
	label: string,
	example?: { sha: string; url: string },
): string {
	switch (scope) {
		case 'workspaceFolder':
			return example != null
				? l10n.t(
						'{0} is now set up as {1} in your workspace folder settings. Try it: [commit {2}]({3})',
						domain,
						label,
						example.sha,
						example.url,
					)
				: l10n.t('{0} is now set up as {1} in your workspace folder settings.', domain, label);
		case 'workspace':
			return example != null
				? l10n.t(
						'{0} is now set up as {1} in your workspace settings. Try it: [commit {2}]({3})',
						domain,
						label,
						example.sha,
						example.url,
					)
				: l10n.t('{0} is now set up as {1} in your workspace settings.', domain, label);
		default:
			return example != null
				? l10n.t(
						'{0} is now set up as {1} in your user settings. Try it: [commit {2}]({3})',
						domain,
						label,
						example.sha,
						example.url,
					)
				: l10n.t('{0} is now set up as {1} in your user settings.', domain, label);
	}
}

function getShadowedMessage(scope: RemoteRulesScope, domain: string): string {
	switch (scope) {
		case 'workspaceFolder':
			return l10n.t(
				"An existing rule for {0} in your workspace folder settings matches this remote first, so a new rule wouldn't apply.",
				domain,
			);
		case 'workspace':
			return l10n.t(
				"An existing rule for {0} in your workspace settings matches this remote first, so a new rule wouldn't apply. Review it in Custom Remotes.",
				domain,
			);
		default:
			return l10n.t(
				"An existing rule for {0} in your user settings matches this remote first, so a new rule wouldn't apply. Review it in Custom Remotes.",
				domain,
			);
	}
}

function getRemoteHostTypeLabel(type: AgentRemoteRuleType): string {
	switch (type) {
		case 'GitHub':
			return 'GitHub Enterprise Server';
		case 'GitLab':
			return 'GitLab Self-Managed';
		case 'BitbucketServer':
			return 'Bitbucket Data Center';
		case 'Gitea':
			return l10n.t({
				message: '{0} or {1}',
				args: ['Gitea', 'Forgejo'],
				comment: ['Two product names that offer the same kind of Git host'],
			});
		case 'AzureDevOps':
			return 'Azure DevOps Server';
		case 'Gerrit':
			return 'Gerrit';
		case 'Custom':
			return l10n.t('Custom URLs');
	}
}

function getEffectiveRemoteRulesScope(repo: GlRepository): RemoteRulesScope {
	return toRemoteRulesScope(getRemoteRulesTarget(repo));
}

function toRemoteRulesScope(target: ConfigurationTarget): RemoteRulesScope {
	switch (target) {
		case ConfigurationTarget.WorkspaceFolder:
			return getWorkspaceFolderScope();
		case ConfigurationTarget.Workspace:
			return 'workspace';
		default:
			return 'user';
	}
}

function getWorkspaceFolderScope(): RemoteRulesScope {
	return workspace.workspaceFile != null ? 'workspaceFolder' : 'workspace';
}

function openRemoteRule(repo: GlRepository, scope: RemoteRulesScope, rule: RemotesConfigLike): void {
	openRemotesSettings(repo, scope, {
		kind: 'reveal',
		domain: rule.domain ?? undefined,
		regex: rule.regex ?? undefined,
	});
}

function openRemotesSettings(
	repo: GlRepository,
	scope: RemoteRulesScope,
	request: SettingsRemotesRequest,
): 'settings' | 'folder' {
	if (scope === 'workspaceFolder' && repo.folder != null) {
		void openTextEditor(Uri.joinPath(repo.folder.uri, '.vscode', 'settings.json'));
		return 'folder';
	}

	void executeCommand<[undefined, string, SettingsRemotesRequest]>('gitlens.showSettingsPage', undefined, 'remotes', {
		...request,
		scope: scope === 'user' ? 'user' : 'workspace',
	});
	return 'settings';
}

function pickNoWebInterfaceHost(
	container: Container,
	marked: readonly NoWebInterfaceRemote[],
): Promise<NoWebInterfaceRemote | undefined> {
	return showQuickPickOfT(
		l10n.t('Hosts Marked as Having No Web Interface'),
		l10n.t('Choose a host to ask about again'),
		createNoWebInterfaceHostItems(marked, getRepoNameResolver(container, marked), m => m),
	);
}

function createNoWebInterfaceHostItems<T>(
	marked: readonly NoWebInterfaceRemote[],
	getRepoName: (remote: NoWebInterfaceRemote) => string | undefined,
	toItem: (remote: NoWebInterfaceRemote) => T,
): QuickPickItemOfT<T>[] {
	const hosts = new Map<string, NoWebInterfaceRemote>();
	for (const m of marked) {
		if (!hosts.has(m.domain)) {
			hosts.set(m.domain, m);
		}
	}

	return Array.from(hosts.values(), m => {
		const repoName = getRepoName(m);
		return createQuickPickItemOfT(
			{
				label: m.remote.name,
				description: m.domain,
				detail:
					repoName != null
						? l10n.t('{0} · No web interface. Select to ask about it again', repoName)
						: l10n.t('No web interface. Select to ask about it again'),
				iconPath: new ThemeIcon('circle-slash'),
			},
			toItem(m),
		);
	});
}

function getRepoNameResolver(
	container: Container,
	remotes: readonly NoWebInterfaceRemote[],
): (remote: NoWebInterfaceRemote) => string | undefined {
	const repos = new Map<string, GlRepository | undefined>(
		remotes.map(r => [r.remote.repoPath, container.git.getRepository(r.remote.repoPath)]),
	);
	if (repos.size < 2) return () => undefined;

	const names = Array.from(repos.values(), r => r?.name);
	if (new Set(names).size === names.length) return r => repos.get(r.remote.repoPath)?.name;

	return r => {
		const repo = repos.get(r.remote.repoPath);
		return repo != null ? workspace.asRelativePath(repo.uri, true) : undefined;
	};
}

function pickAliasChoice(container: Container, target: UnrecognizedRemote): Promise<RemoteAliasChoice | undefined> {
	return showQuickPickOfT<RemoteAliasChoice>(
		l10n.t('{0} ({1}) looks like an SSH host alias', target.domain, target.remote.name),
		l10n.t("GitLens can't resolve SSH host aliases yet; choose how to set up {0}", target.remote.name),
		[
			...(canSetUpRemoteWithAgent(container, target.remote)
				? [
						createAgentItem(
							l10n.t(
								'An agent finds the real host behind {0} and writes the URLs for you',
								target.domain,
							),
						),
					]
				: []),
			createQuickPickItemOfT<RemoteAliasChoice>(
				{
					label: l10n.t('Set Up Custom URLs...'),
					detail: l10n.t(
						"Enter the real host's URLs in Custom Remotes; pull requests and host features stay off",
					),
					iconPath: new ThemeIcon('gear'),
				},
				{ action: 'custom' },
			),
			createQuickPickItemOfT<RemoteAliasChoice>(
				{
					label: l10n.t("It's a Real Host Name..."),
					detail: l10n.t('Choose what runs on {0}', target.domain),
					iconPath: new ThemeIcon('server'),
				},
				{ action: 'realHost' },
			),
			createQuickPickSeparator(),
			createNoWebInterfaceItem(target.domain),
		],
	);
}

function pickHostChoice(
	container: Container,
	target: UnrecognizedRemote,
	types: RemoteHostType[],
	hinted: number,
): Promise<RemoteSetupChoice | undefined> {
	const items: (QuickPickItemOfT<RemoteSetupChoice> | QuickPickSeparator)[] = types.map((type, index) =>
		createQuickPickItemOfT<RemoteSetupChoice>(
			{
				label: getRemoteHostTypeLabel(type),
				description: index < hinted ? l10n.t('suggested by the URL') : undefined,
				iconPath: new ThemeIcon(remoteHostTypeIcons[type]),
			},
			{ action: 'hostType', type: type },
		),
	);

	items.push(
		createQuickPickSeparator(),
		createQuickPickItemOfT<RemoteSetupChoice>(
			{
				label: l10n.t('Something Else (Custom URLs)...'),
				detail: l10n.t("Enter the host's URLs in Custom Remotes; pull requests and host features stay off"),
				iconPath: new ThemeIcon('gear'),
			},
			{ action: 'custom' },
		),
	);
	if (canSetUpRemoteWithAgent(container, target.remote)) {
		items.push(
			createAgentItem(l10n.t('An agent you choose works out what runs on {0} and sets it up', target.domain)),
		);
	}
	items.push(createQuickPickSeparator(), createNoWebInterfaceItem(target.domain));

	return showQuickPickOfT(
		l10n.t("GitLens doesn't recognize {0} ({1})", target.domain, target.remote.name),
		l10n.t('Choose what runs on {0} — a host type is saved as a rule in your settings', target.domain),
		items,
	);
}

function createAgentItem(detail: string): QuickPickItemOfT<RemoteSetupChoice> {
	return createQuickPickItemOfT<RemoteSetupChoice>(
		{ label: l10n.t('Set Up with an Agent...'), detail: detail, iconPath: new ThemeIcon('sparkle') },
		{ action: 'agent' },
	);
}

function createNoWebInterfaceItem(domain: string): QuickPickItemOfT<RemoteSetupChoice> {
	return createQuickPickItemOfT<RemoteSetupChoice>(
		{
			label: l10n.t('This Host Has No Web Interface'),
			detail: l10n.t('Stop asking about {0} in every repository', domain),
			iconPath: new ThemeIcon('circle-slash'),
		},
		{ action: 'noWebInterface' },
	);
}

async function showQuickPickOfT<T>(
	title: string,
	placeholder: string,
	items: (QuickPickItemOfT<T> | QuickPickSeparator)[],
): Promise<T | undefined> {
	const pick = await window.showQuickPick(items, {
		title: title,
		placeHolder: placeholder,
		ignoreFocusOut: getQuickPickIgnoreFocusOut(),
		matchOnDescription: true,
		matchOnDetail: true,
	});

	return pick != null && 'item' in pick ? pick.item : undefined;
}
