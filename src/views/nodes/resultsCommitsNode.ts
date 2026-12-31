import { l10n, TreeItem, TreeItemCollapsibleState } from 'vscode';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitRevisionRange } from '@gitlens/git/models/revision.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import { map } from '@gitlens/utils/iterable.js';
import { getLoggableName } from '@gitlens/utils/logger.js';
import { maybeStartScopedLogger } from '@gitlens/utils/logger.scoped.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { defer, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import type { TreeViewNodeTypes } from '../../constants.views.js';
import { GitUri } from '../../git/gitUri.js';
import type { CommitsQueryResults, FilesQueryResults } from '../../git/queryResults.js';
import { getChangesForChangelog } from '../../git/utils/-webview/log.utils.js';
import type { AIGenerateChangelogChanges } from '../../plus/ai/actions/generateChangelog.js';
import { configuration } from '../../system/-webview/configuration.js';
import type { ViewsWithCommits } from '../viewBase.js';
import type { PageableViewNode } from './abstract/viewNode.js';
import { ContextValues, getViewNodeId, ViewNode } from './abstract/viewNode.js';
import { AutolinkedItemsNode } from './autolinkedItemsNode.js';
import { CommitNode } from './commitNode.js';
import { LoadMoreNode, MessageNode } from './common.js';
import { ContributorsNode } from './contributorsNode.js';
import { ResultsFilesNode } from './resultsFilesNode.js';
import { StashNode } from './stashNode.js';
import { insertDateMarkers } from './utils/-webview/node.utils.js';

interface Options {
	autolinks: boolean;
	expand: boolean;
	description?: string;
}

