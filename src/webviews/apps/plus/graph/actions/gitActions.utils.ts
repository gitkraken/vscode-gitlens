import * as l10n from '@vscode/l10n';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { GitPausedOperationStatus } from '@gitlens/git/models/pausedOperationStatus.js';
import { getPausedOperationVariant } from '@gitlens/utils/pausedOperation.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type {
	BranchState,
	GraphAutoFetchMode,
	GraphCurrentBranchMergeTarget,
	GraphWipState,
} from '../../../../plus/graph/protocol.js';
import { isCurrentBranchMergeTargetFor } from '../../../../plus/graph/protocol.js';
import { getPausedOperationBarIconTooltip } from '../../shared/components/merge-rebase-status.utils.js';
import type { QueueablePullRequest } from '../../shared/mergeQueue.utils.js';
import { isPullRequestQueued } from '../../shared/mergeQueue.utils.js';

// TODO: the 24h stale-fetch threshold is a placeholder until it is tuned
export const fetchStaleThreshold = 24 * 60 * 60 * 1000;

export interface GitActionsInput {
	readonly branchState: (Omit<BranchState, 'pr'> & { readonly pr?: QueueablePullRequest }) | undefined;
	readonly branch:
		| { readonly repoPath: string; readonly name: string; readonly sha?: string; readonly detached: boolean }
		| undefined;
	readonly mergeTarget: GraphCurrentBranchMergeTarget | undefined;
	readonly wipState: GraphWipState | undefined;
	readonly lastFetched: number | undefined;
}

export type GitActionsPrimary =
	| { readonly action: 'pull'; readonly tint: 'behind' | 'diverged'; readonly behind: number; readonly ahead: number }
	| { readonly action: 'push'; readonly tint: 'ahead'; readonly ahead: number }
	| { readonly action: 'publish-branch' | 'publish-repository'; readonly tint: 'filled' }
	| {
			readonly action: 'resolve';
			readonly tint: 'conflict';
			readonly conflictsCount: number | undefined;
			readonly pausedOp: GitPausedOperationStatus | undefined;
	  }
	| {
			readonly action: 'continue';
			readonly tint: 'ready' | 'operation';
			readonly variant: 'ready' | 'pending';
			readonly pausedOp: GitPausedOperationStatus;
	  }
	| { readonly action: 'fetch'; readonly tint: 'quiet' | 'filled' };

export interface GitActions {
	readonly primary: GitActionsPrimary | undefined;
	readonly forcePush: boolean;
	readonly fetch: boolean;
	readonly stash: boolean;
}

export function getGitActions(input: GitActionsInput, now: number = Date.now()): GitActions {
	const { branchState, wipState } = input;

	const fetch = branchState?.hasRemotes !== false;
	const conflicted = wipState?.hasConflicts === true;
	const pausedOp = wipState?.pausedOpStatus;
	const stash = hasWorkingChanges(wipState) && !conflicted && pausedOp == null;

	const result = (primary: GitActionsPrimary | undefined, forcePush: boolean = false): GitActions => ({
		primary: primary,
		forcePush: forcePush,
		fetch: fetch,
		stash: stash,
	});

	if (pausedOp != null) {
		const variant = getPausedOperationVariant(pausedOp, conflicted);
		if (variant === 'conflicts') {
			return result({
				action: 'resolve',
				tint: 'conflict',
				conflictsCount: wipState?.conflictsCount,
				pausedOp: pausedOp,
			});
		}

		return result({
			action: 'continue',
			tint: variant === 'ready' ? 'ready' : 'operation',
			variant: variant,
			pausedOp: pausedOp,
		});
	}

	if (conflicted) {
		return result({
			action: 'resolve',
			tint: 'conflict',
			conflictsCount: wipState?.conflictsCount,
			pausedOp: undefined,
		});
	}

	const fetchPrimary: GitActionsPrimary | undefined = fetch
		? { action: 'fetch', tint: isFetchStale(input.lastFetched, now) ? 'filled' : 'quiet' }
		: undefined;

	if (branchState == null || input.branch?.detached === true) return result(fetchPrimary);

	const ahead = branchState.ahead ?? 0;
	const behind = branchState.behind ?? 0;

	const withhold = isBranchLanded(input) || isBranchLandedCheckPending(input);
	const canPush = ahead > 0 && !isPullRequestQueued(branchState.pr) && !withhold;
	const canPull = behind > 0 && !(ahead > 0 && withhold);

	if (canPull) {
		return result(
			{ action: 'pull', tint: ahead > 0 ? 'diverged' : 'behind', behind: behind, ahead: ahead },
			canPush,
		);
	}
	if (canPush) return result({ action: 'push', tint: 'ahead', ahead: ahead });

	if (branchState.upstream == null && !isBranchLandedOrPending(input)) {
		return result({ action: fetch ? 'publish-branch' : 'publish-repository', tint: 'filled' });
	}

	return result(fetchPrimary);
}

