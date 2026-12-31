import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import * as l10n from '@vscode/l10n';
import type { Cache } from '@gitlens/git/cache.js';
import type { GitServiceContext } from '@gitlens/git/context.js';
import { StashApplyError, StashPushError } from '@gitlens/git/errors.js';
import type { GitStashCommit } from '@gitlens/git/models/commit.js';
import { GitCommit, GitCommitIdentity } from '@gitlens/git/models/commit.js';
import { GitFileChange } from '@gitlens/git/models/fileChange.js';
import type { GitFileStatus } from '@gitlens/git/models/fileStatus.js';
import { GitFileWorkingTreeStatus } from '@gitlens/git/models/fileStatus.js';
import type { GitStash } from '@gitlens/git/models/stash.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import type { GitOperationRunOptions } from '@gitlens/git/providers/operations.js';
import type { GitStashSubProvider, StashApplyResult } from '@gitlens/git/providers/stash.js';
import { countStringLength } from '@gitlens/utils/array.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { gate } from '@gitlens/utils/decorators/gate.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { skip } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import { normalizePath, splitPath } from '@gitlens/utils/path.js';
import { isMac } from '@gitlens/utils/platform.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type { Uri } from '@gitlens/utils/uri.js';
import { fileUri, joinUriPath, toFsPath } from '@gitlens/utils/uri.js';
import type { CliGitProviderInternal } from '../cliGitProvider.js';
import { gitFeaturesByVersion } from '../exec/features.js';
import type { Git } from '../exec/git.js';
import { getGitCommandError, GitError, GitErrors, isRunHookFailure, maxGitCliLength } from '../exec/git.js';
import type { IndexRefresher } from '../exec/indexRefresh.js';
import { refreshIndexAfter } from '../exec/indexRefresh.js';
import type { ParsedStash, ParsedStashWithFiles } from '../parsers/logParser.js';
import { getStashFilesOnlyLogParser, getStashLogParser } from '../parsers/logParser.js';
import { createCommitFileset } from './commitFilesetUtils.js';

/** The one ref a stash write moves: a push, pop, drop or store changes `refs/stash` or its reflog, never another ref */
const stashRefs: readonly string[] = ['refs/stash'];

export class StashGitSubProvider implements GitStashSubProvider {
	constructor(
		private readonly context: GitServiceContext,
		private readonly git: Git,
		private readonly cache: Cache,
		private readonly provider: CliGitProviderInternal,
		private readonly indexRefresher?: IndexRefresher,
	) {}

	@gate()
	@debug()
	async applyStash(
		repoPath: string,
		stashNameOrSha: string,
		options?: { deleteAfter?: boolean; index?: boolean },
		runOptions?: GitOperationRunOptions,
	): Promise<StashApplyResult> {
		if (!stashNameOrSha) return { conflicted: false };

		const args = ['stash', options?.deleteAfter ? 'pop' : 'apply'];
		if (options?.index) {
			args.push('--index');
		}
		args.push(stashNameOrSha);
		return this.applyStashCore(repoPath, args, options?.deleteAfter ? 'stash-pop' : 'stash-apply', runOptions);
	}

	private async applyStashCore(
		repoPath: string,
		args: string[],
		conflictCommand: 'stash-apply' | 'stash-pop',
		runOptions?: GitOperationRunOptions,
	): Promise<StashApplyResult> {
		// Only a clean pop is known to have moved `refs/stash`: a conflicted one keeps the entry
		let dropped = false;
		try {
			await refreshIndexAfter(this.indexRefresher, repoPath, () =>
				this.git.run({ cwd: repoPath, ...runOptions }, ...args),
			);
			dropped = conflictCommand === 'stash-pop';
			return { conflicted: false };
		} catch (ex) {
			if (isCancellationError(ex) || isRunHookFailure(ex)) throw ex;

			if (ex instanceof Error) {
				const msg: string = ex.message ?? '';
				if (
					(msg.includes('Auto-merging') && msg.includes('CONFLICT')) ||
					(ex instanceof GitError &&
						((ex.stdout?.includes('Auto-merging') && ex.stdout.includes('CONFLICT')) ||
							ex.stdout?.includes('needs merge')))
				) {
					this.context.hooks?.operations?.onConflicted?.(conflictCommand);
					return { conflicted: true };
				}
			}

			throw getGitCommandError(
				'stash-apply',
				ex,
				reason =>
					new StashApplyError(
						{ reason: reason ?? 'other', gitCommand: { repoPath: repoPath, args: args } },
						ex,
					),
			);
		} finally {
			// A conflicted, failed or cancelled apply may already have changed the stash list or working tree
			this.context.hooks?.cache?.onReset?.(repoPath, 'stashes', 'status');
			if (dropped) {
				this.context.hooks?.repository?.onChanged?.(repoPath, ['stash'], stashRefs);
			} else {
				this.context.hooks?.repository?.onChanged?.(repoPath, ['stash']);
			}
		}
	}

