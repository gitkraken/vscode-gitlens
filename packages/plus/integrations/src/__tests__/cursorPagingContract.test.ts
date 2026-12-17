import * as assert from 'node:assert/strict';
import { GitPullRequestMergeableState, GitPullRequestState } from '@gitkraken/provider-apis';
import { suite, test } from 'mocha';
import type { IssueShape } from '@gitlens/git/models/issue.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import { createIntegrationService as createIntegrationManager } from '../integrationService.js';
import type { GitHostIntegration } from '../models/gitHostIntegration.js';
import type { ProviderIssueSearchPage } from '../models/issueReads.js';
import type { IntegrationResult } from '../models/publicIntegration.js';
import { PagingMode } from '../providers/metadata.js';
import type {
	ProviderIssue,
	ProviderPullRequest,
	ProviderReposInput,
	ProviderRepository,
} from '../providers/models.js';
import { createFakeRuntime } from './fakeRuntime.js';

/**
 * Pins the two halves of the {@link IntegrationManager} paging contract that Kepler's paging depends on:
 *
 * 1. Supplying `cursor` costs exactly ONE upstream request per scope — the facade must never walk the pages
 *    before a threaded continuation. Asserted on the upstream call COUNT, not on behavior, because a
 *    regression here shows up as latency (O(page) requests per page) rather than as a wrong result.
 * 2. Supplying only `page` (> 1) still drains internally. That drain is the supported fallback for a
 *    page-number-only caller (the first read after a refresh, where no cursor was persisted), so these tests
 *    exist to keep it from being deleted as dead code once a consumer threads cursors.
 *
 * Both are also checked against `page.currentPage`, which is positional on every read (see
 * `ProviderPageInfo.currentPage`): a cursor-paged read reports the position the caller addressed, never a
 * stuck 1.
 */

const repos = [{ namespace: 'octocat', name: 'hello' }];
const opaqueCursor = JSON.stringify({ value: 'FROM-PAGE-2', type: 'cursor' });

function primarySession(token: string): ProviderAuthenticationSession {
	return {
		id: 'primary',
		accessToken: token,
		account: { id: 'me', label: 'me' },
		scopes: ['repo'],
		cloud: true,
		type: 'oauth',
		domain: 'github.com',
	};
}

function stubApi(gh: GitHostIntegration, api: Record<string, unknown>): void {
	(gh as unknown as { getProvidersApi: () => Promise<unknown> }).getProvidersApi = () => Promise.resolve(api);
}

