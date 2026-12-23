import { promises as fs, statSync } from 'fs';
import { hostname, userInfo } from 'os';
import { env as process_env } from 'process';
import type { Cache, GkConfigInvalidationTarget, GkReconcileOutcome } from '@gitlens/git/cache.js';
import type { GitServiceContext } from '@gitlens/git/context.js';
import { WorkspaceUntrustedError } from '@gitlens/git/errors.js';
import type { GitDir } from '@gitlens/git/models/repository.js';
import type { SigningConfig, SigningFormat, ValidationResult } from '@gitlens/git/models/signature.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import type {
	DeprecatedGkConfigKeys,
	GitConfigKeys,
	GitConfigSubProvider,
	GitConfigType,
	GkConfigKeys,
} from '@gitlens/git/providers/config.js';
import { parseBranchMetadataGkConfigKey } from '@gitlens/git/utils/branch.utils.js';
import { getCommonRepositoryPath } from '@gitlens/git/utils/repository.utils.js';
import { CancellationError, isCancellationError } from '@gitlens/utils/cancellation.js';
import { gate } from '@gitlens/utils/decorators/gate.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { HoldOffMap } from '@gitlens/utils/holdOffMap.js';
import { first, some } from '@gitlens/utils/iterable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { dirname, getBestPath, isAbsolute, joinPaths, normalizePath } from '@gitlens/utils/path.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import type { CacheController } from '@gitlens/utils/promiseCache.js';
import { fileUri } from '@gitlens/utils/uri.js';
import type { CliGitProviderInternal } from '../cliGitProvider.js';
import { fsExists } from '../exec/exec.js';
import type { Git } from '../exec/git.js';
import { isFolder, isGitAnswer, isGitUnanswered, throwIfUnanswered } from '../exec/git.js';
import { isGitDirMovedByEnv, readGitDirs, readGitDirsOrReject } from '../exec/gitDirResolver.js';
import { KeyedSequencer } from '../exec/indexLock.js';

type RepositoryInfo =
	| { repoPath: string; gitDir: string; commonGitDir: string | undefined; superprojectPath: string | undefined }
	| [safe: true, repoPath: string]
	| [safe: false]
	| [];

const mappedAuthorRegex = /(.+)\s<(.+)>/;
const emptyArray: readonly never[] = Object.freeze([]);

interface IgnoreConfig {
	readonly excludesFile: string | undefined;
	readonly ignoreCase: string | undefined;
	readonly worktreeConfig?: boolean;
}

/** How long after a failed read of the current user git isn't run again to read it */
const failedCurrentUserReadWait = 60 * 1000;

/** The clock a failed current-user read's wait is measured on, exported for testing */
export const currentUserReadClock = { now: (): number => Date.now() };

/** Catch-all pattern matching every key in `.git/gk/config` for the one-shot bulk read. */
const gkConfigAllPattern = '.';

/**
 * Maps from failed bulk reads, which a reconcile must not diff as the file's content, each to the read that produced
 * it. Module-wide, like {@link gkConfigMapReads}: a reconcile can join a read another provider sharing its `Cache`
 * started.
 */
const failedGkConfigMaps = new WeakMap<Map<string, string>, GkConfigMapRead>();

/** What the bulk read behind a cached gk config map saw of `.git/gk/config` before it spawned */
interface GkConfigMapRead {
	/** Set as the read spawns; until then it can only see the file as it is after every change reported so far */
	spawned: boolean;
	path?: string;
	/** The file's {@link getGkConfigFingerprint} taken right before the read spawned; `undefined` when untrusted */
	fingerprint?: string;
}

/**
 * The read behind each commonPath's cached gk config map, per `Cache`. Recorded as the read starts, which is when
 * the cache creates the entry for it, so it always describes the entry cached now. Kept per `Cache` rather than per
 * provider, since providers sharing a `Cache` serve each other's reads.
 */
const gkConfigMapReads = new WeakMap<Cache, Map<string, GkConfigMapRead>>();

/** The wall clock a read's fingerprint is checked against (see {@link isGkConfigStatRacy}), exported for testing */
export const gkConfigFingerprintClock = { now: (): number => Date.now() };

const nsPerMs = 1_000_000n;
const nsPerSecond = 1_000_000_000n;

/**
 * Whether a stat of `.git/gk/config` taken at `statTimeMs` came too soon after the file's last change to vouch for
 * the file staying unchanged while it matches — git's "racily clean" index entries. A later write in the same tick of
 * the filesystem's clock as that change, of the same size and given the inode the stat saw (freed by the write in
 * between and reused), gets the same fingerprint; once the stat is a tick past the change, any later write carries a
 * later time. Times that are whole seconds come from a filesystem that keeps no finer (ext4 with 128-byte inodes,
 * HFS+, FAT's 2-second mtime, some network mounts), so the stat must be 2s past; otherwise 50ms covers the coarsest
 * tick a finer clock still has (a 10ms jiffy, Windows' 15.6ms timer) and the wall clock lagging it by one. A file
 * changed after `statTimeMs` (a clock ahead of ours) is racy too. Exported for testing.
 */
export function isGkConfigStatRacy(mtimeNs: bigint, ctimeNs: bigint, statTimeMs: number): boolean {
	const changedNs = mtimeNs > ctimeNs ? mtimeNs : ctimeNs;
	const marginNs = mtimeNs % nsPerSecond === 0n && ctimeNs % nsPerSecond === 0n ? 2n * nsPerSecond : 50n * nsPerMs;
	return BigInt(Math.floor(statTimeMs)) * nsPerMs - changedNs < marginNs;
}

/**
 * A stat of `.git/gk/config` that two stats share only if no write landed between them: `git config` writes a lock
 * file and renames it over the original, so every write gives the file a new inode, and its size and times tell
 * apart a later write that lands on a freed inode — unless that write fell in the same clock tick as the change the
 * first stat saw, which `statTimeMs` rules out (see {@link isGkConfigStatRacy}): given the time the stat is taken,
 * a stat that racy is `undefined`, never matching. `'absent'` when there is no file, `undefined` when it can't be
 * stat'd.
 */