	@debug()
	async createStash(repoPath: string, message?: string): Promise<string | undefined> {
		const args = ['stash', 'create'];
		if (message) {
			args.push(message);
		}

		const result = await this.git.run({ cwd: repoPath }, ...args);
		return result.stdout.trim() || undefined;
	}

	@debug({ quiet: true })
	async getStash(
		repoPath: string,
		options?: {
			includeFiles?: boolean;
			reachableFrom?: string;
			similarityThreshold?: number | null;
		},
		cancellation?: AbortSignal,
	): Promise<GitStash | undefined> {
		if (repoPath == null) return undefined;

		// Resolve options against config up front so the cache key reflects the actual values used
		// to produce the cached payload — undefined inputs aren't conflated across config changes.
		const cfg = this.context.config;
		const includeFiles = options?.includeFiles ?? cfg?.commits.includeFileDetails?.(repoPath) ?? true;
		const similarityThreshold = includeFiles
			? (options?.similarityThreshold ?? cfg?.commits.similarityThreshold ?? null)
			: null;
		const reachableFrom = options?.reachableFrom;

		// Cache only the unfiltered stash list; reachability projection runs below by testing each
		// distinct stash parent against `reachableFrom` directly, so re-projecting is cheap
		const cacheKey = `f${includeFiles ? 1 : 0}|s${similarityThreshold ?? ''}`;

		const stash = await this.cache.getStash(
			repoPath,
			cacheKey,
			async (commonPath, _cacheable, signal) => {
				// Prefer the aggregate signal from the cache; fall back to the caller's cancellation.
				signal ??= cancellation;
				const parser = getStashLogParser(includeFiles);
				const args = [...parser.arguments];

				if (includeFiles) {
					args.push(`-M${similarityThreshold == null ? '' : `${similarityThreshold}%`}`);
				}

				const result = await this.git.run({ cwd: repoPath, cancellation: signal }, 'stash', 'list', ...args);

				const currentUser = await this.provider.config.getCurrentUser(repoPath);

				const stashes = new Map<string, GitStashCommit>();
				for (const s of parser.parse(result.stdout)) {
					stashes.set(s.sha, createStash(s, commonPath, currentUser));
				}

				return { repoPath: commonPath, stashes: stashes };
			},
			{ cancellation: cancellation },
		);

		if (stash == null || !reachableFrom || !stash.stashes.size) return stash;

		// Copy because the cached `stash.stashes` map is shared and must not be mutated.
		const stashes = new Map(stash.stashes);

		const reachableStashes = new Set<string>();

		// Metadata pass: a stash belongs on `reachableFrom` iff git's auto-prepended
		// `On <branch>: …` (or `WIP on <branch>: …`) prefix in the stash commit subject names
		// this branch. `stashOnRef` is parsed from %s in createStash, so this covers autostashes
		// and custom-reflog stashes too.
		for (const [sha, s] of stash.stashes) {
			if (s.stashOnRef === reachableFrom) {
				reachableStashes.add(sha);
			}
		}

		// Transitive pass for the rare detached-HEAD-on-stash chain (stash B created while HEAD
		// pointed at stash A). Such stashes have no `stashOnRef`, but if their parent is a stash
		// already marked reachable they should follow.
		let changed;
		do {
			changed = false;
			for (const [sha, s] of stash.stashes) {
				if (!reachableStashes.has(sha) && s.parents.some(p => reachableStashes.has(p))) {
					reachableStashes.add(sha);
					changed = true;
				}
			}
		} while (changed);

		for (const [sha] of stash.stashes) {
			if (!reachableStashes.has(sha)) {
				stashes.delete(sha);
			}
		}

		return { ...stash, stashes: stashes };
	}

	@debug({ quiet: true })
	async getStashCommitFiles(
		repoPath: string,
		ref: string,
		options?: { similarityThreshold?: number | null },
		cancellation?: AbortSignal,
	): Promise<GitFileChange[]> {
		const [stashFilesResult, stashUntrackedFilesResult] = await Promise.allSettled([
			// Don't include untracked files here, because we won't be able to tell them apart from added (and we need the untracked status)
			this.getStashCommitFilesCore(repoPath, ref, { untracked: false, ...options }, cancellation),
			// Check for any untracked files -- since git doesn't return them via `git stash list` :(
			// See https://stackoverflow.com/questions/12681529/
			this.getStashCommitFilesCore(repoPath, ref, { untracked: 'only', ...options }, cancellation),
		]);

		let files = getSettledValue(stashFilesResult);
		const untrackedFiles = getSettledValue(stashUntrackedFilesResult);

		if (files?.length && untrackedFiles?.length) {
			files.push(...untrackedFiles);
		} else {
			files = files ?? untrackedFiles;
		}

		return files ?? [];
	}