export function isFetchStale(lastFetched: number | undefined, now: number): boolean {
	return lastFetched != null && lastFetched > 0 && now - lastFetched > fetchStaleThreshold;
}

function hasWorkingChanges(wipState: GraphWipState | undefined): boolean {
	const stats = wipState?.workDirStats;
	if (stats == null) return false;

	return stats.added + stats.deleted + stats.modified + (stats.renamed ?? 0) > 0;
}

function getVerdictFor(input: GitActionsInput): GraphCurrentBranchMergeTarget | undefined {
	const verdict = input.mergeTarget;
	const branch = input.branchState?.branch ?? input.branch;
	if (verdict == null || branch == null || !isCurrentBranchMergeTargetFor(verdict, branch)) return undefined;

	return verdict;
}

function isBranchLandedOrPending(input: GitActionsInput): boolean {
	const verdict = getVerdictFor(input);
	if (verdict == null) return false;

	return verdict.pending === true || verdict.liveUpstream === true || verdict.status?.landed != null;
}

function isBranchLanded(input: GitActionsInput): boolean {
	return getVerdictFor(input)?.status?.landed != null;
}

function isBranchLandedCheckPending(input: GitActionsInput): boolean {
	const branch = input.branchState?.branch;
	if (branch == null) return false;

	const verdict = input.mergeTarget;
	if (verdict == null || verdict.repoPath !== branch.repoPath || verdict.branch !== branch.name) return true;

	return verdict.pending === true;
}

export function getResolveConflictsLabel(conflictsCount: number | undefined): string {
	if (conflictsCount == null) return l10n.t('Resolve Conflicts');

	return formatPlural(l10n.t('{count, plural, one{Resolve {count} Conflict} other{Resolve {count} Conflicts}}'), {
		count: conflictsCount,
	});
}

export function fillMessage(message: string, values: Readonly<Record<string, unknown>>): unknown[] {
	return localizedContent(
		message,
		Object.fromEntries(Object.entries(values).filter(([key]) => message.includes(`{${key}}`))),
	);
}

export function getGitActionsStatusMessage(input: GitActionsInput): string | undefined {
	const { branchState, wipState } = input;

	const pausedOp = wipState?.pausedOpStatus;
	if (pausedOp != null) {
		const variant = getPausedOperationVariant(pausedOp, wipState?.hasConflicts === true);
		return getPausedOperationBarIconTooltip(pausedOp, variant, wipState?.conflictsCount);
	}

	if (wipState?.hasConflicts === true) {
		const count = wipState.conflictsCount;
		if (count == null) return l10n.t('Conflicting files must be resolved');

		return formatPlural(
			l10n.t(
				'{count, plural, one{{count} conflicting file must be resolved} other{{count} conflicting files must be resolved}}',
			),
			{ count: count },
		);
	}

	if (input.branch?.detached === true) {
		return l10n.t('{branch} is in a detached state, i.e. checked out to a commit or tag');
	}

	if (branchState == null) return undefined;

	if (branchState.upstream != null) {
		const behind = branchState.behind ?? 0;
		const ahead = branchState.ahead ?? 0;
		if (behind > 0 || ahead > 0) {
			return getTrackingMessage(behind, ahead, branchState.upstream, branchState.provider?.name);
		}

		return l10n.t('{branch} is up to date with {upstream}');
	}

	const verdict = getVerdictFor(input);
	const landed = verdict?.status?.landed;
	if (verdict?.status != null && landed != null) {
		const target = verdict.status.name;
		if (landed.via === 'pr' && landed.pullRequest != null) {
			return l10n.t('Branch Merged into {target} via Pull Request #{id}', {
				target: target,
				id: landed.pullRequest.id,
			});
		}

		return landed.confidence !== 'highest'
			? l10n.t('Branch Likely Merged into {target}', { target: target })
			: l10n.t('Branch Merged into {target}', { target: target });
	}

	if (verdict != null && (verdict.pending === true || verdict.liveUpstream === true)) {
		return l10n.t('{branch} is missing its upstream');
	}

	return l10n.t("{branch} is a local branch which hasn't been published");
}

