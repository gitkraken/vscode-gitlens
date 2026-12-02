/**
 * Repository service — per-repo operations for webviews.
 *
 * Handles all operations scoped to a specific repository:
 * - Commit, branch, and signature queries
 * - WIP/working tree queries
 * - Git actions (stage, unstage, fetch, push, pull, publish, switchBranch)
 * - Per-repo change events (working tree FS changes, filtered repository changes)
 */

import { Disposable, FileSystemError, l10n, Uri, window, workspace } from 'vscode';
import type { MessageItem } from 'vscode';
import { getSquashSequenceEditor } from '@env/git/squashEditor.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import { GitCommit } from '@gitlens/git/models/commit.js';
import type { GitFileChange, GitFileChangeShape } from '@gitlens/git/models/fileChange.js';
import type { GitFileConflictStatus } from '@gitlens/git/models/fileStatus.js';
import type { GitReference } from '@gitlens/git/models/reference.js';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import { repositoryChanges } from '@gitlens/git/models/repository.js';
import type { CommitSignature } from '@gitlens/git/models/signature.js';
import type { GitStatusFile } from '@gitlens/git/models/statusFile.js';
import type { GitCommitReachability } from '@gitlens/git/providers/commits.js';
import { canStageCurrent, canStageIncoming } from '@gitlens/git/utils/conflictResolution.utils.js';
import { isConflictStatus } from '@gitlens/git/utils/fileStatus.utils.js';
import {
	getConflictCurrentRef,
	getConflictIncomingRef,
	resolveConflictFilePaths,
} from '@gitlens/git/utils/pausedOperationStatus.utils.js';
import { createRevisionRange, isSha } from '@gitlens/git/utils/revision.utils.js';
import { getNumericFormat } from '@gitlens/utils/date.js';
import { Logger } from '@gitlens/utils/logger.js';
import { LruMap } from '@gitlens/utils/lruMap.js';
import { normalizePath } from '@gitlens/utils/path.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import { getAvatarUri } from '../../../avatars.js';
import type { DiffWithCommandArgs } from '../../../commands/diffWith.js';
import type { Source } from '../../../constants.telemetry.js';
import type { Container } from '../../../container.js';
import { getPresentableErrorMessage, ProviderNotSupportedError } from '../../../errors.js';
import type { FeatureAccess, PlusFeatures } from '../../../features.js';
import * as BranchActions from '../../../git/actions/branch.js';
import * as RepoActions from '../../../git/actions/repository.js';
import * as StagingActions from '../../../git/actions/staging.js';
import * as StashActions from '../../../git/actions/stash.js';
import { GitUri } from '../../../git/gitUri.js';
import {
	getCommitAuthorAvatarUri,
	getCommitCommitterAvatarUri,
	getCommitSignature,
	isCommitPushed,
} from '../../../git/utils/-webview/commit.utils.js';
import {
	resolveAllConflicts as resolveAllConflictsHelper,
	stageConflictResolution as stageConflictResolutionHelper,
} from '../../../git/utils/-webview/conflictResolution.utils.js';
import { countConflictMarkers } from '../../../git/utils/-webview/mergeConflicts.utils.js';
import { getReferenceFromBranch } from '../../../git/utils/-webview/reference.utils.js';
import { getReachableWorktrees } from '../../../git/utils/-webview/worktree.utils.js';
import { executeCommand, executeCoreCommand } from '../../../system/-webview/command.js';
import { serialize } from '../../../system/serialize.js';
import type { EventRegistration, EventVisibilityBuffer, SubscriptionTracker } from '../eventVisibilityBuffer.js';
import { bufferEventHandler, toEventNotifier, trackRpcRegistration } from '../eventVisibilityBuffer.js';
import type { ClassifiedCommitFailure, CommitResult } from './commitFailure.js';
import { buildCommitOutputPreview, classifyCommitFailure } from './commitFailure.js';
import { classifyFilesForDiscard, discardOneWith } from './discard.utils.js';
import { createRepositoryChangeAggregator } from './repositoryChangeAggregator.js';
import type {
	CommitAvatarsShape,
	CommitSignatureShape,
	ConflictDetails,
	ConflictDetailsCommit,
	ConflictDetailsSide,
	RepositoryChangeEventData,
	SerializedGitBranch,
	SerializedGitCommit,
	SerializedGitFileChange,
	Unsubscribe,
	WipStatus,
	WipSummary,
} from './types.js';

export class RepositoryService {
	readonly #workingChangedRegistrations = new Set<EventRegistration>();
	readonly #repositoryChangedRegistrations = new Set<EventRegistration>();
	readonly #orWorktreeChangedRegistrations = new Set<EventRegistration>();

	constructor(
		private readonly container: Container,
		private readonly buffer: EventVisibilityBuffer | undefined,
		private readonly tracker?: SubscriptionTracker,
	) {}

	// ============================================================
	// Per-repo Events
	// ============================================================

