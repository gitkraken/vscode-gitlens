import { env, l10n, Uri, window } from 'vscode';
import { PushError } from '@gitlens/git/errors.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { GitHostIntegration } from '@gitlens/integrations/index.js';
import { getBranchNameWithoutRemote } from '@gitlens/utils/gitRefs.js';
import type { BranchGitCommandArgs } from '../../../commands/git/branch.js';
import type { Container } from '../../../container.js';
import { executeGitCommand } from '../../../git/actions.js';
import * as RepoActions from '../../../git/actions/repository.js';
import type { GlRepository } from '../../../git/models/repository.js';
import {
	getBranchLandedDeleteContext,
	getBranchMergeTargetStatusInfo,
	getMergedByGitReason,
	getMergedPullRequestCleanupStatus,
	getMergedPullRequestReason,
	getMergedStackCleanupBranches,
} from '../../../git/utils/-webview/branch.landed.utils.js';
import {
	cacheBranchAssociatedPullRequest,
	getBranchMergeTargetInfo,
	getBranchWorktree,
} from '../../../git/utils/-webview/branch.utils.js';
import { getReferenceFromBranch } from '../../../git/utils/-webview/reference.utils.js';
import {
	showGitErrorMessage,
	showPullRequestMergedCleanupPrompt,
	showStackMergedCleanupPrompt,
} from '../../../messages.js';
import { findLocalBranchForLayer } from '../../../plus/coretools/conflict/stackRebase.utils.js';
import { executeCommand, executeCoreCommand } from '../../../system/-webview/command.js';
import { configuration } from '../../../system/-webview/configuration.js';
import type { UriTypes } from '../../../uris/deepLinks/deepLink.js';
import { DeepLinkServiceState, DeepLinkType } from '../../../uris/deepLinks/deepLink.js';
import type { BranchAndTargetRefs, BranchRef, DeleteBranchOrWorktreeRefs } from '../../shared/branchRefs.js';

async function resolveRepoAndBranch(container: Container, ref: BranchRef | { repoPath: string; branchName?: string }) {
	// A branch checked out in a worktree other than the primary one isn't necessarily surfaced as
	// a known Repository (e.g. it was never opened in this window) — getRepository() only finds
	// already-surfaced repos. Fall back to getOrAddRepository (opened: false, so it doesn't inflate
	// openRepositoryCount or surface the worktree in multi-repo UI), mirroring the pattern used for
	// secondary-worktree lookups elsewhere in the webview RPC layer.
	let repo: GlRepository | undefined = container.git.getRepository(ref.repoPath);
	repo ??= await container.git.getOrAddRepository(Uri.file(ref.repoPath), { opened: false, detectNested: true });
	if (repo == null) return { repo: undefined, branch: undefined } as const;
	if (!('branchName' in ref) || !ref.branchName) return { repo: repo, branch: undefined } as const;

	const branch = await repo.git.branches.getBranch(ref.branchName);
	return { repo: repo, branch: branch };
}

export function changeBranchMergeTarget(ref: BranchAndTargetRefs): void {
	void executeCommand<BranchGitCommandArgs>('gitlens.git.branch.setMergeTarget', {
		command: 'branch',
		state: {
			subcommand: 'mergeTarget',
			repo: ref.repoPath,
			reference: ref.branchName,
			suggestedMergeTarget: ref.mergeTargetName,
		},
	});
}

export async function changeBranchUpstream(container: Container, ref: BranchRef): Promise<void> {
	// Unlike `changeBranchMergeTarget`, the upstream wizard's `reference` field only accepts a
	// resolved `GitBranchReference` (no plain-name shorthand), so the branch needs resolving first.
	const { branch } = await resolveRepoAndBranch(container, ref);
	if (branch == null) return;

	void executeCommand<BranchGitCommandArgs>('gitlens.git.branch.setUpstream', {
		command: 'branch',
		state: { subcommand: 'upstream', repo: ref.repoPath, reference: getReferenceFromBranch(branch) },
	});
}

export async function mergeIntoCurrent(container: Container, ref: BranchRef): Promise<void> {
	const { repo, branch } = await resolveRepoAndBranch(container, ref);
	if (branch == null) return;

	void RepoActions.merge(repo, getReferenceFromBranch(branch));
}

export async function rebaseCurrentOnto(container: Container, ref: BranchRef): Promise<void> {
	const { repo, branch } = await resolveRepoAndBranch(container, ref);
	if (branch == null) return;

	void RepoActions.rebase(repo, getReferenceFromBranch(branch));
}

