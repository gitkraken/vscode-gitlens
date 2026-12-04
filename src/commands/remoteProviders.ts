import { l10n, window } from 'vscode';
import type { GitCommit } from '@gitlens/git/models/commit.js';
import { GitRemote } from '@gitlens/git/models/remote.js';
import { first } from '@gitlens/utils/iterable.js';
import type { Source } from '../constants.telemetry.js';
import type { Container } from '../container.js';
import type { GlRepository } from '../git/models/repository.js';
import {
	getBestRemoteWithIntegration,
	getNoWebInterfaceRemotes,
	getRemoteHostDomain,
	getRemoteIntegration,
	getUnrecognizedRemotes,
	isRemoteHostNoWebInterface,
	remoteSupportsIntegration,
	setRemoteAsDefault,
} from '../git/utils/-webview/remote.utils.js';
import { ensureIntegrationConnectAllowed } from '../plus/integrations/utils/-webview/integration.utils.js';
import type { RemoteSetupResult } from '../quickpicks/remoteSetupPicker.js';
import {
	markRemoteHostNoWebInterface,
	showRemoteSetupChooser,
	showRemoteSetupFlow,
	unmarkRemoteHostNoWebInterface,
} from '../quickpicks/remoteSetupPicker.js';
import { showRepositoryPicker } from '../quickpicks/repositoryPicker.js';
import { command } from '../system/-webview/command.js';
import { createMarkdownCommandLink } from '../system/commands.js';
import { GlCommandBase } from './commandBase.js';
import type { CommandContext } from './commandContext.js';
import { isCommandContextViewNodeHasRemote } from './commandContext.utils.js';

export interface ConnectRemoteProviderCommandArgs {
	remote: string;
	repoPath: string;
	source?: Source;
}

@command()
export class ConnectRemoteProviderCommand extends GlCommandBase {
	static createMarkdownCommandLink(args: ConnectRemoteProviderCommandArgs): string;
	static createMarkdownCommandLink(remote: GitRemote, source: Source): string;
	static createMarkdownCommandLink(
		argsOrRemote: ConnectRemoteProviderCommandArgs | GitRemote,
		source?: Source,
	): string {
		let args: ConnectRemoteProviderCommandArgs | GitCommit;
		if (GitRemote.is(argsOrRemote)) {
			args = {
				remote: argsOrRemote.name,
				repoPath: argsOrRemote.repoPath,
				source: source,
			};
		} else {
			args = argsOrRemote;
		}

		return createMarkdownCommandLink<ConnectRemoteProviderCommandArgs>('gitlens.connectRemoteProvider', args);
	}

	constructor(private readonly container: Container) {
		super(['gitlens.connectRemoteProvider', 'gitlens.connectRemoteProvider:views']);
	}

	protected override preExecute(context: CommandContext, args?: ConnectRemoteProviderCommandArgs): Promise<any> {
		if (isCommandContextViewNodeHasRemote(context)) {
			args = { ...args, remote: context.node.remote.name, repoPath: context.node.remote.repoPath };
		}

		return this.execute(args);
	}

