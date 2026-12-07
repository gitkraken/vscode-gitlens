import { l10n } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { ConflictDetectionResult } from '@gitlens/git/models/mergeConflicts.js';
import type { PullRequest, PullRequestStackLayer } from '@gitlens/git/models/pullRequest.js';
import type { GitBranchMergedStatus } from '@gitlens/git/providers/branches.js';
import { getBranchReflogWork } from '@gitlens/git/utils/branch.utils.js';
import type { BranchLandedPullRequestCandidate, BranchLandedState } from '@gitlens/git/utils/branchLanded.utils.js';
import { getBranchLandedState, isPullRequestRelevantToMergeTarget } from '@gitlens/git/utils/branchLanded.utils.js';
import { getPullRequestNumberFromUrl } from '@gitlens/git/utils/pullRequest.utils.js';
import { createRevisionRange } from '@gitlens/git/utils/revision.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { getSettledValue, pauseOnCancelOrTimeout } from '@gitlens/utils/promise.js';
import type { Container } from '../../../container.js';
import { isSubscriptionTrialOrPaidFromState } from '../../../plus/gk/utils/subscription.utils.js';
import type { DeleteBranchOrWorktreeRefs } from '../../../webviews/shared/branchRefs.js';
import type { OverviewBranchLanded, OverviewBranchMergeTarget } from '../../../webviews/shared/overviewBranches.js';
import type { GitRepositoryService } from '../../gitRepositoryService.js';
import {
	cacheBranchAssociatedPullRequest,
	getBranchAssociatedPullRequest,
	getBranchMergeTargetInfo,
	getBranchPullRequestsByHeadName,
} from './branch.utils.js';

const lookupTimeout = 5000;

// KEEP: 0 is a real timeout, not a skip — a read that already settled still wins over the timer
function getRemainingTimeout(deadline: number): number {
	return Math.max(0, deadline - Date.now());
}

export async function hasMergedPullRequest(
	branch: GitBranch,
	getAssociatedPullRequest: () => Promise<PullRequest | undefined>,
	getPullRequestsByHeadName: () => Promise<PullRequest[] | undefined>,
): Promise<boolean> {
	const pr = await getAssociatedPullRequest().catch(() => undefined);
	if (pr != null) return pr.state === 'merged';
	if (!branch.upstream?.state.ahead) return false;

	// KEEP: the by-ref read finds nothing once the host deletes a merged head branch, and Push would recreate it
	const prs = await getPullRequestsByHeadName().catch(() => undefined);
	return prs?.some(p => p.state === 'merged') ?? false;
}

export async function getBranchLandedStatus(
	container: Container,
	branch: GitBranch,
	options?: {
		associatedPullRequest?: Promise<PullRequest | undefined>;
		cachedOnly?: boolean;
		cancellation?: AbortSignal;
	},
): Promise<OverviewBranchMergeTarget | undefined> {
	if (branch.remote || branch.detached || !branch.sha) return undefined;

	const cancellation = options?.cancellation;

	if (options?.cachedOnly) {
		const cached = await getBranchAssociatedPullRequest(container, branch, { cached: true }).catch(() => undefined);
		cancellation?.throwIfAborted();
		if (cached?.state !== 'merged') return undefined;

		return getBranchMergeTargetStatusInfo(container, branch, cancellation, Promise.resolve(cached), {
			landedOnly: true,
			pullRequestEvidenceOnly: true,
		});
	}

	const associatedPullRequest = options?.associatedPullRequest ?? getBranchAssociatedPullRequest(container, branch);

	if (branch.upstream != null && !branch.upstream.missing) {
		// KEEP: the merged check can take seconds (#6205), so only a merged pull request runs it on a live upstream
		const gate = await pauseOnCancelOrTimeout(
			hasMergedPullRequest(
				branch,
				() => associatedPullRequest,
				() => getBranchPullRequestsByHeadName(container, branch),
			),
			cancellation,
			lookupTimeout,
		);
		cancellation?.throwIfAborted();
		if (gate.paused || !gate.value) return undefined;
	}

	return getBranchMergeTargetStatusInfo(container, branch, cancellation, associatedPullRequest, {
		landedOnly: true,
	});
}

