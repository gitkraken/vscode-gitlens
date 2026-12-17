import type { CancellationToken } from 'vscode';
import { l10n, MarkdownString, ThemeIcon, TreeItem, TreeItemCollapsibleState, window } from 'vscode';
import { GitBranch } from '@gitlens/git/models/branch.js';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitLog } from '@gitlens/git/models/log.js';
import type { PullRequest, PullRequestState } from '@gitlens/git/models/pullRequest.js';
import { GitStatus } from '@gitlens/git/models/status.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import { getHighlanderProviderName } from '@gitlens/git/utils/remote.utils.js';
import { shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import { formatIndicators, formatMarkdownCode, formatTrackingTooltip } from '@gitlens/git/utils/tooltip.utils.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { map } from '@gitlens/utils/iterable.js';
import type { Lazy } from '@gitlens/utils/lazy.js';
import { lazy } from '@gitlens/utils/lazy.js';
import { Logger } from '@gitlens/utils/logger.js';
import { escapeMarkdown } from '@gitlens/utils/markdown.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { defer, getSettledValue, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import { pad } from '@gitlens/utils/string.js';
import type { IconPath } from '../../@types/vscode.iconpath.d.js';
import { GlyphChars } from '../../constants.js';
import { trustedMarkdownCommands } from '../../constants.markdown.js';
import type { GitUri } from '../../git/gitUri.js';
import { getBranchLandedStatus } from '../../git/utils/-webview/branch.landed.utils.js';
import {
	getBranchAheadRange,
	getBranchAssociatedPullRequest,
	getBranchRemote,
	setBranchDisposition,
} from '../../git/utils/-webview/branch.utils.js';
import { getBranchIconPath } from '../../git/utils/-webview/icons.js';
import { getWorktreeHasWorkingChanges, getWorktreeStatus } from '../../git/utils/-webview/worktree.utils.js';
import { getContext } from '../../system/-webview/context.js';
import { getBestPath } from '../../system/-webview/path.js';
import { exists } from '../../system/-webview/vscode/uris.js';
import { gate } from '../../system/decorators/gate.js';
import type { OverviewBranchMergeTarget } from '../../webviews/shared/overviewBranches.js';
import type { ViewsWithWorktrees } from '../viewBase.js';
import { createViewDecorationUri } from '../viewDecorationProvider.js';
import { CacheableChildrenViewNode } from './abstract/cacheableChildrenViewNode.js';
import type { ViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId } from './abstract/viewNode.js';
import { CommitNode } from './commitNode.js';
import { LoadMoreNode, MessageNode } from './common.js';
import { CompareBranchNode } from './compareBranchNode.js';
import { PullRequestNode } from './pullRequestNode.js';
import { StashNode } from './stashNode.js';
import { UncommittedFilesNode } from './UncommittedFilesNode.js';
import { insertDateMarkers } from './utils/-webview/node.utils.js';

type State = {
	pullRequest: PullRequest | null | undefined;
	pendingPullRequest: Promise<PullRequest | undefined> | undefined;
	landed: { tipSha: string; cachedOnly: boolean; status: OverviewBranchMergeTarget | undefined } | undefined;
	pendingLanded: { tipSha: string; cachedOnly: boolean } | undefined;
};

export class WorktreeNode extends CacheableChildrenViewNode<'worktree', ViewsWithWorktrees, ViewNode, State> {
	limit: number | undefined;

	private _branch: GitBranch | undefined;
	private _lazyStatus: Lazy<Promise<GitStatus | undefined>> | undefined;

	constructor(
		uri: GitUri,
		view: ViewsWithWorktrees,
		public override parent: ViewNode,
		public readonly worktree: GitWorktree,
	) {
		super('worktree', uri, view, parent);

		this.updateContext({ worktree: worktree });
		this._uniqueId = getViewNodeId(this.type, this.context);
		this.limit = this.view.getNodeLastKnownLimit(this);
	}

	override get id(): string {
		return this._uniqueId;
	}

	override toClipboard(): string {
		return this.worktree.uri.fsPath;
	}

	get repoPath(): string {
		return this.uri.repoPath!;
	}

	get branch(): GitBranch | undefined {
		return this.worktree.branch;
	}

	compacted: boolean = false;

	private get avoidCompacting(): boolean {
		return this.worktree.isDefault || this.worktree.opened;
	}

	get treeHierarchy(): string[] {
		// If this is a branch worktree, use the branch name for the hierarchy
		if (this.worktree.type === 'branch' && !this.avoidCompacting) {
			return this.worktree.branch?.nameWithoutRemote.split('/') ?? [this.worktree.name];
		}
		// For other types of worktrees or those that shouldn't be compacted, use the worktree name
		return [this.worktree.name];
	}

	async getChildren(): Promise<ViewNode[]> {
		if (this.children == null) {
			const branch = this._branch;

			let onCompleted: Deferred<void> | undefined;
			let pullRequest;
			let prPromise: Promise<PullRequest | undefined> | undefined;
			const pullRequestInsertIndex = 0;

			if (branch != null && this.pullRequestsEnabled) {
				pullRequest = this.getState('pullRequest');
				if (pullRequest === undefined && this.getState('pendingPullRequest') === undefined) {
					onCompleted = defer<void>();
					prPromise = this.getAssociatedPullRequest(branch, {
						include: ['opened', 'merged'],
					});

					queueMicrotask(async () => {
						await onCompleted?.promise;

						// If we are waiting too long, refresh this node to show a spinner while the pull request is loading
						let spinner = false;
						const timeout = setTimeout(() => {
							spinner = true;
							this.view.triggerNodeChange(this);
						}, 250);

						const pr = await prPromise;
						clearTimeout(timeout);

						// If we found a pull request, insert it into the children cache (if loaded) and refresh the node
						if (pr != null && this.children != null) {
							this.children.splice(
								pullRequestInsertIndex,
								0,
								new PullRequestNode(this.view, this, pr, branch),
							);
						}

						// Refresh this node to add the pull request node or remove the spinner
						if (spinner || pr != null) {
							this.view.triggerNodeChange(this);
						}
					});
				}
			}

			this.loadLanded({ cachedOnly: false, associatedPullRequest: prPromise });

			try {
				const svc = this.view.container.git.getRepositoryService(this.uri.repoPath!);

				const [logResult, getBranchAndTagTipsResult, unpublishedCommitsResult] = await Promise.allSettled([
					this.getLog(),
					svc.getBranchesAndTagsTipsLookup(),
					branch != null && !branch.remote
						? getBranchAheadRange(svc, branch).then(range =>
								range ? svc.commits.getLogShas(range, { limit: 0 }) : undefined,
							)
						: undefined,
				]);
				const log = getSettledValue(logResult);
				if (log == null) {
					return [new MessageNode(this.view, this, l10n.t('No commits could be found.'))];
				}

				const children = [];

				if (branch != null && pullRequest != null) {
					children.push(new PullRequestNode(this.view, this, pullRequest, branch));
				}

				const { hasChanges, missing } = await this.hasWorkingChanges();

				if (branch != null && this.view.config.showBranchComparison !== false) {
					children.push(
						new CompareBranchNode(
							this.uri,
							this.view,
							this,
							branch,
							this.view.config.showBranchComparison,
							this.splatted,
							{ path: missing || this.worktree.prunable ? undefined : this.worktree.path },
						),
					);
				}

				const unpublishedCommits = new Set(getSettledValue(unpublishedCommitsResult));
				const getBranchAndTagTips = getSettledValue(getBranchAndTagTipsResult);

				children.push(
					...insertDateMarkers(
						map(log.commits.values(), c =>
							GitCommit.isStash(c)
								? new StashNode(this.view, this, c, { icon: true })
								: new CommitNode(
										this.view,
										this,
										c,
										unpublishedCommits?.has(c.ref),
										branch,
										getBranchAndTagTips,
									),
						),
						this,
					),
				);

				if (log.hasMore) {
					children.push(new LoadMoreNode(this.view, this, children.at(-1)!));
				}

				if (hasChanges) {
					this._lazyStatus ??= lazy(() => getWorktreeStatus(this.view.container, this.worktree));
					children.unshift(
						new UncommittedFilesNode(
							this.view,
							this,
							this.worktree.uri.fsPath,
							this._lazyStatus,
							undefined,
						),
					);
				}

				this.children = children;
			} finally {
				// Always fulfill the deferred to prevent orphaned microtasks
				onCompleted?.fulfill();
			}
		}

		return this.children;
	}

	async getTreeItem(): Promise<TreeItem> {
		let description = '';
		let icon: IconPath | undefined;

		let hasChanges: boolean | undefined;
		let missing = false;

		const result = await pauseOnCancelOrTimeout(this.hasWorkingChanges(), undefined, 1);
		if (!result.paused) {
			({ hasChanges, missing } = result.value);
		} else {
			queueMicrotask(() => {
				void result.value.then(() => {
					this.view.triggerNodeChange(this);
				});
			});
		}

		const { viewAs } = this.view.config.worktrees;

		this.loadLanded({ cachedOnly: !this.worktree.opened });

		switch (this.worktree.type) {
			case 'bare':
				icon = new ThemeIcon('folder');
				break;

			case 'branch': {
				const { branch } = this.worktree;
				this._branch = branch;

				icon = getBranchIconPath(this.view.container, branch);

				if (branch != null && !branch.remote && branch.upstream != null) {
					let arrows = GlyphChars.Dash;

					const remote = await getBranchRemote(this.view.container, branch);
					if (!branch.upstream.missing) {
						if (remote != null) {
							let left;
							let right;
							for (const { type } of remote.urls) {
								if (type === 'fetch') {
									left = true;

									if (right) break;
								} else if (type === 'push') {
									right = true;

									if (left) break;
								}
							}

							if (left && right) {
								arrows = GlyphChars.ArrowsRightLeft;
							} else if (right) {
								arrows = GlyphChars.ArrowRight;
							} else if (left) {
								arrows = GlyphChars.ArrowLeft;
							}
						}
					} else {
						arrows = GlyphChars.Warning;
					}

					description = `${GitBranch.getTrackingStatus(branch, {
						empty: `${viewAs !== 'name' ? ` ${branch.nameWithoutRemote}` : ''}${pad(
							arrows,
							viewAs !== 'name' ? 2 : 0,
							2,
						)}`,
						suffix: `${viewAs !== 'name' ? ` ${branch.nameWithoutRemote}` : ''}${pad(arrows, 2, 2)}`,
					})}${branch.upstream.name}`;
				}

				break;
			}
			case 'detached': {
				icon = new ThemeIcon('git-commit');
				break;
			}
		}

		const pendingPullRequest = this.getState('pendingPullRequest');

		let label: string;
		switch (viewAs) {
			case 'path':
				label = getBestPath(this.worktree.uri);
				break;
			case 'relativePath':
				label = this.worktree.friendlyPath;
				break;
			case 'name':
			default:
				// Use basename for display if we're using tree layout and the node is compacted
				label =
					this.view.config.files.layout === 'tree' && this.compacted && !this.avoidCompacting
						? this.worktree.type === 'branch' && this.worktree.branch
							? this.worktree.branch.basename
							: this.worktree.name
						: this.worktree.name;
				break;
		}

		const item = new TreeItem(label, TreeItemCollapsibleState.Collapsed);
		item.id = this.id;
		item.description = description;

		let contextValue: string = ContextValues.Worktree;
		if (this.worktree.isDefault) {
			contextValue += '+default';
		}
		if (this.worktree.opened) {
			contextValue += '+active';
		}
		if (this.worktree.locked) {
			contextValue += '+locked';
		}
		if (hasChanges) {
			contextValue += '+working';
		}

		const wtBranch = this.worktree.branch;
		if (wtBranch != null) {
			contextValue += '+branch';
			// Per-repo (not workspace-wide) so the publish branch/repository menus pick the right action
			if ((await this.view.container.git.getRepositoryService(this.repoPath).remotes.getRemotes()).length) {
				contextValue += '+remotes';
			}
			if (wtBranch.starred) {
				contextValue += '+starred';
			}
			if (wtBranch.upstream != null && !wtBranch.upstream.missing) {
				contextValue += '+tracking';
			}
			if (wtBranch.upstream?.missing) {
				contextValue += '+upstreamGone';
			}
			if (this.landed) {
				contextValue += '+landed';
			}
			switch (wtBranch.status) {
				case 'ahead':
					contextValue += '+ahead';
					break;
				case 'behind':
					contextValue += '+behind';
					break;
				case 'diverged':
					contextValue += '+ahead+behind';
					break;
			}
			if (wtBranch.rebasing) {
				contextValue += '+rebasing';
			}
		} else if (this.worktree.type === 'detached') {
			contextValue += '+detached';
		}

		item.contextValue = contextValue;
		item.iconPath =
			pendingPullRequest != null
				? new ThemeIcon('loading~spin')
				: this.worktree.opened
					? new ThemeIcon('check')
					: icon;
		// Tooltip will be set lazily in resolveTreeItem
		item.resourceUri = createViewDecorationUri('worktree', {
			hasChanges: hasChanges,
			missing: missing,
			disposition: this.worktree.branch?.disposition,
		});

		return item;
	}

	override async resolveTreeItem(item: TreeItem, _token: CancellationToken): Promise<TreeItem> {
		if (item.tooltip != null) return item;

		const tooltip = new MarkdownString('', true);
		tooltip.isTrusted = { enabledCommands: trustedMarkdownCommands };

		const indicators = formatIndicators(
			this.worktree.isDefault
				? [this.worktree.opened ? l10n.t('default, active') : l10n.t('default')]
				: this.worktree.opened
					? [l10n.t('active')]
					: [],
		);

		const revealTitle = l10n.t('Reveal in Explorer').replaceAll('\\', '\\\\').replaceAll('"', '\\"');
		const folder = `\\\n$(folder) [${formatMarkdownCode(
			this.worktree.friendlyPath,
		)}](command:gitlens.views.revealWorktreeInExplorer?%22${this.worktree.uri.toString()}%22 "${revealTitle}")`;

		switch (this.worktree.type) {
			case 'bare':
				tooltip.appendMarkdown(
					l10n.t('{0}Bare Worktree{1}{2}', this.worktree.isDefault ? '$(pass) ' : '', indicators, folder),
				);
				break;

			case 'branch': {
				const { branch } = this.worktree;
				tooltip.appendMarkdown(
					l10n.t(
						'{0}Worktree for {1} {2}{3}{4}',
						this.worktree.isDefault ? '$(pass) ' : '',
						'$(git-branch)',
						formatMarkdownCode(branch?.nameWithoutRemote ?? branch?.name ?? ''),
						indicators,
						folder,
					),
				);

				if (branch != null && !branch.remote) {
					if (branch.upstream != null) {
						const remote = await getBranchRemote(this.view.container, branch);
						tooltip.appendMarkdown(
							`\n\n${formatTrackingTooltip(
								branch.upstream.name,
								branch.upstream.missing,
								branch.upstream.state,
								remote?.provider?.name,
							)}`,
						);
					} else {
						const providerName = getHighlanderProviderName(
							await this.view.container.git
								.getRepositoryService(branch.repoPath)
								.remotes.getRemotesWithProviders(),
						);
						tooltip.appendMarkdown(
							providerName == null
								? `\n\n${l10n.t("Local branch, hasn't been published to a remote")}`
								: `\n\n${l10n.t(
										"Local branch, hasn't been published to {0}",
										escapeMarkdown(providerName),
									)}`,
						);
					}
				}

				break;
			}

			case 'detached':
				tooltip.appendMarkdown(
					l10n.t(
						'{0}Detached Worktree at {1} {2}{3}{4}',
						this.worktree.isDefault ? '$(pass) ' : '',
						'$(git-commit)',
						escapeMarkdown(shortenRevision(this.worktree.sha)),
						indicators,
						folder,
					),
				);

				break;
		}

		switch (this.worktree.type) {
			case 'branch':
			case 'detached': {
				this._lazyStatus ??= lazy(() => getWorktreeStatus(this.view.container, this.worktree));
				const status = await this._lazyStatus.value;
				const stats =
					status != null
						? GitStatus.getFormattedDiffStatus(status, {
								prefix: `${l10n.t('Has Uncommitted Changes')}\\\n`,
								empty: l10n.t('No Uncommitted Changes'),
								expand: true,
							})
						: undefined;
				if (stats != null) {
					tooltip.appendMarkdown(`\n\n${stats}`);
				}

				break;
			}
		}

		// Add pending pull request indicator
		const pendingPullRequest = this.getState('pendingPullRequest');
		if (pendingPullRequest != null) {
			tooltip.appendMarkdown(
				`\n\n${l10n.t('{0} Loading associated pull request{1}', '$(loading~spin)', GlyphChars.Ellipsis)}`,
			);
		}

		// Add missing worktree warning
		const { missing } = await this.hasWorkingChanges();
		if (missing) {
			tooltip.appendMarkdown(`\n\n${l10n.t('{0} Unable to locate worktree path', GlyphChars.Warning)}`);
		}

		// Add favorited indicator
		if (this.worktree.branch?.starred) {
			tooltip.appendMarkdown(`\n\n${l10n.t('{0} Favorited', '$(star-full)')}`);
		}

		item.tooltip = tooltip;
		return item;
	}

	@trace()
	override refresh(reset?: boolean): void | { cancel: boolean } | Promise<void | { cancel: boolean }> {
		if (reset) {
			this._log = undefined;
			this.deleteState();
		}
		return super.refresh(reset);
	}

	@debug()
	async star(): Promise<void> {
		if (this.worktree.branch == null) return;

		await setBranchDisposition(this.view.container, this.worktree.branch, 'starred');
		void this.view.refresh(true);
	}

	@debug()
	async unstar(): Promise<void> {
		if (this.worktree.branch == null) return;

		await setBranchDisposition(this.view.container, this.worktree.branch, undefined);
		void this.view.refresh(true);
	}

	private async getAssociatedPullRequest(
		branch: GitBranch,
		options?: { include?: PullRequestState[] },
	): Promise<PullRequest | undefined> {
		let pullRequest = this.getState('pullRequest');
		if (pullRequest !== undefined) return Promise.resolve(pullRequest ?? undefined);

		let pendingPullRequest = this.getState('pendingPullRequest');
		if (pendingPullRequest == null) {
			pendingPullRequest = getBranchAssociatedPullRequest(this.view.container, branch, options);
			this.storeState('pendingPullRequest', pendingPullRequest);

			pullRequest = await pendingPullRequest;
			this.storeState('pullRequest', pullRequest ?? null);
			this.deleteState('pendingPullRequest');

			return pullRequest;
		}

		return pendingPullRequest;
	}

	private get pullRequestsEnabled(): boolean {
		const branch = this.worktree.branch;
		return (
			branch != null &&
			this.view.config.pullRequests.enabled &&
			this.view.config.pullRequests.showForBranches &&
			(branch.upstream != null || branch.remote) &&
			getContext('gitlens:repos:withHostingIntegrationsConnected')?.includes(branch.repoPath) === true
		);
	}

	getLandedStatus(): OverviewBranchMergeTarget | undefined {
		const landed = this.getState('landed');
		return landed != null && landed.tipSha === this.worktree.branch?.sha && !landed.cachedOnly
			? landed.status
			: undefined;
	}

	getLandedVerdict(): OverviewBranchMergeTarget | undefined {
		return this.landed ? this.getState('landed')?.status : undefined;
	}

	private get landed(): boolean {
		const landed = this.getState('landed');
		const tipSha = this.worktree.branch?.sha;
		return tipSha != null && landed?.tipSha === tipSha && landed.status?.landed?.tipSha === tipSha;
	}

	private loadLanded(options: {
		cachedOnly: boolean;
		associatedPullRequest?: Promise<PullRequest | undefined>;
	}): void {
		const { branch } = this.worktree;
		const tipSha = branch?.sha;
		if (branch == null || branch.remote || branch.detached || !tipSha) return;

		const cachedOnly = options.cachedOnly || !this.pullRequestsEnabled;
		const landed = this.getState('landed');
		if (landed?.tipSha === tipSha && (cachedOnly || !landed.cachedOnly)) return;

		const pending = this.getState('pendingLanded');
		if (pending?.tipSha === tipSha && (cachedOnly || !pending.cachedOnly)) return;

		const request = { tipSha: tipSha, cachedOnly: cachedOnly };
		this.storeState('pendingLanded', request);

		const pullRequest = this.getState('pullRequest');
		void getBranchLandedStatus(this.view.container, branch, {
			associatedPullRequest:
				options.associatedPullRequest ??
				(pullRequest !== undefined
					? Promise.resolve(pullRequest ?? undefined)
					: this.getState('pendingPullRequest')),
			cachedOnly: cachedOnly,
		})
			.catch(() => undefined)
			.then(status => {
				// KEEP: a reset or a newer request replaced this one; storing it would resurrect a stale verdict
				if (this.getState('pendingLanded') !== request) return;

				const wasLanded = this.landed;
				this.deleteState('pendingLanded');
				this.storeState('landed', { tipSha: tipSha, cachedOnly: cachedOnly, status: status });
				if (this.landed === wasLanded) return;

				this.view.triggerNodeChange(this);
			});
	}

	private _log: GitLog | undefined;
	private async getLog() {
		// Pass the worktree's branch name (when present) so stash filtering can match against
		// `stashOnRef`. Detached / bare worktrees fall back to the SHA, which produces no metadata
		// matches — those worktrees correctly show no inline stashes.
		this._log ??= await this.view.container.git
			.getRepositoryService(this.uri.repoPath!)
			.commits.getLog(this.worktree.branch?.name ?? this.worktree.sha, {
				limit: this.limit ?? this.view.config.defaultItemLimit,
				stashes: this.view.config.showStashes,
			});

		return this._log;
	}

	private _hasWorkingChanges: { hasChanges: boolean | undefined; missing: boolean } | undefined;
	private async hasWorkingChanges() {
		if (this._hasWorkingChanges == null) {
			try {
				const hasChanges = await getWorktreeHasWorkingChanges(this.view.container, this.worktree);
				this._hasWorkingChanges = { hasChanges: hasChanges, missing: false };
			} catch (ex) {
				Logger.error(ex, `Worktree hasWorkingChanges failed: ${this.worktree.uri.toString(true)}`);
				// A failed check only means "missing" when the folder is actually gone; otherwise the changes are unknown
				this._hasWorkingChanges = { hasChanges: undefined, missing: !(await exists(this.worktree.uri)) };
			}
		}

		return this._hasWorkingChanges;
	}

	get hasMore(): boolean {
		return this._log?.hasMore ?? true;
	}

	@gate()
	async loadMore(limit?: number | { until?: any }): Promise<void> {
		let log = await window.withProgress(
			{
				location: { viewId: this.view.id },
			},
			() => this.getLog(),
		);
		if (!log?.hasMore) return;

		log = await log.more?.(limit ?? this.view.config.pageItemLimit);
		if (this._log === log) return;

		this._log = log;
		this.limit = log?.count;

		this.children = undefined;
		void this.triggerChange(false);
	}
}
