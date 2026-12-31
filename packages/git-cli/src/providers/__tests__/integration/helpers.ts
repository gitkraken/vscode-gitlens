/**
 * Integration test helpers for @gitlens/git library.
 *
 * Creates real git repositories in temp directories and provides
 * a configured CliGitProvider for testing sub-providers.
 */

import { execFileSync } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileSystemProvider, GitServiceConfig, GitServiceContext, GitServiceHooks } from '@gitlens/git/context.js';
import type { GitService } from '@gitlens/git/service.js';
import { Logger } from '@gitlens/utils/logger.js';
import { toFsPath } from '@gitlens/utils/uri.js';
import type { CliGitProviderOptions } from '../../../cliGitProvider.js';
import { CliGitProvider } from '../../../cliGitProvider.js';
import type { GitOptions } from '../../../exec/git.js';
import { findGitPath } from '../../../exec/locator.js';
import type { CliGitServiceOptions } from '../../../service.js';
import { createCliGitService } from '../../../service.js';
import { verifyBaseRemeasure } from './shadowCheck.js';

/**
 * A fresh temp dir by its real path. Git reports the paths it resolves (`worktree list`, `rev-parse
 * --show-toplevel`) with symlinks resolved, and in production the provider is only ever handed that
 * resolved path (the host maps symlinked workspace paths onto it itself). macOS's `tmpdir()` sits under
 * the `/var` -> `/private/var` symlink, so an unresolved temp path would hand the provider a path git
 * never reports, and every comparison against git's own answer would miss.
 */
