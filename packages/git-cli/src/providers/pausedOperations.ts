import { readdir } from 'fs';
import { readFile, stat } from 'fs/promises';
import * as l10n from '@vscode/l10n';
import type { Cache } from '@gitlens/git/cache.js';
import type { GitServiceContext } from '@gitlens/git/context.js';
import { PausedOperationAbortError, PausedOperationContinueError } from '@gitlens/git/errors.js';
import type {
	GitCherryPickStatus,
	GitMergeStatus,
	GitPausedOperationStatus,
	GitRebaseStatus,
	GitRevertStatus,
} from '@gitlens/git/models/pausedOperationStatus.js';
import type { GitBranchReference, GitTagReference } from '@gitlens/git/models/reference.js';
import type { GitDir } from '@gitlens/git/models/repository.js';
import type { GitPausedOperationsSubProvider } from '@gitlens/git/providers/pausedOperations.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { gate } from '@gitlens/utils/decorators/gate.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { joinPaths } from '@gitlens/utils/path.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type { CacheController } from '@gitlens/utils/promiseCache.js';
import type { CliGitProviderInternal } from '../cliGitProvider.js';
import type { Git } from '../exec/git.js';
import { getGitCommandError } from '../exec/git.js';
import type { IndexRefresher } from '../exec/indexRefresh.js';
import { refreshIndexAfter } from '../exec/indexRefresh.js';

const todoCommitRegex = /^(?:p(?:ick)?|revert)\s+([a-f0-9]+)(?:\s+(.+))?$/i;

type Operation = 'cherry-pick' | 'merge' | 'rebase-apply' | 'rebase-merge' | 'revert' | 'sequencer';

// Note: 'sequencer' is checked after specific HEAD files since those take precedence
// The sequencer directory is used for multi-commit cherry-picks/reverts
const orderedOperations: Operation[] = ['rebase-apply', 'rebase-merge', 'merge', 'cherry-pick', 'revert', 'sequencer'];

const rebaseStepFiles = {
	'rebase-apply': { number: 'next', total: 'last' },
	'rebase-merge': { number: 'msgnum', total: 'end' },
} as const;

const fingerprintFiles: Record<Operation, string[][]> = {
	'cherry-pick': [['CHERRY_PICK_HEAD']],
	merge: [['MERGE_HEAD']],
	revert: [['REVERT_HEAD']],
	'rebase-apply': [
		['REBASE_HEAD'],
		['rebase-apply', 'next'],
		['rebase-apply', 'last'],
		['rebase-apply', 'onto'],
		['rebase-apply', 'head-name'],
		['rebase-apply', 'orig-head'],
	],
	'rebase-merge': [
		['REBASE_HEAD'],
		['rebase-merge', 'msgnum'],
		['rebase-merge', 'end'],
		['rebase-merge', 'onto'],
		['rebase-merge', 'head-name'],
		['rebase-merge', 'orig-head'],
	],
	sequencer: [],
};

export class PausedOperationsGitSubProvider implements GitPausedOperationsSubProvider {
	constructor(
		private readonly context: GitServiceContext,
		private readonly git: Git,
		private readonly cache: Cache,
		private readonly provider: CliGitProviderInternal,
		private readonly indexRefresher?: IndexRefresher,
	) {}

	/**
	 * Whether git's dir holds a sentinel of an in-progress operation (presence only — no content is parsed,
	 * so it also answers `true` for states `getPausedOperationStatus` can't describe, e.g. a stopped `git am`).
	 * Rejects when git's dir can't be resolved or read
	 */
	@debug({ quiet: true })
	async hasPausedOperation(repoPath: string, cancellation?: AbortSignal): Promise<boolean> {
		const gitDir = await this.provider.config.getGitDir(repoPath);
		const operations = await this.scanGitDir(gitDir);
		if (cancellation?.aborted) throw new CancellationError();

		for (const operation of operations) {
			// A bare leftover `sequencer` dir isn't in progress; git itself checks for `sequencer/todo`
			if (operation !== 'sequencer') return true;
		}
		if (!operations.has('sequencer')) return false;

		try {
			await stat(joinPaths(gitDir.uri.fsPath, 'sequencer', 'todo'));
			return true;
		} catch (ex) {
			if ((ex as NodeJS.ErrnoException).code === 'ENOENT') return false;
			throw ex;
		}
	}