	private async getStashCommitFilesCore(
		repoPath: string,
		ref: string,
		options?: { similarityThreshold?: number | null; untracked?: boolean | 'only' },
		cancellation?: AbortSignal,
	): Promise<GitFileChange[] | undefined> {
		const args = [];
		if (options?.untracked) {
			args.push(options?.untracked === 'only' ? '--only-untracked' : '--include-untracked');
		}

		const similarityThreshold = options?.similarityThreshold ?? this.context.config?.commits.similarityThreshold;
		if (similarityThreshold != null) {
			args.push(`-M${similarityThreshold}%`);
		}

		const parser = getStashFilesOnlyLogParser();
		const result = await this.git.run(
			{ cwd: repoPath, cancellation: cancellation },
			'stash',
			'show',
			...args,
			...parser.arguments,
			ref,
		);

		const repoUri = fileUri(normalizePath(repoPath));
		for (const s of parser.parse(result.stdout)) {
			return (
				s.files?.map(
					f =>
						new GitFileChange(
							repoPath,
							f.path,
							(options?.untracked === 'only'
								? GitFileWorkingTreeStatus.Untracked
								: f.status) as GitFileStatus,
							joinUriPath(repoUri, normalizePath(f.path)),
							f.originalPath,
							f.originalPath != null ? joinUriPath(repoUri, normalizePath(f.originalPath)) : undefined,
							undefined,
							f.additions || f.deletions
								? {
										additions: f.additions ?? 0,
										deletions: f.deletions ?? 0,
										changes: 0,
									}
								: undefined,
							undefined,
							undefined,
							f.mode,
						),
				) ?? []
			);
		}

		return undefined;
	}

	@debug()
	async deleteStash(repoPath: string, stashName: string, sha?: string): Promise<void> {
		await this.deleteStashCore(repoPath, stashName, sha, { announce: true });
	}

	// Keyed without `options`, so a delete and a rename of the same stash share one drop: a second drop would take
	// the stash that moved up into its place
	@gate((rp, name, sha) => `${rp}\0${name}\0${sha ?? ''}`)
	private async deleteStashCore(
		repoPath: string,
		stashName: string,
		sha: string | undefined,
		options: { announce: boolean; verified?: boolean },
	): Promise<string | undefined> {
		if (!stashName) return undefined;

		if (!options.verified) {
			await this.verifyStashSha(repoPath, stashName, sha);
		}

		let result;
		try {
			result = await this.git.run({ cwd: repoPath }, 'stash', 'drop', stashName);
		} finally {
			if (options.announce) {
				this.announceStashChanged(repoPath);
			}
		}
		return result.stdout;
	}

	private async verifyStashSha(repoPath: string, stashName: string, sha: string | undefined): Promise<void> {
		if (!sha) return;

		const result = await this.git.run(
			{ cwd: repoPath, errors: 'ignore' },
			'show',
			'--format=%H',
			'--no-patch',
			stashName,
		);
		if (result.stdout.trim() !== sha) {
			throw new Error(l10n.t('Unable to delete stash; mismatch with stash number'));
		}
	}

	@debug()
	async renameStash(
		repoPath: string,
		stashName: string,
		sha: string,
		message: string,
		stashOnRef?: string,
	): Promise<void> {
		if (stashName) {
			await this.verifyStashSha(repoPath, stashName, sha);
		}

		// The drop and the store announce once, after both ran, even if the store fails
		try {
			await this.deleteStashCore(repoPath, stashName, sha, { announce: false, verified: true });
			await this.git.run(
				{ cwd: repoPath },
				'stash',
				'store',
				'-m',
				stashOnRef ? `On ${stashOnRef}: ${message}` : message,
				sha,
			);
		} finally {
			this.announceStashChanged(repoPath);
		}
	}

	@debug({ args: (repoPath, message, paths) => ({ repoPath: repoPath, message: message, paths: paths?.length }) })
	async saveStash(
		repoPath: string,
		message?: string,
		pathsOrUris?: (string | Uri)[],
		options?: { includeUntracked?: boolean; keepIndex?: boolean; onlyStaged?: boolean },
		runOptions?: GitOperationRunOptions,
	): Promise<void> {
		const paths = pathsOrUris?.map(toFsPath);
		if (!paths?.length) {
			await this.stashPushCore(repoPath, message, options, runOptions);
			return;
		}

		await this.git.ensureSupports('git:stash:push:pathspecs', (requiredVersion, installedVersion) =>
			l10n.t(
				'Stashing individual files requires a newer version of Git (>= {0}) than is currently installed ({1}). Please retry by stashing everything or install a more recent version of Git and try again.',
				requiredVersion,
				installedVersion,
			),
		);

		const relativePaths = paths.map(p => splitPath(p, repoPath)[0]);
		const pathspecs = relativePaths.map(p => `:(literal)${p}`);

		const stdin = await this.git.supports('git:stash:push:stdin');

		// If we don't support stdin, then error out if we are over the maximum allowed git cli length
		if (!stdin && countStringLength(pathspecs) > maxGitCliLength) {
			await this.git.ensureSupports('git:stash:push:stdin', (requiredVersion, installedVersion) =>
				l10n.t(
					'Stashing so many files ({0}) at once requires a newer version of Git (>= {1}) than is currently installed ({2}). Please retry by stashing fewer files or install a more recent version of Git and try again.',
					pathspecs.length,
					requiredVersion,
					installedVersion,
				),
			);
		}

		if (stdin && !options?.onlyStaged) {
			await this.storeSelectedPathsStash(
				repoPath,
				message,
				paths.map(p => splitPath(p, repoPath)[0]),
				options,
				runOptions,
			);
			return;
		}

		const deletedPaths = options?.onlyStaged ? [] : await this.getStagedDeletions(repoPath, paths);

		await this.stashSelectedPaths(
			repoPath,
			message,
			relativePaths,
			deletedPaths,
			{ ...options, stdin: stdin },
			runOptions,
		);
	}