export function makeTempDir(prefix: string): string {
	return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

let reftableSupported: boolean | undefined;

/** Whether the installed git can create a repository with `--ref-format=reftable` (git 2.45 and later) */
export function supportsReftable(): boolean {
	if (reftableSupported == null) {
		const dir = makeTempDir('gitlens-reftable-probe-');
		try {
			execFileSync('git', ['init', '--ref-format=reftable'], { cwd: dir, stdio: 'pipe' });
			reftableSupported = true;
		} catch {
			reftableSupported = false;
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	return reftableSupported;
}

export interface TestRepo {
	path: string;
	provider: CliGitProvider;
	cleanup: () => void;
}

// Cache git location across all tests
let gitLocationPromise: ReturnType<typeof findGitPath>;
function getGitLocation() {
	return (gitLocationPromise ??= findGitPath(null));
}

// Configure logger once (no-op unless debugging)
let loggerConfigured = false;
function ensureLogger() {
	if (loggerConfigured) return;

	loggerConfigured = true;

	const noop = () => {};
	const debugLog = process.env.GITLENS_TEST_DEBUG
		? (name: string) => (_msg: string) => {
				console.error(`[${name}] ${_msg}`);
			}
		: () => noop;

	Logger.configure({
		name: 'test',
		createChannel: function (name) {
			const log = debugLog(name);
			return {
				name: name,
				logLevel: 0,
				dispose: noop,
				trace: log,
				debug: log,
				info: log,
				warn: log,
				error: log,
			};
		},
	});
}

function createMinimalContext(hooks?: GitServiceHooks, config?: GitServiceConfig): GitServiceContext {
	return {
		fs: createNodeFs(),
		hooks: hooks,
		// Disable the background commit-graph write by default: it's a perf cache irrelevant to tests, and
		// its detached `git commit-graph write` can still be writing `.git` when a test's cleanup rmSync's the
		// dir (→ ENOTEMPTY). Callers can override via `config.graph.writeCommitGraph`. `commits` is a
		// required field, so keep it present (the provider does `cfg.commits.ordering` when `cfg` is set).
		config: { commits: {}, ...config, graph: { writeCommitGraph: false, ...config?.graph } },
	};
}

function createNodeFs(): FileSystemProvider {
	return {
		readFile: async function (uri) {
			return readFile(toFsPath(uri));
		},
		stat: async function (uri) {
			try {
				const stats = statSync(toFsPath(uri));
				return {
					type: stats.isDirectory() ? 2 : 1,
					ctime: stats.ctimeMs,
					mtime: stats.mtimeMs,
					size: stats.size,
				};
			} catch {
				return undefined;
			}
		},
		readDirectory: async function (uri) {
			const entries = readdirSync(toFsPath(uri), { withFileTypes: true });
			// Flags links the way VS Code's and Kepler's listings do (`FileType.SymbolicLink`)
			return entries.map(e => [e.name, (e.isDirectory() ? 2 : 1) | (e.isSymbolicLink() ? 64 : 0)]);
		},
	};
}

/**
 * Creates a test git repository with an initial commit.
 * Returns the provider, git instance, and cleanup function.
 *
 * Call `cleanup()` in your `teardown()` / `suiteTeardown()`.
 */
export function createTestRepo(options?: {
	hooks?: GitServiceHooks;
	gitOptions?: GitOptions;
	config?: GitServiceConfig;
	indexRefresh?: CliGitProviderOptions['indexRefresh'];
	refreshIndexAfterWrites?: boolean;
}): TestRepo {
	ensureLogger();

	const dir = makeTempDir('gitlens-test-');

	// Everything below can throw (a spawned `git` failing, or the provider constructor) — without the
	// catch, a failure here leaks `dir` forever, since nothing else ever calls cleanup() for it.
	try {
		// Initialize a git repo with deterministic config
		execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'user.email', 'test@gitlens.test'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'pipe' });
		// Disable gpg signing in test repos. BOTH keys: `tag.gpgsign` is independent of `commit.gpgsign`,
		// and with it set globally a bare `git tag <name>` becomes an annotated SIGNED tag, which demands a
		// message and fails the fixture with `fatal: no tag message?` rather than anything about signing.
		execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'tag.gpgsign', 'false'], { cwd: dir, stdio: 'pipe' });
		// Disable auto-gc: rapid seeding (many commits in quick succession) otherwise races a detached
		// `git gc --auto` that repacks/prunes underneath us and can corrupt the object store mid-test.
		// BOTH knobs are required — `git commit` also fires `git maintenance run --auto`, whose loose-object
		// threshold a seeded repo crosses long before `gc.auto`'s. Left on, those detached runs expire the
		// reflog and can prune a commit that is still being written, leaving a repo whose own tip is
		// unreadable (`fatal: bad object refs/heads/main`).
		execFileSync('git', ['config', 'gc.auto', '0'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: dir, stdio: 'pipe' });

		// Create initial commit
		writeFileSync(join(dir, 'README.md'), '# Test Repository\n');
		execFileSync('git', ['add', 'README.md'], {
			cwd: dir,
			stdio: 'pipe',
		});
		execFileSync('git', ['commit', '-m', 'Initial commit'], {
			cwd: dir,
			stdio: 'pipe',
			env: {
				...process.env,
				GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
				GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
			},
		});

		const context = createMinimalContext(options?.hooks, options?.config);
		const provider = new CliGitProvider({
			context: context,
			locator: getGitLocation,
			gitOptions: { gitTimeout: 30000, ...options?.gitOptions },
			indexRefresh: options?.indexRefresh,
			refreshIndexAfterWrites: options?.refreshIndexAfterWrites,
		});

		return {
			path: dir,
			provider: provider,
			cleanup: () => {
				provider.dispose();
				rmSync(dir, { recursive: true, force: true });
			},
		};
	} catch (ex) {
		rmSync(dir, { recursive: true, force: true });
		throw ex;
	}
}

/**
 * A provider of its own, with cold caches, for any existing repository: a read through it can't be served from what
 * another provider cached. Call `dispose()` when done. `validateReads` gives its cache a read validator that has
 * nothing to wait for, as a host that keeps its cached lists current wires one (see `Cache.setReadValidator`); without
 * it a read of the ahead-of-base answer counts from HEAD.
 */
export function createProvider(options?: { gitOptions?: GitOptions; validateReads?: boolean }): CliGitProvider {
	ensureLogger();

	const provider = new CliGitProvider({
		context: createMinimalContext(),
		locator: getGitLocation,
		gitOptions: { gitTimeout: 30000, ...options?.gitOptions },
	});
	if (options?.validateReads) {
		validateReads(provider);
	}
	return provider;
}

