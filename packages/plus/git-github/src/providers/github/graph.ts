import { GitSearchError } from '@gitlens/git/errors.js';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type {
	GitGraph,
	GitGraphRow,
	GitGraphRowHead,
	GitGraphRowRemoteHead,
	GitGraphRowStats,
	GitGraphRowTag,
	GraphRowProcessor,
} from '@gitlens/git/models/graph.js';
import type {
	GitGraphSearch,
	GitGraphSearchCursor,
	GitGraphSearchProgress,
	GitGraphSearchResultData,
	GitGraphSearchResults,
} from '@gitlens/git/models/graphSearch.js';
import type {
	GitGraphSession,
	GitGraphSessionChangedChannels,
	GitGraphSessionMoreResult,
	GitGraphSessionRefreshOptions,
	GitGraphSessionRefreshResult,
} from '@gitlens/git/models/graphSession.js';
import { GraphSessionWriteQueue } from '@gitlens/git/models/graphSession.js';
import type { GitLog } from '@gitlens/git/models/log.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { SearchQuery } from '@gitlens/git/models/search.js';
import type { GitUser } from '@gitlens/git/models/user.js';
import type { GitGraphSubProvider } from '@gitlens/git/providers/graph.js';
import { getChangedFilesCount } from '@gitlens/git/utils/commit.utils.js';
import { getCommitAgents } from '@gitlens/git/utils/commitAgent.utils.js';
import { appendRowsAtCursor, mergeAvatarsForward } from '@gitlens/git/utils/graph.utils.js';
import { isUncommitted } from '@gitlens/git/utils/revision.utils.js';
import { getSearchQueryComparisonKey, parseSearchQueryGitHubCommand } from '@gitlens/git/utils/search.utils.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { getBranchNameWithoutRemote } from '@gitlens/utils/gitRefs.js';
import { first, map } from '@gitlens/utils/iterable.js';
import { getSettledValue } from '@gitlens/utils/promise.js';
import { toTokenInfo } from '../../api/tokenUtils.js';
import type { GitHubGitProviderInternal } from '../githubProvider.js';

const quoteRegex = /"/g;

export class GraphGitSubProvider implements GitGraphSubProvider {
	constructor(private readonly provider: GitHubGitProviderInternal) {}

	async openGraphSession(
		repoPath: string,
		options?: {
			rowProcessor?: GraphRowProcessor;
			rev?: string;
			limit?: number;
			include?: { stats?: boolean };
		},
		cancellation?: AbortSignal,
	): Promise<GitGraphSession> {
		// GitHub-backed graphs have no incremental machinery (and `getGraph` takes no row processor); the
		// session is a thin window accumulator over full fetches. `rowProcessor` is accepted for interface
		// parity and ignored — always a full walk.
		const session = new GraphSession(this, repoPath);
		await session.initialize(options, cancellation);
		return session;
	}

	@debug()
	async getGraph(
		repoPath: string,
		rev: string | undefined,
		options?: { include?: { stats?: boolean }; limit?: number },
		_cancellation?: AbortSignal,
	): Promise<GitGraph> {
		const defaultLimit = options?.limit ?? 5000;
		const ordering: 'date' | 'author-date' | 'topo' = 'date';

		const [logResult, headBranchResult, branchesResult, remotesResult, tagsResult, currentUserResult] =
			await Promise.allSettled([
				this.provider.commits.getLog(repoPath, !rev || isUncommitted(rev) ? 'HEAD' : rev, {
					all: true,
					ordering: ordering,
					limit: defaultLimit,
				}),
				this.provider.branches.getBranch(repoPath),
				this.provider.branches.getBranches(repoPath, { filter: b => b.remote }),
				this.provider.remotes.getRemotes(repoPath),
				this.provider.tags.getTags(repoPath),
				this.provider.config.getCurrentUser(repoPath),
			]);

		const avatars = new Map<string, string>();
		const headBranch = getSettledValue(headBranchResult)!;

		const branchMap = new Map<string, GitBranch>();
		const branchTips = new Map<string, string[]>();
		if (headBranch != null) {
			branchMap.set(headBranch.name, headBranch);
			if (headBranch.sha != null) {
				branchTips.set(headBranch.sha, [headBranch.name]);
			}
		}

		const branches = getSettledValue(branchesResult)?.values;
		if (branches != null) {
			for (const branch of branches) {
				branchMap.set(branch.name, branch);
				if (branch.sha == null) continue;

				const bts = branchTips.get(branch.sha);
				if (bts == null) {
					branchTips.set(branch.sha, [branch.name]);
				} else {
					bts.push(branch.name);
				}
			}
		}

		const ids = new Set<string>();
		const remote = getSettledValue(remotesResult)?.[0];
		const remoteMap = remote != null ? new Map([[remote.name, remote]]) : new Map<string, GitRemote>();
		const rowStats = new Map<string, GitGraphRowStats>();
		const tagTips = new Map<string, string[]>();
		const tags = getSettledValue(tagsResult)?.values;
		if (tags != null) {
			for (const tag of tags) {
				if (tag.sha == null) continue;

				const tts = tagTips.get(tag.sha);
				if (tts == null) {
					tagTips.set(tag.sha, [tag.name]);
				} else {
					tts.push(tag.name);
				}
			}
		}

		return this.getGraphCore(
			repoPath,
			getSettledValue(logResult),
			headBranch,
			branchMap,
			branchTips,
			remote,
			remoteMap,
			rowStats,
			tagTips,
			getSettledValue(currentUserResult),
			avatars,
			ids,
			undefined,
			undefined,
			undefined,
			options,
		);
	}

