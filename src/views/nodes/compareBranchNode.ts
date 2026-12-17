import type { TreeCheckboxChangeEvent } from 'vscode';
import { Disposable, l10n, ThemeIcon, TreeItem, TreeItemCollapsibleState } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import { createRevisionRange, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import type { WatcherRepoChangeEvent } from '@gitlens/git/watching/changeEvent.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { weakEvent } from '@gitlens/utils/event.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { ViewShowBranchComparison } from '../../config.js';
import { GlyphChars } from '../../constants.js';
import type { StoredBranchComparison, StoredBranchComparisons, StoredNamedRef } from '../../constants.storage.js';
import type { GitUri } from '../../git/gitUri.js';
import type { CommitsQueryResults, FilesQueryResults } from '../../git/queryResults.js';
import { getAheadBehindFilesQuery, getCommitsQuery, getFilesQuery } from '../../git/queryResults.js';
import { CommandQuickPickItem } from '../../quickpicks/items/common.js';
import { showReferencePicker } from '../../quickpicks/referencePicker.js';
import type { ViewsWithBranches } from '../viewBase.js';
import type { WorktreesView } from '../worktreesView.js';
import { SubscribeableViewNode } from './abstract/subscribeableViewNode.js';
import type { ViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId } from './abstract/viewNode.js';
import {
	getComparisonCheckedFiles,
	getComparisonStoragePrefix,
	resetComparisonCheckedFiles,
	restoreComparisonCheckedFiles,
} from './compareResultsNode.js';
import { ResultsCommitsNode } from './resultsCommitsNode.js';
import { ResultsFilesNode } from './resultsFilesNode.js';

type State = {
	filterCommits: GitUser[] | undefined;
};

export class CompareBranchNode extends SubscribeableViewNode<
	'compare-branch',
	ViewsWithBranches | WorktreesView,
	ViewNode,
	State
> {
	constructor(
		uri: GitUri,
		view: ViewsWithBranches | WorktreesView,
		protected override readonly parent: ViewNode,
		public readonly branch: GitBranch,
		private readonly showComparison: ViewShowBranchComparison,
		public readonly root: boolean = false,
		private readonly worktree?: { readonly path: string | undefined },
	) {
		super('compare-branch', uri, view, parent);

		this.updateContext({
			branch: branch,
			root: root,
			storedComparisonId: this.getStorageId(),
			workingFilesUnavailable: worktree != null && worktree.path == null,
		});
		this._uniqueId = getViewNodeId(this.type, this.context);
		this.loadCompareWith();
	}

	protected override etag(): number {
		return this.worktree != null && this.compareWithWorkingTree ? performance.now() : 0;
	}

	get ahead(): { readonly ref1: string; readonly ref2: string } {
		return {
			ref1: this._compareWith?.ref || 'HEAD',
			ref2: this.branch.ref,
		};
	}

	get behind(): { readonly ref1: string; readonly ref2: string } {
		return {
			ref1: this.branch.ref,
			ref2: this._compareWith?.ref || 'HEAD',
		};
	}

	get compareRef(): StoredNamedRef {
		return { label: this.branch.name, ref: this.branch.sha! };
	}

	private _compareWith: StoredBranchComparison | undefined;
	get compareWith(): StoredBranchComparison | undefined {
		return this._compareWith;
	}

	get compareWithRef(): StoredNamedRef | undefined {
		return this._compareWith != null ? { label: this._compareWith.label, ref: this._compareWith.ref } : undefined;
	}

	private _isFiltered: boolean | undefined;
	private get filterByAuthors(): GitUser[] | undefined {
		const authors = this.getState('filterCommits');

		const isFiltered = Boolean(authors?.length);
		if (this._isFiltered != null && this._isFiltered !== isFiltered) {
			this.updateContext({ comparisonFiltered: isFiltered });
		}
		this._isFiltered = isFiltered;

		return authors;
	}

	get repoPath(): string {
		return this.branch.repoPath;
	}

	private get filesRepoPath(): string {
		return this.worktree?.path ?? this.repoPath;
	}

	private get shouldWatchWorkingTree(): boolean {
		return this.compareWithWorkingTree && (this.worktree == null || this._compareWith != null);
	}

	private _watchingWorkingTree = false;

	override async ensureSubscription(force?: boolean, visible?: boolean): Promise<void> {
		if (this.subscription != null && this._watchingWorkingTree !== this.shouldWatchWorkingTree) {
			await this.unsubscribe();
		}

		return super.ensureSubscription(force, visible);
	}

	@trace()
	protected override async subscribe(): Promise<Disposable | undefined> {
		const subscriptions: Disposable[] = [
			weakEvent(this.view.onDidChangeNodesCheckedState, this.onNodesCheckedStateChanged, this),
		];

		this._watchingWorkingTree = this.shouldWatchWorkingTree;
		if (this._watchingWorkingTree && this.worktree?.path != null) {
			const watcher = await this.view.container.git
				.getRepositoryService(this.worktree.path)
				.watch({ workingTreeDelayMs: 2500 })
				.catch(() => undefined);
			if (watcher != null) {
				subscriptions.push(
					weakEvent(watcher.onDidChangeWorkingTree, this.onWorkingTreeChanged, this),
					weakEvent(watcher.onDidChange, this.onWorktreeRepositoryChanged, this, [watcher]),
				);
			}
		} else if (this._watchingWorkingTree) {
			const repo = this.view.container.git.getRepository(this.uri);
			if (repo != null) {
				subscriptions.push(
					weakEvent(repo.onDidChangeWorkingTree, this.onWorkingTreeChanged, this, [repo.watchWorkingTree()]),
				);
			}
		}

		return Disposable.from(...subscriptions);
	}

	private onWorkingTreeChanged() {
		void this.triggerChange(true);
	}

	private onWorktreeRepositoryChanged(e: WatcherRepoChangeEvent) {
		if (!e.changed('index', 'head', 'heads', 'ignores')) return;

		void this.triggerChange(true);
	}

	private onNodesCheckedStateChanged(e: TreeCheckboxChangeEvent<ViewNode>) {
		const prefix = getComparisonStoragePrefix(this.getStorageId());
		if (e.items.some(([n]) => n.id?.startsWith(prefix))) {
			void this.storeCompareWith(false).catch();
		}
	}

	async getChildren(): Promise<ViewNode[]> {
		if (this._compareWith == null) return [];

		if (this.children == null) {
			const ahead = {
				...this.ahead,
				range: createRevisionRange(
					this.ahead.ref1,
					this.compareWithWorkingTree && this.worktree == null ? '' : this.ahead.ref2,
					'..',
				),
			};
			const behind = { ...this.behind, range: createRevisionRange(this.behind.ref1, this.behind.ref2, '..') };

			const counts = await this.view.container.git
				.getRepositoryService(this.repoPath)
				.commits.getLeftRightCommitCount(createRevisionRange(behind.ref1, behind.ref2, '...'), {
					authors: this.filterByAuthors,
				});

			const svc = this.view.container.git.getRepositoryService(this.repoPath);
			const mergeBase =
				(await svc.refs.getMergeBase(behind.ref1, behind.ref2, {
					forkPoint: true,
				})) ?? (await svc.refs.getMergeBase(behind.ref1, behind.ref2));

			const filesRepoPath = this.filesRepoPath;
			const filesTarget = await this.getFilesTarget(behind.ref2);

			const behindCount = counts?.right ?? 0;
			const aheadCount = counts?.left ?? 0;
			const children: ViewNode[] = [
				new ResultsCommitsNode(
					this.view,
					this,
					this.repoPath,
					l10n.t('Behind'),
					{
						query: this.getCommitsQuery(behind.range),
						comparison: behind,
						direction: 'behind',
						files: {
							repoPath: filesRepoPath,
							ref1: this.compareWithWorkingTree ? '' : (mergeBase ?? behind.ref1),
							ref2: filesTarget,
							query: () => this.getBehindFilesQuery(filesTarget),
						},
					},
					{
						description: getCommitCountLabel(behindCount),
						expand: false,
					},
				),
				new ResultsCommitsNode(
					this.view,
					this,
					this.repoPath,
					l10n.t('Ahead'),
					{
						query: this.getCommitsQuery(ahead.range),
						comparison: ahead,
						direction: 'ahead',
						files: {
							repoPath: filesRepoPath,
							ref1: mergeBase ?? filesTarget,
							ref2: this.compareWithWorkingTree ? '' : ahead.ref2,
							query: () => this.getAheadFilesQuery(filesTarget),
						},
					},
					{
						description: getCommitCountLabel(aheadCount),
						expand: false,
					},
				),
			];

			if (!this.filterByAuthors?.length) {
				children.push(
					new ResultsFilesNode(
						this.view,
						this,
						filesRepoPath,
						filesTarget,
						this.compareWithWorkingTree ? '' : this.branch.ref,
						() => this.getFilesQuery(filesTarget),
						undefined,
						{ expand: false },
					),
				);
			}

			this.children = children;
		}
		return this.children;
	}

	getTreeItem(): TreeItem {
		let state: TreeItemCollapsibleState;
		let label;
		let tooltip;
		if (this._compareWith == null) {
			const compareRef = this.compareWithWorkingTree ? l10n.t('Working Tree') : this.branch.name;
			label = l10n.t('Compare {0} with <branch, tag, or ref>', compareRef);
			state = TreeItemCollapsibleState.None;
			tooltip = l10n.t('Click to compare {0} with a branch, tag, or ref', compareRef);
		} else {
			const compareRef = this.compareWithWorkingTree ? l10n.t('Working Tree') : this.branch.name;
			const compareWithRef =
				this._compareWith.label ??
				shortenRevision(this._compareWith.ref, {
					strings: { working: l10n.t('Working Tree') },
				});
			label = l10n.t('Compare {0} with {1}', compareRef, compareWithRef);
			state = TreeItemCollapsibleState.Collapsed;
		}

		const item = new TreeItem(label, state);
		item.id = this.id;
		item.contextValue = `${ContextValues.CompareBranch}${this.branch.current ? '+current' : ''}+${
			this.comparisonType
		}${this._compareWith == null ? '' : '+comparing'}${this.root ? '+root' : ''}${
			this.filterByAuthors?.length ? '+filtered' : ''
		}`;

		if (this._compareWith == null) {
			item.command = {
				title: this.compareWithWorkingTree
					? l10n.t('Compare {0} (working) with{1}', this.branch.name, GlyphChars.Ellipsis)
					: l10n.t('Compare {0} with{1}', this.branch.name, GlyphChars.Ellipsis),
				command: 'gitlens.views.editNode',
				arguments: [this],
			};
		}

		item.iconPath = new ThemeIcon('git-compare');
		item.tooltip = tooltip;

		return item;
	}

	@debug()
	async clear(): Promise<void> {
		this._compareWith = undefined;
		await this.updateCompareWith(undefined);

		this.children = undefined;
		this.view.triggerNodeChange(this);
	}

	@debug()
	clearReviewed(): void {
		void this.storeCompareWith(true).catch();
		void this.triggerChange();
	}

	@debug()
	async edit(): Promise<void> {
		const title = this.compareWithWorkingTree
			? l10n.t('Compare {0} (working) with', this.branch.name)
			: l10n.t('Compare {0} with', this.branch.name);
		const pick = await showReferencePicker(
			this.branch.repoPath,
			title,
			l10n.t('Choose a reference (branch, tag, etc) to compare with'),
			{
				allowedAdditionalInput: { rev: true },
				picked: this.branch.ref,
				preserveTypedRevisions: true,
				sort: { branches: { current: true }, tags: {} },
			},
		);
		if (pick == null || pick instanceof CommandQuickPickItem) return;

		await this.updateCompareWith({
			ref: pick.ref,
			notation: undefined,
			type:
				this._pendingComparisonType ??
				this.getStoredComparisonType() ??
				(this.worktree == null ? this.comparisonType : undefined),
		});

		this.children = undefined;
		this.view.triggerNodeChange(this);
	}

	@trace()
	override refresh(reset?: boolean): void | { cancel: boolean } | Promise<void | { cancel: boolean }> {
		this.loadCompareWith();
		return super.refresh(reset);
	}

	@debug()
	async setComparisonType(comparisonType: Exclude<ViewShowBranchComparison, false>): Promise<void> {
		if (this._compareWith != null) {
			await this.updateCompareWith({ ...this._compareWith, type: comparisonType, checkedFiles: undefined });
		} else {
			this._pendingComparisonType = comparisonType;
		}

		this.children = undefined;
		this.view.triggerNodeChange(this);
	}

	@debug()
	async setDefaultCompareWith(compareWith: StoredBranchComparison): Promise<void> {
		if (this._compareWith != null) return;

		await this.updateCompareWith(compareWith);
	}

	private _pendingComparisonType: StoredBranchComparison['type'];
	private get comparisonType(): Exclude<ViewShowBranchComparison, false> {
		if (this.worktree != null) return this.worktree.path != null ? this.showComparison : 'branch';
		if (!this.branch.current) return 'branch';

		return this._compareWith?.type ?? this._pendingComparisonType ?? this.showComparison;
	}

	private get compareWithWorkingTree() {
		return this.comparisonType === 'working';
	}

	private async getFilesTarget(target: string): Promise<string> {
		if (this.filesRepoPath === this.repoPath || !/HEAD|@/.test(target)) return target;

		const sha = await this.view.container.git.getRepositoryService(this.repoPath).refs.validateReference(target);
		return sha ?? target;
	}

	private async getAheadFilesQuery(target: string): Promise<FilesQueryResults> {
		return getAheadBehindFilesQuery(
			this.view.container,
			this.filesRepoPath,
			createRevisionRange(target, this.branch.ref || 'HEAD', '...'),
			this.compareWithWorkingTree,
		);
	}

	private async getBehindFilesQuery(target: string): Promise<FilesQueryResults> {
		return getAheadBehindFilesQuery(
			this.view.container,
			this.filesRepoPath,
			createRevisionRange(this.branch.ref, target, '...'),
			false,
		);
	}

	private getCommitsQuery(range: string): (limit: number | undefined) => Promise<CommitsQueryResults> {
		return getCommitsQuery(this.view.container, this.repoPath, range, this.filterByAuthors);
	}

	private getFilesQuery(target: string): Promise<FilesQueryResults> {
		return getFilesQuery(
			this.view.container,
			this.filesRepoPath,
			this.compareWithWorkingTree ? '' : this.branch.ref,
			target,
		);
	}

	private getStorageId() {
		return `${this.branch.id}${this.branch.current ? '+current' : ''}`;
	}

	private loadCompareWith() {
		const comparisons = this.view.container.storage.getWorkspace('branch:comparisons');

		const storageId = this.getStorageId();
		const compareWith = comparisons?.[storageId];
		if (compareWith != null && typeof compareWith === 'string') {
			this._compareWith = {
				ref: compareWith,
				notation: undefined,
				type: undefined,
			};
		} else {
			this._compareWith = compareWith;
			if (compareWith != null) {
				restoreComparisonCheckedFiles(this.view, compareWith.checkedFiles);
			}
		}
	}

	private getStoredComparisonType(): StoredBranchComparison['type'] {
		const stored = this.view.container.storage.getWorkspace('branch:comparisons')?.[this.getStorageId()];
		return stored != null && typeof stored !== 'string' ? stored.type : undefined;
	}

	private async storeCompareWith(resetCheckedFiles: boolean, type = this.getStoredComparisonType()) {
		const storageId = this.getStorageId();
		if (resetCheckedFiles) {
			resetComparisonCheckedFiles(this.view, storageId);
		}

		let comparisons = this.view.container.storage.getWorkspace('branch:comparisons');
		if (comparisons == null) {
			if (this._compareWith == null) return;

			comparisons = Object.create(null) as StoredBranchComparisons;
		}

		if (this._compareWith != null) {
			const checkedFiles = getComparisonCheckedFiles(this.view, storageId);
			this._compareWith.checkedFiles = checkedFiles;

			comparisons[storageId] = { ...this._compareWith, type: type };
		} else {
			if (comparisons[storageId] == null) return;

			const { [storageId]: _, ...rest } = comparisons;
			comparisons = rest;
		}
		await this.view.container.storage.storeWorkspace('branch:comparisons', comparisons);
	}

	private async updateCompareWith(compareWith: StoredBranchComparison | undefined) {
		this._compareWith = compareWith;
		this._pendingComparisonType = undefined;
		await this.storeCompareWith(true, compareWith?.type);
	}
}

function getCommitCountLabel(count: number): string {
	return formatPlural(l10n.t('{0, plural, one{{0} commit} other{{0} commits}}'), [count]);
}