/** Gives `provider`'s cache a read validator that has nothing to wait for (see {@link createProvider}) */
export function validateReads(provider: CliGitProvider): void {
	provider.cache.setReadValidator(() => undefined);
}

/** A service config that keeps the background commit-graph write from running (see {@link createMinimalContext}) */
export const noCommitGraphWritesConfig: GitServiceConfig = { commits: {}, graph: { writeCommitGraph: false } };

/**
 * {@link createCliGitService} with the worktree summary's base re-measure shadow-checked (see `shadowCheck.ts`), which
 * the root hooks fail the test on. Not for a test that counts the processes a summary spawns: the check reads the
 * base in full each time the re-measure answers. Unless `context.config.graph` says otherwise it writes no commit-graph,
 * like {@link createProvider}: a base re-measure asks for one, which can still be writing when the test removes the
 * repository.
 */
export function createShadowCheckedGitService(options: Omit<CliGitServiceOptions, 'verifyBaseRemeasure'>): GitService {
	const config = options.context.config;
	return createCliGitService({
		...options,
		context: {
			...options.context,
			config: { ...noCommitGraphWritesConfig, ...config, graph: { writeCommitGraph: false, ...config?.graph } },
		},
		verifyBaseRemeasure: verifyBaseRemeasure,
	});
}

// Monotonic commit clock: git commit dates have 1-second granularity, so rapid test commits otherwise
// share a timestamp — which the R6b date-boundary gate (correctly) treats as an interleave hazard and
// falls back on. Advancing a shared clock 60s per commit gives every commit a distinct, increasing date so
// the fast path's "new commits are strictly newer than the seam" reasoning is actually exercised. Starts
// well after `createTestRepo`'s fixed 2024-01-01 initial commit.
let commitClockMs = Date.parse('2024-06-01T00:00:00Z');

/** Matches the `user.name`/`user.email` every test repo is configured with, so fast-import-authored
 * commits hash identically to `git commit`-authored ones. */
const commitIdentity = 'Test User <test@gitlens.test>';
function nextCommitDate(): string {
	commitClockMs += 60_000;
	return new Date(commitClockMs).toISOString();
}

/**
 * Add a file and commit it in the test repo. Uses the monotonic commit clock unless an explicit `date` is
 * given (so successive commits get distinct, increasing timestamps).
 */
export function addCommit(
	repoPath: string,
	filename: string,
	content: string,
	message: string,
	options?: { date?: string; author?: { name: string; email: string } },
): void {
	const filePath = join(repoPath, filename);
	// Ensure parent directory exists
	mkdirSync(join(repoPath, ...filename.split('/').slice(0, -1)), { recursive: true });
	writeFileSync(filePath, content);
	const date = options?.date ?? nextCommitDate();
	const env: NodeJS.ProcessEnv = { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
	if (options?.author != null) {
		env.GIT_AUTHOR_NAME = options.author.name;
		env.GIT_AUTHOR_EMAIL = options.author.email;
	}
	execFileSync('git', ['add', filename], { cwd: repoPath, stdio: 'pipe', env: env });
	execFileSync('git', ['commit', '-m', message], { cwd: repoPath, stdio: 'pipe', env: env });
}

export function addSubmodule(repoPath: string, sourcePath: string, name: string): void {
	execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', sourcePath, name], {
		cwd: repoPath,
		stdio: 'pipe',
	});
	const path = join(repoPath, name);
	execFileSync('git', ['config', 'user.email', 'test@gitlens.test'], { cwd: path, stdio: 'pipe' });
	execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: path, stdio: 'pipe' });
	const date = nextCommitDate();
	execFileSync('git', ['commit', '-m', `Add ${name}`], {
		cwd: repoPath,
		stdio: 'pipe',
		env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
	});
}

/**
 * Create a branch in the test repo.
 */
