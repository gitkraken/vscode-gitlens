import { getBestPath, isAbsolute } from '@gitlens/utils/path.js';
import { isLinux, isWindows } from '@gitlens/utils/platform.js';
import { escapeRegex } from '@gitlens/utils/string.js';
import type { GitDirProbe } from './gitDirPoller.js';

// Glob patterns for watching files inside the .git directory.
// They represent pure Git knowledge — the library owns these patterns and
// provides them to the pluggable FileWatcherFactory.

const dotGitFiles =
	'index,HEAD,*_HEAD,MERGE_*,rebase-apply,rebase-apply/**,rebase-merge,rebase-merge/**,sequencer,sequencer/**';

// `worktrees` (the bare entry, no `/*` suffix) is its own pattern: `worktree remove` deletes the whole
// `worktrees/<id>` subtree in one syscall, and some platforms/watcher backends coalesce a same-instant
// subtree delete into a single event for the PARENT directory — `worktrees/*` alone never matches that.
// `classifyGitDirChange` classifies a bare `worktrees` path, so this is watch-coverage only.
//
// Only what `git worktree list` reports per worktree is watched here (its HEAD, lock and location). A
// linked worktree's own index, `*_HEAD`, `MERGE_*`, rebase and sequencer state is watched by that
// worktree's root watcher (`dotGitGlobRoot`) instead, so it never wakes sibling worktrees.
const dotGitWorktreeFiles = 'worktrees,worktrees/*,worktrees/*/HEAD,worktrees/*/locked,worktrees/*/gitdir';

const dotGitCommonFiles = `config,gk/config,refs/**,packed-refs,shallow,info/exclude,FETCH_HEAD,${dotGitWorktreeFiles}`;

/** For a checkout whose `.git` directory is the common one (a standard repo or a main checkout): every .git file */
export const dotGitGlobCombined = `{${dotGitFiles},${dotGitCommonFiles}}`;

/** For worktree repos: root watcher (worktree-specific files only) */
export const dotGitGlobRoot = `{${dotGitFiles}}`;

/** For worktree repos: common watcher (shared config, refs, info, etc.) */
export const dotGitGlobCommon = `{${dotGitCommonFiles}}`;

const dotGitCommonPathRegex = new RegExp(
	`^(?:${dotGitCommonFiles
		.split(',')
		.map(p =>
			p
				.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
				.replace(/\/\*\*$|\*/g, glob => (glob === '*' ? '[^/]*' : '(?:/.*)?')),
		)
		.join('|')})$`,
);

/**
 * Whether a path relative to the common `.git` directory is one {@link dotGitGlobCommon} reads: a file every checkout of
 * the repository shares. A trailing `/**` takes in the directory itself, as a watcher's globstar may
 */
export function isGitDirCommonPath(relativePath: string): boolean {
	return dotGitCommonPathRegex.test(relativePath);
}

/**
 * Paths to leave unwatched under the `.git` directory (relative to it), for a provider that prunes natively.
 * Only paths nothing in the globs above reads: never anything under `refs`, `worktrees/*` itself, `gk`, `info`,
 * or the rebase/sequencer directories.
 */
export const gitDirExcludes: readonly string[] = [
	'objects',
	'logs',
	'hooks',
	'lfs',
	'modules',
	'rr-cache',
	'fsmonitor--daemon*',
	'worktrees/*/logs',
];

/**
 * What a poll stats in a worktree's own `.git` directory when its watcher can't be trusted — the files
 * {@link dotGitGlobRoot} reads.
 */
export const gitDirRootProbes: readonly GitDirProbe[] = [
	{ path: 'HEAD' },
	{ path: 'index' },
	{ path: 'ORIG_HEAD' },
	{ path: 'MERGE_HEAD' },
	{ path: 'CHERRY_PICK_HEAD' },
	{ path: 'REVERT_HEAD' },
	{ path: 'REBASE_HEAD' },
	{ path: 'rebase-merge' },
	{ path: 'rebase-apply' },
	{ path: 'sequencer' },
	// Moves with every commit, reset or checkout on the checked-out branch, without the poll knowing its name
	{ path: 'logs/HEAD', emitAs: ['HEAD'] },
];

/**
 * What a poll stats in the common `.git` directory — the files {@link dotGitGlobCommon} reads, with the `refs/**` it
 * can't list narrowed to its namespace directories (whose mtime moves as a top-level ref is created or deleted) and
 * to the named refs of {@link getGitDirRefProbes}.
 */