export function getMergedPullRequestReason(pullRequestId: string): string {
	return l10n.t('Pull request #{0} was merged', pullRequestId);
}

export function getMergedByGitReason(inTarget: 'commits' | 'changes', targetName: string): string {
	return inTarget === 'commits'
		? l10n.t("Its commits are in '{0}'", targetName)
		: l10n.t("Its changes are in '{0}' (likely squash or rebase merged)", targetName);
}

export async function getBranchLandedDeleteContext(
	container: Container,
	branch: GitBranch,
	status?: OverviewBranchMergeTarget,
): Promise<
	| { evidence: Pick<DeleteBranchOrWorktreeRefs, 'mergedPullRequest' | 'mergedByGit'>; mergeTargetName: string }
	| undefined
> {
	status ??= await getBranchLandedStatus(container, branch);
	const landed = status?.landed;
	if (status == null || landed == null || !branch.sha || landed.tipSha !== branch.sha) return undefined;

	const tip = branch.sha;
	if (landed.via === 'pr') {
		const pullRequest = landed.pullRequest;
		if (pullRequest == null) return undefined;

		return { evidence: { mergedPullRequest: { id: pullRequest.id, sha: tip } }, mergeTargetName: status.name };
	}

	const mergeTargetName = status.mergedStatus?.merged
		? (status.mergedStatus.localBranchOnly?.name ?? status.name)
		: status.name;
	return { evidence: { mergedByGit: { confidence: landed.confidence, sha: tip } }, mergeTargetName: mergeTargetName };
}

export async function getMergedPullRequestCleanupStatus(
	branch: GitBranch | undefined,
	pr: PullRequest | undefined,
	suppressed: boolean,
	getStatus: (branch: GitBranch, pr: PullRequest) => Promise<OverviewBranchMergeTarget | undefined>,
): Promise<OverviewBranchMergeTarget | undefined> {
	if (suppressed || branch == null || pr == null || branch.remote || !branch.sha) return undefined;
	if (branch.sha !== pr.refs?.head?.sha) return undefined;

	const status = await getStatus(branch, pr);
	return status?.landed?.via === 'pr' ? status : undefined;
}

export interface MergedStackCleanupBranch {
	branch: GitBranch;
	pullRequestId: string;
	sha: string;
}

export async function getMergedStackCleanupBranches(
	layers: readonly PullRequestStackLayer[],
	mergedPullRequestNumber: number,
	suppressed: boolean,
	findBranch: (layer: PullRequestStackLayer) => GitBranch | undefined,
	isCheckedOut: (branch: GitBranch) => Promise<boolean>,
): Promise<MergedStackCleanupBranch[]> {
	if (suppressed) return [];

	const acted = layers.find(l => l.number === mergedPullRequestNumber);
	if (!acted?.merged) return [];

	const result: MergedStackCleanupBranch[] = [];
	const seen = new Set<string>();
	for (const layer of layers) {
		if (!layer.merged || !layer.headSha) continue;

		const branch = findBranch(layer);
		if (branch == null || branch.remote || !branch.sha || branch.sha !== layer.headSha || branch.current) {
			continue;
		}
		if (seen.has(branch.id)) continue;
		if (await isCheckedOut(branch)) continue;

		seen.add(branch.id);
		result.push({ branch: branch, pullRequestId: String(layer.number), sha: branch.sha });
	}
	return result;
}

export async function getPullRequestBranchLandedStatus(
	branch: GitBranch,
	pr: PullRequest,
	getTipMatchedStatus: () => Promise<OverviewBranchMergeTarget | undefined>,
	getDefaultStatus: () => Promise<OverviewBranchMergeTarget | undefined>,
): Promise<OverviewBranchMergeTarget | undefined> {
	const headSha = pr.refs?.head?.sha;
	const status = await (headSha && branch.sha === headSha ? getTipMatchedStatus() : getDefaultStatus());
	return status?.landed != null ? status : undefined;
}