export function createBranch(repoPath: string, name: string, options?: { checkout?: boolean }): void {
	if (options?.checkout) {
		execFileSync('git', ['checkout', '-b', name], { cwd: repoPath, stdio: 'pipe' });
	} else {
		execFileSync('git', ['branch', name], { cwd: repoPath, stdio: 'pipe' });
	}
}

/** Create a local branch tracking `upstream` (e.g. `origin/main`) — populates the branch's upstream so it
 *  appears in the graph's downstreams map. */
export function createTrackingBranch(repoPath: string, name: string, upstream: string): void {
	execFileSync('git', ['branch', '--track', name, upstream], { cwd: repoPath, stdio: 'pipe' });
}

/**
 * Create a tag in the test repo.
 */
export function createTag(repoPath: string, name: string, message?: string): void {
	if (message) {
		execFileSync('git', ['tag', '-a', name, '-m', message], { cwd: repoPath, stdio: 'pipe' });
	} else {
		execFileSync('git', ['tag', name], { cwd: repoPath, stdio: 'pipe' });
	}
}

/**
 * Create a stash in the test repo.
 */
export function createStash(repoPath: string, message?: string): void {
	writeFileSync(join(repoPath, 'stash-file.txt'), `stash content ${Date.now()}\n`);
	execFileSync('git', ['add', 'stash-file.txt'], { cwd: repoPath, stdio: 'pipe' });
	const args = ['stash', 'push'];
	if (message) {
		args.push('-m', message);
	}
	execFileSync('git', args, { cwd: repoPath, stdio: 'pipe' });
}

/**
 * Get the HEAD sha of the test repo.
 */
export function getHeadSha(repoPath: string): string {
	return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf-8' }).trim();
}

/** Get the root (parentless) commit sha of the test repo. */
export function getRootSha(repoPath: string): string {
	return execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: repoPath, encoding: 'utf-8' })
		.trim()
		.split('\n')[0];
}

/** Resolve a revision (e.g. `HEAD~2`, `main~1`) to its full sha. */
export function revParse(repoPath: string, rev: string): string {
	return execFileSync('git', ['rev-parse', rev], { cwd: repoPath, encoding: 'utf-8' }).trim();
}

/**
 * Create a `git replace` ref mapping `original` → `replacement` (both existing commit shas). This rewrites
 * ancestry PRESENTATION globally — every walk substitutes `original` with `replacement` — without moving any
 * branch tip, so it exercises the R6b replace-ref gate.
 */
export function createReplaceRef(repoPath: string, original: string, replacement: string): void {
	execFileSync('git', ['replace', original, replacement], { cwd: repoPath, stdio: 'pipe' });
}

/** Deepen a shallow clone to full history (`git fetch --unshallow`) — the branch tips don't move. */
export function unshallow(repoPath: string, remote = 'origin'): void {
	execFileSync('git', ['fetch', '--unshallow', remote], { cwd: repoPath, stdio: 'pipe' });
}

/** Add `count` sequential file+commit pairs, simulating a multi-commit batch landing at HEAD. */
export function addCommits(repoPath: string, count: number, prefix = 'batch'): void {
	for (let i = 0; i < count; i++) {
		addCommit(repoPath, `${prefix}-${i}.txt`, `${prefix} content ${i}`, `${prefix} commit ${i}`);
	}
}

/**
 * Add `count` EMPTY commits (no file writes) with distinct monotonic dates — for building deep linear
 * history cheaply. Avoids the loose-object write race that hundreds of rapid file commits hit on some
 * filesystems (WSL2), and needs no stats.
 */
/**
 * Appends `count` empty commits to the current branch in ONE `git fast-import`, rather than one
 * `git commit` process each — the bulk-seeding call sites run into the hundreds, and per-commit spawns
 * dominated their runtime.
 *
 * Produces byte-identical commits to the per-commit path (same author/committer identity, same
 * `nextCommitDate()` sequence, same messages, same unchanged tree), so recorded SHAs and date ordering
 * are unaffected. Writes only the branch ref: the tree is unchanged, so index and working tree — including
 * anything uncommitted — stay valid and need no reset.
 */