async function connectedGitHub(runtime: ReturnType<typeof createFakeRuntime>) {
	const manager = createIntegrationManager(runtime);
	const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
	(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
	return { manager: manager, gh: gh };
}

function providerPr(id: string): ProviderPullRequest {
	return {
		id: id,
		number: 1,
		title: `PR ${id}`,
		description: null,
		url: `https://example.com/pull/${id}`,
		state: GitPullRequestState.Open,
		isCrossRepository: false,
		isDraft: false,
		createdDate: new Date(0),
		updatedDate: new Date(0),
		closedDate: null,
		mergedDate: null,
		baseRef: null,
		headRef: null,
		commentCount: null,
		upvoteCount: null,
		commitCount: null,
		fileCount: null,
		additions: null,
		deletions: null,
		author: null,
		assignees: null,
		reviews: null,
		reviewDecision: null,
		repository: { id: `repo-${id}`, name: 'hello', owner: { login: 'octocat' }, remoteInfo: null },
		headRepository: null,
		headCommit: null,
		mergeableState: GitPullRequestMergeableState.Unknown,
		permissions: null,
	};
}

/** A cursor-only page: always reports another page behind a fresh opaque cursor, so a drain never terminates. */
// `T extends object` because `PagedResult.values` is `NonNullable<T>[]`; an unconstrained `T` isn't assignable to it.
function endlessCursorPage<T extends object>(values: T[], round: number): PagedResult<T> {
	return {
		values: values,
		paging: { more: true, cursor: JSON.stringify({ value: `next-${round}`, type: 'cursor' }) },
	};
}

function providerRepo(): ProviderRepository {
	return { id: 'r1', namespace: 'org', name: 'repo' } as unknown as ProviderRepository;
}

/**
 * {@link endlessCursorPage} for the org-scoped issue search — the engine `broadenIssues` uses for a provider
 * that has one (#5804). Same never-terminating shape, in the flat page that read returns rather than the SDK's
 * `PagedResult` wrapper.
 */
function endlessSearchPage(values: IssueShape[], round: number): ProviderIssueSearchPage {
	return {
		values: values,
		hasMore: true,
		cursor: JSON.stringify({ value: `next-${round}`, type: 'cursor' }),
		page: round,
		truncated: false,
	};
}

/** Swaps the org-scoped issue search a git-host integration reads through. */
function stubIssueSearch(
	integration: GitHostIntegration,
	fn: (options: { org?: string; cursor?: string }) => Promise<IntegrationResult<ProviderIssueSearchPage>>,
): void {
	(
		integration as unknown as {
			searchIssuesPageResult: (
				options: { org?: string; cursor?: string },
				cancellation?: AbortSignal,
				connectionId?: string,
			) => Promise<IntegrationResult<ProviderIssueSearchPage>>;
		}
	).searchIssuesPageResult = fn;
}

suite('cursor paging contract (#5438)', () => {
	test('listRepos: a threaded cursor issues exactly one upstream request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		(
			gh as unknown as {
				getRepositoriesForOrgResult: (
					org: string,
					options?: { cursor?: string },
				) => Promise<IntegrationResult<PagedResult<ProviderRepository>>>;
			}
		).getRepositoriesForOrgResult = (_org, options) => {
			seenCursors.push(options?.cursor);
			return Promise.resolve({ value: endlessCursorPage([providerRepo()], 2) });
		};

		const result = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.GitHub,
			org: 'org',
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'the threaded cursor is the only upstream request');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported, not a stuck 1');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('listPullRequestsPage repo-scoped: a threaded cursor issues exactly one upstream request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		stubApi(gh, {
			isRepoIdsInput: () => false,
			// PagingMode.Repos = cursor-only, the mode whose page-only reads drain internally.
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: (_t: unknown, _r: unknown, opts: { cursor?: string }) => {
				seenCursors.push(opts?.cursor);
				return Promise.resolve(endlessCursorPage([providerPr('1')], seenCursors.length));
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'no pages are walked before the threaded cursor');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported, not a stuck 1');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('listPullRequestsPage account-wide: a threaded cursor issues exactly one upstream request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		(
			gh as unknown as {
				getMyPullRequestsForUserResult: (options?: {
					cursor?: string;
				}) => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = options => {
			seenCursors.push(options?.cursor);
			return Promise.resolve({ value: endlessCursorPage([providerPr('1')], seenCursors.length) });
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'no pages are walked before the threaded cursor');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported, not a stuck 1');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('listIssuesPage repo-scoped: a threaded cursor issues exactly one upstream request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
		});
		(
			gh as unknown as {
				getMyIssuesForReposAsShapesResult: (
					repos: ProviderReposInput,
					options?: { cursor?: string },
				) => Promise<IntegrationResult<PagedResult<IssueShape>>>;
			}
		).getMyIssuesForReposAsShapesResult = (_repos, options) => {
			seenCursors.push(options?.cursor);
			return Promise.resolve({
				value: endlessCursorPage([{ id: 'i1' } as unknown as IssueShape], seenCursors.length),
			});
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'no pages are walked before the threaded cursor');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported, not a stuck 1');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('listIssuesPage account-wide: a threaded cursor issues exactly one upstream request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: (
					resources: unknown,
					cancellation: unknown,
					connectionId: unknown,
					options?: { cursor?: string },
				) => Promise<
					IntegrationResult<{
						values: IssueShape[];
						cursor?: string;
						hasMore: boolean;
						truncated: boolean;
					}>
				>;
			}
		).searchMyIssuesWithTruncationResult = (_resources, _cancellation, _connectionId, options) => {
			seenCursors.push(options?.cursor);
			return Promise.resolve({
				value: {
					values: [{ id: 'i1' } as unknown as IssueShape],
					cursor: `next-${seenCursors.length}`,
					hasMore: true,
					truncated: false,
				},
			});
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'no pages are walked before the threaded cursor');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported, not a stuck 1');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('numbered issue search preserves and deduplicates failures from earlier pages', async () => {
		const { manager, gh } = await connectedGitHub(createFakeRuntime());
		try {
			let calls = 0;
			stubIssueSearch(gh, async () => {
				calls++;
				return {
					value: {
						...endlessSearchPage([], calls),
						metadata:
							calls < 3
								? {
										completeness: 'partial',
										failures: [{ kind: 'provider', message: 'discovery failed' }],
									}
								: undefined,
					},
				};
			});
			const result = await manager.searchIssuesPage({
				providerId: GitCloudHostIntegrationId.GitHub,
				org: 'org',
				criteria: { text: 'bug' },
				page: 3,
			});
			assert.equal(calls, 3);
			assert.equal(result.fetchFailed, true);
			assert.equal(result.warnings.length, 1);
			assert.match(result.warnings[0].message, /discovery failed/);
		} finally {
			manager.dispose();
		}
	});

	test('broadenIssues: a threaded cursor runs exactly one fan-out round', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		const seenCursors: (string | undefined)[] = [];
		stubIssueSearch(gh, options => {
			seenCursors.push(options.cursor);
			return Promise.resolve({
				value: endlessSearchPage([{ id: 'i1' } as unknown as IssueShape], seenCursors.length),
			});
		});

		const result = await manager.broadenIssues({
			orgs: [{ providerId: GitCloudHostIntegrationId.GitHub, name: 'org' }],
			page: 3,
			cursor: opaqueCursor,
		});

		assert.deepEqual(seenCursors, [opaqueCursor], 'the fan-out is not re-run for the pages before page 3');
		assert.equal(result.page.currentPage, 3, 'the caller-addressed position is reported');
		assert.equal(result.hasMore, true);

		manager.dispose();
	});

	test('listPullRequestsPage repo-scoped: a page-only caller still drains internally', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => {
				calls++;
				return Promise.resolve(endlessCursorPage([providerPr(`page-${calls}`)], calls));
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.equal(calls, 3, 'the page-number fallback drains pages 1..3');
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['page-3'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 3);

		manager.dispose();
	});

	test('listPullRequestsPage account-wide: a page-only caller still drains internally', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		(
			gh as unknown as {
				getMyPullRequestsForUserResult: () => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = () => {
			calls++;
			return Promise.resolve({ value: endlessCursorPage([providerPr(`page-${calls}`)], calls) });
		};

		const result = await manager.listPullRequestsPage({ providerId: GitCloudHostIntegrationId.GitHub, page: 3 });

		assert.equal(calls, 3, 'the page-number fallback drains pages 1..3');
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['page-3'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 3);

		manager.dispose();
	});

	test('listIssuesPage repo-scoped: a page-only caller still drains internally', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		stubApi(gh, { isRepoIdsInput: () => false, getProviderIssuesPagingMode: () => PagingMode.Repos });
		(
			gh as unknown as {
				getMyIssuesForReposAsShapesResult: () => Promise<IntegrationResult<PagedResult<IssueShape>>>;
			}
		).getMyIssuesForReposAsShapesResult = () => {
			calls++;
			return Promise.resolve({
				value: endlessCursorPage([{ id: `page-${calls}` } as unknown as IssueShape], calls),
			});
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.equal(calls, 3, 'the page-number fallback drains pages 1..3');
		assert.deepEqual(
			result.items.map(issue => issue.id),
			['page-3'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 3);

		manager.dispose();
	});

	test('listIssuesPage account-wide: a page-only caller still drains internally', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: () => Promise<
					IntegrationResult<{ values: IssueShape[]; cursor?: string; hasMore: boolean; truncated: boolean }>
				>;
			}
		).searchMyIssuesWithTruncationResult = () => {
			calls++;
			return Promise.resolve({
				value: {
					values: [{ id: `page-${calls}` } as unknown as IssueShape],
					cursor: `next-${calls}`,
					hasMore: true,
					truncated: false,
				},
			});
		};

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub, page: 3 });

		assert.equal(calls, 3, 'the page-number fallback drains pages 1..3');
		assert.deepEqual(
			result.items.map(issue => issue.id),
			['page-3'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 3);

		manager.dispose();
	});

	// A page past the provider's terminal cursor is an EMPTY page N on every read, per
	// `ProviderPageInfo.currentPage` ("never page N-1 relabeled"). Asserted per read because the two used to
	// diverge: the issue drain only applied that rule when it had entered its cursor loop at least once, so a
	// SINGLE-page provider (terminal on page 1, no cursor to walk) answered a page-3 request with page 1's items
	// labeled `currentPage: 1` — duplicating them for a consumer that pages by number, while the PR read on the
	// same input correctly reported an empty page 3.
	function terminalFirstPage<T extends object>(values: T[]): PagedResult<T> {
		return { values: values, paging: { more: false, cursor: '{}' } };
	}

	test('listIssuesPage repo-scoped: a single terminal page is not reused as the requested page', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		stubApi(gh, { isRepoIdsInput: () => false, getProviderIssuesPagingMode: () => PagingMode.Repos });
		(
			gh as unknown as {
				getMyIssuesForReposAsShapesResult: () => Promise<IntegrationResult<PagedResult<IssueShape>>>;
			}
		).getMyIssuesForReposAsShapesResult = () => {
			calls++;
			return Promise.resolve({ value: terminalFirstPage([{ id: 'page-1' } as unknown as IssueShape]) });
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.equal(calls, 1, 'a terminal first page leaves nothing to drain');
		assert.deepEqual(result.items, [], "page 1's items are not served as page 3");
		assert.equal(result.page.currentPage, 3, 'the requested page is reported as an empty page N');
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);

		manager.dispose();
	});

	test('listPullRequestsPage repo-scoped: a single terminal page is not reused as the requested page', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => {
				calls++;
				return Promise.resolve(terminalFirstPage([providerPr('page-1')]));
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.equal(calls, 1, 'a terminal first page leaves nothing to drain');
		assert.deepEqual(result.items, [], "page 1's items are not served as page 3");
		assert.equal(result.page.currentPage, 3, 'the requested page is reported as an empty page N');
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);

		manager.dispose();
	});

	test('broadenIssues: a page-only caller still advances the fan-out internally', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		stubIssueSearch(gh, () => {
			calls++;
			return Promise.resolve({
				value: endlessSearchPage([{ id: `page-${calls}` } as unknown as IssueShape], calls),
			});
		});

		const result = await manager.broadenIssues({
			orgs: [{ providerId: GitCloudHostIntegrationId.GitHub, name: 'org' }],
			page: 3,
		});

		assert.equal(calls, 3, 'the page-number fallback re-runs the fan-out for pages 1..3');
		assert.deepEqual(
			result.items.map(issue => issue.id),
			['page-3'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 3);

		manager.dispose();
	});

	/**
	 * `page` is reported back as `page.currentPage` and compared against the position an internal drain reached,
	 * and neither can be fractional — so every read normalizes it the same way before either use.
	 */
	test('a fractional page is truncated, not carried into the position or the drain', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);

		let calls = 0;
		(
			gh as unknown as {
				getRepositoriesForOrgResult: () => Promise<IntegrationResult<PagedResult<ProviderRepository>>>;
			}
		).getRepositoriesForOrgResult = () => {
			calls++;
			return Promise.resolve({ value: endlessCursorPage([providerRepo()], calls) });
		};

		const result = await manager.listRepos({ providerId: GitCloudHostIntegrationId.GitHub, org: 'org', page: 2.7 });

		assert.equal(calls, 2, 'the walk stops at page 2, not at a fractional bound');
		assert.equal(result.page.currentPage, 2, 'the reported position is an integer page');

		manager.dispose();
	});
});

