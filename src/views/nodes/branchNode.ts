import type { Uri } from 'vscode';
import {
	Disposable,
	l10n,
	MarkdownString,
	ThemeColor,
	ThemeIcon,
	TreeItem,
	TreeItemCollapsibleState,
	window,
} from 'vscode';
import { GitBranch } from '@gitlens/git/models/branch.js';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitLog } from '@gitlens/git/models/log.js';
import type { PullRequest, PullRequestState } from '@gitlens/git/models/pullRequest.js';
import type { GitBranchReference } from '@gitlens/git/models/reference.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import { GitWorktree } from '@gitlens/git/models/worktree.js';
import { getLastFetchedUpdateInterval } from '@gitlens/git/utils/fetch.utils.js';
import { getHighlanderProviders } from '@gitlens/git/utils/remote.utils.js';
import { formatIndicators, formatMarkdownCode, formatTrackingTooltip } from '@gitlens/git/utils/tooltip.utils.js';
import { fromNow } from '@gitlens/utils/date.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { memoize } from '@gitlens/utils/decorators/memoize.js';
import { disposableInterval } from '@gitlens/utils/disposable.js';
import { weakEvent } from '@gitlens/utils/event.js';
import { map } from '@gitlens/utils/iterable.js';
import { escapeMarkdown } from '@gitlens/utils/markdown.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { defer, getSettledValue, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import { pad } from '@gitlens/utils/string.js';
import type { IconPath } from '../../@types/vscode.iconpath.d.js';
import type { ViewShowBranchComparison } from '../../config.js';
import type { Colors } from '../../constants.colors.js';
import { GlyphChars } from '../../constants.js';
import type { Container } from '../../container.js';
import type { GitRepositoryService } from '../../git/gitRepositoryService.js';
import type { GitUri } from '../../git/gitUri.js';
import { unknownGitUri } from '../../git/gitUri.js';
import type { GlRepository, RepositoryChangeEvent } from '../../git/models/repository.js';
import { getBranchLandedStatus } from '../../git/utils/-webview/branch.landed.utils.js';
import {
	getBranchAheadRange,
	getBranchAssociatedPullRequest,
	getBranchMergeTarget,
	getBranchRemote,
	setBranchDisposition,
} from '../../git/utils/-webview/branch.utils.js';
import { getBranchIconPath, getRemoteIconPath, getWorktreeBranchIconPath } from '../../git/utils/-webview/icons.js';
import { getContext } from '../../system/-webview/context.js';
import { gate } from '../../system/decorators/gate.js';
import type { OverviewBranchMergeTarget } from '../../webviews/shared/overviewBranches.js';
import type { View, ViewsWithBranches } from '../viewBase.js';
import { disposeChildren } from '../viewBase.js';
import { createViewDecorationUri } from '../viewDecorationProvider.js';
import { SubscribeableViewNode } from './abstract/subscribeableViewNode.js';
import type { PageableViewNode, ViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId } from './abstract/viewNode.js';
import { ViewRefNode } from './abstract/viewRefNode.js';
import { BranchTrackingStatusNode } from './branchTrackingStatusNode.js';
import { CommitNode } from './commitNode.js';
import { LoadMoreNode, MessageNode } from './common.js';
import { CompareBranchNode } from './compareBranchNode.js';
import { PausedOperationStatusNode } from './pausedOperationStatusNode.js';
import { PullRequestNode } from './pullRequestNode.js';
import { StashNode } from './stashNode.js';
import { insertDateMarkers } from './utils/-webview/node.utils.js';

type State = {
	pullRequest: PullRequest | null | undefined;
	pendingPullRequest: Promise<PullRequest | undefined> | undefined;
	landed: { tipSha: string; cachedOnly: boolean; status: OverviewBranchMergeTarget | undefined } | undefined;
	pendingLanded: { tipSha: string; cachedOnly: boolean } | undefined;
};