export async function pushBranch(container: Container, ref: BranchRef): Promise<void> {
	try {
		await container.git.getRepositoryService(ref.repoPath).ops?.push({
			reference: {
				name: ref.branchName,
				ref: ref.branchId,
				refType: 'branch',
				remote: false,
				repoPath: ref.repoPath,
				upstream: ref.branchUpstreamName ? { name: ref.branchUpstreamName, missing: false } : undefined,
			},
		});
	} catch (ex) {
		if (PushError.is(ex)) {
			void showGitErrorMessage(ex);
		} else {
			void showGitErrorMessage(ex, l10n.t('Unable to push branch'));
		}
	}
}

export function openMergeTargetComparison(container: Container, ref: BranchAndTargetRefs): unknown {
	return container.views.searchAndCompare.compare(ref.repoPath, ref.branchName, ref.mergeTargetName);
}

export async function fetchBranch(container: Container, ref?: BranchRef): Promise<void> {
	if (ref == null) {
		void RepoActions.fetch(undefined);
		return;
	}

	const { repo, branch } = await resolveRepoAndBranch(container, ref);
	if (branch == null) {
		void RepoActions.fetch(repo);
		return;
	}

	void RepoActions.fetch(repo, getReferenceFromBranch(branch));
}

type DeleteEvidence = Pick<DeleteBranchOrWorktreeRefs, 'mergedPullRequest' | 'mergedByGit'>;

/**
 * The delete wizard's defaults from the evidence that the branch landed. Evidence only vouches for the tip it was
 * checked against — a commit since may not be in it. Only a merged pull request pre-selects Force Delete; git evidence
 * (a squash, rebase or fast-forward merge) only explains why a branch git calls "not fully merged" counts as merged.
 * @param targetName The branch the work landed in, which the git evidence's reason names
 */
function getDeleteWizardDefaults(
	branch: GitBranch,
	evidence: DeleteEvidence | undefined,
	targetName: string | undefined,
): { flags?: ('--force' | '--remotes')[]; reason?: string } | undefined {
	const { mergedPullRequest, mergedByGit } = evidence ?? {};
	if (mergedPullRequest != null && mergedPullRequest.sha === branch.sha) {
		return { flags: ['--force'], reason: getMergedPullRequestReason(mergedPullRequest.id) };
	}

	if (mergedByGit != null && mergedByGit.sha === branch.sha && targetName) {
		return {
			reason: getMergedByGitReason(mergedByGit.confidence === 'highest' ? 'commits' : 'changes', targetName),
		};
	}

	return undefined;
}

/**
 * Revalidates the landed evidence a delete-branch deep link claims, then returns the delete wizard's defaults. The link
 * is a URI anyone can craft, so its claim is never trusted: it only says which verdict to expect, and the branch's
 * landed status is recomputed here — the same check the surfaces that offered Delete ran — and must agree with it,
 * for the same tip, before a reason or Force Delete is derived.
 */
export async function getDeleteBranchDeepLinkDefaults(
	container: Container,
	branch: GitBranch,
	claim: { landed: string | undefined; prId: string | undefined; sha: string | undefined },
): Promise<{ flags?: ('--force' | '--remotes')[]; reason?: string } | undefined> {
	const tip = claim.sha;
	if ((claim.landed !== 'pr' && claim.landed !== 'git') || !tip || tip !== branch.sha) return undefined;
	if (claim.landed === 'pr' && !claim.prId) return undefined;

	const status = await getBranchMergeTargetStatusInfo(container, branch, undefined, undefined, { landedOnly: true });
	const landed = status?.landed;
	if (landed == null || landed.via !== claim.landed || landed.tipSha !== tip) return undefined;
	if (landed.via === 'pr' && landed.pullRequest?.id !== claim.prId) return undefined;

	const context = await getBranchLandedDeleteContext(container, branch, status);
	if (context == null) return undefined;

	return getDeleteWizardDefaults(branch, context.evidence, context.mergeTargetName);
}