	async execute(args?: ConnectRemoteProviderCommandArgs): Promise<any> {
		let remote: GitRemote | undefined;
		let remotes: GitRemote[] | undefined;
		let repoPath;
		if (args?.repoPath == null) {
			const repos = new Map<GlRepository, GitRemote>();

			for (const repo of this.container.git.openRepositories) {
				const remote = await getBestRemoteWithIntegration(repo.path, { includeDisconnected: true });
				if (remote?.provider != null) {
					repos.set(repo, remote);
				}
			}

			if (repos.size === 0) return false;

			if (repos.size === 1) {
				let repo;
				[repo, remote] = first(repos)!;
				repoPath = repo.path;
			} else {
				const pick = await showRepositoryPicker(
					this.container,
					undefined,
					l10n.t('Choose which repository to connect to the remote provider'),
					[...repos.keys()],
				);
				if (pick == null) return undefined;

				repoPath = pick.path;
				remote = repos.get(pick)!;
			}
		} else if (args?.remote == null) {
			repoPath = args.repoPath;

			remote = await getBestRemoteWithIntegration(repoPath, { includeDisconnected: true });
			if (remote == null) return false;
		} else {
			repoPath = args.repoPath;

			remotes = await this.container.git.getRepositoryService(repoPath).remotes.getRemotesWithProviders();
			remote = remotes.find(r => r.name === args.remote);
			if (!remote || !remoteSupportsIntegration(remote)) return false;
		}

		const integration = await getRemoteIntegration(remote);
		if (integration == null) return false;
		if (!(await ensureIntegrationConnectAllowed(this.container, integration))) return false;

		const connected = await integration.connect('remoteProvider');

		if (
			connected &&
			!(
				remotes ?? (await this.container.git.getRepositoryService(repoPath).remotes.getRemotesWithProviders())
			).some((r: GitRemote) => r.default)
		) {
			await setRemoteAsDefault(remote, true);
		}
		return connected;
	}
}

export interface SetUpRemoteProviderCommandArgs {
	repoPath?: string;
	remote?: string;
	source?: Source;
}

@command()
export class SetUpRemoteProviderCommand extends GlCommandBase {
	constructor(private readonly container: Container) {
		super('gitlens.setUpRemoteProvider', undefined, { returnResult: true });
	}

	async execute(args?: SetUpRemoteProviderCommandArgs): Promise<RemoteSetupResult> {
		const source: Source = args?.source ?? { source: 'commandPalette' };
		const fromPalette = source.source === 'commandPalette';

		let repo: GlRepository | undefined;
		if (args?.repoPath != null) {
			repo = this.container.git.getRepository(args.repoPath);
			if (repo == null) {
				void window.showInformationMessage(l10n.t('Repository is not open in the current window'));
				return { status: 'nothingToSetUp', reason: 'missing' };
			}

			if (args.remote == null) {
				const [unrecognized, marked] = await Promise.all([
					getUnrecognizedRemotes(repo),
					getNoWebInterfaceRemotes(repo),
				]);
				if (marked.length && (fromPalette || !unrecognized.length)) {
					return showRemoteSetupChooser(this.container, unrecognized, marked, source);
				}
			}
		} else {
			const repos = [...this.container.git.openRepositories];
			const [unrecognized, marked] = await Promise.all([
				Promise.all(repos.map(r => getUnrecognizedRemotes(r))),
				Promise.all(repos.map(r => getNoWebInterfaceRemotes(r))).then(m => m.flat()),
			]);
			const candidates = repos.filter((_, i) => unrecognized[i].length !== 0);
			if (marked.length && (fromPalette || !candidates.length)) {
				return showRemoteSetupChooser(this.container, unrecognized.flat(), marked, source);
			}

			if (!candidates.length) {
				void window.showInformationMessage(l10n.t('GitLens recognizes every remote that has a web interface.'));
				return { status: 'nothingToSetUp', reason: 'recognized' };
			}

			if (candidates.length === 1) {
				repo = candidates[0];
			} else {
				const best = this.container.git.getBestRepository();
				repo = await showRepositoryPicker(
					this.container,
					l10n.t('Set Up Remote Provider'),
					l10n.t("Choose a repository with a remote GitLens doesn't recognize"),
					candidates,
					{ picked: best != null && candidates.includes(best) ? best : undefined },
				);
				if (repo == null) return { status: 'cancelled' };
			}
		}

		return showRemoteSetupFlow(this.container, repo, { remote: args?.remote, source: source });
	}
}

export interface RemoteNoWebInterfaceCommandArgs {
	repoPath: string;
	remote: string;
	source?: Source;
}

@command()
export class SetRemoteNoWebInterfaceCommand extends GlCommandBase {
	constructor(private readonly container: Container) {
		super('gitlens.setRemoteNoWebInterface');
	}