	/** Lists the operation sentinels in git's dir; rejects if the dir can't be read */
	private scanGitDir(gitDir: GitDir): Promise<Set<Operation>> {
		return new Promise<Set<Operation>>((resolve, reject) => {
			readdir(gitDir.uri.fsPath, { withFileTypes: true }, (err, entries) => {
				if (err != null) {
					reject(err);
					return;
				}

				const operations = new Set<Operation>();
				for (const entry of entries) {
					if (entry.isFile()) {
						switch (entry.name) {
							case 'CHERRY_PICK_HEAD':
								operations.add('cherry-pick');
								break;
							case 'MERGE_HEAD':
								operations.add('merge');
								break;
							case 'REVERT_HEAD':
								operations.add('revert');
								break;
						}
					} else if (entry.isDirectory()) {
						switch (entry.name) {
							case 'rebase-apply':
								operations.add('rebase-apply');
								break;
							case 'rebase-merge':
								operations.add('rebase-merge');
								break;
							case 'sequencer':
								// The sequencer directory is used for multi-commit cherry-picks/reverts
								// We'll determine the type by reading the todo file later
								operations.add('sequencer');
								break;
						}
					}
				}

				resolve(operations);
			});
		});
	}

	@debug({ quiet: true })
	getPausedOperationStatus(
		repoPath: string,
		options?: { force?: boolean },
		cancellation?: AbortSignal,
	): Promise<GitPausedOperationStatus | undefined> {
		const scope = getScopedLogger();

		// A forced read drops the cached status and reads it again anyway, so it has nothing to wait for
		const validation = options?.force ? undefined : this.cache.validateBeforeRead(repoPath);
		return validation != null
			? validation.then(() => this.readPausedOperationStatus(repoPath, options, scope, cancellation))
			: this.readPausedOperationStatus(repoPath, options, scope, cancellation);
	}

	private readonly _fingerprints = new WeakMap<Promise<GitPausedOperationStatus | undefined>, string>();

