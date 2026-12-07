import type { ConfigurationChangeEvent, Disposable, Event } from 'vscode';
import { EventEmitter } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { RepositoryChangeEvent } from '@gitlens/git/models/repositoryChangeEvent.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import type {
	BranchCleanupBranchEntry,
	BranchCleanupFacts,
	BranchCleanupScan,
	BranchCleanupSummary,
	BranchCleanupWorktreeEntry,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import {
	createBranchCleanupFacts,
	createBranchCleanupScan,
	getAgentActiveWorktreePaths,
	getBranchCleanupMergedState,
	isProtectedBranchName,
	isWorktreeAgentActive,
	resolveBranchCleanupDefaultTarget,
	selectBranchCleanupTarget,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { Deferrable } from '@gitlens/utils/debounce.js';
import { debounce } from '@gitlens/utils/debounce.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { mapBounded } from '@gitlens/utils/promise.js';
import type { Container } from '../container.js';
import { configuration } from '../system/-webview/configuration.js';
import type { GitRepositoryService } from './gitRepositoryService.js';
import type { GlRepository } from './models/repository.js';

const changeDebounceMs = 1000;
const mergedStatusConcurrency = 4;
const workingChangesConcurrency = 4;

type MergedState = BranchCleanupFacts['merged'];

export class BranchCleanupService implements Disposable {
	private readonly _onDidChange = new EventEmitter<string>();
	get onDidChange(): Event<string> {
		return this._onDidChange.event;
	}

	private readonly _disposables: Disposable[];
	private _agentStatusDisposable: Disposable | undefined;
	private _agentActivePaths: readonly string[];
	private readonly _changedRepoPaths = new Set<string>();
	private _epoch = 0;
	private readonly _fireChangedDebounced: Deferrable<() => void>;
	private readonly _scans = new Map<string, BranchCleanupScan>();
	private readonly _summaries = new Map<string, BranchCleanupSummary>();

	constructor(private readonly container: Container) {
		this._fireChangedDebounced = debounce(() => this.fireChanged(), changeDebounceMs);
		this._agentActivePaths = this.getAgentActivePaths();
		this._disposables = [
			this._onDidChange,
			container.git.onDidChangeRepository(e => this.onRepositoryChanged(e)),
			container.git.onDidChangeRepositories(e => {
				for (const repo of e.removed) {
					this._scans.delete(repo.path);
					this._summaries.delete(repo.path);
				}
			}),
			configuration.onDidChange(e => this.onConfigurationChanged(e)),
			container.onDidChangeAgentStatus(() => this.subscribeToAgentStatus()),
		];
		this.subscribeToAgentStatus();
	}

	dispose(): void {
		this._fireChangedDebounced.cancel();
		this._agentStatusDisposable?.dispose();
		this._agentStatusDisposable = undefined;
		for (const d of this._disposables) {
			d.dispose();
		}
		this._disposables.length = 0;
	}

	supports(repo: GlRepository): boolean {
		return repo.provider.id === 'git';
	}

	getLastScan(repoPath: string): BranchCleanupScan | undefined {
		return this._scans.get(repoPath);
	}

	@debug({ args: repoPath => ({ repoPath: repoPath }) })
	async getSummary(repoPath: string, signal?: AbortSignal): Promise<BranchCleanupSummary | undefined> {
		const cached = this._summaries.get(repoPath);
		if (cached != null) return cached;

		const epoch = this._epoch;
		const scan = await this.collect(repoPath, false, signal);
		if (scan == null) return undefined;

		if (epoch === this._epoch) {
			this._summaries.set(repoPath, scan.summary);
		}
		return scan.summary;
	}

	@debug({ args: repoPath => ({ repoPath: repoPath }) })
	async scan(repoPath: string, signal?: AbortSignal): Promise<BranchCleanupScan | undefined> {
		const epoch = this._epoch;
		const scan = await this.collect(repoPath, true, signal);
		if (scan == null) return undefined;

		if (epoch === this._epoch) {
			this._scans.set(repoPath, scan);
			this._summaries.set(repoPath, scan.summary);
		}
		return scan;
	}

	private async collect(
		repoPath: string,
		deep: boolean,
		signal: AbortSignal | undefined,
	): Promise<BranchCleanupScan | undefined> {
		const repo = this.container.git.getRepository(repoPath);
		if (repo == null || !this.supports(repo)) return undefined;

		const svc = this.container.git.getRepositoryService(repo.path);
		const [branchesResult, worktrees, remotes, defaultBranch] = await Promise.all([
			svc.branches.getBranches(undefined, signal),
			svc.worktrees?.getWorktrees(undefined, signal) ?? Promise.resolve([]),
			svc.remotes.getRemotes(undefined, signal),
			svc.branches.getDefaultBranchName(undefined, { local: true }, signal),
		]);
		signal?.throwIfAborted();

		const branchesByName = new Map(branchesResult.values.map(b => [b.name, b]));
		const hasBranch = (name: string): boolean => branchesByName.has(name);
		const remoteNames = remotes.map(r => r.name);

		const defaultTarget = resolveBranchCleanupDefaultTarget(defaultBranch, hasBranch, remoteNames);
		const defaultTargetBranch = defaultTarget != null ? branchesByName.get(defaultTarget) : undefined;
		const defaultName = defaultTargetBranch?.remote ? defaultTargetBranch.nameWithoutRemote : defaultTarget;

		const local = branchesResult.values.filter(b => !b.remote);
		const targets = await this.getTargets(svc, local, defaultTarget, hasBranch, remoteNames);
		const { merged, ownCommits } = await this.getMergedStates(svc, local, targets, signal);

		const agentActivePaths = this.getAgentActivePaths();
		const worktreeStates = await mapBounded(worktrees, workingChangesConcurrency, async wt => ({
			worktree: wt,
			hasWorkingChanges: await this.getWorktreeHasWorkingChanges(wt, signal),
			agentActive: isWorktreeAgentActive(wt.path, agentActivePaths),
		}));
		const worktreeByBranch = new Map(
			worktreeStates
				.filter(s => s.worktree.type === 'branch')
				.map(s => [s.worktree.branch?.name ?? s.worktree.branchName, s]),
		);

		const protectedPatterns = configuration.get('branchCleanup.protectedBranches') ?? [];
		const isDefault = (branch: GitBranch): boolean =>
			defaultName != null && (branch.name === defaultName || branch.upstream?.name === defaultTarget);

		if (deep) {
			const candidates = local.filter(b => {
				if (merged.get(b.name)?.kind !== 'none') return false;
				if (b.current || isDefault(b) || isProtectedBranchName(b.name, protectedPatterns)) return false;

				const worktree = worktreeByBranch.get(b.name)?.worktree;
				return !worktree?.opened && !worktree?.isDefault;
			});
			await this.detectLandedBranches(svc, candidates, targets, branchesByName, merged, signal);
		}

		const entries: BranchCleanupBranchEntry[] = local.map(b => {
			const state = worktreeByBranch.get(b.name);
			return {
				facts: createBranchCleanupFacts(b, {
					isDefault: isDefault(b),
					protectedPatterns: protectedPatterns,
					merged: merged.get(b.name) ?? { kind: 'unknown' },
					ownCommits: ownCommits.get(b.name),
					worktree:
						state != null
							? {
									path: state.worktree.path,
									opened: state.worktree.opened,
									isDefault: state.worktree.isDefault,
									hasWorkingChanges: state.hasWorkingChanges,
									prunable: Boolean(state.worktree.prunable),
									locked: Boolean(state.worktree.locked),
									agentActive: state.agentActive,
								}
							: undefined,
				}),
				upstreamName: b.upstream?.name,
			};
		});

		const worktreeEntries: BranchCleanupWorktreeEntry[] = worktreeStates.map(s => ({
			path: s.worktree.path,
			prunable: Boolean(s.worktree.prunable),
			opened: s.worktree.opened,
			isDefault: s.worktree.isDefault,
			hasBranch: s.worktree.branch != null,
			name: s.worktree.name,
			sha: s.worktree.sha,
			hasWorkingChanges: s.hasWorkingChanges,
			agentActive: s.agentActive,
		}));

		return createBranchCleanupScan(repo.path, entries, worktreeEntries, {
			now: Date.now(),
			staleThresholdDays: configuration.get('branchCleanup.staleThresholdDays') ?? 30,
		});
	}

	private async getTargets(
		svc: GitRepositoryService,
		branches: readonly GitBranch[],
		defaultTarget: string | undefined,
		hasBranch: (name: string) => boolean,
		remoteNames: readonly string[],
	): Promise<Map<string, string>> {
		const targets = new Map<string, string>();
		await Promise.all(
			branches.map(async b => {
				const [userTarget, detectedTarget] = await Promise.all([
					svc.branches.getStoredUserMergeTargetBranchName?.(b.name),
					svc.branches.getStoredDetectedMergeTargetBranchName?.(b.name),
				]);
				const target = selectBranchCleanupTarget(
					b,
					[userTarget, detectedTarget, defaultTarget],
					hasBranch,
					remoteNames,
				);
				if (target != null) {
					targets.set(b.name, target);
				}
			}),
		);
		return targets;
	}

	private async getMergedStates(
		svc: GitRepositoryService,
		branches: readonly GitBranch[],
		targets: ReadonlyMap<string, string>,
		signal: AbortSignal | undefined,
	): Promise<{ merged: Map<string, MergedState>; ownCommits: Map<string, number> }> {
		const groups = new Map<string, GitBranch[]>();
		for (const b of branches) {
			const target = targets.get(b.name);
			if (target == null) continue;

			const group = groups.get(target);
			if (group == null) {
				groups.set(target, [b]);
			} else {
				group.push(b);
			}
		}

		const merged = new Map<string, MergedState>();
		const ownCommits = new Map<string, number>();
		await Promise.all(
			Array.from(groups, ([target, group]) =>
				this.getGroupMergedStates(svc, target, group, merged, ownCommits, signal),
			),
		);
		return { merged: merged, ownCommits: ownCommits };
	}

	private async getGroupMergedStates(
		svc: GitRepositoryService,
		target: string,
		group: readonly GitBranch[],
		merged: Map<string, MergedState>,
		ownCommits: Map<string, number>,
		signal: AbortSignal | undefined,
	): Promise<void> {
		const mergedRefs = await this.getMergedRefs(svc, target, signal);
		if (mergedRefs == null) return;

		const unmerged = group.filter(b => !mergedRefs.has(b.refName));
		let counts: Map<string, { ahead: number; behind: number }> | undefined;
		if (unmerged.length) {
			try {
				counts = await svc.branches.getAheadBehindCounts?.(
					target,
					{ refs: unmerged.map(b => b.refName) },
					signal,
				);
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;
			}
		}

		for (const b of group) {
			if (mergedRefs.has(b.refName)) {
				merged.set(b.name, { kind: 'merged', into: target });
				ownCommits.set(b.name, 0);
				continue;
			}

			merged.set(b.name, { kind: 'none' });
			const ahead = counts?.get(b.refName)?.ahead;
			if (ahead != null) {
				ownCommits.set(b.name, ahead);
			}
		}
	}

	private async getMergedRefs(
		svc: GitRepositoryService,
		target: string,
		signal: AbortSignal | undefined,
	): Promise<Set<string> | undefined> {
		try {
			return await svc.branches.getMergedBranches?.(target, undefined, signal);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	private async detectLandedBranches(
		svc: GitRepositoryService,
		candidates: readonly GitBranch[],
		targets: ReadonlyMap<string, string>,
		branchesByName: ReadonlyMap<string, GitBranch>,
		merged: Map<string, MergedState>,
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (svc.branches.getBranchMergedStatus == null) return;

		await mapBounded(candidates, mergedStatusConcurrency, async b => {
			signal?.throwIfAborted();

			const target = targets.get(b.name);
			const into = target != null ? branchesByName.get(target) : undefined;
			if (target == null || into == null) return;

			try {
				const status = await svc.branches.getBranchMergedStatus?.(b, into, signal);
				merged.set(b.name, getBranchCleanupMergedState(status, target));
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;

				merged.set(b.name, { kind: 'unknown' });
			}
		});
	}

	private async getWorktreeHasWorkingChanges(
		worktree: GitWorktree,
		signal: AbortSignal | undefined,
	): Promise<boolean | undefined> {
		if (worktree.prunable) return false;
		if (worktree.type === 'bare' || worktree.opened || worktree.isDefault) return undefined;

		try {
			return await this.container.git
				.getRepositoryService(worktree.path)
				.status.hasWorkingChanges(
					{ staged: true, unstaged: true, untracked: true, priority: 'background' },
					signal,
				);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	private getAgentActivePaths(): readonly string[] {
		return getAgentActiveWorktreePaths(this.container.agentStatus?.sessions ?? []);
	}

	private subscribeToAgentStatus(): void {
		this._agentStatusDisposable?.dispose();
		this._agentStatusDisposable = this.container.agentStatus?.onDidChange(() => this.onAgentStatusChanged());
		this.onAgentStatusChanged();
	}

	private onAgentStatusChanged(): void {
		const paths = this.getAgentActivePaths();
		if (paths.join('\0') === this._agentActivePaths.join('\0')) return;

		this._agentActivePaths = paths;
		this.invalidate();
	}

	private onConfigurationChanged(e: ConfigurationChangeEvent): void {
		if (!configuration.changed(e, 'branchCleanup')) return;

		this.invalidate();
	}

	private onRepositoryChanged(e: RepositoryChangeEvent): void {
		if (!e.changed('head', 'heads', 'remotes', 'worktrees', 'worktreeHead', 'config', 'gkConfig')) return;

		this.invalidate(e.repository.path);
	}

	private invalidate(repoPath?: string): void {
		this._epoch++;
		for (const path of this._summaries.keys()) {
			this._changedRepoPaths.add(path);
		}
		this._summaries.clear();
		if (repoPath != null) {
			this._changedRepoPaths.add(repoPath);
		}

		if (this._changedRepoPaths.size) {
			this._fireChangedDebounced();
		}
	}

	private fireChanged(): void {
		const paths = [...this._changedRepoPaths];
		this._changedRepoPaths.clear();
		for (const path of paths) {
			this._onDidChange.fire(path);
		}
	}
}