/**
 * `requestFailed` and `unexpectedGap` let a consumer tell a read that broke, or a provider that promised more
 * without a way to reach it, from one that only left items unread or was cut by a budget. Each is reported as
 * an explicit boolean, so a consumer can tell "not failed" from a result that predates the field.
 */
suite('paged read evidence (requestFailed, unexpectedGap)', () => {
	function cursorPage<T extends object>(values: T[], cursor: string | undefined, more: boolean): PagedResult<T> {
		return { values: values, paging: { more: more, cursor: cursor ?? '{}' } };
	}

	async function prDrain(pages: (round: number) => PagedResult<ProviderPullRequest>, page: number) {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);
		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => Promise.resolve(pages(++calls)),
		});
		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: page,
		});
		manager.dispose();
		return { result: result, calls: calls };
	}

	test('a clean drain reports neither a failed request nor a gap', async () => {
		const { result } = await prDrain(round => endlessCursorPage([providerPr(`page-${round}`)], round), 3);

		assert.equal(result.requestFailed, false);
		assert.equal(result.unexpectedGap, false);
	});

	test('a walked page that claims more without a usable cursor is a gap', async () => {
		const { result, calls } = await prDrain(
			round =>
				round === 1
					? cursorPage([providerPr('page-1')], opaqueCursor, true)
					: cursorPage([providerPr(`page-${round}`)], undefined, true),
			3,
		);

		assert.equal(calls, 2, 'the drain stops where the continuation ran out');
		assert.equal(result.unexpectedGap, true);
		assert.equal(result.requestFailed, false, 'no request failed');
	});

	test('a walked page that repeats its cursor is a gap', async () => {
		const { result, calls } = await prDrain(() => cursorPage([providerPr('same')], opaqueCursor, true), 3);

		assert.equal(calls, 2, 'the drain stops on the repeated cursor');
		assert.equal(result.unexpectedGap, true);
	});

	test('a first page that claims more without a cursor is a gap on a cursor-only read', async () => {
		const { result } = await prDrain(() => cursorPage([providerPr('page-1')], undefined, true), 1);

		assert.equal(result.hasMore, false, 'no continuation is advertised without a cursor');
		assert.equal(result.unexpectedGap, true);
	});

	test('a terminal page is not a gap', async () => {
		const { result } = await prDrain(() => cursorPage([providerPr('page-1')], undefined, false), 1);

		assert.equal(result.unexpectedGap, false);
		assert.equal(result.requestFailed, false);
	});

	test('a page that fails mid-drain is a failed request', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);
		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
		});
		(
			gh as unknown as {
				getMyIssuesForReposAsShapesResult: () => Promise<IntegrationResult<PagedResult<IssueShape>>>;
			}
		).getMyIssuesForReposAsShapesResult = () => {
			calls++;
			if (calls === 1) {
				return Promise.resolve({
					value: endlessCursorPage([{ id: 'page-1' } as unknown as IssueShape], calls),
				});
			}
			return Promise.reject(new Error('Request failed (500)'));
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.equal(result.fetchFailed, true);
		assert.equal(result.requestFailed, true);
		assert.equal(result.unexpectedGap, false);

		manager.dispose();
	});

	test('an account-wide issue drain that loses its cursor is a gap', async () => {
		const runtime = createFakeRuntime();
		const { manager, gh } = await connectedGitHub(runtime);
		let calls = 0;
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: () => Promise<
					IntegrationResult<{ values: IssueShape[]; cursor?: string; hasMore: boolean; truncated: boolean }>
				>;
			}
		).searchMyIssuesWithTruncationResult = () => {
			calls++;
			return Promise.resolve({
				value: {
					values: [{ id: `page-${calls}` } as unknown as IssueShape],
					cursor: calls === 1 ? 'next-1' : undefined,
					hasMore: true,
					truncated: false,
				},
			});
		};

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub, page: 3 });

		assert.equal(calls, 2);
		assert.equal(result.unexpectedGap, true);
		assert.equal(result.requestFailed, false);

		manager.dispose();
	});
});

