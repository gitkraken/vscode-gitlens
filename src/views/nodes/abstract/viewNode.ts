import type { CancellationToken, Command, Disposable, Event, TreeItem } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitContributor } from '@gitlens/git/models/contributor.js';
import type { GitFile } from '@gitlens/git/models/file.js';
import type { GitPausedOperation } from '@gitlens/git/models/pausedOperationStatus.js';
import type { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { GitReflogRecord } from '@gitlens/git/models/reflog.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { GitTag } from '@gitlens/git/models/tag.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import { loggable, logName, trace } from '@gitlens/utils/decorators/log.js';
import { sequentialize } from '@gitlens/utils/decorators/sequentialize.js';
import { is as isA } from '@gitlens/utils/function.js';
import type { TreeViewNodeTypes, TreeViewTypes } from '../../../constants.views.js';
import type { GitUri } from '../../../git/gitUri.js';
import { unknownGitUri } from '../../../git/gitUri.js';
import type { GlRepository } from '../../../git/models/repository.js';
import type { Draft } from '../../../plus/drafts/models/drafts.js';
import { getLaunchpadItemKey } from '../../../plus/launchpad/launchpadIdentity.js';
import type { LaunchpadItem } from '../../../plus/launchpad/launchpadProvider.js';
import type { LaunchpadGroup } from '../../../plus/launchpad/models/launchpad.js';
import { getLaunchpadActionCategory, launchpadCategoryToGroupMap } from '../../../plus/launchpad/models/launchpad.js';
import type {
	CloudWorkspace,
	CloudWorkspaceRepositoryDescriptor,
} from '../../../plus/workspaces/models/cloudWorkspace.js';
import type {
	LocalWorkspace,
	LocalWorkspaceRepositoryDescriptor,
} from '../../../plus/workspaces/models/localWorkspace.js';
import type { View } from '../../viewBase.js';
import type { BranchTrackingStatus } from '../branchTrackingStatusNode.js';
import type { TreeViewNodesByType } from '../utils/-webview/node.utils.js';

export const enum ContextValues {
	ActiveFileHistory = 'gitlens:history:active:file',
	ActiveLineHistory = 'gitlens:history:active:line',
	AutolinkedItems = 'gitlens:autolinked:items',
	AutolinkedItem = 'gitlens:autolinked:item',
	Branch = 'gitlens:branch',
	Branches = 'gitlens:branches',
	BranchOrTagFolder = 'gitlens:pseudo:folder',
	BranchStatusAheadOfUpstream = 'gitlens:status-branch:upstream:ahead',
	BranchStatusBehindUpstream = 'gitlens:status-branch:upstream:behind',
	BranchStatusMissingUpstream = 'gitlens:status-branch:upstream:missing',
	BranchStatusNoUpstream = 'gitlens:status-branch:upstream:none',
	BranchStatusSameAsUpstream = 'gitlens:status-branch:upstream:same',
	BranchStatusFiles = 'gitlens:status-branch:files',
	CodeSuggestions = 'gitlens:drafts:code-suggestions',
	Commit = 'gitlens:commit',
	Commits = 'gitlens:commits',
	CommitsCurrentBranch = 'gitlens:commits:current-branch',
	Compare = 'gitlens:compare',
	CompareBranch = 'gitlens:compare:branch',
	CompareResults = 'gitlens:compare:results',
	CompareResultsCommits = 'gitlens:compare:results:commits',
	Contributor = 'gitlens:contributor',
	Contributors = 'gitlens:contributors',
	DateMarker = 'gitlens:date-marker',
	Draft = 'gitlens:draft',
	File = 'gitlens:file',
	FileHistory = 'gitlens:history:file',
	Folder = 'gitlens:folder',
	Grouping = 'gitlens:grouping',
	LaunchpadItem = 'gitlens:launchpad:item',
	LaunchpadError = 'gitlens:launchpad:error',
	LaunchpadErrorAuth = 'gitlens:launchpad:error+auth',
	LineHistory = 'gitlens:history:line',
	MergeConflictCurrentChanges = 'gitlens:merge-conflict:current',
	MergeConflictIncomingChanges = 'gitlens:merge-conflict:incoming',
	Message = 'gitlens:message',
	MessageSignIn = 'gitlens:message:signin',
	Pager = 'gitlens:pager',
	PausedOperationCherryPick = 'gitlens:paused-operation:cherry-pick',
	PausedOperationMerge = 'gitlens:paused-operation:merge',
	PausedOperationRebase = 'gitlens:paused-operation:rebase',
	PausedOperationRevert = 'gitlens:paused-operation:revert',
	PullRequest = 'gitlens:pullrequest',
	Reflog = 'gitlens:reflog',
	ReflogRecord = 'gitlens:reflog-record',
	Remote = 'gitlens:remote',
	Remotes = 'gitlens:remotes',
	Repositories = 'gitlens:repositories',
	GlRepository = 'gitlens:repository',
	RepositoryFolder = 'gitlens:repo-folder',
	ResultsFile = 'gitlens:file:results',
	ResultsFiles = 'gitlens:results:files',
	SearchAndCompare = 'gitlens:searchAndCompare',
	SearchResults = 'gitlens:search:results',
	SearchResultsCommits = 'gitlens:search:results:commits',
	Stash = 'gitlens:stash',
	Stashes = 'gitlens:stashes',
	StatusFileCommits = 'gitlens:status:file:commits',
	StatusFiles = 'gitlens:status:files',
	StatusAheadOfUpstream = 'gitlens:status:upstream:ahead',
	StatusBehindUpstream = 'gitlens:status:upstream:behind',
	StatusMissingUpstream = 'gitlens:status:upstream:missing',
	StatusNoUpstream = 'gitlens:status:upstream:none',
	StatusSameAsUpstream = 'gitlens:status:upstream:same',
	Tag = 'gitlens:tag',
	Tags = 'gitlens:tags',
	UncommittedFiles = 'gitlens:uncommitted:files',
	Workspace = 'gitlens:workspace',
	WorkspaceMissingRepository = 'gitlens:workspaceMissingRepository',
	Workspaces = 'gitlens:workspaces',
	Worktree = 'gitlens:worktree',
	Worktrees = 'gitlens:worktrees',
}

export interface AmbientContext {
	readonly branch?: GitBranch;
	readonly branchStatus?: BranchTrackingStatus;
	readonly branchStatusUpstreamType?: 'ahead' | 'behind' | 'same' | 'missing' | 'none';
	readonly commit?: GitCommit;
	readonly comparisonId?: string;
	readonly comparisonFiltered?: boolean;
	readonly contributor?: GitContributor;
	readonly draft?: Draft;
	readonly file?: GitFile;
	readonly launchpadGroup?: LaunchpadGroup;
	readonly launchpadItem?: LaunchpadItem;
	readonly pausedOperation?: GitPausedOperation;
	readonly pullRequest?: PullRequest;
	readonly reflog?: GitReflogRecord;
	readonly remote?: GitRemote;
	readonly repository?: GlRepository;
	readonly repoPath?: string;
	readonly root?: boolean;
	readonly searchId?: string;
	readonly storedComparisonId?: string;
	readonly tag?: GitTag;
	readonly viewType?: TreeViewTypes;
	readonly workingFilesUnavailable?: boolean;
	readonly workspace?: CloudWorkspace | LocalWorkspace;
	readonly wsRepositoryDescriptor?: CloudWorkspaceRepositoryDescriptor | LocalWorkspaceRepositoryDescriptor;
	readonly worktree?: GitWorktree;

	readonly worktreesByBranch?: Map<string, GitWorktree>;
}

export function getViewNodeId(type: string, context: AmbientContext): string {
	let uniqueness = '';
	if (context.root) {
		uniqueness += '/root';
	}
	if (context.workspace != null) {
		uniqueness += `/ws/${context.workspace.id}`;
	}
	if (context.wsRepositoryDescriptor != null) {
		uniqueness += `/wsrepo/${context.wsRepositoryDescriptor.id}`;
	}
	if (context.repository != null || context.repoPath != null) {
		uniqueness += `/repo/${context.repository?.id ?? context.repoPath}`;
	}
	if (context.worktree != null) {
		uniqueness += `/worktree/${context.worktree.uri.path}`;
	}
	if (context.remote != null) {
		uniqueness += `/remote/${context.remote.id}`;
	}
	if (context.tag != null) {
		uniqueness += `/tag/${context.tag.id}`;
	}
	if (context.branch != null) {
		uniqueness += `/branch/${context.branch.id}`;
	}
	if (context.branchStatus != null) {
		uniqueness += `/branch-status/${context.branchStatus.upstream?.name ?? '-'}`;
	}
	if (context.branchStatusUpstreamType != null) {
		uniqueness += `/branch-status-direction/${context.branchStatusUpstreamType}`;
	}
	if (context.launchpadGroup != null) {
		uniqueness += `/lp/${context.launchpadGroup}`;
		if (context.launchpadItem != null) {
			uniqueness += `/${context.launchpadItem.type}/${getLaunchpadItemKey(context.launchpadItem)}`;
		}
	} else if (context.launchpadItem != null) {
		uniqueness += `/lp/${launchpadCategoryToGroupMap.get(
			getLaunchpadActionCategory(
				context.launchpadItem.suggestedActionCategory,
				context.launchpadItem.underlyingPullRequest,
			),
		)}/${context.launchpadItem.type}/${getLaunchpadItemKey(context.launchpadItem)}`;
	}
	if (context.pullRequest != null) {
		uniqueness += `/pr/${context.pullRequest.id}`;
	}
	if (context.pausedOperation != null) {
		uniqueness += `/paused-operation/${context.pausedOperation}`;
	}
	if (context.reflog != null) {
		uniqueness += `/reflog/${context.reflog.sha}+${context.reflog.selector}+${context.reflog.command}+${
			context.reflog.commandArgs ?? ''
		}+${context.reflog.date.getTime()}`;
	}
	if (context.contributor != null) {
		uniqueness += `/contributor/${
			context.contributor.id ??
			`${context.contributor.username}+${context.contributor.email}+${context.contributor.name}`
		}`;
	}
	if (context.comparisonId != null) {
		uniqueness += `/comparison/${context.comparisonId}`;
	}
	if (context.searchId != null) {
		uniqueness += `/search/${context.searchId}`;
	}
	if (context.commit != null) {
		uniqueness += `/commit/${context.commit.sha}`;
	}
	if (context.file != null) {
		uniqueness += `/file/${context.file.path}+${context.file.status}`;
	}
	if (context.draft != null) {
		uniqueness += `/draft/${context.draft.id}`;
	}

	return `gitlens://${context.viewType ?? 'view'}/${type}${uniqueness}`;
}

export type ClipboardType = 'text' | 'markdown';

@logName(
	(c, name) =>
		`${name}${c.id != null || (c.uri != null && c.uri !== unknownGitUri) ? `(${c.id ?? c.uri.toString()})` : ''}`,
)
@loggable()
export abstract class ViewNode<
	Type extends TreeViewNodeTypes = TreeViewNodeTypes,
	TView extends View = View,
	State extends object = any,
> implements Disposable {
	is<T extends keyof TreeViewNodesByType>(type: T): this is TreeViewNodesByType[T] {
		return this.type === (type as unknown as Type);
	}

	isAny<T extends (keyof TreeViewNodesByType)[]>(...types: T): this is TreeViewNodesByType[T[number]] {
		return types.includes(this.type);
	}

	splatted: boolean | undefined;

	// NOTE: @eamodio uncomment to track node leaks
	// readonly uuid = uuid();

	protected _uniqueId!: string;

	constructor(
		public readonly type: Type,
		// public readonly id: string | undefined,
		uri: GitUri,
		public readonly view: TView,
		protected parent?: ViewNode | undefined,
	) {
		this.updateContext({ viewType: view.type });

		// NOTE: @eamodio uncomment to track node leaks
		// queueMicrotask(() => this.view.registerNode(this));
		this._uri = uri;

		const originalGetChildren = this.getChildren;
		this.getChildren = function (this: ViewNode) {
			this.splatted ??= true;
			return originalGetChildren.call(this);
		};

		const originalGetTreeItem = this.getTreeItem;
		this.getTreeItem = function (this: ViewNode) {
			this.splatted = false;
			return originalGetTreeItem.call(this);
		};
	}

	protected _disposed = false;
	// NOTE: @eamodio uncomment to track node leaks
	// @debug()
	dispose(): void {
		this._disposed = true;
		// NOTE: @eamodio uncomment to track node leaks
		// this.view.unregisterNode(this);
	}

	get id(): string | undefined {
		return this._uniqueId;
	}

	private _context: AmbientContext | undefined;
	protected get context(): AmbientContext {
		return this._context ?? this.parent?.context ?? { viewType: this.view.type };
	}

	protected updateContext(context: AmbientContext, reset: boolean = false): void {
		this._context = this.getNewContext(context, reset);
	}

	protected getNewContext(context: AmbientContext, reset: boolean = false): AmbientContext {
		return { ...(reset ? this.parent?.context : this.context), ...context };
	}

	getUrl?(): string | Promise<string | undefined> | undefined;
	toClipboard?(type?: ClipboardType): string | Promise<string>;

	protected _uri: GitUri;
	get uri(): GitUri {
		return this._uri;
	}

	abstract getChildren(): ViewNode[] | Promise<ViewNode[]>;

	getParent(): ViewNode | undefined {
		// If this node's parent has been splatted (e.g. not shown itself, but its children are), then return its grandparent
		return this.parent?.splatted ? this.parent?.getParent() : this.parent;
	}

	abstract getTreeItem(): TreeItem | Promise<TreeItem>;

	resolveTreeItem?(item: TreeItem, token: CancellationToken): TreeItem | Promise<TreeItem>;

	getCommand(): Command | undefined {
		return undefined;
	}

	refresh?(reset?: boolean): void | { cancel: boolean } | Promise<void | { cancel: boolean }>;

	@sequentialize()
	@trace()
	triggerChange(reset: boolean = false, force: boolean = false, avoidSelf?: ViewNode): Promise<void> {
		if (this._disposed) return Promise.resolve();

		// If this node has been splatted (e.g. not shown itself, but its children are), then delegate the change to its parent
		if (this.splatted && this.parent != null && this.parent !== avoidSelf) {
			return this.parent.triggerChange(reset, force);
		}

		return this.view.refreshNode(this, reset, force);
	}

	getSplattedChild?(): Promise<ViewNode | undefined>;

	deleteState<T extends StateKey<State> = StateKey<State>>(key?: T): void {
		if (this.id == null) {
			debugger;
			throw new Error('Id is required to delete state');
		}

		this.view.nodeState.deleteState(this.id, key as string);
	}

	getState<T extends StateKey<State> = StateKey<State>>(key: T): StateValue<State, T> | undefined {
		if (this.id == null) {
			debugger;
			throw new Error('Id is required to get state');
		}
		return this.view.nodeState.getState(this.id, key as string);
	}

	storeState<T extends StateKey<State> = StateKey<State>>(
		key: T,
		value: StateValue<State, T>,
		sticky?: boolean,
	): void {
		if (this.id == null) {
			debugger;
			throw new Error('Id is required to store state');
		}

		this.view.nodeState.storeState(this.id, key as string, value, sticky);
	}
}

type StateKey<T> = keyof T;
type StateValue<T, P extends StateKey<T>> = P extends keyof T ? T[P] : never;

export interface PageableViewNode extends ViewNode {
	readonly id: string;
	limit?: number;
	readonly hasMore: boolean;
	loadMore(limit?: number | { until?: string | undefined }, context?: Record<string, unknown>): Promise<void>;
}

export function isPageableViewNode(node: ViewNode): node is ViewNode & PageableViewNode {
	return isA<ViewNode & PageableViewNode>(node, 'loadMore');
}

interface AutoRefreshableView {
	autoRefresh: boolean;
	onDidChangeAutoRefresh: Event<void>;
}

export function canAutoRefreshView(view: View): view is View & AutoRefreshableView {
	return isA<View & AutoRefreshableView>(view, 'onDidChangeAutoRefresh');
}

export function canEditNode(node: ViewNode): node is ViewNode & { edit(): void | Promise<void> } {
	return typeof (node as ViewNode & { edit(): void | Promise<void> }).edit === 'function';
}

export function canGetNodeRepoPath(node?: ViewNode): node is ViewNode & { repoPath: string | undefined } {
	return node != null && 'repoPath' in node && typeof node.repoPath === 'string';
}

export function canViewDismissNode(view: View): view is View & { dismissNode(node: ViewNode): void } {
	return typeof (view as View & { dismissNode(node: ViewNode): void }).dismissNode === 'function';
}

export function getNodeRepoPath(node?: ViewNode): string | undefined {
	return canGetNodeRepoPath(node) ? node.repoPath : undefined;
}