function getGkConfigFingerprint(path: string, statTimeMs?: number): string | undefined {
	try {
		const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
		if (stat == null) return 'absent';
		if (statTimeMs != null && isGkConfigStatRacy(stat.mtimeNs, stat.ctimeNs, statTimeMs)) return undefined;

		return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch {
		return undefined;
	}
}

/**
 * Canonicalizes a git config key for lookup against `--get-regexp` output, which git emits with the
 * section and variable-name lowercased and only the subsection case-preserved. Without this a
 * subsection-less key like `gk.defaultRemote` would miss the lowercased `gk.defaultremote` in the map.
 */
export function canonicalizeGitConfigKey(key: string): string {
	const first = key.indexOf('.');
	if (first === -1) return key.toLowerCase();

	const last = key.lastIndexOf('.');
	// `section.name` (no subsection) → fully lowercased; `section.subsection.name` → lowercase
	// section + name, preserve the case-sensitive subsection in the middle.
	if (first === last) return key.toLowerCase();
	return `${key.slice(0, first).toLowerCase()}${key.slice(first, last)}${key.slice(last).toLowerCase()}`;
}

/**
 * Parses git config --get-regex output into a Map.
 * The output format is "key value" per line, where key and value are space-separated.
 *
 * A line with NO space at all is git's rendering of a bareword/valueless entry (`key`, no `=`) — git's
 * OWN config parser reads that as boolean TRUE (git-config(1): "a variable defined without `= <value>`
 * is taken as true"), confirmed against git's `format_config` (builtin/config.c): the key-delimiter is
 * appended unconditionally, then backed out ONLY when the stored value is NULL (the bareword case) —
 * an explicit empty value (`key =`) is a real, non-NULL empty string, so its line KEEPS the trailing
 * space and is already handled by the branch below, byte-distinct from a bareword line.
 *
 * By default a bareword line is skipped (the historical behavior, which reads as "unset" — wrong, but
 * safe); pass `includeValueless` to map it to the literal string `'true'` instead, so `parseGitBoolean`
 * and callers checking `.has()` for "configured" both read it correctly.
 */
export function parseConfigRegexOutput(
	data: string | undefined,
	options?: { includeValueless?: boolean },
): Map<string, string> {
	const configMap = new Map<string, string>();
	if (!data) return configMap;

	for (const line of data.split('\n')) {
		if (!line) continue;

		const spaceIndex = line.indexOf(' ');
		if (spaceIndex === -1) {
			if (options?.includeValueless) {
				configMap.set(line, 'true');
			}
			continue;
		}

		configMap.set(line.substring(0, spaceIndex), line.substring(spaceIndex + 1));
	}

	return configMap;
}

/**
 * Parses `git config --null --get-regexp` output into every value of each key, in the order git printed them. Each
 * entry is its key, a newline and its value, ended by a NUL, so a value may hold newlines or spaces unambiguously.
 * A valueless entry (`key`, no `=`), which git prints with no newline, is skipped, as {@link parseConfigRegexOutput}
 * skips it by default.
 */
export function parseConfigRegexNullOutput(data: string | undefined): Map<string, string[]> {
	const configMap = new Map<string, string[]>();
	if (!data) return configMap;

	for (const entry of data.split('\0')) {
		const newlineIndex = entry.indexOf('\n');
		if (newlineIndex === -1) continue;

		const key = entry.substring(0, newlineIndex);
		const value = entry.substring(newlineIndex + 1);
		const values = configMap.get(key);
		if (values != null) {
			values.push(value);
		} else {
			configMap.set(key, [value]);
		}
	}

	return configMap;
}

export function parseGitBoolean(value: string | undefined): boolean {
	if (value == null) return false;

	const normalized = value.toLowerCase().trim();
	return normalized === 'true' || normalized === 'yes' || normalized === 'on' || normalized === '1';
}

/** Whether a git config value spells boolean-false (`false`/`no`/`off`/`0`/empty), per git's maybe-bool parsing. */
export function isGitBooleanFalse(value: string): boolean {
	const normalized = value.toLowerCase().trim();
	return (
		normalized === '' || normalized === 'false' || normalized === 'no' || normalized === 'off' || normalized === '0'
	);
}

/** Splits `git config --null --get-regexp` output into its entries, in order; a key set without a value has none */
export function parseConfigListing(listing: string): [key: string, value: string | undefined][] {
	const entries: [key: string, value: string | undefined][] = [];
	for (const entry of listing.split('\0')) {
		if (!entry) continue;

		const separator = entry.indexOf('\n');
		entries.push(
			separator < 0 ? [entry, undefined] : [entry.substring(0, separator), entry.substring(separator + 1)],
		);
	}
	return entries;
}

/**
 * Whether `listing` shows config that can differ by checkout over time: `extensions.worktreeConfig` (each checkout's
 * `config.worktree`), or a conditional include that is neither `hasconfig:` nor `gitdir:`, since `onbranch:` follows
 * each checkout's HEAD and an unknown condition might follow anything. A `gitdir:` include matching only some
 * checkouts is accepted as shared: it is the common identity setup, and treating it as differing would end sharing for
 * nearly everyone. The cost is a known gap: an edit to a file only those checkouts include goes unseen there, since
 * nothing watches it, until a change the shared listing does see.
 */
export function mayConfigDifferByCheckout(listing: string): boolean {
	for (const [key, value] of parseConfigListing(listing)) {
		if (key === 'extensions.worktreeconfig') {
			// A key set without a value is true
			if (value == null || !isGitBooleanFalse(value)) return true;

			continue;
		}
		if (!key.startsWith('includeif.')) continue;

		const condition = key.substring('includeif.'.length, key.lastIndexOf('.'));
		if (
			condition.startsWith('hasconfig:') ||
			condition.startsWith('gitdir:') ||
			condition.startsWith('gitdir/i:')
		) {
			continue;
		}

		return true;
	}
	return false;
}

function parseIgnoreConfigListing(listing: string, observableOnly: boolean): IgnoreConfig | undefined {
	let excludesFile: string | undefined;
	let ignoreCase: string | undefined;
	for (const [key, value] of parseConfigListing(listing)) {
		if (observableOnly && (key === 'include.path' || key.startsWith('includeif.') || key === 'core.worktree')) {
			return undefined;
		}
		// KEEP: listing tracked-but-ignored paths expands a sparse index, about 1 s per index change at 400k files
		if (observableOnly && key === 'index.sparse' && (value == null || !isGitBooleanFalse(value))) return undefined;

		if (key === 'core.excludesfile') {
			if (observableOnly && (!value || value !== value.trim())) return undefined;

			excludesFile = value?.trim() || undefined;
		} else if (key === 'core.ignorecase') {
			ignoreCase = value == null ? 'true' : value.trim() || (observableOnly ? '' : undefined);
		}
	}
	return { excludesFile: excludesFile, ignoreCase: ignoreCase };
}

export async function withUntrackedInSubmodules(
	provider: CliGitProviderInternal,
	repoPath: string,
	configs: readonly string[],
): Promise<readonly string[]> {
	let configured: Map<string, string>;
	try {
		configured = await provider.config.getConfigRegex(repoPath, '^diff\\.ignoresubmodules$');
	} catch {
		return configs;
	}
	if (configured.size !== 0) return configs;

	// SEE: git diff skips untracked submodule content unless an ignore setting is given (git 2.31 RelNotes; git 2.56.1)
	return [...configs, '-c', 'diff.ignoreSubmodules=none'];
}

export class ConfigGitSubProvider implements GitConfigSubProvider {
	private ignoreConfigEnvironment?: Readonly<Record<string, string | undefined>>;

	constructor(
		private readonly context: GitServiceContext,
		private readonly git: Git,
		private readonly cache: Cache,
		private readonly provider: CliGitProviderInternal,
	) {
		this.cache.setGkConfigReconciler((repoPath, priorSnapshot) => this.reconcileGkConfig(repoPath, priorSnapshot));
	}

	/**
	 * Failed reads of the current user by repository path, each with the drop stamp taken before it. Not a cached answer:
	 * it only holds git off for a while, and a drop of the path's user (a config change, close or reset) ends it
	 */
	private readonly failedUserReads = new HoldOffMap<string, number>(
		failedCurrentUserReadWait,
		256,
		currentUserReadClock,
	);

	/**
	 * In-flight gk-config reconciles keyed by commonPath. `pending` records that another `'gkConfig'`
	 * event landed mid-pass, so one trailing pass runs after the current one settles. `paths` holds every
	 * worktree path that reported the change, mapped to its close generation at that moment — the pass
	 * reads through one that's still open and notifies all of them.
	 */
	private readonly _gkConfigReconciles = new Map<string, { pending: boolean; paths: Map<string, number> }>();

	/**
	 * The latest pending `setGkConfig` write of each `commonPath\0key`. A call writing the same value with the same
	 * invalidation and error options joins it; any other call chains after it, so one key's writes land in call order. Cleared on settle.
	 */
	private readonly _pendingGkConfigWrites = new Map<
		string,
		{ value: string | undefined; skipKey: string; throwOnError: boolean; promise: Promise<void> }
	>();

	/** Writes each `.git/gk/config` one at a time — concurrent `git config` writes fail on its lock */
	private readonly _gkConfigWrites = new KeyedSequencer();

	@trace({ quiet: true })
	getConfig(
		repoPath: string | undefined,
		key: GitConfigKeys,
		options?: { global?: boolean; runGitLocally?: boolean; type?: GitConfigType },
	): Promise<string | undefined> {
		const global = options?.global || repoPath == null;
		return this.cache.getConfig(global ? undefined : repoPath, key, () =>
			this.getConfigCore(repoPath, key, options),
		);
	}

	private async getConfigCore(
		repoPath: string | undefined,
		key: string,
		options?: {
			env?: Readonly<Record<string, string | undefined>>;
			file?: string;
			global?: boolean;
			runGitLocally?: boolean;
			type?: GitConfigType;
		},
	): Promise<string | undefined> {
		const args = ['config', '--get'];
		if (options?.file) {
			args.push('-f', options.file);
		} else if (options?.global || repoPath == null) {
			args.push('--global');
		}
		if (options?.type) {
			args.push(`--type=${options.type}`);
		}
		args.push(key);

		const result = await this.git.run(
			{ cwd: repoPath ?? '', env: options?.env, errors: 'ignore', runLocally: options?.runGitLocally },
			...args,
		);
		return result.stdout.trim() || undefined;
	}

	getIgnoreConfig(repoPath: string, options: { observableOnly: true }): Promise<IgnoreConfig | undefined>;
	getIgnoreConfig(repoPath: string): Promise<IgnoreConfig>;
	@trace({ quiet: true })
	async getIgnoreConfig(repoPath: string, options?: { observableOnly: true }): Promise<IgnoreConfig | undefined> {
		const env = this.git.getRunEnvironment();
		if (this.ignoreConfigEnvironment != null && env !== this.ignoreConfigEnvironment) {
			this.cache.deleteIgnoreConfig();
		}
		this.ignoreConfigEnvironment = env;
		const commonPath = this.cache.getCommonPath(repoPath);
		const listing = await this.cache.getIgnoreConfigListing(repoPath, (path, cacheable, signal) =>
			this.readIgnoreConfigListing(path, env, cacheable, signal),
		);
		if (options?.observableOnly) {
			if (listing == null) return undefined;
			if (!mayConfigDifferByCheckout(listing)) return parseIgnoreConfigListing(listing, true);

			const ownListing =
				repoPath === commonPath
					? listing
					: await this.readIgnoreConfigListing(repoPath, env, undefined, undefined);
			const ownConfig = ownListing != null ? parseIgnoreConfigListing(ownListing, true) : undefined;
			return ownConfig != null ? { ...ownConfig, worktreeConfig: true } : undefined;
		}

		if (listing != null && (repoPath === commonPath || !mayConfigDifferByCheckout(listing))) {
			return parseIgnoreConfigListing(listing, false);
		}

		const [excludesFileResult, ignoreCaseResult] = await Promise.allSettled([
			this.getConfigCore(repoPath, 'core.excludesFile', { env: env }),
			this.getConfigCore(repoPath, 'core.ignorecase', { env: env }),
		]);
		return { excludesFile: getSettledValue(excludesFileResult), ignoreCase: getSettledValue(ignoreCaseResult) };
	}

	private async readIgnoreConfigListing(
		cwd: string,
		env: Readonly<Record<string, string | undefined>>,
		cacheable: CacheController | undefined,
		cancellation: AbortSignal | undefined,
	): Promise<string | undefined> {
		// KEEP: cache validation may defer this factory past an environment change.
		if (env !== this.git.getRunEnvironment()) {
			cacheable?.invalidate();
			return undefined;
		}

		const result = await this.git.run(
			{ cwd: cwd, env: env, cancellation: cancellation, errors: 'ignore' },
			'config',
			'--null',
			'--get-regexp',
			'^(core\\.excludesfile|core\\.ignorecase|core\\.worktree|include\\.path|includeif\\..*|extensions\\.worktreeconfig|index\\.sparse)$',
		);
		if (cancellation?.aborted) throw new CancellationError();

		if (result.completion.status !== 'exited' || (result.exitCode !== 0 && result.exitCode !== 1)) {
			cacheable?.invalidate();
			return undefined;
		}
		return result.stdout;
	}

	/** Rejects when git couldn't read the configuration; a read that matched no key is an empty map */
	@trace({ quiet: true })
	getConfigRegex(
		repoPath: string | undefined,
		pattern: string,
		options?: { global?: boolean; runGitLocally?: boolean },
	): Promise<Map<string, string>> {
		const global = options?.global || repoPath == null;
		return this.cache.getConfigRegex(global ? undefined : repoPath, pattern, () =>
			this.getConfigRegexCore(repoPath, pattern, options),
		);
	}

	/**
	 * Every value of each key matching `pattern` (`git config --get-regexp`), for a key git lets repeat, like
	 * `remote.<name>.fetch`: {@link getConfigRegex} keeps only each key's last value. Cached beside it, so the same
	 * writes and config changes clear it. Rejects when git couldn't read the configuration.
	 */
	@trace({ quiet: true })
	async getConfigRegexAll(repoPath: string, pattern: string): Promise<Map<string, string[]>> {
		// Under a key no regex is spelled as, with each key's values joined by a NUL, which no value can hold
		// Read from, and cached under, the common path, never the caller's checkout: every worktree is served this one
		// entry, so it must not take in a `config.worktree` of whichever checkout happened to read first
		const commonPath = this.cache.getCommonPath(repoPath);
		const joined = await this.cache.getConfigRegex(commonPath, `\0all\0${pattern}`, async () => {
			const result = await this.git.run(
				{ cwd: commonPath, errors: 'ignore' },
				'config',
				'--null',
				'--get-regexp',
				pattern,
			);
			// 1 is git's exit code for no key matching
			if (result.completion.status !== 'exited' || (result.exitCode !== 0 && result.exitCode !== 1)) {
				throw new Error(`Unable to read the config keys matching '${pattern}'`);
			}

			return new Map(
				Array.from(parseConfigRegexNullOutput(result.stdout), ([key, values]) => [key, values.join('\0')]),
			);
		});
		return new Map(Array.from(joined, ([key, value]) => [key, value.split('\0')]));
	}

	private async getConfigRegexCore(
		repoPath: string | undefined,
		pattern: string,
		options?: { file?: string; global?: boolean; runGitLocally?: boolean },
	): Promise<Map<string, string>> {
		const args = ['config', '--get-regex'];
		if (options?.file) {
			args.push('-f', options.file);
		} else if (options?.global || repoPath == null) {
			args.push('--global');
		}
		args.push(pattern);

		const result = await this.git.run(
			{ cwd: repoPath ?? '', errors: 'ignore', runLocally: options?.runGitLocally },
			...args,
		);
		// 1 is git's exit code for no key matching; anything else is a read that never answered
		if (result.completion.status !== 'exited' || (result.exitCode !== 0 && result.exitCode !== 1)) {
			throw new Error(`Unable to read the config keys matching '${pattern}'`);
		}

		// Deliberately NOT `.trim()`-ed: an explicit-empty value's LAST line ends in a meaningful trailing
		// space, and `.trim()`-ing the whole (possibly multi-line) buffer strips it — `parseConfigRegexOutput`
		// already skips the blank line a trailing newline produces, so no trim is needed.
		return parseConfigRegexOutput(result.stdout);
	}

	@debug()
	async setConfig(
		repoPath: string | undefined,
		key: GitConfigKeys,
		value: string | undefined,
		options?: { file?: string; global?: boolean },
	): Promise<void> {
		await this.setConfigCore(repoPath, key, value, options);

		// A branch's upstream (`remote`/`merge`) is read back through the cached branch list, which a
		// `'config'` reset alone leaves serving the old tracking info.
		if (repoPath != null && !options?.file && /^branch\..+\.(?:remote|merge)$/i.test(key)) {
			this.context.hooks?.cache?.onReset?.(repoPath, 'branches');
		}

		// A `--global` or custom-`file` write isn't this repository's `.git/config`
		if (repoPath != null && !options?.file && !options?.global) {
			this.context.hooks?.repository?.onChanged?.(repoPath, ['config']);
		}
	}

	private async setConfigCore(
		repoPath: string | undefined,
		key: string,
		value: string | undefined,
		options?: { file?: string; global?: boolean; throwOnError?: boolean },
	): Promise<void> {
		const args: string[] = ['config'];

		if (options?.file) {
			args.push('-f', options.file);
		} else {
			const global = options?.global || repoPath == null;
			args.push(global ? '--global' : '--local');
		}

		if (value == null) {
			args.push('--unset', key);
		} else {
			args.push(key, value);
		}

		await this.git.run(
			{ cwd: repoPath ?? '', runLocally: true, errors: options?.throwOnError ? 'throw' : undefined },
			...args,
		);

		// Only invalidate cache when not using a custom file (custom files aren't cached)
		if (!options?.file) {
			const global = options?.global || repoPath == null;
			// Invalidate the cached value for this key and clear all regex patterns for this scope
			this.cache.deleteConfig(global ? undefined : repoPath, key);
		}
	}

	@debug({ quiet: true })
	async getCurrentUser(repoPath: string): Promise<GitUser | undefined> {
		if (!repoPath) return undefined;

		const scope = getScopedLogger();

		const validation = this.cache.validateBeforeRead(repoPath);
		if (validation != null) {
			await validation;
		}

		const cached = this.cache.currentUser.get(repoPath);
		if (cached != null) return cached;
		// If we found null, user data was not found - don't bother trying again
		if (cached === null) return undefined;

		// A config change, close or reset mid-read drops what this read would cache, so it mustn't put its answer back.
		// The path's own stamp keys the shared read, so a call made after a drop of its user reads again rather than
		// joining it, and a drop of anything else splits no shared read
		const failedDropStamp = this.failedUserReads.get(repoPath);
		if (failedDropStamp != null) {
			if (!this.cache.isDroppedSince('currentUser', repoPath, failedDropStamp)) return undefined;

			this.failedUserReads.release(repoPath);
		}

		return this.readCurrentUser(repoPath, this.cache.getDropStamp('currentUser', repoPath), scope);
	}

	@gate((repoPath: string, dropStamp: number) => `${repoPath}|${dropStamp}`)
	private async readCurrentUser(
		repoPath: string,
		dropStamp: number,
		scope: ScopedLogger | undefined,
	): Promise<GitUser | undefined> {
		const setCachedUser = (value: GitUser | null): void => {
			if (!this.cache.isDroppedSince('currentUser', repoPath, dropStamp)) {
				this.cache.currentUser.set(repoPath, value);
			}
		};

		const user: GitUser = { name: undefined, email: undefined };

		try {
			const configMap = await this.getConfigRegex(repoPath, '^user\\.(name|email)$', {
				runGitLocally: true,
			});
			this.failedUserReads.release(repoPath);
			if (configMap.size) {
				user.name = configMap.get('user.name');
				user.email = configMap.get('user.email');
			} else {
				user.name =
					process_env.GIT_AUTHOR_NAME || process_env.GIT_COMMITTER_NAME || getOsUsername() || undefined;
				if (!user.name) {
					// If we found no user data, mark it so we won't bother trying again
					setCachedUser(null);
					return undefined;
				}

				user.email =
					process_env.GIT_AUTHOR_EMAIL ||
					process_env.GIT_COMMITTER_EMAIL ||
					process_env.EMAIL ||
					`${user.name}@${hostname()}`;
			}

			const author = `${user.name} <${user.email}>`;
			// Check if there is a mailmap for the current user
			const result = await this.git.run({ cwd: repoPath, errors: 'ignore' }, 'check-mailmap', author);

			if (result.stdout && result.stdout !== author) {
				const match = mappedAuthorRegex.exec(result.stdout);
				if (match != null) {
					[, user.name, user.email] = match;
				}
			}

			setCachedUser(user);
			return user;
		} catch (ex) {
			// A failed read says nothing about the user, so no answer is kept: calls within the wait answer no user
			// without running git, and then it is read again (a refusal isn't waited on, so it reads again once the
			// host trusts the workspace)
			if (ex instanceof WorkspaceUntrustedError) return undefined;

			if (!this.cache.isDroppedSince('currentUser', repoPath, dropStamp)) {
				this.failedUserReads.hold(repoPath, dropStamp);
			}

			scope?.error(ex);
			return undefined;
		}
	}

	@trace({ quiet: true, exit: r => `returned ${r}` })
	async getDefaultWorktreePath(repoPath: string): Promise<string | undefined> {
		// `undefined` when git gives no answer: every caller can go on without knowing which worktree is the default
		const gitDir = await this.getGitDir(repoPath).catch(() => undefined);
		if (gitDir == null) return undefined;

		// As `git worktree list` does, a common git dir not named `.git` stands for its own main worktree
		return getBestPath(getCommonRepositoryPath(gitDir.commonUri ?? gitDir.uri));
	}

	@trace({
		quiet: true,
		exit: r =>
			`returned ${r.uri.toString(true)}, commonUri=${r.commonUri?.toString(true)}, parentUri=${r.parentUri?.toString(true)}`,
	})
	async getGitDir(repoPath: string): Promise<GitDir> {
		const cached = this.cache.gitDir.get(repoPath);
		if (cached != null) return cached;

		const scope = getScopedLogger();
		// Neither cached nor joined once unregistered mid-read: the path may come back as another repository's checkout.
		// The generation keys the shared read, so a call made after an unregister reads again
		return this.readGitDir(repoPath, this.cache.getCloseGeneration(repoPath), scope);
	}

	@gate((repoPath: string, closeGeneration: number) => `${repoPath}|${closeGeneration}`)
	private async readGitDir(
		repoPath: string,
		closeGeneration: number,
		scope: ScopedLogger | undefined,
	): Promise<GitDir> {
		let gitDir: GitDir;
		const fsGitDirs = await this.readGitDirsWithoutGit(repoPath);
		if (fsGitDirs != null) {
			this.throwIfClosedSince(repoPath, closeGeneration);

			gitDir = toGitDir(fsGitDirs);
			this.cache.gitDir.set(repoPath, gitDir);
			return gitDir;
		}

		const repoInfo = await this.getRepositoryInfo(repoPath);
		if ((Array.isArray(repoInfo) || repoInfo.repoPath !== normalizePath(repoPath)) && this.isTrusted(repoPath)) {
			this.throwIfClosedSince(repoPath, closeGeneration);

			const ownGitDir = await this.readOwnGitDir(repoPath);
			if (ownGitDir != null) {
				this.throwIfClosedSince(repoPath, closeGeneration);

				this.cache.gitDir.set(repoPath, ownGitDir);
				return ownGitDir;
			}
		}

		if (!Array.isArray(repoInfo) && repoInfo != null) {
			this.throwIfClosedSince(repoPath, closeGeneration);

			gitDir = {
				uri: fileUri(repoInfo.gitDir),
				commonUri: repoInfo.commonGitDir ? fileUri(repoInfo.commonGitDir) : undefined,
				parentUri: repoInfo.superprojectPath ? fileUri(repoInfo.superprojectPath) : undefined,
			};
		} else {
			gitDir = {
				uri: this.provider.getAbsoluteUri(joinPaths(repoPath, '.git'), repoPath),
			};
			// A refusal says nothing about the repository, so it is neither kept nor reported as a failed resolve: once
			// the host trusts the path, the next call reads its real git dir
			if (!this.isTrusted(repoPath)) return gitDir;

			this.throwIfClosedSince(repoPath, closeGeneration);

			const gitDirPath = gitDir.uri.toString(true);
			scope?.warn(`rev-parse failed for '${repoPath}'; falling back to '${gitDirPath}'`);
			this.context.hooks?.operations?.onGitDirResolveFailed?.(
				repoPath,
				gitDirPath,
				`rev_parse returned ${JSON.stringify(repoInfo)}`,
			);
		}
		this.cache.gitDir.set(repoPath, gitDir);

		return gitDir;
	}

	/**
	 * The git dir of a `repoPath` that is one itself: a bare repository, or a common git dir not named `.git`, for which
	 * {@link getRepositoryInfo} may answer with a repository around it. `undefined` when `repoPath` isn't a git dir
	 */
	private async readOwnGitDir(repoPath: string): Promise<GitDir | undefined> {
		const result = await this.git.rev_parse__git_dir(repoPath).catch((ex: unknown) => {
			if (isGitAnswer(ex)) return undefined;

			throw ex;
		});
		if (result?.path !== normalizePath(repoPath)) return undefined;

		return toGitDir({ gitDir: result.path, commonGitDir: result.commonPath ?? result.path });
	}

	private throwIfClosedSince(repoPath: string, closeGeneration: number): void {
		if (this.cache.getCloseGeneration(repoPath) !== closeGeneration) {
			throw new Error(`'${repoPath}' was closed while its git dir was read`);
		}
	}

	/**
	 * Caches `repoPath`'s git dir when its files show it (see {@link readGitDirsWithoutGit}), never running git; whether
	 * one is cached. `false` for a layout only git can answer for (a bare repository, a submodule, a
	 * `--separate-git-dir` checkout, a `core.worktree`), which {@link getGitDir} resolves. Rejects when the answer may
	 * differ if asked again soon: a file failed to read in a way that may pass, or the repository closed mid-read
	 */
	@trace({ quiet: true, exit: r => `returned ${r}` })
	async resolveGitDirWithoutGit(repoPath: string): Promise<boolean> {
		if (this.cache.gitDir.get(repoPath) != null) return true;

		const closeGeneration = this.cache.getCloseGeneration(repoPath);
		const fsGitDirs = await this.readGitDirsWithoutGit(repoPath, true);
		this.throwIfClosedSince(repoPath, closeGeneration);
		if (fsGitDirs == null) return false;

		if (this.cache.gitDir.get(repoPath) == null) {
			this.cache.gitDir.set(repoPath, toGitDir(fsGitDirs));
		}
		return true;
	}

	/** Whether git may be run in `repoPath`: the context's workspace flag, then the host's per-path predicate */
	private isTrusted(repoPath: string): boolean {
		return this.context.workspace?.isTrusted !== false && this.git.isPathTrusted(repoPath);
	}

	/**
	 * The git dirs {@link getRepositoryInfo} would report for `repoPath`, when they can be read without running git;
	 * `rejectIfTransient` rejects for a read that failed in a way that may pass (see `readGitDirsOrReject`)
	 */
	private async readGitDirsWithoutGit(
		repoPath: string,
		rejectIfTransient?: boolean,
	): Promise<{ gitDir: string; commonGitDir: string } | undefined> {
		if (!this.isTrusted(repoPath)) return undefined;
		if (isGitDirMovedByEnv(this.git.getRunEnvironment())) return undefined;

		return rejectIfTransient
			? readGitDirsOrReject(repoPath, this.cache.superprojects)
			: readGitDirs(repoPath, this.cache.superprojects);
	}

	/**
	 * Gets the path to the .git/gk/config file for storing GitKraken-specific metadata.
	 * Uses commonPath for worktrees so all worktrees share the same data.
	 */
	private async getGkConfigPath(repoPath: string): Promise<string | undefined> {
		// `undefined` when git gives no answer: gk reads and writes report that as their own failure, not by rejecting
		const gitDir = await this.getGitDir(repoPath).catch((ex: unknown) => {
			Logger.warn(`Unable to locate GitKraken config storage for '${repoPath}': ${String(ex)}`);
			return undefined;
		});
		if (gitDir == null) return undefined;

		// Use commonUri (main .git dir) for worktrees, otherwise use uri
		const basePath = (gitDir.commonUri ?? gitDir.uri).fsPath;
		return joinPaths(basePath, 'gk', 'config');
	}

	@trace({ quiet: true })
	async getGkConfig(
		repoPath: string,
		key: GkConfigKeys | DeprecatedGkConfigKeys,
		options?: { throwOnError?: boolean },
	): Promise<string | undefined> {
		if (options?.throwOnError) return this.getGkConfigStrict(repoPath, key);

		// Served in-memory from a single bulk read of the whole `.git/gk/config` (no gk read needs `--type`).
		// Canonicalize the key the way git does for `--get-regexp` output so subsection-less keys
		// (e.g. `gk.defaultRemote`) match, and coerce an empty value to undefined to match the old
		// `git config --get` (`.trim() || undefined`) contract.
		const map = await this.getGkConfigMap(repoPath);
		return map.get(canonicalizeGitConfigKey(key)) || undefined;
	}

	private async getGkConfigStrict(
		repoPath: string,
		key: GkConfigKeys | DeprecatedGkConfigKeys,
	): Promise<string | undefined> {
		await this.migrateGkConfigFromGitConfig(this.cache.getCommonPath(repoPath));
		const path = await this.getGkConfigPath(repoPath);
		if (path == null) throw new Error('Unable to locate GitKraken config storage');

		try {
			await fs.lstat(path);
		} catch (ex) {
			if ((ex as NodeJS.ErrnoException).code !== 'ENOENT') throw ex;

			// Windows also reports ENOENT for a child beneath a file, so absence needs a directory parent.
			for (const parent of [dirname(path), dirname(dirname(path))]) {
				const entry = await fs.lstat(parent).catch((parentError: unknown) => {
					if ((parentError as NodeJS.ErrnoException).code === 'ENOENT') return undefined;

					throw parentError;
				});
				if (entry == null) continue;

				if (entry.isDirectory() || (entry.isSymbolicLink() && (await fs.stat(parent)).isDirectory())) {
					return undefined;
				}
				break;
			}

			throw ex;
		}

		// Listing has no ambiguous "no matching key" exit code; storage failures must stop read-modify-write.
		const result = await this.git.run(
			{ cwd: repoPath, errors: 'throw', runLocally: true },
			'config',
			'--null',
			'--list',
			'-f',
			path,
		);
		if (result.completion.status !== 'exited' || result.exitCode !== 0) {
			throw new Error('Unable to read GitKraken config');
		}

		return parseConfigRegexNullOutput(result.stdout).get(canonicalizeGitConfigKey(key))?.at(-1) || undefined;
	}

	@trace({ quiet: true })
	async getGkConfigRegex(repoPath: string, pattern: string): Promise<Map<string, string>> {
		const all = await this.getGkConfigMap(repoPath);

		// Filter the bulk map in-memory. The old path passed `pattern` to `git config --get-regex`
		// (errors ignored → empty result on a bad pattern); preserve that no-throw contract here
		// rather than letting an invalid-JS pattern reject the read.
		let re: RegExp;
		try {
			re = new RegExp(pattern);
		} catch {
			return new Map();
		}

		const result = new Map<string, string>();
		for (const [k, v] of all) {
			if (re.test(k)) {
				result.set(k, v);
			}
		}
		return result;
	}

	/**
	 * Reads the entire `.git/gk/config` in one `git config --get-regexp` and caches the parsed map
	 * per commonPath. Per-key (getGkConfig) and per-namespace (getGkConfigRegex) lookups are served
	 * from this single cached read — so a branch-overview render that fans out across several gk
	 * namespaces costs one `git config` call instead of one per namespace.
	 */
	private async getGkConfigMap(repoPath: string): Promise<Map<string, string>> {
		// Migrate BEFORE populating the cache, not inside the factory: a first-time migration calls
		// clearCaches('gkConfig'), which would otherwise evict the in-flight gkConfigMap entry the
		// cache wrapper synchronously stored and force a redundant bulk re-read. Checked here too, not only in the
		// migration: every gk lookup lands here, and entering the migration logs it.
		const commonPath = this.cache.getCommonPath(repoPath);
		if (!this._migratedRepos.has(commonPath)) {
			await this.migrateGkConfigFromGitConfig(commonPath);
		}
		return this.cache.getGkConfigMap(repoPath, async cacheable => {
			const read = this.trackGkConfigMapRead(repoPath);
			const { map, failed } = await this.getGkConfigRegexCore(repoPath, gkConfigAllPattern, read);
			// This map has no TTL and everything gk-related reads through it, so a failed read cached as an
			// empty map would report every branch as having no stored base or merge target for the session —
			// and would make the section-cleanup pre-checks skip real work. Only cache a read that happened.
			if (failed) {
				cacheable.invalidate();
				failedGkConfigMaps.set(map, read);
			}
			return map;
		});
	}

	/** Records the read that is creating `repoPath`'s cached gk config map (see {@link gkConfigMapReads}) */
	private trackGkConfigMapRead(repoPath: string): GkConfigMapRead {
		let reads = gkConfigMapReads.get(this.cache);
		if (reads == null) {
			reads = new Map();
			gkConfigMapReads.set(this.cache, reads);
		}

		const read: GkConfigMapRead = { spawned: false };
		reads.set(this.cache.getCommonPath(repoPath), read);
		return read;
	}

	/**
	 * Hard-evicts the cached gk config map, unless `.git/gk/config` is unchanged since the read behind it stat'd the
	 * file, or that read is yet to spawn. The stat is taken before the read, so a write landing between the two
	 * only costs a re-read on its report, never a missed change. Returns the read it kept, if any.
	 */
	private evictGkConfigMapIfChanged(repoPath: string): GkConfigMapRead | undefined {
		const read = gkConfigMapReads.get(this.cache)?.get(this.cache.getCommonPath(repoPath));
		if (read != null) {
			if (!read.spawned) return read;
			if (
				read.path != null &&
				read.fingerprint != null &&
				getGkConfigFingerprint(read.path) === read.fingerprint
			) {
				return read;
			}
		}

		this.cache.deleteGkConfigMap(repoPath);
		return undefined;
	}

	private async getGkConfigRegexCore(
		repoPath: string,
		pattern: string,
		read: GkConfigMapRead,
	): Promise<{ map: Map<string, string>; failed: boolean }> {
		const gkConfigPath = await this.getGkConfigPath(repoPath);
		if (!gkConfigPath) {
			read.spawned = true;
			return { map: new Map(), failed: true };
		}

		// Taken before the spawn, never after: a write landing in between then only makes its report re-read the file.
		// The clock is read before the stat, so the stat is no earlier than the time it's checked against.
		read.path = gkConfigPath;
		read.fingerprint = getGkConfigFingerprint(gkConfigPath, gkConfigFingerprintClock.now());
		read.spawned = true;
		const result = await this.git.run(
			{ cwd: repoPath, errors: 'ignore', runLocally: true },
			'config',
			'--get-regex',
			'-f',
			gkConfigPath,
			pattern,
		);
		// `--get-regex` exits 1 when nothing matches, which IS an answer (an empty gk config).
		const exited = result.completion.status === 'exited';
		return {
			// Deliberately NOT `.trim()`-ed — see `getConfigRegexCore`'s comment: it strips the trailing
			// space that marks an explicit-empty value's LAST line, silently dropping it from the map.
			map: parseConfigRegexOutput(result.stdout),
			failed: !exited || (result.exitCode !== 0 && result.exitCode !== 1),
		};
	}

	@debug()
	async setGkConfig(
		repoPath: string,
		key: GkConfigKeys | DeprecatedGkConfigKeys,
		value: string | undefined,
		options?: { skipInvalidation?: readonly GkConfigInvalidationTarget[]; throwOnError?: boolean },
	): Promise<void> {
		// A self-write (with skip targets) and a user-driven write of the same value have different invalidation
		// semantics, so only a matching skip option may join: otherwise the user-driven write would skip invalidation.
		// Sorted, so the same targets in any order match.
		const commonPath = this.cache.getCommonPath(repoPath);
		const skipKey = options?.skipInvalidation?.length ? options.skipInvalidation.toSorted().join(',') : '';
		const pendingKey = `${commonPath}\0${key}`;
		const throwOnError = options?.throwOnError === true;

		const previous = this._pendingGkConfigWrites.get(pendingKey);
		if (
			previous != null &&
			previous.value === value &&
			previous.skipKey === skipKey &&
			previous.throwOnError === throwOnError
		) {
			return previous.promise;
		}

		const promise =
			previous != null
				? previous.promise.catch(() => {}).then(() => this.setGkConfigCore(repoPath, key, value, options))
				: this.setGkConfigCore(repoPath, key, value, options);
		const pending = { value: value, skipKey: skipKey, throwOnError: throwOnError, promise: promise };
		this._pendingGkConfigWrites.set(pendingKey, pending);
		// Swallow the cleanup chain's rejection so a failed write doesn't surface as an unhandled
		// rejection separate from the caller's own handling of the returned promise.
		void promise
			.finally(() => {
				if (this._pendingGkConfigWrites.get(pendingKey) === pending) {
					this._pendingGkConfigWrites.delete(pendingKey);
				}
			})
			.catch(() => {});
		return promise;
	}

	private async setGkConfigCore(
		repoPath: string,
		key: GkConfigKeys | DeprecatedGkConfigKeys,
		value: string | undefined,
		options?: { skipInvalidation?: readonly GkConfigInvalidationTarget[]; throwOnError?: boolean },
	): Promise<void> {
		const scope = getScopedLogger();

		const gkConfigPath = await this.getGkConfigPath(repoPath);
		if (!gkConfigPath) {
			if (options?.throwOnError) throw new Error('Unable to locate GitKraken config storage');

			return;
		}

		const gkConfigFolder = joinPaths(gkConfigPath, '..');

		if (!(await this.ensureGkConfigFolder(gkConfigFolder, scope))) {
			if (options?.throwOnError) throw new Error('Unable to prepare GitKraken config storage');

			return;
		}

		// Seed the reconcile snapshot from the pre-write file, so the write below can tell whether it changed the
		// value (first tracked-key write per repository only; the bulk read is cached for everything else)
		if (this.cache.needsGkConfigSnapshot(repoPath, key)) {
			await this.getGkConfigMap(repoPath);
		}

		await this._gkConfigWrites.run(gkConfigPath, undefined, () =>
			this.setConfigCore(repoPath, key, value, { file: gkConfigPath, throwOnError: options?.throwOnError }),
		);

		// Invalidate the bulk map (so the next read re-fetches) and the derived caches for this key's
		// ref, then record the write, which fires `onDidChangeMergeTargets` when it changed a merge key —
		// except for a self-write (`skipInvalidation` given: an internal save while answering a read), which
		// nobody awaits; only another process's watcher reports that one.
		// The `.git/gk/config` file-watcher also fires `'gkConfig'` shortly after, which reconciles
		// the same change (see `reconcileGkConfig`) — recording our own write here keeps that later
		// reconcile from re-diffing this key as an external change.
		this.cache.deleteGkConfig(repoPath, key, options);
		this.cache.recordGkConfigWrite(repoPath, key, value, { announce: options?.skipInvalidation == null });

		// The watcher's report of this write can't reach the cached branches: the snapshot already holds the value
		const metadataKey = parseBranchMetadataGkConfigKey(key);
		if (metadataKey != null) {
			this.cache.patchBranchMetadata(repoPath, [
				{ branch: metadataKey.branch, key: metadataKey.key, value: value },
			]);
		}
	}

	@debug()
	async removeGkConfigBranchSection(repoPath: string, ref: string): Promise<void> {
		if (await this.runGkConfigSectionCommand(repoPath, ref, '--remove-section', `branch.${ref}`)) {
			this.cache.recordGkConfigSectionWrite(repoPath, ref);
		}
	}

	@debug()
	async renameGkConfigBranchSection(repoPath: string, oldRef: string, newRef: string): Promise<void> {
		// Clear the destination first, unconditionally. `--rename-section` onto a section that already
		// exists APPENDS rather than replaces, leaving duplicate keys — and git resolves a duplicated key
		// to its LAST value, so the orphan left by an earlier branch of this name would win over the
		// metadata being moved. Doing this outside `runGkConfigSectionCommand` also covers the case where
		// the source has no gk keys at all, where its pre-check would otherwise skip the whole call and
		// leave the orphan in place for the renamed branch to inherit.
		await this.removeGkConfigBranchSection(repoPath, newRef);
		if (
			await this.runGkConfigSectionCommand(
				repoPath,
				oldRef,
				'--rename-section',
				`branch.${oldRef}`,
				`branch.${newRef}`,
			)
		) {
			this.cache.recordGkConfigSectionWrite(repoPath, oldRef, newRef);
		}
	}

	/**
	 * Runs a section-level `git config` against `.git/gk/config` for `ref`'s section, skipping the
	 * subprocess entirely when the bulk map (already cached on any warm path) shows that ref has no gk
	 * keys — the overwhelmingly common case, since most branches never get gk metadata written at all.
	 *
	 * Never throws: callers invoke this as bookkeeping after a branch op has already succeeded, so a
	 * failure here must not be reported as (or roll back) the branch/checkout/worktree operation itself.
	 * The worst case is metadata that stays behind until the next op on that name.
	 *
	 * Returns whether `.git/gk/config` now reflects the command (it ran, or there was nothing to do), so the
	 * caller can record its own write in the reconcile snapshot only when it actually landed.
	 */
	private async runGkConfigSectionCommand(repoPath: string, ref: string, ...args: string[]): Promise<boolean> {
		const scope = getScopedLogger();
		try {
			const prefix = `branch.${ref}.`;
			const map = await this.getGkConfigMap(repoPath);
			// The shortcut needs a map with CONTENT to be trustworthy. A failed bulk read resolves empty
			// (see `getGkConfigMap`) — the cache refuses it, but this caller still holds it — and an empty map
			// read as authoritative would skip the removal entirely, leaving a deleted branch's base,
			// disposition and issue links behind for the next branch reusing that name. When it's empty, run
			// the command: worst case is a no-op on a section that isn't there.
			if (map.size && !some(map.keys(), k => k.startsWith(prefix))) return true;

			const gkConfigPath = await this.getGkConfigPath(repoPath);
			if (!gkConfigPath) return false;
			// `getGkConfigPath` only joins a path, so check the file: with no `.git/gk/config` there is
			// genuinely nothing to remove, and running the command would fail with a fatal we'd then warn
			// about on every branch delete in a repo that has never had gk metadata.
			if (!(await fsExists(gkConfigPath))) return true;

			const result = await this._gkConfigWrites.run(gkConfigPath, undefined, () =>
				this.git.run(
					{ cwd: repoPath, runLocally: true, errors: 'ignore' },
					'config',
					'-f',
					gkConfigPath,
					...args,
				),
			);
			// `errors: 'ignore'` is deliberate — see the note above on why this must never throw — but that
			// also means the `catch` below never sees a failed write, so without this the metadata silently
			// stays behind (or, on a rename, stays under the old name) with nothing recorded anywhere.
			// Reported, not thrown: the branch op it follows has already succeeded.
			const succeeded = result.completion.status === 'exited' && result.exitCode === 0;
			if (!succeeded) {
				scope?.warn(
					`Failed to update gk config section for '${ref}' in '${repoPath}': ${
						result.completion.status === 'exited'
							? `git config exited ${result.exitCode}`
							: `${result.completion.status} · ${result.completion.error.message}`
					}`,
				);
			}
			// A whole section moved or vanished, which the per-key `deleteGkConfig` cascade can't express.
			// Drop the bulk map so the next read hits disk; the derived caches for the affected ref are
			// evicted by the caller's own `deleteBaseBranchName` plus the `'branches'` cascade it fires.
			this.cache.deleteGkConfigMap(repoPath);
			return succeeded;
		} catch (ex) {
			scope?.error(ex, `Failed to update gk config section for '${ref}' in '${repoPath}'`);
			return false;
		}
	}

	/**
	 * Reconciles a watcher-observed `'gkConfig'` change — registered with the shared `Cache` as its
	 * gk-config reconciler (see the constructor). Hard-evicts the bulk map as the change is reported, unless the file
	 * is unchanged since the map was read (see `evictGkConfigMapIfChanged`), then reads it (from disk, or the map
	 * kept) and diffs it against `priorSnapshot` to cascade
	 * `baseBranchName`/`branchOverviews` only for refs whose merge-relevant keys actually changed, and to evict the
	 * branches only when a branch metadata key (another process's activity stamp) changed. The diff runs on a kept
	 * map too: a read can land between an external write and its report, and already hold the change.
	 *
	 * Serialized per commonPath: a reconcile is a read-then-diff against a single shared baseline, so
	 * two overlapping passes would both diff against the same snapshot and the later change could fall
	 * out entirely. An event arriving mid-pass instead queues one trailing pass, which re-reads and
	 * diffs against the baseline the previous pass just established.
	 *
	 * `.git/gk/config` lives in the common dir, so the watcher delivers one event per worktree sharing it
	 * (see `WatchGroup.onCommonEvent`), and core's own write is reported too. Siblings never run concurrently — the
	 * later ones fold into the in-flight pass — but folding in arms the trailing pass, which re-diffs the map unless
	 * the file changed again. However many siblings land while a pass is running, they coalesce into that single
	 * trailing pass; the cost is the price of never dropping a real change.
	 * Every reporting path is retained because `Repository` matches the follow-up change event on exact
	 * path, and a sibling worktree that never receives one would sit on stale derived values.
	 */
	private reconcileGkConfig(
		repoPath: string,
		priorSnapshot: ReadonlyMap<string, string> | undefined,
	): GkReconcileOutcome | Promise<GkReconcileOutcome> {
		const commonPath = this.cache.getCommonPath(repoPath);

		const inflight = this._gkConfigReconciles.get(commonPath);
		if (inflight != null) {
			// Now, not in the trailing pass: a read between this report and that pass must see the change, and would
			// otherwise join the map read before it
			this.evictGkConfigMapIfChanged(repoPath);
			inflight.paths.set(repoPath, this.cache.getCloseGeneration(repoPath));
			inflight.pending = true;
			// Handed to the in-flight pass's trailing loop, so it IS being reconciled — just not by this
			// call. Reporting a failure here would coarse-clear on every write in a burst.
			return 'deferred';
		}

		const entry = { pending: false, paths: new Map([[repoPath, this.cache.getCloseGeneration(repoPath)]]) };
		this._gkConfigReconciles.set(commonPath, entry);
		return this.runGkConfigReconcile(commonPath, priorSnapshot, entry);
	}

	/** Drops paths that closed since they reported the change; returns whichever remain. */
	private pruneClosedReconcilePaths(paths: Map<string, number>): Map<string, number> {
		for (const [path, generation] of paths) {
			if (this.cache.getCloseGeneration(path) !== generation) {
				paths.delete(path);
			}
		}
		return paths;
	}

	private async runGkConfigReconcile(
		commonPath: string,
		priorSnapshot: ReadonlyMap<string, string> | undefined,
		entry: { pending: boolean; paths: Map<string, number> },
	): Promise<GkReconcileOutcome> {
		const scope = getScopedLogger();
		let snapshot = priorSnapshot;

		try {
			do {
				entry.pending = false;

				// Read through a path that's still open — one worktree closing must not drop the event for
				// its still-open siblings, which is why this reads from the surviving set rather than from
				// whichever path happened to report first.
				const readPath = first(this.pruneClosedReconcilePaths(entry.paths).keys());
				// Every path that reported the change has since closed — nothing left to reconcile, and
				// nothing left holding a stale derived value either.
				if (readPath == null) return 'reconciled';

				// Runs before this pass's first await, so a first pass decides as the change is reported; a trailing one
				// re-checks the map the pass before it read
				const kept = this.evictGkConfigMapIfChanged(readPath);
				let freshMap = await this.getGkConfigMap(readPath);
				// A kept read that failed was started before this pass, which would otherwise have read the file
				// itself, so it gets one fresh read before the coarse fallback
				if (kept != null && failedGkConfigMaps.get(freshMap) === kept) {
					this.cache.deleteGkConfigMap(readPath);
					freshMap = await this.getGkConfigMap(readPath);
				}
				// A failed read diffed as the file's content would remove every key it missed
				if (failedGkConfigMaps.has(freshMap)) {
					throw new Error(`Failed to read the gk config through '${readPath}'`);
				}

				// Paths may have closed while the re-read was in flight; if every one did, there's nothing
				// left to reconcile against.
				if (!this.pruneClosedReconcilePaths(entry.paths).size) return 'reconciled';

				if (this.cache.reconcileGkConfigMap(readPath, snapshot, freshMap)) {
					// Fire a follow-up change: a consumer that re-read on the original event may have done so
					// before this async cascade landed, so it would otherwise hold a stale derived value with
					// nothing left to prompt another re-read. Only the host hears it: it is not a write of
					// core's, and announcing it as one would evict the map just reconciled.
					for (const path of entry.paths.keys()) {
						this.provider.notifyHost(path, ['gkConfig']);
					}
				}

				// `reconcileGkConfigMap` advanced the stored baseline to what we just read; a trailing pass
				// diffs its own read against that.
				snapshot = this.cache.getGkConfigSnapshot(readPath);
			} while (entry.pending);

			return 'reconciled';
		} catch (ex) {
			scope?.error(ex, `Failed to reconcile gk config for '${commonPath}'`);
			// The caller falls back to the coarse clear — derived caches are otherwise left holding
			// pre-change values with nothing to correct them.
			return 'failed';
		} finally {
			this._gkConfigReconciles.delete(commonPath);
		}
	}

	@debug({ quiet: true })
	async getSigningConfig(repoPath: string): Promise<SigningConfig> {
		const scope = getScopedLogger();

		// Fetch all signing-related config in one call
		let configMap: Map<string, string>;
		try {
			configMap = await this.getConfigRegex(
				repoPath,
				'^(commit\\.gpgsign|gpg\\.format|user\\.signingkey|gpg\\.program|gpg\\.ssh\\.program|gpg\\.ssh\\.allowedsignersfile)$',
			);
		} catch (ex) {
			if (ex instanceof WorkspaceUntrustedError) throw ex;

			// Not every caller can take a rejection, so a failed read answers the defaults, which nothing keeps
			scope?.error(ex);
			configMap = new Map();
		}

		// Extract values (keys are lowercase in git output)
		const enabledRaw = configMap.get('commit.gpgsign');
		const format = configMap.get('gpg.format');
		const signingKey = configMap.get('user.signingkey');
		const gpgProgram = configMap.get('gpg.program');
		const sshProgram = configMap.get('gpg.ssh.program');
		const allowedSignersFile = configMap.get('gpg.ssh.allowedsignersfile');

		// Check if git config has commit signing enabled, falling back to the host-level override
		// (e.g. VS Code's `git.enableCommitSigning`) when `commit.gpgsign` is unset/false. The host
		// override can only enable signing, never force it off.
		const isEnabled = parseGitBoolean(enabledRaw) || this.context.config?.signing?.enabled === true;

		return {
			enabled: isEnabled,
			format: (format as SigningFormat) ?? 'gpg',
			signingKey: signingKey,
			gpgProgram: gpgProgram,
			sshProgram: sshProgram,
			allowedSignersFile: allowedSignersFile,
		};
	}

	@debug({ quiet: true })
	async validateSigningSetup(repoPath: string): Promise<ValidationResult> {
		const config = await this.getSigningConfig(repoPath);

		if (!config.signingKey) {
			return { valid: false, error: 'No signing key configured' };
		}

		// Basic validation: just check that a signing key is configured
		// Git will handle the actual validation when signing commits
		return { valid: true };
	}

	@debug()
	async setSigningConfig(
		repoPath: string,
		config: Partial<SigningConfig>,
		options?: { global?: boolean },
	): Promise<void> {
		const scope = getScopedLogger();

		const entries: [GitConfigKeys, string][] = [];
		if (config.enabled != null) {
			entries.push(['commit.gpgsign', config.enabled ? 'true' : 'false']);
		}
		if (config.format != null) {
			entries.push(['gpg.format', config.format]);
		}
		if (config.signingKey != null) {
			entries.push(['user.signingkey', config.signingKey]);
		}
		if (config.gpgProgram != null) {
			entries.push(['gpg.program', config.gpgProgram]);
		}
		if (config.sshProgram != null) {
			entries.push(['gpg.ssh.program', config.sshProgram]);
		}
		if (config.allowedSignersFile != null) {
			entries.push(['gpg.ssh.allowedSignersFile', config.allowedSignersFile]);
		}

		let wrote = false;
		try {
			for (const [key, value] of entries) {
				await this.setConfigCore(repoPath, key, value, options);
				wrote = true;
			}
		} catch (ex) {
			scope?.error(ex);
			throw ex;
		} finally {
			// One `config` announcement for the keys written, rather than one (each fanned out to every worktree) per key
			if (wrote && !options?.global) {
				this.context.hooks?.repository?.onChanged?.(repoPath, ['config']);
			}
		}
	}

	getSigningConfigFlags(config: SigningConfig): string[] {
		const flags: string[] = [];

		if (config.gpgProgram) {
			flags.push('-c', `gpg.program=${config.gpgProgram}`);
		}
		if (config.format && config.format !== 'gpg') {
			flags.push('-c', `gpg.format=${config.format}`);
		}
		if (config.sshProgram) {
			flags.push('-c', `gpg.ssh.program=${config.sshProgram}`);
		}
		if (config.allowedSignersFile) {
			flags.push('-c', `gpg.ssh.allowedSignersFile=${config.allowedSignersFile}`);
		}

		return flags;
	}

	/**
	 * `[]` when git says `cwd` isn't a repository it can use, or `cwd` isn't a folder. Rejects when git gives no answer
	 * (it ran past its time limit, was killed or couldn't start), which says nothing about `cwd`.
	 */
	async getRepositoryInfo(cwd: string): Promise<RepositoryInfo> {
		const stampedPaths = getPathAndAncestors(cwd);
		const closeGeneration = this.getCloseGeneration(stampedPaths);

		const info = await this.readRepositoryInfo(cwd);
		if (Array.isArray(info)) return info;
		// KEEP: a toplevel outside the stamped paths (a symlink's target, another casing) can't tell an unregister mid-read
		if (!stampedPaths.includes(info.repoPath)) return info;
		if (this.getCloseGeneration(stampedPaths) !== closeGeneration) return info;

		this.cache.gitDir.set(info.repoPath, {
			uri: fileUri(info.gitDir),
			commonUri: info.commonGitDir ? fileUri(info.commonGitDir) : undefined,
			parentUri: info.superprojectPath ? fileUri(info.superprojectPath) : undefined,
		});
		return info;
	}

	private getCloseGeneration(paths: readonly string[]): number {
		let generation = 0;
		for (const path of paths) {
			generation += this.cache.getCloseGeneration(path);
		}
		return generation;
	}

	private async readRepositoryInfo(cwd: string): Promise<RepositoryInfo> {
		let result;

		if (!this.isTrusted(cwd)) {
			try {
				await fs.stat(joinPaths(cwd, 'HEAD'));
				result = await this.git.run(
					{ cwd: cwd, errors: 'throw', configs: ['-C', cwd] },
					'rev-parse',
					'--show-cdup',
				);
				if (!result.stdout.trim()) {
					Logger.warn(`Skipping (untrusted); bare clone repository detected in '${cwd}'`);
					return emptyArray as [];
				}
			} catch (ex) {
				// If this throws, we should be good to open the repo, unless git gave no answer about a bare clone
				if (isGitUnanswered(ex)) throw ex;
			}
		}

		try {
			result = await this.git.run(
				{ cwd: cwd, errors: 'throw' },
				'rev-parse',
				'--show-toplevel',
				'--git-dir',
				'--git-common-dir',
				'--show-superproject-working-tree',
			);
			if (!result.stdout) return emptyArray as [];

			// Output is 3-4 lines: show-toplevel, git-dir, git-common-dir, [show-superproject-working-tree]
			// The 4th line is only present for submodules
			const lines = result.stdout.split('\n').map(r => r.trimStart());
			const [repoPath, dotGitPath, commonDotGitPath, superprojectPath] = lines;

			if (!repoPath) return emptyArray as [];

			const normalizedRepoPath = normalizePath(repoPath.replace(/[\r|\n]+$/, ''));

			let gitDir = dotGitPath;
			if (gitDir && !isAbsolute(gitDir)) {
				gitDir = joinPaths(cwd, gitDir);
			}
			gitDir = normalizePath(gitDir);

			let commonGitDir: string | undefined;
			if (commonDotGitPath) {
				commonGitDir = commonDotGitPath;
				if (!isAbsolute(commonGitDir)) {
					commonGitDir = joinPaths(cwd, commonGitDir);
				}
				commonGitDir = normalizePath(commonGitDir);
				if (commonGitDir === gitDir) {
					commonGitDir = undefined;
				}
			}

			return {
				repoPath: normalizedRepoPath,
				gitDir: gitDir,
				commonGitDir: commonGitDir,
				superprojectPath: superprojectPath?.trim() || undefined,
			};
		} catch (ex: any) {
			if (ex instanceof WorkspaceUntrustedError) return emptyArray as [];
			// A `cwd` that's missing or not a folder fails the spawn itself, before git can say anything about it
			if (!isGitAnswer(ex) && (isCancellationError(ex) || (await isFolder(cwd)))) throw ex;

			const unsafeMatch =
				/(?:^fatal:\s*detected dubious ownership in repository at '([^']+)'|unsafe repository \('([^']+)' is owned by someone else\))[\s\S]*(git config --global --add safe\.directory [^\n\u2022]+)/m.exec(
					ex.stderr,
				);
			if (unsafeMatch != null) {
				Logger.warn(
					`Skipping; unsafe repository detected in '${unsafeMatch[1] || unsafeMatch[2]}'; run '${
						unsafeMatch[3]
					}' to allow it`,
				);
				return [false];
			}

			const inDotGit = /this operation must be run in a work tree/.test(ex.stderr);
			if (inDotGit && this.isTrusted(cwd)) {
				result = await this.git.run({ cwd: cwd, errors: 'ignore' }, 'rev-parse', '--is-bare-repository');
				throwIfUnanswered(result);

				if (result.stdout.trim() === 'true') {
					const result = await this.git.rev_parse__git_dir(cwd).catch((ex: unknown) => {
						if (isGitAnswer(ex)) return undefined;

						throw ex;
					});
					const repoPath = result?.commonPath ?? result?.path;
					if (repoPath?.length) {
						const workTree = await this.git.rev_parse__work_tree_of_git_dir(repoPath);
						return workTree ? this.readRepositoryInfo(workTree) : [true, repoPath];
					}
				}
			}

			if (inDotGit) {
				let exists = false;
				do {
					const parent = dirname(cwd);
					if (parent === cwd || parent.length === 0) return emptyArray as [];

					cwd = parent;
					exists = await fsExists(cwd);
				} while (!exists);

				return this.readRepositoryInfo(cwd);
			}
			return emptyArray as [];
		}
	}

	/**
	 * Ensures the `.git/gk/` folder exists, but only if the parent `.git` directory already exists.
	 * This prevents creating stray `.git` directories if the computed path is wrong.
	 * Returns `true` if the folder was ensured, `false` if the parent `.git` does not exist.
	 */
	private async ensureGkConfigFolder(
		gkConfigFolder: string,
		scope: ReturnType<typeof getScopedLogger>,
	): Promise<boolean> {
		// Verify the .git directory already exists — never create it from scratch
		const dotGitDir = joinPaths(gkConfigFolder, '..');
		try {
			await fs.stat(dotGitDir);
		} catch {
			scope?.warn(`Skipping GK config write — expected git directory '${dotGitDir}' does not exist`);
			return false;
		}

		try {
			await fs.mkdir(gkConfigFolder, { recursive: true });
		} catch (ex) {
			scope?.error(ex, `Failed to create '${gkConfigFolder}' directory`);
			return false;
		}

		return true;
	}

	private _migratedRepos = new Set<string>();

	/**
	 * One-time migration of GK config entries from regular git config to `.git/gk/config`.
	 * If `.git/gk/config` already exists, assumes migration is complete (or data is already there).
	 * Preserves existing `.git/gk/config` values as source of truth (won't overwrite).
	 * Removes migrated keys from regular git config to stop cluttering it.
	 */
	@gate()
	@debug()
	private async migrateGkConfigFromGitConfig(repoPath: string): Promise<void> {
		if (this._migratedRepos.has(repoPath)) return;

		const scope = getScopedLogger();

		const gkConfigPath = await this.getGkConfigPath(repoPath);
		if (!gkConfigPath) return;

		const gkConfigFolder = joinPaths(gkConfigPath, '..');

		// If .git/gk/config already exists, consider migration done — it was either
		// already migrated or values were written there directly via setGkConfig
		try {
			await fs.stat(gkConfigPath);
			this._migratedRepos.add(repoPath);
			return;
		} catch {
			// file doesn't exist, proceed with migration
		}

		// Read legacy gk-* keys from regular git config
		let migrateConfig: Map<string, string>;
		try {
			migrateConfig = await this.getConfigRegexCore(repoPath, '^branch\\..*\\.gk-', { runGitLocally: true });
		} catch (ex) {
			scope?.error(ex, 'Failed to read legacy GK config entries');
			this._migratedRepos.add(repoPath);
			return;
		}

		// Create the file only once the legacy keys have been read: an existing file marks the repo migrated for good,
		// so a failed read must leave none and let the next session try again
		if (!(await this.ensureGkConfigFolder(gkConfigFolder, scope))) return;

		try {
			await fs.writeFile(gkConfigPath, new Uint8Array());
		} catch (ex) {
			scope?.error(ex, `Failed to create '${gkConfigPath}' file`);
		}

		if (!migrateConfig.size) {
			this._migratedRepos.add(repoPath);
			return;
		}

		scope?.info(`Migrating ${String(migrateConfig.size)} GK config entries from git config to .git/gk/config`);

		// Copy legacy entries to .git/gk/config
		for (const [key, value] of [...migrateConfig]) {
			try {
				await this._gkConfigWrites.run(gkConfigPath, undefined, () =>
					this.setConfigCore(repoPath, key, value, { file: gkConfigPath }),
				);
			} catch (ex) {
				scope?.error(ex, `Failed to migrate key '${key}' to GK config`);
				// If we failed to migrate, delete it from the list so we won't try to remove it from git config later
				migrateConfig.delete(key);
			}
		}

		// Remove legacy keys from regular git config (use --unset-all defensively)
		for (const [key] of migrateConfig) {
			try {
				await this.git.run(
					{ cwd: repoPath, errors: 'ignore', runLocally: true },
					'config',
					'--local',
					'--unset-all',
					key,
				);
			} catch (ex) {
				scope?.error(ex, `Failed to remove migrated key '${key}' from git config`);
			}
		}

		// Clear caches since we modified both config files
		this.cache.clearCaches(repoPath, 'config', 'gkConfig');

		this._migratedRepos.add(repoPath);
	}
}

/**
 * The OS account's name; `undefined` when the OS has none for the process's uid (a container run under a bare uid),
 * where `userInfo` throws: that is no user data, not a read that failed
 */
function getOsUsername(): string | undefined {
	try {
		return userInfo().username || undefined;
	} catch {
		return undefined;
	}
}

/** The git dir {@link ConfigGitSubProvider.getGitDir} answers from the git dirs read without git */
function toGitDir(fsGitDirs: { readonly gitDir: string; readonly commonGitDir: string }): GitDir {
	const path = normalizePath(fsGitDirs.gitDir);
	const commonPath = normalizePath(fsGitDirs.commonGitDir);
	return {
		uri: fileUri(path),
		commonUri: commonPath !== path ? fileUri(commonPath) : undefined,
		parentUri: undefined,
	};
}

function getPathAndAncestors(path: string): string[] {
	const paths: string[] = [];
	while (true) {
		paths.push(normalizePath(path));
		const parent = dirname(path);
		if (parent === path) return paths;

		path = parent;
	}
}