suite('paged read evidence at the repo-scoped issue and account-wide read facades', () => {
	const usableCursor = JSON.stringify({ type: 'cursor', value: 'a' });
	const unreadable = {
		scope: { kind: 'repository', id: 'r' },
		kind: 'other',
		message: 'unreadable',
		skippedItems: { keys: ['A-1'], count: 1, complete: true },
	};
	const requestFailure = { scope: { kind: 'repository', id: 'r' }, kind: 'other', message: 'request failed' };
	const providerLimit = { completeness: 'partial', omissions: [{ kind: 'provider-limit', limit: 1000 }] };
	const sdkPage = (paging: { more: boolean; cursor?: string }, metadata?: object) => ({
		values: [],
		paging: paging,
		metadata: metadata,
	});
	const flatPage = (cursor: string | undefined, hasMore: boolean) => ({
		values: [],
		cursor: cursor,
		hasMore: hasMore,
		truncated: false,
	});

	type Page = { values: unknown[]; paging?: unknown; cursor?: string; hasMore?: boolean; truncated?: boolean };
	type Read = 'repoIssues' | 'accountIssues' | 'accountPullRequests';

	async function drain(read: Read, pages: readonly Page[], page: number) {
		const { manager, gh } = await connectedGitHub(createFakeRuntime());
		let calls = 0;
		const serve = () => Promise.resolve({ value: pages[Math.min(calls++, pages.length - 1)] });
		const host = gh as unknown as Record<string, unknown>;
		host.getMyIssuesForReposAsShapesResult = serve;
		host.searchMyIssuesWithTruncationResult = serve;
		host.getMyPullRequestsForUserResult = serve;
		const providerId = GitCloudHostIntegrationId.GitHub;
		const result =
			read === 'accountPullRequests'
				? await manager.listPullRequestsPage({ providerId: providerId, page: page })
				: await manager.listIssuesPage({
						providerId: providerId,
						repos: read === 'repoIssues' ? repos : undefined,
						page: page,
					});
		manager.dispose();
		return { result: result, calls: calls };
	}

	for (const [read, label] of [
		['repoIssues', 'a repo-scoped issue read'],
		['accountPullRequests', 'an account-wide pull request read'],
	] as const) {
		test(`${label} tells an unreadable item from a failed request and from a provider limit`, async () => {
			const unreadableOnly = await drain(
				read,
				[sdkPage({ more: false }, { completeness: 'partial', failures: [unreadable] })],
				1,
			);
			assert.equal(unreadableOnly.result.fetchFailed, true);
			assert.equal(unreadableOnly.result.requestFailed, false);

			const mixed = await drain(
				read,
				[sdkPage({ more: false }, { completeness: 'partial', failures: [unreadable, requestFailure] })],
				1,
			);
			assert.equal(mixed.result.fetchFailed, true);
			assert.equal(mixed.result.requestFailed, true);

			const capped = await drain(read, [sdkPage({ more: false }, providerLimit)], 1);
			assert.equal(capped.result.fetchFailed, undefined);
			assert.equal(capped.result.requestFailed, false);
		});
	}

	test('a repo-scoped issue read whose first page claims more without a cursor is a gap', async () => {
		const { result } = await drain('repoIssues', [sdkPage({ more: true, cursor: '{}' })], 1);

		assert.equal(result.unexpectedGap, true);
	});

	test('an account-wide pull request read whose first page claims more without a cursor is a gap', async () => {
		const { result } = await drain('accountPullRequests', [sdkPage({ more: true, cursor: '{}' })], 1);

		assert.equal(result.unexpectedGap, true);
	});

	for (const [read, label] of [
		['repoIssues', 'a repo-scoped issue'],
		['accountPullRequests', 'an account-wide pull request'],
	] as const) {
		test(`${label} drain reports a first-page gap and a later-page gap, and not a terminal page`, async () => {
			const initial = await drain(read, [sdkPage({ more: true, cursor: '{}' })], 2);
			assert.equal(initial.calls, 1);
			assert.equal(initial.result.unexpectedGap, true);

			const later = await drain(
				read,
				[sdkPage({ more: true, cursor: usableCursor }), sdkPage({ more: true, cursor: '{}' })],
				3,
			);
			assert.equal(later.calls, 2);
			assert.equal(later.result.unexpectedGap, true);

			const terminal = await drain(read, [sdkPage({ more: false })], 2);
			assert.equal(terminal.result.unexpectedGap, false);
		});
	}

	test('an account-wide issue drain reports a first-page gap and a repeated cursor, and not a terminal page', async () => {
		const initial = await drain('accountIssues', [flatPage('{}', true)], 2);
		assert.equal(initial.calls, 1);
		assert.equal(initial.result.unexpectedGap, true);

		const repeated = await drain('accountIssues', [flatPage('next', true), flatPage('next', true)], 3);
		assert.equal(repeated.calls, 2);
		assert.equal(repeated.result.unexpectedGap, true);

		const terminal = await drain('accountIssues', [flatPage(undefined, false)], 2);
		assert.equal(terminal.result.unexpectedGap, false);
	});
});