	private getGraphCore(
		repoPath: string,
		log: GitLog | undefined,
		headBranch: GitBranch,
		branchMap: Map<string, GitBranch>,
		branchTips: Map<string, string[]>,
		remote: GitRemote | undefined,
		remoteMap: Map<string, GitRemote>,
		rowStats: Map<string, GitGraphRowStats>,
		tagTips: Map<string, string[]>,
		currentUser: GitUser | undefined,
		avatars: Map<string, string>,
		ids: Set<string>,
		stashes: undefined,
		worktrees: undefined,
		worktreesByBranch: undefined,
		options?: {
			branch?: string;
			include?: { stats?: boolean };
			limit?: number;
			ref?: string;
		},
	): GitGraph {
		const includes = { ...options?.include, stats: true }; // stats are always available, so force it
		const downstreamMap = new Map<string, string[]>();

		if (log == null) {
			return {
				repoPath: repoPath,
				avatars: avatars,
				ids: ids,
				includes: includes,
				branches: branchMap,
				remotes: remoteMap,
				downstreams: downstreamMap,
				stashes: stashes,
				worktrees: worktrees,
				worktreesByBranch: worktreesByBranch,
				rows: [],
			};
		}

		const commits = (log.pagedCommits?.() ?? log.commits)?.values();
		if (commits == null) {
			return {
				repoPath: repoPath,
				avatars: avatars,
				ids: ids,
				includes: includes,
				branches: branchMap,
				remotes: remoteMap,
				downstreams: downstreamMap,
				stashes: stashes,
				worktrees: worktrees,
				worktreesByBranch: worktreesByBranch,
				rows: [],
			};
		}

		const rows: GitGraphRow[] = [];

		let head: boolean;
		let refHeads: GitGraphRowHead[];
		let refRemoteHeads: GitGraphRowRemoteHead[];
		let refTags: GitGraphRowTag[];

		const headRefUpstreamName = headBranch?.upstream?.name;

		for (const commit of commits) {
			ids.add(commit.sha);

			head = commit.sha === headBranch?.sha;
			if (head) {
				refHeads = [
					{
						name: headBranch.name,
						isCurrentHead: true,
					},
				];

				if (headBranch.upstream != null && remote != null) {
					refRemoteHeads = [
						{
							name: headBranch.name,
							owner: remote.name,
							url: remote.url,
						},
					];

					if (headRefUpstreamName != null) {
						let downstreams = downstreamMap.get(headRefUpstreamName);
						if (downstreams == null) {
							downstreams = [];
							downstreamMap.set(headRefUpstreamName, downstreams);
						}
						downstreams.push(headBranch.name);
					}
				} else {
					refRemoteHeads = [];
				}
			} else {
				refHeads = [];
				refRemoteHeads = [];

				const bts = branchTips.get(commit.sha);
				if (bts != null && remote != null) {
					for (const b of bts) {
						refRemoteHeads.push({
							name: getBranchNameWithoutRemote(b),
							owner: remote.name,
							url: remote.url,
						});
					}
				}
			}

			refTags = [];
			const tts = tagTips.get(commit.sha);
			if (tts != null) {
				for (const t of tts) {
					refTags.push({
						name: t,
						// Not currently used, so don't bother looking it up
						annotated: true,
					});
				}
			}

			if (commit.author.email && commit.author.avatarUrl && !avatars.has(commit.author.email)) {
				avatars.set(commit.author.email, commit.author.avatarUrl);
			}

			const row: GitGraphRow = {
				sha: commit.sha,
				parents: commit.parents,
				author: commit.author.name,
				email: commit.author.email ?? '',
				date: commit.committer.date.getTime(),
				commitDate: commit.committer.date.getTime(),
				message: commit.message?.length ? commit.message : commit.summary,
				kind: commit.parents.length > 1 ? 'merge' : 'commit',
				// Omitted rather than empty: an empty array still counts as "present" to the splice
				// fingerprint, which defeats its bare-row skip and makes every ref-less row look changeable.
				heads: refHeads.length ? refHeads : undefined,
				remotes: refRemoteHeads.length ? refRemoteHeads : undefined,
				tags: refTags.length ? refTags : undefined,
			};
			const agents = getCommitAgents(commit.author, commit.committer, commit.message);
			if (agents.length) {
				row.agents = agents;
			}
			rows.push(row);

			if (commit.stats != null) {
				rowStats.set(commit.sha, {
					files: getChangedFilesCount(commit.stats.files),
					additions: commit.stats.additions,
					deletions: commit.stats.deletions,
				});
			}
		}

		const opts = { ...options };

		if (opts?.ref === 'HEAD') {
			opts.ref = first(log.commits.values())?.sha;
		} else if (opts?.ref != null) {
			opts.ref = undefined;
		}

		return {
			repoPath: repoPath,
			avatars: avatars,
			ids: ids,
			includes: includes,
			branches: branchMap,
			remotes: remoteMap,
			downstreams: downstreamMap,
			stashes: stashes,
			worktrees: worktrees,
			worktreesByBranch: worktreesByBranch,
			rows: rows,
			id: opts?.ref ?? first(log.commits.values())?.sha,

			rowsStats: rowStats.size > 0 ? rowStats : undefined,

			paging: {
				limit: log.limit,
				startingCursor: log.startingCursor,
				hasMore: log.hasMore,
			},
			more: async (limit: number, _id?: string, _cancellation?: AbortSignal): Promise<GitGraph | undefined> => {
				const moreLog = await log.more?.(limit);
				return this.getGraphCore(
					repoPath,
					moreLog,
					headBranch,
					branchMap,
					branchTips,
					remote,
					remoteMap,
					rowStats,
					tagTips,
					currentUser,
					avatars,
					ids,
					stashes,
					worktrees,
					worktreesByBranch,
					opts,
				);
			},
		};
	}