export const gitDirCommonProbes: readonly GitDirProbe[] = [
	{ path: 'packed-refs' },
	{ path: 'config' },
	{ path: 'gk/config' },
	{ path: 'info/exclude' },
	{ path: 'refs/heads' },
	// Moves as a remote's directory appears or goes: `git remote remove` and `git remote rename` delete or move each of
	// its loose refs (a packed one is locked through a loose path too), and git removes the emptied directory. Reported
	// as every remote-tracking ref possibly moved, since the poll can't tell which remote it was. A remote whose name
	// nests under a directory another remote still uses (`foo/bar` beside `foo/baz`) leaves it unmoved, so only a named
	// ref's probe sees that one go
	{ path: 'refs/remotes' },
	{ path: 'refs/tags' },
	{ path: 'refs/stash' },
	{ path: 'worktrees' },
	{ path: 'shallow' },
	// A fetch writes it with the remote-tracking refs it updated, which the poll can't list. Git rewrites it even on a
	// fetch that moves nothing, so each fetch is reported as a `remotes` change: the cost of seeing remote-tracking
	// refs no subscriber names
	{ path: 'FETCH_HEAD', emitAs: ['FETCH_HEAD', 'refs/remotes'] },
];

/** For each path a probe of {@link gitDirRootProbes} or {@link gitDirCommonProbes} is emitted as, the probes emitted as it */
export const gitDirProbesByEmittedPath: ReadonlyMap<string, readonly string[]> = getProbesByEmittedPath([
	...gitDirRootProbes,
	...gitDirCommonProbes,
]);

function getProbesByEmittedPath(probes: readonly GitDirProbe[]): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const probe of probes) {
		for (const path of probe.emitAs ?? []) {
			const paths = map.get(path);
			if (paths == null) {
				map.set(path, [probe.path]);
			} else {
				paths.push(probe.path);
			}
		}
	}
	return map;
}

/**
 * Probes for named branches and remote-tracking refs: each loose ref file, and each directory between it and its
 * namespace (`refs/heads/feature` for `refs/heads/feature/x`, `refs/remotes/origin`), whose mtime moves as a sibling
 * ref is created or deleted. A ref created in a directory no named ref sits in is left to `packed-refs`, `logs/HEAD`
 * and `FETCH_HEAD`.
 */
export function getGitDirRefProbes(refs: Iterable<string>): GitDirProbe[] {
	const paths = new Set<string>();
	for (const ref of refs) {
		const namespaceEnd = ref.startsWith('refs/heads/') ? 10 : ref.startsWith('refs/remotes/') ? 12 : -1;
		if (namespaceEnd === -1) continue;

		for (let path = ref; path.length > namespaceEnd; path = path.substring(0, path.lastIndexOf('/'))) {
			paths.add(path);
		}
	}
	return Array.from(paths, path => ({ path: path }));
}

/**
 * The top-level names under the `.git` directory that the globs above read or a poll stats, as one case-insensitive
 * pattern (a folder may sit on a case-insensitive file system)
 */
const watchedGitDirNames = new Set(
	[
		...`${dotGitFiles},${dotGitCommonFiles}`.split(','),
		...gitDirRootProbes.map(p => p.path),
		...gitDirCommonProbes.map(p => p.path),
	].map(p => p.split('/')[0]),
);
const watchedGitDirNameRegex = new RegExp(
	`^(?:${Array.from(watchedGitDirNames, name => name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})$`,
	'i',
);

/**
 * The registered folders whose worktrees core ignores, each as a `/`-separated literal path relative to a repository's
 * common git dir, without `.` or empty segments; any other is dropped. A folder must lie strictly inside the common git
 * dir (never absolute, never through `..`), name no glob syntax (a picomatch group or extglob's parentheses and `|`
 * included) or `:` (a watcher's exclude would read it as a pattern, so `(refs|x)` would leave `refs` unwatched, or a
 * drive), and not lie under `worktrees`, whose admin entries are what tells an ignored worktree apart.
 */
export function sanitizeIgnoredWorktreeFolders(folders: readonly string[] | undefined): string[] {
	if (!folders?.length) return [];

	const sanitized = new Set<string>();
	for (const folder of folders) {
		if (isAbsolute(folder) || /^[\\/]/.test(folder)) continue;

		const segments = folder.split(/[\\/]/).filter(s => s && s !== '.');
		if (
			!segments.length ||
			segments[0].toLowerCase() === 'worktrees' ||
			segments.some(s => s === '..' || /[*?[\]{}()|!:]/.test(s))
		) {
			continue;
		}

		sanitized.add(segments.join('/'));
	}
	return [...sanitized];
}

