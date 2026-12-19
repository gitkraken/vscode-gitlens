import { l10n, ThemeIcon, TreeItem, TreeItemCollapsibleState } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import { getLocalBranchUpstreamNames } from '@gitlens/git/utils/branch.utils.js';
import { getDefaultRemoteOrOrigin } from '@gitlens/git/utils/remote.utils.js';
import { makeHierarchical } from '@gitlens/utils/array.js';
import { PageableResult } from '@gitlens/utils/paging.js';
import { GitUri } from '../../git/gitUri.js';
import type { GlRepository } from '../../git/models/repository.js';
import { getOpenedWorktreesByBranch } from '../../git/utils/-webview/worktree.utils.js';
import { configuration } from '../../system/-webview/configuration.js';
import type { ViewsWithBranchesNode } from '../viewBase.js';
import { CacheableChildrenViewNode } from './abstract/cacheableChildrenViewNode.js';
import type { ViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId } from './abstract/viewNode.js';
import { BranchNode } from './branchNode.js';
import { BranchOrTagFolderNode } from './branchOrTagFolderNode.js';
import { MessageNode } from './common.js';

export class BranchesNode extends CacheableChildrenViewNode<'branches', ViewsWithBranchesNode> {
	constructor(
		uri: GitUri,
		view: ViewsWithBranchesNode,
		protected override readonly parent: ViewNode,
		public readonly repo: GlRepository,
	) {
		super('branches', uri, view, parent);

		this.updateContext({ repository: repo });
		this._uniqueId = getViewNodeId(this.type, this.context);
	}

	override get id(): string {
		return this._uniqueId;
	}

	get repoPath(): string {
		return this.repo.path;
	}

	async getChildren(): Promise<ViewNode[]> {
		if (this.children == null) {
			const showRemoteBranches = this.view.type === 'branches' && this.view.config.showRemoteBranches;
			const defaultRemote = showRemoteBranches
				? getDefaultRemoteOrOrigin(await this.repo.git.remotes.getRemotes())?.name
				: undefined;

			const options: Parameters<(typeof this.repo.git.branches)['getBranches']>['0'] = {
				// only show local branches or remote branches for the default remote
				filter: b =>
					!b.remote || (showRemoteBranches && defaultRemote != null && b.remoteName === defaultRemote),
				sort: this.view.config.showCurrentBranchOnTop
					? {
							current: true,
							orderBy: configuration.get('sortBranchesBy'),
							groupByType: defaultRemote == null,
							openedWorktreesByBranch: getOpenedWorktreesByBranch(this.context.worktreesByBranch),
						}
					: {
							current: false,
							orderBy: configuration.get('sortBranchesBy'),
							groupByType: defaultRemote == null,
						},
			};

			const branches = new PageableResult<GitBranch>(p =>
				this.repo.git.branches.getBranches({ ...options, paging: p }),
			);

			let localUpstreamNames: Set<string> | undefined;
			// Filter out remote branches that have a local branch
			if (defaultRemote != null) {
				localUpstreamNames = await getLocalBranchUpstreamNames(branches);
			}

			const branchNodes: BranchNode[] = [];

			for await (const branch of branches.values()) {
				if (branch.remote && localUpstreamNames?.has(branch.name)) continue;

				branchNodes.push(
					new BranchNode(
						GitUri.fromRepoPath(this.uri.repoPath!, branch.ref),
						this.view,
						this,
						this.repo,
						branch,
						false,
						{
							showComparison:
								this.view.type === 'repositories' || this.view.type === 'workspaces'
									? this.view.config.branches.showBranchComparison
									: this.view.config.showBranchComparison,
							showStashes: this.view.config.showStashes,
						},
					),
				);
			}

			if (branchNodes.length === 0) {
				return [new MessageNode(this.view, this, l10n.t('No branches could be found.'))];
			}
			if (this.view.config.branches.layout === 'list') {
				this.children = branchNodes;
				return branchNodes;
			}

			const hierarchy = makeHierarchical(
				branchNodes,
				n => n.treeHierarchy,
				(...paths) => paths.join('/'),
				this.view.config.branches.compact,
				b => {
					b.compacted = true;
					return true;
				},
			);

			const root = new BranchOrTagFolderNode(this.view, this, 'branch', hierarchy, this.repo.path, '', undefined);
			this.children = root.getChildren();
		}

		return this.children;
	}

	async getTreeItem(): Promise<TreeItem> {
		const item = new TreeItem(l10n.t('Branches'), TreeItemCollapsibleState.Collapsed);
		item.id = this.id;
		item.contextValue = ContextValues.Branches;
		if ((await this.repo.git.remotes.getRemotes()).length) {
			item.contextValue += '+remotes';
		}
		// TODO@axosoft-ramint Temporary workaround, remove when our git commands work on closed repos.
		if (!this.repo.opened) {
			item.contextValue += '+closed';
		}
		item.iconPath = new ThemeIcon('git-branch');

		return item;
	}
}