	/**
	 * Watch a repository for working tree file changes (saves, creates, deletes).
	 * Git-level changes (index, head) come via `onRepositoryChanged` instead.
	 * Pure signal — the repoPath is known from the subscription parameter.
	 * @param repoPath - Repository to watch
	 * @param callback - Called when working tree files change
	 * @returns Unsubscribe function that stops watching
	 */
	onRepositoryWorkingChanged(repoPath: string, callback: () => void): Unsubscribe {
		const repo = this.container.git.getRepository(repoPath);
		if (repo == null) return () => {};

		const pendingKey = Symbol(`repositoryWorking:${repoPath}`);
		const buffered = bufferEventHandler<undefined>(this.buffer, pendingKey, callback, 'signal', undefined);
		return trackRpcRegistration(this.#workingChangedRegistrations, this.tracker, () => {
			const disposable = Disposable.from(
				repo.watchWorkingTree(1000),
				repo.onDidChangeWorkingTree(() => buffered(undefined)),
			);
			return () => {
				this.buffer?.removePending(pendingKey);
				disposable.dispose();
			};
		});
	}

	/**
	 * Fired when a specific repository changes (branches, commits, etc.).
	 * Filtered to only fire for the specified repo.
	 * When gated (hidden webview), changes are aggregated and
	 * replayed on visibility restore with the union of all change types.
	 * @param repoPath - Repository to watch for changes
	 * @param callback - Called with change event data
	 * @returns Unsubscribe function that stops watching
	 */
	onRepositoryChanged(repoPath: string, callback: (data: RepositoryChangeEventData) => void): Unsubscribe {
		const pendingKey = Symbol(`repositoryChanged:${repoPath}`);
		const notifier = toEventNotifier(callback);
		const aggregator = createRepositoryChangeAggregator(this.buffer, pendingKey, notifier);

		return trackRpcRegistration(this.#repositoryChangedRegistrations, this.tracker, () => {
			const disposable = this.container.git.onDidChangeRepository(e => {
				if (e.repository.path !== repoPath) return;

				aggregator.record({
					repoPath: e.repository.path,
					repoUri: e.repository.uri.toString(),
					changes: extractRepositoryChanges(e),
				});
			});
			return () => {
				aggregator.dispose();
				disposable.dispose();
			};
		});
	}

	/**
	 * Like {@link onRepositoryChanged} + {@link onRepositoryWorkingChanged} combined into a
	 * single signal, but works for a path that ISN'T a registered/opened `Repository` — e.g. a
	 * secondary worktree GitLens hasn't surfaced, where no `GlRepository` instance exists so
	 * `getRepository` returns `undefined` and both of the above silently no-op. Routes through
	 * `GitRepositoryService.watch()`, which watches by path + git dir directly rather than
	 * depending on a `GlRepository` model's watch lease (see that method's doc comment).
	 * @param repoPath - Repository or worktree path to watch
	 * @param callback - Called on index/head/heads structural changes or working-tree file edits
	 * @returns Unsubscribe function that stops watching
	 */
	async onRepositoryOrWorktreeChanged(repoPath: string, callback: () => void): Promise<Unsubscribe> {
		const epoch = this.tracker?.epoch;
		// Read synchronously, before the await below — only reliable at the top of the dispatch.
		// Carried through to `trackRpcRegistration` below, which re-checks it immediately before
		// attaching (see that helper's doc comment) — this method must NOT re-read `callerSession`
		// itself after the await, since by then it no longer reliably names this caller.
		const session = this.tracker?.callerSession;
		// Makes this acquisition visible to a validation landing before `trackRpcRegistration` below —
		// without it, a validation superseding `session` while nothing is tracked yet for it would
		// have no way to tombstone it. The one-shot handle is released in the `finally` so EVERY
		// exit path — attach, abandon, or a `watch()` rejection — clears it, and only after
		// `trackRpcRegistration` has run its released-session check.
		const unreserve = this.tracker?.reserveSession(session);
		try {
			const watcher = await this.container.git.getRepositoryService(repoPath).watch();
			if (watcher == null) return () => {};

			// The tracker was reset (RPC reconnect) while the watch acquisition was in flight — an
			// epoch change. Tracking the watcher now would leak it until the NEXT reset and
			// double-deliver alongside the current generation's re-subscription; dispose instead.
			// Session invalidation (superseded at validation, or rejected as a straggler) while the
			// watch was in flight is handled centrally by `trackRpcRegistration`, via `session` below.
			if (this.tracker != null && this.tracker.epoch !== epoch) {
				watcher.dispose();
				return () => {};
			}

			const pendingKey = Symbol(`repositoryOrWorktreeChanged:${repoPath}`);
			const buffered = bufferEventHandler<undefined>(this.buffer, pendingKey, callback, 'signal', undefined);
			return await trackRpcRegistration(
				this.#orWorktreeChangedRegistrations,
				this.tracker,
				() => {
					const disposable = Disposable.from(
						watcher,
						watcher.onDidChange(e => {
							if (e.changed('index', 'head', 'heads')) {
								buffered(undefined);
							}
						}),
						watcher.onDidChangeWorkingTree(() => buffered(undefined)),
					);
					return () => {
						this.buffer?.removePending(pendingKey);
						disposable.dispose();
					};
				},
				session,
			);
		} finally {
			unreserve?.();
		}
	}

	// ============================================================
	// Commit & Branch Queries
	// ============================================================

	async getCommit(repoPath: string, sha: string): Promise<SerializedGitCommit | undefined> {
		const commit = await this.container.git.getRepositoryService(repoPath).commits.getCommit(sha);
		return commit != null ? serializeCommit(commit) : undefined;
	}

	async getCommitFiles(repoPath: string, sha: string): Promise<SerializedGitFileChange[]> {
		const commit = await this.container.git.getRepositoryService(repoPath).commits.getCommit(sha);
		if (commit == null) return [];

		await GitCommit.ensureFullDetails(commit);
		const files = commit.fileset?.files;
		if (files == null || files.length === 0) return [];
		return files.map(serializeFileChange);
	}

	async getBranch(repoPath: string, name: string): Promise<SerializedGitBranch | undefined> {
		const branch = await this.container.git.getRepositoryService(repoPath).branches.getBranch(name);
		return branch != null ? serializeBranch(branch) : undefined;
	}

	async getCurrentBranch(repoPath: string): Promise<SerializedGitBranch | undefined> {
		const branch = await this.container.git.getRepositoryService(repoPath).branches.getBranch();
		return branch != null ? serializeBranch(branch) : undefined;
	}

	async getCommitReachability(
		repoPath: string,
		sha: string,
		signal?: AbortSignal,
	): Promise<GitCommitReachability | undefined> {
		return this.container.git.getRepositoryService(repoPath).commits.getCommitReachability?.(sha, signal);
	}

	async getCommitSignature(
		repoPath: string,
		sha: string,
		signal?: AbortSignal,
	): Promise<CommitSignatureShape | undefined> {
		signal?.throwIfAborted();
		const signature = await getCommitSignature(repoPath, sha);
		signal?.throwIfAborted();
		return signature != null ? serializeSignature(signature) : undefined;
	}

	/**
	 * Resolves a commit's provider avatars. Deliberately off the critical path: on a cold cache in a repo
	 * with remotes this hits the remote provider (a network fetch), so the core commit payload ships a
	 * synchronous cached-or-gravatar avatar and the details panels upgrade to this when it lands.
	 *
	 * Resolves from the commit rather than from bare emails so the integration-supplied `avatarUrl` still
	 * wins (`getCommitAuthorAvatarUri` short-circuits on it) — resolving by email alone would downgrade a
	 * GitHub-provider avatar to a gravatar, since `getAvatarUri` always falls back rather than returning
	 * nothing.
	 */
	async getCommitAvatars(
		repoPath: string,
		sha: string,
		signal?: AbortSignal,
	): Promise<CommitAvatarsShape | undefined> {
		signal?.throwIfAborted();

		const commit = await this.container.git.getRepositoryService(repoPath).commits.getCommit(sha, signal);
		signal?.throwIfAborted();
		if (commit == null) return undefined;

		const hasDistinctCommitter = commit.committer.email != null && commit.committer.email !== commit.author.email;
		const [authorResult, committerResult] = await Promise.allSettled([
			getCommitAuthorAvatarUri(commit, { size: 32 }),
			hasDistinctCommitter ? getCommitCommitterAvatarUri(commit, { size: 32 }) : Promise.resolve(undefined),
		]);
		signal?.throwIfAborted();

		return {
			author: getSettledValue(authorResult)?.toString(true),
			committer: hasDistinctCommitter ? getSettledValue(committerResult)?.toString(true) : undefined,
		};
	}

	/**
	 * Whether the commit is reachable from a sibling worktree (i.e. its files have a working copy
	 * elsewhere). Gates the "(Worktree)" file actions in the details panels.
	 */
	async getReachableFromOtherWorktrees(repoPath: string, sha: string, signal?: AbortSignal): Promise<boolean> {
		signal?.throwIfAborted();

		const worktrees = await this.container.git
			.getRepository(repoPath)
			?.git.worktrees?.getWorktrees(undefined, signal);
		signal?.throwIfAborted();
		if (worktrees == null || worktrees.length <= 1) return false;

		// `repoPath` MUST be part of the key: `getWorktrees` is family-wide, so every worktree in a family
		// sees the same list, but the answer excludes the worktree AT `repoPath` — two repos in one family
		// would otherwise collide on one key and be served each other's answer. Beyond that the answer can
		// only change when a worktree's HEAD moves, so key on those too.
		const key = `${repoPath}:${sha}:${worktrees.map(w => w.sha ?? '').join(',')}`;
		const cached = this._reachableFromOtherWorktreesCache.get(key);
		if (cached != null) return cached;

		const reachable = (await getReachableWorktrees(this.container, repoPath, sha, signal)).length > 0;
		// Check for abort BEFORE caching: an aborted run resolves to an empty list (the per-worktree checks
		// are `allSettled`, so a cancelled check is indistinguishable from "not an ancestor"), and caching
		// that would persist a phantom `false` for the rest of the session.
		signal?.throwIfAborted();
		this._reachableFromOtherWorktreesCache.set(key, reachable);
		return reachable;
	}

	private readonly _reachableFromOtherWorktreesCache = new LruMap<string, boolean>(100);

	async getFeatureAccess(feature: PlusFeatures, repoUri?: string): Promise<FeatureAccess> {
		const access =
			repoUri != null
				? await this.container.git.access(feature, Uri.parse(repoUri))
				: await this.container.git.access(feature);
		return serialize(access);
	}

	async hasRemotes(repoPath: string): Promise<boolean> {
		const remotes = await this.container.git.getRepositoryService(repoPath).remotes.getRemotes();
		return remotes.length > 0;
	}

	// ============================================================
	// Git Actions
	// ============================================================

	/**
	 * Stage a file. When the file is conflicted and still contains conflict markers, prompts
	 * the user before staging so they don't accidentally commit unresolved markers.
	 */
	async stageFile(file: GitFileChangeShape): Promise<void> {
		if (isConflictStatus(file.status)) {
			const uri = Uri.joinPath(Uri.file(file.repoPath), file.path);
			const markers = await countConflictMarkers(uri);
			if (markers > 0 && !(await this.confirmStageWithConflictMarkers(uri, file.path, markers))) {
				return;
			}
		}

		const svc = this.container.git.getRepositoryService(file.repoPath);
		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.stageFile(file.path, runOptions);
			},
			{ rethrow: true },
		);
	}

	/**
	 * Unstage a file.
	 */
	async unstageFile(file: GitFileChangeShape): Promise<void> {
		const svc = this.container.git.getRepositoryService(file.repoPath);
		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.unstageFile(file.path, runOptions);
			},
			{ rethrow: true },
		);
	}

	/**
	 * Stage a set of files in ONE atomic `git add` (multi-select). Using the batch rather than N
	 * concurrent {@link stageFile} calls avoids `.git/index.lock` contention that would silently leave
	 * some files unstaged. All files are assumed to share a repo (the file tree is per-repo).
	 */
	async stageFiles(files: GitFileChangeShape[]): Promise<void> {
		if (!files.length) return;

		const svc = this.container.git.getRepositoryService(files[0].repoPath);
		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.stageFiles(
					files.map(f => f.path),
					undefined,
					runOptions,
				);
			},
			{ rethrow: true },
		);
	}

	/**
	 * Unstage a set of files in ONE atomic `git reset` (multi-select) — see {@link stageFiles} for why
	 * the batch is used instead of N concurrent {@link unstageFile} calls.
	 */
	async unstageFiles(files: GitFileChangeShape[]): Promise<void> {
		if (!files.length) return;

		const svc = this.container.git.getRepositoryService(files[0].repoPath);
		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.unstageFiles(
					files.map(f => f.path),
					runOptions,
				);
			},
			{ rethrow: true },
		);
	}

	// Stash the working-tree changes of a single file (or set). Routes through the shared stash-push
	// action (its confirm/message wizard), `includeUntracked` so a new file can be stashed too.
	async stashFile(file: GitFileChangeShape): Promise<void> {
		await StashActions.push(file.repoPath, [Uri.joinPath(Uri.file(file.repoPath), file.path)], undefined, true);
	}

	async stashFiles(files: GitFileChangeShape[]): Promise<void> {
		if (!files.length) return;

		const uris = files.map(f => Uri.joinPath(Uri.file(f.repoPath), f.path));
		await StashActions.push(files[0].repoPath, uris, undefined, true);
	}

	/**
	 * Open the rebase-editor-style conflict changes diff for a paused-operation conflicted file.
	 * `side='current'` shows the user's working-tree side vs the merge-base; `side='incoming'`
	 * shows the incoming (theirs) side vs the merge-base.
	 */
	async openConflictChanges(file: GitFileChangeShape, side: 'current' | 'incoming'): Promise<void> {
		const normalizedPath = normalizePath(file.path);
		const svc = this.container.git.getRepositoryService(file.repoPath);
		const pausedStatus = await svc.pausedOps?.getPausedOperationStatus?.();
		if (pausedStatus?.mergeBase == null) {
			Logger.warn('openConflictChanges: paused-operation status or merge-base unavailable');
			void window.showWarningMessage(l10n.t('Unable to open conflict changes — operation status unavailable'));
			return;
		}

		const incomingRef = getConflictIncomingRef(pausedStatus) ?? pausedStatus.HEAD.ref;
		const mergeBase = pausedStatus.mergeBase;

		// Resolve rename-aware paths (mirrors mergeConflictFileNode.ts pattern)
		const [currentFilesResult, incomingFilesResult] = await Promise.allSettled([
			svc.diff.getDiffStatus(mergeBase, 'HEAD', { renameLimit: 0 }),
			svc.diff.getDiffStatus(mergeBase, incomingRef, { renameLimit: 0 }),
		]);
		const currentFiles = getSettledValue(currentFilesResult);
		const incomingFiles = getSettledValue(incomingFilesResult);

		let lhsPath: string;
		let rhsPath: string;
		if (side === 'current') {
			({ lhsPath, rhsPath } = resolveConflictFilePaths(currentFiles, incomingFiles, normalizedPath));
		} else {
			// Swap: when viewing incoming changes, "my side" is the incoming ref
			({ lhsPath, rhsPath } = resolveConflictFilePaths(incomingFiles, currentFiles, normalizedPath));
		}

		const ref = side === 'current' ? 'HEAD' : incomingRef;

		await executeCommand<DiffWithCommandArgs>('gitlens.diffWith', {
			lhs: {
				sha: mergeBase,
				uri: GitUri.fromFile(lhsPath, file.repoPath, mergeBase),
				title: l10n.t('{0} (merge-base)', lhsPath),
			},
			rhs: {
				sha: ref,
				uri: GitUri.fromFile(rhsPath, file.repoPath, ref),
				title: side === 'current' ? l10n.t('{0} (current)', rhsPath) : l10n.t('{0} (incoming)', rhsPath),
			},
			repoPath: file.repoPath,
			showOptions: { preserveFocus: false, preview: true },
		});
	}

	/**
	 * Per-side details for the graph WIP Conflict Details sheet: for each side (current/incoming) the
	 * ref, a display label, and the commits that changed the file from the merge-base to that side's
	 * ref. Mirrors the tree-view `MergeConflictChangesNode` log logic. `status` is the file's two-char
	 * conflict status, used to gate the stage-current/incoming affordances.
	 */
	async getConflictDetails(repoPath: string, filePath: string, status: string): Promise<ConflictDetails | undefined> {
		const normalizedPath = normalizePath(filePath);
		const svc = this.container.git.getRepositoryService(repoPath);
		const pausedStatus = await svc.pausedOps?.getPausedOperationStatus?.();
		if (pausedStatus == null) {
			Logger.warn('getConflictDetails: paused-operation status unavailable');
			return undefined;
		}

		const mergeBase = pausedStatus.mergeBase;
		const incomingRef = getConflictIncomingRef(pausedStatus) ?? pausedStatus.HEAD.ref;

		// Rename-aware path per side (mirrors openConflictChanges / mergeConflictFileNode).
		let currentPath = normalizedPath;
		let incomingPath = normalizedPath;
		if (mergeBase != null) {
			const [currentFilesResult, incomingFilesResult] = await Promise.allSettled([
				svc.diff.getDiffStatus(mergeBase, 'HEAD', { renameLimit: 0 }),
				svc.diff.getDiffStatus(mergeBase, incomingRef, { renameLimit: 0 }),
			]);
			const currentFiles = getSettledValue(currentFilesResult);
			const incomingFiles = getSettledValue(incomingFilesResult);
			currentPath = resolveConflictFilePaths(currentFiles, incomingFiles, normalizedPath).rhsPath;
			incomingPath = resolveConflictFilePaths(incomingFiles, currentFiles, normalizedPath).rhsPath;
		}

		const buildSide = async (
			path: string,
			ref: string,
			display: GitReference | undefined,
		): Promise<ConflictDetailsSide> => {
			let commits: ConflictDetailsCommit[] = [];
			if (mergeBase != null) {
				const log = await svc.commits.getLogForPath(path, createRevisionRange(mergeBase, ref, '..'), {
					isFolder: false,
					renames: true,
				});
				if (log?.commits != null) {
					commits = Array.from(log.commits.values(), c => {
						const committerEmail = c.committer?.email;
						// Distinct committer = different name OR email (mirrors gl-commit-author.hasDistinctCommitter).
						const hasDistinctCommitter =
							(c.committer?.name != null && c.committer.name !== c.author.name) ||
							(committerEmail != null && committerEmail.toLowerCase() !== c.author.email?.toLowerCase());
						return {
							sha: c.sha,
							shortSha: c.shortSha,
							message: c.message ?? c.summary,
							author: c.author.name,
							authorEmail: c.author.email,
							avatarUrl: getAvatarUri(c.author.email, undefined, { size: 32 }).toString(),
							committerAvatarUrl: hasDistinctCommitter
								? getAvatarUri(committerEmail, undefined, { size: 32 }).toString()
								: undefined,
							committerName: hasDistinctCommitter ? c.committer?.name : undefined,
							committerEmail: hasDistinctCommitter ? committerEmail : undefined,
							committerDate: hasDistinctCommitter ? c.committer?.date?.getTime() : undefined,
							date: c.author.date.getTime(),
						};
					});
				}
			}
			const refKind: 'branch' | 'commit' = display?.refType === 'branch' ? 'branch' : 'commit';
			const refName = display == null ? ref : refKind === 'branch' ? display.name : display.ref;
			return { ref: ref, refKind: refKind, refName: refName, commits: commits };
		};

		const [current, incoming] = await Promise.all([
			buildSide(currentPath, 'HEAD', getConflictCurrentRef(pausedStatus)),
			buildSide(incomingPath, incomingRef, pausedStatus.incoming),
		]);

		// The generic single-char 'U' carries no side semantics, so it can't be staged per-side.
		const conflictStatus =
			status !== 'U' && isConflictStatus(status) ? (status as GitFileConflictStatus) : undefined;

		return {
			path: normalizedPath,
			status: status,
			hasMergeBase: mergeBase != null,
			canStageCurrent: conflictStatus != null ? canStageCurrent(conflictStatus) : false,
			canStageIncoming: conflictStatus != null ? canStageIncoming(conflictStatus) : false,
			current: current,
			incoming: incoming,
		};
	}

	/**
	 * Stage all working tree changes. When any conflicted file still contains conflict markers,
	 * prompts the user once before staging the batch.
	 */
	async stageAll(repoPath: string): Promise<void> {
		const svc = this.container.git.getRepositoryService(repoPath);
		const status = await svc.status.getStatus();
		if (status?.hasConflicts) {
			const conflictedPaths = status.files.filter(f => isConflictStatus(f.status)).map(f => f.path);
			if (conflictedPaths.length > 0) {
				const counts = await Promise.allSettled(
					conflictedPaths.map(p => countConflictMarkers(Uri.joinPath(Uri.file(repoPath), p))),
				);
				const filesWithMarkers = conflictedPaths.filter((_, i) => (getSettledValue(counts[i]) ?? 0) > 0).length;
				if (filesWithMarkers > 0 && !(await this.confirmStageAllWithConflictMarkers(filesWithMarkers))) {
					return;
				}
			}
		}

		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.stageAll(runOptions);
			},
			{ rethrow: true },
		);
	}

	private async confirmStageWithConflictMarkers(uri: Uri, path: string, markers: number): Promise<boolean> {
		const stage = l10n.t('Stage Anyway');
		const open = l10n.t('Open File');
		const choice = await window.showWarningMessage(
			formatPlural(
				l10n.t(
					'{1, plural, one{"{0}" still contains {1} unresolved conflict marker. Staging will commit them as-is.} other{"{0}" still contains {1} unresolved conflict markers. Staging will commit them as-is.}}',
				),
				[path, markers],
			),
			{ modal: true },
			stage,
			open,
		);
		if (choice === open) {
			await executeCoreCommand('vscode.open', uri);
			return false;
		}
		return choice === stage;
	}

	private async confirmStageAllWithConflictMarkers(fileCount: number): Promise<boolean> {
		const stage = l10n.t('Stage All Anyway');
		const choice = await window.showWarningMessage(
			formatPlural(
				l10n.t(
					'{0, plural, one{{0} file still contains unresolved conflict markers. Staging will commit them as-is.} other{{0} files still contain unresolved conflict markers. Staging will commit them as-is.}}',
				),
				[fileCount],
			),
			{ modal: true },
			stage,
		);
		return choice === stage;
	}

	/**
	 * Resolve a single conflicted file by taking either the current (HEAD/ours) or incoming
	 * (theirs) side, then stage it. Operation-agnostic — works for any paused operation type
	 * (rebase, merge, cherry-pick, revert).
	 */
	async stageConflictResolution(
		file: GitFileChangeShape & { status: GitFileConflictStatus },
		resolution: 'current' | 'incoming',
	): Promise<void> {
		await stageConflictResolutionHelper(this.container, file, resolution);
	}

	/**
	 * Resolve every conflicted file at once by staging the requested side. Currently scoped to
	 * paused rebases.
	 */
	async resolveAllConflicts(repoPath: string, resolution: 'current' | 'incoming'): Promise<void> {
		await resolveAllConflictsHelper(this.container, repoPath, resolution);
	}

	/**
	 * Unstage all staged changes.
	 */
	async unstageAll(repoPath: string): Promise<void> {
		const svc = this.container.git.getRepositoryService(repoPath);
		await StagingActions.runStagingAction(
			async runOptions => {
				await svc.staging?.unstageAll(runOptions);
			},
			{ rethrow: true },
		);
	}

	async discardFile(file: GitFileChangeShape): Promise<void> {
		try {
			const svc = this.container.git.getRepositoryService(file.repoPath);

			// Authoritative re-read — the wire snapshot can be stale by the time the user confirms,
			// and mis-detecting `mixed` is the difference between preserving and nuking staged content.
			// Scoped to this one path (git pathspec) so a per-file discard doesn't pay for a full
			// working-tree status scan. A provider without the op can't be classified at all (mixed
			// vs not decides whether staged content survives), so fail as unsupported rather than
			// reporting the file as having no changes.
			if (svc.status.getStatusForFile == null) throw new ProviderNotSupportedError(svc.provider.name);

			const fresh = await svc.status.getStatusForFile(file.path);

			// File vanished from status between snapshot and click (committed/unstaged elsewhere) —
			// bail rather than apply the destructive op against stale wire data: the user's intent
			// no longer maps onto a current state we can reason about.
			if (fresh == null) {
				Logger.warn(`Discard skipped for "${file.path}": file is no longer in working-tree status.`);
				void window.showWarningMessage(l10n.t('"{0}" no longer has changes to discard.', file.path));
				return;
			}

			const confirmed = await this.confirmDiscardChanges(file.path, fresh.mixed);
			if (!confirmed) return;

			await this.discardOne(svc, fresh);
		} catch (ex) {
			Logger.error(ex, 'Failed to discard changes');
			void window.showErrorMessage(
				l10n.t('Failed to discard changes in "{0}": {1}', file.path, getPresentableErrorMessage(ex)),
			);
			throw ex;
		}
	}

	/**
	 * Discards a single file's working-tree changes per its status — the destructive core shared by
	 * per-file ({@link discardFile}) and bulk-staged ({@link discardStagedFiles}) discard. Throws on
	 * failure and shows no UI; the caller owns confirmation and error presentation.
	 *
	 * Takes the authoritative {@link GitStatusFile} (a freshly-read status entry) and branches off it
	 * exclusively — never a stale wire snapshot — so mixed-detection AND status/rename classification
	 * see the same current state.
	 *
	 * - **Mixed** (staged + unstaged): trash the working-tree copy, then restore the working tree
	 *   from the INDEX — drops the unstaged delta, preserves the staged portion (a second discard,
	 *   now non-mixed, fully reverts).
	 * - **Untracked / staged-added**: trash only — the file isn't in HEAD, so there's nothing to
	 *   restore (and no provider-ops requirement).
	 * - **Everything else** (modified, deleted, renamed/copied): trash + unstage, then restore from
	 *   HEAD (resets index and working tree). R/C target the original path.
	 */
	private discardOne(svc: ReturnType<Container['git']['getRepositoryService']>, file: GitStatusFile): Promise<void> {
		// Orchestration lives in `discardOneWith` (testable against a real repo without the Container);
		// here we just bind the git side-effects to the per-repo service.
		return discardOneWith(
			{
				canRestore: svc.ops?.restore != null,
				providerName: svc.provider.name,
				moveToTrash: uri => this.moveToTrash(uri),
				unstage: async path => {
					await svc.staging?.unstageFile(path, StagingActions.stagingRunOptions);
				},
				restore: (path, options) => svc.ops!.restore(path, options, StagingActions.stagingRunOptions),
			},
			file,
		);
	}

	async discardUnstagedFiles(repoPath: string): Promise<void> {
		try {
			const svc = this.container.git.getRepositoryService(repoPath);
			const status = await svc.status.getStatus();
			if (status == null) return;

			// Single-pass classification: every file with working-tree changes (purely-unstaged or
			// mixed), excluding conflicts. Mixed files have their unstaged delta dropped while staged
			// content is preserved — the user would need to discard the now-purely-staged file via the
			// per-file action to fully revert (the bulk filter won't pick it up a second time).
			const untracked: GitStatusFile[] = [];
			const trackedPureUnstaged: GitStatusFile[] = [];
			const mixed: GitStatusFile[] = [];
			const toTrash: GitStatusFile[] = [];
			for (const f of status.files) {
				if (f.workingTreeStatus == null || f.conflictStatus != null) continue;

				if (f.mixed) {
					mixed.push(f);
				} else if (f.status === '?') {
					untracked.push(f);
				} else {
					trackedPureUnstaged.push(f);
				}
				// Move non-deleted working-tree files to trash so versions are recoverable.
				// Gate on `workingTreeStatus` directly: for mixed files `f.status` reflects indexStatus
				// (e.g. 'M' when the WT is actually deleted), so checking `f.status !== 'D'` is wrong.
				if (f.workingTreeStatus !== 'D') {
					toTrash.push(f);
				}
			}
			if (untracked.length === 0 && trackedPureUnstaged.length === 0 && mixed.length === 0) return;

			const confirmed = await this.confirmDiscardFiles({
				tracked: trackedPureUnstaged.length,
				untracked: untracked.length,
				mixed: mixed.length,
			});
			if (!confirmed) return;

			// Preflight: refuse to trash anything if any file will need a restore (from-index for
			// mixed, from-HEAD for tracked) but the provider can't restore. Covers both restore
			// batches below, not just mixed, and matches the per-file path's preflight so the two
			// never disagree about when discard is supported. (Untracked files only trash, so a
			// purely-untracked batch needs no provider ops.)
			if ((mixed.length > 0 || trackedPureUnstaged.length > 0) && svc.ops?.restore == null) {
				throw new ProviderNotSupportedError(svc.provider.name);
			}

			// Move working-tree files to trash so versions are recoverable (already gated on
			// workingTreeStatus !== 'D' during the classification pass above).
			const trashResults = await Promise.allSettled(
				toTrash.map(f => this.moveToTrash(Uri.joinPath(Uri.file(repoPath), f.path))),
			);
			for (const r of trashResults) {
				if (r.status === 'rejected') {
					Logger.warn(`Failed to move file to trash: ${r.reason}`);
				}
			}

			// Track restore failures so we can surface an aggregate warning at the end — files have
			// already been removed from the working tree by the trash step (and on trash-unavailable
			// providers `moveToTrash` falls back to a hard delete, so there's no Trash safety net),
			// so a silent failure would leave the user thinking discard succeeded while files are
			// missing from disk.
			const failed: string[] = [];

			// Restore tracked, purely-unstaged files from HEAD (drops working-tree changes).
			// 'A' (added) never appears with staged=false in practice — git reports unstaged new
			// files as '?'; the guard is defensive. R/C: target originalPath because the rename
			// hasn't been staged.
			const headRestorePaths = trackedPureUnstaged
				.filter(f => f.status !== 'A')
				.map(f => (f.status === 'R' || f.status === 'C' ? (f.originalPath ?? f.path) : f.path));
			failed.push(...(await this.restoreFromGit(svc, headRestorePaths, { ref: 'HEAD' })));

			// Restore mixed files from the INDEX (drops only the working-tree delta; staged content
			// stays put). Targets `f.path`: for renames the index has the rename, so checkout-from-
			// index resolves to the new path correctly (originalPath only applies when restoring
			// from HEAD, which this branch does not do).
			failed.push(
				...(await this.restoreFromGit(
					svc,
					mixed.map(f => f.path),
				)),
			);

			this.warnDiscardRestoreFailures(failed);
		} catch (ex) {
			Logger.error(ex, 'Failed to discard unstaged changes');
			void window.showErrorMessage(
				l10n.t('Failed to discard unstaged changes: {0}', getPresentableErrorMessage(ex)),
			);
			throw ex;
		}
	}

	/**
	 * Discards a SELECTED subset of files (multi-select inline discard, or the file-tree "Discard
	 * Changes" context menu) with ONE combined confirmation — mirrors {@link discardUnstagedFiles} but
	 * scoped to the requested paths. Re-reads authoritative status, classifies
	 * untracked/unstaged/mixed/staged/conflicted, confirms once, then reverts each via the shared
	 * {@link discardOne} core, which decides per file what a discard means:
	 *
	 * - purely-staged files are reverted in full — there is no mode that spares them, so the callers'
	 *   controls all say "Discard Changes";
	 * - MIXED files still lose only their unstaged portion, keeping their staged content until a second
	 *   discard (see {@link discardOneWith}) — the confirm says so;
	 * - conflicts revert to our/HEAD side, or are removed where HEAD has no version.
	 *
	 * Selected paths no longer present in status (committed/reverted elsewhere between snapshot and
	 * click) are reported to the confirm rather than silently dropped. Destructive: the discarded
	 * changes are permanently lost.
	 */
	async discardFiles(files: GitFileChangeShape[]): Promise<void> {
		if (files.length === 0) return;

		try {
			const svc = this.container.git.getRepositoryService(files[0].repoPath);
			const status = await svc.status.getStatus();
			if (status == null) {
				Logger.warn(`discardFiles: status unavailable for "${files[0].repoPath}"`);
				void window.showWarningMessage(l10n.t('Unable to discard changes — repository status unavailable.'));
				return;
			}

			// Authoritative re-read scoped to the requested paths. Conflicted files are discarded too
			// (reverted to our/HEAD side or removed — see discardOne); pure-staged files (index dirty,
			// working tree clean) go to `pureStaged` and are discarded in full — see the doc comment
			// above and the classification doc comment in discard.utils.ts.
			const requested = new Set(files.map(f => f.path));
			const { untracked, trackedPureUnstaged, mixed, pureStaged, conflicted, skippedMissingCount } =
				classifyFilesForDiscard(status.files, requested);

			const toDiscard = [...untracked, ...trackedPureUnstaged, ...mixed, ...conflicted, ...pureStaged];
			if (toDiscard.length === 0) {
				if (skippedMissingCount > 0) {
					Logger.warn(
						`discardFiles: nothing to discard — ${skippedMissingCount} of ${requested.size} selected file(s) no longer have changes`,
					);
					void window.showWarningMessage(
						formatPlural(
							l10n.t(
								'{0, plural, one{{0} file selected no longer has changes — nothing to discard.} other{{0} files selected no longer have changes — nothing to discard.}}',
							),
							[skippedMissingCount],
						),
					);
				} else {
					Logger.warn('discardFiles: none of the selected files have changes to discard');
					void window.showWarningMessage(l10n.t('None of the selected files have changes to discard.'));
				}
				return;
			}

			// One standard confirm for the whole selection. Conflicts are reported on their own rather
			// than folded into the tracked total: their unmerged index entries get cleared, so the
			// prompt has to say the operation reaches past the working tree. Missing selections are
			// disclosed but never folded into the discarded total.
			const confirmed = await this.confirmDiscardFiles({
				tracked: trackedPureUnstaged.length,
				untracked: untracked.length,
				mixed: mixed.length,
				staged: pureStaged.length,
				stagedAdded: pureStaged.filter(f => f.indexStatus === 'A').length,
				conflicted: conflicted.length,
				skippedMissing: skippedMissingCount,
			});
			if (!confirmed) return;

			// Preflight `ops.restore` before trashing anything (matches the per-file and bulk paths), so
			// a provider without restore fails fast instead of leaving files in the Trash unrecoverable.
			// Staged additions aren't in HEAD (trash+unstage only, matching discardStagedFiles's same
			// carve-out) so they don't require restore on their own.
			if (
				(mixed.length > 0 ||
					trackedPureUnstaged.length > 0 ||
					conflicted.length > 0 ||
					pureStaged.some(f => f.indexStatus !== 'A')) &&
				svc.ops?.restore == null
			) {
				throw new ProviderNotSupportedError(svc.provider.name);
			}

			// Reuse the per-file core so each file is reverted exactly as the single discard would.
			const failed: string[] = [];
			for (const f of toDiscard) {
				try {
					await this.discardOne(svc, f);
				} catch (ex) {
					Logger.warn(`Failed to discard changes in ${f.path}: ${ex}`);
					failed.push(f.path);
				}
			}

			this.warnDiscardFailures(failed);
		} catch (ex) {
			Logger.error(ex, 'Failed to discard changes');
			void window.showErrorMessage(l10n.t('Failed to discard changes: {0}', getPresentableErrorMessage(ex)));
			throw ex;
		}
	}

	/**
	 * Bulk-discards staged changes — the counterpart the WIP toolbar button morphs to when the
	 * working tree has only staged content (nothing unstaged left to discard). Reverts each
	 * pure-staged file to HEAD via the shared {@link discardOne} core, so behavior matches the
	 * per-file discard of a staged file exactly. Mixed files are intentionally excluded (they have
	 * working-tree changes and belong to the unstaged path); so are conflicts.
	 */
	async discardStagedFiles(repoPath: string): Promise<void> {
		try {
			const svc = this.container.git.getRepositoryService(repoPath);
			const status = await svc.status.getStatus();
			if (status == null) return;

			// Pure-staged, non-conflicted files: index dirty, working tree clean. (Mixed files have a
			// working-tree status and are handled by discardUnstagedFiles.)
			const staged = status.files.filter(
				f => f.indexStatus != null && f.workingTreeStatus == null && f.conflictStatus == null,
			);
			if (staged.length === 0) return;

			const confirmed = await this.confirmDiscardStaged(staged.length);
			if (!confirmed) return;

			// Staged additions aren't in HEAD (trash + unstage handles them); everything else needs
			// a HEAD restore. Preflight `ops.restore` only when such a file exists, matching the
			// unstaged path's conditional preflight.
			if (staged.some(f => f.indexStatus !== 'A') && svc.ops?.restore == null) {
				throw new ProviderNotSupportedError(svc.provider.name);
			}

			// Reuse the per-file core so staged bulk discard handles A/D/M/R exactly as the per-file
			// action does (trash for recovery, unstage, restore from HEAD). Per-file git calls rather
			// than one batch — staged-only sets are typically small; collect failures for one warning.
			const failed: string[] = [];
			for (const f of staged) {
				try {
					await this.discardOne(svc, f);
				} catch (ex) {
					Logger.warn(`Failed to discard staged changes in ${f.path}: ${ex}`);
					failed.push(f.path);
				}
			}

			this.warnDiscardFailures(failed);
		} catch (ex) {
			Logger.error(ex, 'Failed to discard staged changes');
			void window.showErrorMessage(
				l10n.t('Failed to discard staged changes: {0}', getPresentableErrorMessage(ex)),
			);
			throw ex;
		}
	}

	/**
	 * Build the path data shared by the two discard failure warnings below. The localized warning
	 * owns the complete sentence, including the optional additional-path count.
	 */
	private getFailedFilesPreview(failed: string[]): { paths: string; additionalCount: number } {
		return {
			paths: failed.slice(0, 3).join(', '),
			additionalCount: Math.max(0, failed.length - 3),
		};
	}

	/**
	 * Surface paths that were removed during a bulk discard but couldn't be restored to their git
	 * version (e.g. transient `index.lock` contention, a locked/permissioned file). State the facts
	 * honestly — the files are missing from the working tree but recoverable from git (HEAD for
	 * tracked, index for staged) — without prescribing an action: the only in-product "recovery" is
	 * discarding the resulting deletion, and "discard it to bring it back" is too confusing to put
	 * in front of a user. Deliberately doesn't promise the Trash either: `moveToTrash` hard-deletes
	 * on trash-unavailable providers.
	 */
	private warnDiscardRestoreFailures(failed: string[]): void {
		if (failed.length === 0) return;

		const preview = this.getFailedFilesPreview(failed);
		void window.showWarningMessage(
			preview.additionalCount === 0
				? formatPlural(
						l10n.t(
							"{0, plural, one{Couldn't restore {0} file after discard: {1} — it's missing from the working tree, but its content is recoverable from Git.} other{Couldn't restore {0} files after discard: {1} — they're missing from the working tree, but their content is recoverable from Git.}}",
						),
						[failed.length, preview.paths],
					)
				: l10n.t(
						"Couldn't restore {0} files after discard: {1}, and {2} more — they're missing from the working tree, but their content is recoverable from Git.",
						getNumericFormat()(failed.length),
						preview.paths,
						getNumericFormat()(preview.additionalCount),
					),
		);
	}

	/**
	 * Surface per-file discard failures from {@link discardFiles}/{@link discardStagedFiles}, whose
	 * per-file `discardOne` catch can't tell which phase inside {@link discardOneWith} threw — trash,
	 * unstage, and restore all run in one try, unlike {@link discardUnstagedFiles}'s batch-restore-only
	 * failures. So we can't say the file is missing (trash may never have run) or promise it's
	 * recoverable from Git (restore may never have run either) — just tell the user to go look.
	 */
	private warnDiscardFailures(failed: string[]): void {
		if (failed.length === 0) return;

		const preview = this.getFailedFilesPreview(failed);
		void window.showWarningMessage(
			preview.additionalCount === 0
				? formatPlural(
						l10n.t(
							'{0, plural, one{Failed to discard changes in {0} file: {1} — check its state before continuing.} other{Failed to discard changes in {0} files: {1} — check their state before continuing.}}',
						),
						[failed.length, preview.paths],
					)
				: l10n.t(
						'Failed to discard changes in {0} files: {1}, and {2} more — check their state before continuing.',
						getNumericFormat()(failed.length),
						preview.paths,
						getNumericFormat()(preview.additionalCount),
					),
		);
	}

	/**
	 * Restore paths in one batched git invocation (fast path), falling back to per-path restores if
	 * the batch throws — so a single unrestorable path can't strand the rest. This matters most on
	 * trash-unavailable providers, where the files have already been hard-deleted from the working
	 * tree and a wholesale batch failure would otherwise leave many of them missing at once.
	 * Returns the paths that still failed individually. Callers must have preflighted `ops.restore`.
	 */
	private async restoreFromGit(
		svc: ReturnType<Container['git']['getRepositoryService']>,
		paths: string[],
		options?: { ref?: string },
	): Promise<string[]> {
		if (paths.length === 0) return [];

		try {
			await svc.ops!.restore(paths, options, StagingActions.stagingRunOptions);
			return [];
		} catch (batchEx) {
			Logger.warn(`Batch restore failed; retrying ${paths.length} path(s) individually: ${batchEx}`);
			const failed: string[] = [];
			for (const path of paths) {
				try {
					await svc.ops!.restore(path, options, StagingActions.stagingRunOptions);
				} catch (ex) {
					Logger.warn(
						`Failed to restore ${path} ${options?.ref != null ? `from ${options.ref}` : 'from index'}: ${ex}`,
					);
					failed.push(path);
				}
			}
			return failed;
		}
	}

	private async confirmDiscardChanges(path: string, isMixed: boolean = false): Promise<boolean> {
		// Mixed: only the working-tree delta is discarded; the staged portion survives. Make that
		// expectation explicit so users aren't surprised when staged changes remain — and so they
		// understand a second discard is needed to fully revert.
		if (isMixed) {
			const discard = l10n.t('Discard Unstaged Changes');
			const choice = await window.showWarningMessage(
				l10n.t(
					'Are you sure you want to discard the unstaged changes in "{0}"?\n\nThe staged changes will be preserved — discard again to remove them.\nThis is IRREVERSIBLE!\nYour unstaged changes will be FOREVER LOST if you proceed.',
					path,
				),
				{ modal: true },
				discard,
			);
			return choice === discard;
		}

		const discard = l10n.t('Discard Changes');
		const choice = await window.showWarningMessage(
			l10n.t(
				'Are you sure you want to discard changes in "{0}"?\n\nThis is IRREVERSIBLE!\nYour current changes will be FOREVER LOST if you proceed.',
				path,
			),
			{ modal: true },
			discard,
		);
		return choice === discard;
	}

	private async confirmDiscardStaged(fileCount: number): Promise<boolean> {
		const discard = l10n.t('Discard Staged Changes');
		const choice = await window.showWarningMessage(
			formatPlural(
				l10n.t(
					'{0, plural, one{Are you sure you want to discard staged changes in {0} file?\n\nThis is IRREVERSIBLE!\nYour staged changes will be FOREVER LOST if you proceed.} other{Are you sure you want to discard staged changes in {0} files?\n\nThis is IRREVERSIBLE!\nYour staged changes will be FOREVER LOST if you proceed.}}',
				),
				[fileCount],
			),
			{ modal: true },
			discard,
		);
		return choice === discard;
	}

	private async confirmDiscardFiles(counts: {
		tracked: number;
		untracked: number;
		mixed?: number;
		/** Purely-staged files, discarded in full as part of the batch. */
		staged?: number;
		/** Of `staged`, those added to the index and absent from HEAD — Git cannot restore them. */
		stagedAdded?: number;
		/** Conflicted files, whose unmerged index entries are cleared — counted separately from
		 * `tracked` so the prompt can say the operation isn't unstaged-only. */
		conflicted?: number;
		skippedMissing?: number;
	}): Promise<boolean> {
		const {
			tracked,
			untracked,
			mixed = 0,
			staged = 0,
			stagedAdded = 0,
			conflicted = 0,
			skippedMissing = 0,
		} = counts;

		// Lead with a unified question keyed off the total, then layer on caveats per category.
		// Collecting non-empty sections and joining with blank lines avoids the per-section
		// "remember to push '' first" blank-line bookkeeping the earlier shape needed. Skipped
		// counts never inflate `total` — the number the user reads must equal the number of files
		// about to be modified.
		const total = tracked + untracked + mixed + staged + conflicted;
		// Staged or conflicted files put the index in scope, so the unstaged-only phrasing would
		// under-describe the operation.
		const beyondUnstaged = staged > 0 || conflicted > 0;
		const sections: string[] = [
			beyondUnstaged
				? formatPlural(
						l10n.t(
							'{0, plural, one{Are you sure you want to discard changes in {0} file?} other{Are you sure you want to discard changes in {0} files?}}',
						),
						[total],
					)
				: formatPlural(
						l10n.t(
							'{0, plural, one{Are you sure you want to discard unstaged changes in {0} file?} other{Are you sure you want to discard unstaged changes in {0} files?}}',
						),
						[total],
					),
		];
		if (untracked > 0) {
			// Don't promise the Trash — `moveToTrash` hard-deletes on trash-unavailable providers,
			// and untracked files aren't in Git, so there's no other recovery path. The IRREVERSIBLE
			// line below is the honest worst case.
			sections.push(
				formatPlural(
					l10n.t(
						'{0, plural, one{This will DELETE {0} untracked file.} other{This will DELETE {0} untracked files.}}',
					),
					[untracked],
				),
			);
		}
		if (stagedAdded > 0) {
			// Staged-added files aren't in HEAD, so discard is trash-then-unstage with no restore —
			// on trash-unavailable providers (SSH remote, dev container) `moveToTrash` hard-deletes,
			// so this is the one genuinely unrecoverable case in the feature. Don't promise the Trash
			// here either, matching the untracked section above.
			sections.push(
				formatPlural(
					l10n.t(
						"{0, plural, one{This will DELETE {0} staged file added to the index — Git cannot restore it because it isn't in HEAD.} other{This will DELETE {0} staged files added to the index — Git cannot restore them because they aren't in HEAD.}}",
					),
					[stagedAdded],
				),
			);
		}
		if (mixed > 0) {
			// States the outcome without prescribing a next step: whether discarding again would remove
			// the staged portion depends on which caller this is — the selection path picks the file up
			// once it's purely staged, the repo-wide path skips it — so any "do X next" is wrong for one
			// of them. `confirmDiscardChanges` can still say "discard again" because it has one caller.
			sections.push(
				formatPlural(
					l10n.t(
						'{0, plural, one{{0} file also has staged changes — only its unstaged portion will be discarded; the staged changes remain.} other{{0} files also have staged changes — only their unstaged portions will be discarded; the staged changes remain.}}',
					),
					[mixed],
				),
			);
		}
		if (staged > 0) {
			// Distinct from the mixed section above: purely-staged files, no unstaged portion at all,
			// discarded outright as part of the full batch discard. Lead with ONLY so it reads
			// unambiguously against mixed's "also has staged changes" when both sections appear —
			// the two describe disjoint file sets, and a destructive confirm can't leave the reader
			// guessing which one a sentence is about.
			sections.push(
				formatPlural(
					l10n.t(
						'{0, plural, one{{0} file has ONLY staged changes — it will be discarded in full, not preserved.} other{{0} files have ONLY staged changes — they will be discarded in full, not preserved.}}',
					),
					[staged],
				),
			);
		}
		if (conflicted > 0) {
			// Clearing the unmerged index entry is the part that isn't recoverable from the Trash, and
			// marking the path resolved lets the paused operation continue with Current's content —
			// silently producing a wrong result rather than merely losing edits. Say both. `Current`
			// matches the conflict vocabulary used by "Open Current/Incoming Changes" and
			// `canStageCurrent`; "paused operation" covers rebase, merge, cherry-pick and revert.
			sections.push(
				formatPlural(
					l10n.t(
						'{0, plural, one{{0} conflicted file will be reset to Current and marked resolved — any conflict resolution will be lost, and the paused operation will continue as if it was resolved.} other{{0} conflicted files will be reset to Current and marked resolved — any conflict resolution will be lost, and the paused operation will continue as if they were resolved.}}',
					),
					[conflicted],
				),
			);
		}
		if (skippedMissing > 0) {
			sections.push(
				formatPlural(
					l10n.t(
						'{0, plural, one{{0} file selected no longer has changes and will be skipped.} other{{0} files selected no longer have changes and will be skipped.}}',
					),
					[skippedMissing],
				),
			);
		}
		sections.push(l10n.t('This is IRREVERSIBLE!\nYour current working set will be FOREVER LOST if you proceed.'));

		// Label switches to the verb form (no count) whenever ANY mixed file is in the batch —
		// the count form would mis-describe mixed entries as "Unstaged Files" since those get
		// partial discards, not full ones. The verb form is honest for any batch size and
		// composition that includes mixed files. Staged or conflicted files win over both: once the
		// index is in scope, "Unstaged" no longer describes the operation at all.
		const discard = beyondUnstaged
			? l10n.t('Discard Changes')
			: mixed > 0
				? l10n.t('Discard Unstaged Changes')
				: formatPlural(
						l10n.t('{0, plural, one{Discard {0} Unstaged File} other{Discard {0} Unstaged Files}}'),
						[total],
					);
		const choice = await window.showWarningMessage(sections.join('\n\n'), { modal: true }, discard);
		return choice === discard;
	}

	private async moveToTrash(uri: Uri): Promise<void> {
		try {
			await workspace.fs.delete(uri, { useTrash: true });
		} catch (ex) {
			// Nothing on disk (e.g. a both-deleted conflict, where neither side keeps a working copy) —
			// discard has nothing to trash, so treat it as done.
			if (ex instanceof FileSystemError && ex.code === 'FileNotFound') return;

			// Some filesystem providers (SSH-remote, dev containers, virtual FS) don't implement
			// trash. Fall back to a direct delete — the user already accepted the IRREVERSIBLE
			// warning in confirmDiscardChanges, so losing the recovery path is in policy.
			if (!(ex instanceof Error && ex.message.includes('via trash because provider does not support'))) throw ex;

			Logger.warn(`Trash unsupported for ${uri.toString()}; deleting without trash`);
			await workspace.fs.delete(uri, { useTrash: false });
		}
	}

	/**
	 * Commit staged changes. Never throws for git failures — returns a discriminated
	 * {@link CommitResult} so the webview can drive its error UX without depending on
	 * exception fidelity surviving RPC serialization. On failure, the classified error is
	 * presented host-side (modal + optional full-output document) as a fire-and-forget effect.
	 */
	async commit(
		repoPath: string,
		message: string,
		options?: { all?: boolean; amend?: boolean },
	): Promise<CommitResult> {
		try {
			await this.container.git
				.getRepositoryService(repoPath)
				.ops?.commit(message, { ...options, source: { source: 'graph' } satisfies Source });
			return { status: 'committed' };
		} catch (ex) {
			const failure = classifyCommitFailure(ex);
			// Present asynchronously so the webview spinner stops the instant the commit fails,
			// rather than spinning while the modal sits open. The captured output is held in the
			// closure, so no caching/lifecycle is needed.
			void presentCommitFailure(failure);

			return {
				status: 'failed',
				reason: failure.reason,
				summary: failure.summary,
				hasOutput: failure.output != null && failure.output.length > 0,
			};
		}
	}

	/**
	 * Commits staged changes as a `fixup!`-prefixed message, then immediately relocates that fixup
	 * commit directly under its target via a headless interactive rebase — folding it in right away
	 * rather than waiting for a later `--autosquash` pass. Never throws; the rebase step degrades to
	 * a toast on conflict or failure while still reporting the commit itself as succeeded.
	 */
	async commitAndSquashFixup(
		repoPath: string,
		message: string,
		options: { targetSha: string; all?: boolean },
	): Promise<CommitResult> {
		const svc = this.container.git.getRepositoryService(repoPath);
		if (svc.ops?.rebase == null) {
			return {
				status: 'failed',
				reason: 'unknown',
				summary: l10n.t("Squashing fixups isn't supported in this environment"),
				hasOutput: false,
			};
		}

		let published = false;
		try {
			published = await isCommitPushed(repoPath, options.targetSha);
		} catch {
			// Ignore — fall back to committing without the published warning.
		}
		if (published) {
			const confirm: MessageItem = { title: l10n.t('Commit & Squash') };
			const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };
			let choice: MessageItem | undefined;
			try {
				choice = await window.showWarningMessage(
					l10n.t('Commit and squash this fixup?'),
					{
						modal: true,
						detail: l10n.t(
							'The target commit has already been pushed. Squashing the fixup rewrites history and will require a force push.',
						),
					},
					confirm,
					cancel,
				);
			} catch {
				// An unpresentable confirmation counts as a decline — never rewrite unconfirmed.
			}
			if (choice !== confirm) return { status: 'cancelled' };
		}

		try {
			await svc.ops.commit(message, { all: options.all, source: { source: 'graph' } satisfies Source });
		} catch (ex) {
			const failure = classifyCommitFailure(ex);
			void presentCommitFailure(failure);

			return {
				status: 'failed',
				reason: failure.reason,
				summary: failure.summary,
				hasOutput: failure.output != null && failure.output.length > 0,
			};
		}

		let resolved;
		try {
			resolved = await svc.revision.resolveRevision('HEAD');
		} catch {
			// Fall through to the committed-without-squash path below.
		}
		if (resolved == null || !isSha(resolved.sha)) {
			void window.showWarningMessage(
				l10n.t('The fixup was committed, but GitLens could not locate it to squash automatically.'),
			);

			return { status: 'committed' };
		}

		try {
			const sequenceEditor = getSquashSequenceEditor(this.container);
			const result = await svc.ops.rebase(
				`${options.targetSha}^`,
				{
					interactive: true,
					// The editor is a script that rewrites the todo by SHA, so force git to emit a plain,
					// natural-order todo (no autosquash reordering, no abbreviated `p` commands).
					programmaticEditor: true,
					editor: sequenceEditor.editor,
					autoStash: true,
					updateRefs: true,
					source: { source: 'graph' } satisfies Source,
				},
				{
					env: {
						...sequenceEditor.env,
						GL_FIXUP_SHA: resolved.sha,
						GL_FIXUP_TARGET: options.targetSha,
					},
				},
			);
			if (result?.conflicted) {
				void window.showWarningMessage(
					l10n.t(
						'Fixup stopped because of conflicts. Resolve them to continue, or abort the rebase to cancel.',
					),
				);
			}
		} catch (ex) {
			void window.showErrorMessage(
				l10n.t('Committed the fixup, but squashing it failed: {0}', getPresentableErrorMessage(ex)),
			);
		}

		return { status: 'committed' };
	}

	/**
	 * Get the last commit message (for amend mode).
	 */
	async getLastCommitMessage(repoPath: string): Promise<string | undefined> {
		const commit = await this.container.git.getRepositoryService(repoPath).commits.getCommit('HEAD');
		return commit?.message;
	}

	/**
	 * Fetch from remote.
	 */
	async fetch(repoPath: string): Promise<void> {
		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.fetch(repo ?? repoPath);
	}

	/**
	 * Push to remote.
	 */
	async push(repoPath: string, force?: boolean): Promise<void> {
		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.push(repo ?? repoPath, force);
	}

	async publishBranch(repoPath: string): Promise<void> {
		const branch = await this.container.git.getRepositoryService(repoPath).branches.getBranch();
		if (branch == null) return;

		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.push(repo ?? repoPath, undefined, getReferenceFromBranch(branch));
	}

	/**
	 * Publish a repo with no remotes: opens the push wizard's no-remotes chooser with Publish Repository pre-selected.
	 */
	async publishRepository(repoPath: string): Promise<void> {
		const branch = await this.container.git.getRepositoryService(repoPath).branches.getBranch();
		if (branch == null) return;

		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.push(repo ?? repoPath, undefined, getReferenceFromBranch(branch), {
			flags: ['--publish-repository'],
		});
	}

	/**
	 * Opens the push wizard's no-remotes chooser with Add Remote pre-selected; the publish confirm follows the add.
	 */
	async addRemote(repoPath: string): Promise<void> {
		const branch = await this.container.git.getRepositoryService(repoPath).branches.getBranch();
		if (branch == null) return;

		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.push(repo ?? repoPath, undefined, getReferenceFromBranch(branch), {
			flags: ['--add-remote'],
		});
	}

	/**
	 * Pull from remote.
	 */
	async pull(repoPath: string): Promise<void> {
		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.pull(repo ?? repoPath);
	}

	/**
	 * Switch branches.
	 */
	async switchBranch(repoPath: string): Promise<void> {
		const repo = this.container.git.getRepository(repoPath);
		await RepoActions.switchTo(repo ?? repoPath);
	}

	/**
	 * Create a new branch.
	 */
	async createBranch(repoPath: string): Promise<void> {
		const repo = this.container.git.getRepository(repoPath);
		await BranchActions.create(repo ?? repoPath);
	}

	// ============================================================
	// Working Tree / WIP Queries
	// ============================================================

	/**
	 * Get a lightweight WIP summary for a repository (diff stats, conflicts, paused op status).
	 * Used by Home overview for per-branch WIP display.
	 */
	async getWipSummary(repoPath: string): Promise<WipSummary | undefined> {
		const [statusResult, pausedOpResult] = await Promise.allSettled([
			this.container.git.getRepositoryService(repoPath).status.getStatus(),
			this.container.git.getRepositoryService(repoPath).pausedOps?.getPausedOperationStatus?.(),
		]);

		const status = getSettledValue(statusResult);
		if (status == null) return undefined;

		return {
			workingTreeState: status.diffStatus,
			hasConflicts: status.hasConflicts,
			conflictsCount: status.conflicts.length,
			pausedOpStatus: getSettledValue(pausedOpResult),
		};
	}

	/**
	 * Get full working tree status (file list + branch + summary).
	 * Used by Commit Details for WIP file display, Timeline for pseudo-commits.
	 */
	async getWipStatus(repoPath: string): Promise<WipStatus | undefined> {
		const status = await this.container.git.getRepositoryService(repoPath).status.getStatus();
		if (status == null) return undefined;

		return {
			branch: status.branch,
			files: status.files.map(f => serializeStatusFile(f)),
			summary: {
				workingTreeState: status.diffStatus,
				hasConflicts: status.hasConflicts,
				conflictsCount: status.conflicts.length,
			},
		};
	}
}