// KEEP: Pro-gated, matching the merge/cherry-pick/rebase wizards and the pull conflict preview
export async function getMergeTargetPotentialConflicts(
	container: Container,
	branch: GitBranch,
	target: string,
	cancellation?: AbortSignal,
): Promise<ConflictDetectionResult | undefined> {
	const subscription = await container.subscription.getSubscription();
	if (!isSubscriptionTrialOrPaidFromState(subscription?.state)) return undefined;

	return container.git
		.getRepositoryService(branch.repoPath)
		.branches.getPotentialMergeConflicts?.(branch.name, target, undefined, cancellation);
}

export async function getBranchMergeTargetStatusInfo(
	container: Container,
	branch: GitBranch,
	cancellation?: AbortSignal,
	associatedPullRequest?: Promise<PullRequest | undefined>,
	options?: { landedOnly?: boolean; pullRequestEvidenceOnly?: boolean },
): Promise<OverviewBranchMergeTarget | undefined> {
	associatedPullRequest ??= getBranchAssociatedPullRequest(container, branch);
	// KEEP: one deadline across the target lookup and the verdict's reads, so their waits can't add up
	const deadline = Date.now() + lookupTimeout;
	const info = await getBranchMergeTargetInfo(container, branch, {
		associatedPullRequest: associatedPullRequest,
		cancellation: cancellation,
		timeout: lookupTimeout,
	});

	const target = info.target?.ref;
	if (target == null) return undefined;

	const svc = container.git.getRepositoryService(branch.repoPath);
	const targetBranch = await svc.branches.getBranch(target, undefined, cancellation);
	if (targetBranch?.sha == null) return undefined;

	const [countsResult, conflictResult] = await Promise.allSettled([
		svc.commits.getLeftRightCommitCount(
			createRevisionRange(targetBranch.name, branch.ref, '...'),
			{ excludeMerges: true },
			cancellation,
		),
		options?.landedOnly
			? undefined
			: getMergeTargetPotentialConflicts(container, branch, targetBranch.name, cancellation),
	]);

	const counts = getSettledValue(countsResult);
	const status = counts != null ? { ahead: counts.right, behind: counts.left } : undefined;

	let reflogWork: Promise<BranchReflogWork> | undefined;
	const getReflogWork = (): Promise<BranchReflogWork> =>
		(reflogWork ??= readBranchReflogWork(svc, branch, cancellation));

	// KEEP: lazy — the merged check can take seconds, so it runs only when the pull request can't decide
	let mergedStatus: Promise<GitBranchMergedStatus | undefined> | undefined;
	const getMergedStatus = (): Promise<GitBranchMergedStatus | undefined> =>
		options?.pullRequestEvidenceOnly
			? Promise.resolve(undefined)
			: (mergedStatus ??= readBranchMergedStatus(
					svc,
					branch,
					targetBranch,
					status?.ahead,
					getReflogWork,
					cancellation,
				));

	// KEEP: decided apart from `mergedStatus`, which vscode.dev can't compute, so a pull request still decides there
	const verdict = await getBranchLandedVerdict(
		container,
		svc,
		branch,
		targetBranch.name,
		targetBranch.nameWithoutRemote,
		status?.ahead,
		associatedPullRequest,
		getMergedStatus,
		getReflogWork,
		deadline,
		cancellation,
	);

	return {
		repoPath: branch.repoPath,
		id: targetBranch.id,
		sha: targetBranch.sha,
		name: targetBranch.name,
		status: status,
		mergedStatus: await mergedStatus,
		landed: verdict.landed,
		successor: verdict.successor,
		mergedElsewhere: verdict.mergedElsewhere,
		potentialConflicts: getSettledValue(conflictResult),
		targetBranch: targetBranch.name,
		baseBranch: info.baseBranch,
		defaultBranch: info.defaultBranch,
	};
}

type BranchReflogWork = ReturnType<typeof getBranchReflogWork>;