	@debug({
		args: (repoPath, s, o) => ({
			repoPath: repoPath,
			search: `[${s.matchAll ? 'A' : ''}${s.matchCase ? 'C' : ''}${s.matchRegex ? 'R' : ''}${
				s.matchWholeWord ? 'W' : ''
			}]: ${s.query.length > 500 ? `${s.query.substring(0, 500)}...` : s.query}`,
			options: `limit=${o?.limit}, ordering=${o?.ordering}`,
		}),
	})
	async *searchGraph(
		repoPath: string,
		search: SearchQuery,
		options?: { limit?: number; ordering?: 'date' | 'author-date' | 'topo' },
		cancellation?: AbortSignal,
	): AsyncGenerator<GitGraphSearchProgress, GitGraphSearch, void> {
		return yield* this.searchGraphCore(repoPath, search, undefined, undefined, options, cancellation);
	}

	@debug({
		args: (repoPath, c, r, o) => ({
			repoPath: repoPath,
			cursor: `[${c.search.matchAll ? 'A' : ''}${c.search.matchCase ? 'C' : ''}${c.search.matchRegex ? 'R' : ''}${
				c.search.matchWholeWord ? 'W' : ''
			}]: ${c.search.query.length > 500 ? `${c.search.query.substring(0, 500)}...` : c.search.query} (continue)`,
			existingResults: `results=${r.size}`,
			options: `limit=${o?.limit}`,
		}),
	})
	async *continueSearchGraph(
		repoPath: string,
		cursor: GitGraphSearchCursor,
		existingResults: GitGraphSearchResults,
		options?: { limit?: number },
		cancellation?: AbortSignal,
	): AsyncGenerator<GitGraphSearchProgress, GitGraphSearch, void> {
		return yield* this.searchGraphCore(repoPath, cursor.search, cursor, existingResults, options, cancellation);
	}

