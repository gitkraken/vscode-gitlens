import { readdir, readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { FileType } from '@gitlens/git/context.js';
import { GitService } from '@gitlens/git/service.js';
import type { FileWatchingProvider } from '@gitlens/git/watching/provider.js';
import { UnwatchedCacheValidator } from '@gitlens/git/watching/unwatchedCacheValidator.js';
import { isNotFound } from '@gitlens/git/watching/watchGroup.js';
import type { WatchPollingOptions } from '@gitlens/git/watching/watchService.js';
import type { WorktreeSummaryServiceOptions } from '@gitlens/git/watching/worktreeSummary.js';
import { fileUri } from '@gitlens/utils/uri.js';
import type { CliGitProviderOptions } from './cliGitProvider.js';
import { CliGitProvider } from './cliGitProvider.js';
import type { GitLocation } from './exec/locator.js';
import { findGitPath } from './exec/locator.js';
import { statLocal, StatWorkerPool } from './exec/statWorkers.js';

/**
 * Options for {@link createCliGitService}.
 */
export interface CliGitServiceOptions {
	/**
	 * Path(s) to the git binary.
	 * Auto-detected if omitted (searches PATH, platform-specific locations).
	 * Ignored when {@link locator} is provided.
	 */
	gitPath?: string | string[];

	/**
	 * Custom git binary resolver. When provided, used instead of the
	 * default `findGitPath(gitPath)` lookup.
	 */
	locator?: () => Promise<GitLocation>;

	/** Host-provided context hooks (cache events, workspace, integrations, telemetry, fs) */
	context: CliGitProviderOptions['context'];

	/**
	 * Git execution options passed through to the underlying Git executor. `gitOptions.isTrusted(repoPath)` is the
	 * per-repository trust gate: a `false` answer rejects git runs in that path with `WorkspaceUntrustedError` before
	 * any process starts. It applies only when `context.workspace.isTrusted` is unset; that flag wins when present.
	 */
	gitOptions?: CliGitProviderOptions['gitOptions'];

	/** Use an existing Cache instance, or one will be created */
	cache?: CliGitProviderOptions['cache'];

	/** Folders, relative to a repository's common git dir, whose worktrees core acts as if didn't exist */
	ignoredWorktreeFolders?: CliGitProviderOptions['ignoredWorktreeFolders'];

	/**
	 * Refreshes a checkout's index after core's own writes rewrote it, and once a status read of the whole checkout
	 * finds entries git had to re-check, after 2 seconds without another such read, at most once per checkout per 10
	 * seconds, and never while a rebase, merge, cherry-pick or revert is paused (see `CliGitProviderOptions`); off by
	 * default
	 */
	refreshIndexAfterWrites?: CliGitProviderOptions['refreshIndexAfterWrites'];

	/**
	 * Filesystem watching provider. When provided, the {@link GitService}
	 * will watch repositories for changes (file creates, edits, deletes).
	 */
	watchingProvider?: FileWatchingProvider;

	/** Enables earlier delivery for quiet native named-ref batches, including index changes observed with local refs. */
	leadingRefChanges?: boolean;

	/**
	 * Polls in place of (or beside) the watchers {@link watchingProvider} reports it can't trust. When omitted, no
	 * watcher is asked.
	 */
	watchPolling?: WatchPollingOptions;

	/**
	 * Keeps the caches that never expire (branches, current branch, refs, tags, remotes, worktrees, stashes, gk config,
	 * paused operation, and what derives from them) fresh for repositories whose `.git` directory nothing watches:
	 * before such a read, stats the files a watcher would have reported, and lists the ref directories and worktree
	 * admin entries, applying what moved as a watcher event would. Files git writes by rename are read only once the
	 * directory they're in moved, so a read of an idle repository costs a stat per git dir, per ref directory, per
	 * linked worktree and per file git writes in place, at most once per 250ms per repository; a watched one costs
	 * nothing, unless its watch is suspended, which holds what it hears until it resumes. Never runs git: a repository
	 * whose git dir nothing resolved yet is read from its own files, and one whose files can't show it (bare, a
	 * submodule, `--separate-git-dir`, `core.worktree`) isn't validated until a read resolves it, its files looked at
	 * again every 30 seconds. What moves in a worktree under an {@link ignoredWorktreeFolders} folder clears nothing. Without a
	 * {@link watchingProvider}, every repository counts as unwatched. A read waits at most `timeoutMs` (default 1000)
	 * for the stats, then is served from the cache. Its stats, listings and file reads are made straight on the local
	 * file system rather than through `context.fs`, and the stats a repository's git dirs need together as one batch
	 * on a worker thread (on the calling thread while no worker is free). The calls run one at a time per repository
	 * and two at once overall. A call on a hung mount holds its thread (a worker's, or one of Node's file-system
	 * threads) until it returns; one outstanding past `timeoutMs` lets other repositories' calls go on, as long as the
	 * calls hold no more threads than Node's file-system pool has less two (`UV_THREADPOOL_SIZE`, default 4), which
	 * leaves the host two. Off by default.
	 */
	validateUnwatchedCaches?: boolean | { readonly timeoutMs?: number };

	/** For tests only; production never passes it (see `WorktreeSummaryServiceOptions.verifyBaseRemeasure`) */
	verifyBaseRemeasure?: WorktreeSummaryServiceOptions['verifyBaseRemeasure'];

	/**
	 * Reads a subscribed worktree summary's dirty flag from `getStatus({ untracked: 'normal', reuseGeneration: true })`,
	 * for a host that reads that status on every working-tree change (see
	 * `WorktreeSummaryServiceOptions.dirtyFromStatus`). The service advances the provider's status clock on the watch
	 * service's working-tree changes, as that requires. Off by default.
	 */
	summaryDirtyFromStatus?: WorktreeSummaryServiceOptions['dirtyFromStatus'];
}

/**
 * Creates a ready-to-use {@link GitService} backed by the CLI git provider.
 *
 * This is the primary entry point for standalone (non-VS Code) consumers
 * of the `@gitlens/git-cli` library. It creates a singleton {@link GitService},
 * wires up a {@link CliGitProvider}, and registers it for all repository paths.
 *
 * @example
 * ```typescript
 * const git = createCliGitService({ context: {} });
 *
 * const repo = git.forRepo('/path/to/repo')!;
 * const branches = await repo.branches.getBranches();
 * const status = await repo.status.getStatus();
 * await repo.ops!.fetch({ remote: 'origin' });
 *
 * git.dispose(); // cleans up provider, cache, and module-level state
 * ```
 *
 * The cache shares a repository's data between its checkouts only once each checkout is registered
 * (`cache.registerRepoPath`). A host that registers checkouts in the background can have each one registered before
 * its first read through `forRepo` by setting a registrar once it has the service (see
 * `Cache.setRepoPathRegistrar`; `undefined` declines a path):
 *
 * ```typescript
 * cache.setRepoPathRegistrar(path =>
 * 	isKnownCheckout(path)
 * 		? git.forRepo(path)!.config.getGitDir!().then(gitDir => {
 * 				if (gitDir != null) cache.registerRepoPath(fileUri(path), gitDir);
 * 			})
 * 		: undefined,
 * );
 * ```
 */
export function createCliGitService(options: CliGitServiceOptions): GitService {
	const maxFsThreads = getThreadPoolSize() - 2;
	const statWorkers = options.validateUnwatchedCaches ? new StatWorkerPool({ maxWorkers: maxFsThreads }) : undefined;
	let git: CliGitProvider['git'] | undefined;
	const service = GitService.createSingleton(options.watchingProvider, {
		watchPolling: options.watchPolling,
		canLeadRefChanges: options.leadingRefChanges === true ? () => git?.hasRecentRefWrites === false : undefined,
		verifyBaseRemeasure: options.verifyBaseRemeasure,
		summaryDirtyFromStatus: options.summaryDirtyFromStatus,
		readFile: path => options.context.fs.readFile(fileUri(path)),
		readDirectory: path => options.context.fs.readDirectory(fileUri(path)),
		disposables: statWorkers != null ? [statWorkers] : undefined,
	});

	const locator = options.locator ?? (() => findGitPath(options.gitPath ?? null));
	const provider = new CliGitProvider({
		context: options.context,
		locator: locator,
		gitOptions:
			options.leadingRefChanges === true ? { ...options.gitOptions, trackRefWrites: true } : options.gitOptions,
		cache: options.cache,
		ignoredWorktreeFolders: options.ignoredWorktreeFolders,
		refreshIndexAfterWrites: options.refreshIndexAfterWrites,
	});

	git = provider.git;
	service.register(provider, () => true);

	if (statWorkers != null) {
		const validator = new UnwatchedCacheValidator({
			cache: provider.cache,
			timeoutMs:
				typeof options.validateUnwatchedCaches === 'object'
					? options.validateUnwatchedCaches.timeoutMs
					: undefined,
			maxFsThreads: maxFsThreads,
			// KEEP: every read here from the local file system, never `context.fs`: a worker can't call it, and a
			// failed batch re-read one path at a time must read alike or it reports moves that aren't
			statMany: paths => statWorkers.statMany(paths),
			stat: statLocal,
			readDirectory: async path => {
				const entries = await readdir(path, { withFileTypes: true });
				return entries.map(
					e =>
						[
							e.name,
							(e.isDirectory() ? FileType.Directory : FileType.File) |
								(e.isSymbolicLink() ? FileType.SymbolicLink : 0),
						] as const,
				);
			},
			readFile: async path => {
				try {
					return await readFile(path);
				} catch (ex) {
					if (isNotFound(ex)) return undefined;

					throw ex;
				}
			},
			// KEEP: only for a path whose git dir is cached, so the validator never runs git
			getIgnoredWorktreeRoots: repoPath =>
				provider.cache.gitDir.get(repoPath) != null
					? provider.getIgnoredWorktreeRoots(repoPath)
					: Promise.resolve([]),
			resolveGitDir: repoPath => provider.config.resolveGitDirWithoutGit(repoPath),
			isWatched: repoPath => service.watchService?.isRepoWatched(repoPath) ?? false,
		});
		provider.cache.setReadValidator(
			repoPath => validator.validate(repoPath),
			() => validator.getResourceUsage(),
		);
		service.watchService?.onDidChangeRepoWatched(e => {
			if (e.watched) {
				validator.onWatched(e.repoPath);
			} else {
				validator.onUnwatched(e.repoPath);
			}
		});
	}

	// KEEP: the status clock must advance on every working-tree change, or status reads join and reuse pre-change ones
	service.watchService?.onDidChangeWorkingTree(repoPath => provider.cache.onWorkingTreeChanged(repoPath));
	provider.cache.setStatusReuseGate(repoPath => service.watchService?.isWorkingTreeWatched(repoPath) ?? false);
	// KEEP: a checkout watched again, or no longer polled, may have changed unheard meanwhile
	service.watchService?.onDidChangeRepoWatched(e => provider.cache.onWorkingTreeChanged(e.repoPath));
	service.watchService?.onDidChangeWatchMode(e => provider.cache.onWorkingTreeChanged(e.repoPath));
	// KEEP: never pass announced changes; evicting them again discards what the host re-read since the announcement
	service.watchService?.onDidChangeRepository(e => {
		const changes = e.getUnannouncedChanges();
		if (changes.length) {
			provider.cache.onRepositoryChanged(e.repoPath, changes, {
				movedWorktrees: e.movedWorktrees,
				observedAt: e.observedAt,
			});
		}
	});
	service.watchService?.onDidChangeFetchHead(repoPath =>
		provider.cache.onRepositoryChanged(repoPath, ['lastFetched']),
	);
	return service;
}

/** The size of libuv's thread pool, which runs Node's file-system calls, as libuv reads it at its first use */
function getThreadPoolSize(): number {
	const size = Number.parseInt(env.UV_THREADPOOL_SIZE ?? '', 10);
	return Number.isNaN(size) ? 4 : Math.min(Math.max(size, 1), 1024);
}