// ============================================================
// Shared Helpers
// ============================================================

export function extractRepositoryChanges(e: { changed(change: RepositoryChange): boolean }): RepositoryChange[] {
	const changes: RepositoryChange[] = [];
	for (const change of repositoryChanges) {
		if (e.changed(change)) {
			changes.push(change);
		}
	}
	return changes;
}

// ============================================================
// Serialization Helpers
// ============================================================

function serializeCommit(commit: GitCommit): SerializedGitCommit {
	return {
		sha: commit.sha,
		shortSha: commit.shortSha,
		repoPath: commit.repoPath,
		author: { name: commit.author.name, email: commit.author.email, date: commit.author.date.getTime() },
		committer: {
			name: commit.committer.name,
			email: commit.committer.email,
			date: commit.committer.date.getTime(),
		},
		parents: commit.parents,
		message: commit.message,
		summary: commit.summary,
		stashNumber: commit.stashNumber,
		stashOnRef: commit.stashOnRef,
		refType: commit.refType,
	};
}

function serializeBranch(branch: GitBranch): SerializedGitBranch {
	return {
		repoPath: branch.repoPath,
		id: branch.id,
		name: branch.name,
		refName: branch.refName,
		remote: branch.remote,
		current: branch.current,
		date: branch.date?.getTime(),
		sha: branch.sha,
		upstream: branch.upstream,
		detached: branch.detached,
		rebasing: branch.rebasing,
		worktree: branch.worktree,
	};
}