	private async *searchGraphCore(
		repoPath: string,
		search: SearchQuery,
		cursor: GitGraphSearchCursor | undefined,
		existingResults: GitGraphSearchResults | undefined,
		options?: { limit?: number; ordering?: 'date' | 'author-date' | 'topo' },
		cancellation?: AbortSignal,
	): AsyncGenerator<GitGraphSearchProgress, GitGraphSearch, void> {
		search = { matchAll: false, matchCase: false, matchRegex: true, matchWholeWord: false, ...search };

		const comparisonKey = getSearchQueryComparisonKey(search);

		try {
			const currentUser = search.query.includes('@me')
				? await this.provider.config.getCurrentUser(repoPath)
				: undefined;

			const results: GitGraphSearchResults = existingResults ?? new Map<string, GitGraphSearchResultData>();
			const { args: queryArgs, filters, operations } = parseSearchQueryGitHubCommand(search, currentUser);

			const values = operations.get('commit:');
			if (values != null) {
				const commitsResults = await Promise.allSettled(
					map(values, v => this.provider.commits.getCommit(repoPath, v.replace(quoteRegex, ''))),
				);

				let i = 0;
				for (const commitResult of commitsResults) {
					const commit = getSettledValue(commitResult);
					if (commit == null) continue;

					results.set(commit.sha, {
						i: i++,
						date: Number(options?.ordering === 'author-date' ? commit.author.date : commit.committer.date),
						files: commit.fileset?.files,
					});
				}

				return {
					repoPath: repoPath,
					query: search,
					queryFilters: filters,
					comparisonKey: comparisonKey,
					results: results,
					hasMore: false,
				};
			}

			if (!queryArgs.length) {
				return {
					repoPath: repoPath,
					query: search,
					queryFilters: filters,
					comparisonKey: comparisonKey,
					results: results,
					hasMore: false,
				};
			}

			const { metadata, github, session } = await this.provider.ensureRepositoryContext(repoPath);

			const query = `repo:${metadata.repo.owner}/${metadata.repo.name}+${queryArgs.join('+').trim()}`;

			const limit = this.provider.getPagingLimit(options?.limit);
			// Use state from cursor, if provided
			let apiCursor = cursor?.state != null && typeof cursor.state === 'string' ? cursor.state : undefined;
			let hasMore = true;

			while (hasMore && !cancellation?.aborted) {
				const result = await github.searchCommitShas(
					toTokenInfo(this.provider.authenticationProviderId, session),
					query,
					{
						cursor: apiCursor,
						limit: limit,
						sort:
							options?.ordering === 'date'
								? 'committer-date'
								: options?.ordering === 'author-date'
									? 'author-date'
									: undefined,
					},
				);

				if (result == null || cancellation?.aborted) {
					break;
				}

				// Collect incremental results for this page
				const incrementalResults = new Map<string, GitGraphSearchResultData>();
				for (const commit of result.values) {
					const data: GitGraphSearchResultData = {
						i: results.size,
						date: options?.ordering === 'author-date' ? commit.authorDate : commit.committerDate,
						files: undefined,
					};
					results.set(commit.sha, data);
					incrementalResults.set(commit.sha, data);
				}

				hasMore = result.pageInfo?.hasNextPage ?? false;
				apiCursor = result.pageInfo?.endCursor ?? undefined;

				// Yield progress with incremental results from this page
				if (incrementalResults.size) {
					yield {
						repoPath: repoPath,
						query: search,
						queryFilters: filters,
						comparisonKey: comparisonKey,
						results: incrementalResults,
						runningTotal: results.size,
						hasMore: hasMore,
					};
				}
			}

			return {
				repoPath: repoPath,
				query: search,
				queryFilters: filters,
				comparisonKey: comparisonKey,
				results: results,
				hasMore: hasMore,
				paging: hasMore
					? {
							limit: limit,
							cursor: apiCursor ? { search: search, state: apiCursor } : undefined,
						}
					: undefined,
			};
		} catch (ex) {
			if (ex instanceof GitSearchError) throw ex;

			throw new GitSearchError(ex);
		}
	}
}

/**
 * GitHub-backed {@link GitGraphSession}: a thin window accumulator over {@link GraphGitSubProvider.getGraph}.
 * There's no incremental head-walk yet, so every {@link refresh} is a full fetch (`path: 'full'`); the
 * window accumulates across {@link more} via the shared cursor-anchored helper, and prior avatar URLs are
 * carried forward write-once — matching the CLI session's observable window/avatar behavior.
 */
class GraphSession implements GitGraphSession {
	// Assigned by `initialize` before the session is handed out; never read before then.
	private _current!: GitGraph;
	private _window: readonly GitGraphRow[] = [];