	// SEE: git's builtin/stash.c `do_push_stash` stores the stash, then its pathspec cleanup `git add` dies on a path
	// in neither the index nor the working tree (a staged deletion or rename source), so such paths stay out of the push
	private async getStagedDeletions(repoPath: string, paths: string[]): Promise<string[]> {
		let result;
		try {
			result = await this.git.run(
				{ cwd: repoPath },
				'diff-index',
				'--cached',
				'--name-only',
				'-z',
				'--no-renames',
				'--diff-filter=D',
				'HEAD',
			);
		} catch {
			return [];
		}

		const deleted = new Set(result.stdout.split('\0').filter(Boolean));
		if (!deleted.size) return [];

		const missing: string[] = [];
		for (const p of paths) {
			const [relativePath] = splitPath(p, repoPath);
			if (deleted.has(relativePath) && !(await pathExists(p))) {
				missing.push(relativePath);
			}
		}
		return missing;
	}

	// SEE: after storing, a pathspec `git stash push` puts every pathspec on the command line of its own `clean`, `add`
	// and `diff-index` (`do_push_stash` in git's builtin/stash.c), past Windows' limit for a large selection
	private async storeSelectedPathsStash(
		repoPath: string,
		message: string | undefined,
		selectedPaths: string[],
		options: { includeUntracked?: boolean; keepIndex?: boolean } | undefined,
		runOptions?: GitOperationRunOptions,
	): Promise<void> {
		// KEEP: git reports paths composed on macOS, where a selected path can come decomposed
		const normalize = isMac ? (path: string) => path.normalize('NFC') : (path: string) => path;
		const selected = new Set(selectedPaths.map(normalize));
		const isSelected = (gitPath: string): boolean => {
			if (selected.has('')) return true;

			const path = normalize(gitPath);

			for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
				if (selected.has(path.substring(0, i))) return true;
			}
			return selected.has(path);
		};

		const keepIndex = options?.keepIndex && !options.includeUntracked;

		let stash;
		try {
			stash = await this.createSelectedPathsStash(repoPath, message, selectedPaths, isSelected);
		} catch (ex) {
			if (ex instanceof StashPushError || isCancellationError(ex)) throw ex;

			throw getGitCommandError('stash-push', ex, reason => new StashPushError({ reason: reason ?? 'other' }, ex));
		}

		if (stash == null) {
			throw new StashPushError({ reason: 'nothingToSave' });
		}

		try {
			await this.git.run(
				{ cwd: repoPath, ...runOptions },
				'stash',
				'store',
				'-q',
				'-m',
				stash.message,
				stash.sha,
			);
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			throw new StashPushError({ reason: 'other' }, ex);
		}