export async function deleteBranchOrWorktree(
	container: Container,
	ref: BranchRef,
	mergeTarget?: Pick<BranchRef, 'branchName'>,
	evidence?: DeleteEvidence,
): Promise<void> {
	const { repo, branch } = await resolveRepoAndBranch(container, ref);
	if (branch == null) return;
	// This command only ever deleted local branches and worktrees; deleting a remote branch has its own command
	if (branch.remote) return;

	const worktree = await getBranchWorktree(container, branch);

	const deleteWizardState = {
		subcommand: 'delete',
		repo: ref.repoPath,
		references: branch,
		...getDeleteWizardDefaults(branch, evidence, mergeTarget?.branchName),
	} as const;

	if (!worktree || worktree.isDefault) {
		if (!branch.current) {
			void executeGitCommand({ command: 'branch', state: deleteWizardState });
			return;
		}

		let switchToBranchName: string | undefined;
		if (mergeTarget != null) {
			switchToBranchName = getBranchNameWithoutRemote(mergeTarget.branchName);
		} else {
			const info = await getBranchMergeTargetInfo(container, branch, { timeout: 5000 });
			const fallback = info.target?.ref ?? info.baseBranch ?? info.defaultBranch;
			switchToBranchName = fallback != null ? getBranchNameWithoutRemote(fallback) : undefined;
		}

		// The default branch's merge target is its own upstream, which strips back to the branch itself
		if (!switchToBranchName || switchToBranchName === branch.name) {
			void window.showWarningMessage(
				l10n.t(
					"Unable to delete the current branch '{0}' because there is no other branch to switch to. Switch to another branch and try again.",
					branch.name,
				),
			);
			return;
		}

		const continueItem = { title: l10n.t('Continue') };
		const confirm = await window.showWarningMessage(
			l10n.t(
				"Before deleting the current branch '{0}', you will be switched to '{1}'.",
				branch.name,
				switchToBranchName,
			),
			{ modal: true },
			continueItem,
		);
		if (confirm !== continueItem) return;

		try {
			await container.git.getRepositoryService(ref.repoPath).ops?.checkout(switchToBranchName);
		} catch (ex) {
			void showGitErrorMessage(ex, l10n.t("Unable to switch to branch '{0}'", switchToBranchName));
			return;
		}

		void executeGitCommand({ command: 'branch', state: deleteWizardState });
	} else if (!worktree.opened) {
		void executeGitCommand({ command: 'branch', state: deleteWizardState });
	} else if (repo != null) {
		const commonRepo = await repo.git.getOrOpenCommonRepository();
		const defaultWorktree = await repo.git.worktrees?.getWorktree(w => w.isDefault);
		if (defaultWorktree == null || commonRepo == null) return;

		const continueItem = { title: l10n.t('Continue') };
		const confirm = await window.showWarningMessage(
			l10n.t(
				"Before deleting the worktree for '{0}', you will be switched to the default worktree.",
				branch.name,
			),
			{ modal: true },
			continueItem,
		);
		if (confirm !== continueItem) return;

		const schemeOverride = configuration.get('deepLinks.schemeOverride');
		const scheme = typeof schemeOverride === 'string' ? schemeOverride : env.uriScheme;
		// The landed evidence rides along so the default worktree's window can explain the delete, but only as a claim
		// that window revalidates (see `getDeleteBranchDeepLinkDefaults`) — a link carries no trust of its own
		const evidenceParams = getDeleteDeepLinkEvidenceParams(branch, evidence);
		const deleteBranchDeepLink = {
			url: `${scheme}://${container.context.extension.id}/${'link' satisfies UriTypes}/${
				DeepLinkType.Repository
			}/-/${DeepLinkType.Branch}/${encodeURIComponent(branch.name)}?path=${encodeURIComponent(commonRepo.path)}&action=delete-branch${evidenceParams}`,
			repoPath: commonRepo.path,
			useProgress: false,
			state: DeepLinkServiceState.GoToTarget,
		};

		void executeGitCommand({
			command: 'worktree',
			state: {
				subcommand: 'open',
				repo: defaultWorktree.repoPath,
				worktree: defaultWorktree,
				onWorkspaceChanging: async (_isNewWorktree?: boolean) => {
					await container.storage.storeSecret('deepLinks:pending', JSON.stringify(deleteBranchDeepLink));
					setTimeout(() => {
						void executeCoreCommand('workbench.action.closeWindow');
					}, 2000);
				},
				worktreeDefaultOpen: 'current',
			},
		});
	}
}

/**
 * The delete-branch deep link's evidence query params (`landed`, `landedSha`, `landedPr`), for the tip it was checked
 * against. Named apart from `prId`, which other deep links act on
 */
function getDeleteDeepLinkEvidenceParams(branch: GitBranch, evidence: DeleteEvidence | undefined): string {
	const { mergedPullRequest, mergedByGit } = evidence ?? {};
	if (mergedPullRequest != null && mergedPullRequest.sha === branch.sha) {
		return `&landed=pr&landedSha=${encodeURIComponent(mergedPullRequest.sha)}&landedPr=${encodeURIComponent(mergedPullRequest.id)}`;
	}
	if (mergedByGit != null && mergedByGit.sha === branch.sha) {
		return `&landed=git&landedSha=${encodeURIComponent(mergedByGit.sha)}`;
	}
	return '';
}

