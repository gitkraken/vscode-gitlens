import { l10n, window } from 'vscode';
import type { CreatePullRequestRemoteResource } from '@gitlens/git/models/remoteResource.js';
import { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import { take } from '@gitlens/utils/event.js';
import { getBranchNameWithoutRemote, getRemoteNameFromBranchName } from '@gitlens/utils/gitRefs.js';
import { getRepositoryKey } from '@gitlens/utils/uri.js';
import type { Source } from '../constants.telemetry.js';
import type { Container } from '../container.js';
import { getBranchAssociatedPullRequest, getBranchMergeTarget } from '../git/utils/-webview/branch.utils.js';
import { getRemoteHostDomain } from '../git/utils/-webview/remote.utils.js';
import { showRemoteSetupFlow } from '../quickpicks/remoteSetupPicker.js';
import { getRepositoryOrShowPicker } from '../quickpicks/repositoryPicker.js';
import { command, executeCommand } from '../system/-webview/command.js';
import { GlCommandBase } from './commandBase.js';
import type { OpenOnRemoteCommandArgs } from './openOnRemote.js';

export interface CreatePullRequestOnRemoteCommandArgs {
	base: string | undefined;
	compare: string;
	remote: string;
	repoPath: string;

	clipboard?: boolean;
	describeWithAI?: boolean;
	source?: Source;
}

@command()
export class CreatePullRequestOnRemoteCommand extends GlCommandBase {
	constructor(private readonly container: Container) {
		super('gitlens.createPullRequestOnRemote');
	}

	async execute(args?: CreatePullRequestOnRemoteCommandArgs): Promise<void> {
		let repo;
		if (args?.repoPath != null) {
			repo = this.container.git.getRepository(args.repoPath);
		}
		repo ??= await getRepositoryOrShowPicker(this.container, l10n.t('Create Pull Request'), undefined, undefined);
		if (repo == null) return;

		if (args == null) {
			const branch = await repo.git.branches.getBranch();
			if (branch?.upstream == null) {
				void window.showErrorMessage(
					l10n.t(
						"Unable to create a pull request for branch `{0}` as it hasn't been published to a remote.",
						String(branch?.name),
					),
				);
				return;
			}

			args = {
				base: undefined,
				compare: branch.name,
				remote: getRemoteNameFromBranchName(branch.upstream.name),
				repoPath: repo.path,
			};
		}

		let compareRemote = await repo.git.remotes.getRemote(args.remote);
		if (
			// KEEP: the lookup can fall back to another repo; never write a rule for one not asked for
			args.repoPath === repo.path &&
			compareRemote != null &&
			compareRemote.provider == null &&
			getRemoteHostDomain(compareRemote) != null
		) {
			const retryArgs = { ...args };
			const result = await showRemoteSetupFlow(this.container, repo, {
				remote: args.remote,
				source: { source: 'remoteProvider', detail: 'createPullRequest' },
				onAskAgain: () => void this.execute(retryArgs),
			});
			if (result.status === 'delegated') {
				void window.showInformationMessage(
					l10n.t(
						"An agent has the prompt to set up {0}. Create the pull request again once it's set up.",
						result.remote,
					),
				);
				return;
			}
			if (result.status !== 'linked' && !(result.status === 'nothingToSetUp' && result.reason === 'recognized')) {
				return;
			}

			compareRemote = await repo.git.remotes.getRemote(args.remote);
		}

		if (compareRemote?.provider == null) {
			void window.showErrorMessage(
				l10n.t(
					'Unable to create a pull request for branch `{0}` because it is not associated with a supported remote provider.',
					args.compare,
				),
			);
			return;
		}

		const providerId = compareRemote.provider.id;
		const remotes = (await repo.git.remotes.getRemotesWithProviders({ sort: true })).filter(
			r => r.provider.id === providerId,
		);

		if (args.base == null) {
			const branch = await repo.git.branches.getBranch(args.compare);
			if (branch != null) {
				const { target } = await getBranchMergeTarget(this.container, branch);
				if (target != null) {
					// Only a remote-tracking target has a remote to strip: a local one's name can hold a slash itself
					const targetBranch = await repo.git.branches.getBranch(target.ref);
					args.base = targetBranch?.nameWithoutRemote ?? getBranchNameWithoutRemote(target.ref);
				}
			}
		}

		const resource: CreatePullRequestRemoteResource = {
			type: RemoteResourceType.CreatePullRequest,
			repoPath: repo.path,
			base: {
				branch: args.base,
				remote: undefined!,
			},
			head: {
				branch: args.compare,
				remote: { path: compareRemote.path, url: compareRemote.url, name: compareRemote.name },
			},
			details: args.describeWithAI ? { describeWithAI: true } : undefined,
		};

		void (await executeCommand<OpenOnRemoteCommandArgs>('gitlens.openOnRemote', {
			resource: resource,
			remotes: remotes,
		}));

		const compareBranchName = args.compare;
		const repoPath = repo.path;
		take(
			window.onDidChangeWindowState,
			2,
		)(async e => {
			if (!e.focused) return;

			const branch = await repo.git.branches.getBranch(compareBranchName);
			if (branch == null) return;

			await getBranchAssociatedPullRequest(this.container, branch, { expiryOverride: true });

			this.container.events.fire('git:repo:change', {
				repoPath: getRepositoryKey(repoPath),
				changes: ['remoteProviders'],
			});
		});
	}
}