export function addEmptyCommits(repoPath: string, count: number, prefix = 'e'): void {
	if (count <= 0) return;

	// fast-import addresses the branch by ref, so a detached HEAD has nothing to append to.
	const ref = execFileSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd: repoPath, stdio: 'pipe' })
		.toString()
		.trim();

	const commands: string[] = [];
	for (let i = 0; i < count; i++) {
		const seconds = Math.floor(Date.parse(nextCommitDate()) / 1000);
		const message = `${prefix} commit ${i}\n`;
		// Only the first needs an explicit parent; fast-import tracks the branch tip after that.
		const from = i === 0 ? `from ${ref}^0\n` : '';
		commands.push(
			`commit ${ref}\nauthor ${commitIdentity} ${seconds} +0000\ncommitter ${commitIdentity} ${seconds} +0000\ndata ${Buffer.byteLength(message)}\n${message}${from}\n`,
		);
	}

	execFileSync('git', ['fast-import', '--quiet', '--date-format=raw'], {
		cwd: repoPath,
		input: commands.join(''),
		stdio: ['pipe', 'pipe', 'pipe'],
	});
}

/** Create a branch rooted at an explicit start-point (needed to fork an old-dated commit off history). */
export function createBranchAt(
	repoPath: string,
	name: string,
	startPoint: string,
	options?: { checkout?: boolean },
): void {
	if (options?.checkout) {
		execFileSync('git', ['checkout', '-b', name, startPoint], { cwd: repoPath, stdio: 'pipe' });
	} else {
		execFileSync('git', ['branch', name, startPoint], { cwd: repoPath, stdio: 'pipe' });
	}
}

/** Check out an existing ref (moves HEAD). */
export function checkout(repoPath: string, ref: string): void {
	execFileSync('git', ['checkout', ref], { cwd: repoPath, stdio: 'pipe' });
}

/** Merge `branch` into the current branch with a real merge commit (--no-ff). */
export function mergeBranch(repoPath: string, branch: string, message: string): void {
	const date = nextCommitDate();
	execFileSync('git', ['merge', '--no-ff', '-m', message, branch], {
		cwd: repoPath,
		stdio: 'pipe',
		env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
	});
}

/** Delete a local branch (force, so merged-state doesn't matter). */
export function deleteBranch(repoPath: string, name: string): void {
	execFileSync('git', ['branch', '-D', name], { cwd: repoPath, stdio: 'pipe' });
}

/** Delete a tag. */
export function deleteTag(repoPath: string, name: string): void {
	execFileSync('git', ['tag', '-d', name], { cwd: repoPath, stdio: 'pipe' });
}

/** Amend the HEAD commit (rewrites its sha — a minimal history rewrite). */
export function amendHead(repoPath: string, message?: string): void {
	const args = ['commit', '--amend', '--no-edit'];
	if (message != null) {
		args.splice(2, 1, '-m', message);
	}
	execFileSync('git', args, { cwd: repoPath, stdio: 'pipe' });
}