export function getTrackingMessage(
	behind: number,
	ahead: number,
	upstream: string | undefined,
	provider: string | undefined,
): string {
	if (behind > 0 && ahead > 0) {
		return upstream
			? provider
				? formatPlural(
						l10n.t(
							'{behind, plural, one{{ahead, plural, one{{branch} is {behind} commit behind and {ahead} commit ahead of {upstream} on {provider}} other{{branch} is {behind} commit behind and {ahead} commits ahead of {upstream} on {provider}}}} other{{ahead, plural, one{{branch} is {behind} commits behind and {ahead} commit ahead of {upstream} on {provider}} other{{branch} is {behind} commits behind and {ahead} commits ahead of {upstream} on {provider}}}}}',
						),
						{ behind: behind, ahead: ahead },
					)
				: formatPlural(
						l10n.t(
							'{behind, plural, one{{ahead, plural, one{{branch} is {behind} commit behind and {ahead} commit ahead of {upstream}} other{{branch} is {behind} commit behind and {ahead} commits ahead of {upstream}}}} other{{ahead, plural, one{{branch} is {behind} commits behind and {ahead} commit ahead of {upstream}} other{{branch} is {behind} commits behind and {ahead} commits ahead of {upstream}}}}}',
						),
						{ behind: behind, ahead: ahead },
					)
			: provider
				? formatPlural(
						l10n.t(
							'{behind, plural, one{{ahead, plural, one{{branch} is {behind} commit behind and {ahead} commit ahead of remote on {provider}} other{{branch} is {behind} commit behind and {ahead} commits ahead of remote on {provider}}}} other{{ahead, plural, one{{branch} is {behind} commits behind and {ahead} commit ahead of remote on {provider}} other{{branch} is {behind} commits behind and {ahead} commits ahead of remote on {provider}}}}}',
						),
						{ behind: behind, ahead: ahead },
					)
				: formatPlural(
						l10n.t(
							'{behind, plural, one{{ahead, plural, one{{branch} is {behind} commit behind and {ahead} commit ahead of remote} other{{branch} is {behind} commit behind and {ahead} commits ahead of remote}}} other{{ahead, plural, one{{branch} is {behind} commits behind and {ahead} commit ahead of remote} other{{branch} is {behind} commits behind and {ahead} commits ahead of remote}}}}',
						),
						{ behind: behind, ahead: ahead },
					);
	}

	if (behind > 0) {
		return upstream
			? provider
				? formatPlural(
						l10n.t(
							'{behind, plural, one{{branch} is {behind} commit behind {upstream} on {provider}} other{{branch} is {behind} commits behind {upstream} on {provider}}}',
						),
						{ behind: behind },
					)
				: formatPlural(
						l10n.t(
							'{behind, plural, one{{branch} is {behind} commit behind {upstream}} other{{branch} is {behind} commits behind {upstream}}}',
						),
						{ behind: behind },
					)
			: provider
				? formatPlural(
						l10n.t(
							'{behind, plural, one{{branch} is {behind} commit behind remote on {provider}} other{{branch} is {behind} commits behind remote on {provider}}}',
						),
						{ behind: behind },
					)
				: formatPlural(
						l10n.t(
							'{behind, plural, one{{branch} is {behind} commit behind remote} other{{branch} is {behind} commits behind remote}}',
						),
						{ behind: behind },
					);
	}

	return upstream
		? provider
			? formatPlural(
					l10n.t(
						'{ahead, plural, one{{branch} is {ahead} commit ahead of {upstream} on {provider}} other{{branch} is {ahead} commits ahead of {upstream} on {provider}}}',
					),
					{ ahead: ahead },
				)
			: formatPlural(
					l10n.t(
						'{ahead, plural, one{{branch} is {ahead} commit ahead of {upstream}} other{{branch} is {ahead} commits ahead of {upstream}}}',
					),
					{ ahead: ahead },
				)
		: provider
			? formatPlural(
					l10n.t(
						'{ahead, plural, one{{branch} is {ahead} commit ahead of remote on {provider}} other{{branch} is {ahead} commits ahead of remote on {provider}}}',
					),
					{ ahead: ahead },
				)
			: formatPlural(
					l10n.t(
						'{ahead, plural, one{{branch} is {ahead} commit ahead of remote} other{{branch} is {ahead} commits ahead of remote}}',
					),
					{ ahead: ahead },
				);
}

