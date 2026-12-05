import type { GraphStyle } from '@gitkraken/commit-graph/geometry.js';
import type { ChangesColumnMode } from '@gitkraken/commit-graph/stats.js';
import type { ColumnId, ColumnMode, GraphColumnMode } from '@gitkraken/commit-graph/zones.js';
import type { CommitGraphHostingServiceType, CommitGraphRowStats } from './rows.js';

export type GraphColumnName = ColumnId;
export type GraphAvatars = Record<string, string>;
export type GraphSelectedRows = Record<string, true>;
export type GraphDownstreams = Record<string, string[]>;
export type GraphSearchMode = 'normal' | 'filter';
export type GraphRevealMode = 'always' | 'if-changed';
export type GraphRowStats = CommitGraphRowStats;

export interface GraphRevealOptions {
	readonly mode?: GraphRevealMode;
	readonly flash?: boolean;
	readonly select?: boolean;
	readonly focus?: boolean;
}

export interface GraphScrollState {
	readonly sha: string;
	readonly offset: number;
	readonly scrollTop: number;
}

export type GraphScrollMarkerTypes =
	| 'selection'
	| 'head'
	| 'highlights'
	| 'localBranches'
	| 'mergeTarget'
	| 'pinned'
	| 'pullRequests'
	| 'remoteBranches'
	| 'stashes'
	| 'tags'
	| 'upstream'
	| 'wip';

export interface GraphColumnSetting<TMode extends ColumnMode = ColumnMode> {
	width: number;
	isFilterable?: boolean;
	isHidden: boolean;
	mode?: TMode;
	order?: number;
	grouped?: boolean | string;
}

export type GraphColumnsSettings = {
	ref: GraphColumnSetting<never>;
	graph: GraphColumnSetting<GraphColumnMode>;
	message: GraphColumnSetting<never>;
	author: GraphColumnSetting<never>;
	changes: GraphColumnSetting<ChangesColumnMode>;
	datetime: GraphColumnSetting<never>;
	sha: GraphColumnSetting<never>;
};

export interface GraphColumnConfig {
	isHidden?: boolean;
	mode?: ColumnMode;
	width?: number;
	order?: number;
	grouped?: boolean | string;
}

export type GraphColumnsConfig = Record<string, GraphColumnConfig>;

export interface GraphComponentConfig {
	avatars?: boolean;
	dateFormat: string;
	dateStyle: 'absolute' | 'relative';
	dimMergeCommits?: boolean;
	idLength?: number;
	lanesFoldingEnabled?: boolean;
	lanesFoldingDefault?: 'none' | 'all' | 'auto';
	lanesDensity?: 'expanded' | 'compact';
	lanesGroupedMin?: number;
	lanesGroupedMax?: number;
	maxInlineRefs?: number | 'auto';
	maxStackedRefs?: number | 'auto';
	multiSelectionMode?: boolean | 'topological';
	/** Whether the header offers the group/ungroup toggles; `false` shows a grouped column's icon without one. */
	placementControls?: boolean;
	/** Which refs `gl-graph-missingrefsmetadata` asks about: `'rendered'` (default) the refs on screen, `'loaded'` also
	 *  every loaded row's refs for `pullRequest`, at one host lookup per ref. */
	refsMetadataRange?: 'rendered' | 'loaded';
	refsLayout?: 'inline' | 'stacked';
	scrollMarkerTypes?: GraphScrollMarkerTypes[];
	scrollRowPadding?: number;
	/** Whether a commit row shows its message body after the summary; visual only. Default true. */
	showCommitMessageBody?: boolean;
	showGhostRefsOnRowHover?: boolean;
	showRemoteNamesOnRefs?: boolean;
	stickyTimeline?: boolean;
	style?: GraphStyle;
	timelineSeparators?: boolean;
	/** What a working-changes row shows as its title: `'label'` (default) "Working Changes" plus the branch pill,
	 *  `'branch'` the worktree's identity with no branch pill. Visual only. */
	wipRowTitle?: 'label' | 'branch';
}

export type GraphRefType = 'head' | 'remote' | 'tag' | 'worktree';

export interface GraphRefOptData {
	id: string;
	name: string;
	type: GraphRefType;
	owner?: string;
	providerIcon?: string;
	except?: string[];
}

export interface GraphExcludeTypes {
	heads?: boolean;
	remotes?: boolean;
	stashes?: boolean;
	tags?: boolean;
}

export type GraphExcludeRefs = Record<string, GraphRefOptData>;
export type GraphIncludeOnlyRefs = Record<string, GraphRefOptData>;

/** An `includeOnlyRefs` key that narrows the graph to no refs; its value is ignored. An empty map narrows nothing. */
export const includeNoRefsKey = 'gk.empty-set-marker' as const;

export type { ExcludedRemote } from '../extensions/refs/pills.js';
export { getExcludedRemotes } from '../extensions/refs/pills.js';
export { applyGraphSelectionChange } from '../rows/selection.js';
export { hasDirtyCounts } from '../rows/wip.js';
export type GraphPinnedRef = GraphRefOptData & { sha?: string };

/** Opaque product/provider identifier; the renderer only uses it to select known optional glyphs. */
export type GraphIssueTrackerType = string;

