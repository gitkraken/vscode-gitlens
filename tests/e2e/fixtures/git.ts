/* oxlint-disable no-restricted-globals */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { withoutSignInSecrets } from './gkSignIn.js';

export class GitFixture {
	constructor(public readonly repoPath: string) {}

	/**
	 * Add a remote
	 * @param name Remote name
	 * @param url Remote URL
	 */
	async addRemote(name: string, url: string): Promise<void> {
		await this.git('remote', undefined, 'add', name, url);
	}

	async branch(name: string): Promise<void> {
		await this.git('branch', undefined, name);
	}

	/**
	 * Delete a branch
	 * @param name Branch name
	 * @param force Force delete even if not fully merged
	 */
	async deleteBranch(name: string, force: boolean = true): Promise<void> {
		await this.git('branch', undefined, force ? '-D' : '-d', name);
	}

	async checkout(name: string, create: boolean = false): Promise<void> {
		if (create) {
			await this.git('checkout', undefined, '-b', name);
		} else {
			await this.git('checkout', undefined, name);
		}
	}

	/**
	 * Clean untracked files and directories
	 */
	async clean(): Promise<void> {
		await this.git('clean', undefined, '-fd');
	}

	/**
	 * Set a repository-local git config value (e.g. `commit.gpgsign`, `true`).
	 */
	async config(key: string, value: string): Promise<void> {
		// `--local` makes the documented repository scope explicit rather than relying on git's
		// cwd-based default, so this never writes to global/system config if the environment shifts.
		await this.git('config', undefined, '--local', key, value);
	}

	/**
	 * Clean up all Git rebase state files and directories.
	 * This is useful for ensuring a clean state between tests.
	 */
	async cleanupRebaseState(): Promise<void> {
		try {
			await fs.rm(path.join(this.repoPath, '.git', 'rebase-merge'), { recursive: true, force: true });
		} catch {}
		try {
			await fs.rm(path.join(this.repoPath, '.git', 'rebase-apply'), { recursive: true, force: true });
		} catch {}
		try {
			await fs.unlink(path.join(this.repoPath, '.git', 'REBASE_HEAD'));
		} catch {}
		try {
			await fs.unlink(path.join(this.repoPath, '.git', 'index.lock'));
		} catch {}
		try {
			await fs.unlink(path.join(this.repoPath, '.git', 'HEAD.lock'));
		} catch {}
	}

	async commit(
		message: string,
		fileName: string = 'test-file.txt',
		content: string = 'content',
		options?: { date?: string },
	): Promise<void> {
		const filePath = path.join(this.repoPath, fileName);
		await fs.writeFile(filePath, content);
		await this.git('add', undefined, fileName);
		// A fixed author/committer date makes row order deterministic: commits created within the same
		// second otherwise sort arbitrarily, which floats a branch's row in the graph.
		const commitOptions =
			options?.date != null
				? { env: { GIT_AUTHOR_DATE: options.date, GIT_COMMITTER_DATE: options.date } }
				: undefined;
		await this.git('commit', commitOptions, '-m', message);
	}

	/**
	 * Create a file with content (without staging)
	 * @param fileName File name relative to repo root
	 * @param content File content
	 */
	async createFile(fileName: string, content: string): Promise<void> {
		const filePath = path.join(this.repoPath, fileName);
		await fs.writeFile(filePath, content);
	}

	/**
	 * Create a fake remote tracking branch ref.
	 * Useful for testing upstream flows without a real remote.
	 * @param remote Remote name (e.g., "origin")
	 * @param branch Branch name (e.g., "main")
	 * @param ref The ref to point to (default: HEAD)
	 */
	async createRemoteBranch(remote: string, branch: string, ref: string = 'HEAD'): Promise<void> {
		const sha = await this.git('rev-parse', undefined, ref);
		await this.git('update-ref', undefined, `refs/remotes/${remote}/${branch}`, sha.trim());
	}

	/**
	 * Fetch from a remote
	 * @param remote Remote name (optional, defaults to all)
	 */
	async fetch(remote?: string): Promise<void> {
		if (remote) {
			await this.git('fetch', undefined, remote);
		} else {
			await this.git('fetch', undefined, '--all');
		}
	}

