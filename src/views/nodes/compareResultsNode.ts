import type { TreeCheckboxChangeEvent } from 'vscode';
import { Disposable, l10n, ThemeIcon, TreeItem, TreeItemCheckboxState, TreeItemCollapsibleState, window } from 'vscode';
import type { GitUser } from '@gitlens/git/models/user.js';
import { createRevisionRange, isSha, shortenRevision } from '@gitlens/git/utils/revision.utils.js';
import { md5 } from '@gitlens/utils/crypto.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { weakEvent } from '@gitlens/utils/event.js';
import { getLoggableName } from '@gitlens/utils/logger.js';
import { maybeStartScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { StoredNamedRef } from '../../constants.storage.js';
import type { FilesComparison } from '../../git/actions/commit.js';
import { GitUri } from '../../git/gitUri.js';
import type { RepositoryChangeEvent } from '../../git/models/repository.js';
import type { CommitsQueryResults, FilesQueryResults } from '../../git/queryResults.js';
import { getAheadBehindFilesQuery, getCommitsQuery, getFilesQuery } from '../../git/queryResults.js';
import { gate } from '../../system/decorators/gate.js';
import type { SearchAndCompareView } from '../searchAndCompareView.js';
import type { View } from '../viewBase.js';
import { SubscribeableViewNode } from './abstract/subscribeableViewNode.js';
import type { ViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId } from './abstract/viewNode.js';
import { ResultsCommitsNode } from './resultsCommitsNode.js';
import { ResultsFilesNode } from './resultsFilesNode.js';

type State = {
	filterCommits: GitUser[] | undefined;
};

export class CompareResultsNode extends SubscribeableViewNode<
	'compare-results',
	SearchAndCompareView,
	ViewNode,
	State
> {
	constructor(
		view: SearchAndCompareView,
		protected override readonly parent: ViewNode,
		public readonly repoPath: string,
		private _ref: StoredNamedRef,
		private _compareWith: StoredNamedRef,
		private _storedAt: number = 0,
		private _name?: string,
	) {
		super('compare-results', GitUri.fromRepoPath(repoPath), view, parent);

		this.updateContext({
			comparisonId: `${_ref.ref}+${_compareWith.ref}`,
			repoPath: repoPath,
			storedComparisonId: this.getStorageId(),
		});
		this._uniqueId = getViewNodeId(this.type, this.context);

		// If this is a new comparison, save it
		if (this._storedAt === 0) {
			this._storedAt = Date.now();
			void this.store(true).catch();
		}
	}

	override get id(): string {
		return this._uniqueId;
	}

	private get isFixed(): boolean {
		return isSha(this._ref.ref) && isSha(this._compareWith.ref);
	}

	protected override etag(): number {
		if (this.isFixed) return this._storedAt;

		return this.view.container.git.getRepository(this.repoPath)?.etag ?? 0;
	}

	get order(): number {
		return this._storedAt;
	}

	get ahead(): { readonly ref1: string; readonly ref2: string } {
		return {
			ref1: this._compareWith.ref || 'HEAD',
			ref2: this._ref.ref,
		};
	}

	get behind(): { readonly ref1: string; readonly ref2: string } {
		return {
			ref1: this._ref.ref,
			ref2: this._compareWith.ref || 'HEAD',
		};
	}

	get compareRef(): StoredNamedRef {
		return this._ref;
	}

	get compareWithRef(): StoredNamedRef {
		return this._compareWith;
	}

	get name(): string | undefined {
		return this._name;
	}

	getDefaultLabel(): string {
		const ref = this._ref.label ?? shortenRevision(this._ref.ref, { strings: { working: l10n.t('Working Tree') } });
		const compareWithRef =
			this._compareWith.label ??
			shortenRevision(this._compareWith.ref, { strings: { working: l10n.t('Working Tree') } });
		return l10n.t('Comparing {0} with {1}', ref, compareWithRef);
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

	@trace()
	protected override subscribe(): Disposable | Promise<Disposable | undefined> | undefined {
		const disposables = [weakEvent(this.view.onDidChangeNodesCheckedState, this.onNodesCheckedStateChanged, this)];

		if (!this.isFixed) {
			const repo = this.view.container.git.getRepository(this.repoPath);
			if (repo != null) {
				disposables.push(weakEvent(repo.onDidChange, this.onRepositoryChanged, this));
			} else {
				disposables.push(
					weakEvent(this.view.container.git.onDidChangeRepositories, this.onRepositoriesChanged, this),
				);
			}
		}

		return Disposable.from(...disposables);
	}

	private onRepositoryChanged(e: RepositoryChangeEvent) {
		if (!e.changed('head', 'heads', 'remotes', 'tags', 'unknown')) return;

		using scope = maybeStartScopedLogger(`${getLoggableName(this)}.onRepositoryChanged(e=${e.toString()})`);
		scope?.trace('triggering node refresh');

		void this.triggerChange(true);
	}

	private onRepositoriesChanged() {
		if (this.view.container.git.getRepository(this.repoPath) == null) return;

		void this.resetSubscription();
		void this.triggerChange(true);
	}

	private onNodesCheckedStateChanged(e: TreeCheckboxChangeEvent<ViewNode>) {
		const prefix = getComparisonStoragePrefix(this.getStorageId());
		if (e.items.some(([n]) => n.id?.startsWith(prefix))) {
			void this.store(true).catch();
		}
	}

	dismiss(): void {
		void this.remove(true);
	}

	async getChildren(): Promise<ViewNode[]> {
		if (this.children == null) {
			const ahead = {
				...this.ahead,
				range: createRevisionRange(this.ahead.ref1, this.ahead.ref2, '..'),
			};
			const behind = { ...this.behind, range: createRevisionRange(this.behind.ref1, this.behind.ref2, '..') };

			const svc = this.view.container.git.getRepositoryService(this.repoPath);

			const counts = await svc.commits.getLeftRightCommitCount(
				createRevisionRange(behind.ref1 || 'HEAD', behind.ref2, '...'),
				{
					authors: this.filterByAuthors,
				},
			);

			const mergeBase =
				(await svc.refs.getMergeBase(behind.ref1, behind.ref2, {
					forkPoint: true,
				})) ?? (await svc.refs.getMergeBase(behind.ref1, behind.ref2));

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
							ref1: behind.ref1 === '' ? '' : (mergeBase ?? behind.ref1),
							ref2: behind.ref2,
							query: this.getBehindFilesQuery.bind(this),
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
							ref1: mergeBase ?? ahead.ref1,
							ref2: ahead.ref2,
							query: this.getAheadFilesQuery.bind(this),
						},
					},
					{
						description: getCommitCountLabel(aheadCount),
						expand: false,
					},
				),
			];

			// Can't support showing files when commits are filtered
			if (!this.filterByAuthors?.length) {
				children.push(
					new ResultsFilesNode(
						this.view,
						this,
						this.repoPath,
						this._compareWith.ref,
						this._ref.ref,
						this.getFilesQuery.bind(this),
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
		let description;
		if (this.view.container.git.repositoryCount > 1) {
			const repo = this.repoPath ? this.view.container.git.getRepository(this.repoPath) : undefined;
			description = repo?.name ?? this.repoPath;
		}

		const label = this.getDefaultLabel();
		const item = new TreeItem(this._name ?? label, TreeItemCollapsibleState.Collapsed);
		item.id = this.id;
		item.contextValue = `${ContextValues.CompareResults}${this._ref.ref === '' ? '+working' : ''}${
			this.filterByAuthors?.length ? '+filtered' : ''
		}`;
		item.description = description;
		if (this._name != null) {
			item.tooltip = label;
		}
		item.iconPath = new ThemeIcon('compare-changes');

		return item;
	}

	@gate()
	@trace()
	async getDiffRefs(): Promise<[string, string]> {
		return Promise.resolve<[string, string]>([this._compareWith.ref, this._ref.ref]);
	}

	async getFilesComparison(): Promise<FilesComparison | undefined> {
		const children = await this.getChildren();
		const node = children.find(c => c.is('results-files'));
		return node?.getFilesComparison();
	}

	@debug()
	clearReviewed(): void {
		resetComparisonCheckedFiles(this.view, this.getStorageId());
		void this.store().catch();
	}

	@debug()
	async rename(name: string | undefined): Promise<void> {
		this._name = name || undefined;
		await this.store(true);

		void this.triggerChange(false);
	}

	@debug()
	async swap(): Promise<void> {
		if (this._ref.ref === '') {
			void window.showErrorMessage(l10n.t('Cannot swap comparisons with the working tree'));
			return;
		}

		// Save the current id so we can update it later
		const currentId = this.getStorageId();

		const ref1 = this._ref;
		this._ref = this._compareWith;
		this._compareWith = ref1;

		// Remove the existing stored item and save a new one
		await this.replace(currentId, true);

		this.children = undefined;
		this.view.triggerNodeChange(this.parent);
		void this.view.reveal(this, { expand: true, focus: true, select: true });
	}

	private async getAheadFilesQuery(): Promise<FilesQueryResults> {
		return getAheadBehindFilesQuery(
			this.view.container,
			this.repoPath,
			createRevisionRange(this._compareWith?.ref || 'HEAD', this._ref.ref || 'HEAD', '...'),
			this._ref.ref === '',
		);
	}

	private async getBehindFilesQuery(): Promise<FilesQueryResults> {
		return getAheadBehindFilesQuery(
			this.view.container,
			this.repoPath,
			createRevisionRange(this._ref.ref || 'HEAD', this._compareWith.ref || 'HEAD', '...'),
			false,
		);
	}

	private getCommitsQuery(range: string): (limit: number | undefined) => Promise<CommitsQueryResults> {
		return getCommitsQuery(this.view.container, this.repoPath, range, this.filterByAuthors);
	}

	private getFilesQuery(): Promise<FilesQueryResults> {
		return getFilesQuery(this.view.container, this.repoPath, this._ref.ref, this._compareWith.ref);
	}

	private getStorageId() {
		return md5(`${this.repoPath}|${this._ref.ref}|${this._compareWith.ref}`, 'base64');
	}

	private remove(silent: boolean = false) {
		resetComparisonCheckedFiles(this.view, this.getStorageId());
		return this.view.updateStorage(this.getStorageId(), undefined, silent);
	}

	private async replace(id: string, silent: boolean = false) {
		resetComparisonCheckedFiles(this.view, id);
		await this.view.updateStorage(id, undefined, silent);
		return this.store(silent);
	}

	store(silent = false): Promise<void> {
		const storageId = this.getStorageId();
		const checkedFiles = getComparisonCheckedFiles(this.view, storageId);

		return this.view.updateStorage(
			storageId,
			{
				type: 'comparison',
				timestamp: this._storedAt,
				path: this.repoPath,
				name: this._name,
				ref1: { label: this._ref.label, ref: this._ref.ref },
				ref2: { label: this._compareWith.label, ref: this._compareWith.ref },
				checkedFiles: checkedFiles.length > 0 ? checkedFiles : undefined,
			},
			silent,
		);
	}
}

function getCommitCountLabel(count: number): string {
	return formatPlural(l10n.t('{0, plural, one{{0} commit} other{{0} commits}}'), [count]);
}

export function getComparisonStoragePrefix(storageId: string): string {
	return `${storageId}|`;
}

export function getComparisonCheckedFiles(view: View, storageId: string): string[] {
	const checkedFiles = [];

	const checked = view.nodeState.get<TreeItemCheckboxState>(getComparisonStoragePrefix(storageId), 'checked');
	for (const [key, value] of checked) {
		if (value === TreeItemCheckboxState.Checked) {
			checkedFiles.push(key);
		}
	}
	return checkedFiles;
}

export function resetComparisonCheckedFiles(view: View, storageId: string): void {
	view.nodeState.delete(getComparisonStoragePrefix(storageId), 'checked');
}

export function restoreComparisonCheckedFiles(view: View, checkedFiles: string[] | undefined): void {
	if (checkedFiles?.length) {
		for (const id of checkedFiles) {
			view.nodeState.storeState(id, 'checked', TreeItemCheckboxState.Checked, true);
		}
	}
}