		try {
			const target = `${stash.sha}^${keepIndex ? 2 : 1}`;
			const getPaths = async (filter: 'A' | 'D') =>
				splitNul(
					(
						await this.git.run(
							{ cwd: repoPath },
							'diff-tree',
							'-r',
							'-z',
							'--name-only',
							'--no-renames',
							'--ignore-submodules',
							`--diff-filter=${filter}`,
							stash.sha,
							target,
						)
					).stdout,
				);
			const [restored, removed] = await Promise.all([getPaths('A'), getPaths('D')]);
			await ensureNoUnstashedFiles(repoPath, restored, new Set([...stash.untracked, ...removed]));

			await refreshIndexAfter(this.indexRefresher, repoPath, async () => {
				if (stash.worktreeChanged.length) {
					await this.git.run(
						{ cwd: repoPath, ...runOptions, stdin: `${stash.worktreeChanged.join('\0')}\0` },
						'update-index',
						'-z',
						'--add',
						'--remove',
						'--stdin',
					);
				}
				await this.git.run({ cwd: repoPath, ...runOptions }, 'update-index', '-q', '--refresh');

				if (stash.untracked.length) {
					await removeFiles(repoPath, stash.untracked);
					await this.git.run(
						{ cwd: repoPath, ...runOptions, stdin: `${stash.untracked.join('\0')}\0` },
						'update-index',
						'-z',
						'--force-remove',
						'--stdin',
					);
				}

				// SEE: git-read-tree(1), "Two Tree Merge": only paths that differ between the two trees change, and it refuses
				// before changing any when a file no longer matches the first tree
				await this.git.run(
					{ cwd: repoPath, ...runOptions },
					'read-tree',
					'-m',
					'-u',
					'--no-sparse-checkout',
					'--no-recurse-submodules',
					stash.sha,
					target,
				);
			});
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			Logger.error(ex, 'Unable to update the working tree after stashing by path');
			throw new StashPushError({ reason: 'workingTreeNotUpdated' }, ex);
		} finally {
			this.context.hooks?.cache?.onReset?.(repoPath, 'stashes', 'status', 'diff', 'tracking');
			this.context.hooks?.repository?.onChanged?.(repoPath, ['stash', 'index'], stashRefs);
		}
	}

	private async createSelectedPathsStash(
		repoPath: string,
		message: string | undefined,
		selectedPaths: string[],
		isSelected: (path: string) => boolean,
	): Promise<{ sha: string; message: string; worktreeChanged: string[]; untracked: string[] } | undefined> {
		const [headResult, branchResult, indexTreeResult, identResult] = await Promise.allSettled([
			this.git.run({ cwd: repoPath }, 'log', '-1', '--no-show-signature', '--format=%H%x00%h%x00%s', 'HEAD'),
			this.git.run({ cwd: repoPath }, 'symbolic-ref', '-q', 'HEAD'),
			this.git.run({ cwd: repoPath }, 'write-tree'),
			this.git.run({ cwd: repoPath }, 'var', 'GIT_COMMITTER_IDENT'),
		]);
		if (headResult.status === 'rejected') throw headResult.reason;
		if (indexTreeResult.status === 'rejected') throw indexTreeResult.reason;

		const [head, abbrev, subject] = headResult.value.stdout.trim().split('\0');
		const branch =
			getSettledValue(branchResult)
				?.stdout.trim()
				.replace(/^refs\/heads\//, '') || '(no branch)';
		// SEE: `git stash` falls back to "git stash <git@stash>" when no identity is configured (builtin/stash.c)
		const identEnv =
			identResult.status === 'rejected'
				? {
						GIT_AUTHOR_NAME: 'git stash',
						GIT_AUTHOR_EMAIL: 'git@stash',
						GIT_COMMITTER_NAME: 'git stash',
						GIT_COMMITTER_EMAIL: 'git@stash',
					}
				: undefined;
		const headline = `${branch}: ${abbrev} ${subject}`;

		await using index = await this.provider.staging.createTemporaryIndex(repoPath, 'current');
		await this.git.run({ cwd: repoPath, env: index.env }, 'reset', '-q', 'HEAD', '--', ':/');
		await this.runWithLiteralPathsFromStdin(
			repoPath,
			['reset', '-q', indexTreeResult.value.stdout.trim()],
			selectedPaths,
			{ env: index.env },
		);

		const indexTree = (await this.git.run({ cwd: repoPath, env: index.env }, 'write-tree')).stdout.trim();
		const indexChanged = splitNul(
			(
				await this.git.run(
					{ cwd: repoPath, env: index.env },
					'diff-index',
					'--cached',
					'--name-only',
					'-z',
					'--no-renames',
					'HEAD',
				)
			).stdout,
		);
		const untracked = splitNul(
			(await this.git.run({ cwd: repoPath, env: index.env }, 'ls-files', '-z', '--others', '--exclude-standard'))
				.stdout,
		).filter(p => !p.endsWith('/') && isSelected(p));

		const worktreeChanged = splitNul(
			(
				await this.git.run(
					{ cwd: repoPath, env: index.env },
					'diff-files',
					'--ignore-submodules',
					'--name-only',
					'-z',
				)
			).stdout,
		).filter(isSelected);
		if (worktreeChanged.length) {
			await this.git.run(
				{ cwd: repoPath, env: index.env, stdin: `${worktreeChanged.join('\0')}\0` },
				'update-index',
				'-z',
				'--add',
				'--remove',
				'--stdin',
			);
		}
		const worktreeTree = (await this.git.run({ cwd: repoPath, env: index.env }, 'write-tree')).stdout.trim();

		let untrackedTree: string | undefined;
		if (untracked.length) {
			await using untrackedIndex = await this.provider.staging.createTemporaryIndex(repoPath, 'empty');
			await this.git.run(
				{ cwd: repoPath, env: untrackedIndex.env, stdin: `${untracked.join('\0')}\0` },
				'update-index',
				'-z',
				'--add',
				'--stdin',
			);
			untrackedTree = (
				await this.git.run({ cwd: repoPath, env: untrackedIndex.env }, 'write-tree')
			).stdout.trim();
		}

		if (!indexChanged.length && !untracked.length) {
			const headTree = (await this.git.run({ cwd: repoPath }, 'rev-parse', `${head}^{tree}`)).stdout.trim();
			if (worktreeTree === headTree) return undefined;
		}

		const indexCommit = await this.commitTree(repoPath, indexTree, [head], `index on ${headline}`, identEnv);
		const parents = [head, indexCommit];
		if (untrackedTree != null) {
			parents.push(
				await this.commitTree(repoPath, untrackedTree, [], `untracked files on ${headline}`, identEnv),
			);
		}

		const stashMessage = message ? `On ${branch}: ${message}` : `WIP on ${headline}`;
		return {
			sha: await this.commitTree(repoPath, worktreeTree, parents, stashMessage, identEnv),
			message: stashMessage,
			worktreeChanged: worktreeChanged,
			untracked: untracked,
		};
	}

	// KEEP: `git stash` never signs its commits; `commit-tree` would honor `commit.gpgSign` and prompt for each
	private async commitTree(
		repoPath: string,
		tree: string,
		parents: string[],
		message: string,
		env: Record<string, string> | undefined,
	): Promise<string> {
		const result = await this.git.run(
			{ cwd: repoPath, env: env, stdin: message },
			'commit-tree',
			'--no-gpg-sign',
			...parents.flatMap(p => ['-p', p]),
			tree,
		);
		return result.stdout.trim();
	}

	private async runWithLiteralPathsFromStdin(
		repoPath: string,
		args: string[],
		paths: string[],
		runOptions?: GitOperationRunOptions,
	): Promise<void> {
		await this.git.run(
			{ cwd: repoPath, ...runOptions, stdin: paths.map(p => `:(literal)${p}`).join('\0') },
			...args,
			'--pathspec-from-file=-',
			'--pathspec-file-nul',
		);
	}

	// SEE: a pathspec `git stash push` records the whole index (`do_create_stash` in git's builtin/stash.c), and
	// `--staged` ignores pathspecs (`stash_staged`), so stash from an index holding only the selected paths
	private async stashSelectedPaths(
		repoPath: string,
		message: string | undefined,
		relativePaths: string[],
		deletedPaths: string[],
		options: { includeUntracked?: boolean; keepIndex?: boolean; onlyStaged?: boolean; stdin: boolean },
		runOptions?: GitOperationRunOptions,
	): Promise<void> {
		const pathspecs = relativePaths.map(p => `:(literal)${p}`);
		const deletedPathspecs = new Set(deletedPaths.map(p => `:(literal)${p}`));
		const pushPathspecs = pathspecs.filter(p => !deletedPathspecs.has(p));
		const onlyStaged = options.onlyStaged || !pushPathspecs.length;

		const indexTree = (await this.git.run({ cwd: repoPath }, 'write-tree')).stdout.trim();

		const stdin = options.stdin ? pathspecs.join('\0') : undefined;
		const pathspecArgs =
			stdin != null ? ['--pathspec-from-file=-', '--pathspec-file-nul', '--'] : ['--', ...pathspecs];

		const keepIndex = !options.onlyStaged && options.keepIndex && !options.includeUntracked;

		{
			// KEEP: start from a copy of the real index, not `ls-tree HEAD`, so stash's index refresh reuses its stat data
			await using index = await this.provider.staging.createTemporaryIndex(repoPath, 'current');
			await this.git.run({ cwd: repoPath, env: index.env }, 'reset', '-q', 'HEAD', '--', ':/');
			await this.git.run(
				{ cwd: repoPath, env: index.env, stdin: stdin },
				'reset',
				'-q',
				indexTree,
				...pathspecArgs,
			);
			await this.stashPushCore(
				repoPath,
				message,
				onlyStaged
					? { onlyStaged: true }
					: {
							includeUntracked: options.includeUntracked,
							keepIndex: keepIndex,
							pathspecs: pushPathspecs,
						},
				{ ...runOptions, env: { ...runOptions?.env, ...index.env } },
			);
		}

		try {
			await refreshIndexAfter(this.indexRefresher, repoPath, async () => {
				// SEE: git's read-cache.c `ie_modified` takes a size change as a modification without reading the file, so
				// re-add the entries: the stash rewrote these files (with line-ending conversion) through another index
				await this.git.run(
					{ cwd: repoPath, ...runOptions, stdin: relativePaths.join('\0') },
					'update-index',
					'-z',
					'--force-remove',
					'--stdin',
				);
				await this.git.run(
					{ cwd: repoPath, ...runOptions, stdin: stdin },
					'reset',
					'-q',
					keepIndex ? indexTree : 'HEAD',
					...pathspecArgs,
				);
				if (!keepIndex && deletedPaths.length) {
					await this.git.run(
						{ cwd: repoPath },
						'checkout',
						'HEAD',
						'--',
						...deletedPaths.map(p => `:(literal)${p}`),
					);
				}
			});
		} finally {
			this.context.hooks?.cache?.onReset?.(repoPath, 'status', 'diff', 'tracking');
			this.context.hooks?.repository?.onChanged?.(repoPath, ['index']);
		}
	}

	private async stashPushCore(
		repoPath: string,
		message?: string,
		options?: {
			includeUntracked?: boolean;
			keepIndex?: boolean;
			onlyStaged?: boolean;
			pathspecs?: string[];
		},
		runOptions?: GitOperationRunOptions,
	): Promise<void> {
		const params = ['stash', 'push'];

		if ((options?.includeUntracked || options?.pathspecs?.length) && !options?.onlyStaged) {
			params.push('--include-untracked');
		}

		// `git stash push --keep-index --include-untracked -- <pathspec>` hits a bug in git when the
		// pathspec names an untracked file: the restoring checkout can't match an untracked path in the
		// index tree, so it fails and the staged changes are lost.
		//
		// $ mkdir stash-test && cd stash-test && git init
		// $ echo a > a.txt
		// $ git add a.txt
		// $ git commit -m init
		// $ echo b > b.txt
		// $ git stash push --keep-index --include-untracked -- b.txt
		// Saved working directory and index state WIP on main: 8a280fe init
		// error: pathspec ':(prefix:0)b.txt' did not match any file(s) known to git
		//
		// Only suppress --keep-index for that case — when the selection actually includes untracked
		// files (`includeUntracked`) AND we're stashing by pathspec. Keying off `includeUntracked` (the
		// caller's intent) rather than the `--include-untracked` flag is deliberate: we add
		// `--include-untracked` to every pathspec push above as a safety net, but a tracked-only
		// selection can — and must — still keep the index intact.
		if (options?.keepIndex && !(options?.includeUntracked && options?.pathspecs?.length)) {
			params.push('--keep-index');
		}

		if (options?.onlyStaged) {
			if (await this.git.supports('git:stash:push:staged')) {
				params.push('--staged');
			} else {
				throw new Error(
					l10n.t(
						'Git version {0} or higher is required for --staged',
						String(gitFeaturesByVersion.get('git:stash:push:staged')),
					),
				);
			}
		}

		if (message) {
			params.push('-m', message);
		}

		params.push('--', ...(options?.pathspecs ?? []));

		let nothingToSave = false;
		try {
			const result = await refreshIndexAfter(this.indexRefresher, repoPath, () =>
				this.git.run({ cwd: repoPath, ...runOptions }, ...params),
			);
			if (GitErrors.stashNothingToSave.test(result.stdout)) {
				nothingToSave = true;
				throw new StashPushError({
					reason: 'nothingToSave',
					gitCommand: { repoPath: repoPath, args: params },
				});
			}
		} catch (ex) {
			if (ex instanceof StashPushError || isCancellationError(ex) || isRunHookFailure(ex)) throw ex;

			throw getGitCommandError(
				'stash-push',
				ex,
				reason =>
					new StashPushError(
						{ reason: reason ?? 'other', gitCommand: { repoPath: repoPath, args: params } },
						ex,
					),
			);
		} finally {
			// A failed or cancelled push may already have stashed, and reset the working tree; one with nothing to
			// save changed nothing
			if (!nothingToSave) {
				this.context.hooks?.cache?.onReset?.(repoPath, 'stashes', 'status');
				this.context.hooks?.repository?.onChanged?.(repoPath, ['stash'], stashRefs);
			}
		}
	}

	@debug()
	async saveSnapshot(repoPath: string, message?: string): Promise<void> {
		const result = await this.git.run({ cwd: repoPath }, 'stash', 'create');
		const id = result.stdout.trim() || undefined;
		if (id == null) return;

		const args = [];
		if (message) {
			args.push('-m', message);
		}
		try {
			await this.git.run({ cwd: repoPath }, 'stash', 'store', ...args, id);
		} finally {
			this.announceStashChanged(repoPath);
		}
	}

	/** For a drop or store, which move `refs/stash` (or its reflog, the rest of the list) */
	private announceStashChanged(repoPath: string): void {
		this.context.hooks?.cache?.onReset?.(repoPath, 'stashes');
		this.context.hooks?.repository?.onChanged?.(repoPath, ['stash'], stashRefs);
	}
}