async function readBranchMergedStatus(
	svc: GitRepositoryService,
	branch: GitBranch,
	targetBranch: GitBranch,
	ahead: number | undefined,
	getReflogWork: () => Promise<BranchReflogWork>,
	cancellation?: AbortSignal,
): Promise<GitBranchMergedStatus | undefined> {
	let rawMergedStatus: GitBranchMergedStatus | undefined;
	try {
		rawMergedStatus = await svc.branches.getBranchMergedStatus?.(branch, targetBranch, cancellation);
	} catch {
		return undefined;
	}

	// KEEP: zero ahead reads as merged for a brand-new branch too, so the reflog decides
	return rawMergedStatus?.merged && ahead === 0
		? getZeroAheadMergedStatus(branch, rawMergedStatus, getReflogWork)
		: rawMergedStatus;
}

async function readBranchReflogWork(
	svc: GitRepositoryService,
	branch: GitBranch,
	cancellation?: AbortSignal,
): Promise<BranchReflogWork> {
	if (branch.remote) return 'unknown';

	try {
		const entries = await svc.refs.getReflogEntries?.(`refs/heads/${branch.name}`, undefined, cancellation);
		return entries != null ? getBranchReflogWork(entries, branch.name) : 'unknown';
	} catch (ex) {
		if (isCancellationError(ex)) throw ex;

		return 'unknown';
	}
}

async function getZeroAheadMergedStatus(
	branch: GitBranch,
	rawMergedStatus: Extract<GitBranchMergedStatus, { merged: true }>,
	getReflogWork: () => Promise<BranchReflogWork>,
): Promise<GitBranchMergedStatus> {
	if (branch.upstream?.missing) return rawMergedStatus;

	switch (await getReflogWork()) {
		case 'work':
			return rawMergedStatus;
		case 'none':
			return { merged: false };
		default:
			return { ...rawMergedStatus, confidence: 'high' };
	}
}

async function getBranchLandedVerdict(
	container: Container,
	svc: GitRepositoryService,
	branch: GitBranch,
	target: string,
	targetWithoutRemote: string,
	ahead: number | undefined,
	associatedPullRequest: Promise<PullRequest | undefined>,
	getMergedStatus: () => Promise<GitBranchMergedStatus | undefined>,
	getReflogWork: () => Promise<BranchReflogWork>,
	deadline: number,
	cancellation?: AbortSignal,
): Promise<{
	landed?: OverviewBranchLanded;
	successor?: BranchLandedState['successor'];
	mergedElsewhere?: OverviewBranchMergeTarget['mergedElsewhere'];
}> {
	const tip = branch.sha;
	if (!tip) return {};

	const ctx: LandedCheckContext = {
		svc: svc,
		branch: branch,
		tip: tip,
		target: target,
		targetWithoutRemote: targetWithoutRemote,
		ahead: ahead,
		getReflogWork: getReflogWork,
		cancellation: cancellation,
	};

	const pr = await pauseOnCancelOrTimeout(
		associatedPullRequest.catch(() => undefined),
		cancellation,
		getRemainingTimeout(deadline),
	);
	cancellation?.throwIfAborted();

	if (!pr.paused && pr.value != null) {
		const state = await getPullRequestsLandedState(ctx, [pr.value]);
		// KEEP: a live pull request at the tip means nothing landed, whatever git evidence says
		if (state.live) return {};
		if (state.landed != null || state.successor != null) {
			return { landed: withTipSha(state.landed, tip), successor: state.successor };
		}
	}

	const mergedStatus = await getMergedStatus();
	if (mergedStatus?.merged) {
		return { landed: { via: 'git', confidence: mergedStatus.confidence, tipSha: tip } };
	}

	// KEEP: only a proven miss reads further — a pull request that's still loading may yet decide
	if (pr.paused) return {};
	if (pr.value != null) return { mergedElsewhere: getMergedElsewhere([pr.value], targetWithoutRemote) };

	// KEEP: the by-ref read answers "none" once the host deletes a merged pull request's head branch
	const byName = await pauseOnCancelOrTimeout(
		getBranchPullRequestsByHeadName(container, branch).catch(() => undefined),
		cancellation,
		getRemainingTimeout(deadline),
	);
	cancellation?.throwIfAborted();
	if (byName.paused || !byName.value?.length) return {};

	const prs = byName.value;
	const state = await getPullRequestsLandedState(ctx, prs);
	if (state.live) return {};
	if (state.landed == null && state.successor == null) {
		return { mergedElsewhere: getMergedElsewhere(prs, targetWithoutRemote) };
	}

	const decidingUrl = state.landed?.pullRequest?.url ?? state.successor?.pullRequest.url;
	const deciding = decidingUrl != null ? prs.find(p => p.url === decidingUrl) : undefined;
	if (deciding != null) {
		void cacheBranchAssociatedPullRequest(container, branch, deciding);
	}

	return { landed: withTipSha(state.landed, tip), successor: state.successor };
}