function serializeSignature(signature: CommitSignature): CommitSignatureShape {
	return {
		status: signature.status,
		format: signature.format,
		signer: signature.signer,
		keyId: signature.keyId,
		fingerprint: signature.fingerprint,
		trustLevel: signature.trustLevel,
		errorMessage: signature.errorMessage,
	};
}

function serializeFileChange(file: GitFileChange): SerializedGitFileChange {
	return {
		repoPath: file.repoPath,
		path: file.path,
		status: file.status,
		originalPath: file.originalPath,
		staged: file.staged,
		mode: file.mode,
		submodule: file.submodule,
		previousSha: file.previousSha,
		stats: file.stats,
	};
}

function serializeStatusFile(file: GitStatusFile): SerializedGitFileChange {
	return {
		repoPath: file.repoPath,
		path: file.path,
		status: file.status,
		originalPath: file.originalPath,
		staged: file.staged,
		submodule: file.submodule,
	};
}

/**
 * Presents a classified commit failure as a modal error dialog. When output is available, the
 * modal previews the first lines and offers a "View Full Output" action that opens the complete
 * output in an untitled `log` document (the lightweight pattern used by patches/changelog viewers).
 */
async function presentCommitFailure(failure: ClassifiedCommitFailure): Promise<void> {
	const { summary, output } = failure;
	const hasOutput = output != null && output.length > 0;

	// Self-contained: this runs as a fire-and-forget effect off the commit RPC, so it must never
	// escape as an unhandled rejection if a dialog/editor API rejects (e.g. the host refuses dialogs).
	try {
		const viewOutput = l10n.t('View Full Output');
		const choice = await window.showErrorMessage(
			summary,
			{ modal: true, detail: hasOutput ? buildCommitOutputPreview(output) : undefined },
			...(hasOutput ? [viewOutput] : []),
		);

		if (choice === viewOutput && output != null) {
			const doc = await workspace.openTextDocument({ content: output, language: 'log' });
			await window.showTextDocument(doc, { preview: false });
		}
	} catch (ex) {
		Logger.error(ex, 'presentCommitFailure');
	}
}