/**
 * The registered folders a `.git` watcher over the common git dir may leave unwatched: those of
 * {@link sanitizeIgnoredWorktreeFolders} that share no top-level directory with anything the `.git` globs read, which an
 * exclude would hide. Such a folder's worktrees are still ignored, only watched.
 */
export function getIgnoredWorktreeFolderExcludes(folders: readonly string[] | undefined): string[] {
	return sanitizeIgnoredWorktreeFolders(folders).filter(f => !watchedGitDirNameRegex.test(f.split('/')[0]));
}

/**
 * Paths to leave unwatched in the working tree (relative to it), for a provider that prunes natively —
 * the same ones {@link shouldIgnoreWorkingTreePath} drops from events.
 */
export const workingTreeExcludes: readonly string[] = ['**/node_modules', '**/.git', '**/.watchman-cookie-*'];

/** Glob for watching .gitignore files in the working tree */
export const gitIgnoreGlob = '.gitignore';

/** Glob for detecting .git directory creation (repository init/clone) */
export const gitInitGlob = '**/.git';

// Regex-based filters that complement the globs above. The globs tell
// the watcher *what* to observe; these filters tell it what to *skip*
// at runtime (transient lock files, daemon artifacts, etc.).

const ignoredRepoPathRegex = /(?:\/|\\)fsmonitor--daemon(?:\/|\\)|(?:^|\/)index\.lock$/;

/**
 * Returns true if the `.git`-relative path should be ignored
 * (transient filesystem artifacts, not meaningful git state changes).
 */
export function shouldIgnoreRepoPath(relativePath: string): boolean {
	return ignoredRepoPathRegex.test(relativePath);
}

// Anchored to a whole path segment (the lookbehind accepts the start or a separator, which also lets a scan begin
// mid-string at the first segment after a root), so `repo.git/` or `my_node_modules/` don't match. Global so
// `lastIndex` can start the scan past the root.
const ignoredWorkingTreePathRegex = /(?<![^\\/])(?:(?:node_modules|\.git)(?:[\\/]|$)|\.watchman-cookie-)/g;

const ignoredPosixWorkingTreePathRegex = /(?<![^/])(?:(?:node_modules|\.git)(?:\/|$)|\.watchman-cookie-)/g;

function isIgnoredWorkingTreePathFrom(path: string, from: number, pattern = ignoredWorkingTreePathRegex): boolean {
	pattern.lastIndex = from;
	return pattern.test(path);
}

/**
 * Returns true if the working tree path, relative to the repository root, should be ignored
 * (node_modules, .git internals, watchman cookies). Only whole segments match.
 */
export function shouldIgnoreWorkingTreePath(relativePath: string): boolean {
	return isIgnoredWorkingTreePathFrom(relativePath, 0);
}

/**
 * Creates the per-event noise check for a working-tree watcher. It judges only the part of an absolute event path
 * inside `repoPath`, so folders above the root (`app.git/feature`, a `node_modules` ancestor) never count. The root is
 * compiled once here, so an event costs one anchored match and a scan of its tail, with no path normalization. The
 * match uses POSIX separators for absolute POSIX paths and tolerates case differences off Linux.
 *
 * A path not under the root is judged whole.
 */
export function createWorkingTreeNoiseFilter(repoPath: string): (absoluteEventPath: string) => boolean {
	const posixRoot =
		!isWindows && repoPath.startsWith('/')
			? new RegExp(`${escapeRegex(repoPath.replace(/\/$/, ''))}(?:/|$)`, isLinux ? 'y' : 'iy')
			: undefined;
	const root = getBestPath(repoPath);
	const source = root.split('/').map(escapeRegex).join('[\\\\/]');
	// Sticky: the match must start at `lastIndex` (0), so it is a prefix test with no scan
	const rootRegex = new RegExp(
		`${root.startsWith('/') ? '' : '[\\\\/]?'}${source}(?:[\\\\/]|$)`,
		isLinux ? 'y' : 'iy',
	);

	return (absoluteEventPath: string): boolean => {
		if (posixRoot != null && absoluteEventPath.startsWith('/')) {
			posixRoot.lastIndex = 0;
			const from = posixRoot.test(absoluteEventPath) ? posixRoot.lastIndex : 0;
			return isIgnoredWorkingTreePathFrom(absoluteEventPath, from, ignoredPosixWorkingTreePathRegex);
		}

		rootRegex.lastIndex = 0;
		return isIgnoredWorkingTreePathFrom(
			absoluteEventPath,
			rootRegex.test(absoluteEventPath) ? rootRegex.lastIndex : 0,
		);
	};
}
