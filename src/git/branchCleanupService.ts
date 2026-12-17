import type { ConfigurationChangeEvent, Disposable, Event } from 'vscode';
import { EventEmitter, l10n } from 'vscode';
import { BranchError } from '@gitlens/git/errors.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { RepositoryChangeEvent } from '@gitlens/git/models/repositoryChangeEvent.js';
import type { GitWorktree } from '@gitlens/git/models/worktree.js';
import type { GitCommandPriority } from '@gitlens/git/run.types.js';
import { splitRemoteBranchName } from '@gitlens/git/utils/branch.utils.js';
import type {
	BranchCleanupBranchEntry,
	BranchCleanupDeleteFacts,
	BranchCleanupDeleteFailure,
	BranchCleanupDeleteItem,
	BranchCleanupDeleteRequest,
	BranchCleanupDeleteResult,
	BranchCleanupFacts,
	BranchCleanupScan,
	BranchCleanupScanItem,
	BranchCleanupSummary,
	BranchCleanupWorktreeEntry,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import {
	createBranchCleanupFacts,
	createBranchCleanupScan,
	decideBranchCleanupDelete,
	getAgentActiveWorktreePaths,
	getBranchCleanupBranchDeleteFailure,
	getBranchCleanupMergedState,
	getBranchCleanupWorktreeDeleteFailure,
	isBranchCleanupUpstreamProtected,
	isProtectedBranchName,
	isWorktreeAgentActive,
	resolveBranchCleanupDefaultTarget,
	resolveBranchCleanupDeleteRequest,
	selectBranchCleanupTarget,
	summarizeBranchCleanupDelete,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import type { Deferrable } from '@gitlens/utils/debounce.js';
import { debounce } from '@gitlens/utils/debounce.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { arePathsEqual } from '@gitlens/utils/path.js';
import { mapBounded } from '@gitlens/utils/promise.js';
import type { Container } from '../container.js';
import { getPresentableErrorMessage } from '../errors.js';
import { configuration } from '../system/-webview/configuration.js';
import type { GitRepositoryService } from './gitRepositoryService.js';
import type { GlRepository } from './models/repository.js';

const changeDebounceMs = 1000;
const mergedStatusConcurrency = 4;
const workingChangesConcurrency = 4;
const maxScansPerRepo = 4;

type MergedState = BranchCleanupFacts['merged'];

type DefaultBranchMatcher = (branch: {
	readonly name: string;
	readonly upstream?: { readonly name: string };
}) => boolean;

type DeleteContext = {
	branchesByName: ReadonlyMap<string, GitBranch>;
	remoteNames: readonly string[];
	isDefault: DefaultBranchMatcher;
	protectedPatterns: readonly string[];
	defaultTarget: string | undefined;
};

type DeleteItemUpdate = (changes: Partial<BranchCleanupDeleteItem>) => void;

function resolveDefaultBranch(
	branchesByName: ReadonlyMap<string, GitBranch>,
	defaultBranch: string | undefined,
	remoteNames: readonly string[],
): { target: string | undefined; isDefault: DefaultBranchMatcher } {
	const target = resolveBranchCleanupDefaultTarget(defaultBranch, name => branchesByName.has(name), remoteNames);
	const targetBranch = target != null ? branchesByName.get(target) : undefined;
	const name = targetBranch?.remote ? targetBranch.nameWithoutRemote : target;
	const hasLocalDefault = name != null && branchesByName.get(name)?.remote === false;
	return {
		target: target,
		isDefault: branch =>
			name != null && (branch.name === name || (!hasLocalDefault && branch.upstream?.name === target)),
	};
}

function toWorktreeDeleteFacts(
	worktree: GitWorktree | undefined,
	hasWorkingChanges: boolean | undefined,
	reachable: boolean | undefined,
	agentActivePaths: readonly string[],
): BranchCleanupDeleteFacts['worktree'] {
	if (worktree == null) return undefined;

	return {
		branch: worktree.type === 'branch' ? (worktree.branchName ?? worktree.branch?.name) : undefined,
		opened: worktree.opened,
		isDefault: worktree.isDefault,
		locked: Boolean(worktree.locked),
		prunable: Boolean(worktree.prunable),
		reachable: reachable,
		hasWorkingChanges: hasWorkingChanges,
		agentActive: isWorktreeAgentActive(worktree.path, agentActivePaths),
	};
}

function toFailureChanges(failure: BranchCleanupDeleteFailure, ex: unknown): Partial<BranchCleanupDeleteItem> {
	return failure.status === 'failed' ? { ...failure, message: getPresentableErrorMessage(ex) } : failure;
}

export class BranchCleanupService implements Disposable {
	private readonly _onDidChange = new EventEmitter<string>();
	get onDidChange(): Event<string> {
		return this._onDidChange.event;
	}

	private readonly _onDidChangeDeleteProgress = new EventEmitter<BranchCleanupDeleteResult>();
	get onDidChangeDeleteProgress(): Event<BranchCleanupDeleteResult> {
		return this._onDidChangeDeleteProgress.event;
	}

	private readonly _disposables: Disposable[];
	private _agentStatusDisposable: Disposable | undefined;
	private _agentActivePaths: readonly string[];
	private readonly _changedRepoPaths = new Set<string>();
	private readonly _deleteResults = new Map<string, BranchCleanupDeleteResult>();
	private readonly _deletes = new Map<string, Promise<BranchCleanupDeleteResult | undefined>>();
	private _epoch = 0;
	private readonly _epochs = new Map<string, number>();
	private readonly _fireChangedDebounced: Deferrable<() => void>;
	private readonly _scans = new Map<string, BranchCleanupScan[]>();
	private readonly _summaries = new Map<string, BranchCleanupSummary>();
	private _resetEpoch = 0;

	constructor(private readonly container: Container) {
		this._fireChangedDebounced = debounce(() => this.fireChanged(), changeDebounceMs);
		this._agentActivePaths = this.getAgentActivePaths();
		this._disposables = [
			this._onDidChange,
			this._onDidChangeDeleteProgress,
			container.git.onDidChangeRepository(e => this.onRepositoryChanged(e)),
			container.git.onDidChangeRepositories(e => {
				for (const repo of e.removed) {
					this._epochs.set(repo.path, ++this._epoch);
					this._scans.delete(repo.path);
					this._summaries.delete(repo.path);
					this._deleteResults.delete(repo.path);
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
		return this._scans.get(repoPath)?.at(-1);
	}

	getLastDeleteResult(repoPath: string): BranchCleanupDeleteResult | undefined {
		return this._deleteResults.get(repoPath);
	}

	@debug({
		args: (repoPath, request) => ({
			repoPath: repoPath,
			items: request.items.length,
			deleteRemotes: request.deleteRemotes,
		}),
	})
	async delete(
		repoPath: string,
		request: BranchCleanupDeleteRequest,
		signal?: AbortSignal,
	): Promise<BranchCleanupDeleteResult | undefined> {
		const scope = getScopedLogger();

		const previous = this._deletes.get(repoPath);
		const run = (async () => {
			if (previous != null) {
				try {
					await previous;
				} catch {}
			}
			return this.runDelete(repoPath, request, signal, scope);
		})();
		this._deletes.set(repoPath, run);

		try {
			return await run;
		} finally {
			if (this._deletes.get(repoPath) === run) {
				this._deletes.delete(repoPath);
			}
		}
	}

	private async runDelete(
		repoPath: string,
		request: BranchCleanupDeleteRequest,
		signal: AbortSignal | undefined,
		scope: ScopedLogger | undefined,
	): Promise<BranchCleanupDeleteResult | undefined> {
		const repo = this.container.git.getRepository(repoPath);
		if (repo == null || !this.supports(repo)) return undefined;

		const svc = this.container.git.getRepositoryService(repo.path);
		const usedScan = this._scans.get(repoPath)?.find(s => s.scannedAt === request.scannedAt);
		const entries = resolveBranchCleanupDeleteRequest(usedScan, request);
		const items = entries.map(e => e.item);
		const startedAt = Date.now();
		let cancelled = false;

		const publish = (completedAt?: number): BranchCleanupDeleteResult => {
			const snapshot: BranchCleanupDeleteResult = {
				repoPath: repoPath,
				scannedAt: request.scannedAt,
				startedAt: startedAt,
				completedAt: completedAt,
				cancelled: cancelled,
				items: [...items],
				totals: summarizeBranchCleanupDelete(items),
			};
			this._deleteResults.set(repoPath, snapshot);
			this._onDidChangeDeleteProgress.fire(snapshot);
			return snapshot;
		};
		const updater =
			(index: number): DeleteItemUpdate =>
			changes => {
				items[index] = { ...items[index], ...changes };
				publish();
			};

		publish();

		try {
			const context = await this.getDeleteContext(svc, signal);

			const orphans: { scanned: BranchCleanupScanItem; update: DeleteItemUpdate }[] = [];
			for (let i = 0; i < entries.length; i++) {
				const { scanned } = entries[i];
				if (scanned == null) continue;
				if (scanned.type === 'worktree') {
					orphans.push({ scanned: scanned, update: updater(i) });
					continue;
				}

				signal?.throwIfAborted();
				await this.deleteBranchItem(svc, scanned, request.deleteRemotes, context, signal, updater(i));
			}

			for (const { scanned, update } of orphans) {
				signal?.throwIfAborted();
				await this.removeWorktreeRecord(svc, scanned, signal, update);
			}
		} catch (ex) {
			if (isCancellationError(ex) || signal?.aborted) {
				cancelled = true;
			} else {
				scope?.error(ex);
				const message = getPresentableErrorMessage(ex);
				for (let i = 0; i < items.length; i++) {
					if (items[i].status === 'pending' || items[i].status === 'running') {
						items[i] = { ...items[i], status: 'failed', reason: 'error', message: message };
					}
				}
			}
		}

		for (let i = 0; i < items.length; i++) {
			if (items[i].status === 'pending' || items[i].status === 'running') {
				items[i] = { ...items[i], status: 'skipped', reason: 'cancelled' };
			}
		}

		if (usedScan != null) {
			const remaining = this._scans.get(repoPath)?.filter(s => s !== usedScan);
			if (remaining?.length) {
				this._scans.set(repoPath, remaining);
			} else {
				this._scans.delete(repoPath);
			}
		}
		this.invalidate(repoPath);

		return publish(Date.now());
	}

	private async getDeleteContext(svc: GitRepositoryService, signal: AbortSignal | undefined): Promise<DeleteContext> {
		const [branchesResult, remotes, defaultBranch] = await Promise.all([
			svc.branches.getBranches(undefined, signal),
			svc.remotes.getRemotes(undefined, signal),
			svc.branches.getDefaultBranchName(undefined, { local: true }, signal),
		]);

		const branchesByName = new Map(branchesResult.values.map(b => [b.name, b]));
		const remoteNames = remotes.map(r => r.name);
		const { target, isDefault } = resolveDefaultBranch(branchesByName, defaultBranch, remoteNames);
		return {
			branchesByName: branchesByName,
			remoteNames: remoteNames,
			isDefault: isDefault,
			protectedPatterns: configuration.get('branchCleanup.protectedBranches') ?? [],
			defaultTarget: target,
		};
	}

	private async getBranchDeleteFacts(
		svc: GitRepositoryService,
		scanned: BranchCleanupScanItem,
		context: DeleteContext,
		signal: AbortSignal | undefined,
	): Promise<BranchCleanupDeleteFacts> {
		const [sha, head, worktrees] = await Promise.all([
			svc.refs.validateReference(`refs/heads/${scanned.name}`, { force: true }, signal),
			svc.branches.getCurrentHead?.(undefined, signal),
			svc.worktrees?.getWorktrees({ force: true }, signal) ?? Promise.resolve([]),
		]);

		const scannedPath = scanned.worktree?.path;
		const worktree = scannedPath != null ? worktrees.find(w => arePathsEqual(w.path, scannedPath)) : undefined;
		const hasWorkingChanges =
			worktree != null ? await this.getWorktreeHasWorkingChanges(worktree, signal, 'normal') : undefined;

		return {
			sha: sha,
			current: head?.branch === scanned.name,
			isDefault: context.isDefault(context.branchesByName.get(scanned.name) ?? { name: scanned.name }),
			protected: isProtectedBranchName(scanned.name, context.protectedPatterns),
			checkedOutPaths: worktrees
				.filter(w => w.type === 'branch' && (w.branchName ?? w.branch?.name) === scanned.name)
				.map(w => w.path),
			worktree: toWorktreeDeleteFacts(worktree, hasWorkingChanges, undefined, this.getAgentActivePaths()),
		};
	}

	private async deleteBranchItem(
		svc: GitRepositoryService,
		scanned: BranchCleanupScanItem,
		deleteRemotes: boolean,
		context: DeleteContext,
		signal: AbortSignal | undefined,
		update: DeleteItemUpdate,
	): Promise<void> {
		update({ status: 'running' });

		let decision;
		let facts: BranchCleanupDeleteFacts;
		try {
			facts = await this.getBranchDeleteFacts(svc, scanned, context, signal);
			decision = decideBranchCleanupDelete(scanned, facts);
		} catch (ex) {
			if (isCancellationError(ex) || signal?.aborted) throw ex;

			update({ status: 'failed', reason: 'error', message: getPresentableErrorMessage(ex) });
			return;
		}

		if (decision.action === 'skip') {
			update({ status: 'skipped', reason: decision.reason });
			return;
		}

		let worktreeRemoved = false;
		if (decision.removeWorktree && scanned.worktree != null) {
			try {
				if (svc.worktrees == null) throw new Error(l10n.t('Worktrees are not supported in this repository'));

				await svc.worktrees.deleteWorktree(
					scanned.worktree.path,
					{ force: decision.forceWorktree, noRemoveFallback: true },
					{ timeout: 0 },
				);
				worktreeRemoved = !(facts.worktree?.prunable ?? scanned.worktree.prunable);
			} catch (ex) {
				update(toFailureChanges(getBranchCleanupWorktreeDeleteFailure(ex), ex));
				return;
			}
		}

		if (signal?.aborted) {
			update({ status: 'skipped', reason: 'cancelled', worktreeRemoved: worktreeRemoved });
			signal.throwIfAborted();
		}

		try {
			if (svc.refs.deleteReference == null) {
				throw new Error(l10n.t('Deleting branches is not supported in this repository'));
			}

			await svc.refs.deleteReference(`refs/heads/${scanned.name}`, { expected: scanned.sha });
		} catch (ex) {
			update({
				...toFailureChanges(getBranchCleanupBranchDeleteFailure(ex), ex),
				worktreeRemoved: worktreeRemoved,
			});
			return;
		}

		let remote: BranchCleanupDeleteItem['remote'];
		if (
			deleteRemotes &&
			scanned.upstream?.state === 'tracking' &&
			!scanned.upstream.protected &&
			!scanned.upstream.local
		) {
			remote = signal?.aborted
				? { name: scanned.upstream.name, status: 'skipped', reason: 'cancelled' }
				: await this.deleteUpstream(svc, scanned, context);
		}

		update({ status: 'deleted', worktreeRemoved: worktreeRemoved, remote: remote });
		signal?.throwIfAborted();
	}

	private async deleteUpstream(
		svc: GitRepositoryService,
		scanned: BranchCleanupScanItem,
		context: DeleteContext,
	): Promise<BranchCleanupDeleteItem['remote']> {
		const { remoteNames } = context;
		const upstreamName = scanned.upstream?.name ?? '';
		if (scanned.upstream?.local) {
			return { name: upstreamName, status: 'skipped', reason: 'remoteUnverified' };
		}

		const { remote: upstreamRemote, remoteBranch: upstreamRemoteBranch } = scanned.upstream ?? {};
		if (
			isBranchCleanupUpstreamProtected(
				upstreamName,
				remoteNames,
				context.protectedPatterns,
				context.defaultTarget,
				{ remoteBranch: upstreamRemoteBranch },
			)
		) {
			return { name: upstreamName, status: 'skipped', reason: 'remoteProtected' };
		}

		const expected = scanned.upstream?.sha;
		const split: [string, string] | undefined =
			upstreamRemote != null && upstreamRemoteBranch != null
				? [upstreamRemote, upstreamRemoteBranch]
				: splitRemoteBranchName(upstreamName, remoteNames);
		if (split == null || expected == null || svc.branches.deleteRemoteBranch == null) {
			return { name: upstreamName, status: 'skipped', reason: 'remoteUnverified' };
		}

		if (expected !== scanned.sha) {
			let base;
			try {
				base = await svc.refs.getMergeBase(expected, scanned.sha);
			} catch {
				base = undefined;
			}
			if (base == null) return { name: upstreamName, status: 'skipped', reason: 'remoteUnverified' };
			if (base !== expected) return { name: upstreamName, status: 'skipped', reason: 'remoteAhead' };
		}

		const [remote, branch] = split;
		try {
			await svc.branches.deleteRemoteBranch(branch, remote, { expected: expected });
			return { name: upstreamName, status: 'deleted' };
		} catch (ex) {
			if (BranchError.is(ex, 'remoteChanged')) {
				return { name: upstreamName, status: 'skipped', reason: 'remoteChanged' };
			}

			return { name: upstreamName, status: 'failed', reason: 'error', message: getPresentableErrorMessage(ex) };
		}
	}

	private async removeWorktreeRecord(
		svc: GitRepositoryService,
		scanned: BranchCleanupScanItem,
		signal: AbortSignal | undefined,
		update: DeleteItemUpdate,
	): Promise<void> {
		const worktreesProvider = svc.worktrees;
		const path = scanned.worktree?.path;
		if (worktreesProvider == null || path == null) {
			update({ status: 'skipped', reason: 'changed' });
			return;
		}

		update({ status: 'running' });

		const isScannedWorktree = (w: GitWorktree): boolean => arePathsEqual(w.path, path);
		let decision;
		try {
			const worktree = await worktreesProvider.getWorktree(isScannedWorktree, { force: true }, signal);
			decision = decideBranchCleanupDelete(scanned, {
				sha: worktree?.sha,
				current: false,
				isDefault: false,
				protected: false,
				checkedOutPaths: [],
				worktree: toWorktreeDeleteFacts(
					worktree,
					undefined,
					await this.getWorktreeReachable(svc, worktree, signal),
					this.getAgentActivePaths(),
				),
			});
		} catch (ex) {
			if (isCancellationError(ex) || signal?.aborted) throw ex;

			update({ status: 'failed', reason: 'error', message: getPresentableErrorMessage(ex) });
			return;
		}

		if (decision.action === 'skip') {
			update({ status: 'skipped', reason: decision.reason });
			return;
		}

		try {
			await worktreesProvider.deleteWorktree(path, { noRemoveFallback: true }, { timeout: 0 });
		} catch (ex) {
			update(toFailureChanges(getBranchCleanupWorktreeDeleteFailure(ex), ex));
			return;
		}

		try {
			if ((await worktreesProvider.getWorktree(isScannedWorktree, { force: true })) == null) {
				update({ status: 'deleted', worktreeRemoved: true });
				return;
			}

			update({
				status: 'failed',
				reason: 'error',
				message: l10n.t('The worktree record is still present after pruning'),
			});
		} catch (ex) {
			update({ status: 'failed', reason: 'error', message: getPresentableErrorMessage(ex) });
		}
	}

	@debug({ args: repoPath => ({ repoPath: repoPath }) })
	async getSummary(repoPath: string, signal?: AbortSignal): Promise<BranchCleanupSummary | undefined> {
		const cached = this._summaries.get(repoPath);
		if (cached != null) return cached;

		const epoch = this.getEpoch(repoPath);
		const scan = await this.collect(repoPath, false, signal);
		if (scan == null) return undefined;

		if (epoch !== this.getEpoch(repoPath)) return scan.summary;

		const latest = this._summaries.get(repoPath);
		if (latest != null) return latest;

		this._summaries.set(repoPath, scan.summary);
		return scan.summary;
	}

	@debug({ args: repoPath => ({ repoPath: repoPath }) })
	async scan(repoPath: string, signal?: AbortSignal): Promise<BranchCleanupScan | undefined> {
		const epoch = this.getEpoch(repoPath);
		const scan = await this.collect(repoPath, true, signal);
		if (scan == null) return undefined;

		const scans = [...(this._scans.get(repoPath) ?? []), scan];
		this._scans.set(repoPath, scans.slice(-maxScansPerRepo));

		if (epoch === this.getEpoch(repoPath)) {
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
			svc.worktrees?.getWorktrees(deep ? { force: true } : undefined, signal) ?? Promise.resolve([]),
			svc.remotes.getRemotes(undefined, signal),
			svc.branches.getDefaultBranchName(undefined, { local: true }, signal),
		]);
		signal?.throwIfAborted();

		const branchesByName = new Map(branchesResult.values.map(b => [b.name, b]));
		const hasBranch = (name: string): boolean => branchesByName.has(name);
		const remoteNames = remotes.map(r => r.name);

		const { target: defaultTarget, isDefault } = resolveDefaultBranch(branchesByName, defaultBranch, remoteNames);

		const local = branchesResult.values.filter(b => !b.remote);
		const targets = await this.getTargets(svc, local, defaultTarget, hasBranch, remoteNames);
		const { merged, ownCommits } = await this.getMergedStates(svc, local, targets, branchesByName, signal);

		const agentActivePaths = this.getAgentActivePaths();
		const worktreeStates = await mapBounded(worktrees, workingChangesConcurrency, async wt => ({
			worktree: wt,
			hasWorkingChanges: await this.getWorktreeHasWorkingChanges(wt, signal),
			reachable: await this.getWorktreeReachable(svc, wt, signal),
			agentActive: isWorktreeAgentActive(wt.path, agentActivePaths),
		}));
		const worktreeByBranch = new Map(
			worktreeStates
				.filter(s => s.worktree.type === 'branch')
				.map(s => [s.worktree.branch?.name ?? s.worktree.branchName, s]),
		);

		const protectedPatterns = configuration.get('branchCleanup.protectedBranches') ?? [];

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
			const target = targets.get(b.name);
			return {
				facts: createBranchCleanupFacts(b, {
					isDefault: isDefault(b),
					protectedPatterns: protectedPatterns,
					merged: merged.get(b.name) ?? { kind: 'unknown' },
					mergeTargetSha: target != null ? branchesByName.get(target)?.sha : undefined,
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
				upstreamSha: b.upstream != null ? branchesByName.get(b.upstream.name)?.sha : undefined,
				upstreamProtected:
					b.upstream != null &&
					isBranchCleanupUpstreamProtected(b.upstream.name, remoteNames, protectedPatterns, defaultTarget, {
						remoteBranch: b.upstream.remoteBranch,
						local: b.upstream.local,
					}),
				upstreamRemote: b.upstream?.remote,
				upstreamRemoteBranch: b.upstream?.remoteBranch,
				upstreamLocal: b.upstream?.local ? true : undefined,
			};
		});

		const worktreeEntries: BranchCleanupWorktreeEntry[] = worktreeStates.map(s => ({
			path: s.worktree.path,
			prunable: Boolean(s.worktree.prunable),
			locked: Boolean(s.worktree.locked),
			opened: s.worktree.opened,
			isDefault: s.worktree.isDefault,
			hasBranch: s.worktree.type === 'branch',
			reachable: s.reachable,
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
					defaultTarget,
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
		branchesByName: ReadonlyMap<string, GitBranch>,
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
				this.getGroupMergedStates(
					svc,
					target,
					branchesByName.get(target)?.refName ?? target,
					group,
					merged,
					ownCommits,
					signal,
				),
			),
		);
		return { merged: merged, ownCommits: ownCommits };
	}

	private async getGroupMergedStates(
		svc: GitRepositoryService,
		target: string,
		targetRef: string,
		group: readonly GitBranch[],
		merged: Map<string, MergedState>,
		ownCommits: Map<string, number>,
		signal: AbortSignal | undefined,
	): Promise<void> {
		const mergedRefs = await this.getMergedRefs(svc, targetRef, signal);
		if (mergedRefs == null) return;

		const unmerged = group.filter(b => !mergedRefs.has(b.refName));
		let counts: Map<string, { ahead: number; behind: number }> | undefined;
		if (unmerged.length) {
			try {
				counts = await svc.branches.getAheadBehindCounts?.(
					targetRef,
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
		targetRef: string,
		signal: AbortSignal | undefined,
	): Promise<Set<string> | undefined> {
		try {
			return await svc.branches.getMergedBranches?.(targetRef, undefined, signal);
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
		priority: GitCommandPriority = 'background',
	): Promise<boolean | undefined> {
		if (worktree.prunable) return false;
		if (worktree.type === 'bare' || worktree.opened || worktree.isDefault) return undefined;

		try {
			return await this.container.git
				.getRepositoryService(worktree.path)
				.status.hasWorkingChanges(
					{ staged: true, unstaged: true, untracked: true, priority: priority },
					signal,
				);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			return undefined;
		}
	}

	private async getWorktreeReachable(
		svc: GitRepositoryService,
		worktree: GitWorktree | undefined,
		signal: AbortSignal | undefined,
	): Promise<boolean | undefined> {
		if (!worktree?.prunable || worktree.type === 'branch' || !worktree.sha) return undefined;

		try {
			return await svc.refs.isReachableFromRefs?.(worktree.sha, signal);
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

	private getEpoch(repoPath: string): number {
		return this._epochs.get(repoPath) ?? this._resetEpoch;
	}

	private invalidate(repoPath?: string): void {
		if (repoPath != null) {
			this._epochs.set(repoPath, ++this._epoch);
			this._summaries.delete(repoPath);
			this._changedRepoPaths.add(repoPath);
		} else {
			this._resetEpoch = ++this._epoch;
			this._epochs.clear();
			for (const path of this._summaries.keys()) {
				this._changedRepoPaths.add(path);
			}
			this._summaries.clear();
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