export class ResultsCommitsNodeBase<Type extends TreeViewNodeTypes, View extends ViewsWithCommits = ViewsWithCommits>
	extends ViewNode<Type, View>
	implements PageableViewNode
{
	limit: number | undefined;

	private readonly _options: Options;

	constructor(
		type: Type,
		view: View,
		protected override readonly parent: ViewNode,
		public readonly repoPath: string,
		private _label: string,
		protected readonly _results: {
			query: (limit: number | undefined) => Promise<CommitsQueryResults>;
			comparison?: { ref1: string; ref2: string; range: GitRevisionRange };
			deferred?: boolean;
			direction?: 'ahead' | 'behind';
			files?: { repoPath?: string; ref1: string; ref2: string; query: () => Promise<FilesQueryResults> };
		},
		options?: Partial<Options>,
	) {
		super(type, GitUri.fromRepoPath(repoPath), view, parent);

		if (_results.direction != null) {
			this.updateContext({ branchStatusUpstreamType: _results.direction, repoPath: repoPath });
		}
		this._uniqueId = getViewNodeId(this.type, this.context);
		this.limit = this.view.getNodeLastKnownLimit(this);

		this._options = { autolinks: true, expand: true, ...options };
	}

	override get id(): string {
		return this._uniqueId;
	}

	get ref1(): string | undefined {
		return this._results.comparison?.ref1;
	}

	get ref2(): string | undefined {
		return this._results.comparison?.ref2;
	}

	private get isComparisonFiltered(): boolean | undefined {
		return this.context.comparisonFiltered;
	}

	private _onChildrenCompleted: Deferred<void> | undefined;

	async getChildren(): Promise<ViewNode[]> {
		this._onChildrenCompleted?.cancel();
		this._onChildrenCompleted = defer<void>();

		const { log } = await this.getCommitsQueryResults();
		if (!log?.commits.size) {
			this._onChildrenCompleted?.fulfill();
			return [new MessageNode(this.view, this, l10n.t('No results found'))];
		}

		const getBranchAndTagTips = await this.view.container.git
			.getRepositoryService(this.uri.repoPath!)
			.getBranchesAndTagsTipsLookup();

		const children: ViewNode[] = [];
		if (this._options.autolinks) {
			children.push(new AutolinkedItemsNode(this.view, this, this.uri.repoPath!, log, this._expandAutolinks));
		}
		this._expandAutolinks = false;

		if (this._results.comparison?.range && this.view.config.showComparisonContributors) {
			children.push(
				new ContributorsNode(
					this.uri,
					this.view,
					this,
					this.view.container.git.getRepository(this.uri.repoPath!)!,
					{
						files:
							this.view.config.showContributorsFiles && this._results.files
								? { ...this._results.files, direction: this._results.direction }
								: undefined,
						icon: false,
						ref: this._results.comparison?.range,
						stats: this.view.config.showContributorsStatistics,
					},
				),
			);
		}

		const { files } = this._results;
		if (files != null && !this.isComparisonFiltered) {
			children.push(
				new ResultsFilesNode(
					this.view,
					this,
					files.repoPath ?? this.uri.repoPath!,
					files.ref1,
					files.ref2,
					files.query,
					this._results.direction,
					{ expand: false },
				),
			);
		}

		const allowFilteredFiles = log.searchFilters?.files ?? false;

		children.push(
			...insertDateMarkers(
				map(log.commits.values(), c =>
					GitCommit.isStash(c)
						? new StashNode(this.view, this, c, { allowFilteredFiles: allowFilteredFiles, icon: true })
						: new CommitNode(this.view, this, c, undefined, undefined, getBranchAndTagTips, {
								allowFilteredFiles: allowFilteredFiles,
								expand: this._options.expand && log.count === 1,
							}),
				),
				this,
				undefined,
				{ show: log.count > 1 },
			),
		);

		if (log.hasMore) {
			children.push(new LoadMoreNode(this.view, this, children.at(-1)!));
		}

		this._onChildrenCompleted?.fulfill();
		return children;
	}

	async getTreeItem(): Promise<TreeItem> {
		let label;
		let state;

		if (this._results.deferred) {
			label = this._label;
			state = TreeItemCollapsibleState.Collapsed;
		} else {
			let log;

			const result = await pauseOnCancelOrTimeout(this.getCommitsQueryResults(), undefined, 100);
			if (!result.paused) {
				({ label, log } = result.value);

				state = !log?.commits.size
					? TreeItemCollapsibleState.None
					: this._options.expand //|| log.count === 1
						? TreeItemCollapsibleState.Expanded
						: TreeItemCollapsibleState.Collapsed;
			} else {
				queueMicrotask(async () => {
					using scope = maybeStartScopedLogger(`${getLoggableName(this)}.getTreeItem`);
					try {
						if (this._onChildrenCompleted?.promise != null) {
							const timeout = new Promise<void>(resolve => {
								setTimeout(() => {
									scope?.error(undefined, 'onChildrenCompleted promise timed out after 30s');
									resolve();
								}, 30000); // 30 second timeout
							});

							await Promise.race([this._onChildrenCompleted.promise, timeout]);
						}

						void (await result.value);
						this.view.triggerNodeChange(this.parent);
					} catch (ex) {
						scope?.error(ex, 'Failed awaiting children completion');
					}
				});

				// Need to use Collapsed before we have results or the item won't show up in the view until the children are awaited
				// https://github.com/microsoft/vscode/issues/54806 & https://github.com/microsoft/vscode/issues/62214
				state = TreeItemCollapsibleState.Collapsed;
			}
		}

		const item = new TreeItem(label ?? this._label, state);
		item.id = this.id;
		item.contextValue =
			this._results.comparison != null ? ContextValues.CompareResultsCommits : ContextValues.SearchResultsCommits;
		item.description = this._options.description;

		return item;
	}

	@trace()
	override refresh(reset: boolean = false): void {
		if (reset) {
			this._commitsQueryResultsPromise = undefined;
			void this.getCommitsQueryResults();
		}
	}

	private _commitsQueryResultsPromise: Promise<CommitsQueryResults> | undefined;
	private async getCommitsQueryResults() {
		if (this._commitsQueryResultsPromise == null) {
			this._commitsQueryResultsPromise = this._results.query(
				this.limit ?? configuration.get('advanced.maxSearchItems'),
			);
			const results = await this._commitsQueryResultsPromise;

			this._hasMore = results.hasMore;

			if (this._results.deferred) {
				this._results.deferred = false;

				void this.parent.triggerChange(false);
			}
		}

		return this._commitsQueryResultsPromise;
	}

	private _hasMore = true;
	get hasMore(): boolean {
		return this._hasMore;
	}

	private _expandAutolinks: boolean = false;
	async loadMore(limit?: number, context?: Record<string, unknown>): Promise<void> {
		const results = await this.getCommitsQueryResults();
		if (!results?.hasMore) return;

		if (context != null && 'expandAutolinks' in context) {
			this._expandAutolinks = Boolean(context.expandAutolinks);
		}
		await results.more?.(limit ?? this.view.config.pageItemLimit);

		this.limit = results.log?.count;

		void this.triggerChange(false);
	}

	async getChangesForChangelog(): Promise<AIGenerateChangelogChanges> {
		const range: AIGenerateChangelogChanges['range'] = {
			base: { ref: this.ref1!, label: `\`${this.ref1}\`` },
			head: { ref: this.ref2!, label: `\`${this.ref2}\`` },
		};

		const { log } = await this.getCommitsQueryResults();
		if (log == null) return { changes: [], range: range };

		return getChangesForChangelog(this.view.container, range, [...log.commits.values()]);
	}
}

export class ResultsCommitsNode<View extends ViewsWithCommits = ViewsWithCommits> extends ResultsCommitsNodeBase<
	'results-commits',
	View
> {
	constructor(
		view: View,
		parent: ViewNode,
		repoPath: string,
		label: string,
		results: {
			query: (limit: number | undefined) => Promise<CommitsQueryResults>;
			comparison?: { ref1: string; ref2: string; range: GitRevisionRange };
			deferred?: boolean;
			direction?: 'ahead' | 'behind';
			files?: { repoPath?: string; ref1: string; ref2: string; query: () => Promise<FilesQueryResults> };
		},
		options?: Partial<Options>,
	) {
		super('results-commits', view, parent, repoPath, label, results, options);
	}
}