type Options = {
	expand: boolean;
	limitCommits: boolean;
	showAsCommits: boolean;
	showComparison: false | ViewShowBranchComparison;
	showStatusDecorationOnly: boolean;
	showMergeCommits?: boolean;
	showStashes: boolean;
	showStatus: boolean;
	showTracking: boolean;
	authors?: GitUser[];
};

export class BranchNode
	extends ViewRefNode<'branch', ViewsWithBranches, GitBranchReference, State>
	implements PageableViewNode
{
	limit: number | undefined;

	private readonly options: Options;

	constructor(
		uri: GitUri,
		view: ViewsWithBranches,
		public override parent: ViewNode,
		public readonly repo: GlRepository,
		public readonly branch: GitBranch,
		// Specifies that the node is shown as a root
		public readonly root: boolean,
		options?: Partial<Options>,
	) {
		super('branch', uri, view, parent);

		this.updateContext({ repository: repo, branch: branch, root: root });
		this._uniqueId = getViewNodeId(this.type, this.context);
		this.limit = this.view.getNodeLastKnownLimit(this);

		this.options = {
			expand: false,
			limitCommits: false,
			showAsCommits: false,
			showComparison: false,
			showStashes: false,
			// Only show status decorations when the node is displayed as a root
			showStatusDecorationOnly: this.root,
			// Don't show merge/rebase status info the node is displayed as a root
			showStatus: true, //!this.root,
			// Don't show tracking info the node is displayed as a root
			showTracking: !this.root,
			...options,
		};
	}

	override dispose(): void {
		super.dispose();
		this.children = undefined;
	}

	override get id(): string {
		return this._uniqueId;
	}

	override toClipboard(): string {
		return this.branch.name;
	}

	private get avoidCompacting(): boolean {
		return (
			this.root ||
			this.current ||
			this.worktree?.opened ||
			this.branch.detached ||
			this.branch.disposition != null
		);
	}

	compacted: boolean = false;

	get current(): boolean {
		return this.branch.current;
	}

	get ref(): GitBranchReference {
		return this.branch;
	}

	get treeHierarchy(): string[] {
		return this.avoidCompacting ? [this.branch.name] : this.branch.nameWithoutRemote.split('/');
	}

	@memoize()
	get worktree(): GitWorktree | undefined {
		const worktree = this.context.worktreesByBranch?.get(this.branch.id);
		return worktree?.isDefault ? undefined : worktree;
	}

	private _children: ViewNode[] | undefined;
	protected get children(): ViewNode[] | undefined {
		return this._children;
	}
	protected set children(value: ViewNode[] | undefined) {
		if (this._children === value) return;

		disposeChildren(this._children, value);
		this._children = value;
	}

	async getChildren(): Promise<ViewNode[]> {
		if (this.children == null) {
			const branch = this.branch;

			let onCompleted: Deferred<void> | undefined;
			let pullRequest;
			let pullRequestInsertIndex = 0;

			let comparison: CompareBranchNode | undefined;
			let loadComparisonDefaultCompareWith = false;
			if (this.options.showComparison !== false && this.view.type !== 'remotes') {
				comparison = new CompareBranchNode(
					this.uri,
					this.view,
					this,
					branch,
					this.options.showComparison,
					this.splatted,
				);
				loadComparisonDefaultCompareWith = comparison.compareWith == null;
			}

			let prPromise: Promise<PullRequest | undefined> | undefined;
			if (this.pullRequestsEnabled) {
				pullRequest = this.getState('pullRequest');
				if (pullRequest === undefined && this.getState('pendingPullRequest') === undefined) {
					onCompleted = defer<void>();
					prPromise = this.getAssociatedPullRequest(
						branch,
						this.root ? { include: ['opened', 'merged'] } : undefined,
					);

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
							this.view.triggerNodeChange(this.root ? (this.parent ?? this) : this);
						}
					});
				}
			}

			this.loadLanded({ cachedOnly: false, associatedPullRequest: prPromise });

			try {
				const svc = this.view.container.git.getRepositoryService(this.uri.repoPath!);
				const [
					logResult,
					getBranchAndTagTipsResult,
					pausedOpStatusResult,
					unpublishedCommitsResult,
					targetResult,
				] = await Promise.allSettled([
					this.getLog(svc),
					svc.getBranchesAndTagsTipsLookup(branch.name),
					this.options.showStatus && branch.current ? svc.pausedOps?.getPausedOperationStatus?.() : undefined,
					!branch.remote
						? getBranchAheadRange(svc, branch).then(range =>
								range
									? svc.commits.getLogShas(range, { limit: 0, merges: this.options.showMergeCommits })
									: undefined,
							)
						: undefined,
					loadComparisonDefaultCompareWith
						? getBranchMergeTarget(this.view.container, this.branch, {
								associatedPullRequest: prPromise,
								keepSelfAtTip: true,
								timeout: 100,
							})
						: undefined,
				]);
				const log = getSettledValue(logResult);
				if (log == null) return [new MessageNode(this.view, this, l10n.t('No commits could be found.'))];

				const children = [];

				const pausedOpsStatus = getSettledValue(pausedOpStatusResult);
				const unpublishedCommits = new Set(getSettledValue(unpublishedCommitsResult));

				if (pullRequest != null) {
					children.push(new PullRequestNode(this.view, this, pullRequest, branch));
				}

				if (pausedOpsStatus != null) {
					children.push(new PausedOperationStatusNode(this.view, this, branch, pausedOpsStatus, this.root));
				} else if (this.options.showTracking) {
					const status = {
						ref: branch.ref,
						repoPath: branch.repoPath,
						upstream: branch.upstream,
					};

					if (status.upstream != null) {
						if (status.upstream.missing) {
							children.push(
								new BranchTrackingStatusNode(this.view, this, branch, status, 'missing', this.root),
							);
						} else if (this.root && !status.upstream.state.behind && !status.upstream.state.ahead) {
							children.push(
								new BranchTrackingStatusNode(this.view, this, branch, status, 'same', this.root),
							);
						} else {
							if (status.upstream.state.behind) {
								children.push(
									new BranchTrackingStatusNode(this.view, this, branch, status, 'behind', this.root),
								);
							}

							if (status.upstream.state.ahead) {
								children.push(
									new BranchTrackingStatusNode(this.view, this, branch, status, 'ahead', this.root, {
										unpublishedCommits: unpublishedCommits,
									}),
								);
							}
						}
					} else if (!branch.detached) {
						children.push(new BranchTrackingStatusNode(this.view, this, branch, status, 'none', this.root));
					}
				}

				pullRequestInsertIndex = 0;

				if (comparison != null) {
					children.push(comparison);

					if (loadComparisonDefaultCompareWith) {
						const mergeTarget = getSettledValue(targetResult);
						const targetRef = mergeTarget?.target?.ref;

						if (targetRef != null) {
							void comparison.setDefaultCompareWith({
								ref: targetRef,
								label: targetRef,
								notation: '...',
								type: 'branch',
								checkedFiles: [],
							});
						}

						void mergeTarget?.pending?.then(target => {
							if (target == null) return;

							void comparison.setDefaultCompareWith({
								ref: target.ref,
								label: target.ref,
								notation: '...',
								type: 'branch',
								checkedFiles: [],
							});
						});
					}
				}

				if (children.length !== 0) {
					if (this.view.type === 'commits') {
						children.push(new CommitsCurrentBranchNode(this.view, this, this.branch));
					} else {
						children.push(new MessageNode(this.view, this, '', GlyphChars.Dash.repeat(2), ''));
					}
				}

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
					children.push(
						new LoadMoreNode(this.view, this, children.at(-1)!, {
							getCount: () =>
								this.view.container.git
									.getRepositoryService(branch.repoPath)
									.commits.getCommitCount(branch.name),
						}),
					);
				}

				this.children = children;
			} finally {
				// Always fulfill the deferred to prevent orphaned microtasks
				setTimeout(() => onCompleted?.fulfill(), 1);
			}
		}

		return this.children;
	}

	async getTreeItem(): Promise<TreeItem> {
		let hasWorkingChanges: boolean | undefined;
		if (this.worktree != null) {
			const result = await pauseOnCancelOrTimeout(this.getWorktreeHasWorkingChanges(), undefined, 1);
			if (!result.paused) {
				hasWorkingChanges = result.value;
			} else {
				queueMicrotask(() => {
					void result.value.then(() => {
						this.view.triggerNodeChange(this);
					});
				});
			}
		}

		this.loadLanded({ cachedOnly: !this.root && !this.current });

		const parts = await getBranchNodeParts(this.view.container, this.branch, this.current, {
			avatars: this.view.config.avatars,
			hasWorkingChanges: hasWorkingChanges,
			landed: this.landed,
			pendingPullRequest: this.getState('pendingPullRequest'),
			showAsCommits: this.options.showAsCommits,
			showingLocalAndRemoteBranches: this.view.type === 'branches' && this.view.config.showRemoteBranches,
			showStatusDecorationOnly: this.options.showStatusDecorationOnly,
			useBaseNameOnly: !(this.view.config.branches?.layout !== 'tree' || this.compacted || this.avoidCompacting),
			worktree: this.worktree,
			worktreesByBranch: this.context.worktreesByBranch,
		});

		// TODO@axosoft-ramint Temporary workaround, remove when our git commands work on closed repos.
		if (!this.repo.opened) {
			parts.contextValue += '+closed';
		}

		const item = new TreeItem(
			parts.label,
			this.options.expand ? TreeItemCollapsibleState.Expanded : TreeItemCollapsibleState.Collapsed,
		);
		item.id = this.id;
		item.contextValue = parts.contextValue;
		item.description = parts.description;
		item.iconPath = parts.iconPath;
		item.resourceUri = parts.resourceUri;
		item.tooltip = parts.tooltip;

		return item;
	}

	@debug()
	async star(): Promise<void> {
		await setBranchDisposition(this.view.container, this.branch, 'starred');
		void this.view.refresh(true);
	}

	@debug()
	async unstar(): Promise<void> {
		await setBranchDisposition(this.view.container, this.branch, undefined);
		void this.view.refresh(true);
	}

	override refresh(reset?: boolean): void {
		void super.refresh?.(reset);

		this.children = undefined;
		if (reset) {
			this._log = undefined;
			this._worktreeHasWorkingChanges = undefined;
			this.deleteState();
		}
	}

	/** `null` remembers a failed check (e.g. a deleted worktree folder) until the next reset, rather than re-running it on every redraw */
	private _worktreeHasWorkingChanges: boolean | null | undefined;
	private async getWorktreeHasWorkingChanges(): Promise<boolean | undefined> {
		if (this._worktreeHasWorkingChanges === undefined && this.worktree != null) {
			this._worktreeHasWorkingChanges = await GitWorktree.hasWorkingChanges(this.worktree).catch(() => null);
		}
		return this._worktreeHasWorkingChanges ?? undefined;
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
		const { branch } = this;
		return (
			this.view.config.pullRequests.enabled &&
			this.view.config.pullRequests.showForBranches &&
			(branch.upstream != null || branch.remote) &&
			getContext('gitlens:repos:withHostingIntegrationsConnected')?.includes(branch.repoPath) === true
		);
	}

	getLandedStatus(): OverviewBranchMergeTarget | undefined {
		const landed = this.getState('landed');
		return landed != null && landed.tipSha === this.branch.sha && !landed.cachedOnly ? landed.status : undefined;
	}

	getLandedVerdict(): OverviewBranchMergeTarget | undefined {
		return this.landed ? this.getState('landed')?.status : undefined;
	}

	private get landed(): boolean {
		const landed = this.getState('landed');
		const tipSha = this.branch.sha;
		return tipSha != null && landed?.tipSha === tipSha && landed.status?.landed?.tipSha === tipSha;
	}

	private loadLanded(options: {
		cachedOnly: boolean;
		associatedPullRequest?: Promise<PullRequest | undefined>;
	}): void {
		const { branch } = this;
		const tipSha = branch.sha;
		if (branch.remote || branch.detached || !tipSha) return;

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

				this.view.triggerNodeChange(this.root ? (this.parent ?? this) : this);
			});
	}

	private _log: GitLog | undefined;
	private async getLog(svc: GitRepositoryService): Promise<GitLog | undefined> {
		if (this._log == null) {
			let limit =
				this.limit ??
				(this.root && !this.options.limitCommits
					? this.view.config.pageItemLimit
					: this.view.config.defaultItemLimit);
			// Try to show more commits if they are unpublished
			const ahead = this.branch.upstream?.state.ahead ?? 0;
			if (limit !== 0 && ahead > limit) {
				limit = Math.min(ahead + 1, limit * 2);
			}

			this._log = await svc.commits.getLog(this.ref.ref, {
				limit: limit,
				authors: this.options?.authors,
				merges: this.options?.showMergeCommits,
				stashes: this.options?.showStashes,
			});
		}

		return this._log;
	}

	get hasMore(): boolean {
		return this._log?.hasMore ?? true;
	}

	@gate()
	async loadMore(limit?: number | { until?: any }): Promise<void> {
		let log = await window.withProgress({ location: { viewId: this.view.id } }, () =>
			this.getLog(this.view.container.git.getRepositoryService(this.uri.repoPath!)),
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

export async function getBranchNodeParts(
	container: Container,
	branch: GitBranch,
	current: boolean,
	options?: {
		avatars?: boolean;
		hasWorkingChanges?: boolean;
		landed?: boolean;
		pendingPullRequest?: Promise<PullRequest | undefined> | undefined;
		showAsCommits?: boolean;
		showingLocalAndRemoteBranches?: boolean;
		showStatusDecorationOnly?: boolean;
		useBaseNameOnly: boolean;
		worktree?: GitWorktree;
		worktreesByBranch?: Map<string, GitWorktree>;
	},
): Promise<{
	label: string;
	description: string | undefined;
	tooltip: MarkdownString;
	contextValue: string;
	iconPath: IconPath;
	resourceUri: Uri | undefined;
}> {
	const status = branch.status;

	const suffixes = [];
	if (current) {
		if (branch.rebasing) {
			suffixes.push(l10n.t('rebasing'));
		}
		suffixes.push(l10n.t('current branch'));
	}
	if (options?.worktree) {
		if (options.worktree.opened && !current) {
			suffixes.push(l10n.t('in an opened worktree'));
		} else {
			suffixes.push(l10n.t('in a worktree'));
		}
	}

	let tooltip: string | MarkdownString = `$(git-branch) ${formatMarkdownCode(
		branch.nameWithoutRemote,
	)}${formatIndicators(suffixes)}`;

	let contextValue: string = ContextValues.Branch;
	let checkedout = false;
	if (current) {
		contextValue += '+current';
		checkedout = true;
	}
	if (branch.remote) {
		contextValue += '+remote';
	}
	// Per-repo (not workspace-wide) so the publish branch/repository menus pick the right action in a
	// multi-repo workspace; a remote branch implies a remote, so only local branches need the (cached) read
	const hasRemotes =
		branch.remote || (await container.git.getRepositoryService(branch.repoPath).remotes.getRemotes()).length > 0;
	if (hasRemotes) {
		contextValue += '+remotes';
	}
	if (branch.starred) {
		contextValue += '+starred';
	}
	if (branch.upstream != null && !branch.upstream.missing) {
		contextValue += '+tracking';
	}
	if (branch.upstream?.missing) {
		contextValue += '+upstreamGone';
	}
	if (options?.landed) {
		contextValue += '+landed';
	}
	if (options?.showAsCommits) {
		contextValue += '+commits';
	}
	if (options?.worktree != null) {
		contextValue += '+worktree';
		checkedout = true;

		if (options.worktree.opened) {
			contextValue += '+opened';
		}
	} else if (options?.worktreesByBranch?.get(branch.id)?.isDefault) {
		checkedout = true;
	}
	if (checkedout) {
		contextValue += '+checkedout';
	}

	let iconColor: ThemeColor | undefined;
	let description;
	if (!branch.remote) {
		if (branch.upstream != null) {
			let arrows = GlyphChars.Dash;

			const remote = await getBranchRemote(container, branch);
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

			description = options?.showAsCommits
				? `${GitBranch.getTrackingStatus(branch, {
						suffix: pad(GlyphChars.Dot, 1, 1),
					})}${branch.rebasing ? l10n.t('{0} (Rebasing)', branch.nameWithoutRemote) : branch.nameWithoutRemote}${pad(arrows, 2, 2)}${
						branch.upstream.name
					}`
				: `${GitBranch.getTrackingStatus(branch, { suffix: `${GlyphChars.Space} ` })}${arrows}${GlyphChars.Space} ${
						branch.upstream.name
					}`;

			tooltip += `\n\n${formatTrackingTooltip(
				branch.upstream.name,
				branch.upstream.missing,
				branch.upstream.state,
				remote?.provider?.name,
			)}`;

			switch (status) {
				case 'ahead':
					contextValue += '+ahead';
					iconColor = new ThemeColor('gitlens.decorations.branchAheadForegroundColor' satisfies Colors);
					break;
				case 'behind':
					contextValue += '+behind';
					iconColor = new ThemeColor('gitlens.decorations.branchBehindForegroundColor' satisfies Colors);
					break;
				case 'diverged':
					contextValue += '+ahead+behind';
					iconColor = new ThemeColor('gitlens.decorations.branchDivergedForegroundColor' satisfies Colors);
					break;
				case 'upToDate':
					iconColor = new ThemeColor('gitlens.decorations.branchUpToDateForegroundColor' satisfies Colors);
					break;
			}
		} else {
			const providers = getHighlanderProviders(
				await container.git.getRepositoryService(branch.repoPath).remotes.getRemotesWithProviders(),
			);
			const providerName = providers?.length ? providers[0].name : undefined;

			tooltip +=
				providerName == null
					? `\n\n${l10n.t("Local branch, hasn't been published to a remote")}`
					: `\n\n${l10n.t("Local branch, hasn't been published to {0}", escapeMarkdown(providerName))}`;
		}
	}

	if (branch.date != null) {
		description = `${description ? `${description}${pad(GlyphChars.Dot, 2, 2)}` : ''}${GitBranch.formatDateWithStyle(branch, container.BranchDateFormatting)}`;

		tooltip += `\n\n${l10n.t(
			'Last commit {0} ({1})',
			GitBranch.formatDateFromNow(branch),
			GitBranch.formatDate(branch, container.BranchDateFormatting.dateFormat),
		)}`;
	}

	tooltip = new MarkdownString(tooltip, true);
	tooltip.supportHtml = true;

	if (branch.starred) {
		tooltip.appendMarkdown(`\\\n$(star-full) ${l10n.t('Favorited')}`);
	}

	if (options?.pendingPullRequest != null) {
		tooltip.appendMarkdown(
			`\n\n$(loading~spin) ${l10n.t('Loading associated pull request{0}', GlyphChars.Ellipsis)}`,
		);
	}

	let label;
	if (options?.showAsCommits) {
		label = l10n.t('Commits');
	} else {
		const branchName = branch.nameWithoutRemote;
		const displayName = !options?.useBaseNameOnly ? branchName : branch.basename;
		label = branch.rebasing ? l10n.t('{0} (Rebasing)', displayName) : displayName;
	}

	// If there are any remotes then say this is unpublished, otherwise local
	const localUnpublished = status === 'local' && hasRemotes;

	let iconPath: IconPath;
	if (options?.pendingPullRequest != null) {
		iconPath = new ThemeIcon('loading~spin');
	} else if (options?.showAsCommits) {
		iconPath = new ThemeIcon('git-commit', iconColor);
	} else if (options?.worktree != null) {
		iconPath = getWorktreeBranchIconPath(container, branch, options?.hasWorkingChanges);
	} else if (branch.remote && options?.showingLocalAndRemoteBranches) {
		const remote = await getBranchRemote(container, branch);
		iconPath = getRemoteIconPath(container, remote, { avatars: options?.avatars });
	} else {
		iconPath = getBranchIconPath(container, branch);
	}

	return {
		label: label,
		description: description,
		tooltip: tooltip,
		contextValue: contextValue,
		iconPath: iconPath,
		resourceUri: createViewDecorationUri('branch', {
			status: localUnpublished ? 'unpublished' : status,
			current: current,
			worktree: options?.worktree != null ? { opened: options.worktree.opened } : undefined,
			disposition: branch.disposition,
			showStatusOnly: options?.showStatusDecorationOnly,
		}),
	};
}

const emptyDisposable: Disposable = Object.freeze({ dispose: () => {} });

export class CommitsCurrentBranchNode extends SubscribeableViewNode<'commits-current-branch'> {
	private repo: GlRepository | undefined;

	constructor(
		view: View,
		parent: ViewNode,
		readonly branch: GitBranch,
	) {
		super('commits-current-branch', unknownGitUri, view, parent);

		this.repo = view.container.git.getRepository(branch.repoPath);
	}

	getChildren(): ViewNode[] | Promise<ViewNode[]> {
		return [];
	}

	async getTreeItem(): Promise<TreeItem> {
		const lastFetched = (await this.getLastFetched()) ?? 0;
		const fetched = lastFetched ? fromNow(new Date(lastFetched)) : undefined;
		const context =
			fetched != null
				? l10n.t('{0} \u00a0\u2022\u00a0 fetched {1}', this.branch.name, fetched)
				: this.branch.name;

		const item = new TreeItem('', TreeItemCollapsibleState.None);
		item.contextValue = ContextValues.CommitsCurrentBranch;
		item.description =
			fetched != null
				? l10n.t('\u2014\u00a0\u00a0 on {0} \u00a0\u2022\u00a0 fetched {1}', this.branch.name, fetched)
				: l10n.t('\u2014\u00a0\u00a0 on {0}', this.branch.name);
		item.tooltip = context;
		return item;
	}

	protected override etag(): number {
		return this.repo?.etag ?? 0;
	}

	private async getLastFetched(): Promise<number | undefined> {
		return this.branch.upstream?.missing || this.branch.detached ? undefined : this.repo?.getLastFetched();
	}

	@trace()
	protected async subscribe(): Promise<Disposable | undefined> {
		const lastFetched = (await this.getLastFetched()) ?? 0;

		const interval = getLastFetchedUpdateInterval(lastFetched);
		if (lastFetched !== 0 && interval > 0) {
			return Disposable.from(
				this.repo != null ? weakEvent(this.repo.onDidChange, this.onRepositoryChanged, this) : emptyDisposable,
				disposableInterval(() => {
					// Skip update if view is not visible to reduce unnecessary work
					if (!this.view.visible) return;

					// Check if the interval should change, and if so, reset it
					if (interval !== getLastFetchedUpdateInterval(lastFetched)) {
						void this.resetSubscription();
						return;
					}

					this.view.triggerNodeChange(this);
				}, interval),
			);
		}

		return undefined;
	}

	@trace()
	private onRepositoryChanged(_e: RepositoryChangeEvent) {
		this.view.triggerNodeChange(this);
	}
}