/** Rebase the current branch onto `base` (rewrites the shas of the diverged commits). */
export function rebaseCurrentOnto(repoPath: string, base: string): void {
	execFileSync('git', ['rebase', base], {
		cwd: repoPath,
		stdio: 'pipe',
		env: { ...process.env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' },
	});
}

/** Pop the most recent stash. */
export function stashPop(repoPath: string): void {
	execFileSync('git', ['stash', 'pop'], { cwd: repoPath, stdio: 'pipe' });
}

/** Fetch from a remote (advances remote-tracking refs — a real fetch batch). */
export function fetch(repoPath: string, remote = 'origin'): void {
	execFileSync('git', ['fetch', remote], { cwd: repoPath, stdio: 'pipe' });
}

/** Push a branch to a remote (advances the remote's ref; the tracking ref updates on the next fetch). */
export function push(repoPath: string, remote = 'origin', branch = 'main'): void {
	execFileSync('git', ['push', remote, branch], { cwd: repoPath, stdio: 'pipe' });
}

/** Set a local git config value on a test repo (e.g. allow pushes into a non-bare origin's current branch). */
export function setConfig(repoPath: string, key: string, value: string): void {
	execFileSync('git', ['config', key, value], { cwd: repoPath, stdio: 'pipe' });
}

/** Retarget a branch's upstream (`git branch --set-upstream-to`) — a metadata-only change (no tip moves). */
export function setUpstream(repoPath: string, branch: string, upstream: string): void {
	execFileSync('git', ['branch', `--set-upstream-to=${upstream}`, branch], { cwd: repoPath, stdio: 'pipe' });
}

/** Retarget a remote's default branch (`git remote set-head`) — a metadata-only change (no tip moves). */
export function setRemoteHead(repoPath: string, remote: string, branch: string): void {
	execFileSync('git', ['remote', 'set-head', remote, branch], { cwd: repoPath, stdio: 'pipe' });
}

/** Add a linked worktree at `dir` checked out to `branch` — a metadata-only change (no tip moves). */
export function addWorktree(repoPath: string, dir: string, branch: string): void {
	execFileSync('git', ['worktree', 'add', dir, branch], { cwd: repoPath, stdio: 'pipe' });
}

/**
 * Add a linked worktree for `branch` in its OWN temp dir (outside the repo, so the repo's working tree
 * stays clean) and return its path plus a cleanup that removes it. Call `cleanup()` before the repo's,
 * and note the returned path is what `git worktree list` reports — the same string the provider stamps
 * ref ids with when the graph walks from there.
 */
export function createWorktree(repoPath: string, branch: string): { path: string; cleanup: () => void } {
	const parent = makeTempDir('gitlens-worktree-');
	// `git worktree add` creates the leaf itself, so point it at a not-yet-existing child of the temp dir.
	const path = join(parent, 'wt');
	try {
		addWorktree(repoPath, path, branch);
	} catch (ex) {
		rmSync(parent, { recursive: true, force: true });
		throw ex;
	}

	return { path: path, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

/** Set a branch's GitKraken disposition directly in `.git/gk/config` — a metadata-only change (no tip moves). */
export function setBranchGkDisposition(repoPath: string, branch: string, disposition: 'starred' | 'archived'): void {
	const gkDir = join(repoPath, '.git', 'gk');
	mkdirSync(gkDir, { recursive: true });
	execFileSync('git', ['config', '--file', join(gkDir, 'config'), `branch.${branch}.gk-disposition`, disposition], {
		cwd: repoPath,
		stdio: 'pipe',
	});
}

/**
 * Ref tips of the repo right now: canonical refname (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`) →
 * PEELED commit sha. Peeled (`%(*objectname)` for annotated tags) so a tag maps to the commit its badge
 * sits on — the same convention the provider's tip gate uses. Used to build a {@link GraphIncrementalSeed}'s
 * `tips` map (the pre-mutation ref snapshot the R6b fast path diffs against).
 */
export function getRefTips(repoPath: string): Map<string, string> {
	const out = execFileSync('git', ['for-each-ref', '--format=%(objectname) %(*objectname) %(refname)'], {
		cwd: repoPath,
		encoding: 'utf-8',
	});
	const tips = new Map<string, string>();
	for (const line of out.split('\n')) {
		// `<objectname> <peeled-or-empty> <refname>`; peeled is set only for annotated tags.
		const match = /^(\S+) (\S*) (.+)$/.exec(line);
		if (match == null) continue;

		tips.set(match[3], match[2] || match[1]);
	}
	return tips;
}

/**
 * Clone an existing test repo into a fresh temp dir and return a configured {@link TestRepo} for it.
 * The clone gets deterministic user config + auto-gc/maintenance disabled and an `origin` remote pointing at the source,
 * so scenarios can commit to the source and `fetch()` the batch into the clone (a high-fidelity fetch).
 */
export function cloneTestRepo(
	originPath: string,
	options?: {
		hooks?: GitServiceHooks;
		gitOptions?: GitOptions;
		config?: GitServiceConfig;
		depth?: number;
		filter?: 'blob:none' | 'tree:0';
		/** The clone's ref storage; `'reftable'` needs a git that supports it (see {@link supportsReftable}) */
		refFormat?: 'reftable';
		indexRefresh?: CliGitProviderOptions['indexRefresh'];
		refreshIndexAfterWrites?: boolean;
	},
): TestRepo {
	ensureLogger();

	const dir = makeTempDir('gitlens-clone-');

	// See `createTestRepo` on why setup runs inside a try/catch: a failure below must not leak `dir`.
	try {
		const refFormat = options?.refFormat != null ? [`--ref-format=${options.refFormat}`] : [];
		if (options?.depth != null) {
			// A local-path clone with `--depth` needs the `file://` transport (git's plain-path optimization
			// otherwise ignores depth and hardlinks full history), yielding a genuinely shallow clone.
			execFileSync(
				'git',
				['clone', ...refFormat, '--depth', String(options.depth), `file://${originPath}`, dir],
				{
					stdio: 'pipe',
				},
			);
		} else if (options?.filter != null) {
			execFileSync('git', ['config', 'uploadpack.allowFilter', 'true'], { cwd: originPath, stdio: 'pipe' });
			execFileSync('git', ['config', 'uploadpack.allowAnySHA1InWant', 'true'], {
				cwd: originPath,
				stdio: 'pipe',
			});
			execFileSync(
				'git',
				['clone', ...refFormat, `--filter=${options.filter}`, '--no-checkout', `file://${originPath}`, dir],
				{ stdio: 'pipe' },
			);
		} else {
			execFileSync('git', ['clone', ...refFormat, originPath, dir], { stdio: 'pipe' });
		}
		execFileSync('git', ['config', 'user.email', 'test@gitlens.test'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir, stdio: 'pipe' });
		// See `createTestRepo` on why `tag.gpgsign` needs disabling separately.
		execFileSync('git', ['config', 'tag.gpgsign', 'false'], { cwd: dir, stdio: 'pipe' });
		// See `createTestRepo`: `gc.auto` alone leaves `maintenance.auto` (default true) free to repack.
		execFileSync('git', ['config', 'gc.auto', '0'], { cwd: dir, stdio: 'pipe' });
		execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: dir, stdio: 'pipe' });

		const context = createMinimalContext(options?.hooks, options?.config);
		const provider = new CliGitProvider({
			context: context,
			locator: getGitLocation,
			gitOptions: { gitTimeout: 30000, ...options?.gitOptions },
			indexRefresh: options?.indexRefresh,
			refreshIndexAfterWrites: options?.refreshIndexAfterWrites,
		});

		return {
			path: dir,
			provider: provider,
			cleanup: () => {
				provider.dispose();
				rmSync(dir, { recursive: true, force: true });
			},
		};
	} catch (ex) {
		rmSync(dir, { recursive: true, force: true });
		throw ex;
	}
}

/**
 * The maintenance sub-provider, asserted present. `GlCliGitProvider` always supplies it — only the Live
 * Share subclass reports it absent — but the getter is optional so that override is expressible.
 */
export function maintenanceOf(repo: TestRepo): NonNullable<CliGitProvider['maintenance']> {
	const maintenance = repo.provider.maintenance;
	if (maintenance == null) throw new Error('The maintenance sub-provider is unavailable for this repo');

	return maintenance;
}

/** The chain dir a `--split` commit-graph write produces (the layout the commit-graph task always writes). */
export function commitGraphChainDir(repoPath: string): string {
	return join(repoPath, '.git', 'objects', 'info', 'commit-graphs');
}

/** Reads a `.git/gk/config` value directly (bypasses the provider cache) — `undefined` when absent. */
export function gkConfig(repoPath: string, key: string): string | undefined {
	try {
		return (
			execFileSync('git', ['config', '--file', join(repoPath, '.git', 'gk', 'config'), '--get', key], {
				cwd: repoPath,
				encoding: 'utf8',
			}).trim() || undefined
		);
	} catch {
		return undefined;
	}
}
