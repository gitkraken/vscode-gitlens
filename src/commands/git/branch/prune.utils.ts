import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import { getBranchCleanupUpstreamState } from '@gitlens/git/utils/branchCleanup.utils.js';
import type { OverviewBranchMergeTarget } from '../../../webviews/shared/overviewBranches.js';

export type PruneCandidateKind = 'gone' | 'kept';

export type PruneEvidencePhase = 'cachedOnly' | 'default';

export type PruneEvidence =
	| { readonly state: 'pending'; readonly description: 'checking' }
	| { readonly state: 'unknown'; readonly description: 'notKnownMerged' }
	| {
			readonly state: 'landed-pr';
			readonly description: 'pullRequestMerged';
			readonly sha: string;
			readonly pullRequestId: string;
	  }
	| {
			readonly state: 'landed-git';
			readonly description: 'commitsInTarget' | 'changesInTarget';
			readonly sha: string;
			readonly targetName: string;
	  };

export type LandedPruneEvidence = Extract<PruneEvidence, { state: 'landed-pr' | 'landed-git' }>;

export const pendingPruneEvidence: PruneEvidence = { state: 'pending', description: 'checking' };
const unknownPruneEvidence: PruneEvidence = { state: 'unknown', description: 'notKnownMerged' };

export function getPruneCandidateKind(
	branch: GitBranch,
	worktree?: Pick<GitWorktree, 'isDefault'>,
): PruneCandidateKind | undefined {
	if (branch.current || branch.remote || worktree?.isDefault) return undefined;

	switch (getBranchCleanupUpstreamState(branch.upstream)) {
		case 'none':
			return undefined;
		case 'gone':
			return 'gone';
		case 'tracking':
			return 'kept';
	}
}

export function isLandedPruneEvidence(evidence: PruneEvidence | undefined): evidence is LandedPruneEvidence {
	return evidence?.state === 'landed-pr' || evidence?.state === 'landed-git';
}

export function reducePruneEvidence(
	previous: PruneEvidence | undefined,
	status: OverviewBranchMergeTarget | undefined,
	tipSha: string | undefined,
	phase: PruneEvidencePhase,
): PruneEvidence {
	const undecided = phase === 'cachedOnly' ? (previous ?? pendingPruneEvidence) : unknownPruneEvidence;

	const landed = status?.landed;
	if (status == null || landed == null || !tipSha || landed.tipSha !== tipSha) return undecided;

	if (landed.via === 'pr') {
		const pullRequest = landed.pullRequest;
		if (pullRequest == null) return undecided;

		return {
			state: 'landed-pr',
			description: 'pullRequestMerged',
			sha: tipSha,
			pullRequestId: pullRequest.id,
		};
	}

	return {
		state: 'landed-git',
		description: landed.confidence === 'highest' ? 'commitsInTarget' : 'changesInTarget',
		sha: tipSha,
		targetName: status.mergedStatus?.merged
			? (status.mergedStatus.localBranchOnly?.name ?? status.name)
			: status.name,
	};
}

export function shouldPreselectForce(
	selectedBranchIds: readonly string[],
	evidenceById: ReadonlyMap<string, PruneEvidence>,
	currentShaById: ReadonlyMap<string, string | undefined>,
): boolean {
	if (!selectedBranchIds.length) return false;

	return selectedBranchIds.every(id => {
		const evidence = evidenceById.get(id);
		return evidence?.state === 'landed-pr' && evidence.sha === currentShaById.get(id);
	});
}