export async function offerMergedPullRequestCleanup(
	container: Container,
	branch: GitBranch | undefined,
	getMergedPullRequest: () => Promise<PullRequest | undefined>,
): Promise<void> {
	if (branch == null) return;

	const pr = await getMergedPullRequest().catch(() => undefined);
	const status = await getMergedPullRequestCleanupStatus(
		branch,
		pr,
		configuration.get('advanced.messages.suppressPullRequestMergedCleanupPrompt') === true,
		(b, p) => getBranchMergeTargetStatusInfo(container, b, undefined, Promise.resolve(p), { landedOnly: true }),
	);
	if (status == null || pr == null) return;

	void cacheBranchAssociatedPullRequest(container, branch, pr);

	const context = await getBranchLandedDeleteContext(container, branch, status);
	if (context == null) return;

	const worktree = await getBranchWorktree(container, branch);
	const hasWorktree = worktree != null && !worktree.isDefault;
	const confirmed = await showPullRequestMergedCleanupPrompt(
		context.evidence.mergedPullRequest?.id ?? pr.id,
		branch.name,
		hasWorktree,
	);
	if (!confirmed) return;

	await deleteBranchOrWorktree(
		container,
		{ repoPath: branch.repoPath, branchId: branch.id, branchName: branch.name },
		{ branchName: context.mergeTargetName },
		context.evidence,
	);
}

export async function offerMergedStackCleanup(
	container: Container,
	repoPath: string,
	remoteName: string,
	integration: GitHostIntegration,
	pr: PullRequest,
): Promise<boolean> {
	if (pr.stack == null) return false;
	if (configuration.get('advanced.messages.suppressPullRequestMergedCleanupPrompt') === true) return false;
	if (integration.getStackLayersForPullRequest == null) return false;

	const owner = pr.repository?.owner;
	const repoName = pr.repository?.repo;
	const number = pr.number ?? Number.parseInt(pr.id, 10);
	if (!owner || !repoName || !Number.isFinite(number)) return false;

	const stack = await integration.getStackLayersForPullRequest(owner, repoName, number).catch(() => undefined);
	if (stack == null) return false;

	const svc = container.git.getRepositoryService(repoPath);
	const branches = (await svc.branches.getBranches()).values;
	const candidates = await getMergedStackCleanupBranches(
		stack.layers,
		number,
		false,
		l => findLocalBranchForLayer(branches, l, remoteName),
		async b => {
			const wt = await getBranchWorktree(container, b);
			return wt != null && (wt.isDefault || wt.opened);
		},
	);
	if (!candidates.length) return false;

	if (candidates.length === 1) {
		const [{ branch, pullRequestId, sha }] = candidates;
		const worktree = await getBranchWorktree(container, branch);
		const confirmed = await showPullRequestMergedCleanupPrompt(
			pullRequestId,
			branch.name,
			worktree != null && !worktree.isDefault,
		);
		if (!confirmed) return true;

		await deleteBranchOrWorktree(
			container,
			{ repoPath: branch.repoPath, branchId: branch.id, branchName: branch.name },
			{ branchName: stack.baseRef },
			{ mergedPullRequest: { id: pullRequestId, sha: sha } },
		);
		return true;
	}

	const confirmed = await showStackMergedCleanupPrompt(
		candidates.map(c => c.pullRequestId),
		candidates.map(c => c.branch.name),
	);
	if (!confirmed) return true;

	const unchanged: GitBranch[] = [];
	const pullRequestIds: string[] = [];
	for (const c of candidates) {
		const branch = await svc.branches.getBranch(c.branch.name);
		if (branch == null || branch.sha !== c.sha) continue;

		unchanged.push(branch);
		pullRequestIds.push(c.pullRequestId);
	}
	if (!unchanged.length) return true;

	void executeGitCommand({
		command: 'branch',
		state: {
			subcommand: 'delete',
			repo: repoPath,
			references: unchanged,
			flags: ['--force'],
			reason:
				pullRequestIds.length === 1
					? getMergedPullRequestReason(pullRequestIds[0])
					: l10n.t('Pull requests {0} were merged', pullRequestIds.map(id => `#${id}`).join(', ')),
		},
	});
	return true;
}
