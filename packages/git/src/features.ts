// GitFeature's must start with `git:` to be recognized in all usages
export type GitFeatures =
	| 'git:checkout:pathspec-from-file'
	| 'git:commit-graph'
	| 'git:commit-graph:changed-paths'
	| 'git:diff:autoRefreshIndex:off'
	| 'git:fetch:all-config'
	| 'git:fetch:follow-remote-head'
	| 'git:fetch:no-write-fetch-head'
	| 'git:for-each-ref:ahead-behind'
	| 'git:for-each-ref:worktreePath'
	| 'git:fsmonitor'
	| 'git:fsmonitor:linux'
	| 'git:ignoreRevsFile'
	| 'git:index:skipHash'
	| 'git:log:diff-merges'
	| 'git:ls-files:directory'
	| 'git:ls-files:sparse'
	| 'git:maintenance'
	| 'git:maintenance:pack-refs'
	| 'git:maintenance:start'
	| 'git:maintenance:start:systemd'
	| 'git:manyFiles'
	| 'git:merge-tree:trees'
	| 'git:merge-tree:write-tree'
	| 'git:patch-id:binary-oids'
	| 'git:patch-id:verbatim'
	| 'git:push:force-if-includes'
	| 'git:rebase:autosquash'
	| 'git:rev-list:exclude-first-parent-only'
	| 'git:rev-parse:end-of-options'
	| 'git:rev-parse:reflog-oldest-old-value'
	| 'git:signing:ssh'
	| 'git:signing:x509'
	| 'git:sparse-index'
	| 'git:stash:push:pathspecs'
	| 'git:stash:push:staged'
	| 'git:stash:push:stdin'
	| 'git:status:find-renames'
	| 'git:status:ignored-matching'
	| 'git:status:porcelain-v2'
	| 'git:untrackedCache'
	| 'git:worktree:list:lock-reason'
	| 'git:worktrees';

type ExtractPrefix<T> = T extends `${infer Prefix}:${infer Rest}`
	? Rest extends `${infer SubPrefix}:${string}`
		? T | `${Prefix}:${SubPrefix}` | Prefix
		: T | Prefix
	: never;

export type GitFeatureOrPrefix = ExtractPrefix<GitFeatures>;
export type FilteredGitFeatures<T extends GitFeatureOrPrefix> = T extends GitFeatures
	? T
	: Extract<GitFeatures, T | `${T}:${string}`>;

