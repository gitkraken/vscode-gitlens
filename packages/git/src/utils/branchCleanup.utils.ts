import { arePathsEqual } from '@gitlens/utils/path.js';
import { ReferenceUpdateError, WorktreeDeleteError } from '../errors.js';
import type { GitBranchMergedStatus } from '../providers/branches.js';
import { splitRemoteBranchName } from './branch.utils.js';

export type BranchCleanupNeverReason = 'current' | 'default' | 'protected' | 'worktreeOpened' | 'worktreeDefault';

export type BranchCleanupReviewReason =
	| 'worktreeAgentActive'
	| 'worktreeHasChanges'
	| 'worktreeChangesUnknown'
	| 'worktreeLocked'
	| 'worktreeDetachedUnreachable'
	| 'upstreamGoneWithOwnCommits'
	| 'possiblySquashMerged'
	| 'stale';

export type BranchCleanupSafeReason = 'merged' | 'rebaseMerged' | 'upstreamGoneNoOwnCommits' | 'worktreePrunable';

export type BranchCleanupReason = BranchCleanupNeverReason | BranchCleanupReviewReason | BranchCleanupSafeReason;

export type BranchCleanupKind = 'safe' | 'review' | 'never';

export type BranchCleanupResult = { kind: BranchCleanupKind; reasons: BranchCleanupReason[] };

export type BranchCleanupFacts = {
	name: string;
	sha: string;
	current: boolean;
	isDefault: boolean;
	protected: boolean;
	upstream: { state: 'none' | 'tracking' | 'gone' };
	merged: { kind: 'merged' | 'rebased' | 'possiblySquashed' | 'none' | 'unknown'; into?: string };
	mergeTargetSha?: string;
	ownCommits: number | undefined;
	lastCommitDate: number | undefined;
	worktree?: {
		path: string;
		opened: boolean;
		isDefault: boolean;
		hasWorkingChanges: boolean | undefined;
		prunable: boolean;
		locked: boolean;
		agentActive: boolean;
	};
};

export type BranchCleanupOptions = { now: number; staleThresholdDays: number };

export type WorktreeCleanupFacts = {
	path: string;
	prunable: boolean;
	locked: boolean;
	opened: boolean;
	isDefault: boolean;
	hasBranch: boolean;
	reachable: boolean | undefined;
};

export type BranchCleanupItem = { name: string; lastCommitDate?: number; kind: 'safe' | 'review' };

export type BranchCleanupSummary = { safe: number; review: number };

export type BranchCleanupScanItem = {
	type: 'branch' | 'worktree';
	name: string;
	sha: string;
	kind: 'safe' | 'review';
	reasons: BranchCleanupReason[];
	mergedInto?: string;
	ownCommits?: number;
	lastCommitDate?: number;
	upstream?: {
		name: string;
		state: 'tracking' | 'gone';
		sha?: string;
		protected?: boolean;
		remote?: string;
		remoteBranch?: string;
		local?: boolean;
	};
	worktree?: { path: string; hasWorkingChanges: boolean | undefined; agentActive: boolean; prunable?: boolean };
};

export type BranchCleanupScan = {
	repoPath: string;
	scannedAt: number;
	items: BranchCleanupScanItem[];
	summary: BranchCleanupSummary;
};

export type BranchCleanupBranchEntry = {
	facts: BranchCleanupFacts;
	upstreamName: string | undefined;
	upstreamSha?: string;
	upstreamProtected?: boolean;
	upstreamRemote?: string;
	upstreamRemoteBranch?: string;
	upstreamLocal?: boolean;
};

export type BranchCleanupWorktreeEntry = WorktreeCleanupFacts & {
	name: string;
	sha: string | undefined;
	hasWorkingChanges: boolean | undefined;
	agentActive: boolean;
};

const msPerDay = 24 * 60 * 60 * 1000;
const fallbackDefaultTargets = ['origin/main', 'origin/master', 'main', 'master'];