	/**
	 * Get the subject (first line) of the commit message
	 */
	async getCommitMessage(ref: string = 'HEAD'): Promise<string> {
		return (await this.git('show', undefined, '-s', '--format=%s', ref)).trim();
	}

	/**
	 * Get the current branch name
	 */
	async getCurrentBranch(): Promise<string> {
		return this.git('rev-parse', undefined, '--abbrev-ref', 'HEAD');
	}

	/**
	 * Get the path to the rebase todo file (only valid during an interactive rebase)
	 */
	getRebaseTodoPath(): string {
		return path.join(this.repoPath, '.git', 'rebase-merge', 'git-rebase-todo');
	}

	async getShortSha(ref: string = 'HEAD'): Promise<string> {
		return this.git('rev-parse', undefined, '--short', ref);
	}

	/**
	 * Full sha for `ref`. Worth preferring over {@link getShortSha} whenever a test compares two repos'
	 * positions (a worktree against its main checkout) — a short sha's length is repo-dependent.
	 */
	async getSha(ref: string = 'HEAD'): Promise<string> {
		return this.git('rev-parse', undefined, ref);
	}

	/**
	 * `git status --porcelain` lines — an empty array means a clean working tree AND index.
	 *
	 * The one observable that separates "this action ran against THIS working tree" from "it ran
	 * somewhere else in the family": worktrees of one repository share every object and ref but have
	 * their own index and checkout.
	 */
	async getStatusLines(): Promise<string[]> {
		const out = await this.git('status', undefined, '--porcelain');
		return out
			.split('\n')
			.map(l => l.trim())
			.filter(l => l.length > 0);
	}

	/**
	 * Unmerged (conflicted) paths in the index. Worth asserting after any merge a test EXPECTS to
	 * conflict: such a merge exits non-zero, so the caller has to swallow the rejection, and that
	 * equally swallows a merge git declined to start at all. Pair it with {@link isMergeInProgress} —
	 * unmerged paths alone can also come from a failed `stash pop` or `checkout --merge`, which leave
	 * no `MERGE_HEAD` and so no paused-operation state for the UI to show.
	 */
	async getUnmergedPaths(): Promise<string[]> {
		const out = await this.git('diff', undefined, '--name-only', '--diff-filter=U');
		return out
			.split('\n')
			.map(l => l.trim())
			.filter(l => l.length > 0);
	}

	async init(): Promise<void> {
		await fs.mkdir(this.repoPath, { recursive: true });
		await this.git('init', undefined, '-b', 'main');
		// Configure user for commits
		await this.git('config', undefined, 'user.email', 'you@example.com');
		await this.git('config', undefined, 'user.name', 'Your Name');
		// Initial commit to have a HEAD
		await this.commit('Initial commit');
	}