export interface PullRequestMetadata {
	context?: string | object;
	hostingServiceType: CommitGraphHostingServiceType;
	id: number;
	title: string;
	author?: string;
	date?: number;
	state?: string;
	isDraft?: boolean;
	url?: string;
	stack?: { number: number; position: number; size: number };
}

export interface UpstreamMetadata {
	context?: string | object;
	name: string;
	owner: string;
	ahead: number;
	behind: number;
	sha?: string;
	missing?: boolean;
}

export interface IssueMetadata {
	context?: string | object;
	displayId: string;
	id: string;
	issueTrackerType: GraphIssueTrackerType;
	title: string;
}

export type GraphSvgAttrValue = string | number;
/** Allow-listed SVG attributes; anything else is ignored at render time. */
export interface GraphSvgAttrs {
	readonly d?: string;
	readonly cx?: GraphSvgAttrValue;
	readonly cy?: GraphSvgAttrValue;
	readonly r?: GraphSvgAttrValue;
	readonly rx?: GraphSvgAttrValue;
	readonly ry?: GraphSvgAttrValue;
	readonly x?: GraphSvgAttrValue;
	readonly y?: GraphSvgAttrValue;
	readonly x1?: GraphSvgAttrValue;
	readonly y1?: GraphSvgAttrValue;
	readonly x2?: GraphSvgAttrValue;
	readonly y2?: GraphSvgAttrValue;
	readonly width?: GraphSvgAttrValue;
	readonly height?: GraphSvgAttrValue;
	readonly points?: string;
	readonly fill?: string;
	readonly stroke?: string;
	readonly 'stroke-width'?: GraphSvgAttrValue;
	readonly 'stroke-linecap'?: string;
	readonly 'stroke-linejoin'?: string;
	readonly 'fill-rule'?: string;
	readonly 'clip-rule'?: string;
	readonly opacity?: GraphSvgAttrValue;
	readonly transform?: string;
}

export interface GraphSvgNode {
	readonly tag: 'path' | 'circle' | 'ellipse' | 'rect' | 'line' | 'polyline' | 'polygon';
	readonly attrs: GraphSvgAttrs;
}

/** Plain data, so it survives serialization; set `fill`/`stroke` to `currentColor` on `attrs` to follow the theme. */
export interface GraphSvgIcon {
	readonly viewBox: string;
	readonly attrs?: GraphSvgAttrs;
	readonly nodes: readonly GraphSvgNode[];
}

/** A codicon name, or SVG node data. */
export type GraphHostIcon = string | GraphSvgIcon;

export interface AssociatedItemMetadata {
	context?: string | object;
	id: string;
	title: string;
	/** Accessible name; falls back to `title`. */
	label?: string;
	/** The verb a click on the chip performs; shown as the card's first line, above `title`. */
	action?: string;
	icon?: GraphHostIcon;
}

export interface GraphRefMetadata {
	pullRequest?: PullRequestMetadata[] | null;
	upstream?: UpstreamMetadata | null;
	issue?: IssueMetadata[] | null;
	associated?: AssociatedItemMetadata[] | null;
}

export type GraphRefMetadataType = keyof GraphRefMetadata;
export type GraphRefsMetadata = Record<string, GraphRefMetadata | null>;
export type GraphRefMetadataItem =
	| { refId: string; type: 'pullRequest'; data: PullRequestMetadata }
	| { refId: string; type: 'upstream'; data: UpstreamMetadata }
	| { refId: string; type: 'issue'; data: IssueMetadata }
	| { refId: string; type: 'associated'; data: AssociatedItemMetadata };
export type GraphMissingRefsMetadata = Record<string, GraphRefMetadataType[]>;

export interface GraphSearchResultData {
	readonly date: number;
	readonly i: number;
	readonly files?: ReadonlyArray<Readonly<{ readonly path: string }>>;
}

export interface GraphSearchResults {
	ids?: Record<string, GraphSearchResultData>;
	count: number;
	hasMore: boolean;
}

export interface GraphSearchResultsError {
	error: string;
	reason?: 'invalidPattern' | 'invalidRef' | 'aiUnavailable';
	detail?: string;
}

export interface GraphScope {
	branchName: string;
	branchRef: string;
	origin?: { kind: 'pullRequest'; number: string } | { kind: 'stack'; number: number; size: number };
	upstreamRef?: string;
	focalBranchTipSha?: string;
	mergeTargetTipSha?: string;
	mergeBase?: { sha: string; date: number };
	additionalBranchRefs?: string[];
}

export interface CommitGraphPausedOperationStatus {
	type: 'cherry-pick' | 'merge' | 'rebase' | 'revert';
	steps?: { current: { number: number; commit?: unknown }; total: number };
	isPaused?: boolean;
	isInteractive?: boolean;
}

export interface WorkDirStats {
	added: number;
	deleted: number;
	modified: number;
	renamed?: number;
}

export interface GraphWipState {
	workDirStats?: WorkDirStats;
	workDirStatsStale?: boolean;
	hasChanges?: boolean;
	ahead?: number;
	hasUnpushed?: boolean;
	hasConflicts?: boolean;
	conflictsCount?: number;
	pausedOpStatus?: CommitGraphPausedOperationStatus;
}

export type GraphWipStateById = Record<string, GraphWipState>;