export function getTransferMessage(
	action: 'pull' | 'push' | 'forcePush',
	count: number,
	upstream: string | undefined,
	provider: string | undefined,
): string {
	switch (action) {
		case 'pull':
			return upstream
				? provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Pull {count} commit from {upstream} on {provider}} other{Pull {count} commits from {upstream} on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Pull {count} commit from {upstream}} other{Pull {count} commits from {upstream}}}',
							),
							{ count: count },
						)
				: provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Pull {count} commit from remote on {provider}} other{Pull {count} commits from remote on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Pull {count} commit from remote} other{Pull {count} commits from remote}}',
							),
							{ count: count },
						);
		case 'push':
			return upstream
				? provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Push {count} commit to {upstream} on {provider}} other{Push {count} commits to {upstream} on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Push {count} commit to {upstream}} other{Push {count} commits to {upstream}}}',
							),
							{ count: count },
						)
				: provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Push {count} commit to remote on {provider}} other{Push {count} commits to remote on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Push {count} commit to remote} other{Push {count} commits to remote}}',
							),
							{ count: count },
						);
		case 'forcePush':
			return upstream
				? provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Force Push {count} commit to {upstream} on {provider}} other{Force Push {count} commits to {upstream} on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Force Push {count} commit to {upstream}} other{Force Push {count} commits to {upstream}}}',
							),
							{ count: count },
						)
				: provider
					? formatPlural(
							l10n.t(
								'{count, plural, one{Force Push {count} commit to remote on {provider}} other{Force Push {count} commits to remote on {provider}}}',
							),
							{ count: count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Force Push {count} commit to remote} other{Force Push {count} commits to remote}}',
							),
							{ count: count },
						);
	}
}

export function getFetchMessage(upstream: string | undefined, provider: string | undefined): string {
	return upstream
		? provider
			? l10n.t('Fetch from {upstream} on {provider}')
			: l10n.t('Fetch from {upstream}')
		: provider
			? l10n.t('Fetch from remote on {provider}')
			: l10n.t('Fetch from remote');
}

export function getAutoFetchIntervalHint(mode: GraphAutoFetchMode, seconds: number): string {
	const inView = mode !== 'vscode';
	if (seconds < 60) {
		return inView
			? formatPlural(
					l10n.t(
						'{count, plural, one{Every {count} second while in view} other{Every {count} seconds while in view}}',
					),
					{ count: seconds },
				)
			: formatPlural(l10n.t('{count, plural, one{Every {count} second} other{Every {count} seconds}}'), {
					count: seconds,
				});
	}

	const minutes = Math.round(seconds / 60);
	return inView
		? formatPlural(
				l10n.t(
					'{count, plural, one{Every {count} minute while in view} other{Every {count} minutes while in view}}',
				),
				{ count: minutes },
			)
		: formatPlural(l10n.t('{count, plural, one{Every {count} minute} other{Every {count} minutes}}'), {
				count: minutes,
			});
}

export function resolveOldestRowSha<T extends { readonly sha: string }>(
	rows: readonly T[] | undefined,
	predicate: (row: T) => boolean,
	target: number,
): string | undefined {
	if (target === 0) return undefined;

	let lastSha: string | undefined;
	let count = 0;

	for (const row of rows ?? []) {
		if (!predicate(row)) continue;

		lastSha = row.sha;
		count++;
		if (count >= target) return row.sha;
	}

	return lastSha;
}

export function jumpToCommit(sha: string): void {
	document.dispatchEvent(new CustomEvent('gl-jump-to-commit', { detail: { sha: sha, focus: true, flash: true } }));
}