	/**
	 * Check if a merge is in progress by looking for MERGE_HEAD
	 */
	async isMergeInProgress(): Promise<boolean> {
		try {
			await this.git('rev-parse', undefined, '--verify', 'MERGE_HEAD');
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Check if a rebase is in progress by looking for REBASE_HEAD
	 */
	async isRebaseInProgress(): Promise<boolean> {
		try {
			await this.git('rev-parse', undefined, '--verify', 'REBASE_HEAD');
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Rename a tracked file, staging the rename. A later {@link commit} of the new name carries any content change
	 * along, so the rename and the edit land in one commit.
	 * @param from Current file name relative to repo root
	 * @param to New file name relative to repo root
	 */
	async move(from: string, to: string): Promise<void> {
		await this.git('mv', undefined, from, to);
	}

	/**
	 * Merge a branch into the current branch
	 * @param branch The branch to merge
	 * @param message Optional commit message for the merge
	 * @param options Optional merge options
	 */
	async merge(branch: string, message?: string, options?: { noFF?: boolean }): Promise<void> {
		const args = [];
		if (options?.noFF) {
			args.push('--no-ff');
		}
		args.push(branch);
		if (message) {
			args.push('-m', message);
		}
		await this.git('merge', undefined, ...args);
	}

	/**
	 * Abort an in-progress merge (e.g., to clear a conflicted merge state)
	 */
	async mergeAbort(): Promise<void> {
		await this.git('merge', undefined, '--abort');
	}

	/**
	 * Abort an in-progress rebase
	 */
	async rebaseAbort(): Promise<void> {
		await this.git('rebase', undefined, '--abort');
	}

	/**
	 * Start an interactive rebase. This will open the rebase editor.
	 * @param onto The commit or ref to rebase onto (e.g., 'HEAD~3')
	 * @param options Options for the rebase
	 * @param options.sequenceEditor Command to use as the sequence editor (e.g., VS Code path with --wait)
	 */
	async rebaseInteractive(
		onto: string,
		options?: { sequenceEditor?: string; rebaseMerges?: boolean },
	): Promise<void> {
		const configs: string[] = [];
		if (options?.sequenceEditor) {
			configs.push('-c', `sequence.editor=${options?.sequenceEditor}`);
		}
		const args = [];
		if (options?.rebaseMerges) {
			args.push('--rebase-merges');
		}
		args.push('-i', onto);

		await this.git('rebase', { configs: configs }, ...args.slice(1));
	}

	/**
	 * Reset the repository to a specific ref
	 * @param ref The ref to reset to (default: HEAD)
	 * @param mode The reset mode: 'soft', 'mixed', or 'hard' (default: 'hard')
	 */
	async reset(ref: string = 'HEAD', mode: 'soft' | 'mixed' | 'hard' = 'hard'): Promise<void> {
		await this.git('reset', undefined, `--${mode}`, ref);
	}

	/**
	 * Set an upstream tracking branch for a local branch.
	 * If the upstream doesn't exist, this creates a "missing upstream" scenario
	 * useful for testing branch prune functionality.
	 * @param branch Local branch name
	 * @param upstream Upstream in format "remote/branch" (e.g., "origin/feature-old")
	 */
	async setUpstream(branch: string, upstream: string): Promise<void> {
		// Set the upstream config directly (works even if the remote branch doesn't exist)
		const [remote, ...branchParts] = upstream.split('/');
		const remoteBranch = branchParts.join('/');
		await this.git('config', undefined, `branch.${branch}.remote`, remote);
		await this.git('config', undefined, `branch.${branch}.merge`, `refs/heads/${remoteBranch}`);
	}

	/**
	 * Stage a file
	 * @param fileName File name relative to repo root
	 */
	async stage(fileName: string): Promise<void> {
		await this.git('add', undefined, fileName);
	}

	/**
	 * Start an interactive rebase using a wait editor that allows the test to control when	 * the rebase completes. Returns helpers to wait for the todo file and signal completion.
	 * @param onto The commit or ref to rebase onto
	 */
	startRebaseInteractiveWithWaitEditor(
		onto: string,
		options?: { rebaseMerges?: boolean; updateRefs?: boolean },
	): {
		rebasePromise: Promise<string>;
		waitForTodoFile: () => Promise<string>;
		signalEditorDone: () => Promise<void>;
		signalEditorAbort: () => Promise<void>;
	} {
		const waitEditorPath = path.join(__dirname, '../../../scripts/tests/waitEditor.mjs');
		const sequenceEditor = `"${process.execPath}" "${waitEditorPath}"`;

		const configs: string[] = ['-c', `sequence.editor=${sequenceEditor}`];

		const args = [];
		if (options?.rebaseMerges) {
			args.push('--rebase-merges');
		}
		if (options?.updateRefs) {
			args.push('--update-refs');
		}
		args.push('-i', onto);

		// Where `rebase -i` always puts the todo file, so the signal helpers below can still reach an
		// editor for a test that failed before reading the `.ready` file
		const expectedTodoPath = path.join(this.repoPath, '.git', 'rebase-merge', 'git-rebase-todo');
		// The todo file path - we'll get the actual path from the .ready file
		let todoFilePath: string | undefined;

		const rebasePromise = this.git('rebase', { configs: configs }, ...args);

		const waitForTodoFile = async (): Promise<string> => {
			// Poll for the .ready file which contains the todo file path
			const readyFile = `${expectedTodoPath}.ready`;

			const maxWait = 10000;
			const start = Date.now();
			while (Date.now() - start < maxWait) {
				const ready = (await fs.readFile(readyFile, 'utf-8').catch(() => '')).trim();
				// KEEP: the file exists before its content does — an empty path would resolve to the repo folder
				if (path.basename(ready) === path.basename(expectedTodoPath)) {
					todoFilePath = path.isAbsolute(ready) ? ready : path.join(this.repoPath, ready);
					return todoFilePath;
				}

				await new Promise(resolve => setTimeout(resolve, 100));
			}
			throw new Error(`git rebase did not report its todo file in ${readyFile} within ${maxWait}ms`);
		};

		const signalEditorDone = async (): Promise<void> => {
			const doneFile = `${todoFilePath ?? expectedTodoPath}.done`;
			await fs.writeFile(doneFile, 'done');
		};

		const signalEditorAbort = async (): Promise<void> => {
			const abortFile = `${todoFilePath ?? expectedTodoPath}.abort`;
			await fs.writeFile(abortFile, 'abort');
		};

		return {
			rebasePromise: rebasePromise,
			waitForTodoFile: waitForTodoFile,
			signalEditorDone: signalEditorDone,
			signalEditorAbort: signalEditorAbort,
		};
	}

	/**
	 * Create a stash with the current working directory changes
	 * @param message Optional stash message
	 * @param options Options for the stash
	 */
	async stash(message?: string, options?: { includeUntracked?: boolean; staged?: boolean }): Promise<void> {
		const args = ['push'];
		if (message) {
			args.push('-m', message);
		}
		if (options?.includeUntracked) {
			args.push('--include-untracked');
		}
		if (options?.staged) {
			args.push('--staged');
		}
		await this.git('stash', undefined, ...args);
	}

	/**
	 * Create a tag at the current HEAD or specified ref
	 * @param name Tag name
	 * @param options Optional: message for annotated tag, ref to tag
	 */
	async tag(name: string, options?: { message?: string; ref?: string }): Promise<void> {
		const args = [name];
		if (options?.message) {
			args.unshift('-a', '-m', options.message);
		}
		if (options?.ref) {
			args.push(options.ref);
		}
		await this.git('tag', undefined, ...args);
	}

	async worktree(worktreePath: string, branch: string): Promise<void> {
		await this.git('worktree', undefined, 'add', worktreePath, branch);
	}

	/**
	 * Remove a worktree the way a terminal would — an EXTERNAL deletion, not a GitLens-initiated one.
	 * `--force` so a worktree left dirty by a prior journey doesn't block removal with a prompt.
	 */
	async removeWorktree(worktreePath: string): Promise<void> {
		await this.git('worktree', undefined, 'remove', '--force', worktreePath);
	}

	/**
	 * Prune stale worktree administrative entries left behind by a failed `worktree add`.
	 */
	async pruneWorktrees(): Promise<void> {
		await this.git('worktree', undefined, 'prune');
	}

	private async git(
		command: string,
		options?: { configs?: string[]; env?: Record<string, string> },
		...args: string[]
	): Promise<string> {
		const fullArgs = [...(options?.configs ?? []), command, ...args];
		return new Promise((resolve, reject) => {
			// Fixture repos must not inherit the developer's global/system git config. A `merge.ff=only`,
			// `rerere.enabled`, `merge.autostash` or a global `hooksPath` silently changes what these
			// commands do, so a fixture passes on one machine and fails on another (or on CI) for reasons
			// no test states. Pointing both scopes at `/dev/null` makes every repo built here depend only
			// on what these methods set explicitly.
			const child = spawn('git', fullArgs, {
				cwd: this.repoPath,
				env: {
					...withoutSignInSecrets(),
					GIT_CONFIG_GLOBAL: '/dev/null',
					GIT_CONFIG_SYSTEM: '/dev/null',
					...(options?.env ?? {}),
				},
			});

			let stdout = '';
			child.stdout.on('data', (data: string | Buffer) => (stdout += data.toString()));

			let stderr = '';
			child.stderr.on('data', (data: string | Buffer) => (stderr += data.toString()));

			child.on('close', code => {
				if (code === 0) {
					resolve(stdout.trim());
				} else {
					reject(new Error(`Git command failed: git ${fullArgs.join(' ')}\n${stderr}`));
				}
			});
		});
	}
}