export function isProtectedBranchName(name: string, patterns: readonly string[]): boolean {
	for (const pattern of patterns) {
		if (!pattern) continue;

		if (!pattern.includes('*')) {
			if (pattern === name) return true;

			continue;
		}

		const source = pattern
			.split('*')
			.map(part => part.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'))
			.join('.*');
		if (new RegExp(`^${source}$`).test(name)) return true;
	}

	return false;
}

export function isBranchCleanupUpstreamProtected(
	upstreamName: string,
	remoteNames: readonly string[],
	protectedPatterns: readonly string[],
	defaultTarget: string | undefined,
	upstream?: { remoteBranch?: string; local?: boolean },
): boolean {
	if (upstream?.local) return false;

	const name = upstream?.remoteBranch ?? splitRemoteBranchName(upstreamName, remoteNames)?.[1];
	if (name == null) return false;

	if (isProtectedBranchName(name, protectedPatterns)) return true;
	if (defaultTarget == null) return false;

	return name === (splitRemoteBranchName(defaultTarget, remoteNames)?.[1] ?? defaultTarget);
}

export function classifyBranchForCleanup(
	facts: BranchCleanupFacts,
	options: BranchCleanupOptions,
): BranchCleanupResult | undefined {
	const never: BranchCleanupNeverReason[] = [];
	if (facts.current) {
		never.push('current');
	}
	if (facts.isDefault) {
		never.push('default');
	}
	if (facts.protected) {
		never.push('protected');
	}
	if (facts.worktree?.opened) {
		never.push('worktreeOpened');
	}
	if (facts.worktree?.isDefault) {
		never.push('worktreeDefault');
	}
	if (never.length) return { kind: 'never', reasons: never };

	const safe: BranchCleanupSafeReason[] = [];
	switch (facts.merged.kind) {
		case 'merged':
			// KEEP: a branch at its target's tip may be brand new, and only its reflog could tell
			if (facts.sha !== facts.mergeTargetSha || facts.upstream.state === 'gone') {
				safe.push('merged');
			}
			break;
		case 'rebased':
			safe.push('rebaseMerged');
			break;
	}
	const landed = safe.length > 0;

	const gone = facts.upstream.state === 'gone';
	if (gone && facts.ownCommits === 0) {
		safe.push('upstreamGoneNoOwnCommits');
	}

	const candidateReview: BranchCleanupReviewReason[] = [];
	if (!landed) {
		if (facts.merged.kind === 'possiblySquashed') {
			candidateReview.push('possiblySquashMerged');
		}
		if (gone && (facts.ownCommits === undefined || facts.ownCommits > 0)) {
			candidateReview.push('upstreamGoneWithOwnCommits');
		}
		if (
			facts.lastCommitDate != null &&
			options.now - facts.lastCommitDate > options.staleThresholdDays * msPerDay
		) {
			candidateReview.push('stale');
		}
	}

	if (!safe.length && !candidateReview.length) return undefined;

	const review: BranchCleanupReviewReason[] = [];
	const { worktree } = facts;
	if (worktree != null) {
		if (worktree.agentActive) {
			review.push('worktreeAgentActive');
		}
		if (worktree.hasWorkingChanges === undefined) {
			if (!worktree.prunable) {
				review.push('worktreeChangesUnknown');
			}
		} else if (worktree.hasWorkingChanges) {
			review.push('worktreeHasChanges');
		}
		if (worktree.locked) {
			review.push('worktreeLocked');
		}
	}
	review.push(...candidateReview);

	if (review.length) return { kind: 'review', reasons: [...review, ...safe] };
	if (safe.length) return { kind: 'safe', reasons: safe };
	return undefined;
}

export function classifyWorktreeForCleanup(facts: WorktreeCleanupFacts): BranchCleanupResult | undefined {
	if (!facts.prunable || facts.opened || facts.isDefault) return undefined;
	if (!facts.hasBranch && facts.reachable !== true) {
		return {
			kind: 'review',
			reasons: facts.locked
				? ['worktreeLocked', 'worktreeDetachedUnreachable', 'worktreePrunable']
				: ['worktreeDetachedUnreachable', 'worktreePrunable'],
		};
	}
	if (facts.locked) return { kind: 'review', reasons: ['worktreeLocked', 'worktreePrunable'] };

	return { kind: 'safe', reasons: ['worktreePrunable'] };
}

export function summarizeBranchCleanup(results: Iterable<BranchCleanupResult | undefined>): BranchCleanupSummary {
	let safe = 0;
	let review = 0;
	for (const result of results) {
		if (result?.kind === 'safe') {
			safe++;
		} else if (result?.kind === 'review') {
			review++;
		}
	}
	return { safe: safe, review: review };
}

export function compareBranchCleanupItems(a: BranchCleanupItem, b: BranchCleanupItem): number {
	if (a.kind !== b.kind) return a.kind === 'safe' ? -1 : 1;

	if (a.lastCommitDate !== b.lastCommitDate) {
		if (a.lastCommitDate == null) return 1;
		if (b.lastCommitDate == null) return -1;
		return a.lastCommitDate - b.lastCommitDate;
	}

	return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function getBranchCleanupUpstreamState(
	upstream: { readonly missing: boolean } | undefined,
): BranchCleanupFacts['upstream']['state'] {
	if (upstream == null) return 'none';

	return upstream.missing ? 'gone' : 'tracking';
}

export function getBranchCleanupMergedState(
	status: GitBranchMergedStatus | undefined,
	target: string,
): BranchCleanupFacts['merged'] {
	if (status == null) return { kind: 'unknown' };
	if (!status.merged) return { kind: 'none' };

	const into = status.localBranchOnly?.name ?? target;
	switch (status.confidence) {
		case 'highest':
			return { kind: 'merged', into: into };
		case 'high':
			return { kind: 'rebased', into: into };
		case 'medium':
			return { kind: 'possiblySquashed', into: into };
	}
}

export function resolveBranchCleanupDefaultTarget(
	defaultBranch: string | undefined,
	hasBranch: (name: string) => boolean,
	remoteNames: readonly string[],
): string | undefined {
	if (defaultBranch) {
		if (hasBranch(defaultBranch)) return defaultBranch;

		const local = splitRemoteBranchName(defaultBranch, remoteNames)?.[1];
		if (local != null && hasBranch(local)) return local;
	}

	return fallbackDefaultTargets.find(hasBranch);
}

export function selectBranchCleanupTarget(
	branch: { readonly name: string; readonly upstream?: { readonly name: string } },
	candidates: readonly (string | undefined)[],
	hasBranch: (name: string) => boolean,
	remoteNames: readonly string[],
	defaultTarget?: string,
): string | undefined {
	for (const candidate of candidates) {
		if (!candidate || !hasBranch(candidate)) continue;
		if (candidate === branch.name) continue;
		if (candidate === branch.upstream?.name && candidate !== defaultTarget) continue;
		if (splitRemoteBranchName(candidate, remoteNames)?.[1] === branch.name) continue;

		return candidate;
	}

	return undefined;
}

export function getAgentActiveWorktreePaths(
	sessions: Iterable<{ readonly worktreePath?: string; readonly phase: string }>,
): string[] {
	const paths = new Set<string>();
	for (const session of sessions) {
		if (session.phase === 'ended' || !session.worktreePath) continue;

		paths.add(session.worktreePath);
	}

	return [...paths].sort();
}

export function isWorktreeAgentActive(worktreePath: string, agentActivePaths: readonly string[]): boolean {
	return agentActivePaths.some(path => arePathsEqual(path, worktreePath));
}

export function createBranchCleanupFacts(
	branch: {
		readonly name: string;
		readonly sha?: string;
		readonly current: boolean;
		readonly date: Date | undefined;
		readonly upstream?: { readonly missing: boolean };
	},
	context: {
		isDefault: boolean;
		protectedPatterns: readonly string[];
		merged: BranchCleanupFacts['merged'];
		mergeTargetSha: string | undefined;
		ownCommits: number | undefined;
		worktree: BranchCleanupFacts['worktree'];
	},
): BranchCleanupFacts {
	return {
		name: branch.name,
		sha: branch.sha ?? '',
		current: branch.current,
		isDefault: context.isDefault,
		protected: isProtectedBranchName(branch.name, context.protectedPatterns),
		upstream: { state: getBranchCleanupUpstreamState(branch.upstream) },
		merged: context.merged,
		mergeTargetSha: context.mergeTargetSha,
		ownCommits: context.ownCommits,
		lastCommitDate: branch.date?.getTime(),
		worktree: context.worktree,
	};
}

export function createBranchCleanupScan(
	repoPath: string,
	branches: readonly BranchCleanupBranchEntry[],
	worktrees: readonly BranchCleanupWorktreeEntry[],
	options: BranchCleanupOptions,
): BranchCleanupScan {
	const items: BranchCleanupScanItem[] = [];
	const coveredWorktreePaths: string[] = [];

	for (const {
		facts,
		upstreamName,
		upstreamSha,
		upstreamProtected,
		upstreamRemote,
		upstreamRemoteBranch,
		upstreamLocal,
	} of branches) {
		const result = classifyBranchForCleanup(facts, options);
		if (result == null || result.kind === 'never') continue;

		const { worktree } = facts;
		if (worktree != null) {
			coveredWorktreePaths.push(worktree.path);
		}

		const upstreamState = facts.upstream.state;
		items.push({
			type: 'branch',
			name: facts.name,
			sha: facts.sha,
			kind: result.kind,
			reasons: result.reasons,
			mergedInto: facts.merged.into,
			ownCommits: facts.ownCommits,
			lastCommitDate: facts.lastCommitDate,
			upstream:
				upstreamName != null && upstreamState !== 'none'
					? {
							name: upstreamName,
							state: upstreamState,
							sha: upstreamSha,
							...(upstreamProtected ? { protected: true } : undefined),
							...(upstreamRemote != null ? { remote: upstreamRemote } : undefined),
							...(upstreamRemoteBranch != null ? { remoteBranch: upstreamRemoteBranch } : undefined),
							...(upstreamLocal ? { local: true } : undefined),
						}
					: undefined,
			worktree:
				worktree != null
					? {
							path: worktree.path,
							hasWorkingChanges: worktree.hasWorkingChanges,
							agentActive: worktree.agentActive,
							prunable: worktree.prunable,
						}
					: undefined,
		});
	}

	for (const worktree of worktrees) {
		if (coveredWorktreePaths.some(path => arePathsEqual(path, worktree.path))) continue;

		const result = classifyWorktreeForCleanup(worktree);
		if (result == null || result.kind === 'never') continue;

		items.push({
			type: 'worktree',
			name: worktree.name,
			sha: worktree.sha ?? '',
			kind: result.kind,
			reasons: result.reasons,
			worktree: {
				path: worktree.path,
				hasWorkingChanges: worktree.hasWorkingChanges,
				agentActive: worktree.agentActive,
				prunable: worktree.prunable,
			},
		});
	}

	items.sort(compareBranchCleanupItems);

	return { repoPath: repoPath, scannedAt: options.now, items: items, summary: summarizeBranchCleanup(items) };
}

export function getBranchCleanupItemSignature(item: BranchCleanupScanItem): string {
	return JSON.stringify([
		item.sha,
		item.kind,
		[...item.reasons].sort(),
		item.ownCommits ?? null,
		item.worktree != null
			? [item.worktree.hasWorkingChanges ?? null, item.worktree.agentActive, item.worktree.prunable ?? false]
			: null,
		item.upstream != null ? [item.upstream.state, item.upstream.sha ?? null] : null,
	]);
}

export type BranchCleanupDeleteRequestItem = {
	type: 'branch' | 'worktree';
	name: string;
	sha: string;
	worktreePath?: string;
};

export type BranchCleanupDeleteRequest = {
	scannedAt: number;
	items: (BranchCleanupDeleteRequestItem & { signature: string })[];
	deleteRemotes: boolean;
};

export type BranchCleanupDeleteSkipReason =
	| 'notScanned'
	| 'cancelled'
	| 'changed'
	| 'current'
	| 'default'
	| 'protected'
	| 'checkedOut'
	| 'worktreeChanged'
	| 'worktreeOpened'
	| 'worktreeDefault'
	| 'worktreeLocked'
	| 'worktreeFolderPresent'
	| 'agentAttached';

export type BranchCleanupDeleteReason = BranchCleanupDeleteSkipReason | 'error';

export type BranchCleanupRemoteDeleteReason =
	| 'cancelled'
	| 'remoteChanged'
	| 'remoteAhead'
	| 'remoteUnverified'
	| 'remoteProtected'
	| 'error';

export type BranchCleanupDeleteItem = BranchCleanupDeleteRequestItem & {
	status: 'pending' | 'running' | 'deleted' | 'failed' | 'skipped';
	reason?: BranchCleanupDeleteReason;
	message?: string;
	worktreeRemoved?: boolean;
	remote?: {
		name: string;
		status: 'deleted' | 'failed' | 'skipped';
		reason?: BranchCleanupRemoteDeleteReason;
		message?: string;
	};
};

export type BranchCleanupDeleteTotals = {
	total: number;
	pending: number;
	deleted: number;
	failed: number;
	skipped: number;
	remotesDeleted: number;
	remotesFailed: number;
	remotesSkipped: number;
};

export type BranchCleanupDeleteResult = {
	repoPath: string;
	scannedAt: number;
	startedAt: number;
	completedAt: number | undefined;
	cancelled: boolean;
	items: BranchCleanupDeleteItem[];
	totals: BranchCleanupDeleteTotals;
};

export type BranchCleanupDeleteFacts = {
	sha: string | undefined;
	current: boolean;
	isDefault: boolean;
	protected: boolean;
	checkedOutPaths: readonly string[];
	worktree:
		| {
				branch: string | undefined;
				opened: boolean;
				isDefault: boolean;
				locked: boolean;
				prunable: boolean;
				reachable: boolean | undefined;
				hasWorkingChanges: boolean | undefined;
				agentActive: boolean;
		  }
		| undefined;
};

export type BranchCleanupDeleteDecision =
	| { action: 'delete'; removeWorktree: boolean; forceWorktree: boolean }
	| { action: 'skip'; reason: BranchCleanupDeleteSkipReason };

export type BranchCleanupDeleteEntry = { item: BranchCleanupDeleteItem; scanned: BranchCleanupScanItem | undefined };

export type BranchCleanupDeleteFailure = { status: 'skipped' | 'failed'; reason: BranchCleanupDeleteReason };

function isSameBranchCleanupItem(scanned: BranchCleanupScanItem, requested: BranchCleanupDeleteRequestItem): boolean {
	if (scanned.type !== requested.type || scanned.name !== requested.name || scanned.sha !== requested.sha) {
		return false;
	}

	const scannedPath = scanned.worktree?.path;
	const requestedPath = requested.worktreePath;
	if (scannedPath == null || requestedPath == null) return scannedPath == null && requestedPath == null;

	return arePathsEqual(scannedPath, requestedPath);
}

export function resolveBranchCleanupDeleteRequest(
	scan: BranchCleanupScan | undefined,
	request: BranchCleanupDeleteRequest,
): BranchCleanupDeleteEntry[] {
	const scannedItems = scan != null && scan.scannedAt === request.scannedAt ? scan.items : [];
	const entries: BranchCleanupDeleteEntry[] = [];
	const seen = new Set<BranchCleanupScanItem>();

	for (const requested of request.items) {
		const identity: BranchCleanupDeleteRequestItem = {
			type: requested.type,
			name: requested.name,
			sha: requested.sha,
			worktreePath: requested.worktreePath,
		};

		const scanned = scannedItems.find(i => isSameBranchCleanupItem(i, requested));
		if (scanned == null) {
			entries.push({ item: { ...identity, status: 'skipped', reason: 'notScanned' }, scanned: undefined });
			continue;
		}
		if (seen.has(scanned)) continue;

		seen.add(scanned);
		if (getBranchCleanupItemSignature(scanned) !== requested.signature) {
			entries.push({ item: { ...identity, status: 'skipped', reason: 'changed' }, scanned: undefined });
			continue;
		}

		entries.push({ item: { ...identity, status: 'pending' }, scanned: scanned });
	}

	return entries;
}

function decideWorktreeCleanupDelete(
	scanned: BranchCleanupScanItem,
	facts: BranchCleanupDeleteFacts,
): BranchCleanupDeleteDecision {
	const { worktree } = facts;
	if (worktree == null || !worktree.prunable) return { action: 'skip', reason: 'changed' };
	if (worktree.opened) return { action: 'skip', reason: 'worktreeOpened' };
	if (worktree.isDefault) return { action: 'skip', reason: 'worktreeDefault' };
	if (worktree.locked) return { action: 'skip', reason: 'worktreeLocked' };
	if (worktree.branch == null) {
		if ((facts.sha ?? '') !== scanned.sha) return { action: 'skip', reason: 'changed' };
		if (worktree.reachable !== true && !scanned.reasons.includes('worktreeDetachedUnreachable')) {
			return { action: 'skip', reason: 'changed' };
		}
	}

	return { action: 'delete', removeWorktree: true, forceWorktree: false };
}

export function decideBranchCleanupDelete(
	scanned: BranchCleanupScanItem,
	facts: BranchCleanupDeleteFacts,
): BranchCleanupDeleteDecision {
	if (scanned.type === 'worktree') return decideWorktreeCleanupDelete(scanned, facts);

	if (facts.sha == null || facts.sha !== scanned.sha) return { action: 'skip', reason: 'changed' };
	if (facts.current) return { action: 'skip', reason: 'current' };
	if (facts.isDefault) return { action: 'skip', reason: 'default' };
	if (facts.protected) return { action: 'skip', reason: 'protected' };

	const scannedWorktree = scanned.worktree;
	const scannedPath = scannedWorktree?.path;
	if (facts.checkedOutPaths.some(path => scannedPath == null || !arePathsEqual(path, scannedPath))) {
		return { action: 'skip', reason: 'checkedOut' };
	}

	const { worktree } = facts;
	if (scannedWorktree == null || worktree == null) {
		return { action: 'delete', removeWorktree: false, forceWorktree: false };
	}

	if (worktree.branch !== scanned.name) return { action: 'skip', reason: 'worktreeChanged' };
	if (worktree.opened) return { action: 'skip', reason: 'worktreeOpened' };
	if (worktree.isDefault) return { action: 'skip', reason: 'worktreeDefault' };
	if (worktree.locked) return { action: 'skip', reason: 'worktreeLocked' };
	if (scannedWorktree.prunable && !worktree.prunable) return { action: 'skip', reason: 'changed' };
	if (worktree.agentActive && !scannedWorktree.agentActive) return { action: 'skip', reason: 'agentAttached' };

	const changesConfirmed = scannedWorktree.hasWorkingChanges !== false;
	if (!changesConfirmed && worktree.hasWorkingChanges === true) return { action: 'skip', reason: 'worktreeChanged' };

	return {
		action: 'delete',
		removeWorktree: true,
		forceWorktree: changesConfirmed && !worktree.prunable && worktree.hasWorkingChanges !== false,
	};
}

export function getBranchCleanupWorktreeDeleteFailure(ex: unknown): BranchCleanupDeleteFailure {
	if (WorktreeDeleteError.is(ex, 'uncommittedChanges') || WorktreeDeleteError.is(ex, 'directoryNotEmpty')) {
		return { status: 'skipped', reason: 'worktreeChanged' };
	}
	if (WorktreeDeleteError.is(ex, 'locked')) return { status: 'skipped', reason: 'worktreeLocked' };
	if (WorktreeDeleteError.is(ex, 'defaultWorkingTree')) return { status: 'skipped', reason: 'worktreeDefault' };
	if (WorktreeDeleteError.is(ex, 'notAWorktree')) return { status: 'skipped', reason: 'worktreeFolderPresent' };

	return { status: 'failed', reason: 'error' };
}

export function getBranchCleanupBranchDeleteFailure(ex: unknown): BranchCleanupDeleteFailure {
	if (ReferenceUpdateError.is(ex, 'conflict') || ReferenceUpdateError.is(ex, 'notFound')) {
		return { status: 'skipped', reason: 'changed' };
	}
	if (ReferenceUpdateError.is(ex, 'checkedOut')) return { status: 'skipped', reason: 'checkedOut' };

	return { status: 'failed', reason: 'error' };
}

export function summarizeBranchCleanupDelete(items: readonly BranchCleanupDeleteItem[]): BranchCleanupDeleteTotals {
	const totals: BranchCleanupDeleteTotals = {
		total: items.length,
		pending: 0,
		deleted: 0,
		failed: 0,
		skipped: 0,
		remotesDeleted: 0,
		remotesFailed: 0,
		remotesSkipped: 0,
	};

	for (const item of items) {
		switch (item.status) {
			case 'deleted':
				totals.deleted++;
				break;
			case 'failed':
				totals.failed++;
				break;
			case 'skipped':
				totals.skipped++;
				break;
			default:
				totals.pending++;
				break;
		}

		switch (item.remote?.status) {
			case 'deleted':
				totals.remotesDeleted++;
				break;
			case 'failed':
				totals.remotesFailed++;
				break;
			case 'skipped':
				totals.remotesSkipped++;
				break;
		}
	}

	return totals;
}