export const gitMinimumVersion = '2.7.2';
export const gitFeaturesByVersion = new Map<GitFeatures, string>([
	['git:checkout:pathspec-from-file', '2.26'],
	// 2.24 is when git READS the commit-graph file by default (core.commitGraph on); writing it for
	// older gits would be dead weight.
	['git:commit-graph', '2.24'],
	// Changed-path Bloom filters (`--changed-paths`), the v2 filter format — pre-2.31 shipped Bloom filters
	// with real correctness bugs (bad results for merge commits), so 2.31 is the safe floor to write them.
	['git:commit-graph:changed-paths', '2.31'],
	// From 2.46 `diff --quiet` compares contents, so with auto-refresh off a file whose timestamps moved but whose
	// content did not still reads as unchanged; before it, such a file reads as changed.
	['git:diff:autoRefreshIndex:off', '2.46'],
	// A bare `fetch` reads every remote when `fetch.all` is set
	['git:fetch:all-config', '2.44'],
	// A fetch using a remote's configured refspecs creates its missing `refs/remotes/<remote>/HEAD`
	// (`remote.<name>.followRemoteHEAD`, default `create`)
	['git:fetch:follow-remote-head', '2.48'],
	['git:fetch:no-write-fetch-head', '2.29'],
	// `%(ahead-behind:<commit>)` in for-each-ref formats
	['git:for-each-ref:ahead-behind', '2.41'],
	['git:for-each-ref:worktreePath', '2.23'],
	// `core.fsmonitor=true` selects the built-in FSMonitor daemon (accepting a bool rather than only a
	// hook path). This 2.37 floor is the Windows + macOS one.
	['git:fsmonitor', '2.37'],
	// Linux got its own FSMonitor backend (inotify) only in 2.55, hence a separate floor. Note the backend
	// places a watch on EVERY directory, so a large repo can exhaust `fs.inotify.max_user_watches` and the
	// daemon fails at runtime even on a new enough git — the apply path must still probe, not just gate.
	['git:fsmonitor:linux', '2.55'],
	['git:ignoreRevsFile', '2.23'],
	// `index.skipHash` (skip the trailing index checksum for faster writes); part of `feature.manyFiles`.
	['git:index:skipHash', '2.40'],
	// `log --diff-merges=first-parent`: diffs a merge against its first parent only (`-m` diffs against every parent)
	['git:log:diff-merges', '2.31'],
	// `ls-files --others --directory --no-empty-directory` answers from the directory walk as reworked in 2.27;
	// the flags themselves are older
	['git:ls-files:directory', '2.27'],
	// SEE: git 2.35.0 release notes, `ls-files --sparse` lists a sparse index's directories without expanding it
	['git:ls-files:sparse', '2.35'],
	// `git maintenance run --task=…`. The `maintenance` builtin + `commit-graph`/`gc` tasks are 2.29, but
	// the loose-objects + incremental-repack tasks the auto tier uses landed in 2.30 (and `core.multiPackIndex`
	// is default-on from 2.30, so no separate midx config write is needed) — 2.30 is the safe floor.
	['git:maintenance', '2.30'],
	// The pack-refs maintenance task landed one release after the maintenance builtin.
	['git:maintenance:pack-refs', '2.31'],
	// `git maintenance start` — the subcommands exist from 2.30 (cron only); launchctl (macOS) + schtasks
	// (Windows) scheduling arrived in 2.31, so 2.31 is the cross-platform-safe floor.
	['git:maintenance:start', '2.31'],
	// `git maintenance start` systemd-timer scheduling. On Linux, 2.31–2.33 is cron-only and modern distros
	// often ship without cron (scheduling then silently fails); the systemd fallback arrived in 2.34.
	['git:maintenance:start:systemd', '2.34'],
	// `feature.manyFiles` umbrella (index v4 + untracked cache + skipHash where available).
	['git:manyFiles', '2.24'],
	// `merge-tree --write-tree --merge-base=<base> <tree> <commit>`: `--merge-base` arrived in 2.40, but plain trees as merge
	// inputs only in 2.45 — older git rejects a tree with "expected commit type"
	['git:merge-tree:trees', '2.45'],
	// `merge-tree --write-tree` mode with `-z`/`--name-only`/`--no-messages`; the older trivial mode can't check conflicts
	['git:merge-tree:write-tree', '2.38'],
	// `patch-id` hashes a binary change through its blob ids; older ones hash the diff's text, so need `--binary` data
	['git:patch-id:binary-oids', '2.39'],
	// `patch-id --verbatim`: hashes whitespace and file-mode header lines instead of normalizing them away
	['git:patch-id:verbatim', '2.39'],
	['git:push:force-if-includes', '2.30.0'],
	// `--autosquash` WITHOUT `-i` (folding `fixup!`/`squash!` commits into a plain/automatic rebase).
	// Interactive rebases support autosquash on every git version GitLens supports, so this floor only
	// gates the non-interactive path.
	['git:rebase:autosquash', '2.44'],
	['git:rev-list:exclude-first-parent-only', '2.38'],
	['git:rev-parse:end-of-options', '2.30'],
	// `<ref>@{<n>}` for a reflog of exactly n entries names the value before the oldest one, refusing only a null one
	// (the entry that created the ref); older ones refuse it either way
	['git:rev-parse:reflog-oldest-old-value', '2.31'],
	['git:signing:ssh', '2.34.0'],
	['git:signing:x509', '2.19.0'],
	// Sparse-index support debuted earlier, but 2.33 shipped a corruption fix and 2.34 broadened command
	// support. Use 2.34 as the conservative floor before offering a repository mutation.
	['git:sparse-index', '2.34'],
	['git:stash:push:pathspecs', '2.13.2'],
	['git:stash:push:staged', '2.35.0'],
	['git:stash:push:stdin', '2.30.0'],
	['git:status:find-renames', '2.18'],
	// `status --ignored=matching`: an ignored folder is one entry, without a walk of what is inside it
	['git:status:ignored-matching', '2.16'],
	['git:status:porcelain-v2', '2.11'],
	// `core.untrackedCache=true` (repo-local cache of untracked-file scans — the auto-tier config lever).
	['git:untrackedCache', '2.8'],
	// `worktree list --porcelain` prints a lock's reason (`locked <reason>`); older ones print a bare `locked`
	['git:worktree:list:lock-reason', '2.31'],
	['git:worktrees', '2.17.0'],
]);