	async execute(args?: RemoteNoWebInterfaceCommandArgs): Promise<void> {
		const domain = await getRemoteHostDomainFromArgs(this.container, args);
		if (domain == null || isRemoteHostNoWebInterface(domain)) return;

		this.container.telemetry.sendEvent('remoteProviders/setup/action', { action: 'noWebInterface' }, args?.source);
		await markRemoteHostNoWebInterface(this.container, domain, args?.source);
	}
}

@command()
export class ClearRemoteNoWebInterfaceCommand extends GlCommandBase {
	constructor(private readonly container: Container) {
		super('gitlens.clearRemoteNoWebInterface');
	}

	async execute(args?: RemoteNoWebInterfaceCommandArgs): Promise<void> {
		const domain = await getRemoteHostDomainFromArgs(this.container, args);
		if (domain == null || !isRemoteHostNoWebInterface(domain)) return;

		await unmarkRemoteHostNoWebInterface(this.container, domain, args?.source);
	}
}

async function getRemoteHostDomainFromArgs(
	container: Container,
	args: RemoteNoWebInterfaceCommandArgs | undefined,
): Promise<string | undefined> {
	if (args?.repoPath == null || args.remote == null) return undefined;

	const remote = await container.git.getRepositoryService(args.repoPath).remotes.getRemote(args.remote);
	return remote != null ? getRemoteHostDomain(remote) : undefined;
}

export interface DisconnectRemoteProviderCommandArgs {
	remote: string;
	repoPath: string;
}

@command()
export class DisconnectRemoteProviderCommand extends GlCommandBase {
	static createMarkdownCommandLink(args: DisconnectRemoteProviderCommandArgs): string;
	static createMarkdownCommandLink(remote: GitRemote): string;
	static createMarkdownCommandLink(argsOrRemote: DisconnectRemoteProviderCommandArgs | GitRemote): string {
		let args: DisconnectRemoteProviderCommandArgs | GitCommit;
		if (GitRemote.is(argsOrRemote)) {
			args = {
				remote: argsOrRemote.name,
				repoPath: argsOrRemote.repoPath,
			};
		} else {
			args = argsOrRemote;
		}

		return createMarkdownCommandLink<DisconnectRemoteProviderCommandArgs>('gitlens.disconnectRemoteProvider', args);
	}

	constructor(private readonly container: Container) {
		super(['gitlens.disconnectRemoteProvider', 'gitlens.disconnectRemoteProvider:views']);
	}

	protected override preExecute(context: CommandContext, args?: DisconnectRemoteProviderCommandArgs): Promise<void> {
		if (isCommandContextViewNodeHasRemote(context)) {
			args = { ...args, remote: context.node.remote.name, repoPath: context.node.remote.repoPath };
		}

		return this.execute(args);
	}

	async execute(args?: DisconnectRemoteProviderCommandArgs): Promise<void> {
		let remote: GitRemote | undefined;
		if (args?.repoPath == null) {
			const repos = new Map<GlRepository, GitRemote>();

			for (const repo of this.container.git.openRepositories) {
				const remote = await getBestRemoteWithIntegration(repo.path, { includeDisconnected: false });
				if (remote != null) {
					repos.set(repo, remote);
				}
			}

			if (repos.size === 0) return;

			if (repos.size === 1) {
				remote = first(repos)![1];
			} else {
				const pick = await showRepositoryPicker(
					this.container,
					undefined,
					l10n.t('Choose which repository to disconnect from the remote provider'),
					[...repos.keys()],
				);
				if (pick == null) return;

				remote = repos.get(pick)!;
			}
		} else if (args?.remote == null) {
			remote = await getBestRemoteWithIntegration(args.repoPath, { includeDisconnected: false });
			if (remote == null) return;
		} else {
			remote = (
				await this.container.git.getRepositoryService(args.repoPath).remotes.getRemotesWithProviders()
			).find((r: GitRemote) => r.name === args.remote);
			if (!remote || !remoteSupportsIntegration(remote)) return;
		}

		const integration = await getRemoteIntegration(remote);
		return integration?.disconnect();
	}
}