	/**
	 * The SAME serialization + generation machinery the CLI session uses — see
	 * {@link GraphSessionWriteQueue}, which owns the contract so the two implementations cannot drift.
	 * This session has no incremental walk, but the contract is about window ownership, not walk strategy:
	 * a page here is just as capable of landing on a window a refresh already replaced.
	 */
	private readonly writes = new GraphSessionWriteQueue();

	constructor(
		private readonly provider: GraphGitSubProvider,
		readonly repoPath: string,
	) {}

	get window(): readonly GitGraphRow[] {
		return this._window;
	}

	get current(): GitGraph {
		return this._current;
	}

	/** See {@link GitGraphSession.tainted}. Never raised here: this session replaces the window wholesale
	 *  from a fetched graph and has no in-place row mutation that could fail part-way through. */
	get tainted(): boolean {
		return this.writes.tainted;
	}

	async initialize(
		options?: { rev?: string; limit?: number; include?: { stats?: boolean } },
		cancellation?: AbortSignal,
	): Promise<void> {
		const graph = await this.provider.getGraph(
			this.repoPath,
			options?.rev,
			{ include: options?.include, limit: options?.limit },
			cancellation,
		);
		this.apply(graph);
	}

	refresh(
		options?: GitGraphSessionRefreshOptions,
		cancellation?: AbortSignal,
	): Promise<GitGraphSessionRefreshResult> {
		return this.writes.run(() => this.refreshCore(options, cancellation));
	}

	private async refreshCore(
		options?: GitGraphSessionRefreshOptions,
		cancellation?: AbortSignal,
	): Promise<GitGraphSessionRefreshResult> {
		const prior = this._current;
		const graph = await this.provider.getGraph(
			this.repoPath,
			options?.rev,
			{ include: options?.include, limit: options?.limit },
			cancellation,
		);

		mergeAvatarsForward(prior.avatars, graph.avatars);
		this.apply(graph);
		// The GitHub provider always does a full walk (no incremental fast path), so every channel changed.
		const changed: GitGraphSessionChangedChannels = {
			rows: true,
			reachability: true,
			rowsStats: true,
			avatars: true,
			downstreams: true,
		};
		return { path: 'full', changed: changed };
	}

	// Permanent, not a stub: virtual (GitHub-backed) repos have no worktrees, so there's nothing to
	// re-perspective onto — a plain refresh is the honest equivalent of a rebind here.
	rebind(_repoPath: string, cancellation?: AbortSignal): Promise<GitGraphSessionRefreshResult> {
		// Routes through the PUBLIC `refresh`, so it takes a queue slot of its own rather than nesting one
		// inside another (`run` inside `run` would wait on a tail that includes itself).
		return this.refresh(undefined, cancellation);
	}

	more(limit?: number, targetId?: string, cancellation?: AbortSignal): Promise<GitGraphSessionMoreResult> {
		// Same contract as the CLI session, from the same helper: the generation is captured at request
		// time and the page is refused if a refresh replaces the window before it runs.
		return this.writes.runPage(() => this.moreCore(limit, targetId, cancellation));
	}

	private async moreCore(
		limit?: number,
		targetId?: string,
		cancellation?: AbortSignal,
	): Promise<GitGraphSessionMoreResult> {
		if (cancellation?.aborted === true) return 'none';

		const prior = this._current;
		const updated = await prior.more?.(limit ?? 0, targetId, cancellation);
		if (updated == null) return 'none';
		// A more() past the end returns a degenerate empty graph (no rows, no paging) — nothing to add, so don't
		// let it REPLACE the accumulated window with empty.
		if (updated.rows.length === 0 && updated.paging == null) return 'none';

		mergeAvatarsForward(prior.avatars, updated.avatars);
		this.apply(updated);
		return 'added';
	}

	dispose(): void {
		// No-op — the window lives entirely in memory.
	}

	/** Cursor-less graph IS the full window; a paged graph appends at its cursor. */
	private apply(graph: GitGraph): void {
		this._current = graph;
		const startingCursor = graph.paging?.startingCursor;
		if (startingCursor == null) {
			this._window = graph.rows;
			// REPLACED the window, so every cursor a queued page holds is now stale — see
			// `GraphSessionWriteQueue.invalidate`. Only this branch invalidates: the append below leaves
			// earlier cursors meaningful.
			this.writes.invalidate();
		} else {
			this._window = appendRowsAtCursor(this._window, startingCursor, graph.rows);
		}
	}
}