	private async readPausedOperationStatus(
		repoPath: string,
		options: { force?: boolean } | undefined,
		scope: ScopedLogger | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<GitPausedOperationStatus | undefined> {
		const map = this.cache.pausedOperationStatus;

		let gitDir: GitDir;
		let operations: Set<Operation>;
		try {
			gitDir = await this.provider.config.getGitDir(repoPath);
			operations = await this.scanGitDir(gitDir);
		} catch {
			map.delete(repoPath);
			return undefined;
		}

		if (!operations.size) {
			map.delete(repoPath);
			return undefined;
		}

		const fingerprint = await this.readFingerprint(gitDir, operations);
		if (cancellation?.aborted) throw new CancellationError();

		const read = async (
			cacheable: CacheController,
			signal?: AbortSignal,
		): Promise<GitPausedOperationStatus | undefined> => {
			const sortedOperations = [...operations].sort(
				(a, b) => orderedOperations.indexOf(a) - orderedOperations.indexOf(b),
			);
			scope?.info(`Detected paused operations: ${sortedOperations.join(', ')}`);

			const operation = sortedOperations[0];
			switch (operation) {
				case 'cherry-pick': {
					const result = await this.git.run(
						{ cwd: repoPath, cancellation: signal, errors: 'ignore' },
						'rev-parse',
						'--quiet',
						'--verify',
						'CHERRY_PICK_HEAD',
					);
					if (result.completion.status === 'cancelled' || signal?.aborted) {
						throw new CancellationError();
					}

					const cherryPickHead = result.stdout.trim();
					if (!cherryPickHead) {
						scope?.addExitInfo('No CHERRY_PICK_HEAD found');
						cacheable.invalidate();
						return undefined;
					}

					const [branchResult, mergeBaseResult, messageResult] = await Promise.allSettled([
						this.provider.branches.getCurrentBranchReference(repoPath, signal),
						this.provider.refs.getMergeBase(repoPath, 'CHERRY_PICK_HEAD', 'HEAD', undefined, signal),
						this.getCommitMessage(repoPath, cherryPickHead, signal),
					]);
					if (signal?.aborted) throw new CancellationError();

					const current = getSettledValue(branchResult)!;
					const mergeBase = getSettledValue(mergeBaseResult);
					const message = getSettledValue(messageResult);

					return {
						type: 'cherry-pick',
						repoPath: repoPath,
						mergeBase: mergeBase,
						HEAD: createReference(cherryPickHead, repoPath, { refType: 'revision', message: message }),
						current: current,
						incoming: createReference(cherryPickHead, repoPath, {
							refType: 'revision',
							message: message,
						}),
					} satisfies GitCherryPickStatus;
				}
				case 'merge': {
					const result = await this.git.run(
						{ cwd: repoPath, cancellation: signal, errors: 'ignore' },
						'rev-parse',
						'--quiet',
						'--verify',
						'MERGE_HEAD',
					);
					if (result.completion.status === 'cancelled' || signal?.aborted) {
						throw new CancellationError();
					}

					const mergeHead = result.stdout.trim();
					if (!mergeHead) {
						scope?.addExitInfo('No MERGE_HEAD found');
						cacheable.invalidate();
						return undefined;
					}

					const [branchResult, mergeBaseResult, possibleSourceBranchesResult] = await Promise.allSettled([
						this.provider.branches.getCurrentBranchReference(repoPath, signal),
						this.provider.refs.getMergeBase(repoPath, 'MERGE_HEAD', 'HEAD', undefined, signal),
						this.provider.branches.getBranchesWithCommits(
							repoPath,
							['MERGE_HEAD'],
							undefined,
							{ all: true, mode: 'pointsAt' },
							signal,
						),
					]);

					if (signal?.aborted) throw new CancellationError();

					const current = getSettledValue(branchResult)!;
					const mergeBase = getSettledValue(mergeBaseResult);
					const possibleSourceBranches = getSettledValue(possibleSourceBranchesResult);

					return {
						type: 'merge',
						repoPath: repoPath,
						mergeBase: mergeBase,
						HEAD: createReference(mergeHead, repoPath, { refType: 'revision' }),
						current: current,
						incoming:
							possibleSourceBranches?.length === 1
								? createReference(possibleSourceBranches[0], repoPath, {
										refType: 'branch',
										name: possibleSourceBranches[0],
										remote: false,
									})
								: createReference(mergeHead, repoPath, { refType: 'revision' }),
					} satisfies GitMergeStatus;
				}
				case 'revert': {
					const result = await this.git.run(
						{ cwd: repoPath, cancellation: signal, errors: 'ignore' },
						'rev-parse',
						'--quiet',
						'--verify',
						'REVERT_HEAD',
					);
					if (result.completion.status === 'cancelled' || signal?.aborted) {
						throw new CancellationError();
					}

					const revertHead = result.stdout.trim();
					if (!revertHead) {
						scope?.addExitInfo('No REVERT_HEAD found');
						cacheable.invalidate();
						return undefined;
					}

					const [branchResult, mergeBaseResult, messageResult] = await Promise.allSettled([
						this.provider.branches.getCurrentBranchReference(repoPath, signal),
						this.provider.refs.getMergeBase(repoPath, 'REVERT_HEAD', 'HEAD', undefined, signal),
						this.getCommitMessage(repoPath, revertHead, signal),
					]);
					if (signal?.aborted) throw new CancellationError();

					const current = getSettledValue(branchResult)!;
					const mergeBase = getSettledValue(mergeBaseResult);
					const message = getSettledValue(messageResult);

					return {
						type: 'revert',
						repoPath: repoPath,
						mergeBase: mergeBase,
						HEAD: createReference(revertHead, repoPath, { refType: 'revision', message: message }),
						current: current,
						incoming: createReference(revertHead, repoPath, { refType: 'revision', message: message }),
					} satisfies GitRevertStatus;
				}
				case 'rebase-apply':
				case 'rebase-merge': {
					let branch = await this.readDotGitFile(gitDir, [operation, 'head-name']);
					if (!branch) {
						scope?.addExitInfo(`No '${operation}/head-name' found`);
						cacheable.invalidate();
						return undefined;
					}

					const [
						rebaseHeadResult,
						origHeadResult,
						ontoResult,
						stepsNumberResult,
						stepsTotalResult,
						stepsMessageResult,
						isInteractiveResult,
					] = await Promise.allSettled([
						this.git.run(
							{ cwd: repoPath, cancellation: signal, errors: 'ignore' },
							'rev-parse',
							'--quiet',
							'--verify',
							'REBASE_HEAD',
						),
						this.readDotGitFile(gitDir, [operation, 'orig-head']),
						this.readDotGitFile(gitDir, [operation, 'onto']),
						this.readDotGitFile(gitDir, [operation, rebaseStepFiles[operation].number], { numeric: true }),
						this.readDotGitFile(gitDir, [operation, rebaseStepFiles[operation].total], { numeric: true }),
						this.readDotGitFile(gitDir, [operation, 'message'], { throw: true }).catch(() =>
							this.readDotGitFile(gitDir, [operation, 'message-squashed']),
						),
						stat(joinPaths(gitDir.uri.fsPath, operation, 'interactive')).then(
							() => true,
							() => false,
						),
					]);

					if (signal?.aborted) throw new CancellationError();

					const origHead = getSettledValue(origHeadResult);
					const onto = getSettledValue(ontoResult);
					if (origHead == null || onto == null) {
						scope?.addExitInfo(`Neither '${operation}/orig-head' nor '${operation}/onto' found`);
						cacheable.invalidate();
						return undefined;
					}

					const rebaseHead = getSettledValue(rebaseHeadResult)?.stdout.trim();

					if (branch.startsWith('refs/heads/')) {
						branch = branch.substring(11).trim();
					}

					const [mergeBaseResult, branchTipsResult, tagTipsResult] = await Promise.allSettled([
						rebaseHead
							? this.provider.refs.getMergeBase(repoPath, rebaseHead, 'HEAD', undefined, signal)
							: this.provider.refs.getMergeBase(repoPath, onto, origHead, undefined, signal),
						this.provider.branches.getBranchesWithCommits(
							repoPath,
							[onto],
							undefined,
							{
								all: true,
								mode: 'pointsAt',
							},
							signal,
						),
						this.provider.tags.getTagsWithCommit(repoPath, onto, { mode: 'pointsAt' }, signal),
					]);

					if (signal?.aborted) throw new CancellationError();

					const mergeBase = getSettledValue(mergeBaseResult);
					const branchTips = getSettledValue(branchTipsResult);
					const tagTips = getSettledValue(tagTipsResult);

					let ontoRef: GitBranchReference | GitTagReference | undefined;
					if (branchTips != null) {
						for (const ref of branchTips) {
							if (ref.startsWith('(no branch, rebasing')) continue;

							ontoRef = createReference(ref, repoPath, {
								refType: 'branch',
								name: ref,
								remote: false,
							});
							break;
						}
					}
					if (ontoRef == null && tagTips != null) {
						for (const ref of tagTips) {
							if (ref.startsWith('(no branch, rebasing')) continue;

							ontoRef = createReference(ref, repoPath, {
								refType: 'tag',
								name: ref,
							});
							break;
						}
					}

					const stepsNumber = getSettledValue(stepsNumberResult) ?? 0;

					return {
						type: 'rebase',
						repoPath: repoPath,
						mergeBase: mergeBase,
						HEAD: createReference(rebaseHead ?? origHead, repoPath, { refType: 'revision' }),
						onto: createReference(onto, repoPath, { refType: 'revision' }),
						source: createReference(origHead, repoPath, { refType: 'revision' }),
						current: ontoRef,
						incoming: createReference(branch, repoPath, {
							refType: 'branch',
							name: branch,
							remote: false,
						}),
						steps: {
							current: {
								number: stepsNumber,
								commit: rebaseHead
									? createReference(rebaseHead, repoPath, {
											refType: 'revision',
											message: getSettledValue(stepsMessageResult),
										})
									: undefined,
							},
							total: getSettledValue(stepsTotalResult) ?? 0,
						},
						hasStarted: stepsNumber > 0,
						// REBASE_HEAD only exists when git is paused and waiting for user action
						isPaused: stepsNumber > 0 && rebaseHead != null,
						isInteractive: getSettledValue(isInteractiveResult) ?? false,
					} satisfies GitRebaseStatus;
				}
				case 'sequencer': {
					const todoContent = await this.readDotGitFile(gitDir, ['sequencer', 'todo']);
					if (!todoContent) {
						scope?.addExitInfo('No sequencer/todo file found');
						cacheable.invalidate();
						return undefined;
					}

					const firstLine = todoContent.split('\n')[0]?.trim();
					if (!firstLine) {
						scope?.addExitInfo('Empty sequencer/todo file');
						cacheable.invalidate();
						return undefined;
					}

					// Format: "pick <sha> <message>" or "p <sha> <message>" or "revert <sha> <message>"
					const isCherryPick = /^p(?:ick)?\s/.test(firstLine);
					const isRevert = /^revert\s/.test(firstLine);

					if (!isCherryPick && !isRevert) {
						scope?.addExitInfo(`Unknown sequencer command: ${firstLine}`);
						cacheable.invalidate();
						return undefined;
					}

					const match = firstLine.match(todoCommitRegex);
					const currentCommitSha = match?.[1];
					if (!currentCommitSha) {
						scope?.addExitInfo('Could not parse commit sha from sequencer/todo');
						cacheable.invalidate();
						return undefined;
					}

					// The todo line carries only the commit's SUBJECT (the other producers carry the full
					// message) — good enough to name the commit a skip would drop, without another git call
					const message = match?.[2]?.trim() || undefined;

					const [branchResult, mergeBaseResult] = await Promise.allSettled([
						this.provider.branches.getCurrentBranchReference(repoPath, signal),
						this.provider.refs.getMergeBase(repoPath, currentCommitSha, 'HEAD', undefined, signal),
					]);
					if (signal?.aborted) throw new CancellationError();

					const current = getSettledValue(branchResult)!;
					const mergeBase = getSettledValue(mergeBaseResult);

					if (isCherryPick) {
						return {
							type: 'cherry-pick',
							repoPath: repoPath,
							mergeBase: mergeBase,
							HEAD: createReference(currentCommitSha, repoPath, {
								refType: 'revision',
								message: message,
							}),
							current: current,
							incoming: createReference(currentCommitSha, repoPath, {
								refType: 'revision',
								message: message,
							}),
						} satisfies GitCherryPickStatus;
					}

					return {
						type: 'revert',
						repoPath: repoPath,
						mergeBase: mergeBase,
						HEAD: createReference(currentCommitSha, repoPath, {
							refType: 'revision',
							message: message,
						}),
						current: current,
						incoming: createReference(currentCommitSha, repoPath, {
							refType: 'revision',
							message: message,
						}),
					} satisfies GitRevertStatus;
				}
			}
		};

		const cached = map.get(repoPath);
		if (cached != null && (options?.force || this._fingerprints.get(cached) !== fingerprint)) {
			map.delete(repoPath);
		}

		const status = map.getOrCreate(repoPath, read, cancellation);
		const entry = map.get(repoPath);
		if (entry != null && !this._fingerprints.has(entry)) {
			this._fingerprints.set(entry, fingerprint);
		}

		return status;
	}

	private async readFingerprint(gitDir: GitDir, operations: Set<Operation>): Promise<string> {
		const sortedOperations = [...operations].sort();
		const [todo, ...files] = await Promise.all([
			operations.has('sequencer') ? this.readDotGitFile(gitDir, ['sequencer', 'todo']) : undefined,
			...sortedOperations.flatMap(operation =>
				fingerprintFiles[operation].map(pathParts => this.readDotGitFile(gitDir, pathParts)),
			),
		]);
		return [
			sortedOperations.join(','),
			todo?.split('\n', 1)[0]?.trim() ?? '',
			...files.map(contents => contents ?? ''),
		].join('\0');
	}

	/** Memoized per repo by sha — forced status re-reads on FS noise (every file save while resolving
	 *  conflicts) would otherwise re-spawn `git log` for an unchanging commit. */
	private readonly _commitMessageCache = new Map<string, { sha: string; message: string | undefined }>();

	private async getCommitMessage(
		repoPath: string,
		sha: string,
		cancellation?: AbortSignal,
	): Promise<string | undefined> {
		const cached = this._commitMessageCache.get(repoPath);
		if (cached?.sha === sha) return cached.message;

		const result = await this.git.run(
			{ cwd: repoPath, cancellation: cancellation, errors: 'ignore' },
			'log',
			'-1',
			'--format=%B',
			sha,
		);
		const message = result.stdout.trim() || undefined;
		// Don't cache a miss — a transient failure would otherwise stick for the operation's lifetime
		if (message != null) {
			this._commitMessageCache.set(repoPath, { sha: sha, message: message });
		}
		return message;
	}

	private async readDotGitFile(
		gitDir: GitDir,
		pathParts: string[],
		options?: { numeric?: false; throw?: boolean; trim?: boolean },
	): Promise<string | undefined>;
	private async readDotGitFile(
		gitDir: GitDir,
		pathParts: string[],
		options?: { numeric: true; throw?: boolean; trim?: boolean },
	): Promise<number | undefined>;
	private async readDotGitFile(
		gitDir: GitDir,
		pathParts: string[],
		options?: { numeric?: boolean; throw?: boolean; trim?: boolean },
	): Promise<string | number | undefined> {
		try {
			const filePath = joinPaths(gitDir.uri.fsPath, ...pathParts);
			const bytes = await readFile(filePath);
			let contents = new TextDecoder('utf8').decode(bytes);
			contents = (options?.trim ?? true) ? contents.trim() : contents;

			if (options?.numeric) {
				const number = Number.parseInt(contents, 10);
				return isNaN(number) ? undefined : number;
			}

			return contents;
		} catch (ex) {
			if (options?.throw) throw ex;

			return undefined;
		}
	}

	@gate((rp, o) => `${rp ?? ''}:${o?.quit ?? false}`)
	@debug()
	async abortPausedOperation(repoPath: string, options?: { quit?: boolean }): Promise<void> {
		const scope = getScopedLogger();

		const status = await this.getPausedOperationStatus(repoPath);
		if (status == null) return;

		const args = [status.type, options?.quit ? '--quit' : '--abort'];

		try {
			// Unbounded like the operations it undoes — an abort of a large rebase can outrun the default
			// command timeout, and being SIGTERM'd partway through would leave the repo mid-abort.
			await refreshIndexAfter(this.indexRefresher, repoPath, () =>
				this.git.run({ cwd: repoPath, errors: 'throw', timeout: 0 }, ...args),
			);
		} catch (ex) {
			scope?.error(ex);
			throw getGitCommandError(
				'paused-operation-abort',
				ex,
				reason =>
					new PausedOperationAbortError(
						{
							reason: reason,
							operation: status,
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);
		} finally {
			// An abort that fails or is cancelled partway can still have moved HEAD or reset the working tree
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches', 'status');
			this.context.hooks?.repository?.onChanged?.(repoPath, ['head', 'heads', 'index']);
		}
	}

	@debug()
	async continuePausedOperation(
		repoPath: string,
		options?: {
			allowEmpty?: boolean;
			skip?: boolean;
			messageEditor?: string;
			editorEnv?: Record<string, string>;
		},
	): Promise<void> {
		const scope = getScopedLogger();

		const status = await this.getPausedOperationStatus(repoPath);
		if (status == null) return;

		if (status.type === 'merge' && options?.skip) {
			throw new Error(l10n.t('Skipping a merge is not supported'));
		}

		const args = [status.type, options?.skip ? '--skip' : '--continue'];

		// Continuing after a conflicted step can open the commit-message editor (merge-backend rebases,
		// cherry-picks, and reverts). `GIT_EDITOR` is what git honors for that step, so set it on the
		// environment; also set `core.editor` config as a fallback.
		const configs: string[] = [];
		let env: Record<string, string | undefined> | undefined;
		if (options?.messageEditor) {
			configs.push('-c', `core.editor=${options.messageEditor}`);
			env = { ...options.editorEnv, GIT_EDITOR: options.messageEditor };
		}

		try {
			if (options?.allowEmpty) {
				const commitArgs = ['commit', '--allow-empty', '--no-edit'];
				try {
					// Git won't record the empty commit on its own; making it explicitly (`--no-edit` reuses the
					// message git already prepared) is what lets the operation move past it.
					await this.git.run({ cwd: repoPath, errors: 'throw' }, ...commitArgs);
				} catch (ex) {
					scope?.error(ex);
					// Same reason taxonomy, but attributed to the commit that actually failed
					throw getGitCommandError(
						'paused-operation-continue',
						ex,
						reason =>
							new PausedOperationContinueError(
								{
									reason: reason,
									operation: status,
									skip: false,
									gitCommand: { repoPath: repoPath, args: commitArgs },
								},
								ex,
							),
					);
				}
			}

			await refreshIndexAfter(this.indexRefresher, repoPath, () =>
				this.git.run(
					{
						cwd: repoPath,
						errors: 'throw',
						configs: configs,
						env: env,
						// A `--continue` that opens the commit-message editor blocks for as long as the user leaves
						// that tab open, which is unbounded — the default `advanced.git.timeout` would SIGTERM it
						// mid-operation. The start paths (merge/rebase/revert) opt out for the same reason.
						timeout: 0,
						// The runner dedups in-flight commands by args only — it ignores per-call `configs`/`env`.
						// A headless continue (with `GIT_EDITOR`) and a plain `--continue` would therefore collapse
						// into one execution, so the plain one could silently run headless (auto-accepting a commit
						// message) or the headless one could ride a plain continue and open an editor that hangs the
						// loop. Tag the headless variant so it can't share a pending command with the plain one.
						correlationKey: options?.messageEditor ? 'paused-op-continue-headless' : undefined,
					},
					...args,
				),
			);
		} catch (ex) {
			if (PausedOperationContinueError.is(ex)) throw ex;

			const error = getGitCommandError(
				'paused-operation-continue',
				ex,
				reason =>
					new PausedOperationContinueError(
						{
							reason: reason,
							operation: status,
							skip: options?.skip ?? false,
							gitCommand: { repoPath: repoPath, args: args },
						},
						ex,
					),
			);

			// An empty commit concludes a single-commit cherry-pick/revert outright, leaving its
			// `--continue` nothing to continue — the operation finished either way.
			if (!options?.allowEmpty || !PausedOperationContinueError.is(error, 'nothingToContinue')) {
				scope?.error(ex);
				throw error;
			}
		} finally {
			// Notify unconditionally rather than only on success: a throwing `--continue` can still have
			// mutated the repo (committing the resolved step, then stopping on the NEXT step's conflict or
			// empty commit), and the error alone can't distinguish that from a no-op failure. Invalidating
			// after a genuine no-op only costs a re-read; not invalidating after a real advance leaves
			// consumers rendering a stale step.
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches', 'status');
			this.context.hooks?.repository?.onChanged?.(repoPath, ['head', 'heads', 'index']);
		}
	}
}