export function convertStashesToStdin(stashOrStashes: GitStash | ReadonlyMap<string, GitStashCommit> | undefined): {
	readonly stdin: string | undefined;
	readonly stashes: Map<string, GitStashCommit>;
	readonly remappedIds: Map<string, string>;
} {
	const remappedIds = new Map<string, string>();
	if (stashOrStashes == null) return { stdin: undefined, stashes: new Map(), remappedIds: remappedIds };

	let stdin: string | undefined;
	const original = 'stashes' in stashOrStashes ? stashOrStashes.stashes : stashOrStashes;
	const stashes = new Map<string, GitStashCommit>(original);

	if (original.size) {
		stdin = '';
		for (const stash of original.values()) {
			stdin += `${stash.sha.substring(0, 9)}\n`;
			// Include the stash's 2nd (index files) and 3rd (untracked files) parents (if they aren't already in the map)
			for (const p of skip(stash.parents, 1)) {
				remappedIds.set(p, stash.sha);

				if (!stashes.has(p)) {
					stashes.set(p, stash);
					stdin += `${p.substring(0, 9)}\n`;
				}
			}
		}
	}

	return { stdin: stdin || undefined, stashes: stashes, remappedIds: remappedIds };
}

const stashSummaryRegex =
	// oxlint-disable-next-line no-control-regex
	/(?:(?:(?<wip>WIP) on|On) (?<onref>[^/](?!.*\/\.)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[^\x00-\x1F\x7F ~^:?*[\\]+[^./]):\s*)?(?<summary>.*)$/s;

function createStash(
	s: ParsedStash | ParsedStashWithFiles,
	repoPath: string,
	currentUser: GitUser | undefined,
): GitStashCommit {
	// `onRef` comes from the commit subject (%s), which git always prefixes with `On <branch>: …`
	// or `WIP on <branch>: …`. This holds even when the reflog message was customized
	// (autostash, `git stash store -m "…"`), so it's a reliable source
	let onRef: string | undefined;
	const subjectMatch = stashSummaryRegex.exec((s.commitSubject ?? '').trim());
	if (subjectMatch?.groups?.onref) {
		onRef = subjectMatch.groups.onref;
	}

	// The user-visible display message is derived from the reflog subject (%gs) so that short
	// custom messages like "wip", "q", or "show args" stay as the user wrote them instead of
	// being replaced by the verbose git-auto subject
	let message = s.summary.trim();
	const reflogMatch = stashSummaryRegex.exec(message);
	if (reflogMatch?.groups != null) {
		const summary = reflogMatch.groups.summary.trim();
		if (summary.length === 0) {
			message = 'WIP';
		} else if (reflogMatch.groups.wip) {
			message = `WIP: ${summary}`;
		} else {
			message = summary;
		}
	}

	const index = message.indexOf('\n');

	return new GitCommit(
		repoPath,
		s.sha,
		new GitCommitIdentity(
			currentUser?.name ?? '',
			currentUser?.email,
			new Date(Number(s.authorDate) * 1000),
			undefined,
			true,
		),
		new GitCommitIdentity(
			currentUser?.name ?? '',
			currentUser?.email,
			new Date(Number(s.committedDate) * 1000),
			undefined,
			true,
		),
		index !== -1 ? message.substring(0, index) : message,
		s.parents.split(' ') ?? [],
		message,
		createCommitFileset(s, repoPath, undefined),
		s.stats,
		undefined,
		undefined,
		s.stashName,
		onRef,
	) as GitStashCommit;
}

// KEEP: match the case exactly, since a case-insensitive file system also finds the other side of a case-only rename,
// but on macOS not the Unicode form, since it can store a name decomposed while git reports it composed
async function pathExists(path: string): Promise<boolean> {
	const normalize = isMac ? (name: string) => name.normalize('NFC') : (name: string) => name;
	const name = normalize(basename(path));
	try {
		return (await readdir(dirname(path))).some(n => normalize(n) === name);
	} catch {
		return false;
	}
}

// SEE: since 2.34 `git read-tree -u` overwrites ignored files in the way of the paths it writes, and the stash holds none
async function ensureNoUnstashedFiles(repoPath: string, paths: string[], stashed: Set<string>): Promise<void> {
	const folders = new Set<string>();
	const root = await realpath(repoPath);

	const getPathOnDisk = async (path: string): Promise<string> => {
		const onDisk = normalizePath(relative(root, await realpath(join(repoPath, path)))).normalize('NFC');
		return onDisk.toLowerCase() === path.normalize('NFC').toLowerCase() ? onDisk : path;
	};

	const ensureStashed = async (path: string): Promise<void> => {
		if (stashed.has(path) || stashed.has(await getPathOnDisk(path).catch(() => path))) return;

		const stats = await lstat(join(repoPath, path));
		if (!stats.isDirectory()) throw new Error(`'${path}' is in the way and is not in the stash`);

		for (const name of await readdir(join(repoPath, path))) {
			await ensureStashed(`${path}/${name}`);
		}
	};

	const isOccupied = async (path: string): Promise<boolean> => {
		for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
			const folder = path.substring(0, i);
			if (folders.has(folder)) continue;

			const stats = await lstat(join(repoPath, folder)).catch(() => undefined);
			if (stats == null) return false;

			if (!stats.isDirectory()) {
				await ensureStashed(folder);
				return false;
			}

			folders.add(folder);
		}
		return pathExists(join(repoPath, path));
	};

	for (const path of paths) {
		if (await isOccupied(path)) {
			await ensureStashed(path);
		}
	}
}

async function removeFiles(repoPath: string, paths: string[]): Promise<void> {
	await Promise.all(paths.map(p => unlink(join(repoPath, p))));

	const dirs = new Set<string>();
	for (const p of paths) {
		for (let dir = dirname(p); dir !== '.' && !dirs.has(dir); dir = dirname(dir)) {
			dirs.add(dir);
		}
	}

	for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
		await rmdir(join(repoPath, dir)).catch(() => undefined);
	}
}

function splitNul(value: string): string[] {
	return value.split('\0').filter(Boolean);
}