function getMergedElsewhere(
	prs: readonly PullRequest[],
	targetWithoutRemote: string,
): OverviewBranchMergeTarget['mergedElsewhere'] {
	const pr = prs.find(p => p.state === 'merged' && !isPullRequestRelevantToMergeTarget(p, targetWithoutRemote));
	const base = pr?.refs?.base?.branch;
	if (pr == null || !base) return undefined;

	return { pullRequest: { id: getPullRequestNumberFromUrl(pr.url) ?? pr.id, url: pr.url }, base: base };
}

function withTipSha(landed: BranchLandedState['landed'], tip: string): OverviewBranchLanded | undefined {
	return landed != null ? { ...landed, tipSha: tip } : undefined;
}

interface LandedCheckContext {
	readonly svc: GitRepositoryService;
	readonly branch: GitBranch;
	readonly tip: string;
	readonly target: string;
	readonly targetWithoutRemote: string;
	readonly ahead: number | undefined;
	readonly getReflogWork: () => Promise<BranchReflogWork>;
	readonly cancellation: AbortSignal | undefined;
}

// KEEP: each count is two rev-lists and the by-name read returns up to 10, so only the newest few are counted
const maxCountedPullRequests = 3;

async function getPullRequestsLandedState(
	ctx: LandedCheckContext,
	prs: readonly PullRequest[],
): Promise<BranchLandedState> {
	const relevant = prs.filter(p => isPullRequestRelevantToMergeTarget(p, ctx.targetWithoutRemote));

	const atTip = relevant.some(p => p.refs?.head?.sha === ctx.tip);

	let counted = 0;
	const candidates = await Promise.all(
		relevant.map(async (p): Promise<BranchLandedPullRequestCandidate> => {
			const headSha = p.refs?.head?.sha;
			if (atTip || p.state !== 'merged' || !headSha || counted >= maxCountedPullRequests) {
				return { pullRequest: p };
			}

			counted++;
			return { pullRequest: p, newCommits: await getCommitsNotInPullRequest(ctx, headSha) };
		}),
	);

	return getBranchLandedState(ctx.tip, candidates);
}

// KEEP: answer undefined when unsure, never a guessed 0 — a wrong 0 offers the branch for a forced delete
async function getCommitsNotInPullRequest(ctx: LandedCheckContext, headSha: string): Promise<number | undefined> {
	const { svc, branch, tip, target, ahead, cancellation } = ctx;

	if ((await svc.refs.validateReference(headSha, undefined, cancellation)) == null) return undefined;

	const counts = await svc.commits.getLeftRightCommitCount(
		createRevisionRange(headSha, tip, '...'),
		{ excludeMerges: true },
		cancellation,
	);
	if (counts == null) return undefined;

	// KEEP: rewritten since the pull request (a rebase or reset), so its head says nothing about the tip
	if (counts.left > 0 && counts.right > 0) return undefined;

	if (counts.right === 0) return 0;

	if (ahead == null) return undefined;

	// KEEP: count from the target, not the head — pulling the target in would otherwise count as new after a squash
	const headCounts = await svc.commits.getLeftRightCommitCount(
		createRevisionRange(target, headSha, '...'),
		{ excludeMerges: true },
		cancellation,
	);
	if (headCounts == null) return undefined;

	const newCommits = Math.max(0, ahead - headCounts.right);
	if (newCommits > 0) return newCommits;

	// KEEP: a tip past the head that adds nothing may be a fresh branch over an old same-named head; only reflog work
	// tells them apart, and PR evidence alone mustn't offer a forced delete for a tip the pull request never saw
	if (!branch.upstream?.missing && (await ctx.getReflogWork()) !== 'work') return undefined;

	return 0;
}
